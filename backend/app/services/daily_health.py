"""The UNA watch's daily totals into `metric`: steps, active minutes, resting HR.

The watch writes one file per day, ``/DailyHealth/YYYYMM/dh_YYYYMMDD.json``
(``dailySteps``, ``dailyActivityMinutes``, ``restingHeartRate``, per-minute
heart rate and a few more), and Helf's sync mirrors it (plan 0023). Each day
becomes one observation (source ``una_watch``) stamped at 23:59:59, so it is
filed under its own date, with one ``document`` (kind ``daily_health``,
``external_id`` the date) holding the file the values came from.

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
METRICS = ("steps", "active_minutes", "resting_hr_bpm")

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
    if active is not None:
        out.append(("active_minutes", active, "minutes"))
    if resting:
        out.append(("resting_hr_bpm", resting, "bpm"))
    return out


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
    return {
        "date": day.isoformat(),
        "steps": int(values["steps"]) if "steps" in values else None,
        "active_minutes": int(values["active_minutes"]) if "active_minutes" in values else None,
        "resting_hr_bpm": values.get("resting_hr_bpm"),
    }
