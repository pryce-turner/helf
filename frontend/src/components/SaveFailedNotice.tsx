import { Button } from "@/components/ui/button";
import { setSaveFailure, useSaveFailure } from "@/lib/saveFailure";

/** Says a change did not reach the server and was undone, and offers it again. */
const SaveFailedNotice = () => {
    const failure = useSaveFailure();
    if (!failure) return null;
    return (
        <div className="install-prompt" role="alert">
            <p style={{ fontSize: "14px" }}>{failure.message}</p>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                The change was undone on screen.
            </p>
            <div className="flex" style={{ gap: "var(--space-2)", marginTop: "var(--space-3)" }}>
                <Button size="sm" onClick={failure.retry}>
                    Try again
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSaveFailure(null)}>
                    Dismiss
                </Button>
            </div>
        </div>
    );
};

export default SaveFailedNotice;
