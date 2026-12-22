#include "gui/screens/DrinksScreen.hpp"

#include <cstdio>
#include <cstring>
#include <ctime>
#include <initializer_list>

#include "SDK/GUI/Button.hpp"
#include "SDK/GUI/Color.hpp"
#include "SDK/GUI/LVGL/Draw.hpp"

#include "Bac.hpp"
#include "Steps.hpp"
#include "gui/Assets.hpp"

namespace Draw  = SDK::LVGL::Draw;
namespace Color = SDK::GUI::Color;
namespace Btn   = SDK::GUI::Button;
namespace Steps = Drinks::Steps;
using Hint = SDK::LVGL::Buttons;

namespace
{
constexpr uint32_t kRepeatDelayMs  = 450;
constexpr uint32_t kRepeatPeriodMs = 110;
/// The estimate moves 0.001 % in about four minutes: a minute is plenty.
/// Each refresh is the service's arithmetic and a frame (was 20 s).
constexpr uint32_t kRefreshMs      = 60000;
/// This long without a button and the screen shows only the time.
constexpr uint32_t kIdleMs         = 30000;
/// This long without a button and, unless a session is still under way,
/// the app closes to the watch face: an open app is ticked by the kernel
/// even with the screen dark. During a session it stays open, so the
/// estimate is one button away.
constexpr uint32_t kCloseMs        = 10u * 60u * 1000u;
/// The saver's timer is re-aimed at each minute's turn; this is only its first period.
constexpr uint32_t kClockMs        = 1000;

// The graph's pixels, with room for the 2 px lines and the 3 px dot: what a
// new curve invalidates, rather than the whole screen-sized container.
constexpr lv_area_t kGraphArea = {28, 96, 212, 168};

// The main page's graph, between the estimate and the drinks line, clear of
// the button hints at the panel's edge. Zero BAC is the bottom edge.
constexpr int32_t kGraphX1   = 32;
constexpr int32_t kGraphX2   = 208;
constexpr int32_t kGraphTop  = 104;
constexpr int32_t kGraphBase = 164;
/// The US legal limit for driving, dashed across the graph, as in Helf.
constexpr int32_t kLegalLimit1e4 = 800;

/// "12" or "12.5": tenths, without a trailing ".0".
void tenths(char* out, size_t size, int32_t v)
{
    if (v % 10 == 0) std::snprintf(out, size, "%ld", static_cast<long>(v / 10));
    else std::snprintf(out, size, "%ld.%ld", static_cast<long>(v / 10), static_cast<long>(v % 10));
}

float stdDrinks(int32_t ozTenths, int32_t abvTenths)
{
    return Drinks::standardDrinks(Drinks::Drink{0, static_cast<uint16_t>(ozTenths), static_cast<uint16_t>(abvTenths)});
}

/// The estimate's colour on black, by band. Full-strength ABGR2222 colours
/// only: the panel has four levels per channel.
/// setText() and a style change redraw even when nothing changes;
/// these do only when something does.
void setText(lv_obj_t* label, const char* text)
{
    const char* now = lv_label_get_text(label);
    if (!now || std::strcmp(now, text) != 0) lv_label_set_text(label, text);
}

void setColor(lv_obj_t* obj, uint32_t color)
{
    const lv_color_t c = Draw::rgb(color);
    if (!lv_color_eq(lv_obj_get_style_text_color(obj, LV_PART_MAIN), c)) {
        lv_obj_set_style_text_color(obj, c, LV_PART_MAIN);
    }
}

uint32_t bandColor(int32_t band)
{
    switch (static_cast<Drinks::Band>(band)) {
        case Drinks::Band::LOW:  return Color::GREEN;
        case Drinks::Band::MILD: return Color::YELLOW;
        case Drinks::Band::HIGH: return Color::ORANGE_DARK;
        case Drinks::Band::OVER: return Color::RED;
        default:                 return Color::WHITE;
    }
}

// Helf's day chart: BAC in purple, drinks so far in orange, 0.08 % in red.
constexpr uint32_t kBacPast   = Color::ORCHID;
constexpr uint32_t kBacAhead  = Color::PURPLE;
constexpr uint32_t kBacFill   = Color::PURPLE_DARK;
constexpr uint32_t kDrinkLine = Color::ORANGE_DARK;
} // namespace

DrinksScreen::DrinksScreen(Model& model)
    : mModel(model)
    , mOz(Steps::kOzDefault)
    , mAbv(Steps::kAbvDefault)
    , mLb(Steps::kLbDefault)
{
    mRoot = lv_obj_create(nullptr);
    Draw::applyScreen(mRoot);
    lv_obj_set_style_bg_opa(mRoot, LV_OPA_COVER, LV_PART_MAIN);
    lv_obj_set_style_bg_color(mRoot, Draw::rgb(Color::BLACK), LV_PART_MAIN);
    lv_obj_add_event_cb(mRoot, &DrinksScreen::keyEventCb, LV_EVENT_KEY, this);

    // The main page's background; first, so the labels draw over it.
    mGraph = Draw::container(mRoot, 0, 0, 240, 240);
    lv_obj_add_event_cb(mGraph, &DrinksScreen::drawGraphCb, LV_EVENT_DRAW_MAIN, this);

    // Centred column, inside the round panel's safe area.
    mTitle = Draw::label(mRoot, &poppins_regular_18, "", 20, 36, 200, LV_TEXT_ALIGN_CENTER);
    mBig   = Draw::label(mRoot, &poppins_semibold_60, "", 0, 62, 240, LV_TEXT_ALIGN_CENTER);
    mBac   = Draw::label(mRoot, &poppins_semibold_40, "", 0, 56, 240, LV_TEXT_ALIGN_CENTER);
    mUnit  = Draw::label(mRoot, &poppins_medium_25, "", 20, 136, 200, LV_TEXT_ALIGN_CENTER);
    mInfo  = Draw::label(mRoot, &poppins_regular_18, "", 30, 172, 180, LV_TEXT_ALIGN_CENTER);
    mWeek  = Draw::label(mRoot, &poppins_regular_18, "", 30, kGraphBase + 28, 180, LV_TEXT_ALIGN_CENTER);
    for (int i = 0; i < kMenuItems; ++i) {
        mItem[i] = Draw::label(mRoot, &poppins_medium_25, "", 20, 60 + 32 * i, 200, LV_TEXT_ALIGN_CENTER);
    }

    mButtons = std::make_unique<Hint>(mRoot);

    mRepeat = lv_timer_create(&DrinksScreen::repeatCb, kRepeatDelayMs, this);
    lv_timer_pause(mRepeat);
    mRefresh = lv_timer_create(&DrinksScreen::refreshCb, kRefreshMs, this);
    mIdle = lv_timer_create(&DrinksScreen::idleCb, kIdleMs, this);
    mClock = lv_timer_create(&DrinksScreen::clockCb, kClockMs, this);
    lv_timer_pause(mClock);
    mClose = lv_timer_create(&DrinksScreen::closeCb, kCloseMs, this);

    mModel.bind(this);
    show(Page::MAIN);
    mModel.requestState();
}

DrinksScreen::~DrinksScreen()
{
    mModel.bind(nullptr);
    lv_timer_delete(mRepeat);
    lv_timer_delete(mRefresh);
    lv_timer_delete(mIdle);
    lv_timer_delete(mClock);
    lv_timer_delete(mClose);
    lv_obj_delete(mRoot);
}

void DrinksScreen::keyEventCb(lv_event_t* e)
{
    auto* self = static_cast<DrinksScreen*>(lv_event_get_user_data(e));
    self->onKey(static_cast<uint8_t>(lv_event_get_key(e)));
}

void DrinksScreen::repeatCb(lv_timer_t* t)
{
    auto* self = static_cast<DrinksScreen*>(lv_timer_get_user_data(t));
    lv_timer_set_period(t, kRepeatPeriodMs);
    self->step(self->mRepeatDir);
}

void DrinksScreen::refreshCb(lv_timer_t* t)
{
    auto* self = static_cast<DrinksScreen*>(lv_timer_get_user_data(t));
    // Sober and nothing to come: the estimate stands still, so does the
    // screen. A drink, undo or page change asks afresh anyway.
    if (self->mPage == Page::MAIN && self->sessionLive()) self->mModel.requestState();
}

/** BAC above zero, or still to come, by the last State and the time since. */
bool DrinksScreen::sessionLive() const
{
    if (!mHaveState) return true;
    if (mState.soberMinutes <= 0) return mState.bac1e4 > 0;
    return lv_tick_elaps(mStateTick) < static_cast<uint32_t>(mState.soberMinutes) * 60000u;
}

void DrinksScreen::closeCb(lv_timer_t* t)
{
    auto* self = static_cast<DrinksScreen*>(lv_timer_get_user_data(t));
    // Periodic: during a session, check again kCloseMs later.
    if (!self->sessionLive()) self->mModel.exitApp();
}

void DrinksScreen::onSuspend()
{
    // Another screen is in front; the kernel may still tick this one.
    // mClose keeps running, so an app walked away from still closes.
    mSuspended = true;
    lv_timer_pause(mRefresh);
    lv_timer_pause(mClock);
}

void DrinksScreen::onResume()
{
    mSuspended = false;
    lv_timer_resume(mRefresh);
    if (mPage == Page::SAVER) {
        mSaverMinute = -1;
        lv_timer_resume(mClock);
        renderSaver();
    }
}

void DrinksScreen::idleCb(lv_timer_t* t)
{
    auto* self = static_cast<DrinksScreen*>(lv_timer_get_user_data(t));
    if (self->mPage != Page::SAVER) {
        lv_timer_pause(self->mRepeat);
        self->show(Page::SAVER);
    }
}

void DrinksScreen::clockCb(lv_timer_t* t)
{
    auto* self = static_cast<DrinksScreen*>(lv_timer_get_user_data(t));
    if (self->mPage == Page::SAVER) self->renderSaver();
}

void DrinksScreen::onState(const CustomMessage::State& state)
{
    // The kernel's message is released after this returns: copy the fields.
    mState.bac1e4 = state.bac1e4;
    mState.band = state.band;
    mState.sessionDrinks = state.sessionDrinks;
    mState.sessionStdTenths = state.sessionStdTenths;
    mState.soberMinutes = state.soberMinutes;
    mState.weightLb = state.weightLb;
    mState.lastOzTenths = state.lastOzTenths;
    mState.lastAbvTenths = state.lastAbvTenths;
    mState.undoable = state.undoable;
    mState.undoOzTenths = state.undoOzTenths;
    mState.undoAbvTenths = state.undoAbvTenths;
    mState.undoAgoMinutes = state.undoAgoMinutes;
    mState.error = state.error;
    mState.peakAhead1e4 = state.peakAhead1e4;
    mState.weekStdTenths = state.weekStdTenths;
    mState.weekLimit = state.weekLimit;
    mState.naThreshold1e4 = state.naThreshold1e4;
    mHaveState = true;
    mStateTick = lv_tick_get();
    mShowError = state.error != 0;
    if (state.buzzLogged) mShowBuzzed = true;
    // Only the reply to the drink that crossed carries the alert; the
    // GET_STATE replies after it do not, and leave the page up.
    if (state.naAlert) {
        show(Page::NA);
        return;
    }
    if (mPage == Page::MAIN || mPage == Page::UNDO) render();
}

void DrinksScreen::onCurve(const CustomMessage::Curve& curve)
{
    using CustomMessage::Curve;
    mCurveStep = curve.stepSeconds > 0 ? curve.stepSeconds : 60;
    mCurveStartAgo = curve.startAgoSeconds;
    for (int k = 0; k < Curve::kPoints; ++k) mCurveBac[k] = curve.bac1e4[k];
    mCurveDrinkCount = curve.drinkCount < Curve::kDrinks ? curve.drinkCount : Curve::kDrinks;
    for (int i = 0; i < mCurveDrinkCount; ++i) mCurveDrinks[i] = curve.drinkMinutes[i];
    mCurveDrinksBefore = curve.drinksBefore;
    mHaveCurve = true;
    if (mPage == Page::MAIN) lv_obj_invalidate_area(mGraph, &kGraphArea);
}

// --------------------------------------------------------------- buttons

void DrinksScreen::step(int dir)
{
    switch (mPage) {
        case Page::VOLUME:   mOz = Steps::oz(mOz, dir); break;
        case Page::STRENGTH: mAbv = Steps::abv(mAbv, dir); break;
        case Page::WEIGHT:   mLb = Steps::lb(mLb, dir); break;
        case Page::LIMIT:    mWeekLimit = Steps::weekLimit(mWeekLimit, dir); break;
        case Page::NALEVEL:  mNaLevel = Steps::naThreshold(mNaLevel, dir); break;
        default: return;
    }
    render();
}

void DrinksScreen::onKey(uint8_t code)
{
    if (!Btn::isButtonCode(code)) return;
    lv_timer_reset(mIdle);
    lv_timer_reset(mClose);

    // Any button wakes the screensaver to main. The press that woke it is
    // only that: its click (and a chord's) is ignored until a release.
    if (mPage == Page::SAVER) {
        const bool release = code == Btn::L1_RELEASE || code == Btn::L2_RELEASE || code == Btn::R1_RELEASE ||
                             code == Btn::R2_RELEASE;
        mSwallow = !release;
        show(Page::MAIN);
        return;
    }
    if (mSwallow) {
        if (code == Btn::L1_RELEASE || code == Btn::L2_RELEASE || code == Btn::R1_RELEASE || code == Btn::R2_RELEASE) {
            mSwallow = false;
        }
        return;
    }

    const bool stepper = mPage == Page::VOLUME || mPage == Page::STRENGTH || mPage == Page::WEIGHT ||
                         mPage == Page::LIMIT || mPage == Page::NALEVEL;

    // Up/Down on a picker: step on the press, repeat while held, stop on
    // release. The click that follows a short press is ignored, or every
    // tap would count twice.
    if (stepper) {
        if (code == Btn::L1_PRESS || code == Btn::L2_PRESS) {
            mRepeatDir = code == Btn::L1_PRESS ? +1 : -1;
            step(mRepeatDir);
            lv_timer_set_period(mRepeat, kRepeatDelayMs);
            lv_timer_reset(mRepeat);
            lv_timer_resume(mRepeat);
            return;
        }
        if (code == Btn::L1_RELEASE || code == Btn::L2_RELEASE) {
            lv_timer_pause(mRepeat);
            return;
        }
        if (code == Btn::L1 || code == Btn::L2) return;
    }

    if (code != Btn::L1 && code != Btn::L2 && code != Btn::R1 && code != Btn::R2) return;
    lv_timer_pause(mRepeat);
    mShowBuzzed = false;

    switch (mPage) {
        case Page::MAIN:
            if (code == Btn::R1) {
                mOz = mHaveState ? mState.lastOzTenths : Steps::kOzDefault;
                mAbv = mHaveState ? mState.lastAbvTenths : Steps::kAbvDefault;
                show(Page::VOLUME);
            } else if (code == Btn::L2) {
                mMenuIndex = 0;
                show(Page::MENU);
            } else if (code == Btn::R2) {
                mModel.exitApp();
            }
            break;
        case Page::VOLUME:
            if (code == Btn::R1) show(Page::STRENGTH);
            else if (code == Btn::R2) show(Page::MAIN);
            break;
        case Page::STRENGTH:
            if (code == Btn::R1) show(Page::CONFIRM);
            else if (code == Btn::R2) show(Page::VOLUME);
            break;
        case Page::CONFIRM:
            if (code == Btn::R1) {
                mModel.logDrink(mOz, mAbv);
                show(Page::MAIN);
            } else if (code == Btn::R2) {
                show(Page::STRENGTH);
            }
            break;
        case Page::MENU:
            if (code == Btn::L1 || code == Btn::L2) {
                mMenuIndex = (mMenuIndex + (code == Btn::L2 ? 1 : kMenuItems - 1)) % kMenuItems;
                render();
            } else if (code == Btn::R1) {
                if (mMenuIndex == 0) {
                    mModel.logBuzz();   // the reply flags it, and main says so
                    show(Page::MAIN);
                } else if (mMenuIndex == 1) {
                    mModel.requestState();   // the undo target may have aged out
                    show(Page::UNDO);
                } else if (mMenuIndex == 2) {
                    mLb = mHaveState ? mState.weightLb : Steps::kLbDefault;
                    show(Page::WEIGHT);
                } else if (mMenuIndex == 3) {
                    mWeekLimit = mHaveState ? mState.weekLimit : Steps::kWeekDefault;
                    show(Page::LIMIT);
                } else {
                    mNaLevel = mHaveState ? mState.naThreshold1e4 : Steps::kNaDefault;
                    show(Page::NALEVEL);
                }
            } else if (code == Btn::R2) {
                show(Page::MAIN);
            }
            break;
        case Page::UNDO:
            if (code == Btn::R1 && mHaveState && mState.undoable) {
                mModel.undoLast();
                show(Page::MAIN);
            } else if (code == Btn::R2) {
                show(Page::MENU);
            }
            break;
        case Page::WEIGHT:
            if (code == Btn::R1) {
                mModel.setWeight(mLb);
                show(Page::MAIN);
            } else if (code == Btn::R2) {
                show(Page::MENU);
            }
            break;
        case Page::LIMIT:
            if (code == Btn::R1) {
                mModel.setWeekLimit(mWeekLimit);
                show(Page::MAIN);
            } else if (code == Btn::R2) {
                show(Page::MENU);
            }
            break;
        case Page::NALEVEL:
            if (code == Btn::R1) {
                mModel.setNaThreshold(mNaLevel);
                show(Page::MAIN);
            } else if (code == Btn::R2) {
                show(Page::MENU);
            }
            break;
        case Page::NA:
            if (code == Btn::R1 || code == Btn::R2) show(Page::MAIN);
            break;
        case Page::SAVER:
            break;
    }
}

// ---------------------------------------------------------------- drawing

void DrinksScreen::show(Page page)
{
    mPage = page;
    if (page == Page::SAVER) {
        mSaverMinute = -1;
        if (!mSuspended) lv_timer_resume(mClock);
    } else {
        lv_timer_pause(mClock);
    }
    if (page == Page::MAIN) mModel.requestState();
    render();
}

void DrinksScreen::render()
{
    const bool menu = mPage == Page::MENU;
    const bool main = mPage == Page::MAIN;
    Draw::setHidden(mBig, main || menu || mPage == Page::UNDO);
    Draw::setHidden(mBac, !main);
    Draw::setHidden(mGraph, !main);
    Draw::setHidden(mWeek, !main);
    for (lv_obj_t* item : mItem) Draw::setHidden(item, !menu);
    Draw::setHidden(mUnit, main || menu);
    lv_obj_set_y(mInfo, main ? kGraphBase + 6 : 172);

    if (mPage == Page::MAIN) {
        renderMain();
        return;
    }
    if (mPage == Page::SAVER) {
        renderSaver();
        return;
    }

    // Every other page is plain: the colour means the estimate, nothing else.
    for (lv_obj_t* o : {mTitle, mBig, mUnit, mInfo}) {
        setColor(o, Color::WHITE);
    }
    setColor(mTitle, Color::GRAY);
    setColor(mInfo, Color::GRAY);

    char big[16], a[16], b[16], line[64];
    switch (mPage) {
        case Page::VOLUME:
            tenths(big, sizeof(big), mOz);
            setText(mTitle, "Volume");
            setText(mBig, big);
            setText(mUnit, "fl oz");
            setText(mInfo, "Hold Up/Down to\nmove faster");
            hints(Hint::WHITE, Hint::WHITE, Hint::AMBER, Hint::WHITE);
            break;
        case Page::STRENGTH:
            tenths(big, sizeof(big), mAbv);
            tenths(a, sizeof(a), mOz);
            std::snprintf(line, sizeof(line), "%s oz is %.1f std\ndrinks", a, static_cast<double>(stdDrinks(mOz, mAbv)));
            setText(mTitle, "Strength");
            setText(mBig, big);
            setText(mUnit, "% ABV");
            setText(mInfo, line);
            hints(Hint::WHITE, Hint::WHITE, Hint::AMBER, Hint::WHITE);
            break;
        case Page::CONFIRM:
            std::snprintf(big, sizeof(big), "%.1f", static_cast<double>(stdDrinks(mOz, mAbv)));
            tenths(a, sizeof(a), mOz);
            tenths(b, sizeof(b), mAbv);
            std::snprintf(line, sizeof(line), "%s oz at %s%%\nSelect to log it", a, b);
            setText(mTitle, "Log this drink?");
            if (mHaveState && mState.weekLimit > 0) {
                // The ceiling: say so before the drink that goes over it.
                const int32_t after = mState.weekStdTenths +
                                      static_cast<int32_t>(stdDrinks(mOz, mAbv) * 10.0f + 0.5f);
                if (after > mState.weekLimit * 10) {
                    setColor(mTitle, Color::RED);
                    setText(mTitle, "Over weekly limit");
                    std::snprintf(line, sizeof(line), "Week %ld.%ld / %ld\nSelect to log it",
                                  static_cast<long>(after / 10), static_cast<long>(after % 10),
                                  static_cast<long>(mState.weekLimit));
                }
            }
            setText(mBig, big);
            setText(mUnit, "std drinks");
            setText(mInfo, line);
            hints(Hint::NONE, Hint::NONE, Hint::GREEN, Hint::WHITE);
            break;
        case Page::MENU:
            std::snprintf(line, sizeof(line), "Weight %ld lb",
                          static_cast<long>(mHaveState ? mState.weightLb : Steps::kLbDefault));
            setText(mTitle, "Menu");
            setText(mItem[0], "Buzzpoint");
            setText(mItem[1], "Undo last drink");
            setText(mItem[2], line);
            {
                const int32_t limit = mHaveState ? mState.weekLimit : Steps::kWeekDefault;
                if (limit > 0) std::snprintf(line, sizeof(line), "Weekly %ld std", static_cast<long>(limit));
                else std::snprintf(line, sizeof(line), "Weekly: off");
                setText(mItem[3], line);
            }
            {
                const int32_t na = mHaveState ? mState.naThreshold1e4 : Steps::kNaDefault;
                if (na > 0) std::snprintf(line, sizeof(line), "NA at %ld.%03ld", static_cast<long>(na / 10000),
                                          static_cast<long>(na / 10 % 1000));
                else std::snprintf(line, sizeof(line), "NA alert: off");
                setText(mItem[4], line);
            }
            for (int i = 0; i < kMenuItems; ++i) {
                setColor(mItem[i], i == mMenuIndex ? Color::YELLOW : Color::GRAY);
            }
            setText(mInfo, "");
            hints(Hint::WHITE, Hint::WHITE, Hint::AMBER, Hint::WHITE);
            break;
        case Page::UNDO:
            setText(mTitle, "Undo last drink?");
            if (mHaveState && mState.undoable) {
                tenths(a, sizeof(a), mState.undoOzTenths);
                tenths(b, sizeof(b), mState.undoAbvTenths);
                std::snprintf(line, sizeof(line), "%s oz at %s%%", a, b);
                setText(mUnit, line);
                std::snprintf(line, sizeof(line), "logged %ld min ago\nSelect to undo",
                              static_cast<long>(mState.undoAgoMinutes));
                setText(mInfo, line);
                hints(Hint::NONE, Hint::NONE, Hint::RED, Hint::WHITE);
            } else {
                setText(mUnit, "Nothing to undo");
                setText(mInfo, "in the last 12 hours");
                hints(Hint::NONE, Hint::NONE, Hint::NONE, Hint::WHITE);
            }
            break;
        case Page::WEIGHT:
            std::snprintf(big, sizeof(big), "%ld", static_cast<long>(mLb));
            setText(mTitle, "Body weight");
            setText(mBig, big);
            setText(mUnit, "lb");
            setText(mInfo, "for the BAC\nestimate");
            hints(Hint::WHITE, Hint::WHITE, Hint::AMBER, Hint::WHITE);
            break;
        case Page::LIMIT:
            std::snprintf(big, sizeof(big), "%ld", static_cast<long>(mWeekLimit));
            setText(mTitle, "Weekly limit");
            setText(mBig, mWeekLimit > 0 ? big : "");
            setText(mUnit, mWeekLimit > 0 ? "std drinks" : "No limit");
            setText(mInfo, "Resets Sunday\nat midnight");
            hints(Hint::WHITE, Hint::WHITE, Hint::AMBER, Hint::WHITE);
            break;
        case Page::NALEVEL:
            // Thousandths of a percent, as on the main page: 0.100.
            std::snprintf(big, sizeof(big), "%ld.%03ld", static_cast<long>(mNaLevel / 10000),
                          static_cast<long>(mNaLevel / 10 % 1000));
            setText(mTitle, "NA alert at");
            setText(mBig, mNaLevel > 0 ? big : "");
            setText(mUnit, mNaLevel > 0 ? "% BAC" : "Off");
            setText(mInfo, "heading to, once\nall is absorbed");
            hints(Hint::WHITE, Hint::WHITE, Hint::AMBER, Hint::WHITE);
            break;
        case Page::NA: {
            // Thousandths of a percent, rounded, as on the main page.
            const int32_t th = (mState.peakAhead1e4 + 5) / 10;
            setColor(mTitle, Color::YELLOW);
            setText(mTitle, "Next drink");
            setText(mBig, "NA");
            setText(mUnit, "non-alcoholic");
            std::snprintf(line, sizeof(line), "BAC heading to\n%ld.%03ld%%", static_cast<long>(th / 1000),
                          static_cast<long>(th % 1000));
            setText(mInfo, line);
            hints(Hint::NONE, Hint::NONE, Hint::GREEN, Hint::WHITE);
            break;
        }
        default:
            break;
    }
}

void DrinksScreen::renderMain()
{
    setColor(mTitle, mShowError ? Color::RED : Color::WHITE);
    setColor(mBac, bandColor(mHaveState ? mState.band : 0));
    setColor(mInfo, Color::WHITE);

    char bac[16], line[48];
    // Thousandths of a percent, rounded: 0.042%.
    const int32_t th = ((mHaveState ? mState.bac1e4 : 0) + 5) / 10;
    std::snprintf(bac, sizeof(bac), "%ld.%03ld%%", static_cast<long>(th / 1000), static_cast<long>(th % 1000));
    setText(mTitle, mShowError ? "Could not save!" : mShowBuzzed ? "Buzzpoint logged" : "Estimated BAC");
    setText(mBac, bac);

    if (!mHaveState || mState.sessionDrinks == 0) {
        setText(mInfo, "No drinks yet");
    } else {
        std::snprintf(line, sizeof(line), "%ld drink%s, %ld.%ld std", static_cast<long>(mState.sessionDrinks),
                      mState.sessionDrinks == 1 ? "" : "s", static_cast<long>(mState.sessionStdTenths / 10),
                      static_cast<long>(mState.sessionStdTenths % 10));
        setText(mInfo, line);
    }
    const int32_t week = mHaveState ? mState.weekStdTenths : 0;
    const int32_t limit = mHaveState ? mState.weekLimit : 0;
    if (limit > 0) {
        std::snprintf(line, sizeof(line), "Week %ld.%ld / %ld", static_cast<long>(week / 10),
                      static_cast<long>(week % 10), static_cast<long>(limit));
    } else {
        std::snprintf(line, sizeof(line), "Week %ld.%ld std", static_cast<long>(week / 10), static_cast<long>(week % 10));
    }
    setText(mWeek, mHaveState ? line : "");
    setColor(mWeek, limit > 0 && week > limit * 10 ? Color::RED : Color::GRAY);
    // The graph redraws when its curve comes (onCurve), which follows every State.
    hints(Hint::NONE, Hint::WHITE, Hint::AMBER, Hint::WHITE);
}

/** The time, and nothing about drinking. 12-hour, as the rest of the watch. */
void DrinksScreen::renderSaver()
{
    const std::time_t now = std::time(nullptr);
    std::tm local {};
    localtime_r(&now, &local);
    // Wake at the minute's turn, not every second (was a 1 s poll).
    lv_timer_set_period(mClock, static_cast<uint32_t>(60 - local.tm_sec) * 1000u + 50u);
    lv_timer_reset(mClock);
    const int minute = local.tm_hour * 60 + local.tm_min;
    if (minute == mSaverMinute) return;
    mSaverMinute = minute;

    char hm[8];
    const int h12 = local.tm_hour % 12 == 0 ? 12 : local.tm_hour % 12;
    std::snprintf(hm, sizeof(hm), "%d:%02d", h12, local.tm_min);
    for (lv_obj_t* o : {mBig, mUnit}) setColor(o, Color::WHITE);
    setText(mTitle, "");
    setText(mBig, hm);
    setText(mUnit, local.tm_hour < 12 ? "AM" : "PM");
    setText(mInfo, "");
    hints(Hint::NONE, Hint::NONE, Hint::NONE, Hint::NONE);
}

void DrinksScreen::drawGraphCb(lv_event_t* e)
{
    auto* self = static_cast<DrinksScreen*>(lv_event_get_user_data(e));
    self->drawGraph(lv_event_get_layer(e));
}

/**
 * Helf's day chart in miniature: the estimate through the session, filled
 * beneath up to now and a dimmer line on to zero (where it is heading if
 * nothing more is drunk), drinks so far as a step line, the legal limit
 * dashed, and a dot at now. No axes: the number above says where it is.
 */
void DrinksScreen::drawGraph(lv_layer_t* layer) const
{
    using CustomMessage::Curve;
    constexpr int32_t w = kGraphX2 - kGraphX1;
    constexpr int32_t h = kGraphBase - kGraphTop;
    constexpr int kLast = Curve::kPoints - 1;

    // 0.10 % at the top, or a step above the peak, as Helf scales its axis.
    int32_t peak = 0;
    if (mHaveCurve) {
        for (uint16_t v : mCurveBac) peak = v > peak ? v : peak;
    }
    const int32_t top = peak + 100 <= 1000 ? 1000 : (peak + 100 + 499) / 500 * 500;
    auto yOf = [&](int32_t v) { return kGraphBase - (v > top ? top : v) * h / top; };
    auto xOfK = [&](int32_t k) { return kGraphX1 + k * w / kLast; };
    // Now, in samples from the first and in pixels; the span always holds it.
    const int32_t span = mCurveStep * kLast;
    const int32_t ago = mCurveStartAgo < 0 ? 0 : (mCurveStartAgo > span ? span : mCurveStartAgo);
    const int32_t xNow = kGraphX1 + static_cast<int32_t>(static_cast<int64_t>(ago) * w / span);

    lv_draw_line_dsc_t line;
    lv_draw_line_dsc_init(&line);

    // Zero, and the legal limit.
    line.color = Draw::rgb(Color::GRAY_DARK);
    line.width = 1;
    line.p1 = {kGraphX1, kGraphBase};
    line.p2 = {kGraphX2, kGraphBase};
    lv_draw_line(layer, &line);
    line.color = Draw::rgb(Color::RED);
    line.dash_width = 4;
    line.dash_gap = 4;
    line.p1 = {kGraphX1, yOf(kLegalLimit1e4)};
    line.p2 = {kGraphX2, yOf(kLegalLimit1e4)};
    lv_draw_line(layer, &line);
    line.dash_width = 0;
    line.dash_gap = 0;
    if (!mHaveCurve) return;

    // The estimate at x, between samples.
    auto bacAtX = [&](int32_t x) {
        const int32_t pos = (x - kGraphX1) * kLast * 16 / w;   // sixteenths of a sample
        const int32_t k = pos / 16 >= kLast ? kLast - 1 : pos / 16;
        const int32_t f = pos - k * 16;
        return (mCurveBac[k] * (16 - f) + mCurveBac[k + 1] * f) / 16;
    };

    // Filled beneath, up to now: what has been.
    lv_draw_rect_dsc_t fill;
    lv_draw_rect_dsc_init(&fill);
    fill.bg_color = Draw::rgb(kBacFill);
    for (int32_t x = kGraphX1; x < xNow; x += 2) {
        lv_area_t a;
        a.x1 = x;
        a.x2 = x + 1 < xNow ? x + 1 : x;
        a.y1 = yOf(bacAtX(x));
        a.y2 = kGraphBase - 1;
        if (a.y1 <= a.y2) lv_draw_rect(layer, &fill, &a);
    }

    // Drinks so far: a step up at each, to now, on its own scale.
    {
        const int total = mCurveDrinksBefore + mCurveDrinkCount;
        if (total > 0) {
            const int32_t cTop = total + 1 < 4 ? 4 : total + 1;
            auto yC = [&](int32_t c) { return kGraphBase - c * h / cTop; };
            lv_point_precise_t pts[2 * Curve::kDrinks + 2];
            int np = 0;
            int32_t c = mCurveDrinksBefore;
            pts[np++] = {kGraphX1, yC(c)};
            for (int i = 0; i < mCurveDrinkCount; ++i) {
                int32_t x = kGraphX1 + static_cast<int32_t>(static_cast<int64_t>(mCurveDrinks[i]) * 60 * w / span);
                x = x > xNow ? xNow : x;
                pts[np++] = {x, yC(c)};
                pts[np++] = {x, yC(++c)};
            }
            pts[np++] = {xNow, yC(c)};
            line.color = Draw::rgb(kDrinkLine);
            line.width = 2;
            line.points = pts;
            line.point_cnt = np;
            lv_draw_line(layer, &line);
        }
    }

    // The estimate: bright to now, dim after.
    lv_point_precise_t past[Curve::kPoints + 1];
    lv_point_precise_t ahead[Curve::kPoints + 1];
    int np = 0, na = 0;
    const int32_t yNow = yOf(bacAtX(xNow));
    for (int k = 0; k <= kLast; ++k) {
        const int32_t x = xOfK(k);
        if (x < xNow) past[np++] = {x, yOf(mCurveBac[k])};
        else {
            if (na == 0) ahead[na++] = {xNow, yNow};
            ahead[na++] = {x, yOf(mCurveBac[k])};
        }
    }
    past[np++] = {xNow, yNow};
    line.width = 2;
    line.round_start = 1;
    line.round_end = 1;
    if (np >= 2) {
        line.color = Draw::rgb(kBacPast);
        line.points = past;
        line.point_cnt = np;
        lv_draw_line(layer, &line);
    }
    if (na >= 2) {
        line.color = Draw::rgb(kBacAhead);
        line.points = ahead;
        line.point_cnt = na;
        lv_draw_line(layer, &line);
    }

    // Now.
    lv_draw_rect_dsc_t dot;
    lv_draw_rect_dsc_init(&dot);
    dot.bg_color = Draw::rgb(Color::WHITE);
    dot.radius = LV_RADIUS_CIRCLE;
    lv_area_t a{xNow - 3, yNow - 3, xNow + 3, yNow + 3};
    lv_draw_rect(layer, &dot, &a);
}

void DrinksScreen::hints(Hint::Color l1, Hint::Color l2, Hint::Color r1, Hint::Color r2)
{
    const Hint::Color want[4] = {l1, l2, r1, r2};
    if (mHintsSet && std::memcmp(want, mHints, sizeof(want)) == 0) return;
    std::memcpy(mHints, want, sizeof(want));
    mHintsSet = true;
    mButtons->set(l1, l2, r1, r2);
}
