/**
 * When to record at full rate, and when to stop (plan 0024 §3).
 *
 * Pure logic over millisecond timestamps, no SDK, tested on the host. The
 * service feeds it events and acts on the transitions it returns.
 *
 * - Idle → Recording: worn, not on the charger, and `stillMinutesToStart` of
 *   the last `stillWindowMinutes` idle minutes had movement under
 *   `stillThresholdMg`.
 * - Recording → Idle: awake (`awakeMinutesToStop` of the last
 *   `awakeWindowMinutes` recording minutes each had at least
 *   `awakeActivePermille` of samples moving), sustained walking (`walkSteps`
 *   within `walkWindowMs`), taken off for `unwornMs`, put on the charger, or
 *   `maxRecordingMs`.
 *
 * Tuned on the night of 2026-11-27/28 (plan 0024 §10). The first rule was 20
 * *consecutive* still minutes, and single minutes of rolling over kept
 * resetting it: it started at 4:53 AM for sleep that began about 2:13. Allowing
 * two restless minutes in the twenty starts it at 2:37 that night and 1:29
 * the night before (was 2:53), with no evening false start. Waking was only
 * ever ended by walking, and a slow morning never reached 100 steps in 10
 * minutes: recording ran until the charger at 11:28 for a 9:48 wake. Awake
 * minutes there were 150–650 per mille moving, every minute; restless sleep
 * never had more than one such minute in any eight. The rule stops at 9:53.
 *
 * Rolling over in bed is still not a stop: it is a minute or two of movement,
 * not six of eight.
 * All time arithmetic is unsigned subtraction, so the 49.7-day wrap of a u32
 * millisecond clock is harmless.
 */

#pragma once

#include <cstddef>
#include <cstdint>

namespace SleepLog {

struct PolicyConfig {
    /// Still minutes needed within the last `stillWindowMinutes` (≤ 32).
    uint16_t stillMinutesToStart = 18;
    uint16_t stillWindowMinutes  = 20;
    /// Largest sample-to-sample change in a minute that still counts as still.
    uint16_t stillThresholdMg    = 50;
    /// Awake minutes needed within the last `awakeWindowMinutes` (≤ 32).
    uint16_t awakeMinutesToStop  = 6;
    uint16_t awakeWindowMinutes  = 8;
    /// A recording minute is awake when this share of its samples (per
    /// mille) changed by more than `activeDeltaMg` from the previous sample.
    uint16_t awakeActivePermille = 150;
    uint16_t activeDeltaMg       = 60;
    uint32_t walkSteps           = 100;
    uint32_t walkWindowMs        = 10u * 60u * 1000u;
    uint32_t unwornMs            = 5u * 60u * 1000u;
    uint32_t maxRecordingMs      = 14u * 60u * 60u * 1000u;
};

enum class Mode : uint8_t { IDLE = 0, RECORDING = 1 };

enum class Reason : uint8_t {
    NONE         = 0,
    STILL        = 1,  ///< started: still long enough
    WALKING      = 2,
    UNWORN       = 3,
    CHARGING     = 4,
    MAX_DURATION = 5,
    STARTUP      = 6,  ///< the service started (always idle)
    SHUTDOWN     = 7,  ///< the service is stopping
    AWAKE        = 8,  ///< stopped: sustained movement while recording
};

struct Transition {
    Mode   to;
    Reason reason;
};

class SleepPolicy {
public:
    explicit SleepPolicy(PolicyConfig config = {}) : mCfg(config) {}

    void onTouch(bool worn, uint32_t nowMs);
    void onCharging(bool connected, uint32_t nowMs);
    void onSteps(uint32_t count, uint32_t nowMs);
    /// One idle minute's movement summary. Ignored while recording.
    void onIdleMinute(uint16_t movementMg, uint32_t nowMs);
    /// One recording minute: per mille of samples that moved more than
    /// `activeDeltaMg`. Ignored while idle.
    void onRecordingMinute(uint16_t activePermille, uint32_t nowMs);

    /// When a transition is due: applies it, fills `out`, returns true.
    bool evaluate(uint32_t nowMs, Transition& out);

    Mode mode() const { return mMode; }
    /// Still minutes within the current start window.
    uint16_t stillMinutes() const { return countBits(mStill, mCfg.stillWindowMinutes); }
    const PolicyConfig& config() const { return mCfg; }

private:
    void enter(Mode m, uint32_t nowMs);
    uint32_t stepsInWindow(uint32_t nowMs) const;
    static uint16_t countBits(uint32_t history, uint16_t window);

    struct StepSample {
        uint32_t tMs;
        uint32_t count;
    };
    static constexpr size_t kStepRing = 64;

    PolicyConfig mCfg;
    Mode     mMode = Mode::IDLE;
    uint32_t mModeSinceMs = 0;

    bool     mWorn = false;
    uint32_t mUnwornSinceMs = 0;
    bool     mCharging = false;
    /// One bit per minute, newest in bit 0: still (idle) / awake (recording).
    uint32_t mStill = 0;
    uint32_t mAwake = 0;

    StepSample mSteps[kStepRing] {};
    size_t     mStepHead = 0;   ///< next slot to write
    size_t     mStepCount = 0;  ///< valid entries
};

} // namespace SleepLog
