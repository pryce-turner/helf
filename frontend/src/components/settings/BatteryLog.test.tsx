import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import BatteryLog from "./BatteryLog";
import { watchBatteryApi, type WatchBatteryEntry } from "@/lib/api";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return { ...actual, watchBatteryApi: { log: vi.fn() } };
});

const log = vi.mocked(watchBatteryApi.log);

const entry = (n: number, over: Partial<WatchBatteryEntry> = {}): WatchBatteryEntry => ({
    ts: new Date(Date.UTC(2026, 10, 28, 12, 0, 0) - n * 60_000).toISOString(),
    event: "periodic",
    level_percent: 80.5,
    usb_connected: false,
    charging: false,
    voltage_mv: 4000,
    reason: null,
    app_version: "0.4.1",
    ...over,
});

beforeEach(() => vi.clearAllMocks());

it("lists entries with plain-word events, one-decimal levels and a dash for unknown", async () => {
    log.mockResolvedValue([
        entry(0, { event: "recording_stop", reason: "unworn", level_percent: null, app_version: null }),
        entry(1, { event: "app_start", charging: true }),
    ]);
    renderPage(<BatteryLog />, "/settings");
    await userEvent.click(screen.getByRole("button", { name: /Watch battery log/ }));

    expect(await screen.findByText("Recording stopped · unworn")).toBeInTheDocument();
    expect(screen.getByText("App started")).toBeInTheDocument();
    expect(screen.getByText("80.5%")).toBeInTheDocument();
    expect(screen.getByLabelText("Charging")).toBeInTheDocument();
    expect(screen.getAllByText("—")).toHaveLength(2);
    expect(log).toHaveBeenCalledWith(7);
});

it("shows the latest 20 and expands on request", async () => {
    log.mockResolvedValue(Array.from({ length: 25 }, (_, i) => entry(i)));
    renderPage(<BatteryLog />, "/settings");
    await userEvent.click(screen.getByRole("button", { name: /Watch battery log/ }));

    await screen.findByRole("table");
    expect(screen.getAllByRole("row")).toHaveLength(21);
    await userEvent.click(screen.getByRole("button", { name: "Show all 25" }));
    expect(screen.getAllByRole("row")).toHaveLength(26);
});

it("asks for 30 days when chosen, and has a compact empty state", async () => {
    log.mockResolvedValue([]);
    renderPage(<BatteryLog />, "/settings");
    await userEvent.click(screen.getByRole("button", { name: /Watch battery log/ }));

    expect(await screen.findByText("Nothing logged in the last 7 days")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "30 days" }));
    expect(await screen.findByText("Nothing logged in the last 30 days")).toBeInTheDocument();
    expect(log).toHaveBeenLastCalledWith(30);
});

it("starts folded and does not fetch until opened", async () => {
    log.mockResolvedValue([entry(0)]);
    renderPage(<BatteryLog />, "/settings");

    const toggle = screen.getByRole("button", { name: /Watch battery log/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Range" })).not.toBeInTheDocument();
    expect(log).not.toHaveBeenCalled();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await screen.findByRole("table")).toBeInTheDocument();
    await userEvent.click(toggle);
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
});
