import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import LogDisclosure from "@/components/LogDisclosure";
import { watchBatteryApi, type WatchBatteryEntry } from "@/lib/api";

/**
 * The Sleep Log app's battery log (plan 0024 §11): one line when a recording
 * starts and one when it stops (app 1.1.0 also logged at start and every so
 * often). It is here so a night's battery cost can be read off, and a flat
 * battery told apart from a bug in the app. Folded until opened, and only
 * fetched then; newest first, the latest few lines, the rest behind a toggle.
 */
const COLLAPSED_ROWS = 20;
const RANGES = [7, 30] as const;

const EVENT_TEXT: Record<WatchBatteryEntry["event"], string> = {
    app_start: "App started",
    recording_start: "Recording started",
    recording_stop: "Recording stopped",
    periodic: "Check",
};

function eventText(entry: WatchBatteryEntry): string {
    const base = EVENT_TEXT[entry.event] ?? entry.event;
    return entry.reason && entry.event.startsWith("recording") ? `${base} · ${entry.reason.replace(/_/g, " ")}` : base;
}

const time = (iso: string) =>
    new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const BatteryLog = () => {
    const [days, setDays] = useState<number>(7);
    const [all, setAll] = useState(false);
    const [open, setOpen] = useState(false);
    const { data, isLoading, isError } = useQuery({
        queryKey: ["watch-battery-log", days],
        queryFn: () => watchBatteryApi.log(days),
        enabled: open,
    });

    const entries = data ?? [];
    const shown = all ? entries : entries.slice(0, COLLAPSED_ROWS);

    return (
        <LogDisclosure
            title="Watch battery log"
            open={open}
            onToggle={() => setOpen((v) => !v)}
            testId="battery-log"
            actions={
                <span className="flex items-center gap-1" role="group" aria-label="Range">
                    {RANGES.map((d) => (
                        <Button
                            key={d}
                            size="sm"
                            variant={d === days ? "secondary" : "ghost"}
                            aria-pressed={d === days}
                            onClick={() => {
                                setDays(d);
                                setAll(false);
                            }}
                        >
                            {d} days
                        </Button>
                    ))}
                </span>
            }
        >
            {isLoading ? (
                <p className="battery-log__empty">Loading</p>
            ) : isError ? (
                <p className="battery-log__empty">Could not load the battery log</p>
            ) : entries.length === 0 ? (
                <p className="battery-log__empty">Nothing logged in the last {days} days</p>
            ) : (
                <>
                    <table className="battery-log">
                        <thead>
                            <tr>
                                <th scope="col">Time</th>
                                <th scope="col" className="battery-log__num">
                                    Battery
                                </th>
                                <th scope="col">Event</th>
                                <th scope="col">Version</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((e) => (
                                <tr key={`${e.ts}-${e.event}`}>
                                    <td className="battery-log__mono">{time(e.ts)}</td>
                                    <td className="battery-log__mono battery-log__num">
                                        {e.charging && (
                                            <Zap
                                                aria-label="Charging"
                                                style={{ width: 12, height: 12, marginRight: 4, verticalAlign: "-1px" }}
                                            />
                                        )}
                                        {e.level_percent === null ? "—" : `${e.level_percent.toFixed(1)}%`}
                                    </td>
                                    <td>{eventText(e)}</td>
                                    <td className="battery-log__mono">{e.app_version ?? "—"}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {entries.length > COLLAPSED_ROWS && (
                        <Button
                            variant="ghost"
                            size="sm"
                            style={{ marginTop: "var(--space-2)" }}
                            onClick={() => setAll((v) => !v)}
                        >
                            {all ? "Show latest" : `Show all ${entries.length}`}
                        </Button>
                    )}
                </>
            )}
        </LogDisclosure>
    );
};

export default BatteryLog;
