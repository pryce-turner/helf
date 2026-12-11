import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import Navigation from "@/components/Navigation";
import PageHeader from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import WatchSettings from "@/components/settings/WatchSettings";
import ScaleSettings from "@/components/settings/ScaleSettings";
import BodySpecSync from "@/components/settings/BodySpecSync";
import BloodworkImport from "@/components/settings/BloodworkImport";
import BatteryLog from "@/components/settings/BatteryLog";
import SleepSettings from "@/components/settings/SleepSettings";
import SeedPresets from "@/components/settings/SeedPresets";

/**
 * Setup you touch rarely, on one page behind the gear in every header (plan
 * 0028, ADR-0007): the watch, sleep (plan 0031), the scale, BodySpec,
 * bloodwork imports (plan 0035) and
 * one-off data actions.
 * It used to be spread over the Watch page, the body page and the exercises
 * page, each carrying controls that have nothing to do with the page's job.
 *
 * Sections have ids so another page can link to one (`/settings#scale`);
 * the router does not scroll to a hash on its own, so this does.
 */
const SECTIONS = [
    { id: "watch", title: "Watch", column: 0, body: (
            <>
                <WatchSettings />
                <BatteryLog />
            </>
        ),
    },
    { id: "sleep", title: "Sleep", column: 1, body: <SleepSettings /> },
    { id: "scale", title: "Scale", column: 1, body: <ScaleSettings /> },
    { id: "bodyspec", title: "BodySpec", column: 1, body: <BodySpecSync /> },
    { id: "bloodwork", title: "Bloodwork", column: 1, body: <BloodworkImport /> },
    { id: "data", title: "Data", column: 1, body: <SeedPresets /> },
];

const Settings = () => {
    const navigate = useNavigate();
    const { hash } = useLocation();

    useEffect(() => {
        if (hash) document.getElementById(hash.slice(1))?.scrollIntoView?.();
    }, [hash]);

    // Back to wherever the gear was tapped; a fresh load of /settings has no
    // history to go back to, so it goes home.
    const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate("/"));

    return (
        <>
            <Navigation />
            <div className="page">
                <div className="page__content">
                    <PageHeader
                        title="Settings"
                        leading={
                            <Button
                                variant="secondary"
                                size="icon"
                                className="icon-btn"
                                onClick={back}
                                aria-label="Back"
                            >
                                <ArrowLeft style={{ width: "16px", height: "16px" }} />
                            </Button>
                        }
                    />

                    {/* Watch is the tall section; it takes the first column and the
                        others stack in the second. One column below 720px. */}
                    <div className="settings-columns">
                        {[0, 1].map((column) => (
                            <div key={column}>
                                {SECTIONS.filter((s) => s.column === column).map(({ id, title, body }) => (
                                    <section key={id} id={id} className="settings-section" aria-labelledby={`${id}-title`}>
                                        <h2 id={`${id}-title`} className="settings-section__title">
                                            {title}
                                        </h2>
                                        {body}
                                    </section>
                                ))}
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </>
    );
};

export default Settings;
