/**
 * The library (plan 0022): one list over your programs and blocks and the
 * built-in ones, and New program opening the builder.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import Library from "./Library";
import { libraryApi, programsApi } from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return {
        ...actual,
        libraryApi: { ...actual.libraryApi, get: vi.fn() },
        programsApi: { ...actual.programsApi, create: vi.fn() },
    };
});

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(libraryApi.get).mockResolvedValue({
        data: {
            programs: [
                { source: "mine", id: 4, name: "My split", built: true },
                { source: "builtin", key: "wendler_531", name: "Wendler 5/3/1", description: "Classic." },
            ],
            blocks: [
                { source: "mine", id: 1, name: "McGill Big 3", set_count: 15 },
                { source: "builtin", key: "press_core", name: "Press core", set_count: 4 },
            ],
        },
    } as never);
});

it("lists yours and the built-ins, labelled", async () => {
    renderPage(<Library view="programs" />, "/library/programs");

    expect(await screen.findByText("My split")).toBeInTheDocument();
    expect(screen.getByText("Built with the builder")).toBeInTheDocument();
    expect(screen.getByText("Wendler 5/3/1")).toBeInTheDocument();
    expect(screen.getAllByText("Built-in")).toHaveLength(1);
});

it("lists blocks on their own view", async () => {
    renderPage(<Library view="blocks" />, "/library/blocks");

    expect(await screen.findByText("McGill Big 3")).toBeInTheDocument();
    expect(screen.getByText("15 sets")).toBeInTheDocument();
    expect(screen.getAllByText("Built-in")).toHaveLength(1);
    expect(screen.queryByText("My split")).not.toBeInTheDocument();
});

it("switches between movements, blocks and programs by route", async () => {
    renderPage(<Library view="blocks" />, "/library/blocks");

    const nav = await screen.findByRole("navigation", { name: "Library" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(["Movements", "Blocks", "Programs"]);
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
        "/library/movements",
        "/library/blocks",
        "/library/programs",
    ]);
    expect(within(nav).getByRole("link", { name: "Blocks" })).toHaveAttribute("aria-current", "page");
});

it("keeps the Library catalog tab active on every library view", async () => {
    renderPage(<Library view="programs" />, "/library/programs");

    const tab = await screen.findByRole("tab", { name: "Library" });
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Upcoming" })).toHaveAttribute("aria-selected", "false");
});

it("creates a builder program on New program, named past yours", async () => {
    vi.mocked(programsApi.create).mockResolvedValue({ data: { doc_id: 9 } } as never);
    renderPage(<Library view="programs" />, "/library/programs");

    await userEvent.click(await screen.findByRole("button", { name: /new program/i }));
    await waitFor(() => expect(programsApi.create).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(programsApi.create).mock.calls[0][0];
    expect(sent.name).toBe("New program");
    expect(sent.builder).toEqual({ weeks: 4, days: [{ name: "Day 1", items: [] }] });
    expect(sent.script).toContain("## Week 1 - Day 1");
});
