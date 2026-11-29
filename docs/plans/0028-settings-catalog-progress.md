# 0028 — Settings, Catalog and Progress: four tabs and a gear

**Status**: Implemented 2026-11-29 (frontend and server; no migration)

Reshapes the navigation into Calendar, Progress, Nutrition and Catalog, with
Settings behind a gear in every page header. Decided in
[ADR-0007](../decisions/0007-four-content-tabs-and-a-gear.md), which supersedes
ADR-0006. Asked for by the user on 2026-11-29 after the scale and watch setup
had spread across three unrelated pages.

## 1. What moved

| Was | Is |
|---|---|
| `/body-composition` | `/progress/body`, titled "Body" |
| `/progression`, `/progression/:exercise` | `/progress/exercises[/:exercise]` |
| `/exercises` (catalog) | `/library/movements` |
| `/library` (programs and blocks, one list) | `/library/programs` and `/library/blocks`; `/library` redirects to movements |
| `/watch` | Settings › Watch |
| Read scale and pairing, on the body page | Settings › Scale |
| BodySpec import, on the body page | Settings › BodySpec |
| Seed presets, on the exercises page | Settings › Data |

Every old path redirects. `/presets/:id` (the block editor), the library detail
routes and `/day/:date` are unchanged.

## 2. Pieces

- `PageHeader`: title, short subtitle, an actions slot, a toolbar slot for the
  day view's longer list, and the gear (aria-label "Settings"), hidden on
  `/settings`.
- `ProgressSectionTabs` and `CatalogSectionTabs` replace the Body, Workout and
  Exercise tabs; `NutritionSectionTabs` stays. Library's tab also owns
  `/presets/*`. Library's Movements, Blocks, Programs switch is a second-level
  control inside the page, not a SectionTabs strip.
- `pages/Settings.tsx` composes `components/settings/*`: `WatchSettings` (the old
  Watch page, whole), `ScaleSettings`, `BodySpecSync`, `SeedPresets`. Sections
  have ids, and the page scrolls to a hash, so `/settings#scale` works.
- The movements catalog is `components/library/MovementsView.tsx`, mounted by
  `pages/Library.tsx` with the other two views.

## 3. The scale

Pairing and the manual read share one component and so one `useScaleDrain`
mutation. That keeps the property the body page had to enforce by lifting state
(one pending state, because Web Bluetooth grants one connection per gesture).
The hook already invalidates the `body-composition` queries after a drain that
imported something, so Progress › Body is fresh on return. On the body page the
scale tile is a plain last-reading stat (date, and the source), with a link to
`/settings#scale` while the scale is unpaired and the browser can pair at all.

Settings › Scale ends in a disabled Auto-sync row: the place plan 0029's toggle
goes. It is wired in a later step.

## 4. The server

`backend/app/main.py` served the SPA from a list of paths, one handler each,
which is why `/library` and `/watch` already 404'd on a hard refresh. It is now
`mount_frontend()`: the explicit static handlers (assets, manifest, service
worker, icons) first, then one GET fallback that serves `index.html` for any
other path. Exceptions: `/api/...` answers a JSON 404, and a path with a file
extension that names no file is a 404 rather than HTML. A file that exists at
the root of the build (`favicon.svg`) is served as itself.
`tests/test_spa_fallback.py` covers it.

## 5. Not done here

- Visual polish of the new header, tabs and Settings; that is a separate pass.
- Android files: the Capacitor app loads `https://helf.pryce.fyi` at the root
  and names no page path, so nothing there needed to change.
- A manifest `shortcuts` list: there never was one. `start_url` is `/`.
