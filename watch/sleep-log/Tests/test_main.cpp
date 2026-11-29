// Host tests for the SDK-free parts of SleepLog: the mode policy and the
// record encoder. No framework: `make -C watch/sleep-log/Tests` builds and
// runs them with the host compiler.
//
// `--fixture <path>` also writes a chunk file covering every record type.
// Helf's decoder test (backend/tests/test_sleep_log.py) reads the committed
// copy, so the C++ encoder and the Python decoder are checked against the
// same bytes.

#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "BatteryLog.hpp"
#include "RecordWriter.hpp"
#include "SleepPolicy.hpp"

using namespace SleepLog;

static int gFailures = 0;
static int gChecks = 0;

#define CHECK(cond)                                                                   \
    do {                                                                              \
        ++gChecks;                                                                    \
        if (!(cond)) {                                                                \
            ++gFailures;                                                              \
            std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);               \
        }                                                                             \
    } while (0)

static constexpr uint32_t kMin = 60u * 1000u;

// ------------------------------------------------------------------- policy

static void stillFor(SleepPolicy& p, uint32_t& now, int minutes, uint16_t mg = 10)
{
    for (int i = 0; i < minutes; ++i) {
        now += kMin;
        p.onIdleMinute(mg, now);
    }
}

static void test_starts_after_eighteen_still_minutes_while_worn()
{
    SleepPolicy p;
    uint32_t now = 1000;
    Transition t {};
    p.onTouch(true, now);
    stillFor(p, now, 17);
    CHECK(!p.evaluate(now, t));
    stillFor(p, now, 1);
    CHECK(p.evaluate(now, t));
    CHECK(t.to == Mode::RECORDING && t.reason == Reason::STILL);
}

static void test_nightstand_never_starts()
{
    SleepPolicy p;
    uint32_t now = 1000;
    Transition t {};
    p.onTouch(false, now);
    stillFor(p, now, 120);
    CHECK(!p.evaluate(now, t));
}

static void test_charger_blocks_start()
{
    SleepPolicy p;
    uint32_t now = 1000;
    Transition t {};
    p.onTouch(true, now);
    p.onCharging(true, now);
    stillFor(p, now, 60);
    CHECK(!p.evaluate(now, t));
}

static void test_rolling_over_does_not_reset_the_count()
{
    // 2026-11-28: runs of 19 still minutes broken by one roll-over kept the
    // old consecutive rule from starting for two and a half hours.
    SleepPolicy p;
    uint32_t now = 1000;
    Transition t {};
    p.onTouch(true, now);
    stillFor(p, now, 9);
    stillFor(p, now, 1, 938);
    stillFor(p, now, 9);
    stillFor(p, now, 1, 1331);
    CHECK(p.stillMinutes() == 18);
    CHECK(p.evaluate(now, t));
    CHECK(t.to == Mode::RECORDING);
}

static void test_three_restless_minutes_in_twenty_do_not_start()
{
    SleepPolicy p;
    uint32_t now = 1000;
    Transition t {};
    p.onTouch(true, now);
    for (int i = 0; i < 6; ++i) {
        stillFor(p, now, 6);
        stillFor(p, now, 1, 400);  // restless every seventh minute: 17 of 20 at best
        CHECK(!p.evaluate(now, t));
    }
    stillFor(p, now, 18);
    CHECK(p.evaluate(now, t));
}

static void test_restless_minutes_age_out_of_the_window()
{
    SleepPolicy p;
    uint32_t now = 1000;
    Transition t {};
    p.onTouch(true, now);
    stillFor(p, now, 5, 400);  // walking to bed
    stillFor(p, now, 17);
    CHECK(!p.evaluate(now, t));  // 17 still, 3 restless in the window
    stillFor(p, now, 1);
    CHECK(p.evaluate(now, t));
}

static SleepPolicy recording(uint32_t& now)
{
    SleepPolicy p;
    Transition t {};
    p.onTouch(true, now);
    stillFor(p, now, 18);
    p.evaluate(now, t);
    return p;
}

static void test_rolling_over_does_not_stop()
{
    uint32_t now = 1000;
    SleepPolicy p = recording(now);
    Transition t {};
    // Ignored while recording: tossing in bed is part of sleep.
    p.onIdleMinute(2000, now);
    p.onSteps(5000, now);
    now += 3 * kMin;
    p.onSteps(5012, now);  // a few steps' worth of arm movement
    CHECK(!p.evaluate(now, t));
    CHECK(p.mode() == Mode::RECORDING);
}

static void test_walking_stops()
{
    uint32_t now = 1000;
    SleepPolicy p = recording(now);
    Transition t {};
    p.onSteps(5000, now);
    for (int i = 1; i <= 5; ++i) {
        now += kMin;
        p.onSteps(5000 + i * 25, now);
    }
    CHECK(p.evaluate(now, t));
    CHECK(t.to == Mode::IDLE && t.reason == Reason::WALKING);
}

static void test_slow_steps_across_hours_do_not_stop()
{
    uint32_t now = 1000;
    SleepPolicy p = recording(now);
    Transition t {};
    // 30 steps every 20 min: 180 over two hours, never 100 within 10 min.
    for (int i = 0; i <= 6; ++i) {
        p.onSteps(5000 + i * 30, now);
        CHECK(!p.evaluate(now, t));
        now += 20 * kMin;
    }
}

static void test_steps_from_before_the_recording_do_not_count()
{
    // A short start threshold puts the walk to bed inside the 10-minute step
    // window when recording begins, which is the case the guard exists for.
    PolicyConfig cfg;
    cfg.stillMinutesToStart = 2;
    SleepPolicy p(cfg);
    uint32_t now = 1000;
    Transition t {};
    p.onTouch(true, now);
    p.onSteps(1000, now);
    now += kMin;
    p.onSteps(1150, now);  // walked to bed: 150 steps
    stillFor(p, now, 2);
    CHECK(p.evaluate(now, t));
    CHECK(t.to == Mode::RECORDING);
    now += kMin;
    p.onSteps(1150, now);
    CHECK(!p.evaluate(now, t));
    CHECK(p.mode() == Mode::RECORDING);
}

static void recMinutes(SleepPolicy& p, uint32_t& now, int minutes, uint16_t permille)
{
    for (int i = 0; i < minutes; ++i) {
        now += kMin;
        p.onRecordingMinute(permille, now);
    }
}

static void test_waking_up_stops_without_walking()
{
    // 2026-11-28 09:48: 150-650 per mille every minute, under 100 steps.
    uint32_t now = 1000;
    SleepPolicy p = recording(now);
    Transition t {};
    recMinutes(p, now, 60, 0);
    recMinutes(p, now, 5, 300);
    CHECK(!p.evaluate(now, t));
    recMinutes(p, now, 1, 450);
    CHECK(p.evaluate(now, t));
    CHECK(t.to == Mode::IDLE && t.reason == Reason::AWAKE);
}

static void test_restless_sleep_does_not_stop()
{
    // The night's worst: single busy minutes between quiet ones (9:05, 9:19).
    uint32_t now = 1000;
    SleepPolicy p = recording(now);
    Transition t {};
    for (int i = 0; i < 40; ++i) {
        recMinutes(p, now, 1, 204);
        recMinutes(p, now, 1, 90);
        recMinutes(p, now, 1, 0);
        CHECK(!p.evaluate(now, t));
    }
    CHECK(p.mode() == Mode::RECORDING);
}

static void test_awake_minutes_while_idle_are_ignored()
{
    SleepPolicy p;
    uint32_t now = 1000;
    Transition t {};
    p.onTouch(true, now);
    recMinutes(p, now, 10, 900);
    stillFor(p, now, 18);
    CHECK(p.evaluate(now, t));
    CHECK(t.to == Mode::RECORDING);
    CHECK(!p.evaluate(now, t));  // the idle-time minutes did not carry over
}

static void test_unworn_stops_after_five_minutes()
{
    uint32_t now = 1000;
    SleepPolicy p = recording(now);
    Transition t {};
    p.onTouch(false, now);
    now += 4 * kMin;
    CHECK(!p.evaluate(now, t));
    now += kMin;
    CHECK(p.evaluate(now, t));
    CHECK(t.reason == Reason::UNWORN);
}

static void test_brief_loss_of_contact_does_not_stop()
{
    uint32_t now = 1000;
    SleepPolicy p = recording(now);
    Transition t {};
    p.onTouch(false, now);
    now += 2 * kMin;
    p.onTouch(true, now);
    now += 10 * kMin;
    CHECK(!p.evaluate(now, t));
}

static void test_charger_stops_and_cap_stops()
{
    uint32_t now = 1000;
    SleepPolicy p = recording(now);
    Transition t {};
    p.onCharging(true, now);
    CHECK(p.evaluate(now, t) && t.reason == Reason::CHARGING);

    uint32_t now2 = 5000;
    SleepPolicy q = recording(now2);
    now2 += 14u * 60u * kMin;
    CHECK(q.evaluate(now2, t) && t.reason == Reason::MAX_DURATION);
}

static void test_clock_wrap_is_harmless()
{
    uint32_t now = 0xFFFFFFFFu - 10u * kMin;  // ten minutes before the u32 wraps
    SleepPolicy p;
    Transition t {};
    p.onTouch(true, now);
    stillFor(p, now, 18);  // crosses the wrap
    CHECK(p.evaluate(now, t));
    now += 13u * 60u * kMin;
    CHECK(!p.evaluate(now, t));
    now += 60u * kMin;
    CHECK(p.evaluate(now, t) && t.reason == Reason::MAX_DURATION);
}

// ------------------------------------------------------------------- writer

struct MemorySink : ByteSink {
    std::vector<uint8_t> bytes;
    bool fail = false;
    bool write(const uint8_t* data, size_t size) override
    {
        if (fail) return false;
        bytes.insert(bytes.end(), data, data + size);
        return true;
    }
};

static uint32_t rd32(const std::vector<uint8_t>& b, size_t at)
{
    return b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (uint32_t(b[at + 3]) << 24);
}

static void test_header_and_clock()
{
    MemorySink sink;
    RecordWriter w(sink);
    CHECK(w.begin(1234, 1763900000, -28800, "1.2.3"));
    CHECK(w.flush());
    CHECK(sink.bytes.size() == 8 + 13 + 2 + 4 + 5);
    CHECK(std::memcmp(sink.bytes.data(), "USL1", 4) == 0);
    CHECK(sink.bytes[4] == 2 && sink.bytes[5] == 0);
    CHECK(sink.bytes[8] == Format::CLOCK);
    CHECK(rd32(sink.bytes, 9) == 1234);
    CHECK(rd32(sink.bytes, 13) == 1763900000u);
    CHECK(int32_t(rd32(sink.bytes, 17)) == -28800);
    // APP follows CLOCK: tag, len, t_ms, then the version text.
    CHECK(sink.bytes[21] == Format::APP);
    CHECK(sink.bytes[22] == 4 + 5);
    CHECK(rd32(sink.bytes, 23) == 1234);
    CHECK(std::memcmp(sink.bytes.data() + 27, "1.2.3", 5) == 0);
}

static void test_app_version_is_capped_and_never_overruns()
{
    MemorySink sink;
    RecordWriter w(sink);
    const std::string longVersion(100, 'v');
    CHECK(w.app(1, longVersion.c_str()));
    CHECK(w.app(2, nullptr));
    CHECK(w.flush());
    CHECK(sink.bytes[1] == 4 + Format::kMaxVersionChars);
    const size_t second = 2 + 4 + Format::kMaxVersionChars;
    CHECK(sink.bytes[second] == Format::APP && sink.bytes[second + 1] == 4);
    CHECK(sink.bytes.size() == second + 2 + 4);
}

static void test_battery_record_layout()
{
    MemorySink sink;
    RecordWriter w(sink);
    CHECK(w.battery(9000, Format::RECORDING_STOP, 873, true, false, 4012, uint8_t(Reason::AWAKE)));
    CHECK(w.battery(9500, Format::PERIODIC, Format::kBatteryUnknown, false, true, 0, 0));
    CHECK(w.flush());
    CHECK(sink.bytes.size() == 2 * (2 + Format::kBatteryPayload));
    CHECK(sink.bytes[0] == Format::BATTERY && sink.bytes[1] == Format::kBatteryPayload);
    CHECK(rd32(sink.bytes, 2) == 9000);
    CHECK(sink.bytes[6] == Format::RECORDING_STOP);
    CHECK(sink.bytes[7] == (873 & 0xFF) && sink.bytes[8] == (873 >> 8));
    CHECK(sink.bytes[9] == Format::kBatteryUsb);
    CHECK(sink.bytes[10] == (4012 & 0xFF) && sink.bytes[11] == (4012 >> 8));
    CHECK(sink.bytes[12] == uint8_t(Reason::AWAKE));
    const size_t b = 13;
    CHECK(sink.bytes[b + 7] == 0xFF && sink.bytes[b + 8] == 0xFF);
    CHECK(sink.bytes[b + 9] == Format::kBatteryCharging);
}

// ------------------------------------------------------------------ battery

static void test_battery_conversions()
{
    CHECK(batteryTenths(87.3f) == 873);
    CHECK(batteryTenths(0.0f) == 0);
    CHECK(batteryTenths(100.0f) == 1000);
    CHECK(batteryTenths(-1.0f) == Format::kBatteryUnknown);
    CHECK(batteryTenths(101.0f) == Format::kBatteryUnknown);
    CHECK(batteryTenths(std::nanf("")) == Format::kBatteryUnknown);
    CHECK(batteryMillivolts(4.012f) == 4012);
    CHECK(batteryMillivolts(-1.0f) == 0);
    CHECK(batteryMillivolts(std::nanf("")) == 0);
}

static void test_periodic_battery_every_thirty_idle_and_ten_recording()
{
    BatteryLogPolicy b;
    CHECK(b.periodicDue(1000, false));  // nothing logged yet
    b.logged(1000);
    CHECK(!b.periodicDue(1000 + 29 * kMin, false));
    CHECK(b.periodicDue(1000 + 30 * kMin, false));
    CHECK(!b.periodicDue(1000 + 9 * kMin, true));
    CHECK(b.periodicDue(1000 + 10 * kMin, true));
    // A transition's own entry resets the clock.
    b.logged(1000 + 25 * kMin);
    CHECK(!b.periodicDue(1000 + 30 * kMin, false));
}

static void test_periodic_battery_survives_the_clock_wrap()
{
    BatteryLogPolicy b;
    b.logged(0xFFFFFFFFu - 5 * kMin);
    CHECK(!b.periodicDue(0xFFFFFFFFu - 5 * kMin + 29 * kMin, false));
    CHECK(b.periodicDue(0xFFFFFFFFu - 5 * kMin + 31 * kMin, false));
}

static void test_accel_blocks_split_at_255_and_at_gaps()
{
    MemorySink sink;
    RecordWriter w(sink);
    std::vector<AccelSample> s;
    for (int i = 0; i < 300; ++i) s.push_back({uint32_t(1000 + i * 20), int16_t(i), 0, 1000});
    s.push_back({s.back().tMs + 1000, 1, 2, 3});  // a gap a u8 cannot carry
    CHECK(w.accel(s.data(), s.size()));
    CHECK(w.flush());
    // Blocks: 255, 45, 1.
    size_t at = 0, blocks = 0, samples = 0;
    while (at < sink.bytes.size()) {
        CHECK(sink.bytes[at] == Format::ACCEL_BLOCK);
        const uint8_t n = sink.bytes[at + 1];
        samples += n;
        ++blocks;
        at += 6 + size_t(n) * 7;
    }
    CHECK(at == sink.bytes.size());
    CHECK(blocks == 3);
    CHECK(samples == 301);
}

static void test_buffer_spills_to_the_sink_without_loss()
{
    MemorySink sink;
    RecordWriter w(sink);
    for (int i = 0; i < 1000; ++i) w.hr(uint32_t(i * 1000), 60.0f, 1.0f);
    CHECK(w.bytesWritten() == 13000);
    CHECK(w.flush());
    CHECK(sink.bytes.size() == 13000);
}

static void test_a_failing_sink_is_reported()
{
    MemorySink sink;
    sink.fail = true;
    RecordWriter w(sink);
    bool ok = true;
    for (int i = 0; i < 1000 && ok; ++i) ok = w.hr(uint32_t(i), 60.0f, 1.0f);
    CHECK(!ok);
}

// ------------------------------------------------------------------ fixture

static bool writeFixture(const char* path)
{
    MemorySink sink;
    RecordWriter w(sink);
    w.begin(5000, 1763938800, -28800, "1.1.0");  // 2026-11-23 23:00 UTC, PST
    w.mode(5000, 0, uint8_t(Reason::STARTUP));
    w.battery(5000, Format::APP_START, 873, false, false, 4012, 0);
    w.touch(5100, true);
    w.charging(5200, false, false);
    w.steps(5300, 4321);
    w.motion(5400, 0);
    w.minute(65000, 60, 12, -20, 15, 990);
    w.mode(70000, 1, uint8_t(Reason::STILL));
    w.battery(70000, Format::RECORDING_START, 861, false, false, 3990, uint8_t(Reason::STILL));
    std::vector<AccelSample> s;
    for (int i = 0; i < 100; ++i) {
        s.push_back({uint32_t(70000 + i * 20), int16_t(i - 50), int16_t(-i), int16_t(1000 + i % 3)});
    }
    w.accel(s.data(), s.size());
    w.hr(71000, 58.5f, 0.75f);
    w.hr(72000, 57.25f, 1.0f);
    w.mode(80000, 0, uint8_t(Reason::WALKING));
    w.battery(80000, Format::RECORDING_STOP, 855, true, true, 4100, uint8_t(Reason::WALKING));
    w.battery(90000, Format::PERIODIC, Format::kBatteryUnknown, false, false, 0, 0);
    w.flush();
    // A torn final record, as a power loss leaves: HR tag plus two bytes.
    sink.bytes.push_back(Format::HR);
    sink.bytes.push_back(0x10);
    sink.bytes.push_back(0x27);

    FILE* f = std::fopen(path, "wb");
    if (!f) return false;
    const bool ok = std::fwrite(sink.bytes.data(), 1, sink.bytes.size(), f) == sink.bytes.size();
    std::fclose(f);
    return ok;
}

int main(int argc, char** argv)
{
    test_starts_after_eighteen_still_minutes_while_worn();
    test_nightstand_never_starts();
    test_charger_blocks_start();
    test_rolling_over_does_not_reset_the_count();
    test_three_restless_minutes_in_twenty_do_not_start();
    test_restless_minutes_age_out_of_the_window();
    test_rolling_over_does_not_stop();
    test_walking_stops();
    test_slow_steps_across_hours_do_not_stop();
    test_steps_from_before_the_recording_do_not_count();
    test_waking_up_stops_without_walking();
    test_restless_sleep_does_not_stop();
    test_awake_minutes_while_idle_are_ignored();
    test_unworn_stops_after_five_minutes();
    test_brief_loss_of_contact_does_not_stop();
    test_charger_stops_and_cap_stops();
    test_clock_wrap_is_harmless();
    test_header_and_clock();
    test_app_version_is_capped_and_never_overruns();
    test_battery_record_layout();
    test_battery_conversions();
    test_periodic_battery_every_thirty_idle_and_ten_recording();
    test_periodic_battery_survives_the_clock_wrap();
    test_accel_blocks_split_at_255_and_at_gaps();
    test_buffer_spills_to_the_sink_without_loss();
    test_a_failing_sink_is_reported();

    if (argc == 3 && std::strcmp(argv[1], "--fixture") == 0) {
        if (!writeFixture(argv[2])) {
            std::printf("could not write fixture %s\n", argv[2]);
            return 2;
        }
    }

    std::printf("%d checks, %d failed\n", gChecks, gFailures);
    return gFailures ? 1 : 0;
}
