/**
 * When to log the battery (the battery log, plan 0024 §11).
 *
 * Pure, over millisecond timestamps, tested on the host. Events (app start,
 * recording start and stop) are logged by the service where they happen; this
 * class only decides the periodic entries, which are cheap on purpose: one
 * 13-byte record every half hour idle and every ten minutes while recording,
 * written from a loop that already wakes every 30 s. Unsigned subtraction, so
 * the u32 millisecond clock wrapping is harmless.
 */

#pragma once

#include <cstdint>

namespace SleepLog {

class BatteryLogPolicy {
public:
    static constexpr uint32_t kIdleEveryMs      = 30u * 60u * 1000u;
    static constexpr uint32_t kRecordingEveryMs = 10u * 60u * 1000u;

    /// An entry of any kind was just written: the next periodic one is a full period away.
    void logged(uint32_t nowMs) { mLastMs = nowMs; mAny = true; }

    bool periodicDue(uint32_t nowMs, bool recording) const
    {
        if (!mAny) return true;
        return nowMs - mLastMs >= (recording ? kRecordingEveryMs : kIdleEveryMs);
    }

private:
    uint32_t mLastMs = 0;
    bool     mAny = false;
};

/// Battery percent (0..100, float) to tenths of a percent, or "unknown".
inline uint16_t batteryTenths(float percent)
{
    if (!(percent >= 0.0f && percent <= 100.0f)) return 0xFFFF;
    return static_cast<uint16_t>(percent * 10.0f + 0.5f);
}

/// Volts to millivolts, or 0 for "unknown".
inline uint16_t batteryMillivolts(float volts)
{
    if (!(volts > 0.0f && volts < 65.0f)) return 0;
    return static_cast<uint16_t>(volts * 1000.0f + 0.5f);
}

} // namespace SleepLog
