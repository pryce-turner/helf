import { memo, useRef, useState } from "react";
import { format, parseISO } from "date-fns";
import { Upload } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useBloodworkTests, useImportBloodwork } from "@/hooks/useBloodwork";
import type { BloodworkImportResult } from "@/types/bloodwork";

const day = (date: string) => format(parseISO(date), "MMM d, yyyy");

/**
 * Drop in a lab export - a zip of CSVs, or one CSV - and it lands in the
 * database (plan 0035). The server unzips, parses and dedups: an export
 * carries the whole history every time, so uploading it again is the normal
 * case and writes nothing, which the summary says plainly.
 */
const BloodworkImport = memo(function BloodworkImport() {
    const input = useRef<HTMLInputElement>(null);
    const upload = useImportBloodwork();
    const { data: tests } = useBloodworkTests();
    const [results, setResults] = useState<{ name: string; result: BloodworkImportResult }[]>([]);
    const [failure, setFailure] = useState<string | null>(null);

    const choose = async (files: FileList | null) => {
        if (!files?.length) return;
        setResults([]);
        setFailure(null);
        // One request per file, in order, so a bad one cannot hide the others.
        for (const file of Array.from(files)) {
            try {
                const result = await upload.mutateAsync(file);
                setResults((prev) => [...prev, { name: file.name, result }]);
            } catch (err) {
                const detail = (err as { response?: { data?: { detail?: string } } })
                    ?.response?.data?.detail;
                setFailure(`${file.name}: ${detail ?? "upload failed"}`);
            }
        }
        if (input.current) input.current.value = "";
    };

    const latest = tests?.[0];
    const markers = new Set(tests?.flatMap((t) => t.results.map((r) => r.metric)) ?? []);
    const flagged = latest?.results.filter((r) => r.status === "outOfRange") ?? [];

    return (
        <Card className="animate-in section">
            <CardHeader style={{ paddingBottom: 0 }}>
                <CardTitle style={{ fontSize: '14px', fontWeight: 500, color: 'var(--text-primary)' }}>
                    Import bloodwork
                </CardTitle>
            </CardHeader>
            <CardContent>
                <p style={{ fontSize: '12px', color: 'var(--text-secondary)', marginBottom: 'var(--space-3)' }}>
                    Upload a lab export: the zip of CSVs, or a single CSV. Anything imported
                    before is skipped, so uploading the whole export again is fine.
                </p>
                <input
                    ref={input}
                    type="file"
                    accept=".zip,.csv,application/zip,text/csv"
                    multiple
                    hidden
                    aria-label="Bloodwork export"
                    onChange={(e) => void choose(e.target.files)}
                />
                <Button onClick={() => input.current?.click()} disabled={upload.isPending}>
                    <Upload style={{ width: '16px', height: '16px' }} />
                    {upload.isPending ? "Importing..." : "Choose zip or CSV"}
                </Button>

                {results.map(({ name, result }) => (
                    <div key={name} style={{ fontSize: '12px', marginTop: 'var(--space-3)' }}>
                        <p style={{ color: result.errors.length ? 'var(--warning)' : 'var(--success)' }}>
                            {name}:{" "}
                            {result.results_written > 0
                                ? `imported ${result.results_written} result${result.results_written === 1 ? "" : "s"} from ${result.files_imported} file${result.files_imported === 1 ? "" : "s"}`
                                : "nothing new"}
                            {result.files_already_held > 0 && ` · ${result.files_already_held} file${result.files_already_held === 1 ? "" : "s"} already held`}
                            {result.duplicates > 0 && ` · ${result.duplicates} duplicate result${result.duplicates === 1 ? "" : "s"} skipped`}
                            {result.new_markers.length > 0 && ` · ${result.new_markers.length} new marker${result.new_markers.length === 1 ? "" : "s"}`}
                        </p>
                        {result.conflicts.map((c) => (
                            <p key={`${c.date}-${c.marker}`} style={{ color: 'var(--warning)' }}>
                                {c.marker} on {day(c.date)}: kept {String(c.held)}, the upload says {String(c.uploaded)}.
                            </p>
                        ))}
                        {result.errors.map((e) => (
                            <p key={e} style={{ color: 'var(--error)' }}>{e}</p>
                        ))}
                    </div>
                ))}
                {failure && (
                    <p style={{ fontSize: '12px', color: 'var(--error)', marginTop: 'var(--space-3)' }}>{failure}</p>
                )}

                {latest && tests && (
                    <div style={{ fontSize: '12px', color: 'var(--text-secondary)', marginTop: 'var(--space-4)' }}>
                        <p>
                            {tests.length} test{tests.length === 1 ? "" : "s"} on file
                            {tests.length > 1 && `, ${day(tests[tests.length - 1].date)} to ${day(latest.date)}`}
                            {" "}· {markers.size} marker{markers.size === 1 ? "" : "s"}
                        </p>
                        {flagged.length > 0 && (
                            <p style={{ marginTop: 'var(--space-1)' }}>
                                Out of range on {day(latest.date)}:{" "}
                                {flagged.map((r, i) => (
                                    <span key={r.metric}>
                                        {i > 0 && ", "}
                                        <span style={{ color: 'var(--warning)' }}>{r.marker}</span>{" "}
                                        {r.text_value ?? r.value} {r.unit ?? ""}
                                        {r.reference_range && ` (${r.reference_range})`}
                                    </span>
                                ))}
                            </p>
                        )}
                    </div>
                )}
            </CardContent>
        </Card>
    );
});

export default BloodworkImport;
