# 0036 — Instant writes, a local cache, and compressed responses

**Status:** Implemented 2026-12-13 — no migration

The app felt slow to save on a phone. Measured first: a commit takes ~1.4 ms,
so the wait is the network. Three changes, none of which touch what is stored.

## 1. Compression

`app/compression.py` gzips API answers and the app's own code. `/api/upcoming/`
goes from 247 KB to about 10 KB. `/download/*`, PNG and WOFF2 are left alone:
they are compressed already, and a download's progress needs its length.

## 2. Writes show at once

- **Forms close without waiting.** Add, edit, duplicate, delete, "Count as
  full", and logging or deleting food and supplements. A `TileSource` write
  returns nothing to await.
- **Writes are sent in order.** Each domain's mutations share a `scope`
  (`workouts`, `workout-presets`, `food`), so one is sent when the one before
  it has landed, and the refetch waits for the last (`refreshWhenIdle`).
- **A new row can be used before it is saved.** It gets a negative id
  (`lib/tempIds.ts`). Writes to it queue behind its create and are sent with
  the real id. `rowKey` keeps its React key, so an open edit form survives.
- **A failed write is undone and said so.** A mutation with
  `meta: { failure }` is reported by `SaveFailedNotice`, with Try again.

Still waiting for the server, on purpose: creating or editing a supplement
group (it can refuse a name, and the form is where that is fixed), a movement
break and generated sessions (the server chooses what they contain), and the
macros of a food typed in new, which is listed as "Saving..." and left out of
the totals until its numbers are known.

## 3. The last data seen is kept on the device

`lib/queryPersistence.ts` keeps the query cache in IndexedDB, for a page to
open on and then refresh. It is refetched on every open however recent it is,
since the agent writes to the same data, and it is dropped after 7 days or by a
new build. Nothing is saved while a write is in flight.

`PERSISTED` lists what is kept. Not in it, on purpose: `stacks` and `food` (an
old "Taken today" is how a dose is taken twice or missed) and `bloodwork`. The
service worker no longer caches `/api/bloodwork` either.

## 4. Not done

- **Writes do not survive closing the app.** A queue that did would need an
  idempotency key on every create, so that a retry cannot log a set twice, and
  that is a migration.
