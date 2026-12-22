#include "Bac.hpp"

#include <algorithm>

namespace Drinks {

float alcoholGrams(const Drink& d)
{
    return (d.ozTenths / 10.0f) * kMlPerUsFlOz * (d.abvTenths / 1000.0f) * kEthanolGramsPerMl;
}

float standardDrinks(const Drink& d)
{
    return alcoholGrams(d) / kStandardDrinkGrams;
}

namespace {

constexpr int64_t kStep = 60;

/** Grams of `d` absorbed during [t, t + kStep). */
float absorbedDuring(const Drink& d, int64_t t, const Model& m)
{
    const int64_t start = d.utc;
    const int64_t end = d.utc + static_cast<int64_t>(m.absorbSeconds);
    if (m.absorbSeconds == 0) {
        return (start >= t && start < t + kStep) ? alcoholGrams(d) : 0.0f;
    }
    const int64_t a = std::max(t, start);
    const int64_t b = std::min(t + kStep, end);
    if (b <= a) return 0.0f;
    return alcoholGrams(d) * static_cast<float>(b - a) / static_cast<float>(m.absorbSeconds);
}

/**
 * Walk the time line to `until` (or, when `stopAtZero`, to the first minute at
 * or after `notBefore` where BAC is zero and nothing is left to absorb).
 * Returns the BAC reached, and the time reached through `reached`.
 */
float walk(const Drink* drinks, size_t n, const Body& body, const Model& m, int64_t until,
           bool stopAtZero, int64_t notBefore, int64_t* reached)
{
    const float bodyGrams = body.weightLb * kGramsPerLb * body.r;
    const float elimPerStep = m.eliminationPerHour * static_cast<float>(kStep) / 3600.0f;
    const int64_t horizon = (stopAtZero ? notBefore : until);
    const int64_t windowStart = horizon - static_cast<int64_t>(m.windowSeconds);

    int64_t first = horizon;
    int64_t lastEnd = 0;
    for (size_t i = 0; i < n; ++i) {
        if (drinks[i].utc < windowStart || drinks[i].utc > horizon) continue;
        first = std::min(first, drinks[i].utc);
        lastEnd = std::max(lastEnd, drinks[i].utc + static_cast<int64_t>(m.absorbSeconds));
    }
    // Align to the minute so every caller sees the same steps.
    int64_t t = first - (((first % kStep) + kStep) % kStep);
    float bac = 0.0f;
    const int64_t hardStop = horizon + 3 * 24 * 3600;

    while (true) {
        if (!stopAtZero && t + kStep > until) break;
        if (stopAtZero && t >= notBefore && bac <= 0.0f && t >= lastEnd) break;
        if (stopAtZero && t >= hardStop) break;
        float grams = 0.0f;
        for (size_t i = 0; i < n; ++i) {
            if (drinks[i].utc < windowStart || drinks[i].utc > horizon) continue;
            grams += absorbedDuring(drinks[i], t, m);
        }
        bac += grams / bodyGrams * 100.0f;
        bac = std::max(0.0f, bac - elimPerStep);
        t += kStep;
    }
    if (reached) *reached = t;
    return bac;
}

} // namespace

float bacAt(const Drink* drinks, size_t n, const Body& body, int64_t utc, const Model& m)
{
    if (body.weightLb <= 0.0f || body.r <= 0.0f) return 0.0f;
    return walk(drinks, n, body, m, utc, false, 0, nullptr);
}

int64_t soberAt(const Drink* drinks, size_t n, const Body& body, int64_t nowUtc, const Model& m)
{
    if (body.weightLb <= 0.0f || body.r <= 0.0f) return nowUtc;
    if (bacAt(drinks, n, body, nowUtc, m) <= 0.0f) {
        bool absorbing = false;
        for (size_t i = 0; i < n; ++i) {
            if (drinks[i].utc <= nowUtc && drinks[i].utc + static_cast<int64_t>(m.absorbSeconds) > nowUtc) {
                absorbing = true;
            }
        }
        if (!absorbing) return nowUtc;
    }
    int64_t reached = nowUtc;
    walk(drinks, n, body, m, 0, true, nowUtc, &reached);
    return std::max(reached, nowUtc);
}

float peakAhead(const Drink* drinks, size_t n, const Body& body, int64_t nowUtc, const Model& m)
{
    if (body.weightLb <= 0.0f || body.r <= 0.0f) return 0.0f;
    const float bodyGrams = body.weightLb * kGramsPerLb * body.r;
    const float elimPerStep = m.eliminationPerHour * static_cast<float>(kStep) / 3600.0f;
    const int64_t windowStart = nowUtc - static_cast<int64_t>(m.windowSeconds);
    auto counts = [&](const Drink& d) { return d.utc >= windowStart && d.utc <= nowUtc; };

    // The same minute steps as walk(), from the oldest drink in the window,
    // carried on past now to the minute the last drink is fully absorbed:
    // after that the estimate only falls.
    int64_t first = nowUtc;
    int64_t lastEnd = nowUtc;
    for (size_t i = 0; i < n; ++i) {
        if (!counts(drinks[i])) continue;
        first = std::min(first, drinks[i].utc);
        lastEnd = std::max(lastEnd, drinks[i].utc + static_cast<int64_t>(m.absorbSeconds));
    }
    int64_t t = first - (((first % kStep) + kStep) % kStep);
    float bac = 0.0f;
    float peak = 0.0f;
    while (true) {
        // `bac` is the estimate at t; bacAt(now) is the one for the last t <= now.
        if (t + kStep > nowUtc) peak = std::max(peak, bac);
        if (t >= lastEnd && t >= nowUtc) break;
        float grams = 0.0f;
        for (size_t i = 0; i < n; ++i) {
            if (counts(drinks[i])) grams += absorbedDuring(drinks[i], t, m);
        }
        bac += grams / bodyGrams * 100.0f;
        bac = std::max(0.0f, bac - elimPerStep);
        t += kStep;
    }
    return peak;
}

void curve(const Drink* drinks, size_t n, const Body& body, int64_t nowUtc, int64_t from, int64_t step,
           size_t count, float* out, const Model& m)
{
    if (count == 0) return;
    if (body.weightLb <= 0.0f || body.r <= 0.0f || step <= 0) {
        for (size_t k = 0; k < count; ++k) out[k] = 0.0f;
        return;
    }
    const float bodyGrams = body.weightLb * kGramsPerLb * body.r;
    const float elimPerStep = m.eliminationPerHour * static_cast<float>(kStep) / 3600.0f;
    const int64_t windowStart = nowUtc - static_cast<int64_t>(m.windowSeconds);
    auto counts = [&](const Drink& d) { return d.utc >= windowStart && d.utc <= nowUtc; };

    bool any = false;
    int64_t first = 0;
    for (size_t i = 0; i < n; ++i) {
        if (!counts(drinks[i])) continue;
        first = any ? std::min(first, drinks[i].utc) : drinks[i].utc;
        any = true;
    }
    // The same minute steps as walk(): `bac` is the estimate at t, and a
    // sample at T is the estimate at the first t with t + kStep > T, as in bacAt(T).
    int64_t t = first - (((first % kStep) + kStep) % kStep);
    float bac = 0.0f;
    for (size_t k = 0; k < count; ++k) {
        const int64_t at = from + static_cast<int64_t>(k) * step;
        while (any && t + kStep <= at) {
            float grams = 0.0f;
            for (size_t i = 0; i < n; ++i) {
                if (counts(drinks[i])) grams += absorbedDuring(drinks[i], t, m);
            }
            bac += grams / bodyGrams * 100.0f;
            bac = std::max(0.0f, bac - elimPerStep);
            t += kStep;
        }
        out[k] = bac;
    }
}

Span graphSpan(bool haveSession, int64_t sessionStart, int64_t nowUtc, int64_t soberUtc, size_t points)
{
    const int64_t end = std::min(std::max(soberUtc, nowUtc), nowUtc + kGraphAheadSeconds) + kGraphPadSeconds;
    int64_t start = haveSession ? std::min(sessionStart, nowUtc) - kGraphPadSeconds : end - kGraphMinSeconds;
    start = std::min(start, end - kGraphMinSeconds);
    start = std::max(start, end - kGraphMaxSeconds);
    Span s;
    s.from = start;
    const int64_t gaps = points > 1 ? static_cast<int64_t>(points - 1) : 1;
    s.step = std::max<int64_t>(1, (end - start + gaps - 1) / gaps);
    return s;
}

bool crossesNa(float peakBefore, float peakAfter, float threshold)
{
    if (threshold <= 0.0f) return false;
    return peakBefore < threshold && peakAfter >= threshold;
}

Band band(float bac)
{
    if (bac <= 0.0f) return Band::NONE;
    if (bac < 0.02f) return Band::LOW;
    if (bac < 0.05f) return Band::MILD;
    if (bac < 0.08f) return Band::HIGH;
    return Band::OVER;
}

int64_t weekStart(int64_t nowUtc, int32_t tzOffsetSeconds)
{
    constexpr int64_t kDay = 86400;
    const int64_t local = nowUtc + tzOffsetSeconds;
    const int64_t day = (local >= 0 ? local : local - kDay + 1) / kDay;   // days since 1970-01-01, a Thursday
    const int64_t sinceSunday = ((day + 4) % 7 + 7) % 7;
    return (day - sinceSunday) * kDay - tzOffsetSeconds;
}

float standardDrinksBetween(const Drink* drinks, size_t n, int64_t from, int64_t to)
{
    float sum = 0.0f;
    for (size_t i = 0; i < n; ++i) {
        if (drinks[i].utc >= from && drinks[i].utc <= to) sum += standardDrinks(drinks[i]);
    }
    return sum;
}

bool sessionStart(const Drink* drinks, size_t n, int64_t nowUtc, int64_t& start, int64_t gapSeconds)
{
    bool found = false;
    for (size_t i = 0; i < n; ++i) {
        if (drinks[i].utc > nowUtc) continue;
        if (!found || drinks[i].utc > start) start = drinks[i].utc;
        found = true;
    }
    if (!found || nowUtc - start >= gapSeconds) return false;
    // Step back through any drink within the gap of the session's start until
    // none is left; n is small (the service keeps at most 96).
    for (bool moved = true; moved;) {
        moved = false;
        for (size_t i = 0; i < n; ++i) {
            if (drinks[i].utc < start && start - drinks[i].utc < gapSeconds) {
                start = drinks[i].utc;
                moved = true;
            }
        }
    }
    return true;
}

} // namespace Drinks
