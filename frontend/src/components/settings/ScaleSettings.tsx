import { useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useScaleDrain } from "@/hooks/useBodyComposition";
import ScaleAutoSync from "@/components/settings/ScaleAutoSync";
import { isScaleAutoSyncAvailable } from "@/lib/scaleSync";
import {
    isSupported as bluetoothSupported,
    loadCredentials,
    saveCredentials,
    ScaleAsleepError,
    type ScaleCredentials,
} from "@/lib/scale";

const noteStyle = {
    fontSize: "12px",
    color: "var(--text-secondary)",
    marginBottom: "var(--space-3)",
} as const;

/**
 * The scale section of Settings: pairing the BF720 and reading it by hand -
 * plan 0015. It lived on the body page until plan 0028; setup and the manual
 * read are not what that page is for.
 *
 * Pairing and the drain share one component, and with it one `useScaleDrain`
 * mutation: Web Bluetooth grants one connection per gesture, so two buttons
 * with two pending states would let the second tap fail. After a drain the
 * hook invalidates the `body-composition` queries, so the body page is fresh
 * when you go back to it.
 *
 * There is no automatic version of the manual read in the browser and there
 * cannot be: Web Bluetooth requires a user gesture per connection and is
 * absent from service workers, so a drain happens on a tap or not at all. The
 * scale's 30-reading ring is what makes that sufficient - weigh whenever,
 * drain occasionally.
 *
 * The control hides its actions where `navigator.bluetooth` is missing rather
 * than offering a button that cannot work. That is Firefox always, and Brave
 * until Web Bluetooth is enabled at brave://flags. The Android app is the
 * exception: its native auto-sync (plan 0029) needs no Web Bluetooth, so it
 * still gets the consent code form and the Auto-sync row, minus Read scale.
 */
const ScaleSettings = () => {
    const supported = bluetoothSupported();
    const [credentials, setStoredCredentials] = useState(() => loadCredentials());
    const [code, setCode] = useState("");
    const drain = useScaleDrain();

    const setCredentials = (next: ScaleCredentials | null) => {
        if (next) saveCredentials(next);
        setStoredCredentials(next);
    };

    const native = isScaleAutoSyncAvailable();

    if (!supported && !native) {
        return (
            <Card className="animate-in section">
                <CardContent style={{ paddingTop: "var(--space-4)", color: "var(--text-secondary)" }}>
                    This browser has no Web Bluetooth, so it cannot pair the scale. Open Helf in Chrome or the
                    Android app.
                    <ScaleAutoSync credentials={null} />
                </CardContent>
            </Card>
        );
    }

    const pair = (event: React.FormEvent) => {
        event.preventDefault();
        const consentCode = Number(code);
        if (!Number.isInteger(consentCode)) return;
        setCredentials({ consentCode });
    };

    const failed = drain.error as Error | null;
    // The one failure with a recovery the user can perform. It gets its own
    // button rather than an automatic retry because the chooser needs a fresh
    // tap: user activation is spent by the time the quiet attempt has failed.
    const asleep = drain.error instanceof ScaleAsleepError;

    return (
        <Card className="animate-in section">
            <CardContent style={{ paddingTop: "var(--space-4)" }}>
                {credentials ? (
                    <>
                        <p style={noteStyle}>
                            {supported ? `Paired to P01. Weigh yourself whenever — the scale keeps its readings under P01 —
                            then tap Read scale and pick the BF720 to pull them across. Picking it each time is
                            what wakes the scale; there is no way round that in the browser.` : "Consent code saved for P01."}
                        </p>
                        <div className="flex flex-wrap gap-2">
                            {supported && (
                            <Button
                                onClick={() => drain.mutate({ credentials, pick: asleep })}
                                disabled={drain.isPending}
                            >
                                {drain.isPending ? "Reading..." : asleep ? "Wake scale" : "Read scale"}
                            </Button>
                            )}
                            <Button
                                variant="ghost"
                                onClick={() => setCredentials(null)}
                                disabled={drain.isPending}
                            >
                                Re-enter code
                            </Button>
                        </div>

                        {drain.data && !drain.isPending && (
                            <div style={{ fontSize: "12px", color: "var(--success)", marginTop: "var(--space-3)" }}>
                                {/* `skipped` is normally 0: the scale marks a reading
                                    delivered and does not send it twice, so the server's
                                    deduplication is a safety net rather than the usual
                                    path. Leading with a count that is almost always zero
                                    read as though something had been dropped. */}
                                {drain.data.readings_received === 0
                                    ? "Nothing new on the scale."
                                    : drain.data.skipped === 0
                                      ? `${drain.data.imported} new reading${drain.data.imported === 1 ? "" : "s"}.`
                                      : `${drain.data.imported} new, ${drain.data.skipped} already held.`}
                            </div>
                        )}
                        {drain.data?.weightOnly && !drain.isPending && (
                            <div style={{ fontSize: "12px", color: "var(--warning)", marginTop: "var(--space-3)" }}>
                                Weight only — the scale sent no bioimpedance. Check that P01 on the scale has your
                                real height, age and sex; without them it cannot measure body fat, muscle or water.
                            </div>
                        )}
                        {drain.isError && !drain.isPending && (
                            <div
                                style={{
                                    fontSize: "12px",
                                    color: asleep ? "var(--text-secondary)" : "var(--error)",
                                    marginTop: "var(--space-3)",
                                }}
                            >
                                {asleep
                                    ? "The scale is asleep. Tap Wake scale and pick the BF720 — choosing it from the list is what rouses it."
                                    : (failed?.message ?? "Could not read the scale.")}
                            </div>
                        )}
                    </>
                ) : (
                    <>
                        <p style={noteStyle}>
                            Helf reads <strong>P01</strong> and only P01, and will never create a user on the
                            scale. Height, age and sex come from P01 itself, so set that up on the scale and there
                            is nothing to retype here.
                        </p>
                        <p style={noteStyle}>
                            The scale will not release readings without P01&apos;s consent code. If you do not
                            know it, enter anything once — the scale will refuse, then show you the real code on
                            its own display.
                        </p>
                        <form onSubmit={pair} style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
                            <Input
                                type="number"
                                value={code}
                                onChange={(e) => setCode(e.target.value)}
                                placeholder="Consent code"
                                aria-label="Consent code"
                                style={{ flex: "1 1 160px" }}
                            />
                            <Button type="submit" disabled={!code.trim()}>
                                Save
                            </Button>
                        </form>
                    </>
                )}

                <ScaleAutoSync credentials={credentials} />
            </CardContent>
        </Card>
    );
};

export default ScaleSettings;
