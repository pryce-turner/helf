"""Drinks logged on the watch (plan 0027), read from the mirror.

The Drinks app writes one small JSON file per event under
``/Apps/<app>/Log/YYYYMMDD/HHMMSS[-n].json``; Helf's poll mirrors them into
``data/una/files/`` (``watch_store``). Here they are read back for the
calendar: every drink with its time, volume and strength, minus the ones an
``undo`` event names, and the ``buzz`` events (buzzpoints: "feeling good
now") placed on a day's BAC curve.

Computed on demand from the mirrored files, nothing stored: no migration.
Whether drinks become ``metric`` rows is still open (plan 0027 §4).
"""

from __future__ import annotations

import json
import logging
import re
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path

from app.services import watch_store

logger = logging.getLogger(__name__)

_DRINK_EVENT = re.compile(r"^/Apps/([^/]+)/Log/(\d{8})/(\d{6}(?:-\d+)?)\.json$")

ML_PER_US_FL_OZ = 29.5735
ETHANOL_G_PER_ML = 0.789
# A US standard drink: 14 g of alcohol (Bac.hpp's kStandardDrinkGrams).
STANDARD_DRINK_G = 14.0


def alcohol_grams(oz: float, abv: float) -> float:
    return oz * ML_PER_US_FL_OZ * (abv / 100.0) * ETHANOL_G_PER_ML


def _events() -> list[tuple[str, str, dict]]:
    """(app, stem, event) for every mirrored Drinks log file that parses."""
    files = Path(watch_store._root()) / "files"
    out = []
    for path, entry in watch_store.current().items():
        m = _DRINK_EVENT.match(path)
        if not m:
            continue
        try:
            event = json.loads((files / entry.stored_as).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            logger.warning("unreadable drinks event %s", path)
            continue
        if not isinstance(event, dict) or event.get("v") != 1:
            continue
        out.append((m.group(1), f"{m.group(2)}/{m.group(3)}", event))
    return out


def drinks(start: date, end: date) -> list[dict]:
    """Drinks whose local date (the watch's clock then) is in [start, end], oldest first."""
    events = _events()
    undone = {
        (app, e["ref"]) for app, _, e in events if e.get("kind") == "undo" and isinstance(e.get("ref"), str)
    }
    out = []
    for app, stem, e in events:
        if e.get("kind") != "drink" or (app, stem) in undone:
            continue
        try:
            t, tz = int(e["t"]), int(e.get("tz", 0))
            oz, abv = float(e["oz"]), float(e["abv"])
        except (KeyError, TypeError, ValueError):
            continue
        local = datetime.fromtimestamp(t, timezone(timedelta(seconds=tz)))
        if not start <= local.date() <= end:
            continue
        grams = alcohol_grams(oz, abv)
        out.append(
            {
                "id": f"{app}/{stem}",
                "t": local.isoformat(),
                "utc": datetime.fromtimestamp(t, UTC).isoformat(),
                "date": local.date().isoformat(),
                "oz": oz,
                "abv": abv,
                "grams": round(grams, 1),
                "standard_drinks": round(grams / STANDARD_DRINK_G, 2),
            }
        )
    out.sort(key=lambda d: d["utc"])
    return out


# --- Estimated BAC (plan 0027): the watch's model, Bac.cpp, in Python ---------
#
# Widmark with linear absorption over 30 min from when a drink was logged and
# 0.015 %BAC/h elimination whenever there is alcohol to clear, stepped a
# minute at a time. Same constants as Bac.hpp, so the curve here is the number
# the watch showed. An estimate from weight, the clock and what was logged:
# not a measure.

WIDMARK_R = 0.68
ELIMINATION_PER_HOUR = 0.015
ABSORB_S = 30 * 60
GRAMS_PER_LB = 453.592
# The watch's default weight, when Helf has no weigh-in to go on.
DEFAULT_WEIGHT_LB = 180.0
_STEP_S = 60
# Points returned: every 5 minutes, plus each drink's minute and the peak.
_SAMPLE_S = 5 * 60


def body_weight_lb(on: date) -> tuple[float, str | None]:
    """The latest scale weight on or before `on` (else the first after), and its date.

    ``(DEFAULT_WEIGHT_LB, None)`` when there is no weigh-in at all.
    """
    from sqlalchemy import select

    import app.database as database
    from app.db.models import Metric, Observation

    day = on.isoformat()
    base = (
        select(Metric.value, Observation.date)
        .join(Observation, Metric.observation_id == Observation.id)
        .where(Metric.name == "body_weight_lb", Metric.value.is_not(None))
    )
    with database.SessionLocal() as s:
        row = s.execute(
            base.where(Observation.date <= day).order_by(Observation.observed_at.desc()).limit(1)
        ).first()
        if row is None:
            row = s.execute(base.order_by(Observation.observed_at.asc()).limit(1)).first()
    if row is None:
        return DEFAULT_WEIGHT_LB, None
    return float(row[0]), row[1]


def _absorbed(grams: float, start: int, t: int) -> float:
    """Grams of a drink logged at `start` absorbed during [t, t + step)."""
    a, b = max(t, start), min(t + _STEP_S, start + ABSORB_S)
    return grams * (b - a) / ABSORB_S if b > a else 0.0


def bac_curve(on: date, weight_lb: float) -> dict | None:
    """Estimated BAC through `on`'s drinking: None when nothing was drunk that day.

    Drinks from the days either side count too: a session that runs past
    midnight carries its alcohol into the next day's first drink. The curve
    runs from half an hour before the day's first drink to the minute it is
    back to zero, and the peak is within that span.
    """
    near = drinks(on - timedelta(days=1), on + timedelta(days=1))
    today = [d for d in near if d["date"] == on.isoformat()]
    if not today:
        return None
    tz = datetime.fromisoformat(today[0]["t"]).tzinfo
    midnight = int(datetime(on.year, on.month, on.day, tzinfo=tz).timestamp())
    events = sorted(
        (int(datetime.fromisoformat(d["utc"]).timestamp()), d["grams"]) for d in near
    )
    body_g = weight_lb * GRAMS_PER_LB * WIDMARK_R
    elim = ELIMINATION_PER_HOUR * _STEP_S / 3600.0

    first_today = int(datetime.fromisoformat(today[0]["utc"]).timestamp())
    last_today = int(datetime.fromisoformat(today[-1]["utc"]).timestamp())

    # Walk every minute from the first drink in reach until the day's last
    # drink is absorbed and cleared. `series[i]` is BAC at the end of minute i.
    t = events[0][0] - events[0][0] % _STEP_S
    bac = 0.0
    series: list[tuple[int, float]] = []
    while True:
        grams = sum(_absorbed(g, s, t) for s, g in events)
        bac = max(0.0, bac + grams / body_g * 100.0 - elim)
        t += _STEP_S
        series.append((t, bac))
        if t >= last_today + ABSORB_S and bac <= 0:
            break
        if t > midnight + 2 * 86400:
            break  # a guard; real drinks clear long before this

    # From half an hour before the day's first drink, starting from whatever
    # was still being cleared then (zero, unless the session ran on).
    begin = first_today - 30 * 60
    begin -= begin % _STEP_S
    carried = next((b for pt, b in reversed(series) if pt <= begin), 0.0)
    points = [(begin, carried)] + [(pt, b) for pt, b in series if pt > begin]
    peak = max(points, key=lambda p: p[1])

    drink_minutes = {s - s % _STEP_S + _STEP_S for s, _ in events}
    keep = [
        (pt, b)
        for pt, b in points
        if (pt - midnight) % _SAMPLE_S == 0 or pt in drink_minutes or pt == peak[0] or pt == points[0][0] or pt == points[-1][0]
    ]

    def iso(ts: int) -> str:
        return datetime.fromtimestamp(ts, tz).isoformat()

    # Buzzpoints within the curve's span, each with the estimate then: the
    # BAC at the end of the minute it was pressed in.
    at_minute = dict(series)
    end = points[-1][0]
    buzzes = []
    for _, _, e in _events():
        if e.get("kind") != "buzz":
            continue
        try:
            ts = int(e["t"])
        except (KeyError, TypeError, ValueError):
            continue
        if not begin <= ts <= end:
            continue
        bac_then = at_minute.get(ts - ts % _STEP_S + _STEP_S, 0.0)
        buzzes.append({"t": iso(ts), "h": round((ts - midnight) / 3600, 4), "bac": round(bac_then, 4)})
    buzzes.sort(key=lambda b: b["h"])

    return {
        "date": on.isoformat(),
        "weight_lb": round(weight_lb, 1),
        "peak_bac": round(peak[1], 4),
        "peak_at": iso(peak[0]),
        "sober_at": iso(points[-1][0]),
        "points": [{"t": iso(pt), "h": round((pt - midnight) / 3600, 4), "bac": round(b, 4)} for pt, b in keep],
        "buzzes": buzzes,
    }
