/**
 * Progress › Biomarkers (plan 0035). Synthetic results only.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import { bloodworkApi } from "@/lib/api";
import { groupMarkers, isOutOfRange, markerSeries, statusLabel, valueDomain, valueTicks } from "@/lib/biomarkers";
import type { BloodworkResult, BloodworkTest } from "@/types/bloodwork";
import Biomarkers from "./Biomarkers";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return { ...actual, bloodworkApi: { list: vi.fn(), importFile: vi.fn() } };
});

// jsdom has no layout, so the charts themselves are not tested here.
vi.mock("recharts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("recharts")>();
    return { ...actual, ResponsiveContainer: () => <div data-testid="chart" /> };
});

const list = vi.mocked(bloodworkApi.list);

const result = (over: Partial<BloodworkResult>): BloodworkResult => ({
    metric: "apob_mg_dl",
    marker: "ApoB",
    value: 80,
    text_value: null,
    unit: "mg/dL",
    ref_low: 0,
    ref_high: 90,
    reference_range: "0 - 90",
    status: "average",
    ...over,
});

const crp = (over: Partial<BloodworkResult> = {}) =>
    result({
        metric: "hs_crp_mg_l",
        marker: "hs-CRP (High-Sensitivity C-Reactive Protein)",
        value: 0.5,
        text_value: "<0.5",
        unit: "mg/L",
        ref_high: 3,
        reference_range: "0 - 3.0",
        status: "optimal",
        ...over,
    });

// As the API sends them: newest first.
const TESTS: BloodworkTest[] = [
    { date: "2026-02-10", results: [result({ value: 100, status: "outOfRange" })] },
    { date: "2026-01-10", results: [result({ value: 85 }), crp()] },
];

const serve = (tests: BloodworkTest[]) =>
    list.mockResolvedValue({ data: tests } as Awaited<ReturnType<typeof bloodworkApi.list>>);

beforeEach(() => {
    vi.clearAllMocks();
});

it("shows each marker's latest result, its flag and the one before", async () => {
    serve(TESTS);
    renderPage(<Biomarkers />);

    const apob = within(await screen.findByRole("group", { name: "ApoB" }));
    expect(apob.getByText("100 mg/dL")).toBeInTheDocument();
    expect(apob.getByText("Above range")).toBeInTheDocument();
    expect(apob.getByText("Was 85 on Jan 10 · Range 0 - 90 mg/dL")).toBeInTheDocument();

    // Not in the latest test, so it says when it was measured.
    const inflammation = within(screen.getByRole("group", { name: /hs-CRP/ }));
    expect(inflammation.getByText("<0.5 mg/L")).toBeInTheDocument();
    expect(inflammation.getByText("Last tested Jan 10 · Range 0 - 3.0 mg/L")).toBeInTheDocument();
});

it("narrows to the markers out of range", async () => {
    serve(TESTS);
    renderPage(<Biomarkers />);
    await userEvent.click(await screen.findByRole("button", { name: "Out of range 1" }));
    expect(screen.getByRole("group", { name: "ApoB" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: /hs-CRP/ })).not.toBeInTheDocument();
});

it("lists every result in the table view", async () => {
    serve(TESTS);
    renderPage(<Biomarkers />);
    await userEvent.click(await screen.findByRole("button", { name: "Table" }));
    const row = within(screen.getByRole("row", { name: /ApoB/ }));
    expect(row.getAllByRole("cell").map((c) => c.textContent)).toEqual(["0 - 90", "100", "85"]);
    expect(row.getByLabelText("Above range")).toBeInTheDocument();
});

it("points at the import when there is nothing yet", async () => {
    serve([]);
    renderPage(<Biomarkers />);
    expect(await screen.findByRole("link", { name: "Settings › Bloodwork" })).toHaveAttribute(
        "href",
        "/settings#bloodwork",
    );
});

it("says so when the results cannot be loaded", async () => {
    list.mockRejectedValue(new Error("down"));
    renderPage(<Biomarkers />);
    expect(await screen.findByText("Could not load the results.")).toBeInTheDocument();
});

it("takes the lab's rating over the printed range", () => {
    const low = result({ value: 10, ref_low: 20, ref_high: 24, status: "optimal" });
    expect(isOutOfRange(low)).toBe(false);
    expect(statusLabel(low)).toBe("Optimal");
    expect(isOutOfRange({ ...low, status: null })).toBe(true);
    expect(statusLabel({ ...low, status: null })).toBe("Below range");
});

it("keeps a marker no group claims, under Other", () => {
    const groups = groupMarkers(
        markerSeries([{ date: "2026-01-10", results: [result({}), result({ metric: "zinc_ug_dl", marker: "Zinc" })] }]),
    );
    expect(groups.map((g) => [g.title, g.markers.map((m) => m.label)])).toEqual([
        ["Lipids", ["ApoB"]],
        ["Other", ["Zinc"]],
    ]);
});

it("fits the axis to the results and the range, never below zero", () => {
    const [series] = markerSeries([{ date: "2026-01-10", results: [result({ value: 150 })] }]);
    expect(valueDomain(series.points, series.latest)).toEqual([0, 162]);
    expect(valueTicks(series.points, series.latest)).toEqual([0, 90, 150]);
});
