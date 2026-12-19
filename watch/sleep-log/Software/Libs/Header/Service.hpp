/**
 * SleepLog service: an autostarted, headless background service that records
 * heart rate and wrist motion at full rate while you are (probably) asleep,
 * and writes it in 10-minute chunk files for Helf to fetch (plan 0024).
 *
 * Packed as a Glance (the only GUI-less app type), so the glances screen also
 * shows a one-line status tile. The tile is a view only: showing or hiding it
 * never starts, stops or changes a recording, and unlike the SDK's example
 * glances this service does not exit on EVENT_GLANCE_STOP.
 *
 * The decisions live in `SleepPolicy` and the encoding in `RecordWriter`, both
 * tested on the host. This class is the SDK plumbing around them and cannot be
 * tested off the watch, so it is kept free of decisions.
 */

#pragma once

#include <cstdint>
#include <ctime>
#include <memory>

#include "SDK/Glance/GlanceControl.hpp"
#include "SDK/Kernel/Kernel.hpp"
#include "SDK/SensorLayer/SensorConnection.hpp"
#include "SDK/SensorLayer/SensorDataBatch.hpp"

#include "ActivityCount.hpp"
#include "AlarmPolicy.hpp"
#include "BatteryLog.hpp"
#include "RecordWriter.hpp"
#include "SleepConfig.hpp"
#include "SleepPolicy.hpp"

class Service
{
public:
    explicit Service(SDK::Kernel& kernel);
    ~Service();

    void run();

private:
    class FileSink : public SleepLog::ByteSink {
    public:
        std::unique_ptr<SDK::Interface::IFile> file;
        bool write(const uint8_t* data, size_t size) override;
    };

    /// Activity counts go straight into the chunk as COUNT records.
    class CountWriter : public SleepLog::CountSink {
    public:
        explicit CountWriter(SleepLog::RecordWriter& w) : mWriter(w) {}
        void onCount(uint32_t tMs, uint16_t sum) override { mWriter.count(tMs, sum); }

    private:
        SleepLog::RecordWriter& mWriter;
    };

    // Sensors
    void connectIdle();
    void connectRecording();
    void connectState();
    void updateAlertProfile();
    void handleSensors(uint32_t handle, SDK::Sensor::DataBatch& batch);
    void onAccel(SDK::Sensor::DataBatch& batch);
    void foldIdleMinute(const SleepLog::AccelSample& s);
    void foldRecordingMinute(const SleepLog::AccelSample& s);
    void setRecordingMarker(bool on);

    void endRecordingStreams(uint32_t nowMs);

    // Battery log (plan 0024 §11)
    void logBattery(uint8_t event, uint8_t reason, uint32_t nowMs);

    // Config and smart alarm (plan 0031 §5–§6)
    void loadConfigIfChanged(uint32_t nowMs, bool force);
    void tickAlarm(uint32_t nowMs);
    uint32_t loopWaitMs() const;
    void vibrate(uint32_t ringingForMs);
    void stopRinging();

    // Mode
    void applyTransition(const SleepLog::Transition& t, uint32_t nowMs);

    // Files
    bool openChunk(uint32_t nowMs);
    void closeChunk();
    void rotateIfDue(uint32_t nowMs);
    void recoverPartials();
    void pruneOldDays();

    // Glance tile (status only)
    void onGlanceStart();
    void refreshGlance();
    void pushGlance();

    SDK::Kernel& mKernel;

    SDK::Sensor::Connection mAccel;
    SDK::Sensor::Connection mHr;
    SDK::Sensor::Connection mTouch;
    SDK::Sensor::Connection mSteps;
    SDK::Sensor::Connection mCharging;
    SDK::Sensor::Connection mMotion;
    // On change only (no period), like the stock clockfaces use it.
    SDK::Sensor::Connection mBatteryLevel;
    // Voltage only; a long period, since nothing here needs it fresh.
    SDK::Sensor::Connection mBatteryMetrics;

    SleepLog::SleepPolicy  mPolicy;
    // Latest battery state the sensors reported; the log writes these.
    uint16_t mBattTenths = SleepLog::Format::kBatteryUnknown;
    uint16_t mBattMv = 0;
    bool     mBattUsb = false;
    bool     mBattCharging = false;
    FileSink               mSink;
    SleepLog::RecordWriter mWriter;
    CountWriter            mCountWriter;
    SleepLog::ActivityCount mCount;
    SleepLog::SleepConfig  mConfig;
    SleepLog::AlarmPolicy  mAlarm;
    // alarm.json as last seen, to notice Helf replacing it.
    size_t      mConfigSize = 0;
    std::time_t mConfigUtc = 0;
    bool        mConfigSeen = false;
    uint32_t    mConfigCheckedMs = 0;
    uint32_t    mRingStartMs = 0;
    uint32_t    mLastBatteryMs = 0;
    // 30 s motion summary while recording (EPOCH records).
    uint32_t mEpochStartMs = 0;
    uint16_t mEpochSamples = 0;
    uint16_t mEpochActive = 0;
    uint32_t mEpochDeltaSum = 0;
    char     mChunkPath[96] {};
    bool     mChunkOpen = false;
    uint32_t mChunkOpenedMs = 0;
    uint32_t mLastFlushMs = 0;

    // Idle-minute accumulator (1 Hz samples, folded per minute).
    uint32_t mMinuteStartMs = 0;
    uint16_t mMinuteSamples = 0;
    uint16_t mMinuteMaxDeltaMg = 0;
    int32_t  mMinuteSum[3] {};
    bool     mHavePrev = false;
    SleepLog::AccelSample mPrev {};
    // Recording minute (plan 0024 §10): samples, and how many moved more
    // than the policy's activeDeltaMg since the previous one.
    uint32_t mRecMinuteStartMs = 0;
    uint16_t mRecMinuteSamples = 0;
    uint16_t mRecMinuteActive = 0;

    // Glance tile. Built once, on the first EVENT_GLANCE_START.
    SDK::Glance::Form        mGlanceUI;
    SDK::Glance::ControlText mGlanceTitle;
    SDK::Glance::ControlText mGlanceValue;
    bool        mGlanceBuilt = false;
    bool        mGlanceVisible = false;
    uint32_t    mGlanceRefreshedMs = 0;
    /// Alarm armed or ringing: the short-latency sensor profile is in force.
    bool        mAlert = false;
    std::time_t mRecordingSinceUtc = 0;

    static constexpr int16_t kTitleX = 18;
    static constexpr int16_t kTitleY = 0;
    static constexpr int16_t kTitleW = 205;
    static constexpr int16_t kTitleH = 30;
    static constexpr int16_t kValueX = 18;
    static constexpr int16_t kValueY = 32;
    static constexpr int16_t kValueW = 205;
    static constexpr int16_t kValueH = 30;

    static constexpr const char* kRoot = "Sleep";
    /// Present exactly while recording, so the phone can tell the watch is
    /// asleep-tracking from a LISTDIR alone (plan 0025 §12).
    static constexpr const char* kRecordingMarker = "Sleep/.recording";

    // Sensor rates, in the SDK's units: milliseconds.
    //
    // Battery (1.4.0): every batch is a wake-up of this service, so latencies
    // are as long as each consumer allows. The sampling rates are unchanged,
    // so the data is the same; it arrives in fewer, larger batches. A batch
    // is delivered when its queue fills, and the queue holds at most 500
    // samples (the SDK's sensor queue), so no latency here may exceed
    // 500 periods. Wake-ups per hour went from ~310 to ~40 idle and from
    // ~4,600 to ~600 recording.
    static constexpr float    kIdleAccelPeriodMs  = 1000.0f;   // 1 Hz
    static constexpr uint32_t kIdleAccelLatencyMs = 300000;    // 300 samples; a start is ≤5 min later
    static constexpr float    kRecAccelPeriodMs   = 20.0f;     // ~50 Hz
    static constexpr uint32_t kRecAccelLatencyMs  = 8000;      // 400 samples
    static constexpr float    kHrPeriodMs         = 1000.0f;   // the sensor's minimum
    static constexpr uint32_t kHrLatencyMs        = 60000;
    /// AlarmPolicy::hrUp() wants 20 of the last 30 s of HR: ≤10 s stale.
    static constexpr uint32_t kHrAlertLatencyMs   = 5000;
    // Touch and steps: worn for the start rule, 5 min unworn and 100 steps
    // in 10 min for the stop rules. None of those needs them sooner.
    static constexpr float    kIdleStatePeriodMs  = 60000.0f;
    static constexpr uint32_t kIdleStateLatencyMs = 300000;
    static constexpr float    kRecStatePeriodMs   = 30000.0f;
    static constexpr uint32_t kRecStateLatencyMs  = 60000;
    // While the alarm is armed or ringing: 20 steps stop it, so promptly.
    static constexpr float    kAlertStatePeriodMs  = 10000.0f;
    static constexpr uint32_t kAlertStateLatencyMs = 30000;
    /// The glance tile shows minutes; EVENT_GLANCE_TICK comes far faster.
    static constexpr uint32_t kGlanceRefreshMs = 5000;

    // An hour: Helf syncs hourly while recording (plan 0031 §4, was 10 min).
    static constexpr uint32_t kRecChunkMs   = 60u * 60u * 1000u;
    static constexpr uint32_t kIdleChunkMs  = 6u * 60u * 60u * 1000u;
    // The log's own cadence (kRecBatteryMs): a fresher voltage is never written.
    static constexpr float    kBatteryMetricsPeriodMs  = 600000.0f;  // 10 min
    static constexpr uint32_t kBatteryMetricsLatencyMs = 600000;
    // Fewer, larger writes; a reboot loses at most this much (was 60 s).
    static constexpr uint32_t kFlushMs      = 5u * 60u * 1000u;
    // Sensor batches wake the loop anyway; this only bounds a silent stretch.
    static constexpr uint32_t kLoopWaitMs   = 60u * 1000u;
    static constexpr uint32_t kKeepDays     = 14;
    static constexpr uint32_t kRecBatteryMs = 10u * 60u * 1000u;
    static constexpr uint32_t kEpochMs      = 30u * 1000u;
    /// alarm.json changes only when Settings › Sleep is saved (was 1 min).
    static constexpr uint32_t kConfigCheckMs = 5u * 60u * 1000u;
    /// Ringing longer than this adds the buzzer, when the config allows it.
    static constexpr uint32_t kBuzzerAfterMs = 60u * 1000u;
    static constexpr const char* kConfigPath = "alarm.json";
    static constexpr size_t kMaxConfigBytes = 1024;
};
