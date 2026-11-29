# 0030 - UI polish, landscape and supplement tiles

**Status**: Implemented 2026-11-29 (frontend only; no migration)

Follows 0028 (the new navigation) and 0029 (native scale sync). Asked for by the
user on 2026-11-29: the app looked templated, left dead bands in landscape, and the
Supplements page was a list when it is used with one thumb.

## 1. Polish (unslop, polish mode)

Brand kept: orange accent, Clash Display / Satoshi / JetBrains Mono, graphite ramp.
Fixed: filled orange active pills (nav, section tabs) became a surface step and a
hairline with an orange icon; the logo lost its tile; movement categories lost their
per-category colours; generic subtitles went; the trend slider has a neutral track
and an accent thumb; `--accent-glow` became `--focus-ring`; the timer heroes lost
their gradient overlay; buttons are 36-40px; weights are 400/500; muted text was
lifted to #85858b for contrast. The conventions are in AGENTS.md, Design System.

## 2. Width and landscape

No page is a centred column any more except the editors and the day view. Grids
reflow by `auto-fill`/`auto-fit` or a breakpoint: charts and stat cards two across
from 640px, upcoming sessions and movement categories in columns, Settings in two
columns (Watch alone in the first), the calendar beside its month numbers.
Landscape phones (`orientation: landscape` and `max-height: 500px`, ~844x390) hide
both bars for a 72px rail on the left and compact the header.

## 3. Supplements

One tile per group (grid, `min-height` 96px, 2 columns on a portrait phone, 4 on a
landscape one, more beyond). A tap calls the same `POST /api/stacks/:id/log` as the
old "Log all" button, so a second tap logs a second time; the undo is the existing
two-tap delete under Recent doses. The pencil in the corner opens the editor, which now
also shows last taken and holds Delete group (the trash icon of the old card). The
dose line is the one item's dose, or "N items".

## 4. Scale auto-sync and the battery log

Settings > Scale has the Auto-sync switch (`ScaleAutoSync.tsx`): only in the Android
app with the native plugin; an old APK sees "Update the app to sync the scale in the
background"; a browser sees nothing extra. Pair (step on the scale first), forget,
status, last sync, pending readings. `resumeScaleAutoSync()` runs at launch.
Settings > Watch ends with the Sleep Log battery log (`BatteryLog.tsx`, 7 or 30 days,
latest 20 rows until expanded).
