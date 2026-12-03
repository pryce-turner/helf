import type { SleepNight, SleepStage } from "@/lib/api";

/** One colour per stage, shared by the stage chart and the trends (plan 0031). */
export const STAGE_COLOR: Record<SleepStage, string> = {
    wake: "var(--warning)",
    rem: "var(--accent)",
    nrem: "var(--chart-2)",
};

export const STAGE_LABEL: Record<SleepStage, string> = { wake: "Awake", rem: "REM", nrem: "NREM" };

/** Why the smart alarm rang, as the night lists say it. */
export const REASON_TEXT: Record<string, string> = {
    arousal: "early, at a stir",
    motion: "early, on movement",
    heart_rate: "early, on heart rate",
    deadline: "at the set time",
};

/** "HH:MM" from the watch's local ISO time, as recorded (not the viewer's zone). */
export const clock = (iso: string) => iso.slice(11, 16);

export const hm = (minutes: number | null | undefined) =>
    minutes == null ? "–" : `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, "0")}m`;

/** A night is named for its evening; "2026-11-29" is the night into the 30th. */
export function nightLabel(n: Pick<SleepNight, "night">): string {
    const d = new Date(`${n.night}T12:00:00`);
    return `Night of ${d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}`;
}

/** The night that ended on the morning of `date` (YYYY-MM-DD): the evening before. */
export function nightBefore(date: string): string {
    const d = new Date(`${date}T12:00:00`);
    d.setDate(d.getDate() - 1);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
