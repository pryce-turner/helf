// Host tests for the SDK-free parts of Drinks: the BAC model, the drink log's
// file format and the pickers' steps. No framework:
// `make -C watch/drinks/Tests` builds and runs them with the host compiler.

#include <cmath>
#include <cstdio>
#include <cstring>

#include "Bac.hpp"
#include "DrinkLog.hpp"
#include "Steps.hpp"

using namespace Drinks;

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

#define NEAR(a, b, tol) CHECK(std::fabs((a) - (b)) <= (tol))

static constexpr int64_t T0 = 1795813200;   // 2026-11-27 21:00 UTC (13:00 PST)
static constexpr int64_t H = 3600, M = 60;

static Drink beer(int64_t t) { return Drink{t, 120, 50}; }   // 12 oz, 5%

// ---------------------------------------------------------------- grams

static void testGrams()
{
    // 12 oz of 5%: 354.9 mL x 0.05 x 0.789 = 14.0 g, one US standard drink.
    NEAR(alcoholGrams(beer(T0)), 14.0f, 0.05f);
    NEAR(standardDrinks(beer(T0)), 1.0f, 0.01f);
    // 1.5 oz of 40% and 5 oz of 12% are standard drinks too.
    NEAR(standardDrinks(Drink{T0, 15, 400}), 1.0f, 0.01f);
    NEAR(standardDrinks(Drink{T0, 50, 120}), 1.0f, 0.02f);
}

// ------------------------------------------------------------------ BAC

static void testWidmark()
{
    const Body body{180.0f, 0.68f};
    const Drink d[] = {beer(T0)};
    // Before the drink: zero.
    CHECK(bacAt(d, 1, body, T0 - M, {}) == 0.0f);
    // No elimination, instant absorption: pure Widmark.
    Model pure;
    pure.eliminationPerHour = 0.0f;
    pure.absorbSeconds = 0;
    // 14 g / (180 lb x 453.592 g x 0.68) x 100 = 0.0252 %
    NEAR(bacAt(d, 1, body, T0 + M, pure), 0.0252f, 0.0003f);
    // Absorbed over 30 min: half-way, about half.
    Model slow;
    slow.eliminationPerHour = 0.0f;
    NEAR(bacAt(d, 1, body, T0 + 15 * M, slow), 0.0126f, 0.0006f);
    NEAR(bacAt(d, 1, body, T0 + 45 * M, slow), 0.0252f, 0.0003f);
}

static void testElimination()
{
    const Body body{180.0f, 0.68f};
    const Drink d[] = {beer(T0), beer(T0), beer(T0)};   // three at once
    Model instant;
    instant.absorbSeconds = 0;
    // 0.0756 - 0.015 x 2 h = 0.0456
    NEAR(bacAt(d, 3, body, T0 + 2 * H, instant), 0.0456f, 0.0005f);
    // Gone after ~5 h, and never negative.
    CHECK(bacAt(d, 3, body, T0 + 6 * H, instant) == 0.0f);
    // Sober time: 0.0756 / 0.015 = 5.04 h after the drink.
    const int64_t sober = soberAt(d, 3, body, T0 + H, instant);
    CHECK(sober >= T0 + 5 * H && sober <= T0 + 5 * H + 5 * M);
    // Already sober, nothing absorbing: now.
    CHECK(soberAt(d, 3, body, T0 + 9 * H, instant) == T0 + 9 * H);
    // Still absorbing a drink logged a minute ago: not "now", even at 0.
    const Drink fresh[] = {beer(T0)};
    CHECK(soberAt(fresh, 1, body, T0, {}) > T0 + H);
}

static void testWindowAndBody()
{
    const Body body{180.0f, 0.68f};
    // A drink from two days ago is outside the window entirely.
    const Drink old[] = {beer(T0 - 48 * H)};
    CHECK(bacAt(old, 1, body, T0, {}) == 0.0f);
    // Lighter body, higher BAC; women's r would be higher still.
    const Drink d[] = {beer(T0)};
    Model pure;
    pure.eliminationPerHour = 0.0f;
    pure.absorbSeconds = 0;
    CHECK(bacAt(d, 1, Body{120.0f, 0.68f}, T0 + M, pure) > bacAt(d, 1, body, T0 + M, pure));
    CHECK(bacAt(d, 1, Body{0.0f, 0.68f}, T0 + M, pure) == 0.0f);
    // A drink logged in the future (clock change) is ignored.
    const Drink future[] = {beer(T0 + H)};
    CHECK(bacAt(future, 1, body, T0, {}) == 0.0f);
}

static void testPeakAhead()
{
    const Body body{180.0f, 0.68f};
    // Nothing logged: nowhere to go.
    CHECK(peakAhead(nullptr, 0, body, T0) == 0.0f);

    // One beer just logged: it peaks once absorbed, 30 min on, less the
    // elimination meanwhile: 0.0252 - 0.0075.
    const Drink one[] = {beer(T0)};
    NEAR(peakAhead(one, 1, body, T0), 0.0177f, 0.0005f);
    NEAR(peakAhead(one, 1, body, T0), bacAt(one, 1, body, T0 + 30 * M), 0.0003f);
    CHECK(peakAhead(one, 1, body, T0) > bacAt(one, 1, body, T0));
    // Once absorbed it can only fall: the peak ahead is the estimate now.
    NEAR(peakAhead(one, 1, body, T0 + 45 * M), bacAt(one, 1, body, T0 + 45 * M), 0.0001f);
    // A drink logged after now is not counted.
    const Drink later[] = {beer(T0 + H)};
    CHECK(peakAhead(later, 1, body, T0) == 0.0f);
    CHECK(peakAhead(one, 1, Body{0.0f, 0.68f}, T0) == 0.0f);
}

static void testCurve()
{
    const Body body{180.0f, 0.68f};
    // Three beers over an evening: every sample is what bacAt() says then,
    // before, during and long after, including times past now.
    const Drink d[] = {beer(T0), beer(T0 + 40 * M + 17), beer(T0 + 95 * M)};
    const int64_t now = T0 + 2 * H;
    const int64_t from = T0 - 30 * M, step = 7 * M + 13;
    float out[72];
    curve(d, 3, body, now, from, step, 72, out);
    bool same = true;
    for (int k = 0; k < 72; ++k) {
        if (std::fabs(out[k] - bacAt(d, 3, body, from + k * step)) > 1e-6f) same = false;
    }
    CHECK(same);
    CHECK(out[0] == 0.0f && out[71] == 0.0f);
    // Only drinks at or before now count, so the line ahead is a projection.
    float early[4];
    curve(d, 3, body, T0 + 10 * M, T0, 30 * M, 4, early);
    NEAR(early[1], bacAt(d, 1, body, T0 + 30 * M), 1e-6f);
    NEAR(early[3], bacAt(d, 1, body, T0 + 90 * M), 1e-6f);
    // Nothing logged, or no body: flat at zero.
    curve(nullptr, 0, body, now, from, step, 4, early);
    CHECK(early[0] == 0.0f && early[3] == 0.0f);
    curve(d, 3, Body{0.0f, 0.68f}, now, from, step, 4, early);
    CHECK(early[2] == 0.0f);
}

static void testGraphSpan()
{
    // A session: from 15 min before its first drink to 15 min after zero.
    Span s = graphSpan(true, T0, T0 + 2 * H, T0 + 5 * H, 72);
    CHECK(s.from == T0 - kGraphPadSeconds);
    CHECK(s.from + 71 * s.step >= T0 + 5 * H + kGraphPadSeconds);
    CHECK(s.from + 71 * s.step < T0 + 5 * H + kGraphPadSeconds + 71);
    // A short one still covers three hours, now inside it.
    s = graphSpan(true, T0, T0 + 5 * M, T0 + 50 * M, 72);
    CHECK(s.from == T0 + 65 * M - kGraphMinSeconds);
    // No session: the last few hours, ending just after now.
    s = graphSpan(false, 0, T0, T0, 72);
    CHECK(s.from == T0 + kGraphPadSeconds - kGraphMinSeconds);
    // A long way to zero is cut a few hours past now.
    s = graphSpan(true, T0, T0 + 2 * H, T0 + 12 * H, 72);
    CHECK(s.from == T0 - kGraphPadSeconds);
    CHECK(s.from + 71 * s.step >= T0 + 2 * H + kGraphAheadSeconds + kGraphPadSeconds);
    CHECK(s.from + 71 * s.step < T0 + 2 * H + kGraphAheadSeconds + kGraphPadSeconds + 71);
    // A very long session is cut at the start, never at now.
    s = graphSpan(true, T0 - 20 * H, T0, T0 + 2 * H, 72);
    CHECK(s.from == T0 + 2 * H + kGraphPadSeconds - kGraphMaxSeconds);
    CHECK(s.step > 0);
}

static void testWeek()
{
    // T0 is Friday 2026-11-27, 21:00 UTC. In UTC the week began Sunday the 22nd.
    const int64_t sunUtc = T0 - 21 * H - 5 * 24 * H;
    CHECK(weekStart(T0, 0) == sunUtc);
    // 13:00 PST the same Friday: Sunday midnight Pacific, which is 08:00 UTC.
    CHECK(weekStart(T0, -8 * 3600) == sunUtc + 8 * H);
    // Midnight Sunday starts a new week; a second before it is the old one.
    CHECK(weekStart(sunUtc, 0) == sunUtc);
    CHECK(weekStart(sunUtc - 1, 0) == sunUtc - 7 * 24 * H);
    CHECK(weekStart(sunUtc + 7 * 24 * H - 1, 0) == sunUtc);
    // East of UTC: Sunday 00:30 in UTC+2 is still Saturday in UTC.
    CHECK(weekStart(sunUtc - 90 * M, 2 * 3600) == sunUtc - 2 * H);

    const Drink d[] = {beer(sunUtc - M), beer(sunUtc), beer(T0)};
    NEAR(standardDrinksBetween(d, 3, sunUtc, T0), 2 * standardDrinks(d[0]), 1e-5f);
    CHECK(standardDrinksBetween(d, 3, T0 + 1, T0 + H) == 0.0f);

    namespace S = Steps;
    CHECK(S::weekLimit(S::kWeekMin, -1) == 0 && S::weekLimit(0, +1) == 1 && S::weekLimit(S::kWeekMax, +1) == S::kWeekMax);
}

static void testNaAlert()
{
    const Body body{180.0f, 0.68f};
    // Four beers at once head for 0.1008 - 0.0075 = 0.093: not yet.
    const Drink d[] = {beer(T0), beer(T0), beer(T0), beer(T0), beer(T0), beer(T0)};
    const float four = peakAhead(d, 4, body, T0);
    const float five = peakAhead(d, 5, body, T0);
    const float six = peakAhead(d, 6, body, T0);
    CHECK(four < kNaThreshold);
    CHECK(five >= kNaThreshold);
    // The fifth is the one that says so; the sixth, already over, does not.
    CHECK(!crossesNa(peakAhead(d, 3, body, T0), four));
    CHECK(crossesNa(four, five));
    CHECK(!crossesNa(five, six));
    // Exactly at the threshold counts as reaching it.
    CHECK(crossesNa(0.0999f, kNaThreshold));
    CHECK(!crossesNa(kNaThreshold, 0.12f));
    // A threshold of its own: the fourth crosses 0.08, not 0.10; off never does.
    CHECK(crossesNa(peakAhead(d, 3, body, T0), four, 0.08f));
    CHECK(!crossesNa(four, five, 0.08f));
    CHECK(!crossesNa(0.0f, 0.5f, 0.0f));
    // The default setting is the constant.
    NEAR(static_cast<float>(Steps::kNaDefault) / 10000.0f, kNaThreshold, 1e-6f);

    namespace S = Steps;
    CHECK(S::naThreshold(1000, +1) == 1050 && S::naThreshold(1000, -1) == 950);
    CHECK(S::naThreshold(S::kNaMin, -1) == 0 && S::naThreshold(0, -1) == 0 && S::naThreshold(0, +1) == S::kNaMin);
    CHECK(S::naThreshold(S::kNaMax, +1) == S::kNaMax);
    CHECK(S::naValid(0) == 0 && S::naValid(-5) == 0 && S::naValid(1000) == 1000);
    CHECK(S::naValid(1020) == 1000 && S::naValid(1030) == 1050 && S::naValid(50) == S::kNaMin && S::naValid(9999) == S::kNaMax);
    // Heavier, the same five stay under it: nothing to say.
    CHECK(!crossesNa(peakAhead(d, 4, Body{250.0f, 0.68f}, T0), peakAhead(d, 5, Body{250.0f, 0.68f}, T0)));
}

static void testBands()
{
    CHECK(band(0.0f) == Band::NONE);
    CHECK(band(0.001f) == Band::LOW);
    CHECK(band(0.02f) == Band::MILD);
    CHECK(band(0.049f) == Band::MILD);
    CHECK(band(0.05f) == Band::HIGH);
    CHECK(band(0.08f) == Band::OVER);
}

static void testSession()
{
    int64_t start = 0;
    CHECK(!sessionStart(nullptr, 0, T0, start));
    // Three drinks two hours apart, then nothing: one session from the first.
    const Drink night[] = {beer(T0 + 4 * H), beer(T0), beer(T0 + 2 * H)};
    CHECK(sessionStart(night, 3, T0 + 5 * H, start) && start == T0);
    CHECK(sessionStart(night, 3, T0 + 12 * H - 1, start) && start == T0);
    // Eight hours after the last drink the tally is gone.
    CHECK(!sessionStart(night, 3, T0 + 12 * H, start));
    // A gap of 8 h or more splits sessions: only the newest counts.
    const Drink two[] = {beer(T0), beer(T0 + H), beer(T0 + 9 * H), beer(T0 + 10 * H)};
    CHECK(sessionStart(two, 4, T0 + 11 * H, start) && start == T0 + 9 * H);
    // Gaps just under 8 h chain on, whatever the calendar day.
    const Drink chain[] = {beer(T0), beer(T0 + 8 * H - 1), beer(T0 + 16 * H - 2)};
    CHECK(sessionStart(chain, 3, T0 + 17 * H, start) && start == T0);
    // A drink in the future (clock change) is not the newest.
    const Drink future[] = {beer(T0), beer(T0 + 20 * H)};
    CHECK(sessionStart(future, 2, T0 + H, start) && start == T0);
}

// ------------------------------------------------------------------ log

static void testStems()
{
    char s[32];
    // 2026-11-27 21:00:00 UTC is 13:00:00 in PST (-8 h).
    CHECK(stemFor(T0, -8 * 3600, 0, s, sizeof(s)) > 0 && std::strcmp(s, "20261127/130000") == 0);
    // Across midnight local: 2026-11-28 07:30 UTC is 23:30 on the 27th in PST.
    CHECK(stemFor(T0 + 10 * H + 30 * M, -8 * 3600, 0, s, sizeof(s)) > 0 && std::strcmp(s, "20261127/233000") == 0);
    CHECK(stemFor(T0, 0, 1, s, sizeof(s)) > 0 && std::strcmp(s, "20261127/210000-2") == 0);
    CHECK(stemFor(T0, 0, 0, s, 8) == 0);   // too small: refused, not truncated
}

static void testRoundTrip()
{
    Event e;
    e.kind = Event::Kind::DRINK;
    e.utc = T0;
    e.tz = -28800;
    e.ozTenths = 125;
    e.abvTenths = 55;
    char buf[160];
    const size_t n = encode(e, buf, sizeof(buf));
    CHECK(n > 0);
    CHECK(std::strcmp(buf, "{\"v\":1,\"kind\":\"drink\",\"t\":1795813200,\"tz\":-28800,\"oz\":12.5,\"abv\":5.5}") == 0);
    Event back;
    CHECK(decode(buf, n, back));
    CHECK(back.kind == Event::Kind::DRINK && back.utc == T0 && back.tz == -28800);
    CHECK(back.ozTenths == 125 && back.abvTenths == 55);

    Event u;
    u.kind = Event::Kind::UNDO;
    u.utc = T0 + 60;
    u.tz = -28800;
    std::snprintf(u.ref, sizeof(u.ref), "%s", "20261127/130000-2");
    const size_t m = encode(u, buf, sizeof(buf));
    CHECK(m > 0);
    Event ub;
    CHECK(decode(buf, m, ub));
    CHECK(ub.kind == Event::Kind::UNDO && std::strcmp(ub.ref, "20261127/130000-2") == 0);

    Event z;
    z.kind = Event::Kind::BUZZ;
    z.utc = T0 + 120;
    z.tz = -28800;
    const size_t k = encode(z, buf, sizeof(buf));
    CHECK(k > 0);
    CHECK(std::strcmp(buf, "{\"v\":1,\"kind\":\"buzz\",\"t\":1795813320,\"tz\":-28800}") == 0);
    Event zb;
    CHECK(decode(buf, k, zb));
    CHECK(zb.kind == Event::Kind::BUZZ && zb.utc == T0 + 120 && zb.tz == -28800);
    CHECK(plausible(zb));
}

static void testDecodeRejects()
{
    Event e;
    const char* bad[] = {
        "",
        "{}",
        "{\"v\":2,\"kind\":\"drink\",\"t\":1,\"tz\":0,\"oz\":12,\"abv\":5}",
        "{\"v\":1,\"kind\":\"beer\",\"t\":1,\"tz\":0,\"oz\":12,\"abv\":5}",
        "{\"v\":1,\"kind\":\"drink\",\"t\":1,\"tz\":0,\"oz\":12}",
        "{\"v\":1,\"kind\":\"drink\",\"t\":1,\"tz\":0,\"oz\":12,\"abv\":150}",
        "{\"v\":1,\"kind\":\"undo\",\"t\":1,\"tz\":0,\"ref\":\"unterminated",
        "{\"v\":1,\"kind\":\"undo\",\"t\":1,\"tz\":0,\"ref\":\"20261127/130000-2-way-too-long\"}",
    };
    for (const char* b : bad) CHECK(!decode(b, std::strlen(b), e));
    // Torn file (power loss mid-write): rejected, not misread.
    const char* torn = "{\"v\":1,\"kind\":\"drink\",\"t\":1795741200,\"tz\":0,\"oz\":12.";
    CHECK(!decode(torn, std::strlen(torn), e));
    Event zero;
    zero.kind = Event::Kind::DRINK;
    CHECK(!plausible(zero));
}

// ---------------------------------------------------------------- steps

static void testSteps()
{
    namespace S = Steps;
    CHECK(S::oz(120, +1) == 125);
    CHECK(S::oz(155, +1) == 160 && S::oz(160, +1) == 170);
    CHECK(S::oz(170, -1) == 160 && S::oz(160, -1) == 155);
    CHECK(S::oz(320, +1) == 340 && S::oz(340, -1) == 320);
    CHECK(S::oz(S::kOzMin, -1) == S::kOzMin && S::oz(S::kOzMax, +1) == S::kOzMax);
    CHECK(S::abv(50, +1) == 55 && S::abv(150, +1) == 160 && S::abv(300, +1) == 350);
    CHECK(S::abv(350, -1) == 300 && S::abv(160, -1) == 150);
    // Every value reached going up is reached again going down.
    for (int32_t v = S::kOzMin; v < S::kOzMax; v = S::oz(v, +1)) CHECK(S::oz(S::oz(v, +1), -1) == v);
    for (int32_t v = S::kAbvMin; v < S::kAbvMax; v = S::abv(v, +1)) CHECK(S::abv(S::abv(v, +1), -1) == v);
    // Beer to spirits in under 40 clicks (a few seconds held), not seventy.
    int clicks = 0;
    for (int32_t v = 50; v < 400; v = S::abv(v, +1)) ++clicks;
    CHECK(clicks <= 40);
    CHECK(S::lb(S::kLbMin, -1) == S::kLbMin && S::lb(180, +1) == 181);
}

int main()
{
    testGrams();
    testWidmark();
    testElimination();
    testWindowAndBody();
    testPeakAhead();
    testCurve();
    testGraphSpan();
    testWeek();
    testNaAlert();
    testBands();
    testSession();
    testStems();
    testRoundTrip();
    testDecodeRejects();
    testSteps();
    std::printf("%d checks, %d failed\n", gChecks, gFailures);
    return gFailures == 0 ? 0 : 1;
}
