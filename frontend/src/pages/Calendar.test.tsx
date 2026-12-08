/**
 * The calendar's three views: workouts (as before), sleep scores and drinks,
 * and the day panel a sleep or drinks day opens.
 */
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { renderPage } from "@/test/renderPage";
import { drinksApi, sleepApi, workoutsApi, type DrinkEntry, type SleepNight, type SleepNightDetail } from "@/lib/api";
import Calendar from "./Calendar";

vi.mock("@/lib/api", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/api")>();
    return {
        ...actual,
        workoutsApi: { ...actual.workoutsApi, getCalendar: vi.fn() },
        sleepApi: { nights: vi.fn(), night: vi.fn() },
        drinksApi: { range: vi.fn(), bac: vi.fn() },
    };
});

vi.mock("recharts", async (importOriginal) => {
    const actual = await importOriginal<typeof import("recharts")>();
    return {
        ...actual,
        ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
            <div style={{ width: 400, height: 220 }}>{children}</div>
        ),
    };
});

const pad = (n: number) => String(n).padStart(2, "0");
const now = new Date();
const ym = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
// The 2nd's morning ends the night of the 1st; both are in this month.
const day2 = `${ym}-02`;

const nightOf1st: SleepNight = {
    night: `${ym}-01`,
    scored: true,
    raw_only: false,
    app_versions: ["1.3.0"],
    alarms: [],
    summary: {
        scored_minutes: 500,
        sleep_minutes: 480,
        rem_minutes: 110,
        wake_minutes: 20,
        efficiency: 0.95,
        start: `${ym}-01T23:00:00`,
        end: `${ym}-02T07:00:00`,
    },
};

const drink = (time: string, abv: number): DrinkEntry => ({
    id: `Drinks/x/${time}`,
    t: `${day2}T${time}-08:00`,
    utc: `${day2}T${time}Z`,
    date: day2,
    oz: 16,
    abv,
    grams: 18.9,
    standard_drinks: 1.35,
});

beforeEach(() => {
    vi.mocked(workoutsApi.getCalendar).mockResolvedValue({ data: { counts: { [day2]: 12 } } } as never);
    vi.mocked(sleepApi.nights).mockResolvedValue([nightOf1st]);
    vi.mocked(sleepApi.night).mockResolvedValue({
        ...nightOf1st,
        epochs: [],
        model: { kind: "lr", trained: "2026-11-30", wake_threshold: 0.5, rem_threshold: 0.5 },
    } as SleepNightDetail);
    vi.mocked(drinksApi.range).mockResolvedValue([drink("19:00:00", 5), drink("20:30:00", 8.5)]);
    vi.mocked(drinksApi.bac).mockResolvedValue({
        date: day2,
        weight_lb: 189.4,
        weight_date: `${ym}-01`,
        peak_bac: 0.041,
        peak_at: `${day2}T21:00:00-08:00`,
        sober_at: `${day2}T23:45:00-08:00`,
        points: [
            { t: `${day2}T18:30:00-08:00`, h: 18.5, bac: 0 },
            { t: `${day2}T21:00:00-08:00`, h: 21, bac: 0.041 },
            { t: `${day2}T23:45:00-08:00`, h: 23.75, bac: 0 },
        ],
        buzzes: [{ t: `${day2}T19:45:00-08:00`, h: 19.75, bac: 0.023 }],
    });
});

it("shows workouts by default and switches to sleep scores", async () => {
    renderPage(<Calendar />, "/calendar");
    expect(await screen.findByRole("button", { name: /12 sets/ })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Workouts" })).toHaveAttribute("aria-checked", "true");

    await userEvent.click(screen.getByRole("radio", { name: "Sleep" }));
    expect(await screen.findByTestId(`sleep-score-${day2}`)).toHaveTextContent("100");

    await userEvent.click(screen.getByRole("button", { name: /sleep score 100/ }));
    const panel = await screen.findByTestId("sleep-day");
    expect(within(panel).getByTestId("sleep-day-score")).toHaveTextContent("100");
    expect(sleepApi.night).toHaveBeenCalledWith(`${ym}-01`);
});

it("counts drinks per day and opens the day's BAC chart", async () => {
    renderPage(<Calendar />, "/calendar?view=drinks", "/calendar");
    expect(screen.getByRole("radio", { name: "Drinks" })).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByTestId(`drinks-count-${day2}`)).toHaveTextContent("2");
    expect(drinksApi.range).toHaveBeenCalledWith(`${ym}-01`, expect.stringMatching(new RegExp(`^${ym}-\\d\\d$`)));

    await userEvent.click(screen.getByRole("button", { name: /2 drinks/ }));
    const panel = await screen.findByTestId("drinks-day");
    expect(within(panel).getByTestId("drinks-day-summary")).toHaveTextContent("2 drinks · 2.7 standard");
    expect(await within(panel).findByTestId("drinks-day-peak")).toHaveTextContent("0.041%");
    expect(within(panel).getByTestId("drinks-day-summary")).toHaveTextContent("at 21:00 · zero by 23:45");
    expect(within(panel).getByText(/189\.4 lb \(weighed/)).toBeInTheDocument();
    expect(drinksApi.bac).toHaveBeenCalledWith(day2);
    expect(within(panel).getByText("20:30")).toBeInTheDocument();
    expect(within(panel).getByText("16 oz · 8.5%")).toBeInTheDocument();
    // The buzzpoint: counted, and listed between the drinks with the BAC then.
    expect(within(panel).getByTestId("drinks-day-summary")).toHaveTextContent("1 buzzpoint");
    const rows = within(panel).getAllByRole("listitem").map((li) => li.textContent);
    expect(rows[1]).toContain("19:45");
    expect(within(panel).getByTestId("drinks-day-buzz")).toHaveTextContent("0.023%");
});

it("moves the slider with the arrow keys", async () => {
    renderPage(<Calendar />, "/calendar");
    screen.getByRole("radio", { name: "Workouts" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Sleep" })).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Drinks" })).toHaveAttribute("aria-checked", "true");
});
