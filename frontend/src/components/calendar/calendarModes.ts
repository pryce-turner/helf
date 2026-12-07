import { Dumbbell, Moon, Wine, type LucideIcon } from "lucide-react";

/** What the calendar can show: its slider's options. */
export type CalendarMode = "workouts" | "sleep" | "drinks";

export const CALENDAR_MODES: { mode: CalendarMode; label: string; icon: LucideIcon }[] = [
    { mode: "workouts", label: "Workouts", icon: Dumbbell },
    { mode: "sleep", label: "Sleep", icon: Moon },
    { mode: "drinks", label: "Drinks", icon: Wine },
];
