/**
 * Blood alcohol estimate from logged drinks (plan 0027).
 *
 * Pure: no SDK, tested on the host. Widmark's formula with two common
 * refinements, so the number moves the way people expect rather than jumping:
 *
 * - **Absorption.** Each drink's alcohol enters the blood evenly over
 *   `absorbSeconds` (30 min) from when it was logged, not all at once.
 * - **Elimination.** The body clears `eliminationPerHour` (0.015 %BAC/h, the
 *   usual average) whenever there is alcohol to clear, never below zero.
 *
 *   BAC% = grams / (body weight in grams x r) x 100
 *
 * The time line is stepped a minute at a time from the oldest drink still in
 * the window; drinks older than `windowSeconds` are ignored (a day is far
 * longer than anything the model could still be clearing).
 *
 * An estimate, nothing more: it knows nothing about food, metabolism or what
 * was actually in the glass.
 */

#pragma once

#include <cstddef>
#include <cstdint>

namespace Drinks {

/** One logged drink. Volume and strength in tenths, as they are picked. */
struct Drink {
    int64_t  utc = 0;        ///< when it was logged, Unix seconds
    uint16_t ozTenths = 0;   ///< US fluid ounces x 10
    uint16_t abvTenths = 0;  ///< percent alcohol by volume x 10
};

struct Body {
    float weightLb = 180.0f;
    /// Widmark body-water factor: 0.68 (user's choice, plan 0027 §2).
    float r = 0.68f;
};

struct Model {
    float    eliminationPerHour = 0.015f;   ///< %BAC per hour
    uint32_t absorbSeconds = 30u * 60u;
    uint32_t windowSeconds = 24u * 60u * 60u;
};

constexpr float kMlPerUsFlOz = 29.5735f;
constexpr float kEthanolGramsPerMl = 0.789f;
/// A US standard drink: 14 g of alcohol.
constexpr float kStandardDrinkGrams = 14.0f;
constexpr float kGramsPerLb = 453.592f;

float alcoholGrams(const Drink& d);
float standardDrinks(const Drink& d);

/** BAC in percent (g/100 mL) at `utc`. */
float bacAt(const Drink* drinks, size_t n, const Body& body, int64_t utc, const Model& m = {});

/**
 * When the estimate next reaches zero, at or after `nowUtc`, to the minute.
 * `nowUtc` itself when it is already zero and nothing is still absorbing.
 */
int64_t soberAt(const Drink* drinks, size_t n, const Body& body, int64_t nowUtc, const Model& m = {});

/**
 * The estimate at `count` evenly spaced times, `from`, `from + step`, ...,
 * into `out`: the main screen's graph. One walk of the time line, so each
 * value is what bacAt() gives at that time, past or ahead of now, from the
 * drinks logged so far. Only drinks at or before `nowUtc` count, and only
 * those within the window before it.
 */
void curve(const Drink* drinks, size_t n, const Body& body, int64_t nowUtc, int64_t from, int64_t step,
           size_t count, float* out, const Model& m = {});

/** The main screen graph's time axis: samples at `from + k * step`. */
struct Span {
    int64_t from = 0;
    int64_t step = 60;
};

/**
 * What the graph covers: the session from a little before its first drink,
 * through now, to a little after the estimate reaches zero (`soberUtc`), but
 * no more than `kGraphAheadSeconds` past now, so a long way down does not
 * squeeze the drinking into a corner. Without a session, the last few hours. Never under `kGraphMinSeconds`
 * (the earlier end moves back) nor over `kGraphMaxSeconds` (the earlier end
 * is cut), and `points` samples cover it, a whole number of seconds apart.
 */
Span graphSpan(bool haveSession, int64_t sessionStart, int64_t nowUtc, int64_t soberUtc, size_t points);

constexpr int64_t kGraphPadSeconds = 15 * 60;
constexpr int64_t kGraphMinSeconds = 3 * 3600;
constexpr int64_t kGraphMaxSeconds = 16 * 3600;
constexpr int64_t kGraphAheadSeconds = 3 * 3600;

/// From here the app says to make the next drink non-alcoholic, unless the
/// wearer has set another level (Menu -> NA alert; `Steps::kNaDefault`).
constexpr float kNaThreshold = 0.10f;

/**
 * The highest the estimate reaches from `nowUtc` until every drink logged by
 * then is absorbed: where it is heading, not where it is. A drink counts in
 * full only after `absorbSeconds`, so the number on screen trails the glass
 * just finished by up to half an hour.
 */
float peakAhead(const Drink* drinks, size_t n, const Body& body, int64_t nowUtc, const Model& m = {});

/**
 * Whether a drink just logged should bring up "get an NA next": it took the
 * peak ahead from under `threshold` to at or over it. Once per crossing,
 * so the drinks after it, already over, do not buzz again. A threshold of
 * zero or less is the alert turned off: never.
 */
bool crossesNa(float peakBefore, float peakAfter, float threshold = kNaThreshold);

/** Colour bands for the main screen, by BAC. */
enum class Band : uint8_t {
    NONE = 0,   ///< 0
    LOW,        ///< under 0.02
    MILD,       ///< under 0.05
    HIGH,       ///< under 0.08
    OVER,       ///< 0.08 and up: the US legal limit for driving
};

Band band(float bacPercent);

/**
 * The start of the week `nowUtc` falls in: the last Sunday at 00:00 local
 * time, `tzOffsetSeconds` east of UTC. The weekly tally counts from here.
 */
int64_t weekStart(int64_t nowUtc, int32_t tzOffsetSeconds);

/** Standard drinks logged in [from, to]. */
float standardDrinksBetween(const Drink* drinks, size_t n, int64_t from, int64_t to);

/// This long without a drink ends a session: the tally starts again from zero.
constexpr int64_t kSessionGapSeconds = 8 * 3600;

/**
 * When the current session began: the oldest drink reachable from the newest
 * one (at or before `nowUtc`) through gaps shorter than `gapSeconds`. False,
 * with no session, when there are no drinks or the newest is `gapSeconds` or
 * more before `nowUtc`. The session is every drink in [start, nowUtc].
 */
bool sessionStart(const Drink* drinks, size_t n, int64_t nowUtc, int64_t& start,
                  int64_t gapSeconds = kSessionGapSeconds);

} // namespace Drinks
