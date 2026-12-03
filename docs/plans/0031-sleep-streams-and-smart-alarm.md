# 0031 — Sleep streams on the watch, stages in Helf, and a smart alarm

**Status**: In progress — built and tested 2026-12-02 (§10): Sleep Log 1.3.0, the
model, scoring, Settings › Sleep; nights into `metric` 2026-12-03 (§11). Not yet
installed on the watch or run for a night.

Replaces 0024's "the watch keeps raw data; every calculation is in Helf"
(§2, §8) with a split: the watch reduces the night to the two streams Walch's
method is built from, Helf turns those into stages, and the watch runs a smart
alarm on the same data in real time. Settled with the user on 2026-12-01/02.

## 1. Why

The battery reading of 2026-12-01 (0024 §11) put a recording night at roughly
2× the idle drain. The sampling rates are not the cost: any HR subscriber puts
the optical sensor in continuous mode, and the kernel already runs the
accelerometer at 50 Hz for its own motion correction (`SensorBody.cpp`,
`kXLRate = 50`). What is left is ~8.2 MB a night written to flash and moved
over Bluetooth. The user does not need raw data off the watch at any regular
interval, so the watch stops producing it.

## 2. The split

Walch's features (re-read from `ojwalch/sleep_classifiers`, `source/`) need
the whole night: HR is mean-subtracted and divided by the night's 90th
percentile, and every feature is a window of ±285 s around the epoch. So they
cannot be finished on the watch as the night goes. Their **inputs** can:

| Stream | Computed on the watch | Size |
|---|---|---|
| Activity count, every 15 s | Z axis, resampled to 50 Hz, 5th-order Butterworth band-pass 3–11 Hz run forward and backward, `abs`, 128 bins over 0–5 g, max per second, summed over 15 s, `(c − 18) × 3.07` clipped at 0 | ~0.5 KB/h |
| HR, every second | As now: bpm and trust level | ~3.6 KB/h |
| Motion summary, every 30 s | 3-axis: mean sample-to-sample change, samples over `activeDeltaMg` | ~0.5 KB/h |

The motion summary is not used by Walch. It is there because the count is
lossy (Z only, peak per second), and a later model should not find the older
nights missing everything else.

Helf does the rest: interpolation to 1 s, the Gaussian count smoothing, the DoG
filter and normalisation of HR, the windows, the time feature, the classifier.
The model, thresholds and features stay changeable and past nights can be
re-scored.

**The forward-backward filter** runs in blocks: forward continuously, backward
over each 60 s block plus 10 s of look-ahead that is then discarded. The
filter's response dies out well inside 10 s, so this matches whole-night
`filtfilt` to within rounding; counts lag by about 70 s. Second-order sections
in float32.

## 3. One implementation of the count

The model is trained on counts made from PhysioNet's raw acceleration and is
fed counts made on the watch. If the two differ, the model's input shifts
silently. So there is **one** implementation, the watch's C++
(`ActivityCount`, host-testable like `RecordWriter`), and training runs it
compiled for the host over the PhysioNet nights. Walch's own Python (scipy
`butter` + `filtfilt`) is a one-time reference check of that C++, not
something kept in step. A fixture (raw z in → counts out) pins it; changing it
means retraining.

## 4. On the watch

- **Format v3** chunk records: `COUNT` (15 s), `EPOCH` (30 s motion summary),
  HR as now, and the existing mode, battery, touch, steps, charging and motion
  records. No `ACCEL` records unless raw is on.
- **Raw recording** stays in the code behind `"raw": true` in the config (§6),
  off by default. Used for validation nights; the files stay on the watch and
  are fetched only on request.
- **Chunks** of an hour while recording, not 10 minutes: the sync is hourly
  (§7) and a chunk is only fetched once closed.
- **Flush** every 5 minutes, not every minute. A reboot loses at most 5 minutes
  of streams.
- **Battery** logged every 10 minutes while recording again (dropped in
  `94af8c0`), so the saving can be measured as mV/h.

## 5. Smart alarm

Kernel facts (read 2026-12-02):

- `REQUEST_VIBRO_PLAY` and `REQUEST_BUZZER_PLAY` are handled in
  `AppInstance::appMsgHandler` for any app, with no foreground check. The
  buzzer deliberately ignores mute for app-produced cues. A pattern is a short
  list of effect + pause, so a long alarm is re-sent in a loop.
- `REQUEST_APP_RUN_GUI` lets a service bring its GUI to the front.

The rule, in `SleepPolicy`-style host-tested code (`AlarmPolicy`):

- The window is `[target − window, target]` (default 30 min) on enabled days.
- In the window, ring at the first **arousal**: motion over a threshold in the
  last 30 s, and the 30 s HR mean at least `hrRiseBpm` (default 5) over the
  median of the previous 20 minutes. Either one alone for longer
  (`sustainedS`) also counts.
- Ring at `target` regardless: whether recording or not, whatever the
  streams say. An alarm that can fail to ring is worse than a dumb one.
- Ring up to 5 minutes or until dismissed. The loop waits no longer than the
  time to the next deadline, not the usual 30 s.
- Every alarm writes an `ALARM` record (window start, ring time and why,
  dismissal), so the rule can be judged against the night it ended.

Deep sleep is rare in a morning window; the useful signal is the brief
arousals between light sleep and REM, which show in bpm and motion (05:30 and
06:50–07:20 in the night of 2026-11-29/30). Beat-to-beat data would add
reliable deep-vs-light; it is not available to apps (0024 §1) and not needed
for this.

## 6. The config file

`alarm.json` in the app's folder (`/Apps/SleepLog/alarm.json`), written by
Helf, read by the service at start and whenever its modification time
changes (checked each loop):

```json
{"v": 1, "alarm": {"enabled": true, "time": "06:45", "days": [1,2,3,4,5],
 "windowMin": 30, "hrRiseBpm": 5}, "raw": false}
```

Local time; the watch's own clock decides the day. A missing or unreadable
file means no alarm and no raw, logged once.

**Write scope.** 0026 §3 limits writes to `/Apps/<folder>/<name>.uapp`. This
adds exactly one path, `/Apps/SleepLog/alarm.json` (written as `.part`, then
moved), and nothing else.

## 7. Helf

- **Settings › Sleep**: alarm on/off, time, days, window; raw recording for the
  next night. Stored server-side as a file under `data/una/` (no migration).
  Save also triggers an immediate sync from the app, so a change made at
  bedtime arrives before the window.
- **Native sync (0025 §12)**: polls hourly while recording (was 15 min), and on
  any connection writes `alarm.json` if its digest differs from Helf's copy.
- **Backend**: v3 decoding; Walch features from the streams; the model trained
  on PhysioNet (31 subjects, wake/NREM/REM) with counts from the host-built
  C++, shipped as coefficients; the night view (0024 §6 step 3) gains stages
  and alarm events.
- **Metrics** (sleep time, onset latency, WASO, REM/NREM minutes) need new
  `metric_def` rows: a migration, asked for before it is written.

## 8. Order

1. `ActivityCount` in C++ with host tests; reference check against scipy on
   PhysioNet and on the raw night of 2026-11-29/30.
2. Training on PhysioNet with the C++ counts; leave-one-subject-out results
   compared with the paper.
3. Format v3 on the watch, raw behind the flag; decoder and fixture together.
4. Settings › Sleep, `alarm.json`, the write in the native sync.
5. `AlarmPolicy` and the vibration loop.
6. Night view with stages; metrics after the migration is agreed.

## 9. Open

- **Dismissing.** SleepLog is a Glance, packed without a GUI (a Utility must
  have one, per `app_merging.py`). Whether a Glance can also carry a GUI for
  `REQUEST_APP_RUN_GUI` is untested. If not: SleepLog becomes an autostarted
  Utility with a small GUI (autostart works for any type,
  `App::Manager::autoRun`) and loses the glance tile, or dismissal is motion
  (sustained movement or steps).
- **Whether the vibration wakes the user.** Only a night answers it; the
  buzzer is the fallback.
- **Domain shift.** Apple Watch counts and HR versus this watch's. Per-night
  normalisation is the defence; the night view is the check.
- **Time feature.** Walch's counts from the first epoch, which was lights-out
  in the study. Here recording starts after 18 still minutes, so epoch 0 is
  the first still minute of the idle lead-in.

## 10. Built, 2026-12-02

What landed, and where it differs from the sections above.

**The count is exact.** `ActivityCount` (C++) against Walch's own scipy code
on the raw nights of 2026-11-28/29, 11-29/30 and 12-01/02: 5,093 15-second
periods, every one identical. 15 s blocks with 5 s of look-ahead for the
backward pass (§2 said 60 + 10; the filter's impulse response is below 1e-9
after 5 s). A host test pins it on a fixed integer signal against sums
computed with scipy.

**Features are exact too.** `sleep_features.py` is plain Python (the API image
has no numpy) and matches Walch's numpy feature code to 1e-12 on PhysioNet
subjects (`train_sleep_model.py --check`), Walch's padding quirk in
`convolve_with_dog` included. Training imports this module, so the model is
fitted on the numbers Helf computes.

**The model.** Leave-one-subject-out over the 31 PhysioNet subjects, counts
from the host-built C++:

| | Rule | Accuracy | κ | Wake ✓ | NREM ✓ | REM ✓ | Sleep/wake |
|---|---|---|---|---|---|---|---|
| Logistic regression | Walch's 0.5 / 0.35 | 0.515 | 0.204 | 0.51 | 0.44 | 0.80 | 0.908 |
| Neural net (15-15-15) | Walch's 0.5 / 0.35 | 0.580 | 0.305 | 0.71 | 0.51 | 0.79 | 0.894 |
| Neural net | tuned 0.625 / 0.45 | **0.651** | **0.337** | 0.65 | 0.65 | 0.66 | 0.920 |

Walch's REM threshold was set for unweighted probabilities; with the balanced
class weights his own code uses, it calls too much REM (NREM 0.51). The
shipped thresholds were chosen on the same held-out probabilities, so that
row is somewhat optimistic. Shipped: the neural net, `sleep_model.json`, with
eight rows of sklearn's own output that `test_sleep_scoring` checks the
plain-Python inference against.

**Format: no version bump.** The four new records (HR_BLOCK, COUNT, EPOCH,
ALARM) are length-prefixed, which v2 already lets a decoder skip. Files stay
version 2; §4's "format v3" was not needed.

**Dismissing the alarm** (§9): by steps (20 since it started ringing), taking
the watch off, or a 5-minute timeout. Motion cannot be used: the vibration
moves the accelerometer. A screen to dismiss on is still open. The buzzer is
opt-in (`"buzzer": true`, after a minute of vibration).

**Writing `alarm.json`** is done from the page, not the native poll (§7): Save
in Settings › Sleep writes it straight away through the connector, over a
session (`FtsConfigWriter`) that may write `/Apps/SleepLog/alarm.json` and
its `.part` and nothing else, verified by the watch's DIGEST, then reported
to Helf (`POST /api/watch/sleep/settings/pushed`). The native Java sync stays
read-only. If the watch is out of reach, the settings wait in Helf and the
page offers "Send to watch".

**Sync interval.** Not changed in code: it is the existing Watch setting, and
60 min is one of its choices. Set it to 60 for this plan's saving.

**Nights before 1.3.0** have raw acceleration and no counts. They are listed
(`raw_only`) but not scored; Helf has no count implementation of its own, on
purpose (§3).

**API** (`/api/watch/sleep/…`): `settings` (GET, PUT), `settings/pushed`
(POST), `nights?days=` and `nights/{YYYY-MM-DD}` (the evening's date). Scored
on demand from the mirror and cached in memory; no tables, no migration. The
metrics of §7 still wait on a migration.

**Built for the watch**: the Dockerfile's `watch-build` stage, run on a scratch
copy, produced `SleepLog_1.3.0.uapp` (36 KB) with the host tests passing inside.
Not installed.

**Your nights, scored** (counts from the C++ over the raw files of 1.2.0, so
what 1.3.0 would have sent): 11-28/29 7 h 52 m asleep, 11-29/30 5 h 08 m,
12-01/02 6 h 18 m. Each opens with a long NREM stretch and has more REM
toward morning; the stir seen at 05:30 on 11-29/30 (0024's look at that
night) comes out as wake, and each ends in wake at getting up. REM is 30–34%
of sleep, above the usual 20–25%: likely the domain shift of §9, and the
first thing to watch.

## 11. Metrics, 2026-12-03

Asked for by the user. Migration `cf5a55d2c5f7` (definitions only, no table
changes; backup `data/helf.db.pre-0031-sleep-metrics.bak` taken first) adds
`sleep_rem_minutes`, `sleep_nrem_minutes`, `sleep_wake_minutes`,
`sleep_waso_minutes`, `sleep_recorded_minutes`, `sleep_efficiency_pct` and
`sleep_hr_avg_bpm`, and gives the long-empty `sleep_hours` its meaning:
hours asleep, NREM plus REM. Onset latency is left out: recording starts
after ~18 still minutes, so it is ~0 by construction.

`sleep_metrics.py` writes one observation a night, source `sleeplog`,
stamped at the last scored epoch (the wake-up), so a night lands on the
morning's date. The values come from a `document` (kind `sleep_night`,
`external_id` the evening date) holding the summary and the model. Each
stored Sleep chunk re-derives its own night after the response; a night
synced hourly is written partial and then completed in place (the same
observation, moved to the new end; unchanged values are not rewritten, so
the audit log stays quiet). `POST /api/watch/sleep/record?days=N`
re-derives by hand, after a retrained model or as a backfill.

## 12. Where it shows, 2026-12-03

Moved out of Settings at the user's request: sleep is daily data, not setup.

- **Progress › Sleep** (`/progress/sleep`, `pages/Sleep.tsx`): averages, a
  bar per night (NREM, REM, awake, on the morning it ended), heart rate
  asleep, and the nights list with the stage chart; 14, 30 or 90 days.
- **Day view**: a card above the sets with the night that ended that
  morning (stage chart, headline numbers, the alarm), absent when there is
  none (`components/sleep/LastNightCard.tsx`).
- **Settings › Sleep** keeps the alarm and raw recording only.

Night summaries gained `hr_avg_bpm` (mean HR over sleep epochs), which the
`sleep_hr_avg_bpm` metric now takes from.
