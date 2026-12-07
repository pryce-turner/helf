"""The UNA watch's daily-health file into `metric`, all of it.

The watch writes one file per day, ``/DailyHealth/YYYYMM/dh_YYYYMMDD.json``,
and Helf's sync mirrors it (plan 0023). Its totals (steps, floors up and
down, active minutes, resting and average heart rate) become one observation
(source ``una_watch``) stamped at 23:59:59, so it is filed under its own
date. Its ``hrPerMinute`` (1440 readings, 0 where there was none) becomes
one ``hr_bpm`` observation per minute with a reading, stamped at that minute.
One ``document`` (kind ``daily_health``, ``external_id`` the date) holds the
file every value came from.

Written when the file is stored, and again if the watch sends the same day
with new content: an upsert keyed on the document, leaving unchanged values
alone so the audit log records only real changes. ``record_all`` re-derives
every mirrored day, for a backfill.
"""

from __future__ import annotations

import json
import logging
import re
from datetime import UTC, date, datetime
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Document, Metric, Observation
from app.services import watch_store

logger = logging.getLogger(__name__)

SOURCE = "una_watch"
DOCUMENT_KIND = "daily_health"
METRICS = ("steps", "floors_up", "floors_down", "active_minutes", "resting_hr_bpm", "hr_avg_bpm")
MINUTE_METRIC = "hr_bpm"

_DAILY_FILE = re.compile(r"^/DailyHealth/\d{6}/dh_(\d{4})(\d{2})(\d{2})\.json$")
# A watch whose clock was never set files its days under 2000; none are real.
_EARLIEST = date(2020, 1, 1)


def day_of(path: str) -> date | None:
    """The day a daily-health file is for, or None when the path is not one."""
    m = _DAILY_FILE.match(path)
    if not m:
        return None
    try:
        day = date(int(m[1]), int(m[2]), int(m[3]))
    except ValueError:
        return None
    return day if day >= _EARLIEST else None


def promote(data: dict) -> list[tuple[str, float, str]]:
    """(name, value, unit) for a day's file; empty when it holds nothing.

    A day with no steps, no activity and no resting heart rate is a watch
    that was not worn (or not yet set up), not a day of rest: nothing is
    written for it. A resting heart rate of 0 means none was measured.
    """

    def number(key: str) -> float | None:
        v = data.get(key)
        return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0 else None

    steps = number("dailySteps")
    active = number("dailyActivityMinutes")
    resting = number("restingHeartRate")
    if not steps and not active and not resting:
        return []
    out: list[tuple[str, float, str]] = []
    if steps is not None:
        out.append(("steps", steps, "steps"))
    for key, name in (("dailyFloorsUp", "floors_up"), ("dailyFloorsDown", "floors_down")):
        if (v := number(key)) is not None:
            out.append((name, v, "floors"))
    if active is not None:
        out.append(("active_minutes", active, "minutes"))
    # 0 is "none measured" for heart rate, not a reading.
    if resting:
        out.append(("resting_hr_bpm", resting, "bpm"))
    if average := number("averageHeartRate"):
        out.append(("hr_avg_bpm", average, "bpm"))
    return out


def promote_minutes(data: dict) -> list[tuple[int, float]]:
    """(minute of the day, bpm) for each minute of ``hrPerMinute`` with a reading."""
    series = data.get("hrPerMinute")
    if not isinstance(series, list):
        return []
    return [
        (i, float(v))
        for i, v in enumerate(series[: 24 * 60])
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0
    ]


def _minute_at(key: str, minute: int) -> str:
    return f"{key} {minute // 60:02d}:{minute % 60:02d}:00.000000"


def record_day(session: Session, day: date, data: dict, now: datetime | None = None) -> int:
    """Write or update one day. Returns how many metric values changed."""
    values = promote(data)
    if not values:
        return 0
    key = day.isoformat()
    observed_at = f"{key} 23:59:59.000000"
    raw = json.dumps(data)

    document = session.execute(
        select(Document).where(Document.kind == DOCUMENT_KIND, Document.external_id == key)
    ).scalar_one_or_none()
    if document is None:
        document = Document(kind=DOCUMENT_KIND, source=SOURCE, external_id=key, raw=raw)
        session.add(document)
        session.flush()
    elif document.raw != raw:
        document.raw = raw

    observation = session.execute(
        select(Observation).where(Observation.observed_at == observed_at, Observation.source == SOURCE)
    ).scalar_one_or_none()
    if observation is None:
        observation = Observation(observed_at=observed_at, source=SOURCE, created_at=now or datetime.now(UTC))
        session.add(observation)
        session.flush()

    held = {
        m.name: m
        for m in session.execute(select(Metric).where(Metric.observation_id == observation.id)).scalars()
    }
    changed = 0
    for name, value, unit in values:
        m = held.get(name)
        if m is None:
            session.add(
                Metric(observation_id=observation.id, name=name, value=value, unit=unit, document_id=document.id)
            )
            changed += 1
        elif m.value != value or m.unit != unit:
            m.value, m.unit, m.document_id = value, unit, document.id
            changed += 1
    return changed + _record_minutes(session, key, observed_at, document, data, now)


def _record_minutes(
    session: Session, key: str, daily_at: str, document: Document, data: dict, now: datetime | None
) -> int:
    """The day's per-minute heart rate, one observation per minute. Changed values."""
    minutes = promote_minutes(data)
    if not minutes:
        return 0
    # Everything this source already holds for the day, in two queries rather
    # than 1440 round trips.
    observations = {
        o.observed_at: o
        for o in session.execute(
            select(Observation).where(
                Observation.source == SOURCE, Observation.date == key, Observation.observed_at != daily_at
            )
        ).scalars()
    }
    held = {
        m.observation_id: m
        for m in session.execute(
            select(Metric)
            .join(Observation, Metric.observation_id == Observation.id)
            .where(Observation.source == SOURCE, Observation.date == key, Metric.name == MINUTE_METRIC)
        ).scalars()
    }
    created_at = now or datetime.now(UTC)
    fresh = []
    for minute, _ in minutes:
        at = _minute_at(key, minute)
        if at not in observations:
            observations[at] = Observation(observed_at=at, source=SOURCE, created_at=created_at)
            fresh.append(observations[at])
    if fresh:
        session.add_all(fresh)
        session.flush()

    changed = 0
    for minute, bpm in minutes:
        obs = observations[_minute_at(key, minute)]
        m = held.get(obs.id)
        if m is None:
            session.add(
                Metric(observation_id=obs.id, name=MINUTE_METRIC, value=bpm, unit="bpm", document_id=document.id)
            )
            changed += 1
        elif m.value != bpm:
            m.value, m.document_id = bpm, document.id
            changed += 1
    return changed


def _read(entry: watch_store.ManifestEntry) -> dict | None:
    try:
        data = json.loads((Path(watch_store._root()) / "files" / entry.stored_as).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        logger.warning("Daily health: unreadable %s", entry.stored_as)
        return None
    return data if isinstance(data, dict) else None


def record_all(session_factory) -> dict[str, int]:
    """Every mirrored day, its latest content: a backfill. Changes per day.

    One transaction per day, so one that fails does not hold back the rest.
    """
    out: dict[str, int] = {}
    for path, entry in sorted(watch_store.current().items()):
        day = day_of(path)
        if day is None:
            continue
        data = _read(entry)
        if data is None:
            continue
        with session_factory() as session:
            out[day.isoformat()] = record_day(session, day, data)
            session.commit()
    return out


def record_file(path: str, body: bytes) -> None:
    """After a daily-health file is stored: write its day. For a background
    task, on the app's own database; never raises."""
    from app import database

    try:
        day = day_of(path)
        if day is None:
            return
        data = json.loads(body)
        if not isinstance(data, dict):
            return
        with database.SessionLocal() as session:
            changed = record_day(session, day, data)
            session.commit()
        if changed:
            logger.info("Daily health: %s, %d values", day, changed)
    except Exception:
        # The file is stored either way; POST /api/watch/daily-health/record
        # re-derives every day.
        logger.exception("Daily health: could not record %s", path)


def day_totals(session: Session, day: date) -> dict | None:
    """The day's values as written, or None when the watch sent nothing for it."""
    rows = session.execute(
        select(Metric.name, Metric.value)
        .join(Observation, Metric.observation_id == Observation.id)
        .where(Observation.source == SOURCE, Observation.date == day.isoformat(), Metric.name.in_(METRICS))
    ).all()
    if not rows:
        return None
    values = {name: value for name, value in rows}

    def count(name: str) -> int | None:
        return int(values[name]) if name in values else None

    return {
        "date": day.isoformat(),
        "steps": count("steps"),
        "floors_up": count("floors_up"),
        "floors_down": count("floors_down"),
        "active_minutes": count("active_minutes"),
        "resting_hr_bpm": values.get("resting_hr_bpm"),
        "hr_avg_bpm": values.get("hr_avg_bpm"),
    }


def day_heart_rate(session: Session, day: date) -> list[dict]:
    """The day's per-minute heart rate, oldest first: [{"t": "HH:MM", "bpm": 62.0}]."""
    rows = session.execute(
        select(Observation.observed_at, Metric.value)
        .join(Observation, Metric.observation_id == Observation.id)
        .where(Observation.source == SOURCE, Observation.date == day.isoformat(), Metric.name == MINUTE_METRIC)
        .order_by(Observation.observed_at)
    ).all()
    return [{"t": at[11:16], "bpm": bpm} for at, bpm in rows]
