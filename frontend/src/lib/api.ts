import axios from "axios";
import type {
    Workout,
    WorkoutCreate,
    WorkoutPerform,
    CalendarResponse,
} from "../types/workout";
import type {
    Exercise,
    ExerciseCreate,
    ExerciseUpdate,
    Category,
    CategoryCreate,
    SeedExercisesResponse,
} from "../types/exercise";
import type {
    BodyComposition,
    BodyCompositionStats,
    BodyCompositionTrend,
    BodySpecSyncResult,
    ScaleSyncResult,
} from "../types/bodyComposition";
import type { AndroidAppInfo } from "../types/androidApp";
import type { BloodworkImportResult, BloodworkTest } from "../types/bloodwork";
import type { WatchAppList } from "../types/watchApp";
import type { ScaleReading } from "./bcs";
import type { ManifestEntry, WatchApi, WatchFile } from "./unaSync";
import type {
    Food,
    FoodCreate,
    FoodDaySummary,
    FoodLogCreate,
    FoodLogEntry,
    FoodUsage,
} from "../types/food";
import type { ProgressionResponse } from "../types/progression";
import type {
    Stack,
    StackCreate,
    StackLogResult,
    StackUpdate,
} from "../types/stack";
import type {
    UpcomingSession,
    UpcomingWorkout,
    UpcomingWorkoutCreate,
    SessionTransferResponse,
    WendlerCurrentMaxes,
    LiftoscriptGenerateRequest,
    LiftoscriptGenerateResponse,
    LiftoscriptProgram,
    PresetInfo,
    PresetContent,
} from "../types/upcoming";
import type { MobilityLastSession } from "../types/mobility";
import type {
    WorkoutPreset,
    PresetItem,
    PresetItemCreate,
    PresetApplyResponse,
} from "../types/preset";
import type { Library, Program, BuilderModel, ScriptCheck } from "../types/library";

// Use relative URL - Vite proxy handles routing to backend in dev
// In production, requests go to same origin
const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";

const api = axios.create({
    baseURL: API_BASE_URL,
    headers: {
        "Content-Type": "application/json",
    },
});

// Workouts
export const workoutsApi = {
    getAll: (params?: { date?: string; skip?: number; limit?: number }) =>
        api.get<Workout[]>("/api/workouts/", { params }),

    getById: (id: number) => api.get<Workout>(`/api/workouts/${id}`),

    getCalendar: (year: number, month: number) =>
        api.get<CalendarResponse>("/api/workouts/calendar", {
            params: { year, month },
        }),

    create: (workout: WorkoutCreate) =>
        api.post<Workout>("/api/workouts/", workout),

    update: (id: number, workout: WorkoutCreate) =>
        api.put<Workout>(`/api/workouts/${id}`, workout),

    delete: (id: number) => api.delete(`/api/workouts/${id}`),

    bulkReorder: (workoutIds: number[]) =>
        api.patch("/api/workouts/reorder", { workout_ids: workoutIds }),

    toggleComplete: (id: number, completed: boolean) =>
        api.patch<Workout>(`/api/workouts/${id}/complete`, { completed }),

    /** Clear an "ended early": the completed set counts as run to the end. */
    countFull: (id: number) =>
        api.post<Workout>(`/api/workouts/${id}/count-full`),

    /** Write one tile's performance as measured by the day player. */
    perform: (id: number, performance: WorkoutPerform) =>
        api.post<Workout>(`/api/workouts/${id}/perform`, performance),

    /** Record the rest divider that ran after a tile, on that tile. */
    recordRestAfter: (id: number, seconds: number) =>
        api.patch<Workout>(`/api/workouts/${id}/rest-after`, {
            actual_rest_after_seconds: seconds,
        }),

    // Bulk-writes the same per-set flag the day view's toggle writes. Not a
    // day-level marker: nothing is stored about the day (plan 0013 §6), and a
    // day whose sets disagree stays valid — this just does not produce one.
    setDayMobility: (date: string, isMobility: boolean) =>
        api.patch<{
            date: string;
            is_mobility: boolean;
            changed: number;
            total: number;
            message: string;
        }>(`/api/workouts/date/${date}/mobility`, { is_mobility: isMobility }),

    moveToDate: (sourceDate: string, targetDate: string) =>
        api.post<{
            source_date: string;
            target_date: string;
            count: number;
            message: string;
        }>(`/api/workouts/date/${sourceDate}/move`, { target_date: targetDate }),

    copyToDate: (sourceDate: string, targetDate: string) =>
        api.post<{
            source_date: string;
            target_date: string;
            count: number;
            message: string;
        }>(`/api/workouts/date/${sourceDate}/copy`, { target_date: targetDate }),
};

// Exercises
export const exercisesApi = {
    getAll: () => api.get<Exercise[]>("/api/exercises/"),

    getRecent: (limit: number = 10) =>
        api.get<Exercise[]>("/api/exercises/recent", { params: { limit } }),

    /** The equipment-free movements the timer's shuffle draws from. */
    getMovementBreaks: () => api.get<Exercise[]>("/api/exercises/movement-breaks"),

    getByName: (name: string) =>
        api.get<Exercise>(`/api/exercises/${encodeURIComponent(name)}`),

    create: (exercise: ExerciseCreate) =>
        api.post<Exercise>("/api/exercises/", exercise),

    update: (id: number, exercise: ExerciseUpdate) =>
        api.put<Exercise>(`/api/exercises/${id}`, exercise),

    delete: (id: number) => api.delete(`/api/exercises/${id}`),

    seed: () => api.post<SeedExercisesResponse>("/api/exercises/seed"),
};

// Categories
export const categoriesApi = {
    getAll: () => api.get<Category[]>("/api/exercises/categories/"),

    getByName: (name: string) =>
        api.get<Category>(
            `/api/exercises/categories/${encodeURIComponent(name)}`,
        ),

    create: (category: CategoryCreate) =>
        api.post<Category>("/api/exercises/categories/", category),

    getExercises: (name: string) =>
        api.get<{ category: string; exercises: string[] }>(
            `/api/exercises/categories/${encodeURIComponent(name)}/exercises`,
        ),
};

// Progression
export const progressionApi = {
    getByExercise: (exercise: string, includeUpcoming: boolean = true) =>
        api.get<ProgressionResponse>(
            `/api/progression/${encodeURIComponent(exercise)}`,
            {
                params: { include_upcoming: includeUpcoming },
            },
        ),

    getMainLifts: () =>
        api.get<Record<string, ProgressionResponse>>("/api/progression/"),

    getExerciseList: () => api.get<string[]>("/api/progression/exercises/list"),
};

// Upcoming Workouts
//
// The queue is one list (9c4e7b21f806): Liftoscript-generated sessions and
// the agent's mobility prescriptions come back grouped by session, the
// agent's carrying their label and rationale.
export const upcomingApi = {
    getAll: () => api.get<UpcomingSession[]>("/api/upcoming/"),

    getSession: (session: number) =>
        api.get<UpcomingWorkout[]>(`/api/upcoming/session/${session}`),

    create: (workout: UpcomingWorkoutCreate) =>
        api.post<UpcomingWorkout>("/api/upcoming/", workout),

    createBulk: (workouts: UpcomingWorkoutCreate[]) =>
        api.post<UpcomingWorkout[]>("/api/upcoming/bulk", { workouts }),

    deleteSession: (session: number) =>
        api.delete(`/api/upcoming/session/${session}`),

    transferSession: (session: number, date: string) =>
        api.post<SessionTransferResponse>(
            `/api/upcoming/session/${session}/transfer`,
            { date },
        ),

    getWendlerMaxes: () =>
        api.get<WendlerCurrentMaxes>("/api/upcoming/wendler/maxes"),

    // Liftoscript endpoints
    getPresets: () =>
        api.get<PresetInfo[]>("/api/upcoming/presets"),

    getPreset: (name: string) =>
        api.get<PresetContent>(`/api/upcoming/presets/${encodeURIComponent(name)}`),

    generateLiftoscript: (request: LiftoscriptGenerateRequest) =>
        api.post<LiftoscriptGenerateResponse>("/api/upcoming/liftoscript/generate", request),

    /** The last generated program, or null if nothing has been generated. */
    getLastProgram: () =>
        api.get<LiftoscriptProgram | null>("/api/upcoming/liftoscript/last"),
};

// Mobility
//
// What remains is genuinely mobility's: the read-back the next prescription
// is written from, and the movement-break shuffle. The queue is the upcoming
// queue; a session is written by the agent over MCP (or POST
// /api/mobility/pending when the agent's process cannot write the file).
export const mobilityApi = {
    getLastSession: () =>
        api.get<MobilityLastSession | null>("/api/mobility/last-session"),

    /** Insert a suggested, incomplete mobility tile on a date (plan 0018). */
    suggestMovementBreak: (date?: string) =>
        api.post<Workout>("/api/mobility/suggest", date ? { date } : {}),
};

// Body Composition
export const bodyCompositionApi = {
    getAll: (params?: {
        start_date?: string;
        end_date?: string;
        skip?: number;
        limit?: number;
        /**
         * Which timestamp orders the result. `ingested` is how you find a row
         * a wrong scale clock filed years out of place — it is invisible in
         * `observed` order, buried mid-history.
         */
        sort?: "observed" | "ingested";
    }) => api.get<BodyComposition[]>("/api/body-composition/", { params }),

    getLatest: () => api.get<BodyComposition>("/api/body-composition/latest"),

    getStats: () =>
        api.get<BodyCompositionStats>("/api/body-composition/stats"),

    getTrends: (days: number = 30) =>
        api.get<BodyCompositionTrend>("/api/body-composition/trends", {
            params: { days },
        }),

    create: (measurement: Partial<BodyComposition>) =>
        api.post<BodyComposition>("/api/body-composition/", measurement),

    delete: (id: number) => api.delete(`/api/body-composition/${id}`),

    /**
     * Import DEXA scans from BodySpec.
     *
     * The token goes in the Authorization header rather than a JSON body, so
     * it stays out of request-body logging and out of any URL. It is passed
     * per call and never held anywhere - not in this module, not in component
     * state, not in storage. It dies with the request, mirroring the backend.
     */
    syncBodySpec: (token: string) =>
        api.post<BodySpecSyncResult>(
            "/api/body-composition/sync/bodyspec",
            null,
            { headers: { Authorization: `Bearer ${token}` } },
        ),

    /**
     * Hand the whole drain to the server and let it decide what is new.
     *
     * Deliberately not `create` in a loop: this route fixes
     * `source='openscale'`, which `POST /` cannot do - it writes
     * `source='manual'` and has no field to override. The counts come back
     * from one request rather than being assembled by tallying 409s.
     */
    syncScale: (readings: ScaleReading[]) =>
        api.post<ScaleSyncResult>("/api/body-composition/sync/scale", {
            readings,
        }),
};

// Food
export const foodApi = {
    /**
     * One day's totals and entries, read together server-side so the running
     * total on screen cannot disagree with the list beneath it.
     */
    getDay: (date: string) =>
        api.get<{
            date: string;
            totals: FoodDaySummary;
            entries: FoodLogEntry[];
        }>("/api/food/day", { params: { date } }),

    getSummary: (start: string, end: string) =>
        api.get<FoodDaySummary[]>("/api/food/log/summary", {
            params: { start, end },
        }),

    /**
     * Entries across days, newest first — the supplements page's log.
     *
     * Not date-scoped, deliberately: a dose filed against the wrong day is
     * exactly what a per-day view cannot show you.
     */
    getRecentLog: (kind?: string, limit: number = 50) =>
        api.get<FoodLogEntry[]>("/api/food/log/recent", {
            params: { kind, limit },
        }),

    /** `kind` keeps the food page's typeahead from offering magnesium. */
    search: (q?: string, limit: number = 50, kind?: string) =>
        api.get<Food[]>("/api/food/", { params: { q, limit, kind } }),

    create: (food: FoodCreate) => api.post<Food>("/api/food/", food),

    /** How much history an edit to this food would rewrite. */
    usage: (id: number) => api.get<FoodUsage>(`/api/food/${id}/usage`),

    /**
     * Retroactive by design: macros live on the food, not the log entry, so
     * this corrects every past entry that used it. 409 when the new
     * (name, brand) is already taken.
     */
    update: (id: number, food: Partial<FoodCreate>) =>
        api.put<Food>(`/api/food/${id}`, food),

    log: (entry: FoodLogCreate) =>
        api.post<FoodLogEntry>("/api/food/log", entry),

    deleteLog: (id: number) => api.delete(`/api/food/log/${id}`),
};

// Stacks — preset groups of consumables
export const stacksApi = {
    getAll: () => api.get<Stack[]>("/api/stacks/"),

    create: (stack: StackCreate) => api.post<Stack>("/api/stacks/", stack),

    /** Sending `items` replaces the membership wholesale, not a merge. */
    update: (id: number, changes: StackUpdate) =>
        api.put<Stack>(`/api/stacks/${id}`, changes),

    delete: (id: number) => api.delete(`/api/stacks/${id}`),

    /** Writes one `food_log` row per item, all at the same instant. */
    log: (id: number, consumedAt?: string) =>
        api.post<StackLogResult>(`/api/stacks/${id}/log`, {
            consumed_at: consumedAt ?? null,
        }),
};

// System
// Hand-built workouts (plan 0020) — not `upcomingApi.getPresets`, which lists
// the Liftoscript program templates.
export const presetsApi = {
    getAll: () => api.get<WorkoutPreset[]>("/api/presets/"),

    getById: (id: number) => api.get<WorkoutPreset>(`/api/presets/${id}`),

    /** No name: the server picks "New preset", numbered if taken. */
    create: (name?: string) =>
        api.post<WorkoutPreset>("/api/presets/", name ? { name } : {}),

    rename: (id: number, name: string) =>
        api.put<WorkoutPreset>(`/api/presets/${id}`, { name }),

    delete: (id: number) => api.delete(`/api/presets/${id}`),

    addItem: (presetId: number, item: PresetItemCreate) =>
        api.post<PresetItem>(`/api/presets/${presetId}/items`, item),

    updateItem: (itemId: number, item: PresetItemCreate) =>
        api.put<PresetItem>(`/api/presets/items/${itemId}`, item),

    deleteItem: (itemId: number) => api.delete(`/api/presets/items/${itemId}`),

    reorder: (presetId: number, itemIds: number[]) =>
        api.patch(`/api/presets/${presetId}/reorder`, { item_ids: itemIds }),

    apply: (presetId: number, date: string) =>
        api.post<PresetApplyResponse>(`/api/presets/${presetId}/apply`, { date }),

    /** The block as script: what `[Its name]` puts into a program. */
    getScript: (presetId: number) =>
        api.get<{ name: string; script: string }>(`/api/presets/${presetId}/script`),
};

// The library (plan 0022): blocks and programs, yours and built-in.
export const libraryApi = {
    get: () => api.get<Library>("/api/library/"),

    getBuiltinBlock: (key: string) =>
        api.get<{ key: string; name: string; script: string }>(`/api/library/blocks/builtin/${key}`),

    duplicateBuiltinBlock: (key: string) =>
        api.post<WorkoutPreset>(`/api/library/blocks/builtin/${key}/duplicate`, {}),

    /** Parse a script, blocks and all, without touching the queue. */
    check: (script: string, numCycles = 1) =>
        api.post<ScriptCheck>("/api/library/check", { script, num_cycles: numCycles }),
};

// Programs of yours, kept as script (plan 0022).
export const programsApi = {
    getAll: () => api.get<Program[]>("/api/programs/"),
    getById: (id: number) => api.get<Program>(`/api/programs/${id}`),
    create: (program: { name: string; script?: string; builder?: BuilderModel | null }) =>
        api.post<Program>("/api/programs/", program),
    /** `script` without `builder` is a hand edit, and detaches the builder. */
    update: (id: number, changes: { name?: string; script?: string; builder?: BuilderModel | null }) =>
        api.put<Program>(`/api/programs/${id}`, changes),
    delete: (id: number) => api.delete(`/api/programs/${id}`),
};

/**
 * The UNA Watch file mirror (plan 0023). Shaped as `unaSync`'s `WatchApi` so
 * the poll loop takes it directly.
 */
export const watchApi: WatchApi = {
    manifest: () =>
        api
            .get<{ files: (ManifestEntry & { received_at: string })[] }>("/api/watch/files")
            .then((r) => r.data.files),

    /** Raw bytes in the body; size, mtime and CRC in headers, re-checked server-side. */
    upload: (file: WatchFile, bytes: Uint8Array, crc: number) =>
        api
            .put<{ path: string; status: string; stored_as: string }>("/api/watch/files", bytes, {
                params: { path: file.path },
                headers: {
                    "Content-Type": "application/octet-stream",
                    "X-Watch-Size": String(file.size),
                    "X-Watch-Mtime": file.mtime,
                    "X-Watch-Crc32": crc.toString(16).padStart(8, "0"),
                },
            })
            .then((r) => r.data),
};

/** One line of the Sleep Log app's battery log (plan 0024 §11). */
export interface WatchBatteryEntry {
    /** ISO 8601 in UTC, to the second. */
    ts: string;
    event: "app_start" | "recording_start" | "recording_stop" | "periodic";
    /** 0 to 100 in tenths; null when the watch had not reported a level yet. */
    level_percent: number | null;
    usb_connected: boolean;
    charging: boolean;
    voltage_mv: number | null;
    /** Why a recording started or stopped (still, awake, walking, unworn, charging, max_duration); null otherwise. */
    reason: string | null;
    /** The Sleep Log build that wrote it; null for files from before the log. */
    app_version: string | null;
}

/** Separate from `watchApi`, which is the sync loop's `WatchApi` and nothing else. */
export const watchBatteryApi = {
    /** Entries from the last `days` days (default 7, 1 to 365), newest first. */
    log: (days = 7) =>
        api
            .get<{ entries: WatchBatteryEntry[] }>("/api/watch/battery-log", { params: { days } })
            .then((r) => r.data.entries),
};

/** Settings › Sleep (plan 0031 §6). `days` are tm_wday: 0 = Sunday … 6 = Saturday. */
export interface SleepSettings {
    alarm: {
        enabled: boolean;
        /** "HH:MM", 24-hour, local to the watch. */
        time: string;
        days: number[];
        window_min: number;
        hr_rise_bpm: number;
        buzzer: boolean;
    };
    /** Raw acceleration and per-sample HR on the watch, for validation nights. */
    raw: boolean;
}

export interface SleepSettingsStatus {
    settings: SleepSettings;
    /** Where `config` goes on the watch, its exact text, and its CRC-32. */
    watch_path: string;
    config: string;
    crc32: number;
    pushed: { crc32: number; at: string } | null;
    /** The watch holds exactly `config`. */
    on_watch: boolean;
}

export type SleepStage = "wake" | "nrem" | "rem";

export interface SleepAlarmEvent {
    t: string;
    event: "armed" | "ring" | "stop";
    reason: string;
    target: string;
}

export interface SleepSummary {
    scored_minutes: number;
    sleep_minutes?: number | null;
    wake_minutes?: number | null;
    nrem_minutes?: number | null;
    rem_minutes?: number | null;
    onset_latency_minutes?: number | null;
    waso_minutes?: number | null;
    efficiency?: number | null;
    /** Mean heart rate over the sleep epochs. */
    hr_avg_bpm?: number | null;
    start?: string | null;
    end?: string | null;
}

export interface SleepNight {
    /** The evening's date: "2026-11-29" is the night into the 30th. */
    night: string;
    scored: boolean;
    raw_only: boolean;
    app_versions: string[];
    alarms: SleepAlarmEvent[];
    summary: SleepSummary | null;
}

export interface SleepNightDetail extends SleepNight {
    epochs: { t: string; unix: number; stage: SleepStage; p: number[]; hr: number | null; count: number }[];
    model: { kind: string; trained: string; wake_threshold: number; rem_threshold: number };
}

export const sleepApi = {
    settings: () => api.get<SleepSettingsStatus>("/api/watch/sleep/settings").then((r) => r.data),
    save: (s: SleepSettings) => api.put<SleepSettingsStatus>("/api/watch/sleep/settings", s).then((r) => r.data),
    markPushed: (crc32: number) =>
        api.post<SleepSettingsStatus>("/api/watch/sleep/settings/pushed", { crc32 }).then((r) => r.data),
    nights: (days = 14) =>
        api.get<SleepNight[]>("/api/watch/sleep/nights", { params: { days } }).then((r) => r.data),
    night: (night: string) => api.get<SleepNightDetail>(`/api/watch/sleep/nights/${night}`).then((r) => r.data),
};

export const androidAppApi = {
    info: () => api.get<AndroidAppInfo>("/api/app/android"),
};

export const watchAppApi = {
    list: () => api.get<WatchAppList>("/api/app/watch").then((r) => r.data.apps),

    /** The .uapp bytes. Under /download/, so the service worker never caches it. */
    download: (folder: string, fileName: string) =>
        api
            .get<ArrayBuffer>(`/download/watch/${encodeURIComponent(folder)}/${encodeURIComponent(fileName)}`, {
                responseType: "arraybuffer",
            })
            .then((r) => new Uint8Array(r.data)),
};

export const systemApi = {
    health: (timeout?: number) =>
        api.get<{ status: string; version: string }>("/api/health", {
            timeout,
        }),

    mqttStatus: () =>
        api.get<{ connected: boolean; broker: string }>("/api/mqtt/status"),

    mqttReconnect: () => api.post<{ message: string }>("/api/mqtt/reconnect"),
};

export default api;

/** One drink logged on the watch (plan 0027), undone ones left out. */
export interface DrinkEntry {
    /** "<app>/<YYYYMMDD>/<HHMMSS>": the log file's stem. */
    id: string;
    /** ISO 8601 in the watch's offset when it was logged. */
    t: string;
    utc: string;
    /** The local date it is filed under, YYYY-MM-DD. */
    date: string;
    oz: number;
    abv: number;
    grams: number;
    standard_drinks: number;
}

/** Estimated BAC through one day's drinking: the watch's model (plan 0027). */
export interface BacCurve {
    date: string;
    weight_lb: number;
    /** The weigh-in the weight came from; null when the watch's 180 lb default was used. */
    weight_date: string | null;
    peak_bac: number;
    peak_at: string;
    sober_at: string;
    /** `h` is hours since the day's midnight, past 24 into the next morning. */
    points: { t: string; h: number; bac: number }[];
    /** Buzzpoints ("feeling good now") pressed during the curve, with the estimate then. */
    buzzes?: { t: string; h: number; bac: number }[];
}

export const drinksApi = {
    /** Drinks with a local date in [start, end], both YYYY-MM-DD, oldest first. */
    range: (start: string, end: string) =>
        api.get<DrinkEntry[]>("/api/watch/drinks", { params: { start, end } }).then((r) => r.data),
    /** Estimated BAC through one day's drinking (YYYY-MM-DD); 404 when nothing was drunk. */
    bac: (date: string) => api.get<BacCurve>("/api/watch/drinks/bac", { params: { date } }).then((r) => r.data),
};

/** One day's totals from the watch's daily-health file, as written to `metric`. */
export interface WatchDailyTotals {
    date: string;
    steps: number | null;
    floors_up: number | null;
    floors_down: number | null;
    active_minutes: number | null;
    resting_hr_bpm: number | null;
    hr_avg_bpm: number | null;
}

export const watchDailyApi = {
    /** 404 when the watch sent nothing for that day (today's file arrives after midnight). */
    day: (date: string) => api.get<WatchDailyTotals>(`/api/watch/daily-health/${date}`).then((r) => r.data),
    /** The day's heart rate minute by minute ("HH:MM" watch time); empty when nothing synced. */
    heartRate: (date: string) =>
        api.get<{ t: string; bpm: number }[]>(`/api/watch/daily-health/${date}/heart-rate`).then((r) => r.data),
};

// Bloodwork (plan 0035)
export const bloodworkApi = {
    list: () => api.get<BloodworkTest[]>("/api/bloodwork/"),

    /**
     * The file's bytes as the request body - a zip of CSV exports or one CSV.
     * The server unzips, parses and dedups; the name only labels messages.
     */
    importFile: (file: File) =>
        api.post<BloodworkImportResult>("/api/bloodwork/import", file, {
            headers: {
                "Content-Type": file.type || "application/octet-stream",
                "X-Filename": file.name,
            },
        }),
};
