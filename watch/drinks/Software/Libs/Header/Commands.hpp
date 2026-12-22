/**
 * Messages between the Drinks GUI and its service (plan 0027 §5).
 *
 * The kernel's largest message block is 256 bytes, so the GUI is never sent
 * the drink list: the service owns the files and the arithmetic and sends a
 * summary, `State`, in answer to every request, and after it the estimate
 * over the session, `Curve`, for the main screen's graph.
 */

#pragma once

#include <cstdint>

#include "SDK/Messages/CommandMessages.hpp"
#include "SDK/Messages/MessageBase.hpp"
#include "SDK/Messages/MessageTypes.hpp"

#pragma pack(push, 4)

namespace CustomMessage {

// GUI -> Service
constexpr SDK::MessageType::Type GET_STATE  = 0x00000101;
constexpr SDK::MessageType::Type LOG_DRINK  = 0x00000102;
constexpr SDK::MessageType::Type UNDO_LAST  = 0x00000103;
constexpr SDK::MessageType::Type SET_WEIGHT = 0x00000104;
constexpr SDK::MessageType::Type LOG_BUZZ   = 0x00000105;
constexpr SDK::MessageType::Type SET_WEEK_LIMIT = 0x00000106;
constexpr SDK::MessageType::Type SET_NA_THRESHOLD = 0x00000107;
// Service -> GUI
constexpr SDK::MessageType::Type STATE      = 0x00000201;
constexpr SDK::MessageType::Type CURVE      = 0x00000202;

struct GetState : public SDK::MessageBase {
    GetState() : SDK::MessageBase(GET_STATE) {}
};

struct LogDrink : public SDK::MessageBase {
    int32_t ozTenths;
    int32_t abvTenths;
    LogDrink() : SDK::MessageBase(LOG_DRINK), ozTenths(0), abvTenths(0) {}
    LogDrink(int32_t oz, int32_t abv) : LogDrink() { ozTenths = oz; abvTenths = abv; }
};

struct UndoLast : public SDK::MessageBase {
    UndoLast() : SDK::MessageBase(UNDO_LAST) {}
};

/** A buzzpoint: "feeling good now". A marker in the log, not a drink. */
struct LogBuzz : public SDK::MessageBase {
    LogBuzz() : SDK::MessageBase(LOG_BUZZ) {}
};

struct SetWeight : public SDK::MessageBase {
    int32_t weightLb;
    SetWeight() : SDK::MessageBase(SET_WEIGHT), weightLb(0) {}
    explicit SetWeight(int32_t lb) : SetWeight() { weightLb = lb; }
};

/** The weekly ceiling in whole standard drinks; 0 is no limit. */
struct SetWeekLimit : public SDK::MessageBase {
    int32_t limitStd;
    SetWeekLimit() : SDK::MessageBase(SET_WEEK_LIMIT), limitStd(0) {}
    explicit SetWeekLimit(int32_t std) : SetWeekLimit() { limitStd = std; }
};

/** The projected BAC that brings up "get an NA next", % x 10000; 0 is off. */
struct SetNaThreshold : public SDK::MessageBase {
    int32_t bac1e4;
    SetNaThreshold() : SDK::MessageBase(SET_NA_THRESHOLD), bac1e4(0) {}
    explicit SetNaThreshold(int32_t v) : SetNaThreshold() { bac1e4 = v; }
};

/** Everything the screens show, computed by the service. */
struct State : public SDK::MessageBase {
    int32_t bac1e4;          ///< BAC in % x 10000: 420 is 0.042 %
    int32_t band;            ///< Drinks::Band
    int32_t sessionDrinks;   ///< drinks this session, undone ones excluded; 0 after 8 h without one
    int32_t sessionStdTenths;///< their standard drinks x 10
    int32_t soberMinutes;    ///< minutes until the estimate is 0; 0 when it is
    int32_t weightLb;
    int32_t lastOzTenths;    ///< the picker's starting point
    int32_t lastAbvTenths;
    int32_t undoable;        ///< 1 when there is a drink Undo would cancel
    int32_t undoOzTenths;    ///< ... and what it is, for the confirmation
    int32_t undoAbvTenths;
    int32_t undoAgoMinutes;
    int32_t error;           ///< 1 when the last write failed
    int32_t peakAhead1e4;    ///< where the BAC is heading once all is absorbed, % x 10000
    int32_t naAlert;         ///< 1 in the reply to the drink that crossed the NA threshold: say "get an NA"
    int32_t buzzLogged;      ///< 1 in the reply to a buzzpoint that was saved
    int32_t weekStdTenths;   ///< standard drinks x 10 since Sunday 00:00 local time
    int32_t weekLimit;       ///< the weekly ceiling in whole standard drinks; 0: none
    int32_t naThreshold1e4;  ///< the NA alert's level, % x 10000; 0: off

    State()
        : SDK::MessageBase(STATE), bac1e4(0), band(0), sessionDrinks(0), sessionStdTenths(0), soberMinutes(0),
          weightLb(0), lastOzTenths(0), lastAbvTenths(0), undoable(0), undoOzTenths(0), undoAbvTenths(0),
          undoAgoMinutes(0), error(0), peakAhead1e4(0), naAlert(0), buzzLogged(0), weekStdTenths(0), weekLimit(0),
          naThreshold1e4(0)
    {}
};

/**
 * The estimate over the session for the main screen's graph, sent after
 * every `State`: `kCurvePoints` samples, `stepSeconds` apart, the first
 * `startAgoSeconds` before now (the ones after now are a projection), and
 * when this session's drinks were logged, for the drinks-so-far line.
 */
struct Curve : public SDK::MessageBase {
    static constexpr int kPoints = 72;
    static constexpr int kDrinks = 24;

    int32_t  stepSeconds;
    int32_t  startAgoSeconds;
    uint16_t bac1e4[kPoints];   ///< BAC in % x 10000 at each sample
    uint16_t drinkMinutes[kDrinks];   ///< minutes from the first sample to each drink, oldest first
    uint8_t  drinkCount;        ///< entries in drinkMinutes
    uint8_t  drinksBefore;      ///< session drinks before the graph or past kDrinks: the line starts here
    uint8_t  reserved[2];

    Curve()
        : SDK::MessageBase(CURVE), stepSeconds(60), startAgoSeconds(0), bac1e4{}, drinkMinutes{}, drinkCount(0),
          drinksBefore(0), reserved{}
    {}
};

// The kernel's message pools top out at 256 bytes, header included (32 on
// the watch, 40 in the 64-bit simulator).
static_assert(sizeof(State) <= 256, "State must fit a kernel message block");
static_assert(sizeof(Curve) <= 256, "Curve must fit a kernel message block");

} // namespace CustomMessage

#pragma pack(pop)
