/**
 * Scale auto-sync in the Android app (plan 0029).
 *
 * The BF720 sleeps until someone weighs in, and Web Bluetooth cannot run in
 * the background, so on Android the drain is native: `app/helf/sync/Scale*`
 * keeps a pending Bluetooth connect to the scale from the foreground service,
 * drains it whenever it wakes, and uploads to the same endpoint the web drain
 * uses (`/api/body-composition/sync/scale`). This file is the page's view of
 * it, for the Settings screen: availability, state, pairing, the switch.
 *
 * Per device, like the watch sync (plan 0025 §2): the phone that is always on
 * is the one that turns this on. The scale holds one connection, so two
 * devices draining it would lock each other out.
 *
 * The consent code lives in the page (`saveCredentials` in `scale.ts`) and is
 * handed to the native side on each start; native keeps its own copy to
 * survive a restart. Testable: the plugin is injected.
 */

import { Capacitor, type PluginListenerHandle, registerPlugin } from "@capacitor/core";

import type { ScaleCredentials } from "./scale";

export type ScaleResultKind = "synced" | "unreachable" | "unpaired" | "error";

/**
 * What the native side is doing: not on, waiting for the daily noon read, or reading.
 * "retrying" came only from APK 1.4's always-on connect and is kept for it.
 */
export type ScaleStatus = "off" | "waiting" | "syncing" | "retrying";

/** `ScaleEngine.state()` as the plugin sends it. */
export interface ScaleNativeState {
    enabled: boolean;
    paired: boolean;
    deviceName: string | null;
    status: ScaleStatus;
    /** Epoch ms of the next noon read, or null (off, or an APK before the daily read). */
    nextReadAt?: number | null;
    /** Epoch ms of the last read that reached Helf, or null. */
    lastSyncAt: number | null;
    lastResult: ScaleResultKind | null;
    lastSummary: string | null;
    lastError: string | null;
    /** Readings drained from the scale that Helf has not accepted yet (kept for the next try). */
    pendingReadings: number;
    log: { at: number; text: string; level: "muted" | "success" | "warning" | "error" | "secondary" }[];
}

/** A read made by `readScaleNow`, as `ScaleEngine.outcomeJson` reports it. */
export interface ScaleReadOutcome {
    kind: ScaleResultKind;
    /** Epoch milliseconds. */
    at: number;
    summary: string;
    message?: string;
    readings: number;
    imported: number;
    skipped: number;
}

/** `HelfScaleSyncPlugin.java`. */
export interface ScaleSyncPlugin {
    getState(): Promise<ScaleNativeState>;
    pair(): Promise<ScaleNativeState>;
    forget(): Promise<ScaleNativeState>;
    start(options: { baseUrl: string; consentCode: number }): Promise<ScaleNativeState>;
    resume(): Promise<ScaleNativeState>;
    stop(): Promise<ScaleNativeState>;
    syncNow(options: { baseUrl: string; consentCode: number }): Promise<ScaleReadOutcome>;
    addListener(event: "state", listener: (state: ScaleNativeState) => void): Promise<PluginListenerHandle>;
}

/** What the Settings screen reads. */
export interface ScaleAutoSyncState {
    enabled: boolean;
    paired: boolean;
    deviceName: string | null;
    status: ScaleStatus;
    nextReadAt: Date | null;
    lastSyncAt: Date | null;
    lastResult: ScaleResultKind | null;
    /** "2 readings, 1 new", or why the last attempt failed. */
    lastSummary: string | null;
    /** The last failure's message, cleared by the next success. */
    lastError: string | null;
    pendingReadings: number;
}

const OFF: ScaleAutoSyncState = {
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
};

export function toAutoSyncState(s: ScaleNativeState): ScaleAutoSyncState {
    return {
        enabled: s.enabled,
        paired: s.paired,
        deviceName: s.deviceName ?? null,
        status: s.status,
        nextReadAt: s.nextReadAt ? new Date(s.nextReadAt) : null,
        lastSyncAt: s.lastSyncAt ? new Date(s.lastSyncAt) : null,
        lastResult: s.lastResult ?? null,
        lastSummary: s.lastSummary ?? null,
        lastError: s.lastError ?? null,
        pendingReadings: s.pendingReadings ?? 0,
    };
}

export interface ScaleAutoSync {
    getState(): Promise<ScaleAutoSyncState>;
    setEnabled(enabled: boolean, credentials: ScaleCredentials): Promise<ScaleAutoSyncState>;
    pair(): Promise<ScaleAutoSyncState>;
    forget(): Promise<ScaleAutoSyncState>;
    readNow(credentials: ScaleCredentials): Promise<ScaleReadOutcome>;
    resume(): Promise<void>;
    subscribe(listener: (state: ScaleAutoSyncState) => void): () => void;
}

export interface ScaleAutoSyncDeps {
    plugin: ScaleSyncPlugin;
    /** Where Helf is, e.g. `https://helf.pryce.fyi`; the native side uploads there. */
    baseUrl: string;
}

export function createScaleAutoSync({ plugin, baseUrl }: ScaleAutoSyncDeps): ScaleAutoSync {
    return {
        getState: async () => toAutoSyncState(await plugin.getState()),
        setEnabled: async (enabled, credentials) =>
            toAutoSyncState(
                enabled
                    ? await plugin.start({ baseUrl, consentCode: credentials.consentCode })
                    : await plugin.stop(),
            ),
        pair: async () => toAutoSyncState(await plugin.pair()),
        forget: async () => toAutoSyncState(await plugin.forget()),
        readNow: (credentials) => plugin.syncNow({ baseUrl, consentCode: credentials.consentCode }),
        resume: async () => {
            await plugin.resume();
        },
        subscribe: (listener) => {
            // The listener registers asynchronously; removing before it has
            // registered must still remove it.
            let handle: PluginListenerHandle | null = null;
            let removed = false;
            void plugin
                .addListener("state", (s) => listener(toAutoSyncState(s)))
                .then((h) => {
                    if (removed) void h.remove();
                    else handle = h;
                });
            return () => {
                removed = true;
                if (handle) void handle.remove();
            };
        },
    };
}

let scalePlugin: ScaleSyncPlugin | null | undefined;

/**
 * The APK's native scale sync, or null in a browser or an APK from before it.
 * The web code comes from the server and can be newer than the APK, so this is
 * a feature check, not a platform check.
 */
export function getScaleSyncPlugin(): ScaleSyncPlugin | null {
    if (scalePlugin === undefined) {
        scalePlugin = Capacitor.isPluginAvailable("HelfScaleSync")
            ? registerPlugin<ScaleSyncPlugin>("HelfScaleSync")
            : null;
    }
    return scalePlugin;
}

/** The Android app, with an APK that has the native scale sync. */
export function isScaleAutoSyncAvailable(): boolean {
    return Capacitor.getPlatform() === "android" && getScaleSyncPlugin() !== null;
}

/** On Android without it: the APK needs updating (Settings shows a prompt, as for the watch). */
export function needsAppUpdateForScaleSync(): boolean {
    return Capacitor.getPlatform() === "android" && getScaleSyncPlugin() === null;
}

let shared: ScaleAutoSync | null = null;

function app(): ScaleAutoSync {
    const plugin = getScaleSyncPlugin();
    if (!plugin) throw new Error("This Helf app cannot sync the scale in the background. Install the new app.");
    shared ??= createScaleAutoSync({ plugin, baseUrl: window.location.origin });
    return shared;
}

/** Where the native sync stands. Resolves to an "off" state where it is not available. */
export async function getScaleAutoSync(): Promise<ScaleAutoSyncState> {
    return isScaleAutoSyncAvailable() ? app().getState() : OFF;
}

/**
 * Switch auto-sync on or off on this phone. Turning it on needs a paired scale
 * (`pairScaleNative`) and the consent code, which the native side keeps.
 * Rejects with a message fit to show.
 */
export function setScaleAutoSync(enabled: boolean, credentials: ScaleCredentials): Promise<ScaleAutoSyncState> {
    return app().setEnabled(enabled, credentials);
}

/**
 * Find the scale and remember it. The scale advertises only after a weigh-in:
 * tell the user to step on it first. Asks for Bluetooth permission the first
 * time; scans for 30 s; rejects with a message fit to show if none is found.
 */
export function pairScaleNative(): Promise<ScaleAutoSyncState> {
    return app().pair();
}

/** Forget the scale and switch auto-sync off. */
export function forgetScaleNative(): Promise<ScaleAutoSyncState> {
    return app().forget();
}

/** Read the scale now over a direct connection (it must be awake: step on it first). */
export function readScaleNow(credentials: ScaleCredentials): Promise<ScaleReadOutcome> {
    return app().readNow(credentials);
}

/** Follow state changes live (the native side emits on every change); returns an unsubscribe. */
export function subscribeScaleAutoSync(listener: (state: ScaleAutoSyncState) => void): () => void {
    return isScaleAutoSyncAvailable() ? app().subscribe(listener) : () => {};
}

/**
 * Called once when the app starts: with auto-sync on, start the service again
 * (Android ends it with the process, and an app update does that too).
 * A no-op where it is off or not available; never throws.
 */
export async function resumeScaleAutoSync(): Promise<void> {
    if (!isScaleAutoSyncAvailable()) return;
    try {
        await app().resume();
    } catch {
        // Android refused a background start; opening Helf again retries.
    }
}
