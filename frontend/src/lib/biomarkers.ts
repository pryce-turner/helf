import type { BloodworkResult, BloodworkTest } from "@/types/bloodwork";

/** One result of one marker, placed in time. */
export interface MarkerPoint extends BloodworkResult {
    date: string;
    /** Local midnight of the test date, for a time axis. */
    t: number;
}

/** One marker's whole history, oldest first. Never empty. */
export interface MarkerSeries {
    metric: string;
    /** The lab's label without its parenthetical: "hs-CRP". */
    label: string;
    /** The lab's label in full. */
    fullLabel: string;
    unit: string | null;
    points: MarkerPoint[];
    latest: MarkerPoint;
    previous: MarkerPoint | null;
}

export interface MarkerGroup {
    title: string;
    markers: MarkerSeries[];
}

/**
 * The order markers are read in. Grouping is presentation only, so it lives
 * here and not in `metric_def`. Matched on the metric name's start, because
 * the rest of the name is the unit. A marker the lab adds later that no group
 * claims is shown under "Other", never dropped.
 */
const GROUPS: { title: string; prefixes: string[] }[] = [
    {
        title: "Lipids",
        prefixes: [
            "apob",
            "ldl_cholesterol",
            "hdl_cholesterol",
            "total_cholesterol_mg",
            "triglycerides_mg",
            "remnant_cholesterol",
            "ldl_apob_ratio",
            "total_cholesterol_hdl_ratio",
            "triglycerides_hdl_ratio",
        ],
    },
    {
        title: "Hormones",
        prefixes: ["total_testosterone", "free_testosterone", "shbg", "estrogen", "cortisol"],
    },
    { title: "Thyroid", prefixes: ["thyroid_stimulating_hormone", "free_t3", "free_t4"] },
    { title: "Metabolic", prefixes: ["fructosamine", "uric_acid", "glucose", "hba1c", "insulin"] },
    { title: "Kidney and liver", prefixes: ["creatinine", "egfr", "albumin", "ggt", "alkaline_phosphatase"] },
    { title: "Blood and inflammation", prefixes: ["hemoglobin", "hematocrit", "ferritin", "hs_crp"] },
    { title: "Vitamins", prefixes: ["vitamin_"] },
];

const timeOf = (date: string) => new Date(`${date}T00:00:00`).getTime();

const shortLabel = (marker: string) => marker.replace(/\s*\([^)]*\)/g, "").trim() || marker;

/** The API's tests (newest first) turned into one series per marker. */
export function markerSeries(tests: BloodworkTest[]): MarkerSeries[] {
    const byMetric = new Map<string, MarkerPoint[]>();
    for (const test of [...tests].sort((a, b) => a.date.localeCompare(b.date))) {
        for (const result of test.results) {
            const points = byMetric.get(result.metric) ?? [];
            points.push({ ...result, date: test.date, t: timeOf(test.date) });
            byMetric.set(result.metric, points);
        }
    }
    return [...byMetric].map(([metric, points]) => {
        const latest = points[points.length - 1];
        return {
            metric,
            label: shortLabel(latest.marker),
            fullLabel: latest.marker,
            unit: latest.unit,
            points,
            latest,
            previous: points[points.length - 2] ?? null,
        };
    });
}

/** Series under their group headings; empty groups are left out. */
export function groupMarkers(series: MarkerSeries[]): MarkerGroup[] {
    const left = new Set(series);
    const groups = GROUPS.map(({ title, prefixes }) => ({
        title,
        markers: prefixes.flatMap((prefix) => {
            const hits = [...left].filter((s) => s.metric.startsWith(prefix));
            hits.forEach((s) => left.delete(s));
            return hits;
        }),
    }));
    groups.push({
        title: "Other",
        markers: [...left].sort((a, b) => a.label.localeCompare(b.label)),
    });
    return groups.filter((g) => g.markers.length > 0);
}

/**
 * Whether the lab flagged a result. The lab's status decides, not the printed
 * range: it rates some results optimal outside that range (a low remnant
 * cholesterol), so the two do not always agree. The range decides only where
 * no status was reported.
 */
export function isOutOfRange(r: BloodworkResult): boolean {
    return r.status ? r.status === "outOfRange" : rangeSide(r) !== null;
}

/** Which side of the printed range a value is on; null inside it or unknown. */
export function rangeSide(r: BloodworkResult): "above" | "below" | null {
    if (r.value === null) return null;
    if (r.ref_high !== null && r.value > r.ref_high) return "above";
    if (r.ref_low !== null && r.value < r.ref_low) return "below";
    return null;
}

/** "Above range", "Optimal", or the lab's own word for a status not seen before. */
export function statusLabel(r: BloodworkResult): string {
    if (isOutOfRange(r)) {
        const side = rangeSide(r);
        return side === "above" ? "Above range" : side === "below" ? "Below range" : "Out of range";
    }
    if (!r.status) return "";
    const words = r.status.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** As the lab reported it: "<0.5" stays "<0.5". */
export const resultText = (r: BloodworkResult) => r.text_value ?? String(r.value);

/** The y axis: every result and both ends of the printed range, with headroom. */
export function valueDomain(points: MarkerPoint[], latest: BloodworkResult): [number, number] {
    const values = [...points.map((p) => p.value), latest.ref_low, latest.ref_high].filter(
        (v): v is number => v !== null,
    );
    const low = Math.min(...values);
    const high = Math.max(...values);
    const pad = (high - low || Math.abs(high) || 1) * 0.08;
    // No marker here goes negative, so neither does the axis.
    return [low >= 0 ? Math.max(0, low - pad) : low - pad, high + pad];
}

/**
 * Axis labels at the numbers that mean something: the ends of the range, then
 * the highest and lowest results where they are not on top of one of those.
 */
export function valueTicks(points: MarkerPoint[], latest: BloodworkResult): number[] {
    const [low, high] = valueDomain(points, latest);
    const gap = (high - low) * 0.15;
    const values = points.map((p) => p.value).filter((v): v is number => v !== null);
    const ticks: number[] = [];
    for (const v of [latest.ref_low, latest.ref_high, Math.max(...values), Math.min(...values)]) {
        if (v !== null && ticks.every((t) => Math.abs(t - v) >= gap)) ticks.push(v);
    }
    return ticks.sort((a, b) => a - b);
}
