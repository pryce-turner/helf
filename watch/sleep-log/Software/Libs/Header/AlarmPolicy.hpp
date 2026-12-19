/**
 * Smart alarm (plan 0031 §5): ring at the first arousal inside the window
 * before the alarm time, and at the alarm time regardless.
 *
 * Pure logic, no SDK, host-tested like SleepPolicy. The service feeds it the
 * recording's HR and accelerometer samples, steps and wear, and calls tick()
 * with the wall clock; it vibrates while ringing() and pulseDue() say so.
 *
 * - **Armed** from `target − windowMin` on an enabled day.
 * - **Arousal**: motion in the last 30 s (at least `kMotionPermille` of
 *   samples moved) together with HR up (30 s mean at least `hrRiseBpm` over
 *   the median of the 20 minutes before); or either one alone for
 *   `kSustainMs`. Without recording data (idle) neither is ever true.
 * - **Deadline**: at the target it rings whatever the data says, recording
 *   or not. An alarm that can fail to ring is worse than a plain one.
 * - **Stopping**: no screen to dismiss on (the app is a Glance), so it stops
 *   on `kStopSteps` steps since it started ringing, the watch coming off, or
 *   `kRingMs`. The vibration itself moves the accelerometer, so motion is not
 *   used to stop it; steps are.
 *
 * Days are tm_wday and name the day the alarm rings. Local midnight is taken
 * as `unix − secondsOfDay`, so a DST change inside the window shifts it by
 * the hour for that one night.
 */

#pragma once

#include <cstdint>

#include "SleepConfig.hpp"

namespace SleepLog {

enum class AlarmEvent : uint8_t {
    ARMED = 1,  ///< the window opened
    RING  = 2,
    STOP  = 3,
};

enum class AlarmReason : uint8_t {
    NONE       = 0,
    AROUSAL    = 1,  ///< motion and HR up together
    MOTION     = 2,  ///< motion alone, sustained
    HEART_RATE = 3,  ///< HR up alone, sustained
    DEADLINE   = 4,
    STEPS      = 5,
    UNWORN     = 6,
    TIMEOUT    = 7,
    DISABLED   = 8,  ///< the config turned the alarm off
};

struct AlarmAction {
    AlarmEvent  event;
    AlarmReason reason;
    uint32_t    targetUnix;
};

class AlarmPolicy {
public:
    void configure(const SleepConfig& cfg);

    void onHr(uint32_t tMs, float bpm);
    void onAccel(uint32_t tMs, bool moved);
    void onSteps(uint32_t count);
    void onWorn(bool worn) { mWorn = worn; }

    /// Advances the state; true (and `out`) when an ALARM record is due.
    /// Call again until it returns false: one tick can open the window and
    /// ring in the same second.
    bool tick(uint32_t nowMs, uint32_t unixS, uint32_t secOfDay, uint8_t wday, AlarmAction& out);

    bool ringing() const { return mState == State::RINGING; }
    /// Armed or ringing: the service keeps HR, steps and wear fresh then.
    bool active() const { return mState != State::IDLE; }
    /// While ringing: true once every kPulseMs, the first at once.
    bool pulseDue(uint32_t nowMs);
    /// How long the service may wait before the next tick matters, in ms.
    uint32_t msUntilDue(uint32_t unixS, uint32_t secOfDay, uint8_t wday) const;

    static constexpr uint16_t kMotionPermille = 150;
    static constexpr uint32_t kRecentS     = 30;
    static constexpr uint32_t kBaselineS   = 20 * 60;
    static constexpr uint32_t kMinBaseline = 5 * 60;  ///< HR seconds needed for a baseline
    static constexpr uint32_t kMinRecent   = 20;
    static constexpr uint32_t kSustainMs   = 60u * 1000u;
    static constexpr uint32_t kPulseMs     = 10u * 1000u;
    static constexpr uint32_t kRingMs      = 5u * 60u * 1000u;
    static constexpr uint32_t kStopSteps   = 20;

    // Exposed for tests.
    bool motionNow(uint32_t nowMs) const;
    bool hrUp(uint32_t nowMs) const;

private:
    enum class State : uint8_t { IDLE, ARMED, RINGING };

    /// The next alarm time at or after now (unix), or 0.
    uint32_t nextTarget(uint32_t unixS, uint32_t secOfDay, uint8_t wday) const;
    void advanceHr(uint32_t second);
    void advanceMotion(uint32_t second);

    SleepConfig mCfg;
    State    mState = State::IDLE;
    uint32_t mTarget = 0;
    uint32_t mDoneTarget = 0;
    uint32_t mRingStartMs = 0;
    uint32_t mLastPulseMs = 0;
    bool     mPulsed = false;
    uint32_t mRingSteps = 0;
    uint32_t mSteps = 0;
    bool     mHaveSteps = false;
    bool     mWorn = true;
    uint32_t mMotionSinceMs = 0;
    bool     mMotionOn = false;
    uint32_t mHrSinceMs = 0;
    bool     mHrOn = false;

    // 1 Hz HR, one byte a second (0 = none), over baseline + recent.
    static constexpr uint32_t kHrRing = kBaselineS + kRecentS;
    uint8_t  mHr[kHrRing] {};
    uint32_t mHrSecond = 0;
    bool     mHrStarted = false;

    // Per-second motion tallies over the recent window.
    static constexpr uint32_t kMotionRing = 64;
    uint16_t mMoved[kMotionRing] {};
    uint16_t mSamples[kMotionRing] {};
    uint32_t mMotionSecond = 0;
    bool     mMotionStarted = false;
};

} // namespace SleepLog
