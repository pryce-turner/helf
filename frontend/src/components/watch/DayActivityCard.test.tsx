/**
 * The day view's card for the watch's daily totals: steps, active minutes,
 * resting heart rate.
 */
import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import { watchDailyApi } from "@/lib/api";
import DayActivityCard from "./DayActivityCard";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return { ...actual, watchDailyApi: { day: vi.fn() } };
});

const api = vi.mocked(watchDailyApi);


it("shows the day's steps, active minutes and resting heart rate", async () => {
    api.day.mockResolvedValue({
        date: "2026-12-04",
        steps: 13656,
        floors_up: 3,
        floors_down: 12,
        active_minutes: 152,
        resting_hr_bpm: 54,
        hr_avg_bpm: 73,
    });
    renderPage(<DayActivityCard date="2026-12-04" />);
    expect(await screen.findByText("13,656 steps")).toBeInTheDocument();
    expect(
        screen.getByText("152 active min · resting 54 bpm · average 73 bpm · floors 3 up, 12 down"),
    ).toBeInTheDocument();
    expect(api.day).toHaveBeenCalledWith("2026-12-04");
});

it("leaves out what the watch did not report", async () => {
    api.day.mockResolvedValue({
        date: "2026-12-04",
        steps: 2982,
        floors_up: 0,
        floors_down: 0,
        active_minutes: 7,
        resting_hr_bpm: null,
        hr_avg_bpm: null,
    });
    renderPage(<DayActivityCard date="2026-12-04" />);
    expect(await screen.findByText("2,982 steps")).toBeInTheDocument();
    expect(screen.getByText("7 active min")).toBeInTheDocument();
});

it("is absent when the watch sent nothing for the day", async () => {
    api.day.mockImplementation(() => Promise.reject(new Error("404")));
    const { container } = renderPage(<DayActivityCard date="2026-12-07" />);
    await vi.waitFor(() => expect(api.day).toHaveBeenCalledWith("2026-12-07"));
    expect(container.querySelector("[data-testid=day-activity]")).toBeNull();
});
