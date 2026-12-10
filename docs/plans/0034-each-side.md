# 0034 — One set, both sides

**Status:** In progress — code on branch `each-side` with migration `e871d7612890`; data applied after the redeploy (§4)

A one-sided movement used to be written as two sets, one per side, told apart
only by a comment: "Left side" / "Right side", "Chop, left side", "Left arm,
right leg". The side belongs to the movement, not the set. With `each_side`
on, **one set covers both sides**, and its reps and timed holds are per side.
That matches how one-arm and one-leg work was already logged ("9 on right,
left fail" is one set).

## 1. Schema

`exercises.each_side BOOLEAN NOT NULL DEFAULT 0`, a named CHECK written in the
`ADD COLUMN` (no rebuild, no `alembic check` drift), audit triggers rebuilt to
record it. Harmless to the code before it: the default covers inserts that do
not name it.

Read-only `each_side` rides on every tile payload (day sets, upcoming,
block items), taken from the movement, so tiles and the player need no
second lookup.

## 2. The player

A timed one-sided set runs its reps on side 1, a 5 s **switch sides** phase,
then the same reps on side 2, and is written once, after side 2's last rep.
The switch is not a rest anyone set, so it is never recorded as one. Derived
actuals (server `_derive_actuals` and `derivedActuals`) count both sides:
6 × 10 s with 2 s rests is 120 s of work and 20 s of rest. `completed_reps`
stays per side; a stopped set records the banked reps halved.

## 3. Which movements

Read from each movement's form text and the logged history, not from the name
alone:

- **Flag only** — reps already per side: one-arm/one-leg lifts, split squats,
  side planks and their variations, bird dogs, chops, side bends, Pallof
  work, hip ab/adduction, Copenhagen, offset walks, 3-way hamstring (44).
- **"One bout per side", 2 reps** — flag, and a set is now 1 bout per side
  (the same two bouts): the stretches and pool members that encoded sides in
  their rep count (16).
- **"Half the time each side"** — flag, and the time is now per side (half
  the old bout): Single-Leg Hinge Reach, Chair Pigeon, Seated Figure-Four,
  Wrist Extension Stretch (4).
- **Not flagged** — movements that alternate within a set, whose reps already
  count both sides: Dead Bug, Renegade Rows, Around the Worlds, World's
  Greatest Stretch, Cossack Squat, Standing Thoracic Rotation.

## 4. Data (API only, after the redeploy)

- Flag the 64 movements and adjust their defaults as §3.
- User blocks: consecutive left/right pairs of one movement with identical
  targets merge into the first set, which takes the pair's rest-after; the side
  words leave the comment ("Chop, left side" → "Chop"). "One bout per side" sets
  go 2 → 1, "half the time" sets halve.
- Built-in blocks: the same edits in `presets/blocks/*.liftoscript`.
- Upcoming: "Update remaining" (`generate` with `remaining_only`), so run
  sessions stay as they were. Dry run on a copy: 754 → 624 sets, 0 side comments.

Logged history is otherwise not rewritten: it records what was done, as it
was written.

## 5. Chop and lift are two movements

Cable Chops and Lifts carried two movements under one name, so one weight:
on 2026-12-10 the chop went 35 lb x 8 both sides while the lift managed 4 on
the right at 30. They split, each one-sided:

- **Cable Chop** is the old row renamed (id kept, so its history and use count
  stay), default 35 lb x 8.
- **Cable Lift** is new, default 30 lb x 8. The ten logged sets whose comment
  says "Lift" move to it through the workout PUT, which leaves completion and
  actuals alone; its `use_count` starts at 0 because the PUT does not touch the
  counters.
- Squat core (mine) and the built-in Squat core prescribe them separately at
  35 and 30 lb, and the queue refresh carries that into Upcoming.
