import { Link, useLocation } from "react-router-dom";
import { Calendar, TrendingUp, Utensils, Library, Dumbbell } from "lucide-react";

/**
 * The four content destinations (docs/decisions/0007-four-content-tabs-and-a-gear.md).
 * Settings is not among them: it is the gear in every page's header.
 *
 * `to` is where the item lands; `owns` lists every path prefix that lights it.
 * They differ because a section holds routes that are not under its landing
 * URL: Food is Nutrition's second tab but not beneath /supplements, and the
 * block editor is Catalog's but lives at /presets/:id. Without `owns` the whole
 * bar reads as unselected on those pages. /settings owns nothing, so no item
 * is lit there.
 */
const navItems = [
    { to: "/", label: "Calendar", icon: Calendar, owns: ["/day"] },
    { to: "/progress/body", label: "Progress", icon: TrendingUp, owns: ["/progress"] },
    { to: "/supplements", label: "Nutrition", icon: Utensils, owns: ["/supplements", "/food"] },
    { to: "/upcoming", label: "Catalog", icon: Library, owns: ["/upcoming", "/library", "/presets"] },
];

const underPrefix = (pathname: string, prefix: string) =>
    pathname === prefix || pathname.startsWith(`${prefix}/`);

/** Which nav item a path belongs to, by landing URL. Null where none does. */
const activeNavTo = (pathname: string): string | null => {
    if (pathname === "/") return "/";
    return (
        navItems.find((item) => item.owns.some((p) => underPrefix(pathname, p)))?.to ?? null
    );
};

const Navigation = () => {
    const { pathname } = useLocation();
    const active = activeNavTo(pathname);

    return (
        <>
            {/* Desktop Navigation */}
            <nav className="hidden md:block nav-desktop" aria-label="Main">
                <div className="nav-desktop__inner">
                    <Link to="/" className="nav-logo">
                        <div className="nav-logo__icon">
                            <Dumbbell className="w-5 h-5" />
                        </div>
                        <span className="nav-logo__text">Helf</span>
                    </Link>

                    <div className="nav-links">
                        {navItems.map(({ to, label, icon: Icon }) => (
                            <Link
                                key={to}
                                to={to}
                                aria-current={active === to ? "page" : undefined}
                                className={`nav-link ${active === to ? "nav-link--active" : ""}`}
                            >
                                <Icon className="w-4 h-4" />
                                {label}
                            </Link>
                        ))}
                    </div>
                </div>
            </nav>

            {/* Mobile Navigation */}
            <nav className="md:hidden nav-mobile" aria-label="Main">
                <div className="nav-mobile__inner">
                    {navItems.map(({ to, label, icon: Icon }) => (
                        <Link
                            key={to}
                            to={to}
                            aria-current={active === to ? "page" : undefined}
                            className={`nav-mobile-link ${active === to ? "nav-mobile-link--active" : ""}`}
                        >
                            <div className="nav-mobile-link__icon">
                                <Icon className="w-5 h-5" />
                            </div>
                            <span className="nav-mobile-link__label">{label}</span>
                        </Link>
                    ))}
                </div>
            </nav>
        </>
    );
};

export default Navigation;
