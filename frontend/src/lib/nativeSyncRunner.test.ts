import { describe, expect, it, vi } from "vitest";

import { type NativeState, type NativeSyncPlugin, NativeSyncRunner, toPollOutcome } from "./nativeSyncRunner";
import type { WatchSession } from "./unaSync";
import { holdingNativeSync } from "./watchConnector";

function idle(over: Partial<NativeState> = {}): NativeState {
    return {
        polling: false,
        intervalMin: 15,
        windowStartHour: 22,
        windowEndHour: 12,
        nextPollAt: null,
        running: false,
        progress: null,
        lastOutcome: null,
        log: [],
        ...over,
    };
}

/** A plugin that keeps its state like SyncEngine does and emits it on change. */
function fakePlugin(initial = idle()) {
    let state = initial;
    let emit: ((s: NativeState) => void) | null = null;
    const calls: string[] = [];
    const push = (patch: Partial<NativeState>) => {
        state = { ...state, ...patch };
        emit?.(state);
    };
    const plugin: NativeSyncPlugin = {
        getState: async () => state,
        start: async (o) => {
            calls.push(`start ${o.deviceId} ${o.baseUrl} ${o.intervalMin} ${o.windowStartHour}-${o.windowEndHour}`);
            push({
                polling: true,
                intervalMin: o.intervalMin,
                windowStartHour: o.windowStartHour,
                windowEndHour: o.windowEndHour,
                nextPollAt: Date.parse("2026-11-29T06:00:00Z"),
            });
            return state;
        },
        stop: async () => {
            calls.push("stop");
            push({ polling: false });
            return state;
        },
        syncNow: async (o) => {
            calls.push(`syncNow ${o.deviceId}`);
            return {
                kind: "synced",
                at: Date.parse("2026-11-28T19:00:00Z"),
                summary: "1 file uploaded, 3 on the watch",
                report: { listed: 3, fetched: ["/a"], unchanged: 2, skipped: [], cancelled: false },
            };
        },
        hold: async () => void calls.push("hold"),
        release: async () => void calls.push("release"),
        addListener: async (_e, l) => {
            emit = l;
            return { remove: async () => {} };
        },
    };
    return { plugin, calls, push };
}

function setup(initial?: NativeState, deviceId: string | null = "AA:BB") {
    const fake = fakePlugin(initial);
    const runner = new NativeSyncRunner(
        { plugin: fake.plugin, deviceId: () => deviceId, baseUrl: "https://helf.example", now: () => new Date("2026-11-28T19:30:00Z") },
        30,
    );
    return { runner, ...fake };
}

describe("NativeSyncRunner", () => {
    it("starts the native sync with the paired watch, the server and the chosen interval", async () => {
        const { runner, calls } = setup();
        await runner.ready;
        runner.start();
        await vi.waitFor(() => expect(calls).toContain("start AA:BB https://helf.example 30 22-12"));
        expect(runner.getState().polling).toBe(true);
        expect(runner.getState().nextPollAt).toEqual(new Date("2026-11-29T06:00:00Z"));
        runner.stop();
        await vi.waitFor(() => expect(calls).toContain("stop"));
        expect(runner.getState().polling).toBe(false);
    });

    it("polls only in the chosen hours, which stick for next time", async () => {
        localStorage.removeItem("helf.watch.pollWindow");
        const { runner, calls } = setup();
        await runner.ready;
        expect(runner.getState().window).toEqual({ startHour: 22, endHour: 12 });
        runner.setWindow(21, 11);
        runner.start();
        await vi.waitFor(() => expect(calls).toContain("start AA:BB https://helf.example 30 21-11"));
        runner.setWindow(1, 2); // ignored while polling
        expect(runner.getState().window).toEqual({ startHour: 21, endHour: 11 });
        expect(setup().runner.getState().window).toEqual({ startHour: 21, endHour: 11 });
        localStorage.removeItem("helf.watch.pollWindow");
    });

    it("picks up a sync already running in the background when the page opens", async () => {
        const { runner } = setup(
            idle({
                polling: true,
                intervalMin: 15,
                log: [{ at: Date.parse("2026-11-28T03:00:00Z"), text: "nothing new, 60 on the watch", level: "success" }],
                lastOutcome: {
                    kind: "unreachable",
                    at: Date.parse("2026-11-28T03:00:00Z"),
                    summary: "The watch did not answer",
                    message: "The watch did not answer",
                },
            }),
        );
        await runner.ready;
        const s = runner.getState();
        expect(s.polling).toBe(true);
        expect(s.intervalMin).toBe(15);
        expect(s.log[0]).toMatchObject({ text: "nothing new, 60 on the watch", color: "var(--success)" });
        expect(s.lastOutcome).toMatchObject({ kind: "unreachable", message: "The watch did not answer" });
    });

    it("follows native events: Stop pressed in the notification ends polling on the page", async () => {
        const { runner, push } = setup(idle({ polling: true }));
        await runner.ready;
        push({ polling: false });
        expect(runner.getState().polling).toBe(false);
    });

    it("keeps lastOutcome's identity across progress events", async () => {
        const at = Date.parse("2026-11-28T19:00:00Z");
        const { runner, push } = setup(idle({ lastOutcome: { kind: "synced", at, summary: "x", report: { listed: 1, fetched: [], unchanged: 1, skipped: [], cancelled: false } } }));
        await runner.ready;
        const first = runner.getState().lastOutcome;
        push({ progress: { phase: "fetching", done: 0, total: 3, bytesDone: 10, bytesTotal: 100 } });
        expect(runner.getState().lastOutcome).toBe(first);
        expect(runner.getState().progress?.bytesDone).toBe(10);
    });

    it("merges the page's own lines with the native log, newest first", async () => {
        const { runner, push } = setup();
        await runner.ready;
        runner.log("Paired with UNA Watch.", "var(--success)");
        push({ log: [{ at: Date.parse("2026-11-28T19:00:00Z"), text: "older native line", level: "muted" }] });
        expect(runner.getState().log.map((l) => l.text)).toEqual(["Paired with UNA Watch.", "older native line"]);
    });

    it("Sync now runs natively and returns the outcome", async () => {
        const { runner, calls } = setup();
        await runner.ready;
        const o = await runner.syncNow();
        expect(calls).toContain("syncNow AA:BB");
        expect(o).toMatchObject({ kind: "synced", report: { fetched: ["/a"] } });
        expect(runner.getState().busy).toBe(false);
    });

    it("does not start without a paired watch", async () => {
        const { runner, calls } = setup(undefined, null);
        await runner.ready;
        runner.start();
        expect(calls).toEqual([]);
        expect(runner.getState().log[0].text).toMatch(/No watch paired/);
        expect((await runner.syncNow())?.kind).toBe("unpaired");
    });
});

describe("toPollOutcome", () => {
    it("maps a native failure to the JS outcome shape", () => {
        expect(toPollOutcome({ kind: "error", at: 0, summary: "boom", message: "boom" })).toEqual({
            kind: "error",
            at: new Date(0),
            message: "boom",
        });
    });
});

describe("holdingNativeSync", () => {
    const session = (log: string[]): WatchSession => ({
        client: {} as WatchSession["client"],
        version: 5,
        disconnect: () => void log.push("disconnect"),
    });

    it("holds the native sync for the length of the page's session, and releases once", async () => {
        const log: string[] = [];
        const plugin = { hold: async () => void log.push("hold"), release: async () => void log.push("release") };
        const s = await holdingNativeSync(plugin, async () => {
            log.push("open");
            return session(log);
        });
        s.disconnect();
        s.disconnect();
        expect(log).toEqual(["hold", "open", "disconnect", "release", "disconnect"]);
    });

    it("releases when the session fails to open", async () => {
        const log: string[] = [];
        const plugin = { hold: async () => void log.push("hold"), release: async () => void log.push("release") };
        await expect(
            holdingNativeSync(plugin, async () => {
                throw new Error("unreachable");
            }),
        ).rejects.toThrow("unreachable");
        expect(log).toEqual(["hold", "release"]);
    });

    it("is a pass-through without the native sync", async () => {
        const log: string[] = [];
        await holdingNativeSync(null, async () => session(log));
        expect(log).toEqual([]);
    });
});
