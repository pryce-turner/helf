/**
 * Battery log helpers (plan 0024 §11).
 *
 * The log has one entry when a recording starts and one when it stops,
 * written by the service at the transition. There are no periodic entries and
 * no app_start entry: the log is only there to measure what a night of
 * recording costs. These are the pure conversions, tested on the host.
 */

#pragma once

#include <cstdint>

namespace SleepLog {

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
