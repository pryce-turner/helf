import type { SleepSummary } from "@/lib/api";

/**
 * One number for a night, 0–100, for the calendar. Made here from the
 * summary the stager already writes; nothing is stored.
 *
 * - **Duration, 50 %**: time asleep against 8 h, full marks at 8 h or more.
 * - **Efficiency, 30 %**: share of the recording spent asleep, 70 % scoring
 *   nothing and 95 % or more scoring full marks.
 * - **REM, 20 %**: REM's share of sleep, full marks from 20 % up and nothing
 *   at 5 % or less. No penalty for a high share: the stager reads REM high on
 *   this watch (plan 0031), so a high share says more about the model than
 *   the night.
 *
 * A part with nothing to go on drops out and the rest are re-weighted.
 */

export const SLEEP_TARGET_MINUTES = 8 * 60;

export interface SleepScoreParts {
    /** Each part 0–1, or null when the night has nothing to score it on. */
    duration: number;
    efficiency: number | null;
    rem: number | null;
}

export interface SleepScore {
    score: number;
    parts: SleepScoreParts;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

export function sleepScore(s: SleepSummary | null | undefined): SleepScore | null {
    if (!s || s.sleep_minutes == null || s.sleep_minutes <= 0) return null;
    const parts: SleepScoreParts = {
        duration: clamp01(s.sleep_minutes / SLEEP_TARGET_MINUTES),
        efficiency: s.efficiency == null ? null : clamp01((s.efficiency - 0.7) / 0.25),
        rem: s.rem_minutes == null ? null : clamp01((s.rem_minutes / s.sleep_minutes - 0.05) / 0.15),
    };
    const weighted: [number | null, number][] = [
        [parts.duration, 0.5],
        [parts.efficiency, 0.3],
        [parts.rem, 0.2],
    ];
    let sum = 0;
    let weight = 0;
    for (const [v, w] of weighted) {
        if (v == null) continue;
        sum += v * w;
        weight += w;
    }
    return { score: Math.round((100 * sum) / weight), parts };
}

export type SleepBand = "good" | "fair" | "poor";

export const sleepBand = (score: number): SleepBand => (score >= 85 ? "good" : score >= 70 ? "fair" : "poor");
