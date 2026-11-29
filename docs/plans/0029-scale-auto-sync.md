# 0029 — Scale auto-sync in the Android app

**Status**: Built and unit-tested 2026-11-29; **never run against the scale** (§5). Needs a new APK (1.4).
**Revised 2026-11-29 (§9):** the always-pending connect kept the scale awake and connected, so the
sync now reads the scale **once a day at noon** instead. §1–§2 describe the first design.

The BF720 is read today by tapping Read scale in a browser (0015). That cannot
be automated there: Web Bluetooth needs a user gesture and dies with the tab.
The Android app (0025) already runs a foreground service and a native watch
sync, so the scale moves into it: step on the scale, and a few seconds later
the reading is in Helf, with nothing opened.

## 1. Why native, and why not poll

Everything in 0015 about the scale still holds. It sleeps until someone weighs
in, advertises only after a weigh-in, refuses connections on a sleeping
address, and keeps at most 30 readings, replaying them on request. Two
consequences:

- **There is nothing to poll.** The watch is polled because it is always
  there. A poll of the scale would dial an absent peripheral on a timer,
  which costs battery and finds nothing 99% of the time.
- **The page cannot do it.** 0025 §12 found the WebView freezes with the
  screen off, so the drain, like the watch's poll, has to be Java end to end,
  including the upload.

## 2. How the wake trigger works

`ScaleEngine` holds a pending `connectGatt(autoConnect=true)` to the scale's
address. With `autoConnect` the request lives in the Bluetooth controller's
filter accept list, not in the app: it costs nothing while the scale is
silent, needs no scan and no wake lock, and completes by itself the next time
the scale advertises, whenever that is. The foreground service keeps the
process there to take the callback. Then:

1. `awaitConnected` returns; a partial wake lock is taken (capped at 10 min).
2. `ScaleGattLink.discover()`, then `ScaleSync.sync(...)`: the drain (§3).
3. The link is closed, the wake lock released, and after a 30 s cool-down
   (so a scale still advertising is not drained twice) the request is armed
   again.

Failures back off 15 s doubling to 10 min and re-arm, so a Bluetooth restart
or a status-133 connect failure heals by itself. A request that has simply
waited is recycled hourly, in case Android dropped it silently; re-arming is
free. If Android kills the process, the service is `START_STICKY` and arms
again when it restarts; after a reboot or an app update it comes back when
Helf is next opened (`resumeScaleAutoSync()`), as the watch sync does. There
is no boot receiver.

**One service, two syncs.** `WatchSyncService` now runs while *either* the
watch poll or the scale sync is on, and stops when neither is
(`stopIfIdle`). The watch's alarm logic is untouched and runs only when the
watch is on; the scale has no alarm. The notification shows both. Its Stop
button stops both. Turning one off keeps the service for the other.

## 3. What was ported

| File (`frontend/android/app/src/main/java/app/helf/`) | Port of / role |
|---|---|
| `sync/Bcs.java` | `bcs.ts`: UUIDs, weight and body-composition decoders, 0xFFFF-is-unavailable, `toScaleReading`, `pairPackets`, the control-point and user-list decoders, every payload builder. Pure Java, no org.json; wall-clock stamps are kept field by field and never pass through a zone |
| `sync/ScaleSync.java` | `drainScale`: subscribe (measurements required, control point optional), best-effort Current Time, user list, **P01 or a fatal error**, consent with the stored code (refusal makes the scale display its code), P01's own profile into the slot, the vendor write that releases the history, quiet period / first-packet wait / 45 s ceiling. Over `ScaleLink`, `Api` and `Store` interfaces |
| `sync/ScaleGattLink.java` | `scale.ts`' plumbing over `BluetoothGatt`, shaped like `GattLink`: one operation in flight, one ordered notification queue. Indications for the User Control Point; authentication refusals retried for 30 s while Android bonds |
| `sync/ScaleEngine.java` | the arm loop, state, log, last result in SharedPreferences; the direct "read now" |
| `sync/HelfServer.java` | the scale's `GET /api/body-composition/stats` (reachability) and `POST /api/body-composition/sync/scale`, the web drain's endpoint and payload, so `UNIQUE (observed_at, source)` still deduplicates. **No backend change was needed** |
| `HelfScaleSyncPlugin.java` | the page's handle: `getState`, `pair`, `forget`, `start`, `resume`, `stop`, `syncNow`, and a `state` event. Registered in `MainActivity`; its presence is the feature check |
| `WatchSyncService.java` | runs for either sync, as above |

The same invariants as `scale.ts`, each with a JVM test: **P01 only**; the
only thing ever written to the User Control Point is consent `[02, 01, code]`
(there is no REGISTER_NEW_USER constant to write); a missing P01, or an empty
scale, is an error and never a reason to create one; the stored readings are
requested with the vendor write; a refused code stops before that request.

**Two deliberate differences from the web drain**, both because nobody is
watching:

- **Readings the scale handed over are kept until Helf accepts them.** The
  scale never sends a drain twice, and in the page a failed POST shows an
  error; here it would vanish. The drained readings are saved (as their JSON,
  in a string set, which also dedupes) *before* the upload and cleared after
  a 2xx; the next wake uploads them with whatever is new.
- **Truncated packets decode to null, not an exception.** `DataView` throws
  on a short read; the Java parsers return null and the packet is ignored.

Helf is asked whether it is reachable before the first write to the scale,
exactly as the page does, so a drain is never started with nowhere to put it.
A scale that hangs up after its replay counts as finished.

## 4. First-time pairing

`pairScaleNative()` scans (active, low-latency, which is what wakes a
sleeping BF720, as 0015 found for the chooser) for 30 s and takes the first
advertisement whose name starts `BF720` or that lists the Weight Scale
(0x181D) or Body Composition (0x181B) service. The user steps on the scale
first. The address and name are stored natively; the consent code stays in
the page's `saveCredentials` and is passed on each `start` / `syncNow`
(native keeps a copy to survive restarts). Android 12+ asks for Nearby
devices; below 12 a scan needs location, and the plugin asks for that
instead. Nothing here consents or writes to the scale: the first drain does,
at the next weigh-in, or at once with `readScaleNow` while the scale is awake.
`readScaleNow` pauses the pending request for its length, since two
connections to one scale confuse the stack.

## 5. The page's API (`frontend/src/lib/scaleSync.ts`)

`isScaleAutoSyncAvailable()` is Android with an APK that registers
`HelfScaleSync`; `needsAppUpdateForScaleSync()` is Android without it (the
`needsAppUpdateForBackground` pattern). Then `getScaleAutoSync()`,
`setScaleAutoSync(enabled, credentials)`, `pairScaleNative()`,
`forgetScaleNative()`, `readScaleNow(credentials)`,
`subscribeScaleAutoSync(listener)` and `resumeScaleAutoSync()` (call once at
launch). `createScaleAutoSync({ plugin, baseUrl })` is the injectable core the
tests drive with a fake plugin, as `nativeSyncRunner.test.ts` does. Like the
watch sync it is per device: turn it on only on the phone that is always on,
because the scale holds one connection.

## 6. What cannot be tested without the scale

Tested: the decoder and the whole drain against a simulated scale
(`BcsTest`, 30; `ScaleSyncTest`, 16, including no write before an unreachable
Helf, a kept-and-retried upload, a refused code, no P01, a silent consent, a
hang-up after replay), the TypeScript API (9), and a full Gradle compile of
the app. **Not tested, because it needs the scale and the phone:**

- that a pending `autoConnect` completes when the scale advertises after a
  weigh-in, and how long after; whether it survives Doze on the charger;
- the callback waking the process with the screen off (the wake lock is taken
  only once it arrives);
- the GATT sequence on the real BF720: indications on the control point,
  retry on bonding, whether it bonds at all on Android (no explicit
  `createBond` is made), and `WRITE_TYPE_DEFAULT` on the vendor
  characteristics;
- that the scale does not hang up mid-replay;
- the pairing scan filter on real advertisements (name or service; the
  scale's advertised name has only been seen through Chrome's chooser);
- the notification, Stop button and shared-service behaviour with both syncs
  on, and `START_STICKY` recovery.

## 7. Manual test procedure

Install APK 1.4 (versionCode 5). Open Helf on the phone that stays on.

1. With the watch sync **off**, call `pairScaleNative()` (Settings › Scale
   once wired), stepping on the scale just before tapping. Expect the scale's
   name and Android's Nearby devices prompt on first use.
2. Enter the consent code, then `readScaleNow` with the scale awake. Expect
   `synced`, the stored readings in Progress › Body, and, on a wrong code, the
   scale showing its own. Check the scale still has only its original users.
3. `setScaleAutoSync(true, ...)`. A notification "Waiting for the scale"
   appears. Lock the phone, wait 10 minutes, then step on the scale. Within
   about 30 s the notification should say it is reading, and the reading
   should be in Helf. Note the delay.
4. Weigh in twice within 30 s: the second is picked up at the next weigh-in.
   Weigh in with Helf's server unreachable (Tailscale off): the notification
   and `lastError` say so, `pendingReadings` is 1, and turning Tailscale on and
   weighing in again uploads both.
5. Turn the watch sync on as well: one notification mentions both; Stop from
   the notification stops both. Turn the watch off: the scale keeps running.
6. Toggle Bluetooth off and on and wait for the hour recycle, or reopen Helf;
   force-stop Helf, reopen it, and check it re-arms.

## 8. Risks

- **New APK required, no manifest change.** Everything the scale needs
  (BLUETOOTH_SCAN with `neverForLocation`, the connectedDevice service type,
  notifications) is already declared for the watch; the new Java and the
  `HelfScaleSync` plugin need a rebuild, and versionCode is now 5 / 1.4.
  An older APK reports `needsAppUpdateForScaleSync()` and keeps the Web
  Bluetooth button.
- **Android permission prompts**: the first `pair` / `start` asks for Nearby
  devices (and notifications on 13+).
- **The Stop button now stops the scale too**, which is a behaviour change
  for anyone using only the watch sync (nothing, since the scale is off by
  default).

## 9. Revision: one read a day, at noon (2026-11-29)

In use, the pending `autoConnect` of §2 did not wait quietly. The scale stayed
on with the connection held, because the request re-armed 30 s after every
drain and reconnected while the scale still advertised. The user asked for one
fetch a day at noon, so that is all `ScaleEngine` does now:

- **An exact wall-clock alarm** (`RTC_WAKEUP`, `setExactAndAllowWhileIdle`,
  inexact when exact alarms are refused, like the watch's poll) fires at the
  next 12:00 local time. It starts `WatchSyncService` with
  `ACTION_SCALE_READ` (request code 3, a foreground-service PendingIntent).
  `ScaleEngine.nextReadAt` computes the time and is JVM-tested, DST included.
- **One direct connect** (`autoConnect=false`, 30 s), the same drain and
  upload as before, then the link is closed and tomorrow's alarm is set.
  Nothing is held between reads. If the scale does not answer, the result is
  "did not answer at noon" and nothing is retried before the next day. The
  scale keeps up to 30 readings, so a day's weigh-ins wait on it.
- **Gone:** the arm loop, the hourly recycle, the 30 s cool-down and the
  backoff. `ensureArmed()` now just (re)sets the alarm on every service start,
  so a `START_STICKY` restart or reopening Helf still recovers it.
- **The page** shows "Reads the scale daily at noon" and the next read time
  (`nextReadAt` in the state). Status is `off`, `waiting` (alarm set) or
  `syncing`; `retrying` is only kept for APK 1.4.
- The service still runs while the scale sync is on, so the notification
  stays. The tap-to-read path (`syncNow`) is unchanged.

**Open question for the first noon:** §1 says a sleeping BF720 refuses
connections, and the scale may well be asleep at noon. If the noon read keeps
reporting "did not answer", a scheduled read cannot work on its own, and the
choice is between this and the weigh-in trigger, with a fix for its
keep-alive.

Needs APK 1.5.
