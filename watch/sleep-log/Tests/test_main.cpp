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

#include <algorithm>
#include <utility>

#include "ActivityCount.hpp"
#include "AlarmPolicy.hpp"
#include "BatteryLog.hpp"
#include "RecordWriter.hpp"
#include "SleepConfig.hpp"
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

// -------------------------------------------------------------- HR blocks

static void test_hr_samples_pack_into_blocks_and_break_at_gaps()
{
    MemorySink sink;
    RecordWriter w(sink);
    uint32_t t = 10000;
    for (int i = 0; i < 70; ++i) {  // 60 + 10: the cap splits it
        CHECK(w.hrSample(t, 41.6f, 3.0f));
        t += (i % 2) ? 999 : 1001;
    }
    t += 5000;  // a gap: a new block
    CHECK(w.hrSample(t, 300.0f, -1.0f));
    CHECK(w.flush());

    size_t at = 0;
    std::vector<int> sizes;
    while (at < sink.bytes.size()) {
        CHECK(sink.bytes[at] == Format::HR_BLOCK);
        const uint8_t len = sink.bytes[at + 1];
        sizes.push_back((len - 8) / 2);
        at += 2 + len;
    }
    CHECK(at == sink.bytes.size());
    CHECK((sizes == std::vector<int>{60, 10, 1}));
    CHECK(rd32(sink.bytes, 2) == 10000);  // first block: t0
    CHECK(sink.bytes[10] == 42 && sink.bytes[11] == 3);
    // The last block: one sample, bpm clamped to 255, trust to 0.
    const size_t last = sink.bytes.size() - 12;
    CHECK(rd32(sink.bytes, last + 2) == t && rd32(sink.bytes, last + 6) == t);
    CHECK(sink.bytes[last + 10] == 255 && sink.bytes[last + 11] == 0);
}

static void test_reset_drops_held_hr()
{
    MemorySink sink;
    RecordWriter w(sink);
    w.hrSample(1000, 50.0f, 3.0f);
    w.reset();
    CHECK(w.flush());
    CHECK(sink.bytes.empty());
}

// ----------------------------------------------------------- activity count

struct CountList : CountSink {
    std::vector<std::pair<uint32_t, uint16_t>> got;
    void onCount(uint32_t tMs, uint16_t sum) override { got.push_back({tMs, sum}); }
};

static void test_count_matches_walch_scipy_on_a_fixed_signal()
{
    // Integer-only, so the host and the watch see the same samples. The
    // expected sums are Walch's own Python (scipy butter + filtfilt, digitize,
    // max per second, 15 s sums) on this signal: plan 0031 §3.
    static const int tri[8] = {0, 1, 2, 1, 0, -1, -2, -1};
    static const int amps[8] = {0, 20, 40, 80, 160, 320, 640, 0};
    CountList out;
    ActivityCount c(out);
    const int n = 8 * 750 + 300;
    for (int i = 0; i < n; ++i) {
        const int a = amps[std::min(i / 750, 7)];
        c.add(uint32_t(5000 + i * 20), int16_t(1000 + a * tri[i % 8]));
    }
    c.finish();
    const uint16_t expected[8] = {15, 16, 30, 61, 107, 214, 423, 23};
    CHECK(out.got.size() == 8);
    for (size_t k = 0; k < out.got.size() && k < 8; ++k) {
        CHECK(out.got[k].first == 5000 + k * 15000);
        CHECK(out.got[k].second == expected[k]);
    }
}

static void test_count_resamples_jittered_input()
{
    // A still wrist sampled at 19–21 ms: every second's peak bin is 1.
    CountList out;
    ActivityCount c(out);
    uint32_t t = 0;
    for (int i = 0; i < 3100; ++i) {
        c.add(t, 1000);
        t += 19 + (i % 3);
    }
    c.finish();
    CHECK(out.got.size() == 4);
    for (auto& p : out.got) CHECK(p.second == 15);
}

static void test_count_gap_ends_the_stream()
{
    CountList out;
    ActivityCount c(out);
    for (int i = 0; i < 800; ++i) c.add(uint32_t(i * 20), 1000);
    // 11 s later: the 16 s before are emitted as one period, a new stream starts.
    const uint32_t restart = 800 * 20 + 11000;
    for (int i = 0; i < 800; ++i) c.add(restart + uint32_t(i * 20), 1000);
    c.finish();
    CHECK(out.got.size() == 2);
    CHECK(out.got.size() == 2 && out.got[0].first == 0 && out.got[1].first == restart);
}

static void test_count_bins_like_digitize()
{
    CHECK(ActivityCount::bin(0.0f) == 1);
    CHECK(ActivityCount::bin(39.0f) == 1);
    CHECK(ActivityCount::bin(39.0625f) == 2);
    CHECK(ActivityCount::bin(4999.0f) == 128);
    CHECK(ActivityCount::bin(5000.0f) == 129);
    CHECK(ActivityCount::bin(90000.0f) == 129);
}

// ------------------------------------------------------------------ config

static void test_config_parses_what_helf_writes()
{
    const char* j = "{\"v\": 1, \"alarm\": {\"enabled\": true, \"time\": \"06:45\", "
                    "\"days\": [1, 2, 3, 4, 5], \"windowMin\": 30, \"hrRiseBpm\": 6, \"buzzer\": true}, "
                    "\"raw\": true}";
    SleepConfig c;
    CHECK(parseSleepConfig(j, std::strlen(j), c));
    CHECK(c.alarmEnabled);
    CHECK(c.alarmMinute == 6 * 60 + 45);
    CHECK(c.alarmDays == 0x3E);
    CHECK(c.windowMin == 30);
    CHECK(c.hrRiseBpm == 6);
    CHECK(c.buzzer);
    CHECK(c.raw);

    // Byte for byte what sleep_settings.config_bytes writes (compact).
    const char* helf = "{\"v\":1,\"alarm\":{\"enabled\":true,\"time\":\"06:45\",\"days\":[0,6],"
                       "\"windowMin\":20,\"hrRiseBpm\":4,\"buzzer\":true},\"raw\":false}\n";
    SleepConfig h;
    CHECK(parseSleepConfig(helf, std::strlen(helf), h));
    CHECK(h.alarmEnabled && h.alarmMinute == 6 * 60 + 45 && h.alarmDays == 0x41);
    CHECK(h.windowMin == 20 && h.hrRiseBpm == 4 && h.buzzer && !h.raw);
}

static void test_config_defaults_and_refusals()
{
    SleepConfig c;
    c.raw = true;
    CHECK(!parseSleepConfig("{}", 2, c));
    CHECK(c.raw);  // untouched on refusal
    const char* v2 = "{\"v\": 2}";
    CHECK(!parseSleepConfig(v2, std::strlen(v2), c));

    const char* bad = "{\"v\":1,\"alarm\":{\"enabled\":true,\"time\":\"25:00\",\"days\":[9,0]}}";
    CHECK(parseSleepConfig(bad, std::strlen(bad), c));
    CHECK(!c.alarmEnabled);  // a time it cannot read is no alarm
    CHECK(c.alarmDays == 0x01);
    CHECK(!c.raw);

    const char* wide = "{\"v\":1,\"alarm\":{\"enabled\":true,\"time\":\"7:05\",\"windowMin\":500}}";
    CHECK(parseSleepConfig(wide, std::strlen(wide), c));
    CHECK(c.alarmEnabled && c.alarmMinute == 7 * 60 + 5);
    CHECK(c.windowMin == SleepConfig::kMaxWindowMin);
}

// ------------------------------------------------------------------- alarm

namespace {

// 2026-12-03 is a Thursday (tm_wday 4). Local midnight is set to unix
// 2026-12-03 00:00 UTC for the arithmetic; only differences matter.
constexpr uint32_t kMidnight = 1796256000u;
constexpr uint8_t kThursday = 4;

struct AlarmRig {
    AlarmPolicy a;
    uint32_t ms = 1000000;
    uint32_t unix = kMidnight + 6 * 3600;  // 06:00
    std::vector<AlarmAction> got;

    AlarmRig(uint16_t minute = 7 * 60, uint8_t days = 1u << kThursday)
    {
        SleepConfig c;
        c.alarmEnabled = true;
        c.alarmMinute = minute;
        c.alarmDays = days;
        c.windowMin = 30;
        a.configure(c);
    }
    uint32_t secOfDay() const { return unix - kMidnight; }
    void tick()
    {
        AlarmAction act {};
        while (a.tick(ms, unix, secOfDay(), kThursday, act)) got.push_back(act);
    }
    /// One second of sleep data: HR and 50 accelerometer samples.
    void second(float bpm, bool moving)
    {
        a.onHr(ms, bpm);
        for (int i = 0; i < 50; ++i) a.onAccel(ms + uint32_t(i) * 20, moving && i % 4 == 0);
        ms += 1000;
        unix += 1;
        tick();
    }
    void sleepFor(uint32_t s, float bpm = 45.0f)
    {
        for (uint32_t i = 0; i < s; ++i) second(bpm, false);
    }
};

} // namespace

static void test_alarm_arms_at_window_and_rings_at_deadline_without_data()
{
    AlarmRig r;
    r.unix = kMidnight + 6 * 3600 + 29 * 60;  // 06:29
    r.tick();
    CHECK(r.got.empty());
    r.unix += 60;  // 06:30
    r.tick();
    CHECK(r.got.size() == 1 && r.got[0].event == AlarmEvent::ARMED);
    CHECK(r.got[0].targetUnix == kMidnight + 7 * 3600);
    r.unix = kMidnight + 7 * 3600 - 1;
    r.tick();
    CHECK(r.got.size() == 1);
    r.unix += 1;
    r.tick();
    CHECK(r.got.size() == 2 && r.got[1].event == AlarmEvent::RING &&
          r.got[1].reason == AlarmReason::DEADLINE);
    CHECK(r.a.ringing());
}

static void test_alarm_rings_early_on_arousal()
{
    AlarmRig r;
    r.unix = kMidnight + 6 * 3600 + 20 * 60;  // 06:20: baseline builds before the window
    r.sleepFor(15 * 60);
    CHECK(r.got.size() == 1 && r.got[0].event == AlarmEvent::ARMED);
    // Rolling over with HR up 8 bpm: an arousal inside the window.
    for (int i = 0; i < 30 && !r.a.ringing(); ++i) r.second(53.0f, true);
    CHECK(r.a.ringing());
    CHECK(r.got.size() == 2 && r.got[1].reason == AlarmReason::AROUSAL);
    CHECK(r.unix < kMidnight + 7 * 3600);
}

static void test_alarm_ignores_movement_without_hr_rise_until_sustained()
{
    AlarmRig r;
    r.unix = kMidnight + 6 * 3600 + 20 * 60;
    r.sleepFor(15 * 60);
    // Moving with a flat HR: not an arousal at once; a minute of it is.
    for (int i = 0; i < 40; ++i) r.second(45.0f, true);
    CHECK(!r.a.ringing());
    for (int i = 0; i < 60 && !r.a.ringing(); ++i) r.second(45.0f, true);
    CHECK(r.a.ringing() && r.got.back().reason == AlarmReason::MOTION);
}

static void test_alarm_does_not_fire_on_quiet_sleep()
{
    AlarmRig r;
    r.unix = kMidnight + 6 * 3600 + 20 * 60;
    r.sleepFor(39 * 60);  // to 06:59
    CHECK(!r.a.ringing());
    r.sleepFor(60);
    CHECK(r.a.ringing() && r.got.back().reason == AlarmReason::DEADLINE);
}

static void test_alarm_stops_on_steps_unworn_or_timeout_and_rings_once()
{
    {
        AlarmRig r;
        r.a.onSteps(500);
        r.unix = kMidnight + 7 * 3600;
        r.tick();
        CHECK(r.a.ringing());
        CHECK(r.a.pulseDue(r.ms));
        CHECK(!r.a.pulseDue(r.ms + 5000));
        CHECK(r.a.pulseDue(r.ms + 10000));
        r.a.onSteps(519);
        r.tick();
        CHECK(r.a.ringing());
        r.a.onSteps(520);
        r.tick();
        CHECK(!r.a.ringing() && r.got.back().event == AlarmEvent::STOP &&
              r.got.back().reason == AlarmReason::STEPS);
        // The same alarm does not arm again the same day.
        r.unix += 60;
        r.tick();
        CHECK(r.got.back().event == AlarmEvent::STOP);
    }
    {
        AlarmRig r;
        r.unix = kMidnight + 7 * 3600;
        r.tick();
        r.a.onWorn(false);
        r.tick();
        CHECK(r.got.back().reason == AlarmReason::UNWORN);
    }
    {
        AlarmRig r;
        r.unix = kMidnight + 7 * 3600;
        r.tick();
        r.ms += AlarmPolicy::kRingMs;
        r.tick();
        CHECK(r.got.back().reason == AlarmReason::TIMEOUT);
    }
}

static void test_alarm_days_and_midnight_window()
{
    // 00:10 alarm on Friday; window opens Thursday 23:40.
    AlarmRig r(10, 1u << ((kThursday + 1) % 7));
    r.unix = kMidnight + 23 * 3600 + 39 * 60;
    r.tick();
    CHECK(r.got.empty());
    r.unix += 60;
    r.tick();
    CHECK(r.got.size() == 1 && r.got[0].targetUnix == kMidnight + 86400 + 600);

    // Not an enabled day: nothing.
    AlarmRig off(7 * 60, 1u << 1);
    off.unix = kMidnight + 7 * 3600;
    off.tick();
    CHECK(off.got.empty());
    CHECK(off.a.msUntilDue(off.unix, off.secOfDay(), kThursday) == 0xFFFFFFFFu);
}

static void test_alarm_turned_off_while_armed_is_recorded()
{
    AlarmRig r;
    r.unix = kMidnight + 6 * 3600 + 40 * 60;
    r.tick();
    CHECK(r.got.size() == 1);
    SleepConfig off;
    r.a.configure(off);
    r.tick();
    CHECK(r.got.size() == 2 && r.got[1].reason == AlarmReason::DISABLED);
    r.unix = kMidnight + 7 * 3600;
    r.tick();
    CHECK(r.got.size() == 2 && !r.a.ringing());
}

static void test_alarm_wait_hint()
{
    AlarmRig r;
    r.unix = kMidnight + 5 * 3600;  // 05:00, window opens 06:30
    CHECK(r.a.msUntilDue(r.unix, r.secOfDay(), kThursday) == 90u * 60u * 1000u);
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
    // Plan 0031 records.
    w.hrSample(100000, 44.4f, 3.0f);
    w.hrSample(101001, 45.0f, 2.0f);
    w.hrSample(101999, 46.0f, 3.0f);
    w.hrSample(110000, 60.0f, 1.0f);  // after a gap: its own block
    w.count(100000, 15);
    w.count(115000, 423);
    w.epoch(100000, 1500, 7, 12);
    w.alarm(120000, uint8_t(AlarmEvent::RING), uint8_t(AlarmReason::AROUSAL), 1763967600u);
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
    test_accel_blocks_split_at_255_and_at_gaps();
    test_buffer_spills_to_the_sink_without_loss();
    test_a_failing_sink_is_reported();
    test_hr_samples_pack_into_blocks_and_break_at_gaps();
    test_reset_drops_held_hr();
    test_count_matches_walch_scipy_on_a_fixed_signal();
    test_count_resamples_jittered_input();
    test_count_gap_ends_the_stream();
    test_count_bins_like_digitize();
    test_config_parses_what_helf_writes();
    test_config_defaults_and_refusals();
    test_alarm_arms_at_window_and_rings_at_deadline_without_data();
    test_alarm_rings_early_on_arousal();
    test_alarm_ignores_movement_without_hr_rise_until_sustained();
    test_alarm_does_not_fire_on_quiet_sleep();
    test_alarm_stops_on_steps_unworn_or_timeout_and_rings_once();
    test_alarm_days_and_midnight_window();
    test_alarm_turned_off_while_armed_is_recorded();
    test_alarm_wait_hint();

    if (argc == 3 && std::strcmp(argv[1], "--fixture") == 0) {
        if (!writeFixture(argv[2])) {
            std::printf("could not write fixture %s\n", argv[2]);
            return 2;
        }
    }

    std::printf("%d checks, %d failed\n", gChecks, gFailures);
    return gFailures ? 1 : 0;
}
