import type { ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { Settings } from "lucide-react";

/**
 * The title row every page opens with: an optional leading control (a back
 * button), the title and a short subtitle, the page's own actions, and a
 * quiet gear that opens Settings.
 *
 * Settings is not a nav item (docs/decisions/0007-four-content-tabs-and-a-gear.md):
 * it holds setup you touch rarely, and the gear sits in the same place on
 * every page so it is always one tap away without taking a slot in the bar.
 * The gear is hidden on /settings itself, where a page offering a link to
 * itself would only be noise.
 *
 * `actions` sit in the title row beside the gear and suit one or two
 * buttons. `children` render in a wrapping toolbar under the row, for a page
 * with a longer list of controls (the day view).
 */
const PageHeader = ({
    title,
    subtitle,
    leading,
    actions,
    children,
}: {
    title: ReactNode;
    subtitle?: ReactNode;
    leading?: ReactNode;
    actions?: ReactNode;
    children?: ReactNode;
}) => {
    const { pathname } = useLocation();
    const showGear = pathname !== "/settings";

    return (
        <header className="page__header page-header animate-in">
            <div className="page-header__row">
                {leading}
                <div className="page-header__text">
                    <h1 className="page__title page__title--compact">{title}</h1>
                    {subtitle && <p className="page__subtitle">{subtitle}</p>}
                </div>
                {(actions || showGear) && (
                    <div className="page-header__actions">
                        {actions}
                        {showGear && (
                            <Link
                                to="/settings"
                                className="page-header__gear"
                                aria-label="Settings"
                            >
                                <Settings style={{ width: "16px", height: "16px" }} />
                            </Link>
                        )}
                    </div>
                )}
            </div>
            {children && <div className="page-header__toolbar">{children}</div>}
        </header>
    );
};

export default PageHeader;
