import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { format, parseISO } from "date-fns";
import { TriangleAlert } from "lucide-react";
import {
    CartesianGrid,
    Line,
    LineChart,
    ReferenceArea,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import Navigation from "@/components/Navigation";
import PageHeader from "@/components/PageHeader";
import ProgressSectionTabs from "@/components/ProgressSectionTabs";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useBloodworkTests } from "@/hooks/useBloodwork";
import {
    groupMarkers,
    isOutOfRange,
    markerSeries,
    rangeSide,
    resultText,
    statusLabel,
    valueDomain,
    valueTicks,
    type MarkerGroup,
    type MarkerPoint,
    type MarkerSeries,
} from "@/lib/biomarkers";

/**
 * Progress › Biomarkers: the lab results Settings › Bloodwork imports, one
 * small chart per marker (plan 0035). Every chart shares one time axis, so a
 * test is at the same place in all of them.
 */

const day = (date: string) => format(parseISO(date), "MMM d, yyyy");
const shortDay = (date: string) => format(parseISO(date), "MMM d");
const withUnit = (text: string, unit: string | null) => (unit ? `${text} ${unit}` : text);

/** The lab's flag, as an icon and words so it never rests on colour alone. */
const Status = ({ result }: { result: MarkerPoint }) => {
    const flagged = isOutOfRange(result);
    return (
        <span className={`biomarker__status ${flagged ? "biomarker__status--flagged" : ""}`}>
            {flagged && <TriangleAlert aria-hidden="true" />}
            {statusLabel(result)}
        </span>
    );
};

interface DotProps {
    cx?: number;
    cy?: number;
    payload?: MarkerPoint;
}

/** A circle; a diamond where the lab flagged the result; hollow where the
 *  value is only a limit ("<0.5"). */
const ResultDot = ({ cx, cy, payload }: DotProps) => {
    if (cx === undefined || cy === undefined || !payload || payload.value === null) return null;
    const flagged = isOutOfRange(payload);
    const color = flagged ? "var(--warning)" : "var(--chart-2)";
    const limit = payload.text_value !== null;
    const paint = {
        fill: limit ? "var(--bg-secondary)" : color,
        stroke: limit ? color : "var(--bg-secondary)",
        strokeWidth: 2,
    };
    return flagged ? (
        <path d={`M${cx},${cy - 6}l6,6l-6,6l-6,-6z`} {...paint} />
    ) : (
        <circle cx={cx} cy={cy} r={limit ? 4 : 5} {...paint} />
    );
};

const ResultTooltip = ({
    active,
    payload,
}: {
    active?: boolean;
    payload?: readonly { payload?: MarkerPoint }[];
}) => {
    const point = payload?.[0]?.payload;
    if (!active || !point) return null;
    return (
        <div className="biomarker-tooltip">
            <strong>{withUnit(resultText(point), point.unit)}</strong>
            <Status result={point} />
            <span>{day(point.date)}</span>
            {point.reference_range && <span>Range {point.reference_range}</span>}
        </div>
    );
};

const tickNumber = (v: number) => String(Number(v.toPrecision(4)));

const MarkerCard = ({
    series,
    timeDomain,
    ticks,
    latestTest,
}: {
    series: MarkerSeries;
    timeDomain: [number, number];
    ticks: number[];
    latestTest: string;
}) => {
    const { label, fullLabel, unit, points, latest, previous } = series;
    const numeric = points.filter((p) => p.value !== null);
    const domain = valueDomain(numeric, latest);
    const hasRange = latest.ref_low !== null || latest.ref_high !== null;
    const side = rangeSide(latest);

    return (
        <Card className="biomarker animate-in" role="group" aria-label={fullLabel}>
            <CardContent className="biomarker__content">
                <div className="biomarker__head">
                    <h3 className="biomarker__name" title={fullLabel}>
                        {label}
                    </h3>
                    <Status result={latest} />
                </div>
                <div className="biomarker__reading">
                    <span className="stat-card__value">{resultText(latest)}</span>
                    {unit && <span className="stat-card__unit">{unit}</span>}
                </div>
                <p className="biomarker__note">
                    {latest.date !== latestTest && `Last tested ${shortDay(latest.date)}`}
                    {latest.date !== latestTest && previous && " · "}
                    {previous && `was ${resultText(previous)} on ${shortDay(previous.date)}`}
                    {!previous && latest.date === latestTest && "First result"}
                </p>

                {numeric.length > 0 && (
                    <ResponsiveContainer width="100%" height={150}>
                        <LineChart data={numeric} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                            {hasRange && (
                                <ReferenceArea
                                    y1={latest.ref_low ?? domain[0]}
                                    y2={latest.ref_high ?? domain[1]}
                                    fill="var(--text-secondary)"
                                    fillOpacity={0.12}
                                    stroke="none"
                                />
                            )}
                            <CartesianGrid stroke="var(--border-subtle)" vertical={false} />
                            <XAxis
                                dataKey="t"
                                type="number"
                                scale="time"
                                domain={timeDomain}
                                ticks={ticks}
                                tickFormatter={(t: number) => format(new Date(t), "MMM yy")}
                                stroke="var(--text-muted)"
                                axisLine={false}
                                tickLine={false}
                                padding={{ left: 8, right: 8 }}
                                style={{ fontSize: "11px" }}
                            />
                            <YAxis
                                domain={domain}
                                ticks={valueTicks(numeric, latest)}
                                interval={0}
                                tickFormatter={tickNumber}
                                stroke="var(--text-muted)"
                                axisLine={false}
                                tickLine={false}
                                width={40}
                                style={{ fontSize: "11px" }}
                            />
                            <Tooltip content={<ResultTooltip />} cursor={{ stroke: "var(--border)" }} />
                            <Line
                                dataKey="value"
                                stroke="var(--chart-2)"
                                strokeWidth={2}
                                dot={<ResultDot />}
                                activeDot={<ResultDot />}
                                isAnimationActive={false}
                            />
                        </LineChart>
                    </ResponsiveContainer>
                )}

                {latest.reference_range && (
                    <p className="biomarker__note">
                        Range {withUnit(latest.reference_range, unit)}
                        {side && !isOutOfRange(latest) &&
                            `. This is ${side} it, but the lab did not flag it.`}
                    </p>
                )}
            </CardContent>
        </Card>
    );
};

/** Every result held, a row per marker and a column per test, newest first. */
const ResultsTable = ({ groups, dates }: { groups: MarkerGroup[]; dates: string[] }) => (
    <div className="biomarker-table" tabIndex={0} role="region" aria-label="All results">
        <table>
            <thead>
                <tr>
                    <th scope="col">Marker</th>
                    <th scope="col">Range</th>
                    {dates.map((d) => (
                        <th key={d} scope="col">
                            {format(parseISO(d), "MMM d, yy")}
                        </th>
                    ))}
                </tr>
            </thead>
            {groups.map(({ title, markers }) => (
                <tbody key={title}>
                    <tr>
                        <th scope="rowgroup" className="biomarker-table__group">
                            {title}
                        </th>
                        <td colSpan={dates.length + 1} />
                    </tr>
                    {markers.map((s) => (
                        <tr key={s.metric}>
                            <th scope="row" title={s.fullLabel}>
                                {s.label}
                                {s.unit && <span className="biomarker-table__unit">{s.unit}</span>}
                            </th>
                            <td>{s.latest.reference_range ?? "–"}</td>
                            {dates.map((d) => {
                                const p = s.points.find((x) => x.date === d);
                                if (!p) return <td key={d}>–</td>;
                                const flagged = isOutOfRange(p);
                                return (
                                    <td
                                        key={d}
                                        className={flagged ? "biomarker-table__flagged" : "biomarker-table__value"}
                                        title={statusLabel(p)}
                                    >
                                        {flagged && <TriangleAlert aria-label={statusLabel(p)} />}
                                        {resultText(p)}
                                    </td>
                                );
                            })}
                        </tr>
                    ))}
                </tbody>
            ))}
        </table>
    </div>
);

const Biomarkers = () => {
    const { data: tests, isLoading, isError } = useBloodworkTests();
    const [flaggedOnly, setFlaggedOnly] = useState(false);
    const [view, setView] = useState<"charts" | "table">("charts");

    const series = useMemo(() => markerSeries(tests ?? []), [tests]);
    const flagged = useMemo(() => series.filter((s) => isOutOfRange(s.latest)), [series]);
    const groups = useMemo(
        () => groupMarkers(flaggedOnly ? flagged : series),
        [flaggedOnly, flagged, series],
    );
    const dates = useMemo(
        () => (tests ?? []).map((t) => t.date).sort((a, b) => b.localeCompare(a)),
        [tests],
    );
    const times = useMemo(
        () => dates.map((d) => parseISO(d).getTime()).reverse(),
        [dates],
    );
    const timeDomain: [number, number] = [times[0], times[times.length - 1]];
    const ticks = [...new Set([times[0], times[Math.floor((times.length - 1) / 2)], times[times.length - 1]])];

    return (
        <>
            <Navigation />
            <div className="page">
                <div className="page__content">
                    <PageHeader
                        title="Biomarkers"
                        subtitle={
                            dates.length > 0
                                ? `Last test ${day(dates[0])} · ${dates.length} test${dates.length === 1 ? "" : "s"}`
                                : undefined
                        }
                    />
                    <ProgressSectionTabs />

                    {isLoading ? (
                        <p className="biomarker__note">Loading results</p>
                    ) : isError ? (
                        <p className="biomarker__note">Could not load the results.</p>
                    ) : series.length === 0 ? (
                        <Card className="animate-in">
                            <CardContent className="biomarker__content">
                                <p className="biomarker__note">
                                    No bloodwork yet. Import a lab export in{" "}
                                    <Link to="/settings#bloodwork">Settings › Bloodwork</Link>.
                                </p>
                            </CardContent>
                        </Card>
                    ) : (
                        <>
                            <div className="biomarker-controls">
                                <div className="flex items-center gap-1" role="group" aria-label="Markers shown">
                                    <Button
                                        size="sm"
                                        variant={flaggedOnly ? "ghost" : "secondary"}
                                        aria-pressed={!flaggedOnly}
                                        onClick={() => setFlaggedOnly(false)}
                                    >
                                        All {series.length}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant={flaggedOnly ? "secondary" : "ghost"}
                                        aria-pressed={flaggedOnly}
                                        onClick={() => setFlaggedOnly(true)}
                                    >
                                        Out of range {flagged.length}
                                    </Button>
                                </div>
                                <div className="flex items-center gap-1" role="group" aria-label="View">
                                    {(["charts", "table"] as const).map((v) => (
                                        <Button
                                            key={v}
                                            size="sm"
                                            variant={v === view ? "secondary" : "ghost"}
                                            aria-pressed={v === view}
                                            onClick={() => setView(v)}
                                        >
                                            {v === "charts" ? "Charts" : "Table"}
                                        </Button>
                                    ))}
                                </div>
                            </div>

                            {groups.length === 0 ? (
                                <p className="biomarker__note">
                                    No marker was out of range when last tested.
                                </p>
                            ) : view === "table" ? (
                                <ResultsTable groups={groups} dates={dates} />
                            ) : (
                                groups.map(({ title, markers }) => (
                                    <section key={title} className="biomarker-group" aria-label={title}>
                                        <h2 className="settings-section__title">{title}</h2>
                                        <div className="biomarker-grid">
                                            {markers.map((s) => (
                                                <MarkerCard
                                                    key={s.metric}
                                                    series={s}
                                                    timeDomain={timeDomain}
                                                    ticks={ticks}
                                                    latestTest={dates[0]}
                                                />
                                            ))}
                                        </div>
                                    </section>
                                ))
                            )}
                            <p className="biomarker__note">
                                {view === "charts" &&
                                    "The shaded band is the lab's range. A diamond is a result the lab flagged; a hollow dot is a limit, such as <0.5. "}
                                Flags are the lab's own rating, which does not always follow its printed range.
                            </p>
                        </>
                    )}
                </div>
            </div>
        </>
    );
};

export default Biomarkers;
