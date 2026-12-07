import { CALENDAR_MODES, type CalendarMode } from "./calendarModes";

/**
 * What the calendar shows: a three-way slider, the thumb gliding under the
 * chosen option. A radio group to assistive tech; arrow keys move it.
 */
const CalendarModeSwitch = ({ mode, onChange }: { mode: CalendarMode; onChange: (m: CalendarMode) => void }) => {
    const index = CALENDAR_MODES.findIndex((m) => m.mode === mode);

    const onKeyDown = (e: React.KeyboardEvent) => {
        const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = CALENDAR_MODES[(index + step + CALENDAR_MODES.length) % CALENDAR_MODES.length].mode;
        onChange(next);
        (e.currentTarget.querySelector(`[data-mode="${next}"]`) as HTMLElement | null)?.focus();
    };

    return (
        <div
            className="mode-switch animate-in"
            role="radiogroup"
            aria-label="Calendar shows"
            onKeyDown={onKeyDown}
            style={{ "--mode-count": CALENDAR_MODES.length, "--mode-index": index } as React.CSSProperties}
        >
            <span className="mode-switch__thumb" aria-hidden="true" />
            {CALENDAR_MODES.map(({ mode: m, label, icon: Icon }) => (
                <button
                    key={m}
                    type="button"
                    role="radio"
                    data-mode={m}
                    aria-checked={m === mode}
                    tabIndex={m === mode ? 0 : -1}
                    className={`mode-switch__option ${m === mode ? "mode-switch__option--active" : ""}`}
                    onClick={() => onChange(m)}
                >
                    <Icon style={{ width: 15, height: 15 }} />
                    {label}
                </button>
            ))}
        </div>
    );
};

export default CalendarModeSwitch;
