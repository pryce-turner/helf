/**
 * Which nav item lights on which route. The bar is four items and the pages
 * under them do not all share a URL prefix with their item (Food under
 * Nutrition, the block editor under Catalog), so a wrong alias reads as an
 * unselected bar. Settings sits behind the gear and lights nothing.
 */
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import Navigation from "./Navigation";

const activeItems = (route: string) => {
    render(
        <MemoryRouter initialEntries={[route]}>
            <Navigation />
        </MemoryRouter>,
    );
    // Both bars render (CSS hides one); read the mobile one.
    const bars = screen.getAllByRole("navigation", { name: "Main" });
    return within(bars[1])
        .queryAllByRole("link", { current: "page" })
        .map((l) => l.textContent);
};

describe("Navigation", () => {
    it("offers Calendar, Progress, Nutrition and Catalog, and no Settings", () => {
        render(
            <MemoryRouter>
                <Navigation />
            </MemoryRouter>,
        );
        const bars = screen.getAllByRole("navigation", { name: "Main" });
        expect(within(bars[1]).getAllByRole("link").map((l) => l.textContent)).toEqual([
            "Calendar",
            "Progress",
            "Nutrition",
            "Catalog",
        ]);
    });

    it.each([
        ["/", "Calendar"],
        ["/day/2026-11-29", "Calendar"],
        ["/progress/body", "Progress"],
        ["/progress/exercises", "Progress"],
        ["/progress/exercises/Bench%20Press", "Progress"],
        ["/supplements", "Nutrition"],
        ["/food", "Nutrition"],
        ["/upcoming", "Catalog"],
        ["/library/movements", "Catalog"],
        ["/library/blocks", "Catalog"],
        ["/library/programs", "Catalog"],
        ["/library/programs/4", "Catalog"],
        ["/library/programs/builtin/wendler_531", "Catalog"],
        ["/library/blocks/press_core", "Catalog"],
        ["/presets/3", "Catalog"],
    ])("%s lights %s", (route, label) => {
        expect(activeItems(route)).toEqual([label]);
    });

    it("lights nothing on /settings", () => {
        expect(activeItems("/settings")).toEqual([]);
    });
});
