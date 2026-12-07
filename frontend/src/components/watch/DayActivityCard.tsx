import { useQuery } from "@tanstack/react-query";
import { Footprints } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { watchDailyApi } from "@/lib/api";

const note = { fontSize: "12px", color: "var(--text-secondary)" } as const;

/**
 * The watch's totals for the day on the day view: steps, active minutes,
 * resting and average heart rate, floors. Nothing at all when the watch sent nothing for that
 * day, which includes today until its file syncs after midnight.
 */
const DayActivityCard = ({ date }: { date: string }) => {
    const { data } = useQuery({
        queryKey: ["daily-health", date],
        queryFn: () => watchDailyApi.day(date),
        retry: false,
        staleTime: 5 * 60_000,
    });
    if (!data || data.steps == null) return null;

    const floors = (data.floors_up ?? 0) + (data.floors_down ?? 0) > 0;
    const details = [
        data.active_minutes != null && `${data.active_minutes} active min`,
        data.resting_hr_bpm != null && `resting ${Math.round(data.resting_hr_bpm)} bpm`,
        data.hr_avg_bpm != null && `average ${Math.round(data.hr_avg_bpm)} bpm`,
        floors && `floors ${data.floors_up ?? 0} up, ${data.floors_down ?? 0} down`,
    ].filter(Boolean);

    return (
        <Card className="animate-in" style={{ marginBottom: "var(--space-6)" }} data-testid="day-activity">
            <CardContent style={{ padding: "var(--space-4) var(--space-5)" }}>
                <span className="flex items-center gap-2" style={{ fontWeight: 500, fontSize: "14px" }}>
                    <Footprints style={{ width: 16, height: 16 }} />
                    {data.steps.toLocaleString("en-US")} steps
                </span>
                {details.length > 0 && <p style={{ ...note, margin: "var(--space-1) 0 0" }}>{details.join(" · ")}</p>}
            </CardContent>
        </Card>
    );
};

export default DayActivityCard;
