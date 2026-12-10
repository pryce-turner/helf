import { describe, expect, it } from "vitest";
import { buildAnchors, calibratedBodyFat, offsetOn } from "./bodyFatCalibration";

const m = (date: string, source: string, body_fat_pct: number | null) => ({
    date,
    source,
    body_fat_pct,
});

describe("buildAnchors", () => {
    it("takes the plain gap from a lone same-day reading", () => {
        const [a] = buildAnchors([m("2026-03-10", "openscale", 23.4), m("2026-03-10", "bodyspec", 17.25)]);
        expect(a.offset).toBeCloseTo(-6.15);
        expect(a.scaleReadings).toBe(1);
    });

    it("weights nearby readings down with distance and ignores the far ones", () => {
        const [a] = buildAnchors([
            m("2026-03-10", "openscale", 24),
            m("2026-03-13", "openscale", 22),
            m("2026-03-30", "openscale", 99),
            m("2026-03-10", "bodyspec", 18),
        ]);
        const w = 1 - 3 / 8;
        const baseline = (24 + 22 * w) / (1 + w);
        expect(a.scaleBodyFat).toBeCloseTo(baseline);
        expect(a.scaleReadings).toBe(2);
        expect(a.offset).toBeCloseTo(18 - baseline);
    });

    it("skips a scan with no scale reading near it, and never treats manual as the scale", () => {
        expect(buildAnchors([m("2026-01-01", "openscale", 23), m("2026-03-10", "bodyspec", 17)])).toEqual([]);
        expect(buildAnchors([m("2026-03-10", "manual", 30), m("2026-03-10", "bodyspec", 17)])).toEqual([]);
    });

    it("reproduces the real two scans", () => {
        // Same-day pairs from helf.db: March read 6.15 high, December 5.58.
        const anchors = buildAnchors([
            m("2026-03-10", "openscale", 23.4),
            m("2026-03-10", "bodyspec", 17.25),
            m("2026-12-10", "openscale", 24.4),
            m("2026-12-10", "bodyspec", 18.82),
        ]);
        expect(anchors.map((a) => a.date)).toEqual(["2026-03-10", "2026-12-10"]);
    });
});

describe("offsetOn", () => {
    const anchors = buildAnchors([
        m("2026-01-01", "openscale", 24),
        m("2026-01-01", "bodyspec", 18),
        m("2026-01-11", "openscale", 24),
        m("2026-01-11", "bodyspec", 19),
    ]);

    it("interpolates between scans", () => {
        expect(offsetOn(anchors, "2026-01-06")).toBeCloseTo(-5.5);
    });
    it("holds the first scan before it and the last after it", () => {
        expect(offsetOn(anchors, "2025-06-01")).toBeCloseTo(-6);
        expect(offsetOn(anchors, "2027-06-01")).toBeCloseTo(-5);
    });
    it("has nothing to say without a scan", () => {
        expect(offsetOn([], "2026-01-01")).toBeNull();
    });
});

describe("calibratedBodyFat", () => {
    const anchors = buildAnchors([m("2026-03-10", "openscale", 24), m("2026-03-10", "bodyspec", 18)]);

    it("shifts a scale reading and leaves a scan as it is", () => {
        expect(calibratedBodyFat(anchors, "openscale", "2026-04-01", 25)).toBeCloseTo(19);
        expect(calibratedBodyFat(anchors, "bodyspec", "2026-03-10", 18)).toBe(18);
    });
    it("claims nothing without an anchor or for other instruments", () => {
        expect(calibratedBodyFat([], "openscale", "2026-04-01", 25)).toBeNull();
        expect(calibratedBodyFat(anchors, "manual", "2026-04-01", 25)).toBeNull();
        expect(calibratedBodyFat(anchors, "openscale", "2026-04-01", null)).toBeNull();
    });
});
