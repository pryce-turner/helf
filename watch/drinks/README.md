# Drinks — UNA Watch app

Log drinks by volume and strength; the main screen shows an estimated BAC,
coloured by how high it is, over a live graph of the estimate through the
session (Helf's day chart in miniature). Each drink is a small file
Helf fetches over Bluetooth. The reasoning, the model and the screens are in
[`docs/plans/0027-drinks-on-the-watch.md`](../../docs/plans/0027-drinks-on-the-watch.md).

An estimate from a body weight, the clock and what you logged: not a measure,
and not a basis for deciding whether to drive.

## Using it

Open **Drinks** from the watch's app list.

| On | Up | Down | Select | Back |
|---|---|---|---|---|
| Main | | menu | add a drink | exit |
| Volume, Strength, Weight, Weekly limit, NA alert | more (hold) | less (hold) | next / save | back |
| Confirm | | | log it | back |
| Menu | move | move | open | back |

When the drink you log will take the estimate to 0.10 % once it is
absorbed, the watch vibrates and says to make the next one non-alcoholic,
with where the BAC is heading. Select or Back returns to the main screen. It
says so once, on the drink that crosses; the ones after it do not buzz again
until the estimate has dropped back under the level.

The level is yours to set: Down → NA alert, Up/Down in steps of 0.005 %
from 0.020 % to 0.200 %, or down past the lowest to turn the alert off. It
is saved in `settings.json` as `"na_bac":0.100`; a file without it (from an
older version) keeps 0.100 %.

**Buzzpoint** (Down → Select, the first menu item) logs "feeling good now":
the watch clicks once, goes back to the main screen and says "Buzzpoint
logged". It is a marker in the log for Helf and changes nothing on the watch.

The graph behind it runs from just before the session's first drink to
where the estimate reaches zero, at most 3 hours past now. The purple line
is the estimate, filled beneath up to now (the white dot) and dimmer after
it, where it is heading if you drink nothing more; the orange steps are
drinks so far, and the dashed red line is 0.08 %. It redraws every minute while the estimate is
above zero or still to come, and not at all once you are sober.

Under the session's count is the week so far in standard drinks, against
your **weekly limit** (Down → Weekly, Up/Down in whole standard drinks, or
down to off; 14 until you set it). The week starts Sunday at 00:00 local
time. The line turns red once you are over, and the confirm page warns
("Over weekly limit") before a drink that would take you over. It does not
stop you logging it: the log stays true.

After 30 seconds without a button the screen shows only the time, so the
estimate is not always on show. Any button brings back the main screen; that
press does nothing else, so Back wakes it rather than closing the app.

After 10 minutes without a button the app closes itself to the watch face,
unless a session is still under way (the estimate above zero, or still to
come). During a session it stays open behind the screensaver, so the
estimate is one press away; once you are sober the next quiet 10 minutes
close it. Nothing is lost: the log is files, and opening it reloads them.

**Battery.** An open app is ticked by the kernel even with the screen dark,
so the app keeps that cheap: the service blocks until the GUI asks it
something (it used to wake every second), the saver wakes once a minute at
the minute's turn (was every second), a new curve redraws only the graph's
strip rather than the whole screen, and labels, colours and button hints
are only touched when they change. Leaving the screen for another pauses
the refresh and the saver's clock.

The count under the graph is this session's drinks: it clears once 8 hours
pass without one, whatever the date. Set your weight once: Down → Weight. Volume and strength start from the last
drink you logged.

## Layout

Follows the SDK's Files tutorial (LVGL): a service and an LVGL GUI.

```
watch/drinks/
  Software/App/Drinks-CMake/CMakeLists.txt   the app build
  Software/App/LVGL-GUI/                     the GUI process
    gui/src/screens/DrinksScreen.cpp         every page
    gui/src/model/Model.cpp                  messages to and from the service
    assets/fonts/                            generated Poppins (see its README)
    simulator/                               the SDK's LVGL PC simulator
  Software/Libs/
    Source/Service.cpp    the service: files and arithmetic (watch-only)
    Bac.*                 the estimate — pure, host-tested
    DrinkLog.*            the file format — pure, host-tested
    Steps.hpp             the pickers' steps — pure, host-tested
    Commands.hpp          GUI <-> service messages
  Tests/                                     host tests (g++, no SDK)
  Resources/                                 launcher icons
```

## Build

Normally nothing to do: the `helf-watch-app` compose service builds it with
the other watch apps and the Watch page installs it (plan 0026). By hand,
with the UNA SDK (and its LVGL submodule) at `UNA_SDK` and the Arm GNU
Toolchain on `PATH`:

```bash
cd watch/drinks/Software/App/Drinks-CMake
cmake -B build -G Ninja && cmake --build build
# → watch/drinks/Output/Drinks_<version>.uapp
```

## Host tests

```bash
make -C watch/drinks/Tests      # 231 checks: BAC model, graph, week, NA level, log format, steps
```

## Simulator

The SDK's LVGL simulator runs the real service and GUI on a PC (Linux needs
`libsdl2-dev`), headless from a script that presses buttons and takes
screenshots:

```bash
cd watch/drinks/Software/App/LVGL-GUI/simulator
cmake -S . -B build-linux -G Ninja && cmake --build build-linux
cd build/bin
./DrinksSimulator --headless --script ../../smoke.txt --out /tmp/shots --fs-root /tmp/fs
```

`--fs-root` is the app's folder. To see the colours and the graph, put drinks from the last
hour or two in it first, e.g. `/tmp/fs/Log/20261127/213000.json` holding
`{"v":1,"kind":"drink","t":<unix seconds>,"tz":0,"oz":12.0,"abv":5.0}`.
