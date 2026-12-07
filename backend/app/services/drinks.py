"""Drinks logged on the watch (plan 0027), read from the mirror.

The Drinks app writes one small JSON file per event under
``/Apps/<app>/Log/YYYYMMDD/HHMMSS[-n].json``; Helf's poll mirrors them into
``data/una/files/`` (``watch_store``). Here they are read back for the
calendar: every drink with its time, volume and strength, minus the ones an
``undo`` event names.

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
