import { Dumbbell, Weight } from "lucide-react";
import SectionTabs from "./SectionTabs";

/**
 * The Progress section: the body the scale and DEXA measure, and the lifts
 * the log records. Defined once and rendered by both pages so the pair cannot
 * drift (docs/decisions/0007-four-content-tabs-and-a-gear.md).
 */
const PROGRESS_SECTION = [
    { path: "/progress/body", label: "Body", icon: Weight },
    { path: "/progress/exercises", label: "Exercises", icon: Dumbbell },
];

const ProgressSectionTabs = () => <SectionTabs tabs={PROGRESS_SECTION} />;

export default ProgressSectionTabs;
