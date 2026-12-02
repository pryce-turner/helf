#include "SleepConfig.hpp"

#include <cstring>

namespace SleepLog {

namespace {

struct Text {
    const char* p;
    const char* end;
};

/// Position just after `"key"` and the colon that follows, searching from
/// `from`; nullptr when absent.
const char* afterKey(const Text& t, const char* from, const char* key)
{
    const size_t n = std::strlen(key);
    for (const char* p = from; p + n + 2 <= t.end; ++p) {
        if (*p != '"' || std::memcmp(p + 1, key, n) != 0 || p[n + 1] != '"') continue;
        const char* q = p + n + 2;
        while (q < t.end && (*q == ' ' || *q == '\t' || *q == '\n' || *q == '\r')) ++q;
        if (q < t.end && *q == ':') {
            ++q;
            while (q < t.end && (*q == ' ' || *q == '\t' || *q == '\n' || *q == '\r')) ++q;
            return q;
        }
    }
    return nullptr;
}

bool readUint(const Text& t, const char*& p, uint32_t& out)
{
    if (p >= t.end || *p < '0' || *p > '9') return false;
    uint32_t v = 0;
    while (p < t.end && *p >= '0' && *p <= '9') {
        v = v * 10 + uint32_t(*p - '0');
        if (v > 100000) return false;
        ++p;
    }
    out = v;
    return true;
}

bool readBool(const Text& t, const char* p, bool& out)
{
    if (p + 4 <= t.end && std::memcmp(p, "true", 4) == 0) {
        out = true;
        return true;
    }
    if (p + 5 <= t.end && std::memcmp(p, "false", 5) == 0) {
        out = false;
        return true;
    }
    return false;
}

} // namespace

bool parseSleepConfig(const char* text, size_t size, SleepConfig& out)
{
    SleepConfig c;
    const Text t {text, text + size};

    const char* p = afterKey(t, text, "v");
    uint32_t v = 0;
    if (!p || !readUint(t, p, v) || v != 1) return false;

    if ((p = afterKey(t, text, "raw"))) readBool(t, p, c.raw);

    const char* alarm = afterKey(t, text, "alarm");
    if (alarm && alarm < t.end && *alarm == '{') {
        // The alarm's keys are searched from its brace; nothing after it in
        // the file shares their names.
        if ((p = afterKey(t, alarm, "enabled"))) readBool(t, p, c.alarmEnabled);
        if ((p = afterKey(t, alarm, "buzzer"))) readBool(t, p, c.buzzer);

        if ((p = afterKey(t, alarm, "time")) && p < t.end && *p == '"') {
            ++p;
            uint32_t h = 0, m = 0;
            if (readUint(t, p, h) && p < t.end && *p == ':' && readUint(t, ++p, m) && h < 24 && m < 60) {
                c.alarmMinute = static_cast<uint16_t>(h * 60 + m);
            } else {
                c.alarmEnabled = false;
            }
        } else {
            c.alarmEnabled = false;
        }

        if ((p = afterKey(t, alarm, "days")) && p < t.end && *p == '[') {
            ++p;
            while (p < t.end && *p != ']') {
                uint32_t d = 0;
                if (readUint(t, p, d)) {
                    if (d < 7) c.alarmDays |= uint8_t(1u << d);
                } else {
                    ++p;
                }
            }
        }

        uint32_t n = 0;
        if ((p = afterKey(t, alarm, "windowMin")) && readUint(t, p, n)) {
            c.windowMin = static_cast<uint16_t>(n > SleepConfig::kMaxWindowMin ? SleepConfig::kMaxWindowMin : n);
        }
        if ((p = afterKey(t, alarm, "hrRiseBpm")) && readUint(t, p, n) && n > 0 && n < 60) {
            c.hrRiseBpm = static_cast<uint8_t>(n);
        }
    }

    out = c;
    return true;
}

} // namespace SleepLog
