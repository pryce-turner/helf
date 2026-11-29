import { useEffect, useState } from "react";
import { ListPlus } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { useSeedExercises } from "@/hooks/useExercises";

/**
 * Seed the preset exercises into the catalog - a one-off for a fresh
 * database, which is why it is in Settings and not on the Movements page it
 * used to head. The mutation invalidates the exercise queries, so Movements is
 * current when you go back.
 */
const SeedPresets = () => {
    const seed = useSeedExercises();
    const [message, setMessage] = useState<string | null>(null);

    // Auto-hide the result after 4 seconds.
    useEffect(() => {
        if (!message) return;
        const timer = setTimeout(() => setMessage(null), 4000);
        return () => clearTimeout(timer);
    }, [message]);

    const run = async () => {
        const result = await seed.mutateAsync();
        setMessage(result.message);
    };

    return (
        <Card className="animate-in section">
            <CardContent style={{ paddingTop: "var(--space-4)" }}>
                <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "var(--space-3)" }}>
                    Add the built-in movements to the catalog. Ones already there are left alone.
                </p>
                <Button variant="secondary" onClick={run} disabled={seed.isPending}>
                    <ListPlus style={{ width: "16px", height: "16px" }} />
                    {seed.isPending ? "Seeding..." : "Seed presets"}
                </Button>
                {message && (
                    <p role="status" style={{ fontSize: "12px", color: "var(--success)", marginTop: "var(--space-3)" }}>
                        {message}
                    </p>
                )}
            </CardContent>
        </Card>
    );
};

export default SeedPresets;
