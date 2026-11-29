import { Link, useLocation } from "react-router-dom";
import type { LucideIcon } from "lucide-react";

export interface SectionTab {
    path: string;
    label: string;
    icon: LucideIcon;
    /** Other path prefixes that belong to this tab without being under `path`. */
    also?: string[];
}

/**
 * A strip of sibling routes that share one nav entry.
 *
 * Exists because the mobile bottom bar holds four items and each of them
 * groups a few related pages — see
 * `docs/decisions/0007-four-content-tabs-and-a-gear.md`, which supersedes
 * ADR-0006. Each tab keeps its own URL, so a tab is bookmarkable and installable as a
 * home-screen shortcut; the section is a grouping in the navigation, not a
 * single page with internal state.
 */
const SectionTabs = ({ tabs }: { tabs: SectionTab[] }) => {
    const { pathname } = useLocation();

    return (
        <div className="section-tabs animate-in" role="tablist">
            {tabs.map(({ path, label, icon: Icon, also = [] }) => {
                const active = [path, ...also].some(
                    (p) => pathname === p || pathname.startsWith(`${p}/`),
                );
                return (
                    <Link
                        key={path}
                        to={path}
                        role="tab"
                        aria-selected={active}
                        className={`section-tab ${active ? "section-tab--active" : ""}`}
                    >
                        <Icon style={{ width: "16px", height: "16px" }} />
                        {label}
                    </Link>
                );
            })}
        </div>
    );
};

export default SectionTabs;
