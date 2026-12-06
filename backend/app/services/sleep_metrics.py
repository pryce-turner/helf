"""Scored nights into `metric` (plan 0031 §7).

One night is one observation (source `sleeplog`), stamped at the wake-up
(its last scored epoch) in the app's Pacific `observed_at` format, so it is
filed under the morning's date. Its values come from one `document` (kind
`sleep_night`, `external_id` the night's evening date) holding the summary
they were promoted from and the model that scored it.

A night is written again whenever more of it arrives: the watch syncs
hourly, so the first write is a partial night and later ones complete it.
Re-writing is an upsert keyed on the document, which also moves the
observation's instant as the night's end moves. Values that did not change
are left alone, so the audit log records only real changes.
"""

from __future__ import annotations

import json
import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Document, Metric, Observation
from app.services import sleep_scoring
from app.utils.date_helpers import parse_iso_timestamp

logger = logging.getLogger(__name__)

SOURCE = "sleeplog"
DOCUMENT_KIND = "sleep_night"


def _observed_at(iso: str) -> str:
    """The same rendering every other observation uses (see bodyspec_sync)."""
    return parse_iso_timestamp(iso).strftime("%Y-%m-%d %H:%M:%S.%f")


def promote(detail: dict) -> list[tuple[str, float, str]]:
    """(name, value, unit) for a scored night; empty when nothing was scored."""
    s = detail.get("summary") or {}
    if not s.get("scored_minutes"):
        return []
    out = [
        ("sleep_hours", round(s["sleep_minutes"] / 60, 3), "hours"),
        ("sleep_rem_minutes", s["rem_minutes"], "minutes"),
        ("sleep_nrem_minutes", s["nrem_minutes"], "minutes"),
        ("sleep_wake_minutes", s["wake_minutes"], "minutes"),
        ("sleep_waso_minutes", s["waso_minutes"], "minutes"),
        ("sleep_recorded_minutes", s["scored_minutes"], "minutes"),
    ]
    if s.get("efficiency") is not None:
        out.append(("sleep_efficiency_pct", round(s["efficiency"] * 100, 1), "%"))
    if s.get("hr_avg_bpm") is not None:
        out.append(("sleep_hr_avg_bpm", s["hr_avg_bpm"], "bpm"))
    return out


def _document_raw(detail: dict) -> str:
    keep = {k: detail.get(k) for k in ("night", "summary", "alarms", "app_versions", "model")}
    return json.dumps(keep)


def record_night(session: Session, detail: dict, now: datetime | None = None) -> int:
    """Write or update one scored night. Returns how many metric values changed."""
    values = promote(detail)
    if not values:
        return 0
    night = detail["night"]
    created_at = now or datetime.now(UTC)
    observed_at = _observed_at(detail["summary"]["end"])

    document = session.execute(
        select(Document).where(Document.kind == DOCUMENT_KIND, Document.external_id == night)
    ).scalar_one_or_none()
    if document is None:
        document = Document(kind=DOCUMENT_KIND, source=SOURCE, external_id=night, raw=_document_raw(detail))
        session.add(document)
        session.flush()
    else:
        document.raw = _document_raw(detail)

    observation = session.execute(
        select(Observation)
        .join(Metric, Metric.observation_id == Observation.id)
        .where(Metric.document_id == document.id)
        .limit(1)
    ).scalar_one_or_none()
    if observation is None:
        observation = session.execute(
            select(Observation).where(Observation.observed_at == observed_at, Observation.source == SOURCE)
        ).scalar_one_or_none()
    if observation is None:
        observation = Observation(observed_at=observed_at, source=SOURCE, created_at=created_at)
        session.add(observation)
        session.flush()
    elif observation.observed_at != observed_at:
        observation.observed_at = observed_at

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


def record_nights(session_factory, nights: list[str]) -> dict[str, int]:
    """Score and write each night (evening date). Returns changes per night.

    One transaction per night, so one that fails does not hold back the rest.
    Nights with nothing scored are skipped.
    """
    out: dict[str, int] = {}
    for key in nights:
        detail = sleep_scoring.night(key)
        if detail is None or not detail["scored"]:
            continue
        with session_factory() as session:
            out[key] = record_night(session, detail)
            session.commit()
    return out


def prune_stale(session_factory, since: str) -> list[str]:
    """Remove written nights from ``since`` (evening date) on that no longer
    exist as scored nights: their chunks now belong to another night's sleep
    (a gap bridged, or nights regrouped). Their values, and their observation
    once it holds nothing else, go with them. Returns the nights removed.

    Runs before writing, so the surviving night can move its observation to
    an instant the stale one held (observations are unique per instant).
    """
    live = {n["night"] for n in sleep_scoring.nights(3650) if n["scored"]}
    removed = []
    with session_factory() as session:
        stale = session.execute(
            select(Document).where(Document.kind == DOCUMENT_KIND, Document.external_id >= since)
        ).scalars()
        for document in [d for d in stale if d.external_id not in live]:
            metrics = session.execute(select(Metric).where(Metric.document_id == document.id)).scalars().all()
            observations = {m.observation_id for m in metrics}
            for m in metrics:
                session.delete(m)
            session.flush()
            for obs_id in observations:
                if session.execute(select(Metric.id).where(Metric.observation_id == obs_id).limit(1)).first() is None:
                    session.delete(session.get(Observation, obs_id))
            session.delete(document)
            removed.append(document.external_id)
        session.commit()
    if removed:
        logger.info("Sleep metrics: removed nights regrouped into others: %s", removed)
    return removed


def record_recent(session_factory, days: int) -> dict[str, int]:
    """Every scored night of the last ``days`` days: a backfill, or a re-run
    after the model changes or the grouping of chunks into nights."""
    recent = [n["night"] for n in sleep_scoring.nights(days) if n["scored"]]
    since = min(recent) if recent else (datetime.now(UTC).date() - timedelta(days=days)).isoformat()
    prune_stale(session_factory, since)
    return record_nights(session_factory, recent)


def record_chunk_night(data: bytes) -> None:
    """After a Sleep chunk is stored: write the night it belongs to. For a
    background task, on the app's own database; never raises."""
    from app import database

    try:
        key = sleep_scoring.night_of_chunk(data)
        if key is None:
            return
        # A chunk can join two sleeps into one, dropping the later's key.
        prune_stale(database.SessionLocal, key)
        changes = record_nights(database.SessionLocal, [key])
        if any(changes.values()):
            logger.info("Sleep metrics: %s", changes)
    except Exception:
        # The chunk is stored either way; the next upload or POST
        # /api/watch/sleep/record re-derives the night.
        logger.exception("Sleep metrics: could not record the night")
