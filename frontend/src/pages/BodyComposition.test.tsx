/**
 * The body page: stats, charts and the measurement log. Pairing and reading
 * the scale moved to Settings (plan 0028) and are tested in
 * `Settings.test.tsx`; what stays here is the last-reading tile and its link
 * to Settings when the scale has never been paired.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import BodyComposition, { formatChartValue } from "./BodyComposition";
import { bodyCompositionApi } from "@/lib/api";
import * as scale from "@/lib/scale";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return {
        ...actual,
        bodyCompositionApi: {
            getAll: vi.fn(),
            getStats: vi.fn(),
            getTrends: vi.fn(),
            syncBodySpec: vi.fn(),
            syncScale: vi.fn(),
            delete: vi.fn(),
        },
    };
});

const api = vi.mocked(bodyCompositionApi);

const STATS = {
    total_measurements: 2,
    latest_weight: 188.4,
    latest_body_fat: 18.5,
    latest_muscle_mass: 38.7,
    latest_source: "openscale",
    weight_change: -1.6,
    body_fat_change: -0.2,
    muscle_mass_change: 0.1,
    primary_source: "openscale",
    first_date: "2026-08-19",
    latest_date: "2026-08-20",
};

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    api.getStats.mockResolvedValue({ data: STATS } as never);
    api.getTrends.mockResolvedValue({
        data: { dates: [], weights: [], body_fats: [], muscle_masses: [], water_pcts: [], sources: [] },
    } as never);
    api.getAll.mockResolvedValue({ data: [] } as never);
    api.delete.mockResolvedValue({ data: {} } as never);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const withBluetooth = (present: boolean) =>
    vi.spyOn(scale, "isSupported").mockReturnValue(present);

const measurement = (
    doc_id: number,
    timestamp: string,
    created_at: string,
    weight: number,
) => ({
    doc_id,
    timestamp,
    created_at,
    date: timestamp.slice(0, 10),
    source: "openscale",
    weight,
    weight_unit: "lbs",
    body_fat_pct: null,
    muscle_mass: null,
    water_pct: null,
    bone_mass_kg: null,
    bmi: 31,
    visceral_fat: null,
    metabolic_age: null,
    protein_pct: null,
});

it("asks for the log in ingestion order, not observed order", async () => {
    // The whole reason the table exists: a reset scale files a reading years
    // out of place, and observed order buries it mid-history.
    withBluetooth(false);
    api.getAll.mockResolvedValue({
        data: [measurement(155, "2025-01-01T12:00:36", "2026-08-20T11:33:44", 197.89)],
    } as never);
    renderPage(<BodyComposition />, "/progress/body");

    await screen.findByText(/All measurements/i);
    expect(api.getAll).toHaveBeenCalledWith(
        expect.objectContaining({ sort: "ingested" }),
    );
});

it("shows both timestamps so a bad clock is visible", async () => {
    withBluetooth(false);
    api.getAll.mockResolvedValue({
        data: [measurement(155, "2025-01-01T12:00:36", "2026-08-20T11:33:44", 197.89)],
    } as never);
    renderPage(<BodyComposition />, "/progress/body");

    await screen.findByText("2025-01-01 12:00");
    expect(screen.getByText("2026-08-20 11:33")).toBeInTheDocument();
    expect(screen.getByText("197.9")).toBeInTheDocument();
});

it("takes two taps to delete, and never a browser dialog", async () => {
    // A native confirm() blocks the whole page and cannot be dismissed by
    // anything driving the browser. Two taps is also harder to do by accident.
    withBluetooth(false);
    api.getAll.mockResolvedValue({
        data: [measurement(156, "2026-08-20T11:34:37", "2026-08-20T11:36:08", 198.06)],
    } as never);
    const user = userEvent.setup();
    renderPage(<BodyComposition />, "/progress/body");

    await user.click(await screen.findByRole("button", { name: /Delete/i }));
    expect(api.delete).not.toHaveBeenCalled();

    expect(screen.getByRole("button", { name: /Cancel/i })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Delete$/i }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith(156));
});

it("cancelling leaves the row alone", async () => {
    withBluetooth(false);
    api.getAll.mockResolvedValue({
        data: [measurement(156, "2026-08-20T11:34:37", "2026-08-20T11:36:08", 198.06)],
    } as never);
    const user = userEvent.setup();
    renderPage(<BodyComposition />, "/progress/body");

    await user.click(await screen.findByRole("button", { name: /Delete/i }));
    await user.click(screen.getByRole("button", { name: /Cancel/i }));

    expect(api.delete).not.toHaveBeenCalled();
    expect(screen.getByText("198.1")).toBeInTheDocument();
});

it("renders nothing at all when there are no measurements", async () => {
    withBluetooth(false);
    api.getAll.mockResolvedValue({ data: [] } as never);
    renderPage(<BodyComposition />, "/progress/body");

    await screen.findByText(/Current weight/i);
    expect(screen.queryByText(/All measurements/i)).not.toBeInTheDocument();
});

it("carries the measurement count on the table rather than in a tile", async () => {
    // It was a quarter of the stats grid for a number you read once. The tile
    // it vacated went to the drain button; the count went to the one thing it
    // is actually about.
    withBluetooth(false);
    api.getAll.mockResolvedValue({
        data: [measurement(156, "2026-08-20T11:34:37", "2026-08-20T11:36:08", 198.06)],
    } as never);
    renderPage(<BodyComposition />, "/progress/body");

    await screen.findByText(/All measurements/i);
    expect(screen.getByText(/2 total/)).toBeInTheDocument();
    expect(screen.queryByText(/Total Measurements/i)).not.toBeInTheDocument();
});

it("points to Settings from the empty state", async () => {
    // The empty state tells you to read the scale or import a scan; both
    // controls are on Settings now, so it has to say where.
    withBluetooth(true);
    api.getStats.mockResolvedValue({ data: null } as never);
    renderPage(<BodyComposition />, "/progress/body");

    await screen.findByText(/NO DATA YET/i);
    expect(screen.getByText("Settings", { selector: "a" })).toHaveAttribute("href", "/settings");
});

it("shows the last reading as a plain stat, not a button", async () => {
    withBluetooth(true);
    localStorage.setItem("helf.scale.credentials", JSON.stringify({ consentCode: 1234 }));
    renderPage(<BodyComposition />, "/progress/body");

    await screen.findByText("Last reading");
    expect(screen.getByText("Aug 20")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Read scale/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Pair the scale/i })).not.toBeInTheDocument();
});

it("links the last-reading tile to Settings when the scale is unpaired", async () => {
    withBluetooth(true);
    renderPage(<BodyComposition />, "/progress/body");

    const link = await screen.findByRole("link", { name: /Pair the scale in Settings/i });
    expect(link).toHaveAttribute("href", "/settings#scale");
});

it("does not offer to pair where Web Bluetooth is absent", async () => {
    withBluetooth(false);
    renderPage(<BodyComposition />, "/progress/body");

    await screen.findByText("Last reading");
    expect(screen.queryByRole("link", { name: /Pair the scale/i })).not.toBeInTheDocument();
});

describe("formatChartValue", () => {
    it("survives the array Recharts hands a scatter series", () => {
        // The actual crash: `value.toFixed is not a function`, thrown during
        // render from a tooltip formatter, which unmounted the whole tree and
        // left a black page recoverable only by reloading.
        expect(formatChartValue([1758240000000, 197.89], " lbs", "Scale")).toEqual([
            "197.9 lbs",
            "Scale",
        ]);
    });

    it("formats a plain number", () => {
        expect(formatChartValue(191.32, " lbs", "Scale")).toEqual(["191.3 lbs", "Scale"]);
        expect(formatChartValue(23.7, "%", "Body Fat")).toEqual(["23.7%", "Body Fat"]);
    });

    it("coerces the string form Recharts also permits", () => {
        expect(formatChartValue("18.5", "%", "DEXA")).toEqual(["18.5%", "DEXA"]);
    });

    it("says N/A rather than throwing on anything non-numeric", () => {
        // A gap in a series is normal here — DEXA is quarterly against a
        // near-daily scale — so this path runs constantly.
        for (const bad of [null, undefined, "", "n/a", NaN, {}, []]) {
            expect(formatChartValue(bad, "%", "Water")).toEqual(["N/A", "Water"]);
        }
    });

    it("keeps the series label, which names the instrument", () => {
        // Body composition must never be read without knowing which instrument
        // produced it, so the label matters as much as the number.
        expect(formatChartValue(null, "%", "DEXA")[1]).toBe("DEXA");
        expect(formatChartValue(17.3, "%", "DEXA")[1]).toBe("DEXA");
    });
});

describe("trendline slider", () => {
    const TRENDS = {
        dates: ["2026-08-01", "2026-08-03", "2026-08-03", "2026-08-10", "2026-08-20"],
        weights: [190.2, 189.6, 190.4, 188.8, 187.9],
        body_fat_pcts: [24.1, 23.9, 24.3, 23.6, 23.2],
        muscle_masses: [38.5, 38.6, 38.4, 38.7, 38.9],
        water_pcts: [55.1, 55.3, 55.0, 55.4, 55.6],
        sources: ["openscale", "openscale", "openscale", "openscale", "openscale"],
    };

    it("moves between a straight line and every day, and remembers where it was", async () => {
        api.getTrends.mockResolvedValue({ data: TRENDS } as never);
        const { unmount } = renderPage(<BodyComposition />, "/progress/body");

        const slider = await screen.findByRole("slider", { name: /Trendline/i });
        expect(slider).toHaveValue("60");

        // aria-valuetext is what is announced, and the label shows the same.
        fireEvent.change(slider, { target: { value: "0" } });
        expect(slider).toHaveAttribute("aria-valuetext", "Straight line");
        fireEvent.change(slider, { target: { value: "100" } });
        expect(slider).toHaveAttribute("aria-valuetext", "Every day");
        fireEvent.change(slider, { target: { value: "70" } });
        expect(slider.getAttribute("aria-valuetext")).toMatch(/^±\d+ days?$/);

        unmount();
        renderPage(<BodyComposition />, "/progress/body");
        expect(
            await screen.findByRole("slider", { name: /Trendline/i }),
        ).toHaveValue("70");
    });

    it("states each line's straight-fit change, whatever the slider shows", async () => {
        api.getTrends.mockResolvedValue({ data: TRENDS } as never);
        renderPage(<BodyComposition />, "/progress/body");
        const slider = await screen.findByRole("slider", { name: /Trendline/i });

        // Least-squares slope x 19 days. Endpoints alone would say -2.3 lbs,
        // -0.9% and +0.4%; the fit uses all five readings.
        for (const value of ["0", "60", "100"]) {
            fireEvent.change(slider, { target: { value } });
            expect(screen.getByText("\u22122.4 lbs")).toBeInTheDocument();
            // Body fat fell, which is good; muscle rose, which is good.
            expect(screen.getByText("\u22121.0%")).toHaveStyle({ color: "var(--success)" });
            expect(screen.getByText("+0.4%")).toHaveStyle({ color: "var(--success)" });
            expect(screen.getAllByText("19 days")).toHaveLength(4);
        }
    });

    it("plots the scale's body fat on the DEXA scale when a scan anchors it", async () => {
        // The API serves raw readings only; the page does the shift.
        let id = 0;
        const raw = (date: string, source: string, fat: number) => ({
            ...measurement(++id, `${date}T08:00:00`, `${date}T09:00:00`, 190),
            source,
            body_fat_pct: fat,
        });
        api.getAll.mockResolvedValue({
            data: [
                raw("2026-08-20", "openscale", 23.2),
                raw("2026-08-01", "bodyspec", 18.1),
                raw("2026-08-01", "openscale", 24.1),
            ],
        } as never);
        api.getTrends.mockResolvedValue({ data: TRENDS } as never);
        api.getStats.mockResolvedValue({
            data: { ...STATS, latest_body_fat: 23.2 },
        } as never);
        renderPage(<BodyComposition />, "/progress/body");

        expect(await screen.findByText("DEXA-anchored")).toBeInTheDocument();
        // 23.2 - 6.0, on the tile and in the log; the raw 23.2 stays beside it.
        expect(await screen.findAllByText("17.2")).not.toHaveLength(0);
        expect(screen.getAllByText("23.2").length).toBeGreaterThan(0);
        expect(screen.getByText(/anchored to DEXA: \u22126\.0 points from the Aug 1, 2026 scan/)).toBeInTheDocument();
        // A constant shift leaves the fitted change alone.
        expect(screen.getByText("\u22121.0%")).toBeInTheDocument();
    });

    it("says nothing about an anchor when there is none", async () => {
        api.getTrends.mockResolvedValue({ data: TRENDS } as never);
        renderPage(<BodyComposition />, "/progress/body");
        await screen.findByRole("slider", { name: /Trendline/i });
        expect(screen.queryByText("DEXA-anchored")).not.toBeInTheDocument();
        expect(screen.queryByText(/anchored to DEXA/)).not.toBeInTheDocument();
    });

    it("is not offered when there is nothing to fit", async () => {
        renderPage(<BodyComposition />, "/progress/body");
        await screen.findByText(/Nothing measured in this period/i);
        expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    });
});
