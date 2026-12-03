import type { SleepNightDetail, SleepStage } from "@/lib/api";
import { STAGE_COLOR, STAGE_LABEL, clock } from "./sleepFormat";

const STAGE_ROW: Record<SleepStage, number> = { wake: 0, rem: 1, nrem: 2 };

/**
 * A night's stages as three lanes over time (wake on top, NREM at the
 * bottom), one 30 s epoch per bar, with the alarm's ring marked.
 */
const Hypnogram = ({ night, height = 60 }: { night: SleepNightDetail; height?: number }) => {
    const epochs = night.epochs;
    if (!epochs.length) return null;
    const t0 = epochs[0].unix;
    const span = epochs[epochs.length - 1].unix + 30 - t0;
    const ring = night.alarms.find((a) => a.event === "ring");
    return (
        <figure style={{ margin: "var(--space-3) 0 0" }} data-testid="hypnogram">
            <svg
                viewBox={`0 0 ${span} 3`}
                preserveAspectRatio="none"
                role="img"
                aria-label="Sleep stages through the night"
                style={{ width: "100%", height, display: "block" }}
            >
                {epochs.map((e) => (
                    <rect
                        key={e.unix}
                        x={e.unix - t0}
                        y={STAGE_ROW[e.stage]}
                        width={30}
                        height={1}
                        fill={STAGE_COLOR[e.stage]}
                    />
                ))}
            </svg>
            <figcaption
                className="flex items-center justify-between"
                style={{ fontSize: "12px", color: "var(--text-secondary)" }}
            >
                <span>{clock(epochs[0].t)}</span>
                <span>
                    {(["wake", "rem", "nrem"] as const).map((s, i) => (
                        <span key={s}>
                            {i > 0 && " · "}
                            <span style={{ color: STAGE_COLOR[s] }}>{STAGE_LABEL[s]}</span>
                        </span>
                    ))}
                    {ring && ` · alarm ${clock(ring.t)}`}
                </span>
                <span>{clock(epochs[epochs.length - 1].t)}</span>
            </figcaption>
        </figure>
    );
};

export default Hypnogram;
