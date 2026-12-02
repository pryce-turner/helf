/**
 * Walch activity counts from the wrist's Z axis, computed as the samples
 * arrive (plan 0031 §2–§3).
 *
 * The recipe is Walch et al. 2019's `build_activity_counts_without_matlab`
 * (ojwalch/sleep_classifiers, activity_count_service.py):
 *
 *   1. Z resampled onto an exact 50 Hz grid from the first sample (linear).
 *   2. 5th-order Butterworth band-pass, 3–11 Hz, run forward and then
 *      backward (scipy `filtfilt`).
 *   3. |·|, then binned: 128 bins over 0–5 g, numbered from 1
 *      (`np.digitize`), so a still wrist scores 1.
 *   4. The largest bin in each second, summed over 15 s.
 *
 * The output is that sum. Walch then takes `(sum − 18) × 3.07`, clipped at
 * 0; Helf applies it, so the watch's numbers stay the raw integers.
 *
 * The backward pass runs over 15 s blocks plus 5 s of look-ahead that is then
 * thrown away. The filter's impulse response is below 1e-9 after 5 s, so the
 * result is whole-night `filtfilt` to within float rounding, with each count
 * ~20 s late. The forward pass starts in its steady state for the first
 * sample (scipy's `sosfilt_zi`), so recording does not open with a 1 g step.
 *
 * This is the only implementation. Training runs it compiled for the host
 * over PhysioNet (`Tests/count_cli.cpp`), so the model learns exactly the
 * counts the watch produces. Changing it means retraining.
 */

#pragma once

#include <cstdint>

namespace SleepLog {

class CountSink {
public:
    /// `tMs` is the start of the 15 s period, on the boot clock.
    virtual void onCount(uint32_t tMs, uint16_t sum) = 0;

protected:
    ~CountSink() = default;
};

class ActivityCount {
public:
    explicit ActivityCount(CountSink& sink) : mSink(sink) {}

    /// One accelerometer Z sample, milli-g, boot-clock milliseconds.
    void add(uint32_t tMs, int16_t zMg);

    /// Ends the stream: emits every whole 15 s period still buffered and
    /// forgets the rest. The next add() starts a new stream.
    void finish();

    static constexpr uint32_t kRateHz     = 50;
    static constexpr uint32_t kStepMs     = 1000 / kRateHz;
    static constexpr uint32_t kPeriodS    = 15;
    static constexpr uint32_t kLookaheadS = 5;
    static constexpr uint32_t kBlock      = kPeriodS * kRateHz;               // 750
    static constexpr uint32_t kBuffer     = (kPeriodS + kLookaheadS) * kRateHz; // 1000
    /// A gap longer than this ends the stream instead of being bridged.
    static constexpr uint32_t kMaxGapMs   = 10000;

    /// Bins are numbered 1..129 like `np.digitize` over 129 edges 0..5 g.
    static constexpr float    kBinMg  = 5000.0f / 128.0f;
    static constexpr uint16_t kMaxBin = 129;

    static uint16_t bin(float absMg);

private:
    void push(float zMg);
    /// Backward pass over `n` buffered samples; emits the first `periods`
    /// whole 15 s periods.
    void emit(uint32_t n, uint32_t periods);

    CountSink& mSink;
    float    mBuf[kBuffer] {};
    uint32_t mUsed = 0;
    float    mState[5][2] {};
    bool     mStarted = false;
    uint32_t mGridMs = 0;   ///< time of the next grid point
    uint32_t mBlockMs = 0;  ///< time of mBuf[0]
    uint32_t mPrevMs = 0;
    float    mPrevZ = 0.0f;
};

} // namespace SleepLog
