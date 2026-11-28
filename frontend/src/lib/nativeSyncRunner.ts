/**
 * The watch sync when the APK runs it natively (plan 0025 §12).
 *
 * Phase 3 kept the poll loop here in JavaScript under a foreground service.
 * The first night showed the WebView freezes outright with the screen off, so
 * an APK with the `HelfWatchSync` plugin runs the whole poll in native code
 * (`app/helf/sync/`), woken by AlarmManager. This class is the page's view of
 * it: the same surface as `WatchSyncRunner`, so the Watch page does not care
 * which one it has, with the native side as the source of truth for polling,
 * progress, the log and the last outcome.
 *
 * Testable: the plugin is injected.
 */

import type { PluginListenerHandle } from "@capacitor/core";

import type { PollOutcome, SyncProgress, SyncReport } from "./unaSync";
import {
    INTERVALS,
    type LogLine,
    OUTCOME_COLORS,
    type RunnerState,
    type SyncRunner,
    describe,
    saveInterval,
} from "./watchSyncRunner";

/** A poll's result as the native side reports it (`SyncEngine.toJson`). */
export interface NativeOutcome {
    kind: PollOutcome["kind"];
    /** Epoch milliseconds. */
    at: number;
    summary: string;
    message?: string;
    report?: SyncReport & { cancelled: boolean };
}

export interface NativeLogLine {
    at: number;
    text: string;
    level: "muted" | "success" | "warning" | "error" | "secondary";
}

export interface NativeState {
    polling: boolean;
    intervalMin: number;
    windowStartHour: number;
    windowEndHour: number;
    /** Epoch ms of the next alarm, or null. */
    nextPollAt: number | null;
    running: boolean;
    progress: SyncProgress | null;
    lastOutcome: NativeOutcome | null;
    log: NativeLogLine[];
}

/** `HelfWatchSyncPlugin.java`. */
export interface NativeSyncPlugin {
    getState(): Promise<NativeState>;
    start(options: {
        deviceId: string;
        baseUrl: string;
        intervalMin: number;
        windowStartHour: number;
        windowEndHour: number;
    }): Promise<NativeState>;
    stop(): Promise<NativeState>;
    syncNow(options: { deviceId: string; baseUrl: string }): Promise<NativeOutcome>;
    hold(): Promise<void>;
    release(): Promise<void>;
    addListener(event: "state", listener: (state: NativeState) => void): Promise<PluginListenerHandle>;
}

const LEVEL_COLORS: Record<NativeLogLine["level"], string> = {
    muted: "var(--text-muted)",
    success: "var(--success)",
    warning: "var(--warning)",
    error: "var(--error)",
    secondary: "var(--text-secondary)",
};

const LOG_LINES = 40;
const WINDOW_KEY = "helf.watch.pollWindow";

/** The user's polling hours, default 10 PM to noon: the night and the morning after. */
export function loadWindow(): { startHour: number; endHour: number } {
    try {
        const v = JSON.parse(localStorage.getItem(WINDOW_KEY) ?? "null") as { startHour?: unknown; endHour?: unknown } | null;
        const ok = (h: unknown): h is number => Number.isInteger(h) && (h as number) >= 0 && (h as number) <= 23;
        if (v && ok(v.startHour) && ok(v.endHour)) return { startHour: v.startHour, endHour: v.endHour };
    } catch {
        // Unreadable: the default.
    }
    return { startHour: 22, endHour: 12 };
}

function saveWindow(w: { startHour: number; endHour: number }): void {
    try {
        localStorage.setItem(WINDOW_KEY, JSON.stringify(w));
    } catch {
        // Private mode: the default comes back next time.
    }
}

export function toPollOutcome(o: NativeOutcome): PollOutcome {
    const at = new Date(o.at);
    if (o.kind === "synced" && o.report) {
        const { listed, fetched, unchanged, skipped } = o.report;
        return { kind: "synced", at, report: { listed, fetched, unchanged, skipped } };
    }
    return { kind: o.kind === "synced" ? "error" : o.kind, at, message: o.message ?? o.summary } as PollOutcome;
}

export interface NativeRunnerDeps {
    plugin: NativeSyncPlugin;
    /** The watch this phone paired with (`NativeWatch`), or null. */
    deviceId: () => string | null;
    /** Where Helf is, e.g. `https://helf.pryce.fyi`; the native side uploads there. */
    baseUrl: string;
    now?: () => Date;
}

export class NativeSyncRunner implements SyncRunner {
    private readonly deps: NativeRunnerDeps;
    private state: RunnerState;
    private readonly listeners = new Set<() => void>();
    /** Lines the page logged itself (pairing, installs), merged with the native log. */
    private local: LogLine[] = [];
    private native: LogLine[] = [];
    /** A setInterval() made while the native state was not loaded yet, or before start(). */
    private intervalMin: number;
    private lastNative: NativeOutcome | null = null;
    readonly ready: Promise<void>;

    constructor(deps: NativeRunnerDeps, intervalMin = 15) {
        this.deps = deps;
        this.intervalMin = intervalMin;
        this.state = {
            polling: false,
            intervalMin,
            busy: false,
            progress: null,
            log: [],
            lastOutcome: null,
            window: loadWindow(),
            nextPollAt: null,
        };
        void deps.plugin.addListener("state", (s) => this.apply(s));
        this.ready = deps.plugin.getState().then(
            (s) => this.apply(s),
            () => {},
        );
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    getState = (): RunnerState => this.state;

    private set(patch: Partial<RunnerState>): void {
        this.state = { ...this.state, ...patch };
        for (const l of this.listeners) l();
    }

    private now(): Date {
        return this.deps.now?.() ?? new Date();
    }

    private mergedLog(): LogLine[] {
        return [...this.local, ...this.native].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, LOG_LINES);
    }

    private apply(s: NativeState): void {
        this.native = s.log.map((l) => ({ at: new Date(l.at), text: l.text, color: LEVEL_COLORS[l.level] ?? LEVEL_COLORS.muted }));
        // While stopped, the interval shown is the one the page chose, so a
        // choice made before start() is not overwritten by the stored one.
        if (s.polling) this.intervalMin = s.intervalMin;
        // Likewise the window: the native one while polling, the page's otherwise.
        const window = s.polling ? { startHour: s.windowStartHour, endHour: s.windowEndHour } : this.state.window;
        // Same outcome, same object: the page refetches Helf's file count
        // whenever lastOutcome changes, and progress events arrive 4 a second.
        const prev = this.lastNative;
        const same = prev && s.lastOutcome && prev.at === s.lastOutcome.at && prev.kind === s.lastOutcome.kind;
        this.lastNative = s.lastOutcome;
        this.set({
            polling: s.polling,
            intervalMin: this.intervalMin,
            window,
            nextPollAt: s.polling && s.nextPollAt ? new Date(s.nextPollAt) : null,
            progress: s.progress,
            lastOutcome: same ? this.state.lastOutcome : s.lastOutcome ? toPollOutcome(s.lastOutcome) : null,
            log: this.mergedLog(),
        });
    }

    log = (text: string, color = "var(--text-muted)"): void => {
        this.local = [{ at: this.now(), text, color }, ...this.local].slice(0, LOG_LINES);
        this.set({ log: this.mergedLog() });
    };

    setInterval(min: number): void {
        if (this.state.polling || !INTERVALS.includes(min)) return;
        this.intervalMin = min;
        saveInterval(min);
        this.set({ intervalMin: min });
    }

    setWindow(startHour: number, endHour: number): void {
        if (this.state.polling) return;
        const window = { startHour, endHour };
        saveWindow(window);
        this.set({ window });
    }

    start(): void {
        if (this.state.polling) return;
        const deviceId = this.deps.deviceId();
        if (!deviceId) {
            this.log("No watch paired with this phone yet. Tap Pair watch.", "var(--warning)");
            return;
        }
        this.set({ polling: true });
        this.deps.plugin
            .start({
                deviceId,
                baseUrl: this.deps.baseUrl,
                intervalMin: this.intervalMin,
                windowStartHour: this.state.window?.startHour ?? 22,
                windowEndHour: this.state.window?.endHour ?? 12,
            })
            .then((s) => this.apply(s))
            .catch((e) => {
                this.set({ polling: false });
                this.log(`Could not start background sync: ${(e as Error).message}`, "var(--warning)");
            });
    }

    stop(): void {
        if (!this.state.polling) return;
        this.set({ polling: false, progress: null });
        this.deps.plugin
            .stop()
            .then((s) => this.apply(s))
            .catch(() => {});
    }

    async syncNow(): Promise<PollOutcome | null> {
        if (this.state.busy || this.state.polling) return null;
        const deviceId = this.deps.deviceId();
        if (!deviceId) {
            const outcome: PollOutcome = {
                kind: "unpaired",
                at: this.now(),
                message: "No watch paired with this phone yet. Tap Pair watch.",
            };
            this.log(describe(outcome), OUTCOME_COLORS.unpaired);
            return outcome;
        }
        this.set({ busy: true });
        try {
            return toPollOutcome(await this.deps.plugin.syncNow({ deviceId, baseUrl: this.deps.baseUrl }));
        } catch (e) {
            this.log((e as Error).message, "var(--warning)");
            return null;
        } finally {
            this.set({ busy: false, progress: null });
        }
    }
}
