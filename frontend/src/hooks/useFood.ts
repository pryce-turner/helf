import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { foodApi } from "@/lib/api";
import { addEntry, pendingEntry, removeEntry } from "@/lib/foodDay";
import { newTempId, realId, tempIdSaved } from "@/lib/tempIds";
import type { Food, FoodCreate, FoodDay, FoodLogCreate, FoodLogEntry } from "@/types/food";

/** Every write to the food log, stacks included: sent in order, shown at once
 *  (see `useWorkouts.ts`). */
export const FOOD_WRITE = { mutationKey: ["food"], scope: { id: "food" } };

/** `taken_today` is derived from the log's rows, so the two refresh together. */
export const refreshFoodWhenIdle = (queryClient: QueryClient) => {
    if (queryClient.isMutating({ mutationKey: FOOD_WRITE.mutationKey }) > 1) return;
    void queryClient.invalidateQueries({ queryKey: ["food"] });
    void queryClient.invalidateQueries({ queryKey: ["stacks"] });
};

export const RECENT_LOG = ["food", "log", "recent"];


/**
 * One day's totals and entries.
 *
 * `staleTime: 0` overrides the app-wide five minutes. Food logging is a
 * several-times-a-day loop, often from two devices, and a five-minute-old
 * calorie total is worse than no total — it silently under-reports whatever
 * was logged from the other phone.
 */
export function useFoodDay(date: string) {
    return useQuery({
        queryKey: ["food", "day", date],
        queryFn: async () => (await foodApi.getDay(date)).data,
        staleTime: 0,
    });
}

export function useFoodSummary(start: string, end: string) {
    return useQuery({
        queryKey: ["food", "summary", start, end],
        queryFn: async () => (await foodApi.getSummary(start, end)).data,
    });
}

/**
 * Catalog search, for the "have I logged this before?" typeahead.
 *
 * Disabled below two characters: a one-letter query matches most of the
 * catalog and the result is noise, not a shortlist.
 */
export function useFoodSearch(q: string, kind?: string) {
    return useQuery({
        queryKey: ["food", "search", q, kind],
        queryFn: async () => (await foodApi.search(q, 50, kind)).data,
        enabled: q.trim().length >= 2,
        staleTime: 60 * 1000,
    });
}

/**
 * What an edit would rewrite. Fetched when the editor opens, not with the
 * catalog list — it is one query per food and only matters once.
 */
export function useFoodUsage(id: number | null) {
    return useQuery({
        queryKey: ["food", "usage", id],
        queryFn: async () => (await foodApi.usage(id!)).data,
        enabled: id != null,
        staleTime: 0,
    });
}

/**
 * The whole supplement catalog, including entries no group uses.
 *
 * Separate from `useFoodSearch`, which is a typeahead and stays disabled below
 * two characters — this one always returns everything.
 */
export function useSupplementCatalog() {
    return useQuery({
        queryKey: ["food", "catalog", "supplement"],
        queryFn: async () => (await foodApi.search(undefined, 500, "supplement")).data,
    });
}

/**
 * The supplement log, newest first across days.
 *
 * Under the `["food"]` key namespace on purpose: logging a stack, deleting an
 * entry and editing a supplement all invalidate `["food"]` already, so this
 * list refreshes with everything else that changes it.
 */
export function useSupplementLog(limit: number = 50) {
    return useQuery({
        queryKey: ["food", "log", "recent", "supplement", limit],
        queryFn: async () => (await foodApi.getRecentLog("supplement", limit)).data,
        staleTime: 0,
    });
}

/**
 * `food` is the catalog entry being logged, when one was picked. With it the
 * entry's macros are arithmetic, the server's own, and go into the totals at
 * once. A food typed in new may turn out to be one the catalog already has,
 * with other numbers, so it is listed as saving and the totals wait: a guessed
 * number in a calorie total is the one thing this page must not show.
 */
export function useLogFood() {
    const queryClient = useQueryClient();
    return useMutation({
        ...FOOD_WRITE,
        meta: { failure: "Could not log that food." },
        mutationFn: async ({ entry }: { entry: FoodLogCreate & { consumed_at: string }; food?: Food }) =>
            (await foodApi.log(entry)).data,
        onMutate: async ({ entry, food }) => {
            await queryClient.cancelQueries({ queryKey: ["food"] });
            const tempId = newTempId();
            const pending = pendingEntry(tempId, entry, food);
            const key = ["food", "day", pending.date];
            const previous = queryClient.getQueryData<FoodDay>(key);
            queryClient.setQueryData<FoodDay>(key, (day) => day && addEntry(day, pending));
            return { key, previous, tempId };
        },
        onSuccess: (saved, _variables, { key, tempId }) => {
            tempIdSaved(tempId, saved.doc_id);
            queryClient.setQueryData<FoodDay>(
                key,
                (day) =>
                    day && {
                        ...day,
                        entries: day.entries.map((e) => (e.doc_id === tempId ? saved : e)),
                    },
            );
        },
        onError: (_error, _variables, context) => {
            if (context) queryClient.setQueryData(context.key, context.previous);
        },
        onSettled: () => refreshFoodWhenIdle(queryClient),
    });
}

/**
 * Whether the group it belonged to still counts as taken is left to the
 * refetch: groups compete for entries, and only the server settles that.
 */
export function useDeleteFoodLog() {
    const queryClient = useQueryClient();
    return useMutation({
        ...FOOD_WRITE,
        meta: { failure: "Could not delete that entry." },
        mutationFn: async (id: number) => {
            await foodApi.deleteLog(realId(id));
            return id;
        },
        onMutate: async (id) => {
            await queryClient.cancelQueries({ queryKey: ["food"] });
            const days = queryClient.getQueriesData<FoodDay>({ queryKey: ["food", "day"] });
            const recent = queryClient.getQueriesData<FoodLogEntry[]>({ queryKey: RECENT_LOG });
            queryClient.setQueriesData<FoodDay>(
                { queryKey: ["food", "day"] },
                (day) => day && removeEntry(day, id),
            );
            queryClient.setQueriesData<FoodLogEntry[]>({ queryKey: RECENT_LOG }, (log) =>
                log?.filter((e) => e.doc_id !== id),
            );
            return { previous: [...days, ...recent] };
        },
        onError: (_error, _id, context) => {
            context?.previous.forEach(([key, data]) => queryClient.setQueryData(key, data));
        },
        onSettled: () => refreshFoodWhenIdle(queryClient),
    });
}

export function useUpdateFood() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({
            id,
            changes,
        }: {
            id: number;
            changes: Partial<FoodCreate>;
        }) => (await foodApi.update(id, changes)).data,
        onSuccess: () => {
            // Every day that ever used this food changed too, so the whole
            // namespace goes rather than one date.
            queryClient.invalidateQueries({ queryKey: ["food"] });
        },
    });
}
