import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { exercisesApi, categoriesApi } from '@/lib/api';
import type { Exercise, ExerciseCreate, ExerciseUpdate, CategoryCreate, SeedExercisesResponse } from '@/types/exercise';

export function useExercises() {
  return useQuery({
    queryKey: ['exercises'],
    queryFn: async () => {
      const response = await exercisesApi.getAll();
      return response.data;
    },
  });
}

export function useRecentExercises(limit: number = 10) {
  return useQuery({
    queryKey: ['exercises', 'recent', limit],
    queryFn: async () => {
      const response = await exercisesApi.getRecent(limit);
      return response.data;
    },
  });
}

export function useExercise(name: string) {
  return useQuery({
    queryKey: ['exercises', name],
    queryFn: async () => {
      const response = await exercisesApi.getByName(name);
      return response.data;
    },
    enabled: !!name,
  });
}

export function useCreateExercise() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (exercise: ExerciseCreate) => {
      const response = await exercisesApi.create(exercise);
      return response.data;
    },
    onMutate: async (newExercise) => {
      await queryClient.cancelQueries({ queryKey: ['exercises'] });

      const previousExercises = queryClient.getQueriesData<Exercise[]>({ queryKey: ['exercises'] });

      const optimisticExercise: Exercise = {
        doc_id: -Date.now(),
        name: newExercise.name,
        category: newExercise.category,
        form: newExercise.form ?? null,
        application: newExercise.application ?? null,
        rating: newExercise.rating ?? null,
        movement_break_enabled: newExercise.movement_break_enabled ?? false,
        each_side: newExercise.each_side ?? false,
        reps_enabled: newExercise.reps_enabled ?? true,
        default_reps: newExercise.default_reps ?? null,
        weight_enabled: newExercise.weight_enabled ?? true,
        default_weight_lb: newExercise.default_weight_lb ?? null,
        distance_enabled: newExercise.distance_enabled ?? false,
        default_distance: newExercise.default_distance ?? null,
        default_distance_unit: newExercise.default_distance_unit ?? null,
        time_enabled: newExercise.time_enabled ?? false,
        default_work_seconds: newExercise.default_work_seconds ?? null,
        default_rest_seconds: newExercise.default_rest_seconds ?? null,
        default_rest_after_seconds: newExercise.default_rest_after_seconds ?? null,
        last_used: null,
        use_count: 0,
        created_at: new Date().toISOString(),
      };

      queryClient.setQueriesData<Exercise[]>(
        { queryKey: ['exercises'] },
        (old) => old ? [...old, optimisticExercise] : [optimisticExercise]
      );

      return { previousExercises };
    },
    onError: (_err, _newExercise, context) => {
      context?.previousExercises.forEach(([queryKey, data]) => {
        queryClient.setQueryData(queryKey, data);
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['exercises'] });
    },
  });
}

export function useUpdateExercise() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, data }: { id: number; data: ExerciseUpdate }) => {
      const response = await exercisesApi.update(id, data);
      return response.data;
    },
    onMutate: async ({ id, data }) => {
      await queryClient.cancelQueries({ queryKey: ['exercises'] });

      const previousExercises = queryClient.getQueriesData<Exercise[]>({ queryKey: ['exercises'] });

      queryClient.setQueriesData<Exercise[]>(
        { queryKey: ['exercises'] },
        (old) => old?.map((e) =>
          e.doc_id === id ? { ...e, ...data } : e
        )
      );

      return { previousExercises };
    },
    onError: (_err, _vars, context) => {
      context?.previousExercises.forEach(([queryKey, data]) => {
        queryClient.setQueryData(queryKey, data);
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['exercises'] });
    },
  });
}

export function useDeleteExercise() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: number) => {
      await exercisesApi.delete(id);
    },
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: ['exercises'] });

      const previousExercises = queryClient.getQueriesData<Exercise[]>({ queryKey: ['exercises'] });

      queryClient.setQueriesData<Exercise[]>(
        { queryKey: ['exercises'] },
        (old) => old?.filter((e) => e.doc_id !== id)
      );

      return { previousExercises };
    },
    onError: (_err, _id, context) => {
      context?.previousExercises.forEach(([queryKey, data]) => {
        queryClient.setQueryData(queryKey, data);
      });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['exercises'] });
    },
  });
}

export function useSeedExercises() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (): Promise<SeedExercisesResponse> => {
      const response = await exercisesApi.seed();
      return response.data;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['exercises'] });
      queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
  });
}

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: async () => {
      const response = await categoriesApi.getAll();
      return response.data;
    },
  });
}

export function useCategory(name: string) {
  return useQuery({
    queryKey: ['categories', name],
    queryFn: async () => {
      const response = await categoriesApi.getByName(name);
      return response.data;
    },
    enabled: !!name,
  });
}

export function useCategoryExercises(name: string) {
  return useQuery({
    queryKey: ['categories', name, 'exercises'],
    queryFn: async () => {
      const response = await categoriesApi.getExercises(name);
      return response.data;
    },
    enabled: !!name,
  });
}

export function useCreateCategory() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (category: CategoryCreate) => {
      const response = await categoriesApi.create(category);
      return response.data;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['categories'] });
    },
  });
}

/**
 * The movement break pool: movements that need no equipment, with their default bout.
 *
 * Fetched once and shuffled client-side. A round trip per shuffle would put a
 * network wait between the thought and the movement, which is the whole thing
 * this is for.
 */
export function useMovementBreakPool() {
  return useQuery({
    queryKey: ['exercises', 'movement-breaks'],
    queryFn: async () => {
      const response = await exercisesApi.getMovementBreaks();
      return response.data;
    },
  });
}
