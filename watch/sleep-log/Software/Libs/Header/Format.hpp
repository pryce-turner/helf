/**
 * SleepLog file format, version 2. The contract with Helf's decoder
 * (`backend/app/services/sleep_log.py`, plan 0024 §4) — change both together.
 *
 * A chunk file is an 8-byte header followed by self-delimiting records, all
 * little-endian. The first record of every file is CLOCK, so each file can be
 * placed on the wall clock on its own. A torn last record (power loss
 * mid-write) is expected and is dropped by the decoder.
 *
 * Header:  'U' 'S' 'L' '1'  version:u16  reserved:u16
 *
 * Version 2 (battery log) adds the two records below the line and nothing
 * else: every version 1 record is unchanged, so a v2 decoder reads both. A
 * v1-only decoder cannot skip a tag it does not know, which is why the
 * version moved; it refuses a v2 file by its header rather than choking on
 * the first BATTERY. From 0x10 up a record is `tag len:u8 payload`, so a
 * later decoder can skip tags it does not know. Tags below 0x10 are the
 * fixed-size v1 records.
 *
 * | Tag  | Record        | Payload after the tag byte                                   |
 * |------|---------------|--------------------------------------------------------------|
 * | 0x01 | CLOCK         | boot_ms:u32  unix_s:u32  utc_offset_s:i32                    |
 * | 0x02 | ACCEL_BLOCK   | n:u8  t0_ms:u32  n × (dt_ms:u8  x:i16  y:i16  z:i16) milli-g |
 * | 0x03 | HR            | t_ms:u32  bpm:f32  trust:f32                                 |
 * | 0x04 | TOUCH         | t_ms:u32  worn:u8                                            |
 * | 0x05 | CHARGING      | t_ms:u32  connected:u8  charging:u8                          |
 * | 0x06 | STEPS         | t_ms:u32  count:u32 (since boot)                             |
 * | 0x07 | MODE          | t_ms:u32  mode:u8  reason:u8                                 |
 * | 0x08 | MINUTE        | t_ms:u32  samples:u16  movement_mg:u16  x:i16 y:i16 z:i16    |
 * | 0x09 | MOTION        | t_ms:u32  state:u8                                           |
 * |------|---------------|--------------------------------------------------------------|
 * | 0x10 | BATTERY       | len:u8 (=11)  t_ms:u32  event:u8  level:u16  flags:u8        |
 * |      |               |   voltage_mv:u16  reason:u8                                  |
 * | 0x11 | APP           | len:u8  t_ms:u32  version: len-4 bytes of ASCII, no NUL      |
 * | 0x12 | HR_BLOCK      | len:u8  t0_ms:u32  t1_ms:u32  n × (bpm:u8  trust:u8)         |
 * | 0x13 | COUNT         | len:u8 (=6)  t_ms:u32  sum:u16                               |
 * | 0x14 | EPOCH         | len:u8 (=10)  t_ms:u32  samples:u16  mean_delta_mg:u16       |
 * |      |               |   active:u16                                                 |
 * | 0x15 | ALARM         | len:u8 (=10)  t_ms:u32  event:u8  reason:u8  target_unix:u32 |
 *
 * The four records from 0x12 (plan 0031) are length-prefixed, so they needed
 * no version bump: a 1.2.0-era decoder skips them.
 *
 * HR_BLOCK: consecutive 1 Hz heart-rate samples, the first at t0 and the last
 * at t1, the rest evenly between (a block ends wherever the spacing strays from
 * a second). bpm is rounded, trust the sensor's 0–3 level. It replaces HR
 * (0x03) unless raw recording is on.
 *
 * COUNT: one Walch activity count (ActivityCount.hpp): the sum over 15 s of
 * each second's peak band-passed Z bin; `t_ms` is the period's start.
 *
 * EPOCH: 30 s of 3-axis motion while recording, starting at `t_ms`: samples,
 * the mean sample-to-sample change (vector, milli-g), and how many samples
 * changed by more than the policy's activeDeltaMg.
 *
 * ALARM: `event` is AlarmEvent, `reason` AlarmReason (AlarmPolicy.hpp);
 * `target_unix` is the alarm time it belongs to.
 *
 * BATTERY: `event` is BatteryEvent below; `level` is tenths of a percent
 * (0..1000), 0xFFFF when the watch has not reported one yet; `flags` bit 0 is
 * USB connected, bit 1 charging; `voltage_mv` is 0 when unknown; `reason` is
 * the MODE reason (Reason in SleepPolicy.hpp) of a recording start or stop,
 * 0 otherwise. 1.2.0 wrote only RECORDING_START and RECORDING_STOP; from
 * 1.3.0 PERIODIC is back, every 10 minutes while recording, so a night's
 * drain has a curve (plan 0031 §4). APP_START stays defined because older
 * files carry it.
 *
 * APP: the app's version (the one packed into the .uapp, from CMake's
 * BUILD_VERSION). Written right after CLOCK at the top of every file, so each
 * file names the build that wrote it.
 *
 * Times are milliseconds since boot (the sensor timestamps and
 * `sys.getTimeMs()`); CLOCK pairs one with Unix time. In ACCEL_BLOCK the first
 * sample's dt is 0 and each later dt is from the previous sample.
 */

#pragma once

#include <cstdint>

namespace SleepLog::Format {

constexpr uint8_t  kMagic[4] = {'U', 'S', 'L', '1'};
constexpr uint16_t kVersion  = 2;
/// The oldest version a decoder should still read (v1 files exist on disk).
constexpr uint16_t kMinVersion = 1;
constexpr uint32_t kHeaderSize = 8;

enum Tag : uint8_t {
    CLOCK       = 0x01,
    ACCEL_BLOCK = 0x02,
    HR          = 0x03,
    TOUCH       = 0x04,
    CHARGING    = 0x05,
    STEPS       = 0x06,
    MODE        = 0x07,
    MINUTE      = 0x08,
    MOTION      = 0x09,
    BATTERY     = 0x10,
    APP         = 0x11,
    HR_BLOCK    = 0x12,
    COUNT       = 0x13,
    EPOCH       = 0x14,
    ALARM       = 0x15,
};

/// HR samples per HR_BLOCK at most (keeps len ≤ 255).
constexpr uint8_t kMaxHrBlock = 60;
/// An HR sample more than this far from a second after the previous one ends
/// the block.
constexpr uint32_t kHrBlockSlackMs = 250;

/// Why a BATTERY record was written.
enum BatteryEvent : uint8_t {
    APP_START       = 1,  // up to 1.1.0
    RECORDING_START = 2,
    RECORDING_STOP  = 3,
    PERIODIC        = 4,  // up to 1.1.0, and every 10 min while recording from 1.3.0
};

constexpr uint16_t kBatteryUnknown = 0xFFFF;
constexpr uint8_t  kBatteryPayload = 11;
constexpr uint8_t  kBatteryUsb     = 0x01;
constexpr uint8_t  kBatteryCharging = 0x02;
/// Longest version string an APP record carries.
constexpr uint8_t  kMaxVersionChars = 32;

/// Samples per ACCEL_BLOCK at most (n is a u8).
constexpr uint8_t kMaxBlockSamples = 255;

} // namespace SleepLog::Format
