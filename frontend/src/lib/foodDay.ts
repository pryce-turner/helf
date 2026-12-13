import { format } from "date-fns";
import type { Food, FoodDay, FoodDaySummary, FoodLogCreate, FoodLogEntry } from "@/types/food";

/**
 * A food day with an entry added or taken away before the server has answered,
 * by the server's own arithmetic. Its answer replaces this a moment later.
 */

const MACROS = ["kcal", "protein_g", "carb_g", "fat_g"] as const;

const round = (value: number) => Math.round(value * 100) / 100;

/** Local wall-clock time: `food_log.date` is the first ten characters. */
export const localNow = () => format(new Date(), "yyyy-MM-dd'T'HH:mm:ss");

/** A per-serving amount times servings; unknown stays unknown. */
export const scaled = (perServing: number | null, servings: number) =>
    perServing === null ? null : round(perServing * servings);

export function pendingEntry(
    doc_id: number,
    entry: FoodLogCreate & { consumed_at: string },
    food?: Food,
): FoodLogEntry {
    const amount = (perServing: number | null | undefined) =>
        scaled(perServing ?? null, entry.servings);
    return {
        doc_id,
        consumed_at: entry.consumed_at,
        date: entry.consumed_at.slice(0, 10),
        servings: entry.servings,
        meal: entry.meal ?? null,
        food_id: food?.doc_id ?? 0,
        name: food?.name ?? entry.food?.name ?? "",
        brand: food?.brand ?? entry.food?.brand ?? "",
        kind: "food",
        serving_desc: food?.serving_desc ?? null,
        kcal: amount(food?.kcal_per_serving),
        protein_g: amount(food?.protein_g),
        carb_g: amount(food?.carb_g),
        fat_g: amount(food?.fat_g),
        ...(food ? {} : { saving: true }),
    };
}

/** The totals with an entry counted in (1) or out (-1). */
function withEntry(totals: FoodDaySummary, entry: FoodLogEntry, sign: 1 | -1): FoodDaySummary {
    const next = { ...totals, entries: Math.max(0, totals.entries + sign) };
    // Nothing logged at all is blank, not zero.
    const blank = next.entries === 0 && next.supplements_taken === 0;
    for (const macro of MACROS) {
        next[macro] = blank ? null : round((totals[macro] ?? 0) + sign * (entry[macro] ?? 0));
    }
    if (MACROS.some((macro) => entry[macro] === null)) {
        next.foods_missing_macros = Math.max(0, totals.foods_missing_macros + sign);
    }
    return next;
}

export const addEntry = (day: FoodDay, entry: FoodLogEntry): FoodDay => ({
    ...day,
    entries: [...day.entries, entry],
    totals: entry.saving ? day.totals : withEntry(day.totals, entry, 1),
});

export function removeEntry(day: FoodDay, id: number): FoodDay {
    const entry = day.entries.find((e) => e.doc_id === id);
    if (!entry) return day;
    return {
        ...day,
        entries: day.entries.filter((e) => e !== entry),
        totals: entry.saving ? day.totals : withEntry(day.totals, entry, -1),
    };
}
