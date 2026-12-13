# Helf - Health & Fitness Tracker

> ## Start here
>
> **[`docs/plans/README.md`](docs/plans/README.md) is the entry point for any
> session doing schema or integration work.** It carries the status of every
> plan, what is left in each, the commands that report current state, and a
> list of things a cold session reliably gets wrong. Read it before opening an
> individual plan.
>
> Two conventions that matter more than they look:
>
> - **The plans predate the schema.** Several were written against a shape that
>   has since changed. Re-derive against the live database before implementing
>   one, and when the data contradicts the plan, trust the data and fix the
>   plan. `docs/plans/0008-bodyspec-integration.md` §12 is the worked example.
> - **`data/helf.db` is a live copy of production.** WAL is on, so `cp` is not
>   a consistent copy — use `scripts/backup-db.sh`, which wraps
>   `sqlite3 … ".backup …"` and verifies what it wrote. **Back up before every
>   migration, and keep every backup** — see
>   [Backups](#backups-and-why-none-are-deleted). Nothing in `data/` is pruned
>   or overwritten.
>
> Settled decisions live in [`docs/decisions/`](docs/decisions/) as ADRs. They
> record *why*, and are not to be re-litigated without new evidence.

## Project Overview

Helf is a modern Progressive Web App (PWA) for tracking workouts, monitoring body composition, and planning training sessions. Refactored from a NiceGUI monolith to a FastAPI + React architecture.

**Status**: Production Ready (v2.0.0)

## Tech Stack

### Backend
- **Framework**: FastAPI 0.127+
- **Database**: SQLite + SQLAlchemy 2.x
- **MQTT**: Paho-MQTT 2.1+ — **retired fallback** (plan 0015), off unless `MQTT_ENABLED=true`
- **Validation**: Pydantic v2
- **Server**: Uvicorn with multi-worker support
- **Package Manager**: UV (with pyproject.toml)
- **Python**: 3.11+

### Frontend
- **Framework**: React 19+ with TypeScript 5.9+
- **Build Tool**: Vite 7+
- **UI Components**: shadcn/ui (Radix UI + Tailwind)
- **Styling**: Tailwind CSS 4+
- **State Management**: TanStack Query (React Query) v5
- **Routing**: React Router v7
- **Charts**: Recharts 3.6+
- **Drag-and-Drop**: dnd-kit
- **Icons**: Lucide React
- **Date Handling**: date-fns 4+

### PWA
- **Plugin**: vite-plugin-pwa
- **Caching**: Workbox (cache-first assets, network-first API)
- **Features**: Offline support, installable, service worker with auto-update

## Project Structure

```
helf/
├── backend/
│   ├── app/
│   │   ├── api/              # FastAPI route handlers
│   │   │   ├── workouts.py
│   │   │   ├── exercises.py
│   │   │   ├── progression.py
│   │   │   ├── upcoming.py
│   │   │   ├── mobility.py
│   │   │   ├── body_comp.py
│   │   │   ├── food.py
│   │   │   ├── notes.py
│   │   │   ├── stacks.py
│   │   │   ├── android_app.py   # APK info + download (plan 0025)
│   │   │   └── watch_app.py     # watch app info + download (plan 0026)
│   │   ├── db/
│   │   │   └── models.py     # SQLAlchemy ORM models (tables)
│   │   │                     #   No BodyComposition — retired by plan 0010;
│   │   │                     #   measurements are Observation + Metric
│   │   ├── models/           # Pydantic request/response schemas
│   │   │   ├── workout.py
│   │   │   ├── exercise.py
│   │   │   ├── progression.py
│   │   │   ├── upcoming.py
│   │   │   ├── mobility.py
│   │   │   ├── body_composition.py
│   │   │   ├── food.py
│   │   │   ├── note.py
│   │   │   └── stack.py
│   │   ├── repositories/     # SQLAlchemy data access layer
│   │   │   ├── workout_repo.py
│   │   │   ├── exercise_repo.py
│   │   │   ├── upcoming_repo.py   # one queue (0019); is_mobility per row
│   │   │   ├── mobility_repo.py
│   │   │   ├── body_comp_repo.py
│   │   │   ├── food_repo.py
│   │   │   ├── note_repo.py
│   │   │   └── stack_repo.py
│   │   ├── services/         # Business logic
│   │   │   ├── progression_service.py
│   │   │   ├── mqtt_service.py   # retired ingest, kept as a fallback (0015)
│   │   │   ├── wendler_service.py
│   │   │   ├── mobility_service.py
│   │   │   └── liftoscript_service.py
│   │   ├── utils/            # Helper functions
│   │   │   ├── calculations.py   # 1RM estimation, moving averages
│   │   │   └── date_helpers.py   # Timezone, date parsing/formatting
│   │   ├── presets/          # Built-in workout programs
│   │   │   ├── wendler_531.liftoscript
│   │   │   └── stronglifts_5x5.liftoscript
│   │   ├── mcp/
│   │   │   └── qs_mcp.py     # Stdio MCP server (read-only by default)
│   │   ├── config.py         # Pydantic BaseSettings (env vars)
│   │   ├── database.py       # SQLAlchemy engine/session, pragmas, init_db
│   │   └── main.py           # FastAPI app, lifespan, CORS, SPA routing
│   ├── migrations/
│   │   ├── alembic/          # Alembic migration environment
│   │   │   ├── env.py        # Wired to app settings + Base.metadata
│   │   │   └── versions/     # Revision scripts
│   │   ├── tinydb_to_sqlite.py   # Legacy one-shot data import
│   │   └── import_mobility_pool.py   # One-shot Overview.md → exercises
│   ├── alembic.ini
│   ├── tests/                # 18 pytest test files
│   └── pyproject.toml
├── frontend/
│   ├── src/
│   │   ├── components/
│   │   │   ├── Navigation.tsx         # Desktop top nav + mobile bottom bar: Calendar, Progress, Nutrition, Catalog
│   │   │   ├── PageHeader.tsx         # Title row on every page: title, actions, Settings gear
│   │   │   ├── SectionTabs.tsx        # Sibling routes sharing one nav entry
│   │   │   ├── ProgressSectionTabs.tsx    # Body + Exercises + Sleep + Biomarkers
│   │   │   ├── NutritionSectionTabs.tsx   # Supplements + Food
│   │   │   ├── CatalogSectionTabs.tsx     # Upcoming + Library
│   │   │   ├── library/MovementsView.tsx  # The exercise catalog, first view of Library
│   │   │   ├── settings/              # Sections of the Settings page: WatchSettings,
│   │   │   │                          #   ScaleSettings, BodySpecSync, SeedPresets
│   │   │   ├── LiftoscriptEditor.tsx  # Script editor for workout programs
│   │   │   ├── PresetSelector.tsx     # Dropdown for built-in presets
│   │   │   ├── PWA/
│   │   │   │   ├── InstallPrompt.tsx  # Add to Home Screen prompt
│   │   │   │   └── AndroidAppPrompt.tsx # Offers the APK to Android browsers
│   │   │   └── ui/                    # shadcn/ui primitives
│   │   │       ├── button.tsx, card.tsx, input.tsx
│   │   │       ├── label.tsx, select.tsx, calendar.tsx
│   │   ├── hooks/            # Custom React Query hooks
│   │   │   ├── useWorkouts.ts         # CRUD, calendar, reorder, move/copy
│   │   │   ├── useExercises.ts        # CRUD, categories, seed
│   │   │   ├── useProgression.ts      # 1RM data, main lifts
│   │   │   ├── useBodyComposition.ts  # Measurements, trends, stats
│   │   │   ├── useUpcoming.ts         # Sessions, Liftoscript, presets
│   │   │   ├── useMobility.ts         # Last-session read-back, movement break
│   │   │   ├── useFood.ts             # Day, summary, catalog search, logging
│   │   │   ├── useStacks.ts           # Preset groups, one-tap logging
│   │   │   └── usePWA.ts             # Online status, install prompt
│   │   ├── lib/              # Plan 0036 covers the first three
│   │   │   ├── queryClient.ts         # React Query setup, failed-write notice
│   │   │   ├── queryPersistence.ts    # What is kept in IndexedDB, and what must not be
│   │   │   ├── tempIds.ts             # Ids for rows not saved yet
│   │   │   └── api.ts        # Axios instance + all API functions
│   │   ├── pages/
│   │   │   ├── Calendar.tsx           # Month view + streak
│   │   │   ├── WorkoutSession.tsx     # Day view, log exercises
│   │   │   ├── Progression.tsx        # 1RM charts (Progress > Exercises)
│   │   │   ├── Upcoming.tsx           # The one queue: program, agent sessions,
│   │   │   │                          #   movement break, last mobility session
│   │   │   ├── BodyComposition.tsx    # Trends + stats (Progress > Body)
│   │   │   ├── Biomarkers.tsx         # Bloodwork trends (Progress > Biomarkers)
│   │   │   ├── Food.tsx               # Daily log vs measured kcal target
│   │   │   ├── Supplements.tsx        # Stacks, logged in one tap, and the dose log
│   │   │   ├── Library.tsx            # Movements / Blocks / Programs (Catalog > Library)
│   │   │   └── Settings.tsx           # Watch, Scale, BodySpec, Data
│   │   ├── types/            # TypeScript type definitions
│   │   │   ├── workout.ts, exercise.ts
│   │   │   ├── progression.ts, upcoming.ts, mobility.ts
│   │   │   └── bodyComposition.ts
│   │   ├── App.tsx           # Router + QueryClient + layout
│   │   ├── main.tsx          # Entry point + SW registration
│   │   └── index.css         # Design system (CSS custom properties)
│   ├── public/               # PWA icons, static assets
│   ├── package.json
│   └── vite.config.ts        # Vite + PWA + proxy config
├── docs/
│   ├── plans/
│   │   ├── README.md         # ← START HERE: status of every plan, what's left
│   │   └── 000N-*.md         # One plan per change; carries its own record of
│   │                         #   what landed and what was wrong with it
│   └── decisions/            # ADRs — settled decisions and why
├── data/                     # Data storage (gitignored)
│   ├── helf.db               # Live copy of production. WAL on: back up with
│   │                         #   `scripts/backup-db.sh`, never `cp`
│   └── *.bak                 # Every backup ever taken. Never pruned — the
│                             #   whole history is ~3MB apiece and kept
├── watch/
│   └── sleep-log/            # UNA Watch app (C++, UNA SDK) that records sleep
│                             #   data for Helf to fetch — plan 0024. Built with
│                             #   the SDK toolchain, not by this repo's tooling;
│                             #   host tests: make -C watch/sleep-log/Tests
├── scripts/
│   ├── sign-apk.sh           # helf-apk service: signs the APK onto data/android/
│   ├── publish-watch-app.sh  # helf-watch-app service: puts the watch apps on data/watch-apps/
│   ├── watch-app-meta.py     # watch-build: checks the .uapp, writes watch-app.json
│   ├── backup-db.sh          # The only correct way to copy a live WAL database
│   └── pre-migration-backup.sh   # PreToolUse hook: backs up before alembic
│                             #   upgrade/downgrade/stamp, blocks if it can't
├── Dockerfile                # Multi-stage build (node:alpine + python:slim): web,
│                             #   backend, and the Android APK and its signer
├── docker-compose.yml
├── .env.example
└── LICENSE
```

## The data model, and the invariants that hold it together

**Read this before touching the schema.** The column lists are deliberately not
written down anywhere — they go stale and are then believed. What follows is the
*shape*, which does not.

### Two grains

**Training is flat.** A `workouts` row is one set tile; a session is the rows
sharing a `date`, ordered by `order`. Plan 0004 would make sessions a real
entity and is **deferred** — the MCP write path adapts a session-shaped tool
onto flat rows instead.

**A tile is planned or performed, and holds targets beside actuals** (plan
0018). Targets: `reps`, `weight`, `distance`, `work_seconds`,
`rest_seconds`, `rest_after_seconds`. Actuals: `completed_reps`,
`actual_work_seconds`, `actual_rest_seconds`, `actual_rest_after_seconds`,
`ended_early` — NULL until performed (`completed_at IS NOT NULL`). A planned
tile is **not work**: the calendar, progression history and `v_daily_summary`
count performed tiles only, and `exercises.last_used` moves at performance.
The rest after a set is a value **on that set**, rendered as a divider after
its tile — there are deliberately no rest rows. The day player executes
**timed** tiles from an immutable snapshot: the run starts at the first
incomplete timed tile and ends before the next incomplete *untimed* one
(completed tiles between are passed over), then the player closes — a lift is
ticked by hand, and Play picks up after it. It writes each tile's performance
(from the snapshot, as totals) before advancing; a stopped tile completes
with `ended_early` and the shortfall readable beside its targets. The tile's
edit form clears a Stop either way: **Count as full** (`POST /count-full`) or
**Reset to not done** (untick).

**Planned training is flat too — one queue, two authors.**
`upcoming_workouts` holds every prescribed set waiting to be copied onto a
date (Plan 0019). Liftoscript-generated sessions and the agent's mobility
prescriptions list together on `/upcoming`; what differs is metadata, not
behaviour — an agent session carries the `label` and `rationale` its
`mobility_plan` row holds, and a generated session has neither. Session
numbers are one sequence across both authors: a new agent session takes the
global max + 1, and the Liftoscript generator clears rows *and plans* before
renumbering from 1 (the page warns, naming the agent sessions, before that
confirm is offered).

**Whether a prescribed set is mobility work is a flag on the set**, the same
fact `workouts.is_mobility` records once logged: `upcoming_workouts.is_mobility`,
written per item by the agent (default true — its writer is the mobility
loop) and carried onto the logged set at transfer, where the day-view
checkbox can adjust it. Every workout's mobility element is exactly its
flagged sets. The `kind` column this replaced made every query name a
program; the flag makes that whole class of mistake impossible.

**A hand-built preset is an input method, not a record** (plan 0020).
`workout_preset` / `workout_preset_item` hold named lists of planned tiles —
the target columns of `workouts`, no actuals — built on the day editor and
applied to a date as ordinary planned rows. Nothing points back, so editing a
preset never rewrites a day; not audited, like the queue. Not the Liftoscript
presets, which are program templates for the queue.

**The library is all script: blocks and programs, yours and built-in** (plan
0022). A *block* is part of a day — your presets above, or a built-in file in
`app/presets/blocks/` (names in `library_service.BUILTIN_BLOCKS`, reserved). A
*program* is days and weeks — built-in `app/presets/*.liftoscript`, or yours in
`workout_program` (name, script, and the builder's JSON model when the builder
wrote it; a script-only update detaches the builder). A program pulls a block in
with a `[Block name]` line, expanded at generate time (built-in names first,
then yours), so editing a block changes future generates, never the queue.
Your blocks stay rows; `preset_to_script` is the lossless script view.

**Everything measured is tall.** An `observation` is one act of measuring — an
instant and an instrument — carrying `metric` rows whose names come from a fixed
vocabulary in `metric_def`. Adding a *quantity* is a row. Adding a *name* is a
migration, on purpose: the name carries the unit, so `vitamin_d_iu` cannot
quietly become mcg later.

### Units live in names

Pounds are canonical for body mass (ADR-0003) and **no row carries a unit
column**. `body_weight_lb`, `bone_mass_kg`. Two traps:

- `muscle_pct` is a **percentage** despite the API calling it `muscle_mass` — it
  correlates with body weight at r = −0.985, the signature of a fraction.
- `bone_mass_kg` is kilograms while its neighbours are pounds, because DEXA
  sub-masses are all kg (Plan 0008) and openScale reports kg. A pounds copy
  would put one quantity under two names.

### `doc_id` is an `observation.id`

Not a `body_composition.id` — that table is gone (Plan 0010), and the two
sequences disagreed on 77 of 150 rows, so treating one as the other deleted a
different measurement than the user asked for. The alias itself is TinyDB
legacy; FastAPI serialises by alias, so the JSON key is `doc_id`, never `id`.

### Three instruments write body composition, and they disagree

`observation.source` is `openscale`, `bodyspec` or `dexafit`. They measure the
same quantities with different instruments and **must never be averaged or
differenced across**. On 2026-03-10 the scale read 6.15 percentage points of
body fat above the DEXA scan taken hours later — that gap is the instruments,
not the body.

The read path is source-aware: `BodyCompositionStats.primary_source` names the
single series its deltas describe, and `/trends` returns a `sources` array
parallel to `dates` so a chart can keep them as separate marks. See
`docs/plans/0003-units-and-metrics.md` §4a.

### Intake, and supplements as foods

`food` carries macros per serving; `food_log` carries consumption events, and a
serving's numbers are **derived at read time** — so correcting a food corrects
every past entry. That is intended, and it is why `PUT /api/food/{id}` is a
deliberate act rather than something logging does implicitly.

A **supplement is a `food` row** with `kind = 'supplement'`, not a separate
table: whey is food by any definition at 120 kcal a scoop, and the boundary is
not somewhere a schema can put it. `stack` + `stack_item` are the grouping, with
`servings` on the membership so one product can be taken two ways.

**One table, two reads** (plan 0016). That storage argument is about storage,
and it was taken to settle presentation too, which it does not: a dose that
carries no meal, no macros and no calories has no business under breakfast.
Every read on the food side is now `kind='food'` — `/api/food/day`, the
`entries` count, and which days the summary considers logged — and supplements
are listed only on `/supplements`. The boundary the schema cannot draw is drawn
by hand instead: **anything carrying calories is logged as `kind='food'`**,
whey included.

The edge that leaves: a supplement *with* macros still counts toward the day's
totals while its entry sits on the other tab, because `v_daily_summary` sums
`food_log` without regard to kind and filtering it would hide a real calorie
entirely. The supplements log prints the kcal on any dose that has them.

**`food_log` carries no `stack_id`.** A log row records what was consumed; the
stack is only how it was entered. `taken_today` is derived — today's log holds a
distinct entry for every one of the stack's foods — so it holds whether the
button was tapped or the items entered by hand, and editing a stack cannot
rewrite the past.

**No two stacks may claim the same entry**, and that clause is load-bearing.
"Every food appears" is vacuously true for any stack whose foods are a *subset*
of another's, so logging Morning marked Evening taken as well — a dose that was
never swallowed, reporting adherence. An evening group being a shorter version
of the morning one is the ordinary case, not an edge case. Stacks are therefore
offered the day's log **most-specific-first** and consume the entries they
match; a stack that cannot be covered consumes nothing, so a half-matched
Morning does not eat the entries its Evening subset is entitled to. Two
consequences worth knowing:

- **The unit is entries, not servings.** A 2-serving item is satisfied by one
  hand-logged entry of 1 — hand-entered rows never carried the preset's counts,
  and requiring the arithmetic to line up would make "entered by hand" stop
  counting, which is the one thing the derivation exists to support.
- **Two identical doses are indistinguishable.** Logging Morning twice leaves
  spare entries and reads Evening as taken. The log does not say which dose was
  which, and matching on `consumed_at` groups instead would break hand entry,
  where rows arrive minutes apart.

`foods_missing_macros` counts **meals only**. A vitamin has no macros to be
missing and would otherwise flag every fully logged day forever.

### `v_daily_summary` is the cross-domain join

Volume, intake, macros, body weight, mood, notes and `kcal_target` on one day
spine. **`kcal_target` is measured, not assumed** — the last DEXA scan's
Katch-McArdle RMR on or before that day, times 1.4. NULL before the first scan,
deliberately: a target no measurement supports is worse than a blank.

Adding a column per tracked thing would rebuild the wide table Plan 0010 just
retired. `supplements_taken` is a count for that reason.

### Mobility is a property of the set, and the day is derived

`workouts.is_mobility` is one boolean per logged set. Not per movement, and not
per day.

**Not per movement**, because a mobility routine borrows movements that are
also lifting movements — a good morning is a loaded hinge in one session and a
loaded stretch in the next, and one exercise row cannot hold both answers. This
was `exercises.is_mobility` until plan 0013 and the flag was in the wrong
place: "the last day containing a mobility exercise" finds lifting days too, as
2026-06-25 does — a pigeon squat and a calf raise logged beside a Romanian
deadlift.

**Not per day**, because a mobility session run alongside lifting is one day
and two sessions. 2026-08-13 is two sets of rehab work opening a twelve-set
shoulder day. A **mobility day is derived**: the most recent date carrying any
flagged set, and the read path returns *those sets*, not the whole day. There
is no marker that can disagree with the rows.

**There is deliberately no day-level marker, and one is not to be added back**
(plan 0013 §6). Not a note, not a column, not a "session focus". The sets
already say which day it was; anything stored beside them can only agree and be
redundant or disagree and be wrong. The version that existed for eleven days
needed a retroactive backfill *and* a second writer, and shared its row with
the agent's rationale so unticking it destroyed the reasoning.

One thing to know when editing a set: the flag is **sticky unless explicitly
sent**. Every other field on `WorkoutUpdate` is a full replace, so a PUT
carrying only a comment would clear it — and adding feedback to a set after
running it is precisely what happens to a mobility set. Told apart by
`model_fields_set`, the way `ExerciseUpdate.rating` distinguishes omitted from
null.

The `note` kinds still exist and no longer assert anything: `mobility_plan`
carries the pending session's rationale, `mobility_session` carries a run
session's, dated to its day. Delete one and the session is still a mobility
session with no recorded reason — a gap in the record rather than a change to
what happened. That is the fix for the old marker, which shared a row with the
rationale so unticking a checkbox destroyed the reasoning.

The user's feedback is **only** in `workouts.comment` on the logged sets. There
is no per-session feedback field, so program-level remarks ("keep this to 7
movements max") arrive attached to whichever set was on screen (Plan 0012 §4).
The read tool returns every comment on the *mobility sets* it hands back — so a
program-level remark left on a lifting set that day is not in the result, which
is the price of returning the session rather than the day.

**That field is the user's alone, and the agent no longer writes to it.**
`write_next_mobility_session` refuses a per-set `comment`; the prescription's
cues, loads and reasoning all go in the session `rationale`, which is what the
user reads on the tab before running it. Prescribed cues used to travel onto
the logged row, and anything the user did not overwrite came back on the next
read looking like something they had said — on 2026-08-22 the lateral raise
returned "down from 25lb, your call — 15 is where it last moved cleanly", the
previous prescription's own words, still arguing for a weight the user had
overruled by loading 20. A non-empty comment on a mobility set now means
exactly one thing: the user wrote it.

The column itself stays and transfer still copies it — Liftoscript writes cues
there for lifting sessions (ADR-0005), and the change is to what the agent
sends, not to the shape.

### The journal is not the audit log

| | `note` / `document` | `audit_log` |
|---|---|---|
| Records | Observations about the world | Mutations to other tables |
| Written by | You and the agent | Database triggers |
| Lifecycle | Staging — *expected* to be restructured | **Immutable forever** |

Prose goes in `note`; raw payloads stay whole in `document.raw` behind a
`json_valid` check. A named scalar over time is neither — it has a shape
already and belongs in `metric`. The promotion pathway is
`docs/plans/0005-food-and-notes.md` §1a.

### Mutations are audited by triggers, and the log cannot be rewritten

`audit_log` records UPDATEs and DELETEs — plus INSERTs on `metric` and
`exercises`, where an insert can silently replace or invent something — for
`metric`, `food`, `food_log`, `note`, `workouts`, `exercises`, `stack` and
`stack_item`. It is populated **by database triggers, not by this application**:
there are two writers (ADR-0002) and application-level auditing would cover one
of them. `BEFORE UPDATE`/`BEFORE DELETE` triggers `RAISE(ABORT, 'audit_log is
append-only')`.

`actor` comes from the one-row `audit_actor` table, which defaults to `'app'`. A
second writer claims it with `BEGIN IMMEDIATE` **before** setting it and resets
it inside the same transaction; the write lock is what keeps the claim from
bleeding onto a concurrent writer's rows. A `TEMP` marker table cannot be used —
SQLite forbids triggers from reading `temp`, and an unqualified name binds to
`main` at compile time. See `docs/plans/0007-audit-log.md` §9.

## The agent reads this database over MCP, read-only by default

`backend/app/mcp/qs_mcp.py` is a stdio MCP server that opens `data/helf.db`
directly — a second process on the same file, not a second code path
(ADR-0002). It imports nothing from `app` except `config`, and even that is
deferred: a stdio server is launched with an arbitrary working directory, and
`Settings` reads a relative `.env` and creates `../data` on import.

```bash
cd backend && QS_DB_PATH=../data/helf.db .venv/bin/python -m app.mcp.qs_mcp
```

- **`QS_MCP_MODE` defaults to `read-only`**, and gating works by *not
  registering* the write tools. A tool that does not exist cannot be attempted
  or argued with; one that answers "not permitted" invites retries.
- **One tool is exempt.** `write_next_mobility_session` is registered in both
  modes (`ALWAYS_TOOLS`), because the mobility loop's whole value is the agent
  writing the next session. Read-only therefore means "the general-purpose
  write tools are absent", not "this process cannot write" — see Plan 0012 §5
  and the amendment on ADR-0004.
- **`query` always runs on a `mode=ro` connection**, in either mode. The
  privilege boundary is the connection, not the tool name (ADR-0004).
- Tool functions are plain functions; `build_server()` assembles the server.
  That is what makes the write path testable without an MCP client.
- Server instructions live in `docs/design/mcp-instructions.md` and are loaded
  at startup. Missing is fatal — an agent without them misreads this database
  confidently.
- Clients that drop the FastMCP `instructions` string (Hermes does) still get
  the protocol: the `mobility_protocol()` read tool returns the same file
  verbatim, and every mobility tool's docstring ends by pointing at it. The
  rules reach the agent where it acts, not only at startup.

## Architecture Layers

### Backend
1. **API routes** (`api/`): HTTP handling, request parsing, response formatting. No business logic.
2. **Services** (`services/`): Business logic, calculations, external integrations (MQTT).
3. **Repositories** (`repositories/`): SQLAlchemy queries. Auto-creates exercises/categories on reference.
4. **Pydantic models** (`models/`): Request/response validation. **Deliberately
   separate from the ORM models** — they are the HTTP contract, not the storage
   shape, and the two have diverged. The body-composition response has no table
   behind it; it is built from a view over the tall `metric` store, which is why
   dropping the old wide table changed nothing for the frontend. Repositories
   return **dicts**, never ORM instances, so sessions can close inside them.
5. **DB models** (`db/models.py`): SQLAlchemy table definitions. Every table
   carries a docstring saying what it is for and why it is shaped that way —
   the closest thing to a schema reference, kept honest by `alembic check`.
6. **MCP server** (`app/mcp/`): **not** one of these layers. A separate process
   on the same file, raw SQL, importing only `config` (ADR-0002).

Validation is duplicated on purpose. `meal` is a Pydantic `Literal` *and* a
SQLite `CHECK`; `food.brand` has a validator *and* `NOT NULL DEFAULT ''`. The
agent writes raw SQL and never passes through Pydantic, so the constraint is the
only rule both writers obey.

### Frontend
1. **Pages** (`pages/`): Route-level components with layout and data fetching.
2. **Hooks** (`hooks/`): React Query hooks wrapping API calls with optimistic updates.
3. **API client** (`lib/api.ts`): Axios instance with typed API function groups.
4. **Types** (`types/`): TypeScript interfaces matching backend Pydantic schemas.
5. **Components** (`components/`): Reusable UI components (shadcn/ui + custom).

## Development Setup

### Backend
```bash
cd backend
python -m venv .venv
source .venv/bin/activate
uv pip install -e ".[dev]"
python -m uvicorn app.main:app --reload --port 8000
```

API documentation available at:
- Swagger UI: http://localhost:8000/docs
- ReDoc: http://localhost:8000/redoc

### Frontend
```bash
cd frontend
npm install
npm run dev  # Runs on http://localhost:5173, proxies /api to :8000
```

### Full Stack Development
Run backend on port 8000 and frontend on port 5173. The frontend's Vite dev server proxies `/api` requests to the backend.

## Docker Deployment

### Quick Start
```bash
cp .env.example .env
# Edit .env to set HELF_DATA_PATH
docker-compose up -d
# App available at http://localhost:30171
```

### The Android app: built by the image, signed on the volume

The Dockerfile's `android-build` stage compiles the APK (plan 0025), and the
`helf-apk` compose service signs it onto the data volume on every `up`
(`scripts/sign-apk.sh`). The web image does not contain the APK, so `helf` and
`helf-mcp` never build the Android stages, and Helf serves whatever is in
`data/android/` at `/download/helf.apk`, reporting `available: false` until it
exists. There is no `depends_on` either way, on purpose: a signing failure can
never stop Helf starting. Gradle reruns only when a *native* input changes —
`capacitor.config.ts`, `frontend/android/`, the Capacitor packages — because the
UI is loaded from the server and the stage is fed a placeholder `dist` — or when
the toolchain moves.

**Nothing is pinned.** Base images are floating tags re-pulled on every build
(`build.pull: true`). The `android-versions` stage resolves the newest stable
cmdline-tools (checked against the SHA-1 in Google's SDK index), build-tools,
platform and AGP, and passes AGP and the SDK level to Gradle as
`-PhelfAgpVersion` / `-PhelfAndroidSdk`; `frontend/android/` names no version
and has no Gradle wrapper (the image's `gradle:latest` runs the build). So
`gradle` in `frontend/android/` needs both properties to configure. An upstream
release that breaks the build fails `helf-apk`'s image build, not Helf.

**The signing key is `data/android/signing.keystore`**, generated by the first
run and reused for ever. Android installs an update only over an app signed by
the same key, so it has to be one stable file, and a Docker build cannot write
to the host, which is why signing is a service and not a build step. There is
no setup. **It is never overwritten or deleted** — losing it means uninstalling
the app on the phone before a new build will install. Its password is fixed
(`android`) and protects nothing, since it sits beside the key; keep the file in
whatever off-box backup you keep. Install from the NAS build only: an APK signed
with any other key is a trap.

The exceptions to "nothing in `data/` is overwritten" are `android/helf.apk`
and `android/helf-apk.json`, and `watch-apps/` (below): derived artifacts,
replaced on each new build, via temp file and `mv`.

### The watch apps: built by the image, installed over Bluetooth

Every app under `watch/` (Sleep Log, plan 0024; Drinks, plan 0027) is built
by the Dockerfile's `watch-build` stage and copied to
`data/watch-apps/<Folder>/` by the one-shot `helf-watch-app` service, the same
shape as the APK and with no `depends_on` for the same reason.
`watch-versions` resolves the UNA SDK's `main` commit and the newest Arm GNU
Toolchain; the build runs each app's host tests, then checks each `.uapp`
carries its APP_ID and the autostart flag its CMakeLists asks for. Helf lists
them at `/api/app/watch`, serves `/download/watch/<Folder>/<File>.uapp`, and
Settings › Watch installs each (plan 0026).

**Every intact `.uapp` has whole-file CRC-32 `2144df1c`**: it ends with its
own CRC. So the watch's DIGEST cannot tell two builds apart; never use it to
decide a file is "already installed" (plan 0026 §9).

To add an app: a folder under `watch/` with `Software/App/<Name>-CMake/`
(`APP_FILE_NAME` is its folder on the watch), host tests in `Tests/Makefile`,
and a line in `WATCH_APP_ABOUT` in `components/settings/WatchSettings.tsx`. `watch/drinks/` is the GUI
template (LVGL), `watch/sleep-log/` the background one.

**Writing to the watch is scoped, by construction.** The sync's `FtsClient`
cannot send a write opcode. `FtsAppInstaller` (`frontend/src/lib/ftsInstall.ts`)
can, and only for `/Apps/<its folder>/*.uapp(.part)` and MKDIR of that folder;
never the app's recordings below it. RESET (`unaCommand.ts`) is the only Custom
Command Helf sends, only from the **Restart watch** button. Keep both that way:
widen a scope only in a plan.

### Environment Variables
| Variable | Default | Description |
|----------|---------|-------------|
| `HELF_DATA_PATH` | - | Host path for data volume mount |
| `DATA_DIR` | `/app/data` | Container path for SQLite database |
| `MQTT_ENABLED` | *(unset)* | Switches the retired MQTT ingest back on |
| `MQTT_BROKER_HOST` | `host.docker.internal` | MQTT broker hostname (only when enabled) |
| `MQTT_BROKER_PORT` | `1883` | MQTT broker port |
| `CORS_ORIGINS` | `*` | Allowed CORS origins |
| `PRODUCTION` | `true` | Production mode flag |
| `ANDROID_DIR` | `$DATA_DIR/android` | Where the APK and `helf-apk.json` are read from |

## API Endpoints

### Workouts (`/api/workouts`)
- `GET /` - List workouts (optional `?date=YYYY-MM-DD`, `?skip=`, `?limit=`)
- `GET /calendar?year=X&month=Y` - Calendar workout counts per day
- `GET /{id}` - Get single workout
- `POST /` - Create workout. Without `order`, the set goes directly below the
  day's bottom-most completed set (by position), shifting the sets under it
  down; with nothing completed it appends
- `PUT /{id}` - Update workout
- `DELETE /{id}` - Delete workout
- `PATCH /reorder` - Bulk reorder (drag-and-drop)
- `PATCH /{id}/complete` - Toggle workout completion
- `POST /date/{source_date}/move` - Move all workouts to different date
- `POST /date/{source_date}/copy` - Copy all workouts to different date
- `POST /{id}/count-full` - Clear an `ended_early`: a completed tile's actuals
  are re-derived from its targets and the flag drops; the completion stands.
  409 if the tile is not completed (reset-to-planned is `PATCH /complete`)
- `POST /{id}/perform` - Write one tile's performance, as measured by the day
  player (plan 0018). Empty body = natural completion: the server derives the
  full actuals from the targets *as totals* (`work_seconds × reps`; the
  per-rep rest runs `reps − 1` times). Explicit values win per field — the
  player's snapshot is immutable, so a tile edited mid-run is written as it
  was at Play. `ended_early: true` + measured values = a Stop. The server
  assigns `completed_at` **and the date** (work is logged the day it is
  performed), bumps the exercise's usage, and is **idempotent**: a performed
  tile answers unchanged, so a lost response's retry double-counts nothing
- `PATCH /{id}/rest-after` - Record the rest divider that ran after a tile,
  on that tile (whole or partial). 409 when the tile was not performed — a
  Stop during the divider must not complete the next tile
- `PATCH /date/{date}/mobility` - Flag every set on a day as mobility work, or
  clear every one. A bulk edit of the per-set flag, **not** a day-level marker
  (plan 0013 §6): nothing is stored about the day, and a day whose sets
  disagree stays valid. Idempotent — `changed` counts rows actually written and
  is 0 when the day is already in that state, because every UPDATE fires an
  audit trigger and `audit_log` cannot be tidied afterwards. 404 on a day with
  nothing logged

### Exercises (`/api/exercises`)
- `GET /` - List all exercises
- `GET /recent?limit=N` - Recently used exercises
- `GET /{name}` - Get exercise by name
- `POST /` - Create exercise
- `PUT /{id}` - Update exercise. Omitting a key leaves it alone; sending
  `rating: null` *clears* the rating — the two are told apart by
  `model_fields_set`, not by value
- `DELETE /{id}` - Delete exercise
- `POST /seed` - Generate preset exercises (16 across 6 categories)
- `GET /categories/` - List categories
- `GET /categories/{name}` - Get category by name
- `GET /categories/{name}/exercises` - Exercises in category
- `POST /categories/` - Create category
- `GET /movement-breaks` - **The movement break pool**: movements with
  `movement_break_enabled`, and their timing defaults. Registered above
  `/{exercise_name}`, which would otherwise match "movement-breaks" and 404.
  A dedicated read rather than a filter over `GET /` because the catalog
  carries every movement's `form` and `application`, and the shuffle runs on
  a phone in an office (plan 0017 §2)

### Progression (`/api/progression`)
- `GET /` - Main lifts progression (Bench, Squat, Deadlift)
- `GET /{exercise}` - Single exercise progression with 1RM estimates
- `GET /exercises/list` - Available exercises for dropdown

### Upcoming Workouts (`/api/upcoming`)
- `GET /` - The whole queue, **grouped by session**: each with its items, and
  the `label`/`rationale`/`generated_at` its `mobility_plan` row holds when it
  has one. Every item carries `is_mobility`. A plan whose rows are gone is
  omitted
- `GET /session/{session}` - Get workouts for a specific session
- `POST /` - Create single upcoming workout
- `POST /bulk` - Create multiple upcoming workouts
- `DELETE /session/{session}` - Delete a session: its rows **and its plan**,
  so a label cannot attach to a later session reusing the number
- `POST /session/{session}/transfer` - Transfer a session onto a date, any
  author: rows append after the day's existing work, each row's `is_mobility`
  lands on the logged set, and a session with a plan has its rationale
  promoted into the dated `mobility_session` note (and the plan deleted).
  Response carries `label` when there was one
- `GET /wendler/maxes` - Current estimated 1RM for main lifts
- `POST /liftoscript/generate` - Parse Liftoscript and generate workout
  sessions. **Clears the whole queue first** — rows and plans alike
  (9c4e7b21f806); the page warns, naming the agent-written sessions, before
  the confirm is offered. 400 before clearing anything if the script needs a
  field group an existing exercise has off (plan 0021). With
  `remaining_only: true` (the editor's **Update remaining**) it clears nothing
  else: of the last generated program's sessions, only the ones still queued
  are replaced, at the same numbers, so sessions already run stay run and
  `lp()` carries on from its cycle. The agent's sessions are kept, moved past
  the program if it now needs their number. **Refused (400) if the days per
  cycle differ from the last program** — a session's number is its place in
  the program, and a new shape is a new program, which is what plain generate
  is for; also 400 if nothing was generated or every session has been run
- `GET /presets` - List available workout presets
- `GET /presets/{name}` - Get preset script content
- `GET /liftoscript/last` - The script and `num_cycles` of the last **successful** generate, or null. Each one is kept as a `document` (`kind = 'liftoscript_program'`), so earlier programs stay readable; the editor reopens on the latest

### Body Composition (`/api/body-composition`)
- `GET /` - List measurements (optional date range filter)
- `GET /latest` - Most recent measurement
- `GET /stats` - Summary statistics
- `GET /trends?days=N` - Trend data for charts (1-365 days)
- `POST /` - Create measurement by hand. Writes `source='manual'` and has no
  field to override it — the scale drain is a **different** endpoint for that
  reason
- `POST /sync/scale` - Drain the scale's onboard memory. Takes the whole
  replay as a batch, fixes `source='openscale'` at the route, and reports
  `imported`/`skipped`; a high `skipped` is the normal case, since the scale
  replays everything it holds
- `DELETE /{id}` - Delete measurement

### Food (`/api/food`)
- `GET /day?date=` - One day's totals *and* entries, read together. **Meals
  only** — supplements share the table but not this page (plan 0016), and
  `totals.entries` counts meals for the same reason
- `GET /log?date=&kind=` - The whole log for a day; `kind` narrows it to one of
  the two. Unfiltered it returns both, because it is the log for a date
- `GET /log/recent?kind=&limit=` - Entries across days, newest first. The
  supplements page's log. Deliberately not date-scoped: a dose filed against
  the wrong day is invisible to any per-day view
- `GET /log/summary?start&end` - Daily kcal + macro totals (days with nothing logged are absent, not zero; a day of supplements alone is not a logged day)
- `POST /log` - Log a consumption event (by `food_id`, or name a food to create it)
- `DELETE /log/{id}`
- `GET /?q=&kind=` - Search the catalog; `kind` is `food` or `supplement`
- `GET /{id}/usage` - How much history an edit would rewrite: entry count, date span, and the stacks using it
- `POST /` - Create a food
- `GET /{id}` / `PUT /{id}` - Read / edit macros (**retroactive** — rewrites every past entry). 409 if the new `(name, brand)` is taken

### Stacks (`/api/stacks`)
- `GET /` - All stacks, each with `taken_today` and `last_taken`
- `POST /` - Create a stack; items naming an unknown food create it
- `GET /{id}` / `PUT /{id}` / `DELETE /{id}` - `items` on PUT **replaces** the membership
- `POST /{id}/log` - Write one `food_log` row per item, at one instant

### Presets (`/api/presets`)
Hand-built workouts (plan 0020) — not `/api/upcoming/presets`, the Liftoscript
templates.
- `GET /` - Every preset with its tiles, by name
- `POST /` - Create an empty preset; no name → "New preset", numbered if taken
- `GET /{id}` / `PUT /{id}` (rename) / `DELETE /{id}` (tiles cascade; days it
  was applied to are untouched)
- `POST /{id}/items` - Add a tile (appends); the exercise's field
  configuration nulls disabled groups, as on a workout create
- `PUT /items/{item_id}` / `DELETE /items/{item_id}`
- `PATCH /{id}/reorder` - `item_ids` in order; another preset's ids are ignored
- `POST /{id}/apply` - Copy the tiles onto `date` as **planned** rows after the
  day's own; 422 for an empty preset
- `GET /{id}/script` - The block as script: what `[Its name]` puts into a
  program (plan 0022). A name a built-in block uses is refused (409)

### Programs (`/api/programs`)
Programs of yours, as script (plan 0022).
- `GET /` / `POST /` (`name`, `script`, optional `builder`) / `GET /{id}` /
  `DELETE /{id}`
- `PUT /{id}` - any of `name`, `script`, `builder`. `script` **without**
  `builder` is a hand edit and sets `builder` to null; send both to keep them

### Library (`/api/library`)
- `GET /` - `blocks` and `programs`, each entry `source: mine | builtin`
- `GET /blocks/builtin/{key}` - a built-in block's script
- `POST /blocks/builtin/{key}/duplicate` - a built-in block as a block of
  yours ("Name (mine)", numbered if taken), editable set by set
- `POST /check` - parse a script, blocks and all, without touching the queue:
  `{sets, sessions, mobility_sets}` or a 400 naming the problem

### Mobility (`/api/mobility`)
The queue half of mobility moved to `/api/upcoming` (plan 0019) — pending
sessions are listed, transferred and discarded there. What stays here is what
is genuinely mobility's:
- `GET /last-session` - The last mobility session that reached the calendar:
  its flagged sets with targets beside actuals, every comment on them, and the
  rationale the plan's note promoted at transfer (null for a hand-flagged
  day). `null` when nothing has ever been flagged
- `POST /suggest` - Insert a **suggested, incomplete movement break tile** on a
  date: `{date?}`, today when omitted. The server shuffles from
  `movement_break_enabled` (three candidates, least recently used), applies the
  movement's own defaults, and appends an ordinary planned tile with
  `is_mobility` set — editable and deletable like any other, and not logged as
  performed until played. Replaced the old finished-run writer (plan 0018);
  404 when the pool is empty
- `POST /pending` - Write one pending session under `label`, creating it or
  replacing *that* session: `{label, rationale, items: [{exercise, sets=1,
  reps?, weight_lb?, category?, mobility=true}]}`. The same contract as the MCP
  tool `write_next_mobility_session` — upsert the plan by label, replace that
  session's rows, one row per set, exercises matched case-insensitively, one
  transaction. Unknown keys are a 422 (`weight` for `weight_lb` would otherwise
  drop every load), and so is a per-set `comment`, which belongs in `rationale`.
  Audited as `'agent'`, like the MCP tool: only the agent writes sessions

This used to say there was deliberately no create endpoint, because the session
is the agent's to write and MCP is how it writes. **MCP is still the primary
path**, and `POST /pending` is not a form for typing a routine in. It was added
(2026-09-25) because the MCP server opens `data/helf.db` from whatever process
the agent runs as: when the agent's uid could not write the database file
(uid 3000 against a tree owned by 568), the write was blocked outright, and the
loop stopped at the one step that matters. The endpoint writes through the app
process, which always owns the database, so a filesystem permission mismatch
cannot block it.

There is still **no endpoint for marking a session**. Which sets were mobility
work is a field on the set, written through the normal workout routes
(`PUT /api/workouts/{id}` with `is_mobility`). A day carrying any flagged set
*is* a mobility day — there is nothing separate to assert (plan 0013).

### Watch (`/api/watch`)

A verified mirror of files read off the UNA Watch over Bluetooth — plan 0023.
No database rows; files land in `data/una/`.

- `GET /files` — the manifest: every watch path held, with size, raw mtime
  (a decimal string, compared verbatim) and CRC-32. The phone diffs its
  LISTDIR against this, so it keeps no state of its own.
- `PUT /files?path=/abs/watch/path` — raw bytes, with `X-Watch-Size`,
  `X-Watch-Mtime` and `X-Watch-Crc32` (8 hex digits). Refused with 422 if
  the bytes do not match. Returns `stored`, `touched` (same bytes, new mtime)
  or `unchanged`. Changed content is kept beside the original, never over it.

### Notes (`/api/notes`)
- `GET /?kind=&start=&end=` - Notes, most recent first
- `GET /kinds` - Counts and date spans per kind, across notes and documents
- `POST /` - Write a note
- `GET /{id}` / `DELETE /{id}`

### Android app
- `GET /api/app/android` - `available`, plus version, size, SHA-256 and build
  time of the APK on the data volume. `available: false` with nulls when there is
  none (a dev checkout): absence is an answer, not a 404
- `GET /download/helf.apk` - The APK, as an attachment; 404 without one.
  Deliberately **not** under `/api/`: the service worker caches `/api/`
  NetworkFirst and would store a 4.6 MB file, and `vite.config.ts` denies
  `/download/` the navigation fallback so the link is not answered with
  `index.html`

### System
- `GET /api/health` - Health check
- `GET /api/mqtt/status` - Reports `enabled` **and** `connected`. They are
  separate because a retired ingest and a dead broker used to give the same
  answer
- `POST /api/mqtt/reconnect` - 409 when ingest is disabled, rather than a 200
  that reconnects nothing

## Frontend Routes

| Path | Page | Description |
|---|---|---|
| `/` | Calendar | Month view with workout count indicators + streak |
| `/day/:date` | WorkoutSession | Log exercises, drag-reorder, mark complete, flag sets as mobility work, suggest a movement break, and **Play** the timed sets (from the first incomplete one up to the next untimed set) through the day player |
| `/progress` | — | Redirects to `/progress/body` |
| `/progress/body` | BodyComposition | Trends, stats, the last-reading tile (links to Settings › Scale while unpaired) and the measurement log — tab 1 of the Progress section (plan 0028) |
| `/progress/exercises` | Progression | Main lifts (Bench/Squat/Deadlift) 1RM charts — tab 2 of the Progress section |
| `/progress/exercises/:exercise` | Progression | Single exercise 1RM chart |
| `/timer` | — | Redirects to today's day view; the standalone timer is retired (plan 0018) |
| `/food` | Food | Daily log, intake against `kcal_target` — tab 2 of the Nutrition section |
| `/supplements` | Supplements | Preset groups logged in one tap, plus every dose logged — tab 1 of the Nutrition section (the default) |
| `/upcoming` | Upcoming | The one queue: generated program sessions and the agent's labelled mobility sessions in one list, Liftoscript editor, last mobility session (plan 0019) — tab 1 of the Catalog section |
| `/library` | — | Redirects to `/library/movements` |
| `/library/movements` | Library (`MovementsView`) | Browse/manage the exercise catalog by category — tab 2 of the Catalog section, first of Library's Movements · Blocks · Programs switch |
| `/library/blocks` | Library | Blocks, yours and built-in (plan 0022) |
| `/library/programs` | Library | Programs, yours and built-in (plan 0022) |
| `/library/programs/:id` | ProgramEditor | A program of yours: the builder (weeks; days of blocks, 5/3/1 lifts, lines; live check) when the builder wrote it, the script editor otherwise |
| `/library/programs/builtin/:key`, `/library/blocks/:key` | LibraryItemView | A built-in program or block, read-only: its script, Duplicate to edit, Use in Upcoming |
| `/presets/:id` | PresetEditor | One block of yours on the day editor (`DayEditor` fed a preset tile source): rename, add/edit/reorder tiles, Script view, apply to a day, delete. Lights the Catalog nav item and the Library tab |
| `/settings` | Settings | The gear in every page header. Sections Watch (pairing, sync, watch apps), Scale (pairing, Read scale, Auto-sync row reserved for plan 0029), BodySpec, Data (Seed presets); `/settings#scale` etc. scroll to a section. Lights no nav item |

Redirects kept for bookmarks and home-screen shortcuts (plan 0028): `/body-composition` → `/progress/body`, `/progression[/:exercise]` → `/progress/exercises[/:exercise]`, `/exercises` → `/library/movements`, `/watch` → `/settings#watch`, `/presets` → `/library/blocks`, `/mobility` → `/upcoming`.

## Key Features

### Workout Tracking
- Calendar view with workout count indicators and training streak
- Exercise logging with category-based organization
- Set tracking: weight, reps (an **integer** — no AMRAP notation in the data
  model, ADR-0005; `5+` is Liftoscript source only and resolves to a comment)
- Optional fields: distance, time, comments
- Drag-to-reorder exercises within sessions (dnd-kit)
- Move/copy all workouts between dates
- Toggle completion status per exercise

### Progression Tracking
- 1RM estimation formula: `(0.033 x reps x weight) + weight`
- Interactive charts with Recharts
- Configurable moving averages
- Future projections from upcoming workouts
- Main lifts quick access (Bench, Squat, Deadlift)

### Workout Planning (Liftoscript)
- Session-based upcoming workout management
- Custom Liftoscript scripting language for defining programs
- Built-in programs (the program editor's dropdown; `app/presets/*.liftoscript`, still "presets" in the API and code): Wendler 5/3/1, StrongLifts 5x5, Cutting Rotation, 5/3/1 Core Stability (press/deadlift/bench/squat, each day framed by dynamic stretching, a two-movement core block, accessories, foam rolling and static stretching — those three stretching/rolling blocks marked `~`; its 1RM lines are training maxes). `tests/test_builtin_programs.py` parses every one
- Percentage-based weights (% of 1RM)
- Linear progression: `progress: lp(5lb)`
- Timing and distance after `NxM` (plan 0021): work per rep `10s`/`2min`/`1:30`, `rest 5s` between reps, `after 30s` after the set, distance `400m`/`5km`/`1mi`/`100yd` (`m` is metres; minutes are `min` or `m:ss`). Carried on the queue and onto the day at transfer. `~` in a spec flags its sets as mobility work (`is_mobility`), per spec, and transfer carries the flag. **Strict**: anything else on a set line, a non-blank line that is not a set / `##` header / comment, a missing `/`, or a name containing `/` is a parse error naming it (400 from generate, queue untouched); RPE `@8` is refused, not dropped Generate refuses a program needing Time/Distance on an existing exercise that has the group off; exercises it creates get the groups switched on
- Multi-cycle generation
- One-click transfer to historical data
- The editor reopens on the last generated program (kept server-side, so it follows you across devices); a failed generate never replaces it

### The library: programs and blocks
- One list of programs and blocks, yours and built-in (plan 0022). Built-ins are
  read-only — Duplicate to edit. A program uses a block with `[Block name]`;
  Upcoming's Program dropdown lists built-in and saved programs, and Save as
  program keeps what is in the editor
- The program builder writes script from weeks and days of blocks, 5/3/1 wave
  lifts (training max per lift; the wave repeats every four weeks) and plain
  lines; Edit as script detaches it. Built-in programs can be built from
  built-in blocks — 5/3/1 Core Stability is
- Script syntax gained `[Block]` includes (errors say "Line N of block 'X'",
  self-inclusion refused) and `"quoted comments"` (they land on the sets)

### Hand-built presets (blocks)
- A workout built once on the day editor and applied to any day as planned
  sets (plan 0020)
- The day editor is `DayEditor`, shared by `/day/:date` and `/presets/:id`
  through a tile source (`hooks/useTileSource.ts`); day-only controls —
  completion, Play, Move, Copy, Mark all mobility, Movement break — render only
  for a day

### Food and intake
- Catalog with macros per serving; log with servings, meal and time
- Running daily totals against `kcal_target`, which comes from the last DEXA
  scan's measured resting rate rather than a formula
- Days with nothing logged are absent from the summary, not zero — an unlogged
  day and a fasted day are different facts
- Supplements are **not** listed here — separate page, separate read (plan 0016)
- Lives at `/food`, tab 2 of the Nutrition section

### Supplements and stacks
- Named groups logged in one tap: "morning" is omega ×2, vitamin D ×1,
  CholestOff ×2
- A product can sit in several groups at different servings
- Adherence shows as "taken today", derived from the log rather than from the
  button
- **Recent doses** at the bottom of the page: every dose across days, newest
  first, with a two-tap delete — the counterpart of the body page's measurement
  log, and not date-scoped for the same reason
- **Nothing appears on the Food tab.** The two pages are separate reads over
  one table (plan 0016); log anything with calories as a food
- Lives at `/supplements`, tab 1 of the Nutrition section

*Why supplements are `food` rows and why the log has no `stack_id`: see the data
model section above.*

### Mobility
- **Rolling routines**, each adjusted a session at a time from the last
  session's feedback — not programs generated in advance and then followed
- **Several can be pending at once**, one per `label` ("Low back",
  "Shoulder"), because rehabbing two areas means two prescriptions alive on
  different schedules. The label is the agent's addressing key: a new one adds
  a session, an existing one replaces *that* session and cannot touch the
  others. The user picks which to run from `/upcoming`, where they list beside
  the generated program with their labels and rationales (plan 0019)
- The agent drives it over MCP: `read_latest_mobility_session(date=…)` returns
  a mobility session's sets and every comment on them — the most recent day
  with flagged sets, or a day you name — and
  `write_next_mobility_session(label, …)` writes one pending session and
  records why
- **Which sets it reads is the per-set toggle** on `/day/:date`, beside the
  completion tick, with a **Mark all mobility** button in the day's header for
  the common case where the whole day was one. The button writes the same
  per-set flag N times in one request; it stores nothing about the day. Transfer sets it for a prescribed session; tapping it by
  hand is how a session that never went through the planner becomes the one the
  next prescription is written from. The last day with any flagged set is that
  session, and only its flagged sets are returned
- The philosophy is **loaded stretching** — strengthen through full range rather
  than holding static stretches
- **The standing program rules are the user's, and `docs/design/mcp-instructions.md`
  is the only place they are written down.** How many movements a routine may
  hold, what is programmed first, where static stretches sit relative to their
  loaded movement — that file is loaded verbatim into the agent's context at
  startup, so a copy here is a copy that changes without it. Do not restate
  them in this file; read them there
- There is no movement pool table and no flag on the exercise. Each movement
  carries **two** fields: `form` (how to perform it — reference material) and
  `application` (symptom → likely cause → what to change). The second is what
  turns a comment into a programming decision, and it is separate from `form`
  so that the agent recording what a session taught it cannot damage how the
  movement is performed — with one blob it had to re-emit the setup
  instructions from memory on every write

### Movement break — equipment-free, timed, between tasks

One movement, held or repeated for a timed interval, done in the office with no
equipment. Since plan 0018 it is a **suggestion, not a finished run**: the
shuffle inserts an ordinary planned set tile onto the day holding the
movement's defaults, and the day player performs it like anything else.

Plan 0017 built this under the codename **popcorn**; `c8e1f4a7b293` renamed the
column (`popcorn_seconds` → `movement_break_seconds`), and `a3f9c21d7e48`
replaced it with `movement_break_enabled` plus the ordinary time defaults —
membership and the bout are no longer one nullable number. Audit rows written
before those revisions still carry the old keys — `audit_log` is append-only,
so read them as one field.

- **The pool is `exercises.movement_break_enabled`**. It is a fact about the
  movement's setup — it needs no equipment — in the same family as `form`, and
  **not** the mobility flag plan 0013 removed: a pushup is in the pool and is
  still a lift. The agent keeps prescribing from `form` and `application`
  exactly as before — the pool exists because a shuffle button has no
  judgement to make.
- **The shuffle draws three candidates and takes the least recently used**,
  server-side, in `POST /api/mobility/suggest`. `exercises.last_used` moves at
  **performance** (plan 0018), so an unplayed suggestion cannot make a
  movement look done.
- **The suggestion counts as nothing until played**: not the calendar, not
  `v_daily_summary`, not the use count. The old writer created one completed
  row per interval; those rows remain as historical sets and cannot be
  faithfully regrouped (they lack rest and round structure — plan 0018 §2).
- Entered from the **Movement break button on the day view** (suggests onto
  the displayed date). It disables while the write is in flight — a double
  tap must not insert two tiles. (`/upcoming` had a card for it too; it was
  removed as redundant with the day view.)
- The movements themselves are seeded by
  `backend/migrations/seed_movement_break_pool.py`, **run by hand, not by the
  migration** — the migration carries only the columns, the CHECKs and the
  rebuilt audit triggers.
- `rating` on those movements is **enjoyment**, not value. It protects
  adherence; how much a movement is worth lives in `application`, and the
  divergence between the two is the useful signal
- Movement `form` text was imported from an Obsidian vault by
  `backend/migrations/import_mobility_pool.py` (one-shot, and it predates
  plan 0013 — see the header note in that file)

### Body Composition
- **Read straight from the scale in the browser** over Web Bluetooth (plan
  0015): the BF720 speaks the Bluetooth SIG Body Composition Service, so no
  phone, no openScale, no broker. One tap drains its 30-reading memory;
  duplicates are refused by `UNIQUE (observed_at, source)` rather than tracked
  client-side
- **The measurements are SIG; the access is not.** Listing the scale's users
  and asking it for stored readings both live on Beurer's vendor service
  `0xFFFF`, and without the write to `0x0006` a connected client only ever sees
  a weighing taken while it is connected — which reads exactly like a scale
  with no history. See plan 0015 §12
- **Helf uses P01 and only P01, and never provisions a user.** One person, one
  slot. A refused consent makes the scale print its own code on its display and
  then errors; it does **not** fall through to registering a new slot, which is
  what silently consumed slots 2 and 3 and made an empty history look like a
  hardware limitation
- **A drain gets what has not been delivered yet, not the whole ring.** The
  scale marks a reading handed-over and does not send it again, so a re-drain
  with no weighing in between is empty and `skipped` is 0 on almost every
  drain. The `UNIQUE (observed_at, source)` constraint stays as a safety net,
  not as the usual path — plan 0015 §13
- **A drain has two connect paths and the *user* picks between them.** An
  awake BF720 is dialled silently from `getDevices()` in one 5s attempt; a
  sleeping one advertises its real address and refuses connections on it, so
  only the active scan behind `requestDevice()` wakes it. `connect(pick)` never
  falls back on its own — user activation expires in ~5s, long before the quiet
  attempt has failed — so the fallback is a second tap: `ScaleAsleepError`
  turns the button into **Wake scale**. Plan 0015 §14 records the three wrong
  theories this replaced
- **P01's profile comes from the scale, not from a form.** Height, date of
  birth and sex are read out of the vendor user list and written into the UDS
  slot; the pairing form asks only for the consent code. A hand-kept second
  copy is free to disagree with the P01 being stepped on, and the only symptom
  would be body fat computed against the wrong height
- MQTT ingest (openScale-sync format) is **retired but not deleted** — it is
  the fallback for a scale the browser cannot read, since the decoder handles
  the SIG profile only while openScale drives around a hundred scales. Set
  `MQTT_ENABLED=true`
- BodySpec DEXA import — paste a token, used for one request and stored nowhere
- Weight, body fat %, muscle %, water %, plus DEXA masses and a computed RMR
- Trends with configurable periods; the scale is a line, DEXA is unjoined points
- Stats name the instrument their deltas describe
- Manual entry support

### Exercise Management
- Browse exercises by category
- Seed database with 16 preset exercises across 6 categories
- Track usage count and last-used date
- CRUD for exercises and categories
- **`rating`** (1–5, NULL is *unrated*) is a judgement about the movement, kept
  on the exercise rather than copied onto its sets, so re-rating rewrites no
  history. Edited inline on `/library/movements`, and audited — which is why the
  migrations that added and later reshaped it rebuilt the `exercises` triggers.
- **`form` and `application`** are the two halves of what used to be one
  `notes` blob (`e2b9c4d17a05`). Form is how to perform the movement;
  application is symptom → likely cause → what to change. Different authors,
  different lifetimes: the user writes form once, the agent supersedes
  application as it learns. Both are edited on `/library/movements` and both are
  audited.
- There is **no mobility flag on an exercise** (plan 0013). Whether a movement
  is mobility work depends on the objective that day, so it lives on the set;
  `rating` stays here precisely because it is an opinion about the movement and
  not about one performance of it.
- **Field configuration** (plan 0018): four independently enabled groups —
  Reps, Weight, Distance, Time — each with nullable defaults, plus
  `movement_break_enabled` for the pool. Enabled with a NULL default offers
  the input blank on new tiles; disabled offers nothing. The defaults are
  *snapshots*: they apply at tile creation and editing the exercise never
  rewrites a tile or history, and a disabled group keeps its defaults so
  re-enabling restores them. Weight is **total pounds** — for a Farmer Carry,
  across both hands. Time is one group because work, per-rep rest and
  rest-after-set are all timing configuration.
- **`movement_break_enabled`** is the one thing here that looks like a mobility
  flag and is not one (plan 0017). It says only that the movement needs no
  equipment — a property of its setup, in the same family as `form` — *not* a
  judgement that it suits an objective, which is still made from `form` and
  `application`. A pushup is in the pool and is still a lift. Toggled inline
  on `/library/movements`. The pool exists because a shuffle button has no judgement
  to make.

### PWA Features
- Offline support with service worker (Workbox)
- Installable on mobile/desktop
- Auto-update with user prompt
- Cache-first for assets, network-first for API
- Online/offline status indicator

## Design System

The app follows a dark-first design philosophy with an orange accent.

> **Tailwind is v4, and `index.css` must start with `@import "tailwindcss"`.**
> It previously used the v3 `@tailwind base/components/utilities` directives,
> which v4 accepts and half-honours: plain utilities are still emitted, but the
> theme never loads, so **no variant generates any CSS** — no `md:`, no `lg:`,
> no `hover:`, no `disabled:`, no `focus:`. The built stylesheet had zero of
> them. Consequence: `nav-desktop` is `hidden md:block`, so the desktop nav had
> never rendered at any width, and the mobile bottom bar showed on desktop.
> `@config "../tailwind.config.js"` keeps the v3 config (the shadcn colour
> tokens) loaded. Do not "modernise" this back.

> **The design-system tokens and the shadcn tokens share a namespace, and they
> are different kinds of value.** The design system stores real colours
> (`--border: #2a2a2d`); shadcn stores bare HSL triplets meant to be wrapped
> (`hsl(var(--border-tw))`). Declaring the same name in both blocks means the
> later one wins and every `var(--border)` in the app receives `0 0% 16%` —
> which is not a colour, so `1px solid var(--border)` is dropped as invalid.
> That is what happened: **no border rendered anywhere in the app**, in 42
> places, until 2026-08-11. Shadcn-side names are therefore suffixed `-tw`
> (`--accent-tw`, `--border-tw`) and only Tailwind's config may consume them.
> A missing border is silent — nothing errors and the layout does not move — so
> the check is visual: if a dashed empty-state card has no dash, look here.

### Colors (CSS Variables in `frontend/src/index.css`)
- Backgrounds: `--bg-base` (#09090b), `--bg-primary`, `--bg-secondary`, `--bg-tertiary`, `--bg-hover`, `--bg-active`
- Text: `--text-primary` (#fafafa), `--text-secondary` (#a1a1a6), `--text-muted` (#85858b, about 4.9:1 on the card surface)
- Accent: `--accent` (#f97316 orange), `--accent-hover`, `--accent-muted`, `--accent-subtle`, `--focus-ring` (the keyboard focus ring; it replaced `--accent-glow`, and nothing glows)
- Semantic: `--success` (#22c55e), `--warning` (#eab308), `--error` (#ef4444), `--info` (#3b82f6)
- Chart palette: `--chart-1` (#f97316) through `--chart-5` (#eab308)

### Conventions after the polish pass (plan 0030)

- **One accent per chrome.** The current nav item and the current section tab are a
  raised surface (`--bg-tertiary`) with a hairline; only the nav icon is orange. The
  Library segmented control is an underline in the text colour. Filled orange is for
  the primary action and the slider thumb. No glows, no hue gradients, nothing pulses
  unless it marks something live (the watch's "looking for files" bar).
- **Hover is a surface or colour step**, never a lift: no `translateY`, no
  shadow on hover. Shadows are for floating things only.
- **Controls are 36-40px** (`.btn-*` 40, `size="sm"` and `.btn-ghost` 36, inputs and
  `.icon-btn` 40). Radii: controls `--radius-sm`/`-md` (8/10), cards 16, panels 20.
  Weights are 400 and 500; `font-weight: 600` is not used. No uppercase, no italics,
  no trailing periods on labels.
- **Signature:** a measurement is mono tabular figures with the unit small and muted
  after it (`.stat-card__unit`).
- **Width.** Pages use the whole width up to 1600px and reflow into columns
  (`.chart-grid`, `.session-grid`, `.category-grid`, `.library-list`,
  `.settings-columns`, `.calendar-layout`, `.supp-grid`). `page__content--narrow`
  (900px) is only for editors and the day view. The new rules sit at the end of
  `index.css`, unlayered, so they beat Tailwind's `hidden md:block` / `md:hidden`.
- **Landscape phones** (`orientation: landscape` and `max-height: 500px`) get a 72px
  left rail instead of either bar, a compact header with no subtitle, and a calendar
  with the month's numbers beside it. Whichever bar Tailwind would have shown, the
  rail replaces it, so 844px-wide phones do not get the desktop top nav.
- **Supplements are tiles**: one per group, a tap logs it, the pencil in the corner
  opens the editor (which holds the per-item doses, last taken and delete).

### Zoom is off, and it takes two changes not one

The viewport meta carries `user-scalable=no, maximum-scale=1`, and `body` has
`touch-action: manipulation`. That covers pinch and double-tap.

It does **not** cover the one that actually bit: iOS Safari zooms into a
focused text field whose `font-size` is under 16px, honours no viewport setting
while doing so, and never zooms back out — leaving every form off-centre on a
phone. So `@media (pointer: coarse)` forces `input, select, textarea` to 16px
with `!important`, which is load-bearing because some fields set their size
inline. **Removing either half brings the bug back**, and it cannot be
reproduced in desktop Chrome.

### Typography
- Display font: Clash Display (headings) - from Fontshare
- Body font: Satoshi (UI text) - from Fontshare
- Mono font: JetBrains Mono (numbers, stats) - from Google Fonts

### Spacing & Layout
- 4px base spacing system (`--space-1` through `--space-16`)
- Border radius: `--radius-sm` (6px) to `--radius-full` (9999px)
- Shadows: `--shadow-sm` to `--shadow-lg` + `--shadow-glow`
- Durations: `--duration-fast` (100ms), `--duration-normal` (150ms), `--duration-slow` (250ms)

### Components
- Use `<Button>` component (shadcn/ui with CVA variants)
- Use `<Input>` component for form fields
- Use `<Card>` component for containers
- Use `<Select>` component for dropdowns (Radix UI)
- Navigation: desktop sidebar (`nav-desktop`) + mobile bottom bar (`nav-mobile`), four items — Calendar, Progress, Nutrition, Catalog (ADR-0007). Settings is the gear in `PageHeader`, not a nav item. Every top-level page opens with `<PageHeader>`

## Backups, and why none are deleted

**Every migration takes a backup, and every backup is kept.** Not the newest
few — all of them. The database is ~3MB, so the entire history of the schema
costs less than a phone photo, and the one you discover you need is always the
one a retention policy would have thrown away.

Take one with the script, never with `cp`:

```bash
scripts/backup-db.sh pre-0013     # -> data/helf.db.pre-0013.bak
scripts/backup-db.sh              # -> data/helf.db.auto-<stamp>.bak
```

It uses SQLite's online backup API, so it is correct **while the app is
running** — `cp` is not, because committed pages may still be in `helf.db-wal`.
It then reopens the result `immutable=1`, runs `integrity_check`, and prints
row counts and the Alembic revision. A backup that is silently corrupt is worse
than none, because it is trusted.

**You should rarely need to run it by hand.** `scripts/pre-migration-backup.sh`
is a PreToolUse hook on `Bash`, **registered in `.claude/settings.json`** —
which is the one file inside `.claude/` that is *not* gitignored, so the hook
travels with the repo. It fires on anything naming alembic and a verb that
changes the schema, and takes a backup first.

> It was described here as an active hook for nine days while being registered
> nowhere, and `e2b9c4d17a05` reached production with no backup behind it. A
> mechanism that lives only in an ignored file is a mechanism the next clone
> does not have. `backend/tests/test_pre_migration_hook.py` now drives the real
> script with real payloads, so the matcher cannot silently stop matching. It *creates* the backup rather than blocking the command — a block
teaches a model to route around it, a backup that always exists has nothing
worth routing around — but it does fail loud and block if the backup itself
fails. Migrations that run back-to-back reuse a snapshot under 10 minutes old.

Three rules follow from keeping everything:

- **Never delete a `.bak`.** Not to tidy up, not because it looks redundant.
- **Never overwrite one.** `backup-db.sh` refuses a label that already exists;
  pick a new one rather than forcing it.
- **Label deliberate backups** (`pre-0013`, `pre-dexafit-backfill`) so the file
  name says what it is a backup *of*. The `auto-<stamp>` ones are the hook's.

`data/` is gitignored, so this history exists **only on disk**. It is not in
git and not in the image; it lives or dies with the volume at
`${HELF_DATA_PATH}`.

A backup should have no `-wal` or `-shm` beside it. `.backup` leaves a fully
checkpointed file, so a sidecar means something opened that backup read-write
and it is no longer the frozen thing you think it is.

## Testing

Fixtures build the database by **running the real migrations** (`conftest` does
`upgrade head`) against a temporary file — not `Base.metadata.create_all()`, and
not in memory. The read path queries views and `metric_def` carries a seeded
vocabulary, neither of which exists in metadata, so `create_all()` produces a
database the application cannot run against. **New tables and seeds must
therefore arrive via a migration.**

One trap worth naming: `from app.database import SessionLocal` at module scope
binds the *production* engine, and is only safe if `conftest`'s patch list
happens to name that module. Reference `database.SessionLocal` through the
module instead. A test that gets this wrong writes to `data/helf.db`.

```bash
# Backend tests
cd backend
pytest
pytest -v                                    # verbose
pytest tests/test_services_liftoscript.py    # specific file
pytest --cov=app                             # coverage

# Migrations
.venv/bin/alembic current                    # current revision
.venv/bin/alembic check                      # drift between ORM and migrations
.venv/bin/alembic upgrade head

# Frontend lint, page tests, type check + build
cd frontend
npm run lint
npm test        # jsdom mounts of the pages
npm run build   # includes tsc

# Type check + build
npm run build  # Includes tsc
```

## Common Tasks

### Add a new API endpoint
1. Create Pydantic schemas in `backend/app/models/`
2. Add repository methods in `backend/app/repositories/`
3. (Optional) Add service logic in `backend/app/services/`
4. Create route handler in `backend/app/api/`
5. Register router in `backend/app/main.py`
6. Add tests in `backend/tests/`

### Add a new frontend page
1. Create page component in `frontend/src/pages/`
2. Add React Query hooks in `frontend/src/hooks/`
3. Add API functions in `frontend/src/lib/api.ts`
4. Add types in `frontend/src/types/`
5. Register route in `frontend/src/App.tsx`
6. Put it under an existing nav item as a tab (`SectionTabs`) and list its path in that item's `owns` in `frontend/src/components/Navigation.tsx`; a fifth nav item needs a new ADR
7. Nothing in `backend/app/main.py`: every non-API path serves `index.html`

### Update the design system
1. Modify CSS variables in `frontend/src/index.css`
2. Update component styles consistently
3. Follow existing patterns in shadcn/ui components

## Troubleshooting

### Frontend not loading in Docker
- Verify static files built: `docker exec helf-app ls /app/static`
- Check API health: `curl http://localhost:30171/api/health`

### MQTT not connecting

**First check whether it is meant to be.** Ingest is off by default since plan
0015 — `GET /api/mqtt/status` returns `enabled: false`, and that is not a
fault. Set `MQTT_ENABLED=true` only if you are using it for another scale.
- Verify broker is running on host
- Check `MQTT_BROKER_HOST` configuration
- View status: `curl http://localhost:30171/api/mqtt/status`
- Trigger reconnect: `curl -X POST http://localhost:30171/api/mqtt/reconnect`

### Database issues
- Check data directory permissions
- Verify `helf.db` exists in data directory
- Review container logs: `docker logs helf-app`

## Git Workflow

### Branches
- `main` - Production-ready code. **Commit directly to it; do not branch first.**

### Commits
- Use conventional commit messages
- **Lead with why the old state was wrong**, not just what changed. The commit
  log is the record of what was learned; `git log` on this repo is worth reading
- Record verification in the message — counts *and* checksums against the real
  database, not just "tests pass"
- Include Claude Code attribution when AI-assisted

### Ignored Files
- `**/helf.db` - SQLite database
- `**/helf.json` - Legacy TinyDB export
- `.claude/` - Claude documentation
- `.venv/`, `backend/.venv/` - Python virtual environments
- `node_modules/` - Node dependencies
- `data/` - Runtime data directory

## Architecture Decisions

Formal ADRs live in [`docs/decisions/`](docs/decisions/) and are **settled** —
read the ADR before proposing a change to what it covers.

| ADR | Decision |
|---|---|
| [0001](docs/decisions/0001-record-architecture-decisions.md) | Record decisions, because the reasoning is what's worth keeping |
| [0002](docs/decisions/0002-sqlalchemy-for-app-raw-sql-for-agent.md) | SQLAlchemy for the app, raw SQL for the agent |
| [0003](docs/decisions/0003-pounds-as-canonical-unit.md) | **Pounds are canonical for body mass**; units live in metric *names*; no row carries a unit column |
| [0004](docs/decisions/0004-mcp-server-over-rest-for-agent-access.md) | MCP over REST for agent access — and read-only is **not** a confidentiality control, so nothing secret goes in `helf.db` |
| [0005](docs/decisions/0005-no-amrap-in-the-data-model.md) | No AMRAP notation; `reps` is an integer |
| [0006](docs/decisions/0006-food-is-a-tab-under-body-not-a-sixth-nav-item.md) | Superseded by 0007: Food is a tab, not a sixth nav item |
| [0007](docs/decisions/0007-four-content-tabs-and-a-gear.md) | **Four content tabs** (Calendar, Progress, Nutrition, Catalog) **and Settings behind a gear** in every header; a new destination is a tab beside an existing one |

ADR-0004 carries an amendment: one mobility write tool is registered in both
MCP modes (Plan 0012 §5), so `read-only` describes the default tool set rather
than the process. The connection is still the privilege boundary.

Earlier choices, predating the ADR practice:

1. **SQLite over TinyDB**: Better performance and query flexibility for growing datasets
2. **Repository Pattern**: Clean separation between data access and business logic
3. **React Query over Redux**: Better suited for server state management with optimistic updates
4. **Recharts over Plotly**: Better React integration, smaller bundle size
5. **shadcn/ui**: Customizable components without heavy dependencies
6. **dnd-kit**: Modern drag-and-drop library with accessibility support
7. **Liftoscript**: Custom DSL for defining workout programs, simpler than full programming languages

## Migration from v1.x

If migrating from a legacy TinyDB JSON export:
```bash
cd backend
python migrations/tinydb_to_sqlite.py
```
This converts TinyDB JSON to SQLite while preserving your existing data.

---

**Version**: 2.0.0
**Architecture**: FastAPI + React 19 + SQLite
**Last Updated**: 2026-08-10

Current schema and integration state is **not** recorded here — it would go
stale. See [`docs/plans/README.md`](docs/plans/README.md), which gives the
commands that report it.
