import { describe, expect, it, vi } from "vitest";

import { type ScaleNativeState, type ScaleSyncPlugin, createScaleAutoSync, toAutoSyncState } from "./scaleSync";

function idle(over: Partial<ScaleNativeState> = {}): ScaleNativeState {
    return {
        enabled: false,
        paired: false,
        deviceName: null,
        status: "off",
        nextReadAt: null,
        lastSyncAt: null,
        lastResult: null,
        lastSummary: null,
        lastError: null,
        pendingReadings: 0,
        log: [],
        ...over,
    };
}

/** A plugin that keeps its state like ScaleEngine does and emits it on change. */
function fakePlugin(initial = idle()) {
    let state = initial;
    let emit: ((s: ScaleNativeState) => void) | null = null;
    const calls: string[] = [];
    const removed: string[] = [];
    const push = (patch: Partial<ScaleNativeState>) => {
        state = { ...state, ...patch };
        emit?.(state);
    };
    const plugin: ScaleSyncPlugin = {
        getState: async () => state,
        pair: async () => {
            calls.push("pair");
            push({ paired: true, deviceName: "BF720" });
            return state;
        },
        forget: async () => {
            calls.push("forget");
            push({ paired: false, enabled: false, deviceName: null, status: "off" });
            return state;
        },
        start: async (o) => {
            calls.push(`start ${o.baseUrl} ${o.consentCode}`);
            if (!state.paired) throw new Error("No scale paired with this phone yet. Pair it first.");
            push({ enabled: true, status: "waiting" });
            return state;
        },
        resume: async () => {
            calls.push("resume");
            return state;
        },
        stop: async () => {
            calls.push("stop");
            push({ enabled: false, status: "off" });
            return state;
        },
        syncNow: async (o) => {
            calls.push(`syncNow ${o.consentCode}`);
            return { kind: "synced", at: 1, summary: "2 readings, 1 new", readings: 2, imported: 1, skipped: 1 };
        },
        addListener: async (_e, l) => {
            emit = l;
            return { remove: async () => void removed.push("state") };
        },
    };
    return { plugin, calls, push, removed };
}

const credentials = { consentCode: 4321 };

describe("scale auto-sync over the native plugin", () => {
    it("reads the state, with the last sync as a Date", async () => {
        const { plugin } = fakePlugin(
            idle({ enabled: true, paired: true, deviceName: "BF720", status: "waiting", nextReadAt: Date.parse("2026-11-29T20:00:00Z"), lastSyncAt: Date.parse("2026-11-29T07:31:00Z"), lastResult: "synced", lastSummary: "1 reading, 1 new" }),
        );
        const s = await createScaleAutoSync({ plugin, baseUrl: "https://helf.example" }).getState();
        expect(s).toMatchObject({ enabled: true, paired: true, deviceName: "BF720", status: "waiting", lastResult: "synced", lastError: null });
        expect(s.lastSyncAt).toEqual(new Date("2026-11-29T07:31:00Z"));
        expect(s.nextReadAt).toEqual(new Date("2026-11-29T20:00:00Z"));
    });

    it("maps an empty native state to nulls", () => {
        const s = toAutoSyncState(idle());
        expect(s.lastSyncAt).toBeNull();
        expect(s.lastResult).toBeNull();
        expect(s.pendingReadings).toBe(0);
    });

    it("pairs, then switches on with the server and the consent code", async () => {
        const { plugin, calls } = fakePlugin();
        const sync = createScaleAutoSync({ plugin, baseUrl: "https://helf.example" });
        expect((await sync.pair()).paired).toBe(true);
        const on = await sync.setEnabled(true, credentials);
        expect(calls).toContain("start https://helf.example 4321");
        expect(on).toMatchObject({ enabled: true, status: "waiting" });
        const off = await sync.setEnabled(false, credentials);
        expect(calls).toContain("stop");
        expect(off.enabled).toBe(false);
    });

    it("passes the native refusal to switch on unpaired through to the caller", async () => {
        const { plugin } = fakePlugin();
        await expect(createScaleAutoSync({ plugin, baseUrl: "x" }).setEnabled(true, credentials)).rejects.toThrow(/Pair it first/);
    });

    it("forgetting the scale switches it off", async () => {
        const { plugin } = fakePlugin(idle({ enabled: true, paired: true, status: "waiting" }));
        const s = await createScaleAutoSync({ plugin, baseUrl: "x" }).forget();
        expect(s).toMatchObject({ paired: false, enabled: false, status: "off" });
    });

    it("reads the scale now with the code", async () => {
        const { plugin, calls } = fakePlugin();
        const o = await createScaleAutoSync({ plugin, baseUrl: "x" }).readNow(credentials);
        expect(calls).toContain("syncNow 4321");
        expect(o).toMatchObject({ kind: "synced", readings: 2, imported: 1 });
    });

    it("resumes without throwing the state away", async () => {
        const { plugin, calls } = fakePlugin();
        await createScaleAutoSync({ plugin, baseUrl: "x" }).resume();
        expect(calls).toEqual(["resume"]);
    });

    it("streams state changes and stops on unsubscribe", async () => {
        const { plugin, push, removed } = fakePlugin(idle({ paired: true }));
        const sync = createScaleAutoSync({ plugin, baseUrl: "x" });
        const seen: string[] = [];
        const off = sync.subscribe((s) => seen.push(`${s.status}:${s.lastResult}`));
        await vi.waitFor(() => expect(plugin.addListener).toBeDefined());
        await Promise.resolve();
        push({ status: "syncing" });
        push({ status: "waiting", lastResult: "synced" });
        expect(seen).toEqual(["syncing:null", "waiting:synced"]);
        off();
        await vi.waitFor(() => expect(removed).toEqual(["state"]));
    });

    it("removes a listener that was unsubscribed before it registered", async () => {
        const { plugin, removed } = fakePlugin();
        const off = createScaleAutoSync({ plugin, baseUrl: "x" }).subscribe(() => {});
        off();
        await vi.waitFor(() => expect(removed).toEqual(["state"]));
    });
});
