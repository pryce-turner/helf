# 0033 — The scale's body fat, anchored to DEXA

**Status:** Implemented 2026-12-10 — no migration

DEXA is the source of truth for composition. The BF720 is a bioimpedance
estimate: precise enough to follow direction, several points high in level.
0003 §4a anticipated exactly this ("calibrate instead") and set the rule this
plan keeps: the corrected value is **derived and displayed, never written back
into `metric` as if measured**.

## 1. What the two scans say

| Scan | DEXA body fat | Scale, same morning | Scale, ±7-day weighted | Offset used |
|---|---|---|---|---|
| 2026-03-10 | 17.25% | 23.4% | 23.48% (13 readings) | **−6.23** |
| 2026-12-10 | 18.82% | 24.4% | 24.02% (6 readings) | **−5.20** |

The bias is stable to about a point across nine months, so per 0003 §4a it is
a real calibration constant, with a small drift worth interpolating.

## 2. The model (`app/services/body_fat_calibration.py`)

- **Anchor per scan.** Offset = DEXA body fat − a weighted mean of the scale's
  readings within 7 days of the scan (weight `1 − days/8`). Not the single
  nearest reading: the scale's body fat moves ~0.23 points per pound of
  day-to-day weight (water, food), and every reading inherits the anchor's
  error. Readings after a scan count too, so a new scan's anchor firms up
  over its first week.
- **Between scans**, linear interpolation by date.
- **Before the first scan / after the last**, the nearest scan's offset is
  held. Every new weigh-in falls in the second case until the next scan,
  which then re-anchors everything since the previous one with no backfill.
- A scan with no scale reading within 7 days is not an anchor.
- Only `openscale` is calibrated. `manual` could be anything; a DEXA row is its
  own truth.

## 3. What is and is not adjusted

- **Body fat %** — calibrated. `fat_mass_lb` and `fat_free_mass_lb` are the
  scale's weight cut at the calibrated ratio.
- **Weight** — not. The DEXA total mass ran +2.9 lb (scan 5 h after the
  weigh-in) and +3.9 lb (1 h after) over the scale: clothes, food, time of
  day. Weighing is what a scale does accurately.
- **Muscle %, water %** — not. openScale's muscle is a percentage of a
  different model from DEXA's lean mass; they share no axis (0008).

## 4. Surface

- Every measurement carries `body_fat_pct_calibrated`, `fat_mass_lb`,
  `fat_free_mass_lb`; `body_fat_pct` stays the instrument's number.
- `/trends` adds `body_fat_pcts_calibrated` parallel to `dates`.
- `/stats` adds `latest_body_fat_calibrated`, `body_fat_calibrated_change`,
  `body_fat_offset`, `body_fat_offset_since`, `body_fat_offset_scans`.
- `GET /api/body-composition/calibration` lists the anchors and today's offset.
- The Body page plots scale body fat on the DEXA scale ("DEXA-anchored"), the
  raw reading in the tooltip and in the log's "Raw fat %" column.

## 5. Not done

- The MCP server reads raw SQL, so an agent sees raw `body_fat_pct`. A view
  would need a migration; the API's `/calibration` is the agent-readable form
  for now.
