import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Moon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { sleepApi } from "@/lib/api";
import Hypnogram from "./Hypnogram";
import { REASON_TEXT, clock, hm, nightBefore } from "./sleepFormat";

/**
 * The night that ended on this day's morning, on the day view (plan 0031):
 * the stage chart and the headline numbers. Nothing at all when that night
 * was not recorded or not scored, so days without sleep data look as before.
 */
const LastNightCard = ({ date }: { date: string }) => {
    const night = nightBefore(date);
    const { data } = useQuery({
        queryKey: ["sleep-night", night],
        queryFn: () => sleepApi.night(night),
        retry: false,
        staleTime: 5 * 60_000,
    });
    if (!data?.scored || !data.summary) return null;
    const s = data.summary;
    const ring = data.alarms.find((a) => a.event === "ring");

    return (
        <Card className="animate-in" style={{ marginBottom: "var(--space-6)" }} data-testid="last-night">
            <CardContent style={{ padding: "var(--space-4) var(--space-5)" }}>
                <div className="flex items-center justify-between" style={{ gap: "var(--space-3)" }}>
                    <span className="flex items-center gap-2" style={{ fontWeight: 500, fontSize: "14px" }}>
                        <Moon style={{ width: 16, height: 16 }} />
                        Slept {hm(s.sleep_minutes)}
                    </span>
                    <Link to="/progress/sleep" style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                        Sleep trends
                    </Link>
                </div>
                <p style={{ fontSize: "12px", color: "var(--text-secondary)", margin: "var(--space-1) 0 0" }}>
                    {clock(s.start!)}–{clock(s.end!)} · REM {hm(s.rem_minutes)} · awake {hm(s.wake_minutes)}
                    {s.efficiency != null && ` · ${Math.round(s.efficiency * 100)}% asleep`}
                    {s.hr_avg_bpm != null && ` · ${Math.round(s.hr_avg_bpm)} bpm`}
                    {ring && ` · alarm ${clock(ring.t)} ${REASON_TEXT[ring.reason] ?? ring.reason}`}
                </p>
                <Hypnogram night={data} height={44} />
            </CardContent>
        </Card>
    );
};

export default LastNightCard;
