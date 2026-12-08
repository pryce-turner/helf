import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
    CartesianGrid,
    ComposedChart,
    Line,
    ReferenceDot,
    ReferenceLine,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import { Card, CardContent } from "@/components/ui/card";
import { drinksApi, type DrinkEntry } from "@/lib/api";

const note = { fontSize: "12px", color: "var(--text-secondary)" } as const;
const axis = { stroke: "var(--text-muted)", style: { fontSize: "11px" } };
const tooltipStyle = {
    backgroundColor: "var(--bg-tertiary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    color: "var(--text-primary)",
};
/** The US legal limit for driving, drawn as a line on the BAC axis. */
const LEGAL_LIMIT = 0.08;
/** Buzzpoints: the moments the watch's "feeling good" button was pressed. */
const BUZZ_COLOR = "var(--warning)";

/** Hours since local midnight, from the watch's own clock (not the viewer's zone). */
const hourOf = (iso: string) => Number(iso.slice(11, 13)) + Number(iso.slice(14, 16)) / 60 + Number(iso.slice(17, 19)) / 3600;

/** "HH:MM" for hours since midnight; past 24 is the next morning. */
const clockOf = (h: number) => {
    const m = Math.round(h * 60);
    const hh = ((Math.floor(m / 60) % 24) + 24) % 24;
    return `${String(hh).padStart(2, "0")}:${String(((m % 60) + 60) % 60).padStart(2, "0")}`;
};

const fmt1 = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));
const pctBac = (x: number) => `${x.toFixed(3)}%`;
const shortDate = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString([], { month: "short", day: "numeric" });

interface Row {
    h: number;
    count?: number;
    bac?: number;
}

/**
 * One day's drinks: how many had been logged by each time of the day (a
 * step that rises at each drink) and the estimated BAC they added up to.
 */
const DrinksDayPanel = ({ date, title, drinks }: { date: string; title: string; drinks: DrinkEntry[] }) => {
    const { data: curve } = useQuery({
        queryKey: ["drinks-bac", date],
        queryFn: () => drinksApi.bac(date),
        enabled: drinks.length > 0,
        retry: false,
        staleTime: 5 * 60_000,
    });

    const points = drinks.map((d, i) => ({ h: hourOf(d.t), count: i + 1, abv: d.abv, oz: d.oz, std: d.standard_drinks }));
    const bac = curve?.points ?? [];
    const lo = Math.min(...(bac.length ? [bac[0].h] : []), points.length ? points[0].h - 0.5 : 0);
    const hi = Math.max(...(bac.length ? [bac[bac.length - 1].h] : []), points.length ? points[points.length - 1].h + 0.5 : 24);
    // One data set for both lines: the count steps at each drink, BAC every few minutes.
    const rows: Row[] = [
        { h: lo, count: 0 },
        ...points.map((p) => ({ h: p.h, count: p.count })),
        { h: hi, count: points.length },
        ...bac.map((p) => ({ h: p.h, bac: p.bac })),
    ].sort((a, b) => a.h - b.h);
    const buzzes = curve?.buzzes ?? [];
    // Drinks and buzzpoints in one list, in time order.
    const entries = [
        ...points.map((p, i) => ({ kind: "drink" as const, h: p.h, key: drinks[i].id, p })),
        ...buzzes.map((b) => ({ kind: "buzz" as const, h: b.h, key: `buzz-${b.t}`, b })),
    ].sort((a, b) => a.h - b.h);
    const std = drinks.reduce((a, d) => a + d.standard_drinks, 0);
    const bacMax = Math.max(0.1, Math.ceil(((curve?.peak_bac ?? 0) + 0.01) * 20) / 20);
    // Even steps on the BAC axis: 0.02 % up to 0.1 %, 0.05 % above.
    const bacStep = bacMax > 0.1 ? 0.05 : 0.02;
    const bacTicks = Array.from({ length: Math.round(bacMax / bacStep) + 1 }, (_, i) => +(i * bacStep).toFixed(2));
    const ticks: number[] = [];
    for (let h = Math.ceil(lo); h <= Math.floor(hi); h += hi - lo > 8 ? 2 : 1) ticks.push(h);

    return (
        <Card className="animate-in calendar-detail" data-testid="drinks-day">
            <CardContent style={{ padding: "var(--space-4) var(--space-5)" }}>
                <div className="flex items-center justify-between" style={{ gap: "var(--space-3)" }}>
                    <span style={{ fontWeight: 500, fontSize: "14px" }}>{title}</span>
                    <Link to={`/day/${date}`} style={note}>
                        Open day
                    </Link>
                </div>
                {!drinks.length ? (
                    <p style={{ ...note, marginTop: "var(--space-2)" }}>No drinks logged.</p>
                ) : (
                    <>
                        <p style={{ ...note, margin: "var(--space-1) 0 var(--space-3)" }} data-testid="drinks-day-summary">
                            {drinks.length} {drinks.length === 1 ? "drink" : "drinks"} · {std.toFixed(1)} standard
                            {curve && (
                                <>
                                    {" "}
                                    · peak <span data-testid="drinks-day-peak">{pctBac(curve.peak_bac)}</span> at{" "}
                                    {clockOf(hourOf(curve.peak_at))} · zero by {clockOf(hourOf(curve.sober_at))}
                                </>
                            )}
                            {buzzes.length > 0 && (
                                <>
                                    {" "}
                                    · {buzzes.length} {buzzes.length === 1 ? "buzzpoint" : "buzzpoints"}
                                </>
                            )}
                        </p>
                        <ResponsiveContainer width="100%" height={220}>
                            <ComposedChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                                <CartesianGrid stroke="var(--border)" vertical={false} />
                                <XAxis dataKey="h" type="number" domain={[lo, hi]} ticks={ticks} tickFormatter={clockOf} {...axis} />
                                <YAxis yAxisId="count" allowDecimals={false} width={28} {...axis} />
                                <YAxis
                                    yAxisId="bac"
                                    orientation="right"
                                    width={44}
                                    domain={[0, bacMax]}
                                    ticks={bacTicks}
                                    tickFormatter={(v) => `${Number(v).toFixed(2)}%`}
                                    {...axis}
                                />
                                <ReferenceLine
                                    yAxisId="bac"
                                    y={LEGAL_LIMIT}
                                    stroke="var(--error)"
                                    strokeDasharray="4 4"
                                    ifOverflow="extendDomain"
                                />
                                <Tooltip
                                    contentStyle={tooltipStyle}
                                    labelFormatter={(h) => clockOf(Number(h))}
                                    formatter={(v, name) => (name === "BAC" ? [pctBac(Number(v)), name] : [String(v), name])}
                                />
                                <Line
                                    yAxisId="count"
                                    dataKey="count"
                                    name="Drinks so far"
                                    type="stepAfter"
                                    stroke="var(--chart-1)"
                                    strokeWidth={2}
                                    dot={false}
                                    connectNulls
                                    isAnimationActive={false}
                                />
                                <Line
                                    yAxisId="bac"
                                    dataKey="bac"
                                    name="BAC"
                                    type="monotone"
                                    stroke="var(--chart-3)"
                                    strokeWidth={2}
                                    dot={false}
                                    connectNulls
                                    isAnimationActive={false}
                                />
                                {buzzes.map((b) => (
                                    <ReferenceDot
                                        key={b.t}
                                        yAxisId="bac"
                                        x={b.h}
                                        y={b.bac}
                                        r={5}
                                        fill={BUZZ_COLOR}
                                        stroke="var(--bg-secondary)"
                                        strokeWidth={2}
                                    />
                                ))}
                            </ComposedChart>
                        </ResponsiveContainer>
                        <div className="flex items-center" style={{ ...note, gap: "var(--space-4)", marginTop: "var(--space-1)", flexWrap: "wrap" }}>
                            <span style={{ color: "var(--chart-1)" }}>— Drinks so far</span>
                            <span style={{ color: "var(--chart-3)" }}>— Estimated BAC</span>
                            <span style={{ color: "var(--error)" }}>- - 0.08%</span>
                            {buzzes.length > 0 && <span style={{ color: BUZZ_COLOR }}>● Buzzpoint</span>}
                        </div>
                        {curve && (
                            <p style={{ ...note, marginTop: "var(--space-2)" }}>
                                The watch's estimate for{" "}
                                {curve.weight_date
                                    ? `${fmt1(curve.weight_lb)} lb (weighed ${shortDate(curve.weight_date)})`
                                    : `${fmt1(curve.weight_lb)} lb, the watch's default (no weigh-in)`}
                                : absorbed over 30 min, cleared at 0.015%/h. Not a measure.
                            </p>
                        )}
                        <ul style={{ listStyle: "none", padding: 0, margin: "var(--space-3) 0 0" }}>
                            {entries.map((e) => (
                                <li
                                    key={e.key}
                                    className="flex items-center justify-between"
                                    style={{ borderTop: "1px solid var(--border-subtle)", padding: "var(--space-2) 0", fontSize: "13px" }}
                                    data-testid={e.kind === "buzz" ? "drinks-day-buzz" : undefined}
                                >
                                    <span style={{ fontFamily: "var(--font-mono)" }}>{clockOf(e.h)}</span>
                                    {e.kind === "drink" ? (
                                        <>
                                            <span>
                                                {fmt1(e.p.oz)} oz · {fmt1(e.p.abv)}%
                                            </span>
                                            <span style={note}>{e.p.std.toFixed(1)} std</span>
                                        </>
                                    ) : (
                                        <>
                                            <span style={{ color: BUZZ_COLOR }}>● Buzzpoint</span>
                                            <span style={note}>{pctBac(e.b.bac)}</span>
                                        </>
                                    )}
                                </li>
                            ))}
                        </ul>
                    </>
                )}
            </CardContent>
        </Card>
    );
};

export default DrinksDayPanel;
