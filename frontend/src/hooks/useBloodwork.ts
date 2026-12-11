import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { bloodworkApi } from '@/lib/api';

/** Every test held, newest first (plan 0035). */
export function useBloodworkTests() {
  return useQuery({
    queryKey: ['bloodwork'],
    queryFn: async () => (await bloodworkApi.list()).data,
  });
}

/** Upload one zip or CSV; the server unzips, parses and dedups. */
export function useImportBloodwork() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (file: File) => (await bloodworkApi.importFile(file)).data,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['bloodwork'] });
    },
  });
}
