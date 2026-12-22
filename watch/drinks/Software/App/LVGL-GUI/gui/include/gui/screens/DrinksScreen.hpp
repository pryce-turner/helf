/**
 * The one LVGL screen of Drinks, with a page per step (plan 0027 §3).
 *
 *   MAIN      BAC, coloured by band, over a graph of the estimate through
 *             the session (Helf's day chart, small).
 *             Select: add a drink.  Down: menu.  Back: exit.
 *   VOLUME    Up/Down (hold to repeat) fl oz.  Select: next.  Back: cancel.
 *   STRENGTH  Up/Down % ABV.                  Select: next.  Back: volume.
 *   CONFIRM   The drink in standard drinks.   Select: log it. Back: strength.
 *   MENU      Buzzpoint / Undo last drink / Weight / Weekly limit / NA alert.
 *             Select: open.  Back: main.
 *             Buzzpoint logs "feeling good now" at once (one click of
 *             vibration) and returns to main, which says it was logged.
 *   UNDO      What would be undone.           Select: undo.  Back: menu.
 *   WEIGHT    Up/Down lb.                     Select: save.  Back: menu.
 *   LIMIT     Up/Down std drinks a week, down to no limit. Select: save.
 *             Back: menu. The week starts Sunday at 00:00; main shows the
 *             week so far, and Confirm warns before a drink that goes over.
 *   NALEVEL   Up/Down the projected BAC that brings up NA, 0.005 % a step,
 *             down to off. Select: save.  Back: menu.
 *   SAVER     Just the time, after kIdleMs without a button, so the BAC is
 *             not always on show. Any button: main (that press does nothing else).
 *             After kCloseMs without a button the app closes, unless the
 *             estimate is above zero or still to come.
 *   NA        "Get an NA next", after the drink that takes the estimate to
 *             the NA level (0.10 % unless set) once absorbed; the watch
 *             vibrates. Select/Back: main.
 *
 * Buttons: L1 = Up, L2 = Down, R1 = Select, R2 = Back.
 */

#ifndef DRINKS_SCREEN_HPP
#define DRINKS_SCREEN_HPP

#include <cstdint>
#include <memory>

#include "lvgl.h"

#include "SDK/GUI/LVGL/Buttons.hpp"

#include "Commands.hpp"
#include "gui/model/Model.hpp"
#include "gui/model/ModelListener.hpp"

class DrinksScreen : public ModelListener
{
public:
    explicit DrinksScreen(Model& model);
    ~DrinksScreen() override;

    DrinksScreen(const DrinksScreen&)            = delete;
    DrinksScreen& operator=(const DrinksScreen&) = delete;

    lv_obj_t* root() const { return mRoot; }

    void onState(const CustomMessage::State& state) override;
    void onCurve(const CustomMessage::Curve& curve) override;
    void onSuspend() override;
    void onResume() override;

private:
    enum class Page : uint8_t { MAIN, VOLUME, STRENGTH, CONFIRM, MENU, UNDO, WEIGHT, LIMIT, NALEVEL, NA, SAVER };

    static void keyEventCb(lv_event_t* e);
    static void repeatCb(lv_timer_t* t);
    static void refreshCb(lv_timer_t* t);
    static void drawGraphCb(lv_event_t* e);
    static void idleCb(lv_timer_t* t);
    static void clockCb(lv_timer_t* t);
    static void closeCb(lv_timer_t* t);

    void onKey(uint8_t code);
    void step(int dir);
    void show(Page page);
    void render();
    void renderMain();
    void renderSaver();
    void drawGraph(lv_layer_t* layer) const;
    bool sessionLive() const;
    /// The button hints, set only when they change (each set is a redraw).
    void hints(SDK::LVGL::Buttons::Color l1, SDK::LVGL::Buttons::Color l2,
               SDK::LVGL::Buttons::Color r1, SDK::LVGL::Buttons::Color r2);

    Model&    mModel;
    lv_obj_t* mRoot = nullptr;
    lv_obj_t* mGraph = nullptr;   ///< the main page's background: draws the curve
    lv_obj_t* mTitle = nullptr;
    lv_obj_t* mBig = nullptr;
    lv_obj_t* mBac = nullptr;     ///< the main page's estimate, smaller than mBig
    lv_obj_t* mUnit = nullptr;
    lv_obj_t* mInfo = nullptr;
    lv_obj_t* mWeek = nullptr;    ///< the main page's weekly tally, red when over
    static constexpr int kMenuItems = 5;
    lv_obj_t* mItem[kMenuItems] = {};
    std::unique_ptr<SDK::LVGL::Buttons> mButtons;

    lv_timer_t* mRepeat = nullptr;    ///< hold-to-repeat on Up/Down
    lv_timer_t* mRefresh = nullptr;   ///< the estimate moves with the clock
    lv_timer_t* mIdle = nullptr;      ///< no button for a while: the screensaver
    lv_timer_t* mClock = nullptr;     ///< the screensaver's minute
    lv_timer_t* mClose = nullptr;     ///< long idle, no session: exit the app
    bool        mSuspended = false;   ///< another screen is in front
    SDK::LVGL::Buttons::Color mHints[4] = {};
    bool        mHintsSet = false;
    int         mSaverMinute = -1;    ///< the minute on show, to redraw only when it changes
    bool        mSwallow = false;     ///< the press that woke the screen: ignore it to its release
    int         mRepeatDir = 0;

    Page    mPage = Page::MAIN;
    bool    mHaveState = false;
    CustomMessage::State mState;
    uint32_t mStateTick = 0;          ///< lv_tick when mState arrived
    bool    mHaveCurve = false;
    int32_t mCurveStep = 60;
    int32_t mCurveStartAgo = 0;
    uint16_t mCurveBac[CustomMessage::Curve::kPoints] = {};
    uint16_t mCurveDrinks[CustomMessage::Curve::kDrinks] = {};
    int     mCurveDrinkCount = 0;
    int     mCurveDrinksBefore = 0;
    int32_t mOz = 0;
    int32_t mAbv = 0;
    int32_t mLb = 0;
    int32_t mWeekLimit = 0;
    int32_t mNaLevel = 0;      ///< % x 10000 on the NALEVEL page; 0: off
    int     mMenuIndex = 0;
    bool    mShowError = false;
    bool    mShowBuzzed = false;   ///< main says "Buzzpoint logged" until the next key
};

#endif // DRINKS_SCREEN_HPP
