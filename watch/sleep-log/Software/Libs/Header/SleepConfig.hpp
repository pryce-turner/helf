/**
 * Settings Helf writes to the watch as `alarm.json` in the app's folder
 * (plan 0031 §6):
 *
 *   {"v": 1,
 *    "alarm": {"enabled": true, "time": "06:45", "days": [1,2,3,4,5],
 *              "windowMin": 30, "hrRiseBpm": 5, "buzzer": false},
 *    "raw": false}
 *
 * `time` is local; `days` uses tm_wday (0 = Sunday … 6 = Saturday) and names
 * the day the alarm *rings*. A missing or unreadable file, or a missing key,
 * gives the default: no alarm, no raw recording.
 *
 * The parser only knows these keys and only this shape. It is not a JSON
 * parser; it does not need to be, since Helf is the only writer. Host-tested.
 */

#pragma once

#include <cstddef>
#include <cstdint>

namespace SleepLog {

struct SleepConfig {
    bool     alarmEnabled = false;
    uint16_t alarmMinute  = 7 * 60;  ///< minutes after local midnight
    uint8_t  alarmDays    = 0;       ///< bit n = tm_wday n
    uint16_t windowMin    = 30;
    uint8_t  hrRiseBpm    = 5;
    /// Add the buzzer after a minute of ringing (vibration only otherwise).
    bool     buzzer       = false;
    bool     raw          = false;

    bool operator==(const SleepConfig& o) const
    {
        return alarmEnabled == o.alarmEnabled && alarmMinute == o.alarmMinute &&
               alarmDays == o.alarmDays && windowMin == o.windowMin &&
               hrRiseBpm == o.hrRiseBpm && buzzer == o.buzzer && raw == o.raw;
    }
    bool operator!=(const SleepConfig& o) const { return !(*this == o); }

    static constexpr uint16_t kMaxWindowMin = 120;
};

/// Parses `text` (not NUL-terminated, `size` bytes). Returns false and leaves
/// the defaults when the text is not a v1 config.
bool parseSleepConfig(const char* text, size_t size, SleepConfig& out);

} // namespace SleepLog
