#include "ActivityCount.hpp"

#include <cmath>
#include <cstring>

namespace SleepLog {

namespace {

// scipy.signal.butter(5, [3/25, 11/25], 'bandpass', output='sos'):
// b0 b1 b2 a0 a1 a2 per section, a0 = 1.
constexpr float kSos[5][6] = {
    {0.009003633431614054f, 0.018007266863228108f, 0.009003633431614054f, 1.0f, -0.9387270422892566f, 0.2905268567319165f},
    {1.0f, 2.0f, 1.0f, 1.0f, -0.47621864566814015f, 0.31173042775150483f},
    {1.0f, 0.0f, -1.0f, 1.0f, -1.4417294507930563f, 0.6040498646191705f},
    {1.0f, -2.0f, 1.0f, 1.0f, -0.3452640755024747f, 0.6788117778098951f},
    {1.0f, -2.0f, 1.0f, 1.0f, -1.7277510840611114f, 0.8634999255240599f},
};

// scipy.signal.sosfilt_zi of the above: the state for a constant unit input.
constexpr float kZi[5][2] = {
    {0.0933686028457483f, -0.020738250590665107f},
    {0.38773329411788937f, -0.05040857035612762f},
    {-0.49010553039525173f, -0.49010553039525173f},
    {0.0f, 0.0f},
    {0.0f, 0.0f},
};

/// One sample through the cascade, transposed direct form II (as scipy).
inline float step(float x, float (&z)[5][2])
{
    for (int s = 0; s < 5; ++s) {
        const float* c = kSos[s];
        const float y = c[0] * x + z[s][0];
        z[s][0] = c[1] * x - c[4] * y + z[s][1];
        z[s][1] = c[2] * x - c[5] * y;
        x = y;
    }
    return x;
}

/// a − b on the wrapping boot clock, as a signed difference.
inline int32_t since(uint32_t a, uint32_t b) { return static_cast<int32_t>(a - b); }

} // namespace

uint16_t ActivityCount::bin(float absMg)
{
    if (!(absMg >= 0.0f)) return 1;
    const float k = std::floor(absMg / kBinMg) + 1.0f;
    return k >= float(kMaxBin) ? kMaxBin : static_cast<uint16_t>(k);
}

void ActivityCount::add(uint32_t tMs, int16_t zMg)
{
    const float z = float(zMg);
    if (mStarted && since(tMs, mPrevMs) > int32_t(kMaxGapMs)) finish();

    if (!mStarted) {
        mStarted = true;
        mUsed = 0;
        mBlockMs = tMs;
        mGridMs = tMs;
        for (int s = 0; s < 5; ++s) {
            mState[s][0] = kZi[s][0] * z;
            mState[s][1] = kZi[s][1] * z;
        }
        push(z);
        mGridMs += kStepMs;
        mPrevMs = tMs;
        mPrevZ = z;
        return;
    }

    const int32_t span = since(tMs, mPrevMs);
    if (span <= 0) return;  // out of order or repeated: ignore

    while (since(mGridMs, tMs) <= 0) {
        const float f = float(since(mGridMs, mPrevMs)) / float(span);
        push(mPrevZ + (z - mPrevZ) * f);
        mGridMs += kStepMs;
    }
    mPrevMs = tMs;
    mPrevZ = z;
}

void ActivityCount::push(float zMg)
{
    mBuf[mUsed++] = step(zMg, mState);
    if (mUsed < kBuffer) return;

    emit(kBuffer, 1);
    // Keep the look-ahead: it is the start of the next period.
    std::memmove(mBuf, mBuf + kBlock, (kBuffer - kBlock) * sizeof(float));
    mUsed = kBuffer - kBlock;
    mBlockMs += kBlock * kStepMs;
}

void ActivityCount::emit(uint32_t n, uint32_t periods)
{
    float z[5][2] {};
    const uint32_t keep = periods * kBlock;
    uint16_t maxPerSecond[kPeriodS * 2] {};  // up to two periods (finish)

    for (uint32_t i = n; i-- > 0;) {
        const float y = step(mBuf[i], z);
        if (i >= keep) continue;
        const uint16_t b = bin(std::fabs(y));
        uint16_t& m = maxPerSecond[i / kRateHz];
        if (b > m) m = b;
    }

    for (uint32_t p = 0; p < periods; ++p) {
        uint16_t sum = 0;
        for (uint32_t s = 0; s < kPeriodS; ++s) sum += maxPerSecond[p * kPeriodS + s];
        mSink.onCount(mBlockMs + p * kBlock * kStepMs, sum);
    }
}

void ActivityCount::finish()
{
    if (mStarted) {
        // Fewer than kBuffer samples are buffered, so at most one whole period
        // plus part of the next: emit what is whole, as Walch floors to it.
        const uint32_t periods = mUsed / kBlock;
        if (periods) emit(mUsed, periods);
    }
    mStarted = false;
    mUsed = 0;
}

} // namespace SleepLog
