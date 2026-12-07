import { useState, useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus, Dumbbell, Flame, Moon, Wine } from "lucide-react";
import Navigation from "@/components/Navigation";
import PageHeader from "@/components/PageHeader";
import CalendarModeSwitch from "@/components/calendar/CalendarModeSwitch";
import { CALENDAR_MODES, type CalendarMode } from "@/components/calendar/calendarModes";
import DrinksDayPanel from "@/components/calendar/DrinksDayPanel";
import SleepDayPanel from "@/components/calendar/SleepDayPanel";
import { hm } from "@/components/sleep/sleepFormat";
import { sleepBand, sleepScore } from "@/components/sleep/sleepScore";
import { useCalendar } from "@/hooks/useWorkouts";
import { drinksApi, sleepApi, type DrinkEntry, type SleepSummary } from "@/lib/api";

/**
 * Calculate workout streak allowing every-other-day training.
 * A streak breaks when there are 2+ consecutive rest days.
 */
const calculateStreak = (workoutCounts: Record<string, number>): number => {
    // Get all dates with workouts, sorted descending (most recent first)
    const workoutDates = Object.entries(workoutCounts)
        .filter(([, count]) => count > 0)
        .map(([date]) => new Date(date + 'T00:00:00'))
        .sort((a, b) => b.getTime() - a.getTime());

    if (workoutDates.length === 0) return 0;

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const twoDaysAgo = new Date(today);
    twoDaysAgo.setDate(twoDaysAgo.getDate() - 2);

    // If most recent workout is more than 2 days ago, streak is broken
    const mostRecent = workoutDates[0];
    if (mostRecent.getTime() < twoDaysAgo.getTime()) {
        return 0;
    }

    // Count streak - each workout day counts as 1
    let streak = 1;
    for (let i = 1; i < workoutDates.length; i++) {
        const current = workoutDates[i - 1];
        const previous = workoutDates[i];

        const daysDiff = Math.floor(
            (current.getTime() - previous.getTime()) / (1000 * 60 * 60 * 24)
        );

        // If gap is more than 2 days, streak is broken
        if (daysDiff > 2) {
            break;
        }
        streak++;
    }

    return streak;
};

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The day after `night` (YYYY-MM-DD): a night is filed on the morning it ended. */
function morningOf(night: string): string {
    const d = new Date(`${night}T12:00:00`);
    d.setDate(d.getDate() + 1);
    return ymd(d);
}

const isMode = (m: string | null): m is CalendarMode => CALENDAR_MODES.some((c) => c.mode === m);

const Calendar = () => {
    const navigate = useNavigate();
    const today = new Date();
    const [currentYear, setCurrentYear] = useState(today.getFullYear());
    const [currentMonth, setCurrentMonth] = useState(today.getMonth() + 1);
    const [selected, setSelected] = useState<string | null>(null);

    // The mode lives in the URL, so a reload or a shared link keeps it.
    const [params, setParams] = useSearchParams();
    const viewParam = params.get("view");
    const mode: CalendarMode = isMode(viewParam) ? viewParam : "workouts";
    const setMode = (m: CalendarMode) => {
        setSelected(null);
        setParams(m === "workouts" ? {} : { view: m }, { replace: true });
    };

    // Fetch current month
    const { data: calendarData, isLoading } = useCalendar(
        currentYear,
        currentMonth,
    );

    // Calculate previous month for streak calculation
    const prevMonth = currentMonth === 1 ? 12 : currentMonth - 1;
    const prevYear = currentMonth === 1 ? currentYear - 1 : currentYear;

    // Fetch previous month for streak calculation (only when viewing current month)
    const isViewingCurrentMonth =
        currentMonth === today.getMonth() + 1 &&
        currentYear === today.getFullYear();

    const { data: prevMonthData } = useCalendar(
        prevYear,
        prevMonth,
    );

    const monthStart = `${currentYear}-${pad(currentMonth)}-01`;
    const daysInMonth = new Date(currentYear, currentMonth, 0).getDate();
    const monthEnd = `${currentYear}-${pad(currentMonth)}-${pad(daysInMonth)}`;

    // Nights are listed back from today; reach the evening before the 1st.
    const sleepDays = Math.min(
        3650,
        Math.max(1, Math.ceil((today.getTime() - new Date(`${monthStart}T00:00:00`).getTime()) / 86_400_000) + 2),
    );
    const monthInFuture = new Date(`${monthStart}T00:00:00`) > today;
    const { data: nights, isLoading: sleepLoading } = useQuery({
        queryKey: ["sleep-nights", sleepDays],
        queryFn: () => sleepApi.nights(sleepDays),
        enabled: mode === "sleep" && !monthInFuture,
    });
    const { data: drinks, isLoading: drinksLoading } = useQuery({
        queryKey: ["drinks", monthStart, monthEnd],
        queryFn: () => drinksApi.range(monthStart, monthEnd),
        enabled: mode === "drinks",
    });

    // Morning date -> that night's summary, for this month only.
    const sleepByDay = useMemo(() => {
        const out: Record<string, { summary: SleepSummary; score: number }> = {};
        for (const n of nights ?? []) {
            if (!n.scored || !n.summary) continue;
            const day = morningOf(n.night);
            if (day < monthStart || day > monthEnd) continue;
            const s = sleepScore(n.summary);
            if (s) out[day] = { summary: n.summary, score: s.score };
        }
        return out;
    }, [nights, monthStart, monthEnd]);

    const drinksByDay = useMemo(() => {
        const out: Record<string, DrinkEntry[]> = {};
        for (const d of drinks ?? []) (out[d.date] ??= []).push(d);
        return out;
    }, [drinks]);

    const monthName = new Date(
        currentYear,
        currentMonth - 1,
    ).toLocaleDateString("en-US", {
        month: "long",
        year: "numeric",
    });

    const firstDay = new Date(currentYear, currentMonth - 1, 1).getDay();

    const previousMonth = () => {
        setSelected(null);
        if (currentMonth === 1) {
            setCurrentMonth(12);
            setCurrentYear(currentYear - 1);
        } else {
            setCurrentMonth(currentMonth - 1);
        }
    };

    const nextMonth = () => {
        setSelected(null);
        if (currentMonth === 12) {
            setCurrentMonth(1);
            setCurrentYear(currentYear + 1);
        } else {
            setCurrentMonth(currentMonth + 1);
        }
    };

    const handleDayClick = (date: string) => {
        if (mode === "workouts") {
            navigate(`/day/${date}`);
        } else {
            setSelected(selected === date ? null : date);
        }
    };

    const workoutCounts = useMemo(
        () => calendarData?.counts || {},
        [calendarData?.counts],
    );

    // Calculate streak using combined data from current and previous month
    const streak = useMemo(() => {
        if (!isViewingCurrentMonth) return null;

        const combinedCounts: Record<string, number> = {
            ...(prevMonthData?.counts || {}),
            ...workoutCounts,
        };
        return calculateStreak(combinedCounts);
    }, [workoutCounts, prevMonthData?.counts, isViewingCurrentMonth]);

    const loading =
        mode === "workouts" ? isLoading : mode === "sleep" ? sleepLoading && !monthInFuture : drinksLoading;

    const dayLabel = (date: string) =>
        new Date(`${date}T12:00:00`).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });

    /** The cell's class and what it shows under the date, by mode. */
    const cell = (date: string): { classes: string[]; body: React.ReactNode; label: string } => {
        if (mode === "sleep") {
            const s = sleepByDay[date];
            if (!s) return { classes: [], body: null, label: "no sleep scored" };
            const band = sleepBand(s.score);
            return {
                classes: ["calendar-day--has-data", `calendar-day--sleep-${band}`],
                body: (
                    <div className="calendar-day__workout-count calendar-day__value" data-testid={`sleep-score-${date}`}>
                        <Moon className="w-3 h-3" />
                        <span>{s.score}</span>
                    </div>
                ),
                label: `sleep score ${s.score}`,
            };
        }
        if (mode === "drinks") {
            const ds = drinksByDay[date];
            if (!ds?.length) return { classes: [], body: null, label: "no drinks" };
            return {
                classes: ["calendar-day--has-data", "calendar-day--drinks"],
                body: (
                    <div className="calendar-day__workout-count calendar-day__value" data-testid={`drinks-count-${date}`}>
                        <Wine className="w-3 h-3" />
                        <span>{ds.length}</span>
                    </div>
                ),
                label: `${ds.length} ${ds.length === 1 ? "drink" : "drinks"}`,
            };
        }
        const count = workoutCounts[date] || 0;
        return count > 0
            ? {
                  classes: ["calendar-day--has-workout"],
                  body: (
                      <div className="calendar-day__workout-count">
                          <Dumbbell className="w-3 h-3" />
                          <span>{count}</span>
                      </div>
                  ),
                  label: `${count} sets`,
              }
            : {
                  classes: [],
                  body: (
                      <div className="calendar-day__add-icon">
                          <Plus className="w-3.5 h-3.5" />
                      </div>
                  ),
                  label: "no workout",
              };
    };

    const sleepScores = Object.values(sleepByDay);
    const allDrinks = drinks ?? [];

    return (
        <>
            <Navigation />
            <div className="page">
                <div className="page__content">
                    <PageHeader title="Calendar" />

                    <CalendarModeSwitch mode={mode} onChange={setMode} />

                    <div className="calendar-layout">
                    <div className="calendar-main">
                    {/* Calendar Card */}
                    <div className="card animate-in section">
                        {/* Month Navigation */}
                        <div className="flex items-center justify-between section">
                            <button onClick={previousMonth} className="icon-btn" aria-label="Previous month">
                                <ChevronLeft className="w-5 h-5" />
                            </button>

                            <div className="text-center">
                                <h2 className="page__title page__title--compact">
                                    {monthName}
                                </h2>
                            </div>

                            <button onClick={nextMonth} className="icon-btn" aria-label="Next month">
                                <ChevronRight className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Day Headers */}
                        <div className="grid grid-cols-7" style={{ gap: 'var(--space-1)', marginBottom: 'var(--space-3)' }}>
                            {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(
                                (day, index) => (
                                    <div
                                        key={day}
                                        className="text-center"
                                        style={{
                                            fontSize: '12px',
                                            fontWeight: 500,
                                            color: index === 0 || index === 6 ? 'var(--text-secondary)' : 'var(--text-muted)',
                                            padding: 'var(--space-2)',
                                        }}
                                    >
                                        <span className="hidden sm:inline">{day}</span>
                                        <span className="sm:hidden">{day.charAt(0)}</span>
                                    </div>
                                ),
                            )}
                        </div>

                        {/* Calendar Grid */}
                        {loading ? (
                            <div className="text-center" style={{ padding: 'var(--space-16) 0' }}>
                                <div className="loading-spinner inline-block" />
                                <p style={{ marginTop: 'var(--space-4)', color: 'var(--text-muted)' }}>
                                    Loading calendar
                                </p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-7" style={{ gap: 'var(--space-1)' }}>
                                {/* Empty cells for days before month starts */}
                                {Array.from({ length: firstDay }).map((_, i) => (
                                    <div key={`empty-${i}`} className="calendar-day calendar-day--empty" />
                                ))}

                                {/* Actual days */}
                                {Array.from({ length: daysInMonth }).map((_, i) => {
                                    const day = i + 1;
                                    const dateStr = `${currentYear}-${pad(currentMonth)}-${pad(day)}`;
                                    const isToday = day === today.getDate() &&
                                        currentMonth === today.getMonth() + 1 &&
                                        currentYear === today.getFullYear();
                                    const { classes, body, label } = cell(dateStr);
                                    const all = ["calendar-day", ...classes];
                                    if (isToday) all.push("calendar-day--today");
                                    if (selected === dateStr) all.push("calendar-day--selected");

                                    return (
                                        <button
                                            type="button"
                                            key={day}
                                            onClick={() => handleDayClick(dateStr)}
                                            className={all.join(" ")}
                                            aria-label={`${dayLabel(dateStr)}, ${label}`}
                                            aria-pressed={mode === "workouts" ? undefined : selected === dateStr}
                                        >
                                            <div className="calendar-day__number">{day}</div>
                                            {body}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    {selected && mode === "sleep" && <SleepDayPanel date={selected} title={dayLabel(selected)} />}
                    {selected && mode === "drinks" && (
                        <DrinksDayPanel date={selected} title={dayLabel(selected)} drinks={drinksByDay[selected] ?? []} />
                    )}
                    {!selected && mode !== "workouts" && !loading && (
                        <p className="calendar-hint">Tap a day to see its {mode === "sleep" ? "night" : "drinks"}.</p>
                    )}
                    </div>

                    {/* Quick Stats */}
                    <div className="calendar-stats">
                        {mode === "workouts" && (
                            <>
                                <Stat header="This month" value={Object.values(workoutCounts).reduce((a, b) => a + b, 0)} label="Total sets" />
                                <Stat header="Active days" value={Object.values(workoutCounts).filter((c) => c > 0).length} label="Days trained" />
                                <div className="stat-card animate-in">
                                    <div className="stat-card__header">
                                        Streak
                                    </div>
                                    <div className="stat-card__value flex items-center" style={{ gap: 'var(--space-2)' }}>
                                        {streak !== null ? (
                                            <>
                                                <span>{streak}</span>
                                                {streak > 0 && <Flame className="w-6 h-6" style={{ color: 'var(--chart-4)' }} />}
                                            </>
                                        ) : (
                                            <span style={{ fontSize: '18px', color: 'var(--text-muted)' }}>—</span>
                                        )}
                                    </div>
                                    <div className="stat-card__label">
                                        {streak !== null
                                            ? streak > 0 ? 'Workout days' : 'Start today'
                                            : 'View current month'}
                                    </div>
                                </div>
                            </>
                        )}
                        {mode === "sleep" && (
                            <>
                                <Stat
                                    header="Average score"
                                    value={sleepScores.length ? Math.round(sleepScores.reduce((a, s) => a + s.score, 0) / sleepScores.length) : "—"}
                                    label="Out of 100"
                                />
                                <Stat
                                    header="Average sleep"
                                    value={
                                        sleepScores.length
                                            ? hm(sleepScores.reduce((a, s) => a + (s.summary.sleep_minutes ?? 0), 0) / sleepScores.length)
                                            : "—"
                                    }
                                    label="Asleep a night"
                                />
                                <Stat header="Nights" value={sleepScores.length} label="Scored this month" />
                            </>
                        )}
                        {mode === "drinks" && (
                            <>
                                <Stat header="This month" value={allDrinks.length} label="Drinks logged" />
                                <Stat
                                    header="Standard drinks"
                                    value={allDrinks.reduce((a, d) => a + d.standard_drinks, 0).toFixed(1)}
                                    label="14 g of alcohol each"
                                />
                                <Stat header="Drinking days" value={Object.keys(drinksByDay).length} label={`Of ${daysInMonth}`} />
                            </>
                        )}
                    </div>
                    </div>
                </div>
            </div>
        </>
    );
};

const Stat = ({ header, value, label }: { header: string; value: React.ReactNode; label: string }) => (
    <div className="stat-card animate-in">
        <div className="stat-card__header">{header}</div>
        <div className="stat-card__value">{value}</div>
        <div className="stat-card__label">{label}</div>
    </div>
);

export default Calendar;
