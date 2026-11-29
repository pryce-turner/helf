import { ListTodo, Library } from "lucide-react";
import SectionTabs from "./SectionTabs";

/**
 * The Catalog section: the planned queue, and the library of movements,
 * blocks and programs it is generated from (plan 0022, plan 0028). Defined
 * once for both pages.
 *
 * Library stays lit on the block editor, which lives at /presets/:id rather
 * than under /library.
 */
const CATALOG_SECTION = [
    { path: "/upcoming", label: "Upcoming", icon: ListTodo },
    { path: "/library", label: "Library", icon: Library, also: ["/presets"] },
];

const CatalogSectionTabs = () => <SectionTabs tabs={CATALOG_SECTION} />;

export default CatalogSectionTabs;
