import { Dumbbell, FlaskConical, Moon, Weight } from "lucide-react";
import SectionTabs from "./SectionTabs";

/**
 * The Progress section: the body the scale and DEXA measure, the lifts the
 * log records, the nights the watch scores (plan 0031) and the blood markers the
 * lab reports (plan 0035). Defined once and rendered by every page so they cannot
 * drift (docs/decisions/0007-four-content-tabs-and-a-gear.md).
 */
const PROGRESS_SECTION = [
    { path: "/progress/body", label: "Body", icon: Weight },
    { path: "/progress/exercises", label: "Exercises", icon: Dumbbell },
    { path: "/progress/sleep", label: "Sleep", icon: Moon },
    { path: "/progress/biomarkers", label: "Biomarkers", icon: FlaskConical },
];

const ProgressSectionTabs = () => <SectionTabs tabs={PROGRESS_SECTION} />;

export default ProgressSectionTabs;
