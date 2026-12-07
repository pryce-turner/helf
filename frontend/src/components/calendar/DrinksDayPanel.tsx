import { Link } from "react-router-dom";
import {
    CartesianGrid,
    ComposedChart,
    Line,
    ResponsiveContainer,
    Scatter,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import { Card, CardContent } from "@/components/ui/card";
import type { DrinkEntry } from "@/lib/api";

const note = { fontSize: "12px", color: "var(--text-secondary)" } as const;
const axis = { stroke: "var(--text-muted)", style: { fontSize: "11px" } };
const tooltipStyle = {
    backgroundColor: "var(--bg-tertiary)",
    border: "1px solid var(--border)",
    borderRadius: "var(--radius-md)",
    color: "var(--text-primary)",
};

/** Hours since local midnight, from the watch's own clock (not the viewer's zone). */
const hourOf = (iso: string) => Number(iso.slice(11, 13)) + Number(iso.slice(14, 16)) / 60 + Number(iso.slice(17, 19)) / 3600;

const clockOf = (h: number) => {
    const m = Math.round(h * 60);
    return `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

const fmt1 = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(1));

/**
 * One day's drinks: how many had been logged by each time of the day (a
 * step that rises at each drink) and each drink's strength.
 */
const DrinksDayPanel = ({ date, title, drinks }: { date: string; title: string; drinks: DrinkEntry[] }) => {
    const points = drinks.map((d, i) => ({ h: hourOf(d.t), count: i + 1, abv: d.abv, oz: d.oz, std: d.standard_drinks }));
    // Start the step at zero half an hour before the first drink, and carry it
    // on half an hour past the last, so a single drink still draws a step.
    const series = points.length
        ? [
              { h: Math.max(0, points[0].h - 0.5), count: 0 },
              ...points.map((p) => ({ h: p.h, count: p.count })),
              { h: Math.min(24, points[points.length - 1].h + 0.5), count: points.length },
          ]
        : [];
    const std = drinks.reduce((a, d) => a + d.standard_drinks, 0);
    const lo = series.length ? Math.floor(series[0].h) : 0;
    const hi = series.length ? Math.ceil(series[series.length - 1].h) : 24;
    const maxAbv = Math.max(10, ...drinks.map((d) => d.abv));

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
                        </p>
                        <ResponsiveContainer width="100%" height={220}>
                            <ComposedChart margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
                                <CartesianGrid stroke="var(--border)" vertical={false} />
                                <XAxis
                                    dataKey="h"
                                    type="number"
                                    domain={[lo, hi]}
                                    tickFormatter={clockOf}
                                    allowDuplicatedCategory={false}
                                    {...axis}
                                />
                                <YAxis yAxisId="count" allowDecimals={false} width={28} {...axis} />
                                <YAxis yAxisId="abv" orientation="right" unit="%" width={40} domain={[0, Math.ceil(maxAbv / 5) * 5]} {...axis} />
                                <Tooltip
                                    contentStyle={tooltipStyle}
                                    labelFormatter={(h) => clockOf(Number(h))}
                                    formatter={(v, name) => (name === "ABV" ? [`${fmt1(Number(v))}%`, name] : [String(v), name])}
                                />
                                <Line
                                    yAxisId="count"
                                    data={series}
                                    dataKey="count"
                                    name="Drinks so far"
                                    type="stepAfter"
                                    stroke="var(--chart-1)"
                                    strokeWidth={2}
                                    dot={false}
                                    isAnimationActive={false}
                                />
                                <Scatter yAxisId="abv" data={points} dataKey="abv" name="ABV" fill="var(--chart-3)" isAnimationActive={false} />
                            </ComposedChart>
                        </ResponsiveContainer>
                        <div className="flex items-center" style={{ ...note, gap: "var(--space-4)", marginTop: "var(--space-1)" }}>
                            <span style={{ color: "var(--chart-1)" }}>— Drinks so far</span>
                            <span style={{ color: "var(--chart-3)" }}>● ABV</span>
                        </div>
                        <ul style={{ listStyle: "none", padding: 0, margin: "var(--space-3) 0 0" }}>
                            {points.map((p, i) => (
                                <li
                                    key={drinks[i].id}
                                    className="flex items-center justify-between"
                                    style={{ borderTop: "1px solid var(--border-subtle)", padding: "var(--space-2) 0", fontSize: "13px" }}
                                >
                                    <span style={{ fontFamily: "var(--font-mono)" }}>{clockOf(p.h)}</span>
                                    <span>
                                        {fmt1(p.oz)} oz · {fmt1(p.abv)}%
                                    </span>
                                    <span style={note}>{p.std.toFixed(1)} std</span>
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
