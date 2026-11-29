import { useId, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";

/**
 * A log in Settings, folded to one line until asked for. The watch's sync log
 * and battery log used to sit open at full length, so everything below them
 * (Scale, BodySpec, Data on a phone) was a long scroll away.
 *
 * Controlled, so the owner can skip work while it is closed (the battery log
 * does not fetch until opened). `actions` show beside the title only when open.
 */
const LogDisclosure = ({
    title,
    summary,
    open,
    onToggle,
    actions,
    testId,
    children,
}: {
    title: string;
    summary?: string;
    open: boolean;
    onToggle: () => void;
    actions?: ReactNode;
    testId?: string;
    children: ReactNode;
}) => {
    const bodyId = useId();
    return (
        <Card className="animate-in section" data-testid={testId}>
            <CardContent style={{ paddingTop: "var(--space-4)" }}>
                <div className="log-disclosure__head">
                    <button
                        type="button"
                        className="log-disclosure__toggle"
                        aria-expanded={open}
                        aria-controls={bodyId}
                        onClick={onToggle}
                    >
                        <ChevronRight className="log-disclosure__chevron" aria-hidden="true" />
                        <span style={{ fontWeight: 500 }}>{title}</span>
                        {summary && <span className="log-disclosure__summary">{summary}</span>}
                    </button>
                    {open && actions}
                </div>
                {open && (
                    <div id={bodyId} style={{ marginTop: "var(--space-3)" }}>
                        {children}
                    </div>
                )}
            </CardContent>
        </Card>
    );
};

export default LogDisclosure;
