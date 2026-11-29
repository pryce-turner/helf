# ADR-0007: Four content tabs and Settings behind a gear

**Status:** Accepted
**Date:** 2026-11-29
**Supersedes:** [ADR-0006](0006-food-is-a-tab-under-body-not-a-sixth-nav-item.md)

## Context

ADR-0006 kept the mobile bar at five items by making Food a tab. Since then the
bar has been rearranged three times, and by late November it read: Calendar,
Body, Nutrition, Workouts, Exercises. Four problems had accumulated:

- **Setup lived on pages that were about something else.** Pairing the scale
  and the BodySpec token sat under the body trends. "Seed presets" headed the
  exercise catalog. The Watch page was a whole tab of Body, though what is on
  it (pairing, a sync switch, installing watch apps) is done once and revisited
  when something breaks.
- **Two items were really one question.** "Body" (trends) and "Exercises" (the
  catalog) were separate items while the progression chart, the other half of
  "how am I doing", hid as a tab under Exercises. And the catalog of movements
  sat apart from the blocks and programs built from them.
- **Deep links went stale.** The server kept a hand-written list of page paths,
  so every page added to the router 404'd on a hard refresh until the list was
  amended.
- **Five items again** — the ceiling ADR-0006 named, and the Android app adds
  a native scale and watch sync that need somewhere to be configured.

## Decision

**The bar is four content destinations; everything else is a tab or the gear.**

| Nav item | Tabs | Routes |
|---|---|---|
| Calendar | — | `/`, `/day/:date` |
| Progress | Body, Exercises | `/progress/body`, `/progress/exercises[/:exercise]` |
| Nutrition | Supplements, Food | `/supplements`, `/food` |
| Catalog | Upcoming, Library | `/upcoming`, `/library/*` |

Library holds a second-level switch, Movements, Blocks, Programs, each its own
route (`/library/movements`, `/library/blocks`, `/library/programs`).

**Settings is one page, `/settings`, reached by a gear at the right end of every
page's title row** (`PageHeader`), on mobile and desktop alike. It is not in the
bar. Its sections are Watch, Scale, BodySpec and Data. A page shows no gear on
`/settings` itself, and no nav item is lit there.

The test for where something goes: if you use it in a session of training or
logging, it is a content destination or a tab; if you set it up once and come
back to fix it, it is Settings.

Old paths stay as redirects (`/body-composition`, `/progression[/:exercise]`,
`/exercises`, `/watch`, `/presets`) for bookmarks and home-screen shortcuts.
The server answers every non-API path with `index.html` and lets the router
decide, so a new page needs no server change.

## Consequences

- **Four targets on a 375px bar is 94px each**, comfortably over the 44px touch
  minimum, where ADR-0006's five was already tight.
- **A new destination still goes beside an existing one.** Four is a ceiling
  for the bar, not a target. `SectionTabs` is the mechanism, unchanged.
- **A new setup control has an obvious home.** Auto-sync for the scale (plan
  0029) is a row in Settings › Scale, not a button on a page of trends.
- **`Navigation.tsx` carries the aliases.** Each item lists every path prefix it
  owns, because Food is not beneath `/supplements` and the block editor is at
  `/presets/:id`, not under `/library`. A test pins which item lights on each
  route.
- **The gear is one tap from anywhere** and one place only. Anything that wants
  to point at a setting links to a section by hash (`/settings#scale`).
- **Unknown paths load the app.** A mistyped URL shows the client's own empty
  page rather than the server's 404; unknown `/api/` paths still return JSON
  404s.
