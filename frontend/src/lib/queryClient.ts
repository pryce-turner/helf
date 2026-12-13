import { MutationCache, QueryClient } from "@tanstack/react-query";
import { PERSISTED, PERSISTED_FOR_MS } from "./queryPersistence";
import { setSaveFailure } from "./saveFailure";
import { UnsavedRowError } from "./tempIds";

export function createQueryClient(): QueryClient {
    const client: QueryClient = new QueryClient({
        mutationCache: new MutationCache({
            onError: (error, variables, _context, mutation) => {
                const message = mutation.meta?.failure;
                if (typeof message !== "string" || error instanceof UnsavedRowError) return;
                setSaveFailure({
                    message,
                    // The same write again, from the top: it repaints the
                    // change, and reports here again if it still fails.
                    retry: () => {
                        setSaveFailure(null);
                        client
                            .getMutationCache()
                            .build(client, mutation.options)
                            .execute(variables)
                            .catch(() => {});
                    },
                });
            },
        }),
        defaultOptions: {
            queries: {
                refetchOnWindowFocus: false,
                retry: 1,
                staleTime: 5 * 60 * 1000, // 5 minutes
            },
        },
    });
    // A query dropped from memory is dropped from the saved copy too, so what
    // is kept on the device has to outlive the default five minutes.
    for (const key of PERSISTED) {
        client.setQueryDefaults([key], { gcTime: PERSISTED_FOR_MS });
    }
    return client;
}
