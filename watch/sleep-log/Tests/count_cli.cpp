// The watch's activity count, as a host program (plan 0031 §3).
//
// stdin:  one sample per line, `t_ms z_mg` (boot-clock ms, integer milli-g);
//         a blank line or `-` ends a stream, as a recording stop does.
// stdout: one count per line, `t_ms sum`.
//
// Training runs this over PhysioNet, so the model learns the counts the
// watch makes, not a Python re-implementation of them.

#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "ActivityCount.hpp"

namespace {

class Print : public SleepLog::CountSink {
public:
    void onCount(uint32_t tMs, uint16_t sum) override
    {
        std::printf("%lu %u\n", static_cast<unsigned long>(tMs), unsigned(sum));
    }
};

} // namespace

int main()
{
    Print out;
    SleepLog::ActivityCount count(out);
    char line[128];
    while (std::fgets(line, sizeof(line), stdin)) {
        if (line[0] == '\n' || line[0] == '-') {
            count.finish();
            continue;
        }
        char* end = nullptr;
        const unsigned long t = std::strtoul(line, &end, 10);
        const long z = std::strtol(end, nullptr, 10);
        if (end == line) continue;
        const long clamped = z < -32768 ? -32768 : (z > 32767 ? 32767 : z);
        count.add(static_cast<uint32_t>(t), static_cast<int16_t>(clamped));
    }
    count.finish();
    return 0;
}
