/**
 * The redirects that keep old bookmarks and home-screen shortcuts working
 * after plan 0028 moved the pages. The pages themselves are stubbed: what is
 * under test is the route table, so each stub just names itself.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { stub } = vi.hoisted(() => ({
    stub: (name: string) => ({ default: () => <div data-testid="page">{name}</div> }),
}));

vi.mock("./pages/Calendar", () => stub("calendar"));
vi.mock("./pages/WorkoutSession", () => stub("day"));
vi.mock("./pages/Progression", () => stub("progression"));
vi.mock("./pages/BodyComposition", () => stub("body"));
vi.mock("./pages/Upcoming", () => stub("upcoming"));
vi.mock("./pages/LibraryItemView", () => stub("library-item"));
vi.mock("./pages/ProgramEditor", () => stub("program-editor"));
vi.mock("./pages/PresetEditor", () => stub("preset-editor"));
vi.mock("./pages/Food", () => stub("food"));
vi.mock("./pages/Supplements", () => stub("supplements"));
vi.mock("./pages/Settings", () => stub("settings"));
vi.mock("./pages/Library", () => ({
    default: ({ view }: { view: string }) => <div data-testid="page">library-{view}</div>,
}));
vi.mock("./lib/watchSync", () => ({ startWatchSyncIfEnabled: vi.fn() }));

import App from "./App";

const visit = (path: string) => {
    window.history.pushState({}, "", path);
    render(<App />);
    return { page: screen.getByTestId("page").textContent, url: window.location.pathname + window.location.hash };
};

afterEach(() => window.history.pushState({}, "", "/"));

describe("routes", () => {
    it.each([
        ["/", "calendar", "/"],
        ["/day/2026-11-29", "day", "/day/2026-11-29"],
        ["/progress", "body", "/progress/body"],
        ["/progress/body", "body", "/progress/body"],
        ["/progress/exercises", "progression", "/progress/exercises"],
        ["/progress/exercises/Squat", "progression", "/progress/exercises/Squat"],
        ["/library", "library-movements", "/library/movements"],
        ["/library/movements", "library-movements", "/library/movements"],
        ["/library/blocks", "library-blocks", "/library/blocks"],
        ["/library/programs", "library-programs", "/library/programs"],
        ["/library/programs/4", "program-editor", "/library/programs/4"],
        ["/library/programs/builtin/wendler_531", "library-item", "/library/programs/builtin/wendler_531"],
        ["/library/blocks/press_core", "library-item", "/library/blocks/press_core"],
        ["/presets/3", "preset-editor", "/presets/3"],
        ["/settings", "settings", "/settings"],
    ])("%s renders %s", (path, page, url) => {
        expect(visit(path)).toEqual({ page, url });
    });

    it.each([
        ["/body-composition", "body", "/progress/body"],
        ["/progression", "progression", "/progress/exercises"],
        ["/progression/Bench%20Press", "progression", "/progress/exercises/Bench%20Press"],
        ["/exercises", "library-movements", "/library/movements"],
        ["/watch", "settings", "/settings#watch"],
        ["/presets", "library-blocks", "/library/blocks"],
        ["/mobility", "upcoming", "/upcoming"],
    ])("old path %s redirects to %s", (path, page, url) => {
        expect(visit(path)).toEqual({ page, url });
    });
});
