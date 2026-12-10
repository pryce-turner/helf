"""Anchor the scale's body fat to DEXA (plan 0033).

Bioimpedance is precise but not accurate: the BF720's body fat follows the
body's direction faithfully and reads several points high. On 2026-03-10 it
read 6.15 points above the DEXA scan taken the same morning, on 2026-12-10
5.58. Each scan is a measurement of that bias, and a scan is the truth for
composition, so every scale reading is shown shifted by the bias in force on
its date.

The shift is **derived at read time and never stored**. Plan 0003 §4a is
explicit that a corrected value must not be written back into `metric` as if
it were measured, and computing it on read has a second benefit: when the
next scan arrives, every reading since the last one is re-anchored without a
migration or a backfill.

How the bias is measured and carried between scans:

- **At a scan**, the scale side of the comparison is not the one reading
  nearest the scan but a weighted mean of the scale's readings within
  ``WINDOW_DAYS`` of it, weighted down linearly with distance. A single
  bioimpedance reading moves a point or more with hydration from one day to
  the next (about 0.23 points per pound of scale weight in this history), and
  the whole history inherits whatever error the anchor has, so the anchor
  should not rest on one morning's water. Readings after the scan count as
  well as readings before, so the anchor of a recent scan firms up over its
  first week.
- **Between scans** the bias is interpolated linearly by date: the two scans
  disagreed by about a point, and nothing says the change happened on either
  day.
- **Before the first scan and after the last** the nearest scan's bias is
  held. The second case is every new weigh-in.

Only body fat is calibrated. Weight is not: a scale weighs, which is the one
thing it does accurately, and the DEXA total mass differs from it mostly by
clothes, food and time of day (+2.9 lb on a scan 5 hours after the weigh-in,
+3.9 lb on one an hour after). Muscle % is not either: openScale's figure is
skeletal muscle as a fraction of weight, DEXA reports lean mass, and the two
are different quantities with no shared axis.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from datetime import date as Date
from typing import Iterable, Mapping

DEXA_SOURCES = frozenset({"bodyspec", "dexafit"})
# The instruments that get calibrated. Only the BF720; a hand-typed `manual`
# entry could have come from anything.
SCALE_SOURCES = frozenset({"openscale"})

WINDOW_DAYS = 7


@dataclass(frozen=True)
class Anchor:
    """One DEXA scan, compared with what the scale read around it."""

    date: str
    source: str
    dexa_body_fat_pct: float
    scale_body_fat_pct: float
    scale_readings: int
    # Added to a scale reading to put it on the DEXA scale. Negative: the
    # scale reads high.
    offset: float

    def as_dict(self) -> dict:
        return asdict(self)


def _day(value: str) -> Date:
    return Date.fromisoformat(value[:10])


def _float(value) -> float | None:
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def build_anchors(measurements: Iterable[Mapping]) -> list[Anchor]:
    """One anchor per DEXA scan that has scale readings within the window.

    A scan with no scale reading near it says nothing about the scale and is
    skipped rather than guessed at.
    """
    scale: list[tuple[Date, float]] = []
    scans: list[tuple[Date, str, str, float]] = []
    for m in measurements:
        bf = _float(m.get("body_fat_pct"))
        if bf is None or not m.get("date"):
            continue
        if m.get("source") in SCALE_SOURCES:
            scale.append((_day(m["date"]), bf))
        elif m.get("source") in DEXA_SOURCES:
            scans.append((_day(m["date"]), m["date"][:10], m["source"], bf))

    anchors = []
    for day, day_str, source, dexa_bf in sorted(scans):
        total_weight = 0.0
        weighted = 0.0
        count = 0
        for reading_day, bf in scale:
            distance = abs((reading_day - day).days)
            if distance > WINDOW_DAYS:
                continue
            weight = 1 - distance / (WINDOW_DAYS + 1)
            total_weight += weight
            weighted += weight * bf
            count += 1
        if count == 0:
            continue
        baseline = weighted / total_weight
        anchors.append(
            Anchor(
                date=day_str,
                source=source,
                dexa_body_fat_pct=dexa_bf,
                scale_body_fat_pct=round(baseline, 3),
                scale_readings=count,
                offset=round(dexa_bf - baseline, 3),
            )
        )
    return anchors


def offset_on(anchors: list[Anchor], day: str) -> float | None:
    """The bias in force on `day`, or None with no anchor to go on."""
    if not anchors:
        return None
    d = _day(day)
    first, last = anchors[0], anchors[-1]
    if d <= _day(first.date):
        return first.offset
    if d >= _day(last.date):
        return last.offset
    for before, after in zip(anchors, anchors[1:]):
        start, end = _day(before.date), _day(after.date)
        if start <= d <= end:
            span = (end - start).days
            if span == 0:
                return after.offset
            frac = (d - start).days / span
            return before.offset + frac * (after.offset - before.offset)
    return last.offset  # unreachable with sorted anchors


def calibrated_body_fat(
    anchors: list[Anchor], source: str | None, day: str, body_fat_pct
) -> float | None:
    """A reading's body fat on the DEXA scale.

    A DEXA scan is its own truth. A scale reading is shifted by the bias on
    its date. Anything else, or a scale reading before there is a scan to
    anchor it, has no calibrated value: showing the raw number under a
    calibrated label would be the one silent lie this exists to prevent.
    """
    bf = _float(body_fat_pct)
    if bf is None:
        return None
    if source in DEXA_SOURCES:
        return bf
    if source not in SCALE_SOURCES:
        return None
    offset = offset_on(anchors, day)
    if offset is None:
        return None
    return round(bf + offset, 2)


def annotate(measurement: dict, anchors: list[Anchor]) -> dict:
    """Add the DEXA-anchored fields to one shaped measurement, in place.

    `fat_mass_lb` and `fat_free_mass_lb` come from the calibrated percentage
    and the measurement's own weight, so a scale reading's split is the
    scale's weight cut at the DEXA-anchored ratio.
    """
    calibrated = calibrated_body_fat(
        anchors,
        measurement.get("source"),
        measurement.get("date") or "",
        measurement.get("body_fat_pct"),
    )
    weight = _float(measurement.get("weight"))
    measurement["body_fat_pct_calibrated"] = calibrated
    if calibrated is not None and weight is not None:
        fat = weight * calibrated / 100
        measurement["fat_mass_lb"] = round(fat, 2)
        measurement["fat_free_mass_lb"] = round(weight - fat, 2)
    else:
        measurement["fat_mass_lb"] = None
        measurement["fat_free_mass_lb"] = None
    return measurement
