/** Logging shows at once, and never with a number nobody knows yet. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { foodApi, stacksApi } from "@/lib/api";
import { useDeleteFoodLog, useLogFood } from "./useFood";
import { useLogStack } from "./useStacks";
import type { Food, FoodDay, FoodLogEntry } from "@/types/food";
import type { Stack } from "@/types/stack";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return {
        ...actual,
        foodApi: { log: vi.fn(), deleteLog: vi.fn() },
        stacksApi: { log: vi.fn() },
    };
});

const KEY = ["food", "day", "2026-12-13"];
const MANGO = {
    doc_id: 9, name: "Mango", brand: "", kind: "food", serving_desc: null,
    kcal_per_serving: 60, protein_g: 1, carb_g: 15, fat_g: null, created_at: "",
} as Food;
const eggs = { doc_id: 1, kcal: 140, protein_g: 12, carb_g: 1, fat_g: 10, kind: "food" } as FoodLogEntry;
const DAY: FoodDay = {
    date: "2026-12-13",
    totals: {
        date: "2026-12-13", kcal: 140, protein_g: 12, carb_g: 1, fat_g: 10, entries: 1,
        foods_missing_macros: 0, supplements_taken: 0, kcal_target: 2700,
    },
    entries: [eggs],
};
const entry = { servings: 2, meal: "snack" as const, consumed_at: "2026-12-13T15:00:00" };

let client: QueryClient;
const mount = <T,>(hook: () => T) =>
    renderHook(hook, {
        wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
const day = () => client.getQueryData<FoodDay>(KEY)!;
const never = () => new Promise<never>(() => {});

beforeEach(() => {
    vi.clearAllMocks();
    client = new QueryClient();
    client.setQueryData(KEY, DAY);
});

it("counts a food from the catalog straight away", async () => {
    vi.mocked(foodApi.log).mockReturnValue(never());
    const { result } = mount(useLogFood);
    act(() => result.current.mutate({ entry: { ...entry, food_id: 9 }, food: MANGO }));
    await waitFor(() => expect(day().entries).toHaveLength(2));
    expect(day().totals).toMatchObject({ kcal: 260, protein_g: 14, carb_g: 31, fat_g: 10, entries: 2, foods_missing_macros: 1 });
    expect(foodApi.log).toHaveBeenCalledWith({ ...entry, food_id: 9 });
});

it("lists a newly typed food as saving and leaves the totals alone", async () => {
    vi.mocked(foodApi.log).mockReturnValue(never());
    const { result } = mount(useLogFood);
    act(() => result.current.mutate({ entry: { ...entry, food: { name: "Stew", kcal_per_serving: 400 } } }));
    await waitFor(() => expect(day().entries[1]).toMatchObject({ name: "Stew", saving: true, kcal: null }));
    expect(day().totals).toEqual(DAY.totals);
});

it("puts the day back when logging fails", async () => {
    vi.mocked(foodApi.log).mockRejectedValue(new Error("offline"));
    const { result } = mount(useLogFood);
    act(() => result.current.mutate({ entry: { ...entry, food_id: 9 }, food: MANGO }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(day()).toEqual(DAY);
});

it("takes a deleted entry out of the totals, to blank when it was the last", async () => {
    vi.mocked(foodApi.deleteLog).mockReturnValue(never());
    const { result } = mount(useDeleteFoodLog);
    act(() => result.current.mutate(1));
    await waitFor(() => expect(day().entries).toHaveLength(0));
    expect(day().totals).toMatchObject({ kcal: null, protein_g: null, entries: 0, kcal_target: 2700 });
});

const MORNING = {
    doc_id: 3, name: "Morning", taken_today: false, last_taken: null,
    items: [{ food_id: 20, name: "Omega-3", servings: 2, kcal_per_serving: 10, kind: "supplement" }],
} as unknown as Stack;

it("marks a group taken at once, lists its doses, and undoes both on failure", async () => {
    let fail!: (e: Error) => void;
    vi.mocked(stacksApi.log).mockReturnValue(new Promise((_, reject) => { fail = reject; }) as never);
    const recent = ["food", "log", "recent", "supplement", 50];
    client.setQueryData(["stacks"], [MORNING]);
    client.setQueryData(recent, []);
    const { result } = mount(useLogStack);
    act(() => result.current.mutate(3));
    const stack = () => client.getQueryData<Stack[]>(["stacks"])![0];
    await waitFor(() => expect(stack().taken_today).toBe(true));
    expect(client.getQueryData(recent)).toMatchObject([{ name: "Omega-3", servings: 2, kcal: 20 }]);

    act(() => fail(new Error("offline")));
    await waitFor(() => expect(stack().taken_today).toBe(false));
    expect(client.getQueryData(recent)).toEqual([]);
});
