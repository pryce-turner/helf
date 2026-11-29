package app.helf.sync;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;

import androidx.core.content.ContextCompat;

import java.text.DateFormat;
import java.util.ArrayDeque;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The app's one scale auto-sync (plan 0029): when the BF720 wakes, drain it.
 *
 * The scale sleeps until someone weighs in, so there is nothing to poll.
 * Instead this holds a pending {@code connectGatt(autoConnect=true)} to the
 * scale's address: the Bluetooth controller completes it by itself when the
 * scale next advertises, the process is woken for the callback, and the drain
 * runs ({@link ScaleSync}) before the link is closed and the request is
 * armed again. {@link WatchSyncService} keeps the process alive; this class
 * owns what it does with it.
 *
 * State (on, the scale's address, the consent code, the last result) lives in
 * SharedPreferences so a restarted service picks up where it was. Readings
 * the scale has handed over but Helf has not yet accepted wait there too.
 * Not wired to {@link SyncEngine}: the watch and the scale are separate
 * devices with separate connections, and either can be on without the other.
 */
public final class ScaleEngine {
    public interface Listener {
        void onChange();
    }

    private static final String PREFS = "helf.scalesync";
    private static final int LOG_LINES = 30;
    /**
     * A pending connect is recycled this often, in case Android dropped it
     * silently (a Bluetooth restart does): arming again is free.
     */
    private static final long REARM_MS = 60 * 60_000L;
    /** After a drain, so the scale can finish advertising without being drained twice. */
    private static final long COOLDOWN_MS = 30_000L;
    private static final long BACKOFF_MIN_MS = 15_000L;
    private static final long BACKOFF_MAX_MS = 10 * 60_000L;
    private static final long DIRECT_CONNECT_MS = 15_000L;
    private static final long WAKE_LOCK_MAX_MS = 10 * 60_000L;
    private static ScaleEngine instance;

    public static synchronized ScaleEngine get(Context context) {
        if (instance == null) instance = new ScaleEngine(context.getApplicationContext());
        return instance;
    }

    private final Context context;
    private final SharedPreferences prefs;
    private final PowerManager.WakeLock wakeLock;
    private final CopyOnWriteArraySet<Listener> listeners = new CopyOnWriteArraySet<>();
    private final Object lock = new Object();
    private final ArrayDeque<JSONObject> log = new ArrayDeque<>();

    private Thread loop;
    private long generation;
    private volatile ScaleGattLink linkInFlight;
    /** "off", "waiting" (connect pending), "syncing" (a drain is running) or "retrying". */
    private volatile String status = "off";
    private boolean busy;

    private ScaleEngine(Context context) {
        this.context = context;
        this.prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "helf:scale-sync");
        wakeLock.setReferenceCounted(false);
    }

    // ------------------------------------------------------------ config

    public boolean isEnabled() {
        return prefs.getBoolean("enabled", false);
    }

    public String address() {
        return prefs.getString("address", null);
    }

    public String deviceName() {
        return prefs.getString("name", null);
    }

    public boolean isPaired() {
        return address() != null;
    }

    private int consentCode() {
        return prefs.getInt("consentCode", -1);
    }

    private String baseUrl() {
        return prefs.getString("baseUrl", null);
    }

    /** Where to upload and P01's consent code: handed over by the page, which has them. */
    public void configure(String baseUrl, int consentCode) {
        prefs.edit().putString("baseUrl", baseUrl).putInt("consentCode", consentCode).apply();
        notifyChange();
    }

    public void pair(String address, String name) {
        prefs.edit().putString("address", address).putString("name", name).apply();
        log("Paired with " + (name == null ? address : name) + ".", SyncEngine.MUTED);
        notifyChange();
    }

    public void forget() {
        setEnabled(false);
        prefs.edit().remove("address").remove("name").remove("pending").apply();
        log("Forgot the scale.", SyncEngine.MUTED);
        notifyChange();
    }

    public void setEnabled(boolean on) {
        prefs.edit().putBoolean("enabled", on).apply();
        if (!on) disarm();
        notifyChange();
    }

    // --------------------------------------------------------------- log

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
        notifyChange();
    }

    // ------------------------------------------------------------- state

    public void addListener(Listener l) {
        listeners.add(l);
    }

    public void removeListener(Listener l) {
        listeners.remove(l);
    }

    private void notifyChange() {
        for (Listener l : listeners) {
            try {
                l.onChange();
            } catch (RuntimeException ignored) {
                // A listener's failure is not the sync's.
            }
        }
    }

    /** What the page shows: {@code ScaleNativeState} in scaleSync.ts. */
    public JSONObject state() {
        JSONObject s = new JSONObject();
        try {
            s.put("enabled", isEnabled());
            s.put("paired", isPaired());
            s.put("deviceName", deviceName() == null ? JSONObject.NULL : deviceName());
            s.put("status", isEnabled() ? status : "off");
            long at = prefs.getLong("lastSyncAt", 0);
            s.put("lastSyncAt", at > 0 ? at : JSONObject.NULL);
            s.put("lastResult", prefs.getString("lastResult", null) == null ? JSONObject.NULL : prefs.getString("lastResult", null));
            s.put("lastSummary", prefs.getString("lastSummary", null) == null ? JSONObject.NULL : prefs.getString("lastSummary", null));
            s.put("lastError", prefs.getString("lastError", null) == null ? JSONObject.NULL : prefs.getString("lastError", null));
            s.put("pendingReadings", pending().size());
            JSONArray lines = new JSONArray();
            synchronized (lock) {
                for (JSONObject l : log) lines.put(l);
            }
            s.put("log", lines);
        } catch (JSONException ignored) {
            // put() with these types does not throw.
        }
        return s;
    }

    /** The notification's line about the scale. */
    public String notificationText() {
        long at = prefs.getLong("lastSyncAt", 0);
        String last = at > 0
                ? "last weigh-in read " + DateFormat.getTimeInstance(DateFormat.SHORT).format(new Date(at))
                : "no weigh-in read yet";
        if ("syncing".equals(status)) return "Scale: reading it now";
        return "Scale: waiting for a weigh-in, " + last;
    }

    private Set<String> pending() {
        return new LinkedHashSet<>(prefs.getStringSet("pending", new HashSet<>()));
    }

    private final ScaleSync.Store store = new ScaleSync.Store() {
        @Override
        public Set<String> loadPending() {
            return pending();
        }

        @Override
        public void savePending(Set<String> readingsJson) {
            prefs.edit().putStringSet("pending", new HashSet<>(readingsJson)).apply();
        }
    };

    private void record(ScaleSync.Outcome o) {
        SharedPreferences.Editor e = prefs.edit()
                .putString("lastResult", o.kind)
                .putString("lastSummary", o.describe());
        if ("synced".equals(o.kind)) e.putLong("lastSyncAt", o.at).remove("lastError");
        else e.putString("lastError", o.message);
        e.apply();
        log(o.describe(), "synced".equals(o.kind) ? SyncEngine.SUCCESS
                : "unreachable".equals(o.kind) ? SyncEngine.SECONDARY : SyncEngine.ERROR);
    }

    // ---------------------------------------------------------- arming

    /**
     * Make sure the pending connect is in place (idempotent). Called whenever
     * the service starts, which is how it comes back after Android kills the
     * process.
     */
    public void ensureArmed() {
        synchronized (lock) {
            if (!isEnabled() || (loop != null && loop.isAlive())) return;
            if (!isPaired() || consentCode() < 0 || baseUrl() == null) {
                log("Scale auto-sync is on but not set up: pair the scale and enter its code in Settings.", SyncEngine.WARNING);
                return;
            }
            final long mine = ++generation;
            loop = new Thread(() -> armLoop(mine), "helf-scale-sync");
            loop.setDaemon(true);
            loop.start();
        }
    }

    /** Cancel the pending connect and stop the loop. */
    public void disarm() {
        Thread t;
        synchronized (lock) {
            generation++;
            t = loop;
            loop = null;
        }
        ScaleGattLink link = linkInFlight;
        if (link != null) link.close();
        if (t != null) t.interrupt();
        status = "off";
        notifyChange();
    }

    private boolean current(long mine) {
        synchronized (lock) {
            return generation == mine && isEnabled();
        }
    }

    private void armLoop(long mine) {
        long backoff = BACKOFF_MIN_MS;
        try {
            while (current(mine)) {
                ScaleGattLink link = null;
                try {
                    if (!hasBluetooth()) {
                        throw new ScaleSync.Unreachable("Helf is not allowed to use Bluetooth. Open Helf and pair the scale to grant it.");
                    }
                    setStatus("waiting");
                    link = ScaleGattLink.open(context, address(), true);
                    linkInFlight = link;
                    if (!link.awaitConnected(REARM_MS)) {
                        // Timed out (recycle the request) or closed by disarm.
                        continue;
                    }
                    wakeLock.acquire(WAKE_LOCK_MAX_MS);
                    setStatus("syncing");
                    log("The scale woke: reading it.", SyncEngine.MUTED);
                    record(runDrain(link));
                    backoff = BACKOFF_MIN_MS;
                    Thread.sleep(COOLDOWN_MS);
                } catch (ScaleSync.Unreachable | ScaleSync.ScaleException e) {
                    log(e.getMessage(), SyncEngine.WARNING);
                    setStatus("retrying");
                    Thread.sleep(backoff);
                    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
                } catch (RuntimeException e) {
                    record(new ScaleSync.Outcome("error", System.currentTimeMillis(), String.valueOf(e.getMessage()), 0, 0, 0));
                    setStatus("retrying");
                    Thread.sleep(backoff);
                    backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
                } finally {
                    linkInFlight = null;
                    if (link != null) link.close();
                    if (wakeLock.isHeld()) wakeLock.release();
                }
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        if (current(mine)) setStatus("off");
    }

    private void setStatus(String s) {
        status = s;
        notifyChange();
    }

    /** Discover, then drain and upload over a link that is already connected. */
    private ScaleSync.Outcome runDrain(ScaleGattLink link) throws InterruptedException {
        try {
            link.discover();
            return ScaleSync.sync(link, consentCode(), new HelfServer(baseUrl()), store,
                    System::currentTimeMillis, message -> log(message, SyncEngine.MUTED));
        } catch (ScaleSync.ScaleException e) {
            return new ScaleSync.Outcome("error", System.currentTimeMillis(), e.getMessage(), 0, 0, 0);
        }
    }

    // ----------------------------------------------------------- now

    public interface Done {
        void onDone(JSONObject outcome);
    }

    /**
     * Read the scale now, over a direct connection (it must be awake: step on
     * it first). Pauses the pending connect for the length of the read, since
     * two connections to one scale confuse the stack. False if a read is
     * already running.
     */
    public boolean syncNow(Done done) {
        synchronized (lock) {
            if (busy || "syncing".equals(status)) return false;
            busy = true;
        }
        Thread t = new Thread(() -> {
            JSONObject json = null;
            boolean wasEnabled = isEnabled();
            Thread previous;
            synchronized (lock) {
                generation++;
                previous = loop;
                loop = null;
            }
            ScaleGattLink pendingLink = linkInFlight;
            if (pendingLink != null) pendingLink.close();
            if (previous != null) {
                previous.interrupt();
                try {
                    previous.join(3_000);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            try {
                ScaleSync.Outcome o = directRead();
                record(o);
                json = outcomeJson(o);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                if (wakeLock.isHeld()) wakeLock.release();
                synchronized (lock) {
                    busy = false;
                }
                if (wasEnabled) ensureArmed();
                else setStatus("off");
                done.onDone(json);
            }
        }, "helf-scale-now");
        t.setDaemon(true);
        t.start();
        return true;
    }

    private ScaleSync.Outcome directRead() throws InterruptedException {
        long now = System.currentTimeMillis();
        if (!isPaired() || consentCode() < 0 || baseUrl() == null) {
            return new ScaleSync.Outcome("unpaired", now, "No scale paired with this phone yet. Pair it in Settings.", 0, 0, 0);
        }
        if (!hasBluetooth()) {
            return new ScaleSync.Outcome("error", now, "Helf is not allowed to use Bluetooth. Pair the scale to grant it.", 0, 0, 0);
        }
        ScaleGattLink link = null;
        try {
            wakeLock.acquire(WAKE_LOCK_MAX_MS);
            setStatus("syncing");
            link = ScaleGattLink.open(context, address(), false);
            if (!link.awaitConnected(DIRECT_CONNECT_MS)) {
                return new ScaleSync.Outcome("unreachable", System.currentTimeMillis(),
                        "The scale did not answer. Step on it to wake it and try again.", 0, 0, 0);
            }
            return runDrain(link);
        } catch (ScaleSync.Unreachable e) {
            return new ScaleSync.Outcome("unreachable", System.currentTimeMillis(), e.getMessage(), 0, 0, 0);
        } finally {
            if (link != null) link.close();
        }
    }

    private static JSONObject outcomeJson(ScaleSync.Outcome o) {
        JSONObject j = new JSONObject();
        try {
            j.put("kind", o.kind);
            j.put("at", o.at);
            j.put("summary", o.describe());
            j.put("readings", o.readings);
            j.put("imported", o.imported);
            j.put("skipped", o.skipped);
            if (o.message != null) j.put("message", o.message);
        } catch (JSONException ignored) {
            // put() with these types does not throw.
        }
        return j;
    }

    private boolean hasBluetooth() {
        return Build.VERSION.SDK_INT < 31
                || ContextCompat.checkSelfPermission(context, Manifest.permission.BLUETOOTH_CONNECT)
                        == PackageManager.PERMISSION_GRANTED;
    }
}
