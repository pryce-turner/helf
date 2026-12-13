import {
    useQuery,
    useMutation,
    useQueryClient,
    type Query,
    type QueryClient,
} from "@tanstack/react-query";
import { workoutsApi } from "@/lib/api";
import { derivedActuals } from "@/lib/setTiles";
import { newTempId, realId, tempIdSaved } from "@/lib/tempIds";
import type { Exercise } from "@/types/exercise";
import type { Workout, WorkoutCreate, CalendarResponse } from "@/types/workout";

/**
 * Every write to the day's sets. The shared `scope` sends them one at a time
 * in the order they were made, so ticking a set added a moment ago waits for
 * the add, and two quick taps on one set cannot arrive swapped. The screen
 * does not wait: `onMutate` runs at once.
 */
const WRITE = { mutationKey: ["workouts"], scope: { id: "workouts" } };

/**
 * Refetch once the last queued write is in. Refetching after each would bring
 * back a day without the changes still waiting, and undo them on screen.
 */
const refreshWhenIdle = (queryClient: QueryClient) => {
    if (queryClient.isMutating({ mutationKey: WRITE.mutationKey }) > 1) return;
    void queryClient.invalidateQueries({ queryKey: ["workouts"] });
    void queryClient.invalidateQueries({ queryKey: ["calendar"] });
};

/** The set lists that would hold a set of this date. Other days are cached
 *  too, and must not gain it. */
const listsOf = (date: string) => ({
    queryKey: ["workouts"],
    predicate: ({ queryKey: [, params] }: Query) => {
        if (typeof params === "number") return false;
        const listed = (params as { date?: string } | undefined)?.date;
        return listed === undefined || listed === date;
    },
});

/** Move a date's count of performed sets, in its own month only. */
const bumpCalendar = (queryClient: QueryClient, date: string, by: number) => {
    const [year, month, day] = date.split("-").map(Number);
    queryClient.setQueryData<CalendarResponse>(["calendar", year, month], (old) => {
        if (!old) return old;
        const counts = { ...old.counts };
        const next = (counts[day] || 0) + by;
        if (next <= 0) delete counts[day];
        else counts[day] = next;
        return { ...old, counts };
    });
};

export function useWorkouts(params?: {
    date?: string;
    skip?: number;
    limit?: number;
}) {
    return useQuery({
        queryKey: ["workouts", params],
        queryFn: async () => {
            const response = await workoutsApi.getAll(params);
            return response.data;
        },
    });
}

export function useWorkout(id: number) {
    return useQuery({
        queryKey: ["workouts", id],
        queryFn: async () => {
            const response = await workoutsApi.getById(id);
            return response.data;
        },
        enabled: !!id,
    });
}

export function useCalendar(year: number, month: number) {
    return useQuery({
        queryKey: ["calendar", year, month],
        queryFn: async () => {
            const response = await workoutsApi.getCalendar(year, month);
            return response.data;
        },
    });
}

export function useCreateWorkout() {
    const queryClient = useQueryClient();

    return useMutation({
        ...WRITE,
        meta: { failure: "Could not add that set." },
        mutationFn: async (workout: WorkoutCreate) => {
            const response = await workoutsApi.create(workout);
            return response.data;
        },
        onMutate: async (newWorkout) => {
            await queryClient.cancelQueries({ queryKey: ["workouts"] });
            await queryClient.cancelQueries({ queryKey: ["calendar"] });

            const previousWorkouts = queryClient.getQueriesData<Workout[]>({ queryKey: ["workouts"] });
            const previousCalendar = queryClient.getQueriesData<CalendarResponse>({ queryKey: ["calendar"] });

            const optimisticWorkout: Workout = {
                doc_id: newTempId(),
                is_mobility: newWorkout.is_mobility ?? false,
                date: newWorkout.date,
                exercise: newWorkout.exercise,
                category: newWorkout.category,
                weight: newWorkout.weight ?? null,
                weight_unit: newWorkout.weight_unit ?? "lbs",
                reps: newWorkout.reps ?? null,
                distance: newWorkout.distance ?? null,
                distance_unit: newWorkout.distance_unit ?? null,
                time: newWorkout.time ?? null,
                comment: newWorkout.comment ?? null,
                completed_at: newWorkout.completed_at ?? null,
                order: newWorkout.order ?? 0,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                work_seconds: newWorkout.work_seconds ?? null,
                rest_seconds: newWorkout.rest_seconds ?? null,
                rest_after_seconds: newWorkout.rest_after_seconds ?? null,
                completed_reps: null,
                actual_work_seconds: null,
                actual_rest_seconds: null,
                actual_rest_after_seconds: null,
                ended_early: false,
                // Read from the movement, as the server does (plan 0034).
                each_side: queryClient
                    .getQueryData<Exercise[]>(["exercises"])
                    ?.find((e) => e.name === newWorkout.exercise)?.each_side,
            };

            queryClient.setQueriesData<Workout[]>(
                listsOf(newWorkout.date),
                (old) => {
                    // Not loaded yet: one set is not the day.
                    if (!old) return old;
                    if (newWorkout.order == null) {
                        // Mirror the server: directly below the bottom-most
                        // completed set of that day, else after everything. A
                        // half-step sorts it between that set and the next
                        // until the refetch.
                        const day = old.filter((w) => w.date === newWorkout.date);
                        const anchor = day
                            .filter((w) => w.completed_at)
                            .reduce<Workout | null>((a, w) => (!a || w.order >= a.order ? w : a), null);
                        const order = anchor
                            ? anchor.order + 0.5
                            : Math.max(0, ...day.map((w) => w.order)) + 1;
                        return [...old, { ...optimisticWorkout, order }];
                    }
                    return [...old, optimisticWorkout];
                }
            );

            // The calendar counts performed tiles (plan 0018), so a planned
            // one — the ordinary case for Add — changes nothing there.
            if (newWorkout.completed_at) bumpCalendar(queryClient, newWorkout.date, 1);

            return { previousWorkouts, previousCalendar, tempId: optimisticWorkout.doc_id };
        },
        // Only the id. The row may have been ticked or edited since, and those
        // changes are still on their way.
        onSuccess: (saved, _newWorkout, { tempId }) => {
            tempIdSaved(tempId, saved.doc_id);
            queryClient.setQueriesData<Workout[]>(listsOf(saved.date), (old) =>
                old?.map((w) => (w.doc_id === tempId ? { ...w, doc_id: saved.doc_id } : w)),
            );
        },
        onError: (_err, _newWorkout, context) => {
            context?.previousWorkouts.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
            context?.previousCalendar.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useUpdateWorkout() {
    const queryClient = useQueryClient();

    return useMutation({
        ...WRITE,
        meta: { failure: "Could not save that set." },
        mutationFn: async ({
            id,
            workout,
        }: {
            id: number;
            workout: WorkoutCreate;
        }) => {
            const response = await workoutsApi.update(realId(id), workout);
            return response.data;
        },
        onMutate: async ({ id, workout }) => {
            await queryClient.cancelQueries({ queryKey: ["workouts"] });

            const previousWorkouts = queryClient.getQueriesData<Workout[]>({ queryKey: ["workouts"] });

            queryClient.setQueriesData<Workout[]>(
                { queryKey: ["workouts"] },
                (old) => old?.map((w) =>
                    w.doc_id === id
                        ? {
                            ...w,
                            ...workout,
                            weight: workout.weight ?? null,
                            reps: workout.reps ?? null,
                            distance: workout.distance ?? null,
                            distance_unit: workout.distance_unit ?? null,
                            time: workout.time ?? null,
                            comment: workout.comment ?? null,
                            work_seconds: workout.work_seconds ?? null,
                            rest_seconds: workout.rest_seconds ?? null,
                            rest_after_seconds: workout.rest_after_seconds ?? null,
                            updated_at: new Date().toISOString(),
                        }
                        : w
                )
            );

            return { previousWorkouts };
        },
        onError: (_err, _vars, context) => {
            context?.previousWorkouts.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useDeleteWorkout() {
    const queryClient = useQueryClient();

    return useMutation({
        ...WRITE,
        meta: { failure: "Could not delete that set." },
        mutationFn: async (id: number) => {
            await workoutsApi.delete(realId(id));
            return id;
        },
        onMutate: async (id) => {
            await queryClient.cancelQueries({ queryKey: ["workouts"] });
            await queryClient.cancelQueries({ queryKey: ["calendar"] });

            const previousWorkouts = queryClient.getQueriesData<Workout[]>({ queryKey: ["workouts"] });
            const previousCalendar = queryClient.getQueriesData<CalendarResponse>({ queryKey: ["calendar"] });

            // Find the workout before removing it so we can decrement calendar
            let deletedWorkout: Workout | undefined;
            for (const [, data] of previousWorkouts) {
                deletedWorkout = data?.find((w) => w.doc_id === id);
                if (deletedWorkout) break;
            }

            queryClient.setQueriesData<Workout[]>(
                { queryKey: ["workouts"] },
                (old) => old?.filter((w) => w.doc_id !== id)
            );

            // Only a performed tile was ever counted (plan 0018); deleting a
            // suggestion changes nothing on the calendar.
            if (deletedWorkout?.completed_at) bumpCalendar(queryClient, deletedWorkout.date, -1);

            return { previousWorkouts, previousCalendar };
        },
        onError: (_err, _id, context) => {
            context?.previousWorkouts.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
            context?.previousCalendar.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useBulkReorderWorkouts() {
    const queryClient = useQueryClient();

    return useMutation({
        ...WRITE,
        meta: { failure: "Could not save the new order." },
        mutationFn: async (workoutIds: number[]) => {
            await workoutsApi.bulkReorder(workoutIds.map(realId));
        },
        onMutate: async (workoutIds) => {
            await queryClient.cancelQueries({ queryKey: ["workouts"] });

            const previousWorkouts = queryClient.getQueriesData<Workout[]>({ queryKey: ["workouts"] });

            queryClient.setQueriesData<Workout[]>(
                { queryKey: ["workouts"] },
                (old) => {
                    if (!old) return old;
                    return old.map((w) => {
                        const newOrder = workoutIds.indexOf(w.doc_id);
                        return newOrder !== -1 ? { ...w, order: newOrder } : w;
                    }).sort((a, b) => a.order - b.order);
                }
            );

            return { previousWorkouts };
        },
        onError: (_err, _ids, context) => {
            context?.previousWorkouts.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

/** Clear a Stop: the set stays done and records its full targets. */
export function useCountFull() {
    const queryClient = useQueryClient();
    return useMutation({
        ...WRITE,
        meta: { failure: "Could not count that set as full." },
        mutationFn: async (id: number) => (await workoutsApi.countFull(realId(id))).data,
        onMutate: async (id) => {
            await queryClient.cancelQueries({ queryKey: ["workouts"] });
            const previous = queryClient.getQueriesData<Workout[]>({ queryKey: ["workouts"] });
            // The server's rule: the targets as totals, and no Stop.
            queryClient.setQueriesData<Workout[]>({ queryKey: ["workouts"] }, (old) =>
                old?.map((w) => (w.doc_id === id ? { ...w, ...derivedActuals(w) } : w)),
            );
            return { previous };
        },
        onError: (_error, _id, context) => {
            context?.previous.forEach(([key, data]) => queryClient.setQueryData(key, data));
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useToggleComplete() {
    const queryClient = useQueryClient();

    return useMutation({
        ...WRITE,
        meta: { failure: "Could not save that tick." },
        mutationFn: async ({
            id,
            completed,
        }: {
            id: number;
            completed: boolean;
        }) => {
            const response = await workoutsApi.toggleComplete(realId(id), completed);
            return response.data;
        },
        onMutate: async ({ id, completed }) => {
            await queryClient.cancelQueries({ queryKey: ["workouts"] });
            await queryClient.cancelQueries({ queryKey: ["calendar"] });

            const previousWorkouts = queryClient.getQueriesData<Workout[]>({ queryKey: ["workouts"] });
            const previousCalendar = queryClient.getQueriesData<CalendarResponse>({ queryKey: ["calendar"] });

            // Mirror the server: completion derives the actuals from the
            // targets *as totals* (two 40s reps are 80s of work), and
            // uncompleting clears them (plan 0018).
            queryClient.setQueriesData<Workout[]>(
                { queryKey: ["workouts"] },
                (old) => old?.map((w) =>
                    w.doc_id === id
                        ? {
                            ...w,
                            completed_at: completed ? new Date().toISOString() : null,
                            ...(completed
                                ? derivedActuals(w)
                                : {
                                    completed_reps: null,
                                    actual_work_seconds: null,
                                    actual_rest_seconds: null,
                                    actual_rest_after_seconds: null,
                                    ended_early: false,
                                }),
                        }
                        : w
                )
            );

            // The calendar counts performed tiles only, so the tick moves the
            // day's count with it.
            let date: string | undefined;
            for (const [, data] of previousWorkouts) {
                date = data?.find((w) => w.doc_id === id)?.date;
                if (date) break;
            }
            if (date) bumpCalendar(queryClient, date, completed ? 1 : -1);

            return { previousWorkouts, previousCalendar };
        },
        onError: (_err, _vars, context) => {
            context?.previousWorkouts.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
            context?.previousCalendar?.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useSetDayMobility() {
    const queryClient = useQueryClient();

    return useMutation({
        ...WRITE,
        meta: { failure: "Could not change the mobility flags." },
        mutationFn: async ({ date, isMobility }: { date: string; isMobility: boolean }) => {
            const response = await workoutsApi.setDayMobility(date, isMobility);
            return response.data;
        },
        // Optimistic, like the per-set toggle: a bulk button that waits for a
        // round trip over a dozen sets reads as one that did not register.
        onMutate: async ({ date, isMobility }) => {
            await queryClient.cancelQueries({ queryKey: ["workouts"] });
            const previous = queryClient.getQueriesData<Workout[]>({
                queryKey: ["workouts"],
            });

            queryClient.setQueriesData<Workout[]>({ queryKey: ["workouts"] }, (old) =>
                old?.map((workout) =>
                    workout.date === date
                        ? { ...workout, is_mobility: isMobility }
                        : workout,
                ),
            );

            return { previous };
        },
        onError: (_error, _variables, context) => {
            context?.previous?.forEach(([key, data]) =>
                queryClient.setQueryData(key, data),
            );
        },
        // Which sets are flagged decides what the agent reads back, so the
        // mobility tab's last_session changes with this.
        onSettled: () => {
            refreshWhenIdle(queryClient);
            queryClient.invalidateQueries({ queryKey: ["mobility"] });
        },
    });
}

export function useMoveToDate() {
    const queryClient = useQueryClient();

    return useMutation({
        ...WRITE,
        meta: { failure: "Could not move the sets." },
        mutationFn: async ({
            sourceDate,
            targetDate,
        }: {
            sourceDate: string;
            targetDate: string;
        }) => {
            const response = await workoutsApi.moveToDate(sourceDate, targetDate);
            return response.data;
        },
        onMutate: async ({ sourceDate, targetDate }) => {
            await queryClient.cancelQueries({ queryKey: ["workouts"] });
            await queryClient.cancelQueries({ queryKey: ["calendar"] });

            const previousWorkouts = queryClient.getQueriesData<Workout[]>({ queryKey: ["workouts"] });
            const previousCalendar = queryClient.getQueriesData<CalendarResponse>({ queryKey: ["calendar"] });

            // Count performed tiles being moved — the calendar counts those
            // only, so planned tiles change nothing there (plan 0018).
            let movedCount = 0;

            queryClient.setQueriesData<Workout[]>(listsOf(sourceDate), (old) => {
                if (!old) return old;
                movedCount = old.filter(
                    (w) => w.date === sourceDate && w.completed_at,
                ).length;
                return old.filter((w) => w.date !== sourceDate);
            });

            if (movedCount > 0) {
                bumpCalendar(queryClient, sourceDate, -movedCount);
                bumpCalendar(queryClient, targetDate, movedCount);
            }

            return { previousWorkouts, previousCalendar };
        },
        onError: (_err, _vars, context) => {
            context?.previousWorkouts.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
            context?.previousCalendar.forEach(([queryKey, data]) => {
                queryClient.setQueryData(queryKey, data);
            });
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}

export function useCopyToDate() {
    const queryClient = useQueryClient();

    return useMutation({
        ...WRITE,
        meta: { failure: "Could not copy the sets." },
        mutationFn: async ({
            sourceDate,
            targetDate,
        }: {
            sourceDate: string;
            targetDate: string;
        }) => {
            const response = await workoutsApi.copyToDate(sourceDate, targetDate);
            return response.data;
        },
        onMutate: async () => {
            // Can't predict new IDs from server, just cancel queries to avoid races
            await queryClient.cancelQueries({ queryKey: ["workouts"] });
            await queryClient.cancelQueries({ queryKey: ["calendar"] });
        },
        onSettled: () => refreshWhenIdle(queryClient),
    });
}
