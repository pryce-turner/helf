# 0032 — Beat-to-beat intervals from a kernel fork

**Status**: Proposed 2026-12-03

Light versus deep sleep, and a sharper REM, from the watch's own optical
sensor. The UNA kernel already links PixArt's HRV algorithm and never calls
it; a small fork of the public kernel would run it during sleep and hand the
beat intervals to Sleep Log. Builds on 0031 (the watch reduces, Helf scores)
and closes 0024 §8's "Light vs deep sleep" item, whose second road this is.

## 1. Why

0031 scores wake / NREM / REM from 1 Hz heart rate and wrist motion. That is
the ceiling for those inputs: what separates deep from light sleep, and much
of what marks REM, lives in the timing between single beats and in breathing.

- **Deep sleep (N3)**: vagal dominance; slow, regular breathing, and the heart
  follows each breath (respiratory sinus arrhythmia), a strong 3–6 s
  oscillation in beat timing.
- **Light sleep (N2)**: the same, weaker and less regular.
- **REM**: irregular breathing, the vagal effect drops, sympathetic bursts;
  beat timing erratic over seconds.

A bpm value is averaged over several beats, which removes that oscillation
before it can be sampled, and one whole bpm at 45 bpm is ~30 ms, the size of
the whole effect. Reading bpm faster does not bring it back. The input that
does is beat-to-beat intervals (RRI), and breathing rate.

## 2. What the firmware has (read 2026-12-03)

From the public kernel (`una-kernel-public`) and the UNA SDK:

| Finding | Where |
|---|---|
| The optical sensor is a PixArt **PAH8316**, run in profile `PAH831X_PPG_REG_SETTING_1`: 20 Hz, both green LEDs, for PixArt's heart-rate algorithm (HRD) | `Software/Libs/Source/Hardware/PAH8316LS/PAH8316LS.cpp` (`pah831x_sensor_start`) |
| The firmware's vendor library includes **PixArt HRV V3131**: beat-to-beat intervals online (`HHRVGetOnlineRRI`, with a time point and `HHRVGetOnlineRRIConfidenceLevel`), RMSSD, SDNN, LF/HF, a quality and noise rate, its own HR, and a **respiration-rate** algorithm (`RESP*`) | `Software/ThirdParty/VendorLib/include/pixart/alg/pxialg_hrv_v3.h`; `VendorLib/README.md` |
| HRV wants its own profile, `PAH831X_PPG_REG_SETTING_3`: 25 Hz, one green LED | `VendorLib/README.md`, profile table |
| **Nothing in the kernel calls the HRV algorithm** | no reference outside `VendorLib/` |
| The SDK defines `HEART_BEAT` ("beat peak event") and `PPG`, but no driver provides either, and the SDK has no data parser for them | `SDK/SensorLayer/SensorTypes.hpp`; `InstanceSensorLayer.cpp` |
| A debug setting (`ppgCfg.manufLog`) makes the driver log raw PPG to a file | `WatchSettingsDebug.hpp`, `PAH8316LS::enableDataLogging` |
| The vendor library is binary (PixArt's permission), built for the Cortex-M33 hard-float ABI. Only the kernel can link it; an app cannot | `VendorLib/README.md` |

So the raw waveform and a ready-made RRI algorithm are both inside the
kernel, and an app reaches neither.

## 3. A kernel fork is a supported path

The public kernel's README: "With it you can build the same kernel image that
UNA Watch Ltd. releases, and install it on your watch." The build runs in the
same container UNA's releases use; a release tag rebuilds to the same `.ota`.
The `.ota` is encrypted with the key in
`una-bootloader/Software/Keys/SecurityKeys.pem`, which every watch's bootloader
uses. To install, copy the `.ota` to the bootloader's USB drive, eject, and
choose Continue. "The bootloader accepts any version, including an older
one", so going back to stock is installing UNA's release `.ota` the same way,
and the factory-reset image (`.gld`) can stay UNA's.

The costs are carrying the change across UNA's kernel updates, and installing
by USB rather than from the phone.

## 4. Shape

```
PAH8316 (profile 3, 25 Hz)  →  HHRV / RESP in the kernel  →  HEART_BEAT driver
    →  Sleep Log subscribes while recording  →  RRI records (~10 KB/h)
    →  Helf: HRV + breathing features  →  wake / light / deep / REM
```

The same split as 0031: the watch reduces, Helf scores, and nothing raw
leaves the watch.

## 5. Order

Each step is a gate for the next.

1. **Feasibility night (kernel only).** A kernel build that, while HR is
   subscribed, also runs HHRV and RESP and appends each RRI (time, interval,
   confidence) and each breathing value to a file, with everything else
   unchanged. One night with Sleep Log recording as usual. If a chest strap
   can be worn (a Polar H10 recorded by a phone app gives true RRI), that night
   measures the watch's RRI error directly.
   - **Pass**: most beats come back with high confidence while still, RRI
     agrees with the strap within the tens of ms that RMSSD lives in, and
     breathing rates are plausible (12–20 a minute, steadier in NREM).
2. **Profile choice.** Whether HRV's profile 3 can replace the heart-rate
   profile 1 for a whole night (HHRV reports its own HR), and what each
   costs, from the 10-minute battery log (0031).
3. **`HEART_BEAT` driver.** Publish RRI to apps through the type the SDK
   already defines, with a documented payload (interval ms, beat time,
   confidence), and the parser in Sleep Log, since the SDK has none. Kept a
   small, self-contained patch so it re-applies to each UNA release. Offer it
   upstream.
4. **Sleep Log.** Subscribe while recording; an `RRI_BLOCK` record
   (length-prefixed, so the format stays version 2) and a per-epoch breathing
   rate. About 3 bytes a beat, ~10 KB an hour.
5. **Helf.** RRI features per 30 s epoch (RMSSD, HF power, breathing rate and
   its regularity) beside Walch's. Light versus deep needs training data with
   RRI and lab-scored stages, which PhysioNet's Walch set lacks: see §6.

## 6. Training data

Walch's set has no beat timing. The realistic source is **MESA** (NSRR):
~2,000 lab-scored nights with ECG (true RRI) and a finger pulse oximeter
(PPG). Access is a free application the user submits. The domain shift is
ECG or finger to wrist at 25 Hz; the feasibility night's strap comparison
(§5 step 1) is what sizes it. PixArt's own `HHRVGetSleepQuality` is a
vendor score, opaque, and not a substitute.

## 7. Not known

- **RRI precision at 25 Hz.** Samples are 40 ms apart; the effects are tens of
  ms, so it rests on PixArt's peak interpolation. The confidence and quality
  outputs say how far to trust each beat, not how precise it is.
- **Battery.** Profile 3 (one LED, 25 Hz) against profile 1 (two LEDs, 20 Hz).
- **Running both algorithms.** Whether HRD and HHRV can share one profile, or
  the night switches profile and takes HR from HHRV.
- **Motion.** RRI from the wrist is only usable while still; how much of a
  night that is, and how the algorithms report the rest.
- **Upkeep.** How often UNA's kernel moves under the patch.

## 8. Not doing

- **Raw PPG off the watch** (`ppgCfg.manufLog`). A debug feature, and the
  raw data 0031 just stopped moving.
- **An app-side RRI algorithm.** Apps cannot get PPG, and the vendor
  library cannot be linked into an app.
- **A strap for every night.** The watch passes a strap's bpm only (0024 §8);
  the strap is for measuring the watch on the feasibility night, not a
  permanent input.
