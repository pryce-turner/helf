import { memo, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSyncBodySpec } from "@/hooks/useBodyComposition";

/**
 * Paste-a-token BodySpec import.
 *
 * The token lives in local component state and nowhere else - not in React
 * Query's cache, not in localStorage, not in a context. It is cleared on
 * success, and unmounting the page discards it. That mirrors the backend,
 * where its whole lifetime is one request
 * (docs/plans/0008-bodyspec-integration.md §3).
 *
 * `type="password"` so it is not shoulder-surfable or captured in a
 * screenshot.
 */
const BodySpecSync = memo(function BodySpecSync() {
    const [token, setToken] = useState("");
    const sync = useSyncBodySpec();

    const submit = (event: React.FormEvent) => {
        event.preventDefault();
        if (!token.trim()) return;
        sync.mutate(token.trim(), { onSuccess: () => setToken("") });
    };

    const failed = sync.error as { response?: { status?: number; data?: { detail?: string } } } | null;
    const expired = failed?.response?.status === 401;

    return (
        <Card className="animate-in section">
            <CardHeader style={{ paddingBottom: 0 }}>
                <CardTitle style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text-primary)' }}>
                    Import DEXA scans
                </CardTitle>
            </CardHeader>
            <CardContent>
                <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: 'var(--space-3)' }}>
                    Paste an access token from{" "}
                    <a
                        href="https://app.bodyspec.com/docs#description/introduction"
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: 'var(--accent)' }}
                    >
                        app.bodyspec.com/docs
                    </a>
                    {" "}(the Authorize button). Tokens last 60 minutes and are never stored.
                </p>
                <form onSubmit={submit} style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                    <Input
                        type="password"
                        value={token}
                        onChange={(e) => setToken(e.target.value)}
                        placeholder="BodySpec access token"
                        autoComplete="off"
                        style={{ flex: '1 1 260px' }}
                    />
                    <Button type="submit" disabled={!token.trim() || sync.isPending}>
                        {sync.isPending ? "Syncing..." : "Sync"}
                    </Button>
                </form>

                {sync.data && (
                    <p style={{ fontSize: '12px', color: 'var(--success)', marginTop: 'var(--space-3)' }}>
                        {sync.data.imported > 0
                            ? `Imported ${sync.data.imported} scan${sync.data.imported === 1 ? "" : "s"} (${sync.data.metrics_written} measurements).`
                            : "Already up to date"}
                        {sync.data.skipped > 0 && ` ${sync.data.skipped} already held.`}
                    </p>
                )}
                {sync.isError && (
                    <p style={{ fontSize: '12px', color: 'var(--error)', marginTop: 'var(--space-3)' }}>
                        {expired
                            ? "That token was rejected - they expire after 60 minutes. Paste a fresh one."
                            : failed?.response?.data?.detail ?? "Sync failed."}
                    </p>
                )}
            </CardContent>
        </Card>
    );
});

export default BodySpecSync;
