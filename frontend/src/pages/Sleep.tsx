import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
    Bar,
    BarChart,
    CartesianGrid,
    Line,
    LineChart,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import Navigation from "@/components/Navigation";
import PageHeader from "@/components/PageHeader";
import ProgressSectionTabs from "@/components/ProgressSectionTabs";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import Hypnogram from "@/components/sleep/Hypnogram";
import { REASON_TEXT, STAGE_COLOR, STAGE_LABEL, clock, hm, nightLabel } from "@/components/sleep/sleepFormat";
import { sleepApi, type SleepNight } from "@/lib/api";

/**
 * Progress › Sleep (plan 0031): nights scored from the watch, as trends over
 * weeks and one night at a time. The alarm and recording options stay in
 * Settings › Sleep; this is the data.
 */

const PERIODS = [14, 30, 90] as const;

const noteStyle = { fontSize: "12px", color: "var(--text-secondary)" } as const;
const tooltipStyle = {
    backgroundColor: "var(--bg-tertiary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    color: "var(--text-primary)",
};
const axis = { stroke: "var(--text-muted)", style: { fontSize: "11px" } };

/** A night's bar is placed on its morning, which is how the day view files it. */
function morning(night: string): string {
    const d = new Date(`${night}T12:00:00`);
    d.setDate(d.getDate() + 1);
    return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

const Sleep = () => {
    const [days, setDays] = useState<number>(30);
    const [open, setOpen] = useState<string | null>(null);
    const { data: nights, isLoading, isError } = useQuery({
        queryKey: ["sleep-nights", days],
        queryFn: () => sleepApi.nights(days),
    });

    const scored = useMemo(() => (nights ?? []).filter((n) => n.scored && n.summary), [nights]);
    const shown = open ?? scored[0]?.night ?? null;
    const { data: detail } = useQuery({
        queryKey: ["sleep-night", shown],
        queryFn: () => sleepApi.night(shown!),
        enabled: shown !== null,
    });

    // Oldest first for the charts, in hours.
    const chart = useMemo(
        () =>
            [...scored].reverse().map((n) => ({
                night: n.night,
                label: morning(n.night),
                nrem: +(n.summary!.nrem_minutes! / 60).toFixed(2),
                rem: +(n.summary!.rem_minutes! / 60).toFixed(2),
                wake: +(n.summary!.wake_minutes! / 60).toFixed(2),
                hr: n.summary!.hr_avg_bpm ?? null,
            })),
        [scored],
    );
    const avgSleep = mean(scored.map((n) => n.summary!.sleep_minutes ?? 0));
    const avgRem = mean(scored.map((n) => n.summary!.rem_minutes ?? 0));
    const avgEff = mean(scored.filter((n) => n.summary!.efficiency != null).map((n) => n.summary!.efficiency!));

    return (
        <>
            <Navigation />
            <div className="page">
                <div className="page__content">
                    <PageHeader title="Sleep" />
                    <ProgressSectionTabs />

                    <div className="flex items-center gap-1" role="group" aria-label="Period" style={{ marginBottom: "var(--space-4)" }}>
                        {PERIODS.map((d) => (
                            <Button
                                key={d}
                                size="sm"
                                variant={d === days ? "secondary" : "ghost"}
                                aria-pressed={d === days}
                                onClick={() => setDays(d)}
                            >
                                {d} days
                            </Button>
                        ))}
                    </div>

                    {isLoading ? (
                        <p style={noteStyle}>Loading nights</p>
                    ) : isError ? (
                        <p style={noteStyle}>Could not load the nights.</p>
                    ) : scored.length === 0 ? (
                        <Card className="animate-in">
                            <CardContent style={{ paddingTop: "var(--space-4)", ...noteStyle }}>
                                {nights?.length
                                    ? "No scored nights yet. Nights recorded before Sleep Log 1.3.0 are raw only; install it from Settings › Watch."
                                    : "No nights recorded in this period."}
                            </CardContent>
                        </Card>
                    ) : (
                        <>
                            <div className="flex gap-6" style={{ flexWrap: "wrap", marginBottom: "var(--space-4)" }} data-testid="sleep-averages">
                                <Stat label="Asleep, average" value={hm(avgSleep)} />
                                <Stat label="REM, average" value={hm(avgRem)} />
                                <Stat label="Asleep of recorded" value={avgEff != null ? `${Math.round(avgEff * 100)}%` : "–"} />
                                <Stat label="Nights" value={String(scored.length)} />
                            </div>

                            <div className="chart-grid">
                                <Card className="animate-in">
                                    <CardHeader style={{ paddingBottom: 0 }}>
                                        <CardTitle style={{ fontSize: "14px", fontWeight: 500 }}>Each night</CardTitle>
                                    </CardHeader>
                                    <CardContent>
                                        <ResponsiveContainer width="100%" height={220}>
                                            <BarChart data={chart} onClick={(e) => e?.activeLabel && setOpenByLabel(e.activeLabel)}>
                                                <CartesianGrid stroke="var(--border)" vertical={false} />
                                                <XAxis dataKey="label" {...axis} />
                                                <YAxis {...axis} unit="h" width={36} />
                                                <Tooltip
                                                    contentStyle={tooltipStyle}
                                                    formatter={(v, name) => [hm(Number(v) * 60), name]}
                                                    cursor={{ fill: "var(--bg-tertiary)" }}
                                                />
                                                {(["nrem", "rem", "wake"] as const).map((s) => (
                                                    <Bar
                                                        key={s}
                                                        dataKey={s}
                                                        name={STAGE_LABEL[s]}
                                                        stackId="night"
                                                        fill={STAGE_COLOR[s]}
                                                        isAnimationActive={false}
                                                    />
                                                ))}
                                            </BarChart>
                                        </ResponsiveContainer>
                                    </CardContent>
                                </Card>

                                {chart.some((c) => c.hr != null) && (
                                    <Card className="animate-in">
                                        <CardHeader style={{ paddingBottom: 0 }}>
                                            <CardTitle style={{ fontSize: "14px", fontWeight: 500 }}>Heart rate asleep</CardTitle>
                                        </CardHeader>
                                        <CardContent>
                                            <ResponsiveContainer width="100%" height={220}>
                                                <LineChart data={chart}>
                                                    <CartesianGrid stroke="var(--border)" vertical={false} />
                                                    <XAxis dataKey="label" {...axis} />
                                                    <YAxis {...axis} unit=" bpm" width={56} domain={["dataMin - 3", "dataMax + 3"]} tickFormatter={(v) => Number(v).toFixed(0)} />
                                                    <Tooltip contentStyle={tooltipStyle} formatter={(v) => [`${Number(v).toFixed(1)} bpm`, "Average"]} />
                                                    <Line type="monotone" dataKey="hr" stroke="var(--chart-2)" strokeWidth={2} connectNulls isAnimationActive={false} />
                                                </LineChart>
                                            </ResponsiveContainer>
                                        </CardContent>
                                    </Card>
                                )}
                            </div>

                            <Card className="animate-in section" style={{ marginTop: "var(--space-4)" }}>
                                <CardContent style={{ paddingTop: "var(--space-4)" }}>
                                    {detail && detail.night === shown && (
                                        <>
                                            <span style={{ fontWeight: 500, fontSize: "14px" }}>{nightLabel(detail)}</span>
                                            <Hypnogram night={detail} />
                                        </>
                                    )}
                                    <NightList nights={nights ?? []} shown={shown} onOpen={setOpen} />
                                    {detail && (
                                        <p style={{ ...noteStyle, marginTop: "var(--space-2)" }}>
                                            Wake / NREM / REM from heart rate and wrist motion (Walch et al. 2019), trained{" "}
                                            {detail.model.trained} on 31 lab-scored nights; on this watch REM may read high. Light and
                                            deep sleep are not told apart. The alarm is set in <Link to="/settings#sleep">Settings › Sleep</Link>.
                                        </p>
                                    )}
                                </CardContent>
                            </Card>
                        </>
                    )}
                </div>
            </div>
        </>
    );

    function setOpenByLabel(label: string | number) {
        const hit = chart.find((c) => c.label === label);
        if (hit) setOpen(hit.night);
    }
};

const Stat = ({ label, value }: { label: string; value: string }) => (
    <div>
        <div style={{ fontSize: "20px", fontWeight: 500 }}>{value}</div>
        <div style={noteStyle}>{label}</div>
    </div>
);

const NightList = ({
    nights,
    shown,
    onOpen,
}: {
    nights: SleepNight[];
    shown: string | null;
    onOpen: (night: string) => void;
}) => (
    <ul style={{ listStyle: "none", padding: 0, margin: "var(--space-3) 0 0" }}>
        {nights.map((n) => {
            const s = n.summary;
            const ring = n.alarms.find((a) => a.event === "ring");
            return (
                <li key={n.night} style={{ borderTop: "1px solid var(--border-subtle)", padding: "var(--space-2) 0" }}>
                    <button
                        type="button"
                        onClick={() => onOpen(n.night)}
                        disabled={!n.scored}
                        aria-pressed={shown === n.night}
                        style={{ all: "unset", cursor: n.scored ? "pointer" : "default", display: "block", width: "100%" }}
                    >
                        <span className="flex items-center justify-between" style={{ fontSize: "14px" }}>
                            <span style={{ fontWeight: shown === n.night ? 500 : 400 }}>{nightLabel(n)}</span>
                            <span>{s ? hm(s.sleep_minutes) : "–"}</span>
                        </span>
                        <span style={noteStyle}>
                            {s
                                ? `${clock(s.start!)}–${clock(s.end!)} · REM ${hm(s.rem_minutes)} · awake ${hm(s.wake_minutes)}` +
                                  (s.efficiency != null ? ` · ${Math.round(s.efficiency * 100)}% asleep` : "")
                                : n.raw_only
                                  ? "Recorded before Sleep Log 1.3.0: raw only, not scored"
                                  : "Nothing to score"}
                            {ring && ` · alarm ${clock(ring.t)} ${REASON_TEXT[ring.reason] ?? ring.reason}`}
                        </span>
                    </button>
                </li>
            );
        })}
    </ul>
);

export default Sleep;
