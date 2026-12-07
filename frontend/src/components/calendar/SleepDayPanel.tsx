import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Card, CardContent } from "@/components/ui/card";
import Hypnogram from "@/components/sleep/Hypnogram";
import { REASON_TEXT, clock, hm, nightBefore } from "@/components/sleep/sleepFormat";
import { sleepBand, sleepScore } from "@/components/sleep/sleepScore";
import { sleepApi } from "@/lib/api";

const note = { fontSize: "12px", color: "var(--text-secondary)" } as const;

const pct = (x: number | null) => (x == null ? "–" : `${Math.round(x * 100)}%`);

/** The night that ended on `date`'s morning: its score, how it was made, and the stage chart. */
const SleepDayPanel = ({ date, title }: { date: string; title: string }) => {
    const night = nightBefore(date);
    const { data, isLoading } = useQuery({
        queryKey: ["sleep-night", night],
        queryFn: () => sleepApi.night(night),
        retry: false,
        staleTime: 5 * 60_000,
    });
    const s = data?.scored ? data.summary : null;
    const result = sleepScore(s);
    const ring = data?.alarms.find((a) => a.event === "ring");

    return (
        <Card className="animate-in calendar-detail" data-testid="sleep-day">
            <CardContent style={{ padding: "var(--space-4) var(--space-5)" }}>
                <div className="flex items-center justify-between" style={{ gap: "var(--space-3)" }}>
                    <span style={{ fontWeight: 500, fontSize: "14px" }}>{title}</span>
                    <Link to={`/day/${date}`} style={note}>
                        Open day
                    </Link>
                </div>
                {isLoading ? (
                    <p style={note}>Loading the night</p>
                ) : !s || !result ? (
                    <p style={{ ...note, marginTop: "var(--space-2)" }}>No scored sleep for the night before.</p>
                ) : (
                    <>
                        <div className="flex items-baseline" style={{ gap: "var(--space-3)", marginTop: "var(--space-2)" }}>
                            <span className={`sleep-score sleep-score--${sleepBand(result.score)}`} data-testid="sleep-day-score">
                                {result.score}
                            </span>
                            <span style={note}>
                                Slept {hm(s.sleep_minutes)} · {clock(s.start!)}–{clock(s.end!)}
                            </span>
                        </div>
                        <p style={{ ...note, margin: "var(--space-1) 0 0" }}>
                            Duration {pct(result.parts.duration)} of 8 h · {pct(s.efficiency ?? null)} asleep · REM{" "}
                            {hm(s.rem_minutes)} · awake {hm(s.wake_minutes)}
                            {s.hr_avg_bpm != null && ` · ${Math.round(s.hr_avg_bpm)} bpm`}
                            {ring && ` · alarm ${clock(ring.t)} ${REASON_TEXT[ring.reason] ?? ring.reason}`}
                        </p>
                        <Hypnogram night={data!} height={80} />
                        <p style={{ ...note, marginTop: "var(--space-2)" }}>
                            Score: half time asleep against 8 h, 30% share of the night asleep, 20% REM.{" "}
                            <Link to="/progress/sleep">Sleep trends</Link>
                        </p>
                    </>
                )}
            </CardContent>
        </Card>
    );
};

export default SleepDayPanel;
