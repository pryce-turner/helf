import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlarmClock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { sleepApi, type SleepSettings as Settings, type SleepSettingsStatus } from "@/lib/api";
import { pushSleepConfig } from "@/lib/sleepConfig";
import { getWatchConnector } from "@/lib/watchConnector";

/**
 * Settings › Sleep (plan 0031): the smart alarm and raw recording, written to
 * the watch as /Apps/SleepLog/alarm.json. The nights themselves are on
 * Progress › Sleep and the day view.
 *
 * Save stores the settings in Helf, then writes them to the watch straight
 * away over Bluetooth; Sleep Log picks them up within a minute. When the watch
 * is out of reach the settings wait in Helf, and "Send to watch" tries again.
 */

const DAYS = ["S", "M", "T", "W", "T", "F", "S"];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const WINDOWS = [0, 15, 20, 30, 45, 60];

const noteStyle = { fontSize: "12px", color: "var(--text-secondary)" } as const;
const rowStyle = { marginTop: "var(--space-3)" } as const;

const when = (iso: string) =>
    new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const SleepSettings = () => {
    const queryClient = useQueryClient();
    const { data: status, isError } = useQuery({ queryKey: ["sleep-settings"], queryFn: sleepApi.settings });
    const [draft, setDraft] = useState<Settings | null>(null);
    const [busy, setBusy] = useState<"save" | "send" | null>(null);
    const [message, setMessage] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
    const connector = getWatchConnector();

    useEffect(() => {
        if (status && draft === null) setDraft(status.settings);
    }, [status, draft]);

    const dirty = useMemo(
        () => status != null && draft != null && JSON.stringify(draft) !== JSON.stringify(status.settings),
        [status, draft],
    );

    const setStatus = (s: SleepSettingsStatus) => queryClient.setQueryData(["sleep-settings"], s);

    const send = async (s: SleepSettingsStatus) => {
        if (!connector.isSupported()) {
            setMessage({ text: "Saved in Helf. Open Helf on the phone paired with the watch to send it.", tone: "error" });
            return;
        }
        setBusy("send");
        try {
            await pushSleepConfig(s, {
                connect: (options) => connector.connect(options),
                markPushed: async (crc) => setStatus(await sleepApi.markPushed(crc)),
            });
            setMessage({ text: "On the watch. Sleep Log uses it within a minute.", tone: "ok" });
        } catch (e) {
            setMessage({ text: `Saved in Helf, not on the watch yet: ${(e as Error).message}`, tone: "error" });
        } finally {
            setBusy(null);
        }
    };

    const save = async () => {
        if (!draft) return;
        setBusy("save");
        setMessage(null);
        let saved: SleepSettingsStatus;
        try {
            saved = await sleepApi.save(draft);
            setStatus(saved);
            setDraft(saved.settings);
        } catch (e) {
            setMessage({ text: `Could not save: ${(e as Error).message}`, tone: "error" });
            setBusy(null);
            return;
        }
        await send(saved);
    };

    if (isError) {
        return (
            <Card className="animate-in section">
                <CardContent style={{ paddingTop: "var(--space-4)", ...noteStyle }}>Could not load the sleep settings.</CardContent>
            </Card>
        );
    }
    if (!status || !draft) return null;

    const a = draft.alarm;
    const setAlarm = (patch: Partial<Settings["alarm"]>) => setDraft({ ...draft, alarm: { ...a, ...patch } });
    const toggleDay = (d: number) =>
        setAlarm({ days: a.days.includes(d) ? a.days.filter((x) => x !== d) : [...a.days, d].sort() });

    return (
        <>
            <Card className="animate-in section">
                <CardContent style={{ paddingTop: "var(--space-4)" }} data-testid="sleep-settings">
                    <label className="flex items-center gap-2" style={{ fontSize: "14px", fontWeight: 500 }}>
                        <input type="checkbox" checked={a.enabled} onChange={(e) => setAlarm({ enabled: e.target.checked })} />
                        <AlarmClock style={{ width: 16, height: 16 }} />
                        Smart alarm
                    </label>
                    <p style={{ ...noteStyle, marginTop: "var(--space-1)" }}>
                        Wakes you at the first stir in the window before the set time, and at the set time if there is none.
                        It vibrates every 10 seconds until you walk a few steps or take the watch off, for up to 5 minutes.
                    </p>

                    <div className="flex items-center gap-3" style={{ ...rowStyle, flexWrap: "wrap" }}>
                        <label className="flex items-center gap-2" style={{ fontSize: "14px" }}>
                            Wake by
                            <input
                                type="time"
                                value={a.time}
                                onChange={(e) => e.target.value && setAlarm({ time: e.target.value })}
                                style={{ font: "inherit", background: "transparent", color: "inherit" }}
                            />
                        </label>
                        <label className="flex items-center gap-2" style={{ fontSize: "14px" }}>
                            Window
                            <select
                                value={a.window_min}
                                onChange={(e) => setAlarm({ window_min: Number(e.target.value) })}
                                style={{ font: "inherit", background: "transparent", color: "inherit" }}
                            >
                                {WINDOWS.map((w) => (
                                    <option key={w} value={w}>
                                        {w === 0 ? "none" : `${w} min`}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>

                    <div className="flex gap-1" role="group" aria-label="Days" style={rowStyle}>
                        {DAYS.map((label, d) => (
                            <Button
                                key={d}
                                size="sm"
                                variant={a.days.includes(d) ? "secondary" : "ghost"}
                                aria-pressed={a.days.includes(d)}
                                aria-label={DAY_NAMES[d]}
                                onClick={() => toggleDay(d)}
                            >
                                {label}
                            </Button>
                        ))}
                    </div>

                    <label className="flex items-center gap-2" style={{ ...rowStyle, fontSize: "14px" }}>
                        <input type="checkbox" checked={a.buzzer} onChange={(e) => setAlarm({ buzzer: e.target.checked })} />
                        Add the buzzer after a minute
                    </label>
                    <label className="flex items-center gap-2" style={{ ...rowStyle, fontSize: "14px" }}>
                        <input type="checkbox" checked={draft.raw} onChange={(e) => setDraft({ ...draft, raw: e.target.checked })} />
                        Keep raw recordings
                    </label>
                    <p style={{ ...noteStyle, marginTop: "var(--space-1)" }}>
                        Full-rate motion and heart rate, kept on the watch alongside the streams, for checking a night by
                        hand. Costs battery; leave off.
                    </p>

                    <div className="flex items-center gap-2" style={{ ...rowStyle, flexWrap: "wrap" }}>
                        <Button onClick={() => void save()} disabled={busy !== null || !dirty}>
                            {busy === "save" ? "Saving" : busy === "send" ? "Sending to the watch" : "Save"}
                        </Button>
                        {!dirty && !status.on_watch && (
                            <Button variant="secondary" onClick={() => void send(status)} disabled={busy !== null}>
                                Send to watch
                            </Button>
                        )}
                        <span style={noteStyle} data-testid="sleep-settings-status">
                            {dirty
                                ? "Not saved"
                                : status.on_watch
                                  ? `On the watch since ${when(status.pushed!.at)}`
                                  : "Saved in Helf, not on the watch yet"}
                        </span>
                    </div>
                    <p style={{ ...noteStyle, marginTop: "var(--space-3)" }}>
                        Your nights are on <Link to="/progress/sleep">Progress › Sleep</Link>, and each morning's on its day.
                    </p>
                    {message && (
                        <p
                            role="status"
                            style={{ ...noteStyle, marginTop: "var(--space-2)", color: message.tone === "error" ? "var(--error)" : "var(--success)" }}
                        >
                            {message.text}
                        </p>
                    )}
                </CardContent>
            </Card>

        </>
    );
};

export default SleepSettings;
