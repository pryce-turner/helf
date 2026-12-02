#include "AlarmPolicy.hpp"

namespace SleepLog {

namespace {

constexpr uint32_t kDayS = 24u * 60u * 60u;

} // namespace

void AlarmPolicy::configure(const SleepConfig& cfg)
{
    const bool changed = cfg != mCfg;
    mCfg = cfg;
    // Armed for an alarm that changed: re-arm for the new one. One that was
    // turned off stays armed so the next tick records why it stopped.
    if (changed && cfg.alarmEnabled && mState == State::ARMED) mState = State::IDLE;
}

// ------------------------------------------------------------------ inputs

void AlarmPolicy::advanceHr(uint32_t second)
{
    if (!mHrStarted) {
        mHrStarted = true;
        mHrSecond = second;
        for (uint8_t& v : mHr) v = 0;
        return;
    }
    const uint32_t gap = second - mHrSecond;
    if (gap >= 0x80000000u) return;  // older than the newest: leave as is
    const uint32_t clear = gap > kHrRing ? kHrRing : gap;
    for (uint32_t i = 1; i <= clear; ++i) mHr[(mHrSecond + i) % kHrRing] = 0;
    mHrSecond = second;
}

void AlarmPolicy::onHr(uint32_t tMs, float bpm)
{
    const uint32_t s = tMs / 1000u;
    advanceHr(s);
    if (s - mHrSecond >= 0x80000000u && mHrSecond - s >= kHrRing) return;
    const uint8_t v = bpm >= 255.0f ? 255 : (bpm > 0.0f ? static_cast<uint8_t>(bpm + 0.5f) : 0);
    mHr[s % kHrRing] = v;
}

void AlarmPolicy::advanceMotion(uint32_t second)
{
    if (!mMotionStarted) {
        mMotionStarted = true;
        mMotionSecond = second;
        for (uint32_t i = 0; i < kMotionRing; ++i) mMoved[i] = mSamples[i] = 0;
        return;
    }
    const uint32_t gap = second - mMotionSecond;
    if (gap >= 0x80000000u) return;
    const uint32_t clear = gap > kMotionRing ? kMotionRing : gap;
    for (uint32_t i = 1; i <= clear; ++i) {
        const uint32_t k = (mMotionSecond + i) % kMotionRing;
        mMoved[k] = mSamples[k] = 0;
    }
    mMotionSecond = second;
}

void AlarmPolicy::onAccel(uint32_t tMs, bool moved)
{
    const uint32_t s = tMs / 1000u;
    advanceMotion(s);
    if (mMotionSecond - s >= kMotionRing) return;  // too old, or ahead of a wrap
    const uint32_t k = s % kMotionRing;
    if (mSamples[k] < 0xFFFF) ++mSamples[k];
    if (moved && mMoved[k] < 0xFFFF) ++mMoved[k];
}

void AlarmPolicy::onSteps(uint32_t count)
{
    mSteps = count;
    mHaveSteps = true;
}

// --------------------------------------------------------------- signals

bool AlarmPolicy::motionNow(uint32_t nowMs) const
{
    if (!mMotionStarted) return false;
    const uint32_t now = nowMs / 1000u;
    uint32_t moved = 0, samples = 0;
    for (uint32_t i = 0; i < kRecentS; ++i) {
        const uint32_t s = now - i;
        if (mMotionSecond - s >= kMotionRing) continue;  // not in the ring
        moved += mMoved[s % kMotionRing];
        samples += mSamples[s % kMotionRing];
    }
    // Half the window's worth of samples at least: a stale ring is not motion.
    return samples >= 25u * kRecentS / 2u && moved * 1000u >= uint32_t(kMotionPermille) * samples;
}

bool AlarmPolicy::hrUp(uint32_t nowMs) const
{
    if (!mHrStarted) return false;
    const uint32_t now = nowMs / 1000u;
    if (now - mHrSecond >= 0x80000000u) return false;
    const uint32_t stale = now - mHrSecond;
    if (stale >= kRecentS) return false;

    uint32_t recentSum = 0, recentN = 0;
    uint16_t hist[256] {};
    uint32_t baseN = 0;
    for (uint32_t i = 0; i < kHrRing; ++i) {
        if (i < stale) continue;
        const uint32_t s = now - i;
        const uint8_t v = mHr[s % kHrRing];
        if (!v) continue;
        if (i < kRecentS) {
            recentSum += v;
            ++recentN;
        } else {
            ++hist[v];
            ++baseN;
        }
    }
    if (recentN < kMinRecent || baseN < kMinBaseline) return false;
    uint32_t seen = 0, median = 0;
    for (uint32_t b = 0; b < 256; ++b) {
        seen += hist[b];
        if (seen * 2 >= baseN) {
            median = b;
            break;
        }
    }
    return recentSum >= (median + mCfg.hrRiseBpm) * recentN;
}

// ------------------------------------------------------------------ clock

uint32_t AlarmPolicy::nextTarget(uint32_t unixS, uint32_t secOfDay, uint8_t wday) const
{
    if (!mCfg.alarmEnabled) return 0;
    const uint32_t today = unixS - secOfDay + uint32_t(mCfg.alarmMinute) * 60u;
    if ((mCfg.alarmDays >> (wday % 7)) & 1u) {
        if (unixS <= today) return today;
    }
    if ((mCfg.alarmDays >> ((wday + 1) % 7)) & 1u) return today + kDayS;
    return 0;
}

uint32_t AlarmPolicy::msUntilDue(uint32_t unixS, uint32_t secOfDay, uint8_t wday) const
{
    if (mState != State::IDLE) return 1000;
    const uint32_t t = nextTarget(unixS, secOfDay, wday);
    if (!t) return 0xFFFFFFFFu;
    const uint32_t open = t - uint32_t(mCfg.windowMin) * 60u;
    if (open <= unixS) return 1000;
    const uint32_t s = open - unixS;
    return s > 0xFFFFFFFFu / 1000u ? 0xFFFFFFFFu : s * 1000u;
}

// ------------------------------------------------------------------- tick

bool AlarmPolicy::tick(uint32_t nowMs, uint32_t unixS, uint32_t secOfDay, uint8_t wday, AlarmAction& out)
{
    // Track how long each signal has held, for the "alone, sustained" rules.
    const bool m = motionNow(nowMs);
    if (m && !mMotionOn) mMotionSinceMs = nowMs;
    mMotionOn = m;
    const bool h = hrUp(nowMs);
    if (h && !mHrOn) mHrSinceMs = nowMs;
    mHrOn = h;

    switch (mState) {
        case State::IDLE: {
            const uint32_t t = nextTarget(unixS, secOfDay, wday);
            if (!t || t == mDoneTarget) return false;
            if (unixS + uint32_t(mCfg.windowMin) * 60u < t) return false;
            mState = State::ARMED;
            mTarget = t;
            out = {AlarmEvent::ARMED, AlarmReason::NONE, t};
            return true;
        }

        case State::ARMED: {
            if (!mCfg.alarmEnabled) {
                mState = State::IDLE;
                out = {AlarmEvent::STOP, AlarmReason::DISABLED, mTarget};
                return true;
            }
            AlarmReason why = AlarmReason::NONE;
            if (unixS >= mTarget) {
                why = AlarmReason::DEADLINE;
            } else if (m && h) {
                why = AlarmReason::AROUSAL;
            } else if (m && nowMs - mMotionSinceMs >= kSustainMs) {
                why = AlarmReason::MOTION;
            } else if (h && nowMs - mHrSinceMs >= kSustainMs) {
                why = AlarmReason::HEART_RATE;
            }
            if (why == AlarmReason::NONE) return false;
            mState = State::RINGING;
            mRingStartMs = nowMs;
            mRingSteps = mSteps;
            mPulsed = false;
            out = {AlarmEvent::RING, why, mTarget};
            return true;
        }

        case State::RINGING: {
            AlarmReason why = AlarmReason::NONE;
            if (mHaveSteps && mSteps - mRingSteps >= kStopSteps) {
                why = AlarmReason::STEPS;
            } else if (!mWorn) {
                why = AlarmReason::UNWORN;
            } else if (nowMs - mRingStartMs >= kRingMs) {
                why = AlarmReason::TIMEOUT;
            }
            if (why == AlarmReason::NONE) return false;
            mState = State::IDLE;
            mDoneTarget = mTarget;
            out = {AlarmEvent::STOP, why, mTarget};
            return true;
        }
    }
    return false;
}

bool AlarmPolicy::pulseDue(uint32_t nowMs)
{
    if (mState != State::RINGING) return false;
    if (mPulsed && nowMs - mLastPulseMs < kPulseMs) return false;
    mPulsed = true;
    mLastPulseMs = nowMs;
    return true;
}

} // namespace SleepLog
