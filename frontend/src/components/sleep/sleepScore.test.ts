import { describe, expect, it } from "vitest";
import type { SleepSummary } from "@/lib/api";
import { sleepBand, sleepScore } from "./sleepScore";

const night = (over: Partial<SleepSummary>): SleepSummary => ({
    scored_minutes: 500,
    sleep_minutes: 480,
    rem_minutes: 110,
    efficiency: 0.95,
    ...over,
});

describe("sleepScore", () => {
    it("is 100 for 8 h, 95 % asleep and a fifth REM", () => {
        expect(sleepScore(night({}))?.score).toBe(100);
    });

    it("weights duration by half", () => {
        // 4 h: duration 0.5 → loses 25 points.
        expect(sleepScore(night({ sleep_minutes: 240, rem_minutes: 60 }))?.score).toBe(75);
    });

    it("scores efficiency from 70 % to 95 %", () => {
        expect(sleepScore(night({ efficiency: 0.7 }))?.score).toBe(70);
        expect(sleepScore(night({ efficiency: 0.825 }))?.score).toBe(85);
    });

    it("does not penalise a high REM share", () => {
        expect(sleepScore(night({ rem_minutes: 240 }))?.score).toBe(100);
        expect(sleepScore(night({ rem_minutes: 24 }))?.score).toBe(80);
    });

    it("re-weights when a part is missing", () => {
        expect(sleepScore(night({ efficiency: null, sleep_minutes: 240, rem_minutes: 60 }))?.score).toBe(64);
    });

    it("has no score without sleep", () => {
        expect(sleepScore(null)).toBeNull();
        expect(sleepScore(night({ sleep_minutes: null }))).toBeNull();
        expect(sleepScore(night({ sleep_minutes: 0 }))).toBeNull();
    });

    it("bands", () => {
        expect(sleepBand(85)).toBe("good");
        expect(sleepBand(70)).toBe("fair");
        expect(sleepBand(69)).toBe("poor");
    });
});
