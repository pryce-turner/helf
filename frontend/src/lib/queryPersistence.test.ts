/** What is kept on the device, and what must not be. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PersistedClient } from "@tanstack/react-query-persist-client";

const store = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), del: vi.fn() }));
vi.mock("idb-keyval", () => store);

import { createQueryClient } from "./queryClient";
import { createPersister, PERSISTED_FOR_MS, shouldPersist } from "./queryPersistence";

const snapshot = { timestamp: 1, buster: "b", clientState: { queries: [], mutations: [] } } as PersistedClient;

beforeEach(() => {
    vi.useFakeTimers();
    vi.resetAllMocks();
    store.set.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

const query = (key: unknown[], status = "success") =>
    ({ queryKey: key, state: { status } }) as unknown as Parameters<typeof shouldPersist>[0];

it("keeps training data, and no lab results, doses or calories", () => {
    expect(shouldPersist(query(["workouts", { date: "2026-12-13" }]))).toBe(true);
    expect(shouldPersist(query(["upcoming"]))).toBe(true);
    expect(shouldPersist(query(["workouts"], "pending"))).toBe(false);
    for (const key of ["bloodwork", "stacks", "food", "something-new"]) {
        expect(shouldPersist(query([key]))).toBe(false);
    }
});

it("holds persisted queries in memory as long as on disk", () => {
    const client = createQueryClient();
    expect(client.getQueryDefaults(["workouts", { date: "x" }]).gcTime).toBe(PERSISTED_FOR_MS);
    expect(client.getQueryDefaults(["food", "day"]).gcTime).toBeUndefined();
});

it("writes the latest snapshot once, not every one", () => {
    const persister = createPersister(createQueryClient());
    persister.persistClient({ ...snapshot, timestamp: 1 });
    persister.persistClient({ ...snapshot, timestamp: 2 });
    vi.advanceTimersByTime(1000);
    expect(store.set).toHaveBeenCalledTimes(1);
    expect(store.set.mock.calls[0][1].timestamp).toBe(2);
});

it("does not save a change that is still being sent", () => {
    const client = createQueryClient();
    const mutating = vi.spyOn(client, "isMutating").mockReturnValue(1);
    createPersister(client).persistClient(snapshot);
    vi.advanceTimersByTime(3000);
    expect(store.set).not.toHaveBeenCalled();
    mutating.mockReturnValue(0);
    vi.advanceTimersByTime(1000);
    expect(store.set).toHaveBeenCalledTimes(1);
});

it("starts empty rather than waiting on storage that hangs or fails", async () => {
    const persister = createPersister(createQueryClient());
    store.get.mockReturnValue(new Promise(() => {}));
    const hung = persister.restoreClient();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await hung).toBeUndefined();

    store.get.mockRejectedValue(new Error("blocked"));
    expect(await persister.restoreClient()).toBeUndefined();
});
