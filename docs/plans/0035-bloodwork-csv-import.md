# 0035 — Bloodwork from lab CSV exports

**Status:** Implemented 2026-12-11 — no migration

Plan 0001 §5 left `v_blood_results` unbuilt for want of a data source. The
source is now the lab's export: a zip of CSVs, one per test, a row per marker
(`marker,value,unit,reference_range,status,time`). Settings › Bloodwork takes
the zip (or one CSV), the server unzips, parses and dedups.

## 1. Storage: the tall model, no new tables

| What | Where |
|---|---|
| The CSV, whole, with each row's reported range and status | `document`, `kind='bloodwork_csv'`, `source='rythm'`, `external_id` = SHA-256 of the bytes |
| One test date | `observation`, `source='rythm'`, `observed_at` = the date at midnight |
| One result | `metric`, linked to its document; `text_value` for censored values (`<0.5` is value 0.5, text `<0.5`) |
| The marker | `metric_def`, created on first sight with the unit and first reference range; description "Blood marker: <label>" |

Names follow ADR-0003, unit in the name: `apob_mg_dl`, `hs_crp_mg_l`,
`hematocrit_pct` (`pct` reads as `%`), unitless ratios keep their own name
(`ldl_apob_ratio`). A parenthetical alias is dropped from the name and kept in
the description. A marker whose unit changes becomes a second series; a name
already defined in another unit is reported and skipped, never mixed.

## 2. Dedup

An export carries the whole history every time, so re-uploading is normal.

1. **File** — an identical CSV is already a `document`; nothing is read.
2. **Result** — `observation` is unique per (date, source) and `metric` per
   (observation, name). A held result with the same value counts as a
   duplicate; a different value is a **conflict**: reported, and the held value
   stays. Nothing is overwritten by an upload.

One transaction per CSV, so a bad file is reported and the rest land. A zip
is capped at 500 CSVs, 5 MB each and 50 MB unpacked; the upload at 20 MB.

## 3. Surface

- `POST /api/bloodwork/import` — the raw file as the body (`X-Filename`
  header). Raw rather than multipart because no multipart parser is installed.
- `GET /api/bloodwork/` — tests newest first, each result with the range and
  status it was reported with.
- Settings › Bloodwork — upload, a per-upload summary (imported, already held,
  duplicates, new markers, conflicts, errors), and what is on file with the
  latest test's out-of-range markers.

First real export: 9 tests (2025-12-05 to 2026-11-10), 208 results, 29
markers; a second upload wrote nothing.

- Progress › Biomarkers (2026-12-13) — a chart per marker on one shared time
  axis, over the lab's range, grouped by panel, with an out-of-range filter and
  a table of every result. Frontend only, from `GET /api/bloodwork/`. A flag is
  the lab's `status`, not a comparison with the printed range: the lab rates
  some results outside that range `optimal` (remnant cholesterol,
  triglycerides/HDL), and the card says so when that happens. Grouping is
  `GROUPS` in `lib/biomarkers.ts`; a marker it does not know lands in "Other".

## 4. Not done

- `v_blood_results` for the agent: the raw SQL path can already read
  `metric` joined to `observation` where `source = 'rythm'`.
