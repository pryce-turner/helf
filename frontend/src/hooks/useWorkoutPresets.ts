import { useQuery, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { presetsApi } from "@/lib/api";
import { newTempId, realId, tempIdSaved } from "@/lib/tempIds";
import type { PresetItem, PresetItemCreate, WorkoutPreset } from "@/types/preset";

/**
 * Hand-built presets (plan 0020). Named `useWorkoutPreset*` because
 * `usePresets` in useUpcoming is the Liftoscript template list.
 */
const KEY = ["workout-presets"] as const;

export function useWorkoutPresets() {
    return useQuery({
        queryKey: KEY,
        queryFn: async () => (await presetsApi.getAll()).data,
    });
}

export function useWorkoutPreset(id: number | undefined) {
    return useQuery({
        queryKey: [...KEY, id],
        queryFn: async () => (await presetsApi.getById(id!)).data,
        enabled: id != null && !Number.isNaN(id),
    });
}

/** Writes to a preset's sets: in order, and shown at once, like the day's
 *  (see `useWorkouts.ts`). */
const ITEM_WRITE = { mutationKey: KEY, scope: { id: "workout-presets" } };

const refreshWhenIdle = (queryClient: QueryClient) => {
    if (queryClient.isMutating({ mutationKey: KEY }) > 1) return;
    void queryClient.invalidateQueries({ queryKey: KEY });
};

/** Change one preset's items wherever they are cached, the list included. */
const editItems = async (
    queryClient: QueryClient,
    change: (items: PresetItem[], preset: WorkoutPreset) => PresetItem[],
) => {
    await queryClient.cancelQueries({ queryKey: KEY });
    const previous = queryClient.getQueriesData({ queryKey: KEY });
    applyToItems(queryClient, change);
    return { previous };
};

const applyToItems = (
    queryClient: QueryClient,
    change: (items: PresetItem[], preset: WorkoutPreset) => PresetItem[],
) => {
    const edit = (preset: WorkoutPreset) =>
        preset.items ? { ...preset, items: change(preset.items, preset) } : preset;
    queryClient.setQueryData<WorkoutPreset[]>(KEY, (old) => old?.map(edit));
    queryClient.setQueriesData<WorkoutPreset>(
        // [KEY, id] alone: the script of a preset is cached under it too.
        { queryKey: KEY, predicate: ({ queryKey }) => queryKey.length === 2 },
        (old) => old && edit(old),
    );
};

const restore = (
    queryClient: QueryClient,
    context: Awaited<ReturnType<typeof editItems>> | undefined,
) => context?.previous.forEach(([key, data]) => queryClient.setQueryData(key, data));

function useInvalidate() {
    const queryClient = useQueryClient();
    return () => queryClient.invalidateQueries({ queryKey: KEY });
}

export function useCreateWorkoutPreset() {
    const invalidate = useInvalidate();
    return useMutation({
        mutationFn: async (name?: string) => (await presetsApi.create(name)).data,
        onSettled: invalidate,
    });
}

export function useRenameWorkoutPreset() {
    const invalidate = useInvalidate();
    return useMutation({
        mutationFn: async ({ id, name }: { id: number; name: string }) =>
            (await presetsApi.rename(id, name)).data,
        onSettled: invalidate,
    });
}

export function useDeleteWorkoutPreset() {
    const invalidate = useInvalidate();
    return useMutation({
        mutationFn: async (id: number) => {
            await presetsApi.delete(id);
            return id;
        },
        onSettled: invalidate,
    });
}

export function useAddPresetItem(presetId: number) {
    const queryClient = useQueryClient();
    return useMutation({
        ...ITEM_WRITE,
        meta: { failure: "Could not add that set." },
        mutationFn: async (item: PresetItemCreate) =>
            (await presetsApi.addItem(presetId, item)).data,
        onMutate: async (item) => {
            const tempId = newTempId();
            const context = await editItems(queryClient, (items, preset) =>
                preset.doc_id !== presetId
                    ? items
                    : [
                          ...items,
                          {
                              doc_id: tempId,
                              preset_id: presetId,
                              exercise: item.exercise,
                              category: item.category,
                              weight: item.weight ?? null,
                              weight_unit: item.weight_unit ?? "lbs",
                              reps: item.reps ?? null,
                              distance: item.distance ?? null,
                              distance_unit: item.distance_unit ?? null,
                              comment: item.comment ?? null,
                              is_mobility: item.is_mobility ?? false,
                              work_seconds: item.work_seconds ?? null,
                              rest_seconds: item.rest_seconds ?? null,
                              rest_after_seconds: item.rest_after_seconds ?? null,
                              order: item.order ?? Math.max(0, ...items.map((i) => i.order)) + 1,
                          },
                      ],
            );
            return { ...context, tempId };
        },
        onSuccess: (saved, _item, { tempId }) => {
            tempIdSaved(tempId, saved.doc_id);
            applyToItems(queryClient, (items) =>
                items.map((i) => (i.doc_id === tempId ? { ...i, doc_id: saved.doc_id } : i)),
            );
        },
        onError: (_error, _item, context) => restore(queryClient, context),
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useUpdatePresetItem() {
    const queryClient = useQueryClient();
    return useMutation({
        ...ITEM_WRITE,
        meta: { failure: "Could not save that set." },
        mutationFn: async ({ id, item }: { id: number; item: PresetItemCreate }) =>
            (await presetsApi.updateItem(realId(id), item)).data,
        onMutate: ({ id, item }) =>
            editItems(queryClient, (items) =>
                items.map((i) => (i.doc_id === id ? { ...i, ...item, order: item.order ?? i.order } : i)),
            ),
        onError: (_error, _variables, context) => restore(queryClient, context),
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useDeletePresetItem() {
    const queryClient = useQueryClient();
    return useMutation({
        ...ITEM_WRITE,
        meta: { failure: "Could not delete that set." },
        mutationFn: async (id: number) => {
            await presetsApi.deleteItem(realId(id));
            return id;
        },
        onMutate: (id) => editItems(queryClient, (items) => items.filter((i) => i.doc_id !== id)),
        onError: (_error, _id, context) => restore(queryClient, context),
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

/** Optimistic, like the day's: a dragged tile must not snap back while the
 *  write is in flight. */
export function useReorderPresetItems(presetId: number) {
    const queryClient = useQueryClient();
    const key = [...KEY, presetId];
    return useMutation({
        ...ITEM_WRITE,
        meta: { failure: "Could not save the new order." },
        mutationFn: async (itemIds: number[]) => {
            await presetsApi.reorder(presetId, itemIds.map(realId));
        },
        onMutate: async (itemIds) => {
            await queryClient.cancelQueries({ queryKey: key });
            const previous = queryClient.getQueryData<WorkoutPreset>(key);
            if (previous) {
                const position = new Map(itemIds.map((id, i) => [id, i + 1]));
                queryClient.setQueryData<WorkoutPreset>(key, {
                    ...previous,
                    items: previous.items.map((item) => ({
                        ...item,
                        order: position.get(item.doc_id) ?? item.order,
                    })),
                });
            }
            return { previous };
        },
        onError: (_err, _ids, context) => {
            if (context?.previous) queryClient.setQueryData(key, context.previous);
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useApplyWorkoutPreset() {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: async ({ id, date }: { id: number; date: string }) =>
            (await presetsApi.apply(id, date)).data,
        onSettled: () => {
            // The day it landed on, and the calendar's view of it.
            queryClient.invalidateQueries({ queryKey: ["workouts"] });
            queryClient.invalidateQueries({ queryKey: ["calendar"] });
        },
    });
}
