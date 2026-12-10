/**
 * Anchor the scale's body fat to DEXA, for display only (plan 0033).
 *
 * Bioimpedance is precise but not accurate: the BF720 follows the body's
 * direction faithfully and reads several points of body fat high. Each DEXA
 * scan measures that bias, and a scan is the truth for composition, so the
 * Body page shows every scale reading shifted by the bias in force on its
 * date.
 *
 * **This runs in the browser and nowhere else.** The database and the API
 * hold and serve exactly what each instrument reported (0003 §4a: never write
 * a corrected value back as if measured). Nothing here is sent anywhere. When
 * the next scan arrives, every reading since the last one is re-anchored on
 * the next page load, with no migration or backfill.
 *
 * - **At a scan**, the scale side of the comparison is a weighted mean of the
 *   scale's readings within `WINDOW_DAYS` of it, weighted down linearly with
 *   distance, not the single nearest reading. One bioimpedance reading moves
 *   a point or more with the day's water (~0.23 points per pound of scale
 *   weight in this history), and every reading inherits the anchor's error.
 *   Readings after the scan count too, so a new anchor firms up over a week.
 * - **Between scans**, the bias is interpolated linearly by date.
 * - **Before the first scan and after the last**, the nearest scan's bias is
 *   held. The second case is every new weigh-in.
 *
 * Only body fat is adjusted. Weight is what a scale measures accurately (the
 * DEXA total mass differs mostly by clothes, food and time of day), and
 * openScale's muscle % is a different quantity from DEXA's lean mass.
 */

export const DEXA_SOURCES = new Set(["bodyspec", "dexafit"]);
/** Only the BF720 is calibrated; a hand-typed `manual` row could be anything. */
export const SCALE_SOURCES = new Set(["openscale"]);
export const WINDOW_DAYS = 7;

export interface Anchor {
    date: string;
    dexaBodyFat: number;
    /** Weighted mean of the scale's readings within WINDOW_DAYS of the scan. */
    scaleBodyFat: number;
    scaleReadings: number;
    /** Added to a scale reading. Negative: the scale reads high. */
    offset: number;
}

export interface CalibrationInput {
    date: string;
    source: string;
    body_fat_pct: number | null | undefined;
}

const DAY_MS = 86_400_000;
const dayNumber = (date: string): number => {
    const [y, m, d] = date.slice(0, 10).split("-").map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};

/** One anchor per DEXA scan that has scale readings within the window. */
export const buildAnchors = (measurements: readonly CalibrationInput[]): Anchor[] => {
    const scale: { day: number; bf: number }[] = [];
    const scans: { day: number; date: string; bf: number }[] = [];
    for (const m of measurements) {
        const bf = m.body_fat_pct;
        if (bf == null || !Number.isFinite(bf) || !m.date) continue;
        if (SCALE_SOURCES.has(m.source)) scale.push({ day: dayNumber(m.date), bf });
        else if (DEXA_SOURCES.has(m.source))
            scans.push({ day: dayNumber(m.date), date: m.date.slice(0, 10), bf });
    }
    scans.sort((a, b) => a.day - b.day);

    const anchors: Anchor[] = [];
    for (const scan of scans) {
        let total = 0;
        let weighted = 0;
        let count = 0;
        for (const r of scale) {
            const distance = Math.abs(r.day - scan.day);
            if (distance > WINDOW_DAYS) continue;
            const w = 1 - distance / (WINDOW_DAYS + 1);
            total += w;
            weighted += w * r.bf;
            count += 1;
        }
        // A scan with no scale reading near it says nothing about the scale.
        if (count === 0) continue;
        const baseline = weighted / total;
        anchors.push({
            date: scan.date,
            dexaBodyFat: scan.bf,
            scaleBodyFat: baseline,
            scaleReadings: count,
            offset: scan.bf - baseline,
        });
    }
    return anchors;
};

/** The bias in force on `date`, or null with no anchor to go on. */
export const offsetOn = (anchors: readonly Anchor[], date: string): number | null => {
    if (anchors.length === 0) return null;
    const d = dayNumber(date);
    const first = anchors[0];
    const last = anchors[anchors.length - 1];
    if (d <= dayNumber(first.date)) return first.offset;
    if (d >= dayNumber(last.date)) return last.offset;
    for (let i = 0; i < anchors.length - 1; i++) {
        const start = dayNumber(anchors[i].date);
        const end = dayNumber(anchors[i + 1].date);
        if (d >= start && d <= end) {
            if (end === start) return anchors[i + 1].offset;
            const frac = (d - start) / (end - start);
            return anchors[i].offset + frac * (anchors[i + 1].offset - anchors[i].offset);
        }
    }
    return last.offset;
};

/**
 * A reading's body fat on the DEXA scale. A scan is its own truth; a scale
 * reading is shifted; anything else, or a scale reading with no scan to anchor
 * it, is null - the caller shows the raw number, unlabelled as calibrated.
 */
export const calibratedBodyFat = (
    anchors: readonly Anchor[],
    source: string | null | undefined,
    date: string,
    bodyFat: number | null | undefined,
): number | null => {
    if (bodyFat == null || !Number.isFinite(bodyFat) || !source) return null;
    if (DEXA_SOURCES.has(source)) return bodyFat;
    if (!SCALE_SOURCES.has(source)) return null;
    const offset = offsetOn(anchors, date);
    return offset == null ? null : bodyFat + offset;
};
