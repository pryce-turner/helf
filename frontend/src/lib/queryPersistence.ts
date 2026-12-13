import type { Query, QueryClient } from "@tanstack/react-query";
import type { PersistedClient, Persister } from "@tanstack/react-query-persist-client";
import { del, get, set } from "idb-keyval";

/**
 * The last data seen, kept in IndexedDB, so a page opens on it at once and
 * then refreshes. A copy to paint from, never the record: the server's answer
 * replaces it on every open.
 */
const STORE_KEY = "helf-query-cache";
const WRITE_EVERY_MS = 1000;
/** IndexedDB has been known to hang on open in Safari. The queries wait for
 *  the restore, so it gets a moment and no more. */
const RESTORE_WITHIN_MS = 1000;

export const PERSISTED_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Query key prefixes kept on the device. A list of what is in, so that a new
 * query stays out until someone decides. Left out on purpose:
 *
 * - `stacks` and `food`: yesterday's "Taken today" or half a day's calories is
 *   worse than a moment's wait. It is how you take a dose twice, or skip one.
 * - `bloodwork`: lab results have no business sitting in a browser profile.
 */
export const PERSISTED = [
    "workouts",
    "calendar",
    "exercises",
    "categories",
    "upcoming",
    "progression",
    "workout-presets",
    "presets",
    "library",
    "programs",
    "mobility",
    "liftoscript",
    "wendler",
    "body-composition",
] as const;

export const shouldPersist = (query: Pick<Query, "queryKey" | "state">): boolean =>
    query.state.status === "success" &&
    (PERSISTED as readonly unknown[]).includes(query.queryKey[0]);

export function createPersister(client: QueryClient): Persister {
    let pending: PersistedClient | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const write = () => {
        timer = undefined;
        if (!pending) return;
        // Never mid-write: closed now, the app would reopen showing a change
        // that may not have been saved. The refetch that follows the write
        // brings this round again.
        if (client.isMutating() > 0) {
            timer = setTimeout(write, WRITE_EVERY_MS);
            return;
        }
        const snapshot = pending;
        pending = null;
        // Storage full or blocked: the app works without it.
        set(STORE_KEY, snapshot).catch(() => {});
    };

    return {
        persistClient: (snapshot) => {
            pending = snapshot;
            timer ??= setTimeout(write, WRITE_EVERY_MS);
        },
        restoreClient: async () => {
            try {
                return await Promise.race([
                    get<PersistedClient>(STORE_KEY),
                    new Promise<undefined>((resolve) =>
                        setTimeout(() => resolve(undefined), RESTORE_WITHIN_MS),
                    ),
                ]);
            } catch {
                return undefined;
            }
        },
        removeClient: () => del(STORE_KEY).catch(() => {}),
    };
}
