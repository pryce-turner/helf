/**
 * Progress › Sleep and the day view's last-night card (plan 0031).
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import LastNightCard from "@/components/sleep/LastNightCard";
import { nightBefore } from "@/components/sleep/sleepFormat";
import { sleepApi, type SleepNight, type SleepNightDetail } from "@/lib/api";
import Sleep from "./Sleep";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return { ...actual, sleepApi: { nights: vi.fn(), night: vi.fn() } };
});

const api = vi.mocked(sleepApi);

// jsdom has no layout; Recharts' ResponsiveContainer measures 0 and warns.
// The charts are Recharts' to draw; what is tested here is the page around them.
vi.mock("recharts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("recharts")>();
    return {
        ...actual,
        ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
            <div style={{ width: 400, height: 220 }}>{children}</div>
        ),
    };
});

function night(key: string, sleep: number, over: Partial<SleepNight> = {}): SleepNight {
    return {
        night: key,
        scored: true,
        raw_only: false,
        app_versions: ["1.3.0"],
        alarms: [],
        summary: {
            scored_minutes: sleep + 30,
            sleep_minutes: sleep,
            wake_minutes: 30,
            nrem_minutes: sleep - 90,
            rem_minutes: 90,
            waso_minutes: 20,
            efficiency: sleep / (sleep + 30),
            hr_avg_bpm: 47.5,
            onset_latency_minutes: 0,
            start: `${key}T23:10:00-08:00`,
            end: `${key}T23:59:00-08:00`,
        },
        ...over,
    };
}

function detail(n: SleepNight): SleepNightDetail {
    return {
        ...n,
        epochs: [
            { t: n.summary!.start!, unix: 1000, stage: "wake", p: [0.7, 0.2, 0.1], hr: 55, count: 10 },
            { t: n.summary!.start!, unix: 1030, stage: "nrem", p: [0.1, 0.8, 0.1], hr: 48, count: 0 },
            { t: n.summary!.start!, unix: 1060, stage: "rem", p: [0.1, 0.3, 0.6], hr: 50, count: 0 },
        ],
        model: { kind: "mlp_relu_softmax", trained: "2026-12-02", wake_threshold: 0.625, rem_threshold: 0.45 },
    };
}

beforeEach(() => {
    vi.clearAllMocks();
});

it("shows averages, the newest night's stages, and opens another on tap", async () => {
    const a = night("2026-12-01", 420, {
        alarms: [{ t: "2026-12-02T06:41:00-08:00", event: "ring", reason: "arousal", target: "2026-12-02T07:00:00-08:00" }],
    });
    const b = night("2026-11-30", 360);
    const raw = night("2026-11-26", 0, { scored: false, raw_only: true, summary: null });
    api.nights.mockResolvedValue([a, b, raw]);
    api.night.mockImplementation(async (key) => detail(key === a.night ? a : b));

    renderPage(<Sleep />, "/progress/sleep");

    expect(await screen.findByText("Asleep, average")).toBeInTheDocument();
    expect(screen.getByText("6h 30m")).toBeInTheDocument(); // (420 + 360) / 2
    expect(await screen.findByTestId("hypnogram")).toBeInTheDocument();
    expect(api.night).toHaveBeenCalledWith("2026-12-01");
    expect(screen.getByText(/alarm 06:41 early, at a stir/)).toBeInTheDocument();
    expect(screen.getByText(/raw only, not scored/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Night of Mon, Nov 30/ }));
    expect(api.night).toHaveBeenCalledWith("2026-11-30");
    expect(screen.getByRole("button", { name: /Night of Thu, Nov 26/ })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "90 days" }));
    expect(api.nights).toHaveBeenLastCalledWith(90);
});

it("says why there is nothing to chart when every night is raw", async () => {
    api.nights.mockResolvedValue([night("2026-11-26", 0, { scored: false, raw_only: true, summary: null })]);
    renderPage(<Sleep />, "/progress/sleep");
    expect(await screen.findByText(/No scored nights yet/)).toBeInTheDocument();
    expect(api.night).not.toHaveBeenCalled();
});

it("the day view's card shows the night that ended that morning", async () => {
    const n = night("2026-12-01", 400);
    api.night.mockResolvedValue(detail(n));
    renderPage(<LastNightCard date="2026-12-02" />);
    expect(await screen.findByText("Slept 6h 40m")).toBeInTheDocument();
    expect(api.night).toHaveBeenCalledWith("2026-12-01");
    expect(screen.getByText(/48 bpm/)).toBeInTheDocument();
});

it("the day view's card is absent without a scored night", async () => {
    api.night.mockRejectedValue(new Error("404"));
    const { container } = renderPage(<LastNightCard date="2026-12-02" />);
    await vi.waitFor(() => expect(api.night).toHaveBeenCalled());
    expect(container.querySelector("[data-testid=last-night]")).toBeNull();
});

it("nightBefore crosses months", () => {
    expect(nightBefore("2026-12-01")).toBe("2026-11-30");
    expect(nightBefore("2027-01-01")).toBe("2026-12-31");
});
