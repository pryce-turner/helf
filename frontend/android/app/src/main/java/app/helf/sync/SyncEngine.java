package app.helf.sync;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

import androidx.core.content.ContextCompat;

import java.text.DateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The app's one watch sync, in native code (plan 0025 §12).
 *
 * Owns what the JS runner used to: whether this phone polls, how often, the
 * log, the last outcome, the progress of a poll in flight. Polls run on one
 * worker thread, so two can never overlap. {@link WatchSyncService} decides
 * when to poll; the {@code HelfWatchSync} plugin reports this state to the
 * page whenever the page is alive to hear it.
 *
 * Configuration (on, interval, watch address, server) lives in
 * SharedPreferences so a service restarted by Android picks up where it was.
 */
public final class SyncEngine {
    public interface Listener {
        /** {@code progressOnly}: just a byte count moved; listeners may throttle these. */
        void onChange(boolean progressOnly);
    }

    private static final String PREFS = "helf.watchsync";
    private static final int LOG_LINES = 40;
    private static SyncEngine instance;

    public static synchronized SyncEngine get(Context context) {
        if (instance == null) instance = new SyncEngine(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final SharedPreferences prefs;
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "helf-watch-sync");
        t.setDaemon(true);
        return t;
    });
    private final CopyOnWriteArraySet<Listener> listeners = new CopyOnWriteArraySet<>();

    private final Object lock = new Object();
    private boolean running;
    private int holds;
    /** A page that held and then crashed or reloaded never releases; holds lapse at this time. */
    private long holdsLapseAt;
    private static final long HOLD_MAX_MS = 10 * 60_000L;
    private final ArrayDeque<JSONObject> log = new ArrayDeque<>();
    private JSONObject progress;
    private JSONObject lastOutcome;

    private SyncEngine(Context context) {
        this.context = context;
        this.prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String saved = prefs.getString("lastOutcome", null);
        if (saved != null) {
            try {
                lastOutcome = new JSONObject(saved);
            } catch (JSONException ignored) {
                // A corrupt record is just forgotten.
            }
        }
    }

    // ------------------------------------------------------------ config

    public boolean isPolling() {
        return prefs.getBoolean("polling", false);
    }

    public int intervalMin() {
        return prefs.getInt("intervalMin", 15);
    }

    public String deviceId() {
        return prefs.getString("deviceId", null);
    }

    public String baseUrl() {
        return prefs.getString("baseUrl", null);
    }

    public void configure(String deviceId, String baseUrl, int intervalMin) {
        prefs.edit()
                .putString("deviceId", deviceId)
                .putString("baseUrl", baseUrl)
                .putInt("intervalMin", intervalMin)
                .apply();
    }

    /** How often to look for sleep while the watch is not recording. */
    public static final int PROBE_MIN = 60;

    /**
     * Whether the watch was recording sleep at the last look: polls run every
     * interval while true, and an hourly probe looks for it while false.
     */
    public boolean isSleeping() {
        return prefs.getBoolean("sleeping", false);
    }

    public void setSleeping(boolean on) {
        if (on == isSleeping()) return;
        prefs.edit().putBoolean("sleeping", on).apply();
        log(on ? "The watch is recording sleep: syncing every " + intervalMin() + " min."
                : "Sleep recording ended: back to checking hourly.", MUTED);
    }

    private volatile long nextPollAt;

    /** When the service's alarm is set for (epoch ms), or 0 when none is. */
    public void setNextPollAt(long atMs) {
        nextPollAt = atMs;
        notifyChange(false);
    }

    public void setPolling(boolean on) {
        prefs.edit().putBoolean("polling", on).apply();
        notifyChange(false);
    }

    // --------------------------------------------------------------- log

    public static final String MUTED = "muted";
    public static final String SUCCESS = "success";
    public static final String WARNING = "warning";
    public static final String ERROR = "error";
    public static final String SECONDARY = "secondary";

    public void log(String text, String level) {
        JSONObject line = new JSONObject();
        try {
            line.put("at", System.currentTimeMillis());
            line.put("text", text);
            line.put("level", level);
        } catch (JSONException ignored) {
            return;
        }
        synchronized (lock) {
            log.addFirst(line);
            while (log.size() > LOG_LINES) log.removeLast();
        }
        notifyChange(false);
    }

    // ------------------------------------------------------------- state

    public void addListener(Listener l) {
        listeners.add(l);
    }

    public void removeListener(Listener l) {
        listeners.remove(l);
    }

    private void notifyChange(boolean progressOnly) {
        for (Listener l : listeners) {
            try {
                l.onChange(progressOnly);
            } catch (RuntimeException ignored) {
                // A listener's failure is not the sync's.
            }
        }
    }

    public boolean isRunning() {
        synchronized (lock) {
            return running;
        }
    }

    public JSONObject lastOutcome() {
        synchronized (lock) {
            return lastOutcome;
        }
    }

    /** Everything the page shows, as the JS runner's RunnerState. */
    public JSONObject state() {
        JSONObject s = new JSONObject();
        try {
            s.put("polling", isPolling());
            s.put("intervalMin", intervalMin());
            s.put("sleeping", isSleeping());
            s.put("nextPollAt", isPolling() && nextPollAt > 0 ? nextPollAt : JSONObject.NULL);
            synchronized (lock) {
                s.put("running", running);
                s.put("progress", progress == null ? JSONObject.NULL : progress);
                s.put("lastOutcome", lastOutcome == null ? JSONObject.NULL : lastOutcome);
                JSONArray lines = new JSONArray();
                for (JSONObject l : log) lines.put(l);
                s.put("log", lines);
            }
        } catch (JSONException ignored) {
            // put() with these types does not throw.
        }
        return s;
    }

    // ------------------------------------------------------------- holds

    /**
     * Keep polls off the watch, e.g. while the page installs an app over its
     * own connection: the watch has one connection slot. Returns once no poll
     * is running; a running poll stops between files. Pair with {@link #release}.
     */
    public void hold() throws InterruptedException {
        synchronized (lock) {
            holds++;
            holdsLapseAt = System.currentTimeMillis() + HOLD_MAX_MS;
            while (running) lock.wait();
        }
    }

    public void release() {
        synchronized (lock) {
            if (holds > 0) holds--;
        }
    }

    /** Under the lock. */
    private boolean heldNow() {
        if (holds > 0 && System.currentTimeMillis() > holdsLapseAt) holds = 0;
        return holds > 0;
    }

    // -------------------------------------------------------------- poll

    public interface Done {
        void onDone(JSONObject outcome);
    }

    /**
     * Run one poll on the worker thread. Returns false, and runs nothing, if
     * one is already running or a hold is in place. {@code done} is called on
     * the worker thread, with null when the poll was skipped at the last moment.
     */
    public boolean poll(Done done) {
        synchronized (lock) {
            if (running || heldNow()) return false;
            running = true;
        }
        worker.execute(() -> {
            JSONObject outcome = null;
            try {
                outcome = runPoll();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (RuntimeException e) {
                outcome = record(new WatchSync.Outcome("error", String.valueOf(e.getMessage()), null));
            } finally {
                synchronized (lock) {
                    running = false;
                    progress = null;
                    lock.notifyAll();
                }
                notifyChange(false);
                if (done != null) done.onDone(outcome);
            }
        });
        notifyChange(false);
        return true;
    }

    private JSONObject runPoll() throws InterruptedException {
        String deviceId = deviceId();
        String baseUrl = baseUrl();
        if (deviceId == null || baseUrl == null) {
            return record(WatchSync.unpaired("No watch paired with this phone yet. Tap Pair watch."));
        }
        if (!hasBluetooth()) {
            return record(new WatchSync.Outcome("error",
                    "Helf is not allowed to use Bluetooth. Open Helf and tap Pair watch to grant it.", null));
        }

        WatchSync.Listener listener = new WatchSync.Listener() {
            @Override
            public void log(String message) {
                SyncEngine.this.log(message, MUTED);
            }

            @Override
            public void progress(String phase, int done, int total, long bytesDone, long bytesTotal, String current) {
                JSONObject p = new JSONObject();
                try {
                    p.put("phase", phase);
                    p.put("done", done);
                    p.put("total", total);
                    p.put("bytesDone", bytesDone);
                    p.put("bytesTotal", bytesTotal);
                    if (current != null) p.put("current", current);
                } catch (JSONException ignored) {
                    return;
                }
                synchronized (lock) {
                    progress = p;
                }
                notifyChange(true);
            }
        };
        WatchSync.Cancel cancel = () -> {
            synchronized (lock) {
                return heldNow();
            }
        };

        WatchSync.Outcome o = WatchSync.pollOnce(
                () -> GattLink.open(context, deviceId), new HelfServer(baseUrl), listener, cancel);
        return record(o);
    }

    private JSONObject record(WatchSync.Outcome o) {
        JSONObject json = toJson(o);
        synchronized (lock) {
            lastOutcome = json;
        }
        prefs.edit().putString("lastOutcome", json.toString()).apply();
        log(o.describe(), levelOf(o.kind));
        if (o.report != null) {
            for (WatchSync.Skipped s : o.report.skipped) log("skipped " + s.path + ": " + s.reason, WARNING);
        }
        return json;
    }

    private static String levelOf(String kind) {
        switch (kind) {
            case "synced": return SUCCESS;
            case "unreachable": return SECONDARY;
            case "unpaired": return WARNING;
            default: return ERROR;
        }
    }

    private static JSONObject toJson(WatchSync.Outcome o) {
        JSONObject j = new JSONObject();
        try {
            j.put("kind", o.kind);
            j.put("at", o.at);
            j.put("summary", o.describe());
            if (o.message != null) j.put("message", o.message);
            if (o.report != null) {
                JSONObject r = new JSONObject();
                r.put("listed", o.report.listed);
                r.put("unchanged", o.report.unchanged);
                r.put("cancelled", o.report.cancelled);
                r.put("watchRecording", o.report.watchRecording);
                JSONArray fetched = new JSONArray();
                for (String f : o.report.fetched) fetched.put(f);
                r.put("fetched", fetched);
                JSONArray skipped = new JSONArray();
                for (WatchSync.Skipped s : o.report.skipped) {
                    skipped.put(new JSONObject().put("path", s.path).put("reason", s.reason));
                }
                r.put("skipped", skipped);
                j.put("report", r);
            }
        } catch (JSONException ignored) {
            // put() with these types does not throw.
        }
        return j;
    }

    /** The notification's title: which of the two modes the sync is in. */
    public String notificationTitle() {
        return isSleeping() ? "Syncing your sleep" : "Waiting for sleep";
    }

    /** "Last sync 2:10 AM: 3 files uploaded, …" and when the next look is. */
    public String notificationText() {
        DateFormat clock = DateFormat.getTimeInstance(DateFormat.SHORT);
        String next = nextPollAt > 0 ? (isSleeping() ? "Next sync " : "Next check ") + clock.format(new Date(nextPollAt)) : "";
        JSONObject o = lastOutcome();
        if (o == null) return next;
        String last = "Last sync " + clock.format(new Date(o.optLong("at"))) + ": " + o.optString("summary");
        return next.isEmpty() ? last : next + ". " + last;
    }

    /**
     * Probe on the worker thread: is the watch recording? Same rules as
     * {@link #poll}: false and nothing runs if busy or held. {@code done}
     * gets TRUE, FALSE, or null when the watch could not be asked.
     */
    public interface ProbeDone {
        void onDone(Boolean recording);
    }

    public boolean probe(ProbeDone done) {
        synchronized (lock) {
            if (running || heldNow()) return false;
            running = true;
        }
        worker.execute(() -> {
            Boolean recording = null;
            try {
                String deviceId = deviceId();
                if (deviceId != null && hasBluetooth()) {
                    recording = WatchSync.probe(() -> GattLink.open(context, deviceId));
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (RuntimeException ignored) {
                // Not yet: the next probe asks again.
            } finally {
                synchronized (lock) {
                    running = false;
                    lock.notifyAll();
                }
                notifyChange(false);
                done.onDone(recording);
            }
        });
        return true;
    }

    private boolean hasBluetooth() {
        return Build.VERSION.SDK_INT < 31
                || ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT)
                        == PackageManager.PERMISSION_GRANTED;
    }
}
