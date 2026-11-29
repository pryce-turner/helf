import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ScaleCredentials } from "@/lib/scale";
import {
    forgetScaleNative,
    getScaleAutoSync,
    isScaleAutoSyncAvailable,
    needsAppUpdateForScaleSync,
    pairScaleNative,
    setScaleAutoSync,
    subscribeScaleAutoSync,
    type ScaleAutoSyncState,
    type ScaleStatus,
} from "@/lib/scaleSync";

/**
 * Auto-sync for the scale, in the Android app (plan 0029): the app reads the
 * scale once a day at noon, over one short Bluetooth connection. It sits outside the Web Bluetooth gate of the manual read,
 * because the native side does not need that browser API.
 *
 * Three states of the page: the app can do it (switch, pairing, live status),
 * the app is too old (one line), or it is a browser (nothing: the manual Read
 * scale above is all there is).
 */

const STATUS_TEXT: Record<ScaleStatus, string> = {
    off: "Off",
    waiting: "Reads the scale daily at noon",
    syncing: "Reading the scale",
    retrying: "Could not reach Helf, trying again",
};

const noteStyle = { fontSize: "12px", color: "var(--text-secondary)" } as const;

const rowStyle = {
    marginTop: "var(--space-4)",
    paddingTop: "var(--space-3)",
    borderTop: "1px solid var(--border-subtle)",
} as const;

function lastSync(at: Date): string {
    return at.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const ScaleAutoSync = ({ credentials }: { credentials: ScaleCredentials | null }) => {
    const available = isScaleAutoSyncAvailable();
    const [state, setState] = useState<ScaleAutoSyncState | null>(null);
    const [busy, setBusy] = useState<"pair" | "toggle" | "forget" | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (!available) return;
        let live = true;
        void getScaleAutoSync().then((s) => live && setState(s)).catch(() => {});
        const off = subscribeScaleAutoSync((s) => live && setState(s));
        return () => {
            live = false;
            off();
        };
    }, [available]);

    if (!available) {
        return needsAppUpdateForScaleSync() ? (
            <p data-testid="scale-auto-sync" style={{ ...noteStyle, ...rowStyle }}>
                Update the app to sync the scale in the background
            </p>
        ) : null;
    }

    const run = async (kind: "pair" | "toggle" | "forget", action: () => Promise<ScaleAutoSyncState>) => {
        setBusy(kind);
        setError(null);
        try {
            setState(await action());
        } catch (e) {
            setError(e instanceof Error ? e.message : "That did not work");
        } finally {
            setBusy(null);
        }
    };

    const paired = state?.paired ?? false;
    const enabled = state?.enabled ?? false;
    const canSwitch = paired && credentials !== null && busy === null;

    return (
        <div data-testid="scale-auto-sync" style={rowStyle}>
            <label className="flex items-center gap-2" style={{ fontSize: "14px" }}>
                <input
                    type="checkbox"
                    checked={enabled}
                    disabled={!canSwitch && !enabled}
                    onChange={(e) =>
                        credentials &&
                        run("toggle", () => setScaleAutoSync(e.target.checked, credentials))
                    }
                />
                Auto-sync
            </label>
            <p style={{ ...noteStyle, marginTop: "var(--space-1)" }}>
                Reads the scale in the background once a day at noon; the scale keeps up to 30 weigh-ins until
                then. This phone only: the scale holds one connection.
            </p>

            {state && (
                <dl className="scale-auto-sync__status">
                    <div>
                        <dt>Status</dt>
                        <dd>{STATUS_TEXT[state.status]}</dd>
                    </div>
                    {state.deviceName && (
                        <div>
                            <dt>Scale</dt>
                            <dd>{state.deviceName}</dd>
                        </div>
                    )}
                    {state.enabled && state.nextReadAt && (
                        <div>
                            <dt>Next read</dt>
                            <dd>{lastSync(state.nextReadAt)}</dd>
                        </div>
                    )}
                    {state.lastSyncAt && (
                        <div>
                            <dt>Last sync</dt>
                            <dd>
                                {lastSync(state.lastSyncAt)}
                                {state.lastSummary && ` · ${state.lastSummary}`}
                            </dd>
                        </div>
                    )}
                    {state.pendingReadings > 0 && (
                        <div>
                            <dt>Waiting to upload</dt>
                            <dd>
                                {state.pendingReadings} reading{state.pendingReadings === 1 ? "" : "s"}
                            </dd>
                        </div>
                    )}
                </dl>
            )}

            {(error ?? state?.lastError) && (
                <p role="alert" style={{ fontSize: "12px", color: "var(--error)", marginTop: "var(--space-2)" }}>
                    {error ?? state?.lastError}
                </p>
            )}

            {!paired && (
                <p style={{ ...noteStyle, marginTop: "var(--space-2)" }}>
                    Step on the scale first so it is awake, then tap Pair scale.
                    {credentials === null && " Save the consent code above before turning Auto-sync on."}
                </p>
            )}

            <div className="flex flex-wrap gap-2" style={{ marginTop: "var(--space-3)" }}>
                {paired ? (
                    <Button variant="ghost" onClick={() => run("forget", forgetScaleNative)} disabled={busy !== null}>
                        Forget scale
                    </Button>
                ) : (
                    <Button
                        variant="outline"
                        onClick={() => run("pair", pairScaleNative)}
                        disabled={busy !== null || state === null}
                    >
                        {busy === "pair" ? "Looking for the scale..." : "Pair scale"}
                    </Button>
                )}
            </div>
        </div>
    );
};

export default ScaleAutoSync;
