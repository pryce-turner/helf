#include "RecordWriter.hpp"

#include <cstring>

namespace SleepLog {

bool RecordWriter::reserve(size_t n)
{
    if (mUsed + n <= kBufferSize) return true;
    return flush() && n <= kBufferSize;
}

bool RecordWriter::flush()
{
    if (mHrCount && !writeHrBlock()) return false;
    if (mUsed == 0) return true;
    if (!mSink.write(mBuf, mUsed)) return false;
    mFlushed += mUsed;
    mUsed = 0;
    return true;
}

void RecordWriter::u8(uint8_t v) { mBuf[mUsed++] = v; }

void RecordWriter::u16(uint16_t v)
{
    u8(static_cast<uint8_t>(v));
    u8(static_cast<uint8_t>(v >> 8));
}

void RecordWriter::u32(uint32_t v)
{
    u16(static_cast<uint16_t>(v));
    u16(static_cast<uint16_t>(v >> 16));
}

void RecordWriter::f32(float v)
{
    uint32_t bits;
    static_assert(sizeof(bits) == sizeof(v), "IEEE-754 single expected");
    std::memcpy(&bits, &v, sizeof(bits));
    u32(bits);
}

bool RecordWriter::begin(uint32_t bootMs, uint32_t unixS, int32_t utcOffsetS,
                         const char* appVersion)
{
    if (!reserve(Format::kHeaderSize)) return false;
    for (uint8_t b : Format::kMagic) u8(b);
    u16(Format::kVersion);
    u16(0);
    return clock(bootMs, unixS, utcOffsetS) && app(bootMs, appVersion);
}

bool RecordWriter::clock(uint32_t bootMs, uint32_t unixS, int32_t utcOffsetS)
{
    if (!reserve(13)) return false;
    u8(Format::CLOCK);
    u32(bootMs);
    u32(unixS);
    i32(utcOffsetS);
    return true;
}

bool RecordWriter::accel(const AccelSample* samples, size_t count)
{
    size_t i = 0;
    while (i < count) {
        // Size the block first: it ends at 255 samples or at a gap a u8
        // millisecond delta cannot carry.
        size_t n = 1;
        while (i + n < count && n < Format::kMaxBlockSamples) {
            const uint32_t dt = samples[i + n].tMs - samples[i + n - 1].tMs;
            if (dt > 0xFF) break;
            ++n;
        }
        if (!reserve(6 + n * 7)) return false;
        u8(Format::ACCEL_BLOCK);
        u8(static_cast<uint8_t>(n));
        u32(samples[i].tMs);
        for (size_t k = 0; k < n; ++k) {
            const AccelSample& s = samples[i + k];
            u8(k == 0 ? 0 : static_cast<uint8_t>(s.tMs - samples[i + k - 1].tMs));
            i16(s.x);
            i16(s.y);
            i16(s.z);
        }
        i += n;
    }
    return true;
}

bool RecordWriter::hr(uint32_t tMs, float bpm, float trust)
{
    if (!reserve(13)) return false;
    u8(Format::HR);
    u32(tMs);
    f32(bpm);
    f32(trust);
    return true;
}

bool RecordWriter::touch(uint32_t tMs, bool worn)
{
    if (!reserve(6)) return false;
    u8(Format::TOUCH);
    u32(tMs);
    u8(worn ? 1 : 0);
    return true;
}

bool RecordWriter::charging(uint32_t tMs, bool connected, bool isCharging)
{
    if (!reserve(7)) return false;
    u8(Format::CHARGING);
    u32(tMs);
    u8(connected ? 1 : 0);
    u8(isCharging ? 1 : 0);
    return true;
}

bool RecordWriter::steps(uint32_t tMs, uint32_t count)
{
    if (!reserve(9)) return false;
    u8(Format::STEPS);
    u32(tMs);
    u32(count);
    return true;
}

bool RecordWriter::mode(uint32_t tMs, uint8_t mode, uint8_t reason)
{
    if (!reserve(7)) return false;
    u8(Format::MODE);
    u32(tMs);
    u8(mode);
    u8(reason);
    return true;
}

bool RecordWriter::minute(uint32_t tMs, uint16_t samples, uint16_t movementMg,
                          int16_t x, int16_t y, int16_t z)
{
    if (!reserve(15)) return false;
    u8(Format::MINUTE);
    u32(tMs);
    u16(samples);
    u16(movementMg);
    i16(x);
    i16(y);
    i16(z);
    return true;
}

bool RecordWriter::motion(uint32_t tMs, uint8_t state)
{
    if (!reserve(6)) return false;
    u8(Format::MOTION);
    u32(tMs);
    u8(state);
    return true;
}

bool RecordWriter::app(uint32_t tMs, const char* version)
{
    size_t n = version ? std::strlen(version) : 0;
    if (n > Format::kMaxVersionChars) n = Format::kMaxVersionChars;
    if (!reserve(2 + 4 + n)) return false;
    u8(Format::APP);
    u8(static_cast<uint8_t>(4 + n));
    u32(tMs);
    for (size_t i = 0; i < n; ++i) u8(static_cast<uint8_t>(version[i]));
    return true;
}

bool RecordWriter::battery(uint32_t tMs, uint8_t event, uint16_t levelTenths, bool usb,
                           bool isCharging, uint16_t voltageMv, uint8_t reason)
{
    if (!reserve(2 + Format::kBatteryPayload)) return false;
    u8(Format::BATTERY);
    u8(Format::kBatteryPayload);
    u32(tMs);
    u8(event);
    u16(levelTenths);
    u8(static_cast<uint8_t>((usb ? Format::kBatteryUsb : 0) |
                            (isCharging ? Format::kBatteryCharging : 0)));
    u16(voltageMv);
    u8(reason);
    return true;
}

namespace {

uint8_t clampU8(float v)
{
    if (!(v > 0.0f)) return 0;
    if (v >= 255.0f) return 255;
    return static_cast<uint8_t>(v + 0.5f);
}

} // namespace

bool RecordWriter::writeHrBlock()
{
    const size_t len = 8 + size_t(mHrCount) * 2;
    // Not reserve(): reserve() may flush(), and flush() lands back here.
    if (mUsed + 2 + len > kBufferSize) {
        if (!mSink.write(mBuf, mUsed)) return false;
        mFlushed += mUsed;
        mUsed = 0;
    }
    u8(Format::HR_BLOCK);
    u8(static_cast<uint8_t>(len));
    u32(mHrFirstMs);
    u32(mHrLastMs);
    for (uint8_t i = 0; i < mHrCount; ++i) {
        u8(mHr[i][0]);
        u8(mHr[i][1]);
    }
    mHrCount = 0;
    return true;
}

bool RecordWriter::hrSample(uint32_t tMs, float bpm, float trust)
{
    if (mHrCount) {
        const uint32_t dt = tMs - mHrLastMs;
        const bool regular = dt + Format::kHrBlockSlackMs >= 1000u &&
                             dt <= 1000u + Format::kHrBlockSlackMs;
        if (!regular || mHrCount == Format::kMaxHrBlock) {
            if (!writeHrBlock()) return false;
        }
    }
    if (mHrCount == 0) mHrFirstMs = tMs;
    mHr[mHrCount][0] = clampU8(bpm);
    mHr[mHrCount][1] = clampU8(trust);
    ++mHrCount;
    mHrLastMs = tMs;
    return true;
}

bool RecordWriter::count(uint32_t tMs, uint16_t sum)
{
    if (!reserve(8)) return false;
    u8(Format::COUNT);
    u8(6);
    u32(tMs);
    u16(sum);
    return true;
}

bool RecordWriter::epoch(uint32_t tMs, uint16_t samples, uint16_t meanDeltaMg, uint16_t active)
{
    if (!reserve(12)) return false;
    u8(Format::EPOCH);
    u8(10);
    u32(tMs);
    u16(samples);
    u16(meanDeltaMg);
    u16(active);
    return true;
}

bool RecordWriter::alarm(uint32_t tMs, uint8_t event, uint8_t reason, uint32_t targetUnix)
{
    if (!reserve(12)) return false;
    u8(Format::ALARM);
    u8(10);
    u32(tMs);
    u8(event);
    u8(reason);
    u32(targetUnix);
    return true;
}

} // namespace SleepLog
