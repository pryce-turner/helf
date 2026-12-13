import { BrowserRouter, Navigate, Routes, Route, useParams } from "react-router-dom";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { format } from "date-fns";
import ErrorBoundary from "@/components/ErrorBoundary";
import Calendar from "./pages/Calendar";
import WorkoutSession from "./pages/WorkoutSession";
import Progression from "./pages/Progression";
import Sleep from "./pages/Sleep";
import Biomarkers from "./pages/Biomarkers";
import BodyComposition from "./pages/BodyComposition";
import Upcoming from "./pages/Upcoming";
import Library from "./pages/Library";
import LibraryItemView from "./pages/LibraryItemView";
import ProgramEditor from "./pages/ProgramEditor";
import PresetEditor from "./pages/PresetEditor";
import Food from "./pages/Food";
import Supplements from "./pages/Supplements";
import Settings from "./pages/Settings";
import { InstallPrompt } from "./components/PWA/InstallPrompt";
import { AndroidAppPrompt } from "./components/PWA/AndroidAppPrompt";
import { usePWA } from "./hooks/usePWA";
import { WifiOff } from "lucide-react";
import { useEffect } from "react";
import SaveFailedNotice from "./components/SaveFailedNotice";
import { createQueryClient } from "./lib/queryClient";
import { createPersister, PERSISTED_FOR_MS, shouldPersist } from "./lib/queryPersistence";
import { startWatchSyncIfEnabled } from "./lib/watchSync";
import { resumeScaleAutoSync } from "./lib/scaleSync";

const queryClient = createQueryClient();

const persistOptions = {
    persister: createPersister(queryClient),
    maxAge: PERSISTED_FOR_MS,
    // A new build may expect a different shape, so it starts clean.
    buster: __BUILD_ID__,
    dehydrateOptions: {
        shouldDehydrateQuery: shouldPersist,
        shouldDehydrateMutation: () => false,
    },
};

/** What was restored is a first paint: everything is fetched again, however
 *  recent it looks, because the agent writes to the same data. */
const refreshRestored = () => queryClient.invalidateQueries();

/**
 * `/progression/:exercise` -> `/progress/exercises/:exercise`. `Navigate`
 * does not fill route params into its target, so the old path needs a small
 * component to do it.
 */
const ProgressionRedirect = () => {
    const { exercise = "" } = useParams<{ exercise: string }>();
    return <Navigate to={`/progress/exercises/${encodeURIComponent(exercise)}`} replace />;
};

function App() {
    const { isOnline } = usePWA();

    // The watch sync belongs to the app, not the Watch page: in the native
    // app it starts here, whichever page opens (plan 0025 phase 3).
    useEffect(() => {
        void startWatchSyncIfEnabled();
        // Likewise the scale: Android ends its service with the process.
        void resumeScaleAutoSync();
    }, []);

    return (
        <PersistQueryClientProvider
            client={queryClient}
            persistOptions={persistOptions}
            onSuccess={refreshRestored}
        >
            <BrowserRouter>
                <div className="min-h-screen bg-background text-foreground dark">
                    {!isOnline && (
                        <div
                            className="px-4 py-2 text-center text-sm flex items-center justify-center gap-2"
                            style={{
                                background: 'var(--warning)',
                                color: 'var(--text-inverse)'
                            }}
                        >
                            <WifiOff className="h-4 w-4" />
                            <span>
                                You are offline. Some features may be limited.
                            </span>
                        </div>
                    )}
                    <ErrorBoundary>
                    <Routes>
                        <Route path="/" element={<Calendar />} />
                        <Route path="/day/:date" element={<WorkoutSession />} />
                        {/* The standalone timer is gone (plan 0018): the day
                            player does its work from the day view. The
                            redirect stays for bookmarks. */}
                        <Route
                            path="/timer"
                            element={
                                <Navigate
                                    to={`/day/${format(new Date(), "yyyy-MM-dd")}`}
                                    replace
                                />
                            }
                        />
                        <Route path="/progress" element={<Navigate to="/progress/body" replace />} />
                        <Route path="/progress/body" element={<BodyComposition />} />
                        <Route path="/progress/exercises" element={<Progression />} />
                        <Route path="/progress/exercises/:exercise" element={<Progression />} />
                        <Route path="/progress/sleep" element={<Sleep />} />
                        <Route path="/progress/biomarkers" element={<Biomarkers />} />
                        <Route path="/food" element={<Food />} />
                        <Route path="/supplements" element={<Supplements />} />
                        <Route path="/upcoming" element={<Upcoming />} />
                        <Route path="/library" element={<Navigate to="/library/movements" replace />} />
                        <Route path="/library/movements" element={<Library view="movements" />} />
                        <Route path="/library/blocks" element={<Library view="blocks" />} />
                        <Route path="/library/programs" element={<Library view="programs" />} />
                        <Route path="/library/blocks/:key" element={<LibraryItemView kind="block" />} />
                        <Route path="/library/programs/builtin/:key" element={<LibraryItemView kind="program" />} />
                        <Route path="/library/programs/:id" element={<ProgramEditor />} />
                        <Route path="/presets/:id" element={<PresetEditor />} />
                        <Route path="/settings" element={<Settings />} />
                        {/* The page merged into /upcoming (9c4e7b21f806): one
                            queue, the mobility element flagged per set. The
                            redirect stays for bookmarks. */}
                        <Route
                            path="/mobility"
                            element={<Navigate to="/upcoming" replace />}
                        />
                        {/* Plan 0028 moved these. The redirects stay for
                            bookmarks and home-screen shortcuts. */}
                        <Route path="/body-composition" element={<Navigate to="/progress/body" replace />} />
                        <Route path="/progression" element={<Navigate to="/progress/exercises" replace />} />
                        <Route path="/progression/:exercise" element={<ProgressionRedirect />} />
                        <Route path="/exercises" element={<Navigate to="/library/movements" replace />} />
                        <Route path="/watch" element={<Navigate to="/settings#watch" replace />} />
                        {/* The Preset tab became the library (plan 0022). */}
                        <Route path="/presets" element={<Navigate to="/library/blocks" replace />} />
                    </Routes>
                    </ErrorBoundary>
                    <InstallPrompt />
                    <AndroidAppPrompt />
                    <SaveFailedNotice />
                </div>
            </BrowserRouter>
        </PersistQueryClientProvider>
    );
}

export default App;
