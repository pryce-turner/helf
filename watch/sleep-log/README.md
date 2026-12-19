# SleepLog — UNA Watch app

A headless background app (packed as an autostarted Glance, the only GUI-less
type the SDK allows; its tile shows the mode) that records heart rate and
wrist motion while you are probably asleep, reduces the motion to Walch
activity counts as it goes, and leaves the result in hourly files for Helf to
fetch over Bluetooth. It also runs a smart alarm. The reasoning and the rules
are in [`docs/plans/0024-sleep-from-the-watch.md`](../../docs/plans/0024-sleep-from-the-watch.md)
and [`0031-sleep-streams-and-smart-alarm.md`](../../docs/plans/0031-sleep-streams-and-smart-alarm.md).

## What it does

| Mode | Sensors | Written |
|---|---|---|
| Idle (always) | accelerometer at 1 Hz, batched every 5 minutes; worn and steps once a minute, batched every 5; charger, motion state | one `MINUTE` summary a minute, plus state changes |
| Recording | accelerometer ~50 Hz (batched every 8 s), heart rate at 1 Hz (the sensor's maximum, batched every minute) | heart rate (2 bytes a second), a Walch activity count every 15 s, a 3-axis motion summary every 30 s, battery every 10 min; in hourly chunks |

- **Starts recording** after 18 of 20 still minutes while worn and off the charger.
- **Stops** on waking (6 of 8 restless minutes), sustained walking (100 steps
  within 10 minutes), 5 minutes off the wrist, the charger, or after 14 hours.
  Rolling over in bed does not stop it.
- **Raw recording** (full-rate acceleration and per-sample HR, as 1.2.0 wrote
  always) only when `alarm.json` says `"raw": true`. About 90 KB a night
  without it, 8 MB with it.

The **activity count** (`ActivityCount.*`) is Walch et al. 2019's, computed
as the samples arrive: Z resampled to 50 Hz, a 3–11 Hz Butterworth band-pass
run forward and backward, binned, the peak bin per second summed over 15 s.
It matches Walch's own scipy code count for count (plan 0031 §3), and
training runs this same C++ (`Tests/count_cli.cpp`), so it is the one
implementation. Change it and the model has to be retrained.

The **smart alarm** (`AlarmPolicy.*`) arms in the window before the alarm
time and rings at the first arousal (movement with heart rate up over the
previous 20 minutes, or either alone for a minute), or at the alarm time
regardless. It vibrates every 10 s and stops after 20 steps, the watch coming
off, or 5 minutes; there is no screen to dismiss it on. Every arm, ring and
stop is an `ALARM` record.

**Settings** come from `alarm.json` in the app's folder, which Helf writes
over Bluetooth from Settings › Sleep (`SleepConfig.*` parses it). The app
rereads it within 5 minutes of it changing. No file means no alarm and no raw.

A **battery log** rides in the same files (plan 0024 §11): the app version at
the top of every file, and a battery entry (level, charging, voltage) when a
recording starts and stops (with the reason) and every 10 minutes while
recording (1.3.0; 1.2.0 logged only start and stop, 1.1.0 also at app start
and every 30 minutes idle). Helf serves it at `GET /api/watch/battery-log`.
The app's version is `BUILD_VERSION` in the CMakeLists; bump it when the app changes.

Files go to the app's own folder: `Sleep/YYYYMMDD/HHMMSS.bin`, which the file
transfer service shows as `/Apps/<app folder>/Sleep/…`. A chunk is written as
`.part` and renamed to `.bin` when complete, and Helf only fetches `.bin`. The
newest 14 days are kept on the watch. The format is in
[`Software/Libs/Header/Format.hpp`](Software/Libs/Header/Format.hpp).

## Battery (1.4.0)

Every sensor batch wakes the service, so each latency is as long as its
consumer allows (`Service.hpp`, "Sensor rates"). The sampling rates, and so
the data, are what they were; only the batches are bigger. Wake-ups per hour
went from about 310 to 40 idle and from about 4,600 to 600 recording.

- The SDK delivers a batch when its queue fills, at most 500 samples, so a
  latency is never more than 500 sample periods (accelerometer 8 s at 50 Hz
  is 400).
- A recording now starts up to 5 minutes later than the rule is met, because
  idle minutes arrive five at a time.
- While the smart alarm is armed or ringing, HR goes back to 5 s batches and
  touch and steps to 30 s. `AlarmPolicy::hrUp()` needs 20 of the last 30 s of
  HR, and 20 steps should stop the alarm promptly. Only HR, touch and steps
  reconnect, so the count and motion epochs run on uninterrupted.
- The glance tile refreshes every 5 s at most, and `alarm.json` is checked
  every 5 minutes (was every minute).

To check a night: each `EPOCH` record should still show about 1,500 samples.
If it shows fewer, the watch's queue is smaller than the SDK's and
`kRecAccelLatencyMs` has to come down.

## Layout

Follows the SDK's example apps (GlanceSteps: a service, no GUI).

```
watch/sleep-log/
  Software/App/SleepLog-CMake/CMakeLists.txt   the app build
  Software/Libs/Header, Source                  the code
    Service.*        SDK plumbing: sensors, files, config, vibration, the loop (watch-only)
    SleepPolicy.*    when to record — pure, host-tested
    ActivityCount.*  Walch activity counts — pure, host-tested against scipy
    AlarmPolicy.*    when to ring and stop — pure, host-tested
    SleepConfig.*    alarm.json parser — pure, host-tested
    RecordWriter.*   the file format encoder — pure, host-tested
    Format.hpp       the format, shared contract with Helf's decoder
  Tests/                                        host tests (g++, no SDK), count_cli
  Output/                                       built .uapp lands here
```

## Build and install

Normally nothing to do by hand: the `helf-watch-app` compose service builds it
on every `up` (Dockerfile `watch-build`, newest SDK and Arm toolchain) and
publishes it to `data/watch-apps/`, and the Watch page installs it over
Bluetooth: **Install on watch**, then **Restart watch** (plan 0026).

By hand, it needs the UNA SDK set up as in its `Docs/sdk-setup.md` (Arm GNU Toolchain
14.3+, CMake 3.21+, Python 3) and `UNA_SDK` pointing at it.

```bash
cd watch/sleep-log/Software/App/SleepLog-CMake
cmake -B build -G Ninja      # or your usual generator
cmake --build build
# → watch/sleep-log/Output/SleepLog.uapp (or as una-app.cmake names it)
```

Or install over USB: copy it to `/Apps/SleepLog/SleepLog.uapp` (that folder,
so the Bluetooth installer finds and replaces it later), eject, and restart the
watch. Being autostart, it starts at the next boot or on leaving USB mode.

## Host tests

```bash
make -C watch/sleep-log/Tests                    # policy, encoder, count, config, alarm
make -C watch/sleep-log/Tests fixture            # regenerate backend/tests/fixtures/sleep_log_v2.bin
make -C watch/sleep-log/Tests build/count_cli    # the count as a host program, for training
```

Run `fixture` after any format change and commit the result: Helf's decoder
test reads that file, which is what keeps the two sides in step.

## First night on 1.3.0: what to check

1. Settings › Sleep says "On the watch since …" after Save (the phone wrote
   `alarm.json` and the watch's CRC matched).
2. A recording's chunks are about 10 KB an hour, not 1.4 MB, and Helf's
   Settings › Sleep lists the night as scored.
3. The battery log has an entry every 10 minutes through the night; compare
   mV/h with 1.2.0's ~9 mV/h.
4. The alarm: an `armed` at the window's start, a `ring` (and why), a `stop`
   (and why). Does the vibration wake you?
