import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlarmClock, Moon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
    sleepApi,
    type SleepNight,
    type SleepNightDetail,
    type SleepSettings as Settings,
    type SleepSettingsStatus,
    type SleepStage,
} from "@/lib/api";
import { pushSleepConfig } from "@/lib/sleepConfig";
import { getWatchConnector } from "@/lib/watchConnector";

/**
 * Settings › Sleep (plan 0031): the smart alarm and raw recording, written to
 * the watch as /Apps/SleepLog/alarm.json, and the nights Helf has scored from
 * the watch's streams.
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

const STAGE_COLOR: Record<SleepStage, string> = {
    wake: "var(--warning)",
    rem: "var(--accent)",
    nrem: "var(--text-secondary)",
};
const STAGE_ROW: Record<SleepStage, number> = { wake: 0, rem: 1, nrem: 2 };

const clock = (iso: string) => iso.slice(11, 16);
const hm = (minutes: number | null | undefined) =>
    minutes == null ? "–" : `${Math.floor(minutes / 60)}h ${String(Math.round(minutes % 60)).padStart(2, "0")}m`;
const when = (iso: string) =>
    new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const REASON_TEXT: Record<string, string> = {
    arousal: "early, at a stir",
    motion: "early, on movement",
    heart_rate: "early, on heart rate",
    deadline: "at the set time",
};

function nightLabel(n: SleepNight): string {
    const d = new Date(`${n.night}T12:00:00`);
    return `Night of ${d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}`;
}

const Hypnogram = ({ night }: { night: SleepNightDetail }) => {
    const epochs = night.epochs;
    if (!epochs.length) return null;
    const t0 = epochs[0].unix;
    const span = epochs[epochs.length - 1].unix + 30 - t0;
    const ring = night.alarms.find((a) => a.event === "ring");
    return (
        <figure style={{ margin: "var(--space-3) 0 0" }}>
            <svg
                viewBox={`0 0 ${span} 3`}
                preserveAspectRatio="none"
                role="img"
                aria-label="Sleep stages through the night"
                style={{ width: "100%", height: 60, display: "block" }}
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
            <figcaption className="flex items-center justify-between" style={noteStyle}>
                <span>{clock(epochs[0].t)}</span>
                <span>
                    <span style={{ color: STAGE_COLOR.wake }}>Wake</span> ·{" "}
                    <span style={{ color: STAGE_COLOR.rem }}>REM</span> · NREM
                    {ring && ` · alarm ${clock(ring.t)}`}
                </span>
                <span>{clock(epochs[epochs.length - 1].t)}</span>
            </figcaption>
        </figure>
    );
};

const Nights = () => {
    const { data: nights, isLoading, isError } = useQuery({
        queryKey: ["sleep-nights"],
        queryFn: () => sleepApi.nights(14),
    });
    const [open, setOpen] = useState<string | null>(null);
    const latest = nights?.find((n) => n.scored)?.night ?? null;
    const shown = open ?? latest;
    const { data: detail } = useQuery({
        queryKey: ["sleep-night", shown],
        queryFn: () => sleepApi.night(shown!),
        enabled: shown !== null,
    });

    if (isLoading) return <p style={noteStyle}>Loading nights</p>;
    if (isError) return <p style={noteStyle}>Could not load the nights</p>;
    if (!nights?.length) return <p style={noteStyle}>No nights recorded in the last two weeks.</p>;

    return (
        <div>
            {detail && detail.night === shown && <Hypnogram night={detail} />}
            <ul className="sleep-nights" style={{ listStyle: "none", padding: 0, margin: "var(--space-3) 0 0" }}>
                {nights.map((n) => {
                    const s = n.summary;
                    const ring = n.alarms.find((a) => a.event === "ring");
                    return (
                        <li key={n.night} style={{ borderTop: "1px solid var(--border-subtle)", padding: "var(--space-2) 0" }}>
                            <button
                                type="button"
                                onClick={() => setOpen(n.night)}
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
            {detail && (
                <p style={{ ...noteStyle, marginTop: "var(--space-2)" }}>
                    Wake / NREM / REM from heart rate and wrist motion (Walch et al. 2019), trained {detail.model.trained} on
                    31 lab-scored nights. Light and deep sleep are not told apart.
                </p>
            )}
        </div>
    );
};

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

            <Card className="animate-in section">
                <CardContent style={{ paddingTop: "var(--space-4)" }}>
                    <span className="flex items-center gap-2" style={{ fontWeight: 500 }}>
                        <Moon style={{ width: 16, height: 16 }} />
                        Nights
                    </span>
                    <Nights />
                </CardContent>
            </Card>
        </>
    );
};

export default SleepSettings;
