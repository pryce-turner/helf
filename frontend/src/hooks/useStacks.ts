import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { stacksApi } from "@/lib/api";
import { FOOD_WRITE, RECENT_LOG, refreshFoodWhenIdle } from "@/hooks/useFood";
import { localNow, scaled } from "@/lib/foodDay";
import { newTempId, tempIdSaved } from "@/lib/tempIds";
import type { FoodLogEntry } from "@/types/food";
import type { Stack, StackCreate, StackUpdate } from "@/types/stack";

/**
 * All stacks, with `taken_today` per stack.
 *
 * `staleTime: 0` for the same reason as `useFoodDay` — this is a
 * several-times-a-day loop, often from two devices, and a cached "not taken
 * yet" is how you end up taking your morning stack twice.
 */
export function useStacks() {
    return useQuery({
        queryKey: ["stacks"],
        queryFn: async () => (await stacksApi.getAll()).data,
        staleTime: 0,
    });
}

/**
 * Logging a stack writes `food_log` rows, so the food day has to be
 * invalidated alongside the stacks themselves — `taken_today` is derived from
 * exactly those rows.
 */
function invalidateBoth(queryClient: ReturnType<typeof useQueryClient>) {
    queryClient.invalidateQueries({ queryKey: ["stacks"] });
    queryClient.invalidateQueries({ queryKey: ["food"] });
}

export function useLogStack() {
    const queryClient = useQueryClient();
    return useMutation({
        ...FOOD_WRITE,
        mutationFn: async (id: number) => (await stacksApi.log(id)).data,
        onMutate: async (id) => {
            await queryClient.cancelQueries({ queryKey: ["stacks"] });
            await queryClient.cancelQueries({ queryKey: RECENT_LOG });
            const stacks = queryClient.getQueryData<Stack[]>(["stacks"]);
            const recent = queryClient.getQueriesData<FoodLogEntry[]>({ queryKey: RECENT_LOG });
            const consumed_at = localNow();
            const date = consumed_at.slice(0, 10);
            const entries: FoodLogEntry[] = (
                stacks?.find((s) => s.doc_id === id)?.items ?? []
            ).map((item) => ({
                doc_id: newTempId(),
                consumed_at,
                date,
                servings: item.servings,
                meal: null,
                food_id: item.food_id,
                name: item.name,
                brand: item.brand,
                kind: item.kind,
                serving_desc: item.serving_desc,
                kcal: scaled(item.kcal_per_serving, item.servings),
                protein_g: null,
                carb_g: null,
                fat_g: null,
            }));
            queryClient.setQueryData<Stack[]>(["stacks"], (old) =>
                old?.map((s) =>
                    s.doc_id === id ? { ...s, taken_today: true, last_taken: date } : s,
                ),
            );
            queryClient.setQueriesData<FoodLogEntry[]>(
                { queryKey: RECENT_LOG },
                (log) => log && [...entries, ...log],
            );
            return { stacks, recent, entries };
        },
        onSuccess: (logged, _id, { entries }) => {
            // Paired by food, so a dose deleted in the meantime deletes its
            // own row.
            const unpaired = [...logged.entries];
            for (const { doc_id, food_id } of entries) {
                const at = unpaired.findIndex((e) => e.food_id === food_id);
                if (at === -1) continue;
                const [saved] = unpaired.splice(at, 1);
                tempIdSaved(doc_id, saved.doc_id);
                queryClient.setQueriesData<FoodLogEntry[]>({ queryKey: RECENT_LOG }, (log) =>
                    log?.map((e) => (e.doc_id === doc_id ? { ...e, doc_id: saved.doc_id } : e)),
                );
            }
        },
        // The tile says so itself.
        onError: (_error, _id, context) => {
            if (!context) return;
            queryClient.setQueryData(["stacks"], context.stacks);
            context.recent.forEach(([key, data]) => queryClient.setQueryData(key, data));
        },
        onSettled: () => refreshFoodWhenIdle(queryClient),
    });
}

/*
 * Creating and editing a group wait for the server: it can refuse one (a name
 * already in use), and the open form is where that is read and put right.
 */
export function useCreateStack() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async (stack: StackCreate) =>
            (await stacksApi.create(stack)).data,
        onSuccess: () => invalidateBoth(queryClient),
    });
}

export function useUpdateStack() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, changes }: { id: number; changes: StackUpdate }) =>
            (await stacksApi.update(id, changes)).data,
        onSuccess: () => invalidateBoth(queryClient),
    });
}

export function useDeleteStack() {
    const queryClient = useQueryClient();
    return useMutation({
        ...FOOD_WRITE,
        meta: { failure: "Could not delete that group." },
        mutationFn: async (id: number) => {
            await stacksApi.delete(id);
            return id;
        },
        onMutate: async (id) => {
            await queryClient.cancelQueries({ queryKey: ["stacks"] });
            const previous = queryClient.getQueryData<Stack[]>(["stacks"]);
            queryClient.setQueryData<Stack[]>(["stacks"], (old) =>
                old?.filter((s) => s.doc_id !== id),
            );
            return { previous };
        },
        onError: (_error, _id, context) => {
            if (context) queryClient.setQueryData(["stacks"], context.previous);
        },
        onSettled: () => refreshFoodWhenIdle(queryClient),
    });
}
