import { Utensils, Pill } from "lucide-react";
import SectionTabs from "./SectionTabs";

/**
 * The Nutrition section: what goes in — food and supplements.
 *
 * One of the four nav items (ADR-0007). Defined once and rendered by both
 * pages so the pair cannot drift.
 */
const NUTRITION_SECTION = [
    { path: "/supplements", label: "Supplements", icon: Pill },
    { path: "/food", label: "Food", icon: Utensils },
];

const NutritionSectionTabs = () => <SectionTabs tabs={NUTRITION_SECTION} />;

export default NutritionSectionTabs;
