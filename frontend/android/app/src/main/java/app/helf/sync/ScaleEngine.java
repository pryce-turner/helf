package app.helf.sync;

import android.Manifest;
import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.PowerManager;

import androidx.core.content.ContextCompat;

import java.text.DateFormat;
import java.util.ArrayDeque;
import java.util.Calendar;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.CopyOnWriteArraySet;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The app's one scale auto-sync (plan 0029 §9): drain the BF720 once a day, at noon.
 *
 * The first version held a pending {@code connectGatt(autoConnect=true)} to
 * the scale all the time and re-armed it 30 s after every drain. In use that
 * kept the scale awake and connected, so it was replaced: an exact
 * AlarmManager alarm (wall clock, so it survives Doze and DST) starts
 * {@link WatchSyncService} at 12:00, which makes one direct connect, drains
 * ({@link ScaleSync}), closes the link and schedules the next noon. A scale
 * that does not answer is left alone until the next day; it keeps up to 30
 * readings, so nothing is lost by waiting.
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
    /** The daily read, in the phone's local time. */
    public static final int READ_HOUR = 12;
    /** Alarm request code; the watch's poll alarm is 1, the notification's Stop 2. */
    private static final int ALARM_REQUEST = 3;
    private static final long DIRECT_CONNECT_MS = 15_000L;
    /** The noon read: one direct connect, a little longer than a tap's, then give up until tomorrow. */
    private static final long SCHEDULED_CONNECT_MS = 30_000L;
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

    private volatile ScaleGattLink linkInFlight;
    /** "off", "waiting" (the noon alarm is set) or "syncing" (a read is running). */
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
            long next = prefs.getLong("nextReadAt", 0);
            s.put("nextReadAt", isEnabled() && next > 0 ? next : JSONObject.NULL);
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
        return "Scale: reads daily at noon, " + last;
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

    // -------------------------------------------------------- schedule

    /** The next {@link #READ_HOUR}:00 strictly after {@code nowMs}, in {@code tz}. */
    public static long nextReadAt(long nowMs, TimeZone tz) {
        Calendar c = Calendar.getInstance(tz);
        c.setTimeInMillis(nowMs);
        c.set(Calendar.HOUR_OF_DAY, READ_HOUR);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        if (c.getTimeInMillis() <= nowMs) {
            c.add(Calendar.DAY_OF_YEAR, 1);
            // Re-pin the hour: adding a day across a DST change keeps the wall time, but be explicit.
            c.set(Calendar.HOUR_OF_DAY, READ_HOUR);
        }
        return c.getTimeInMillis();
    }

    /**
     * An alarm that is still pending is left alone, even up to an hour past
     * its time: the watch's hourly probe also starts the service, and must not
     * push a noon alarm that is about to be delivered (or delivered late) to
     * tomorrow.
     */
    private static final long LATE_ALARM_GRACE_MS = 60 * 60_000L;

    /**
     * Make sure the noon alarm is set. Called whenever the service starts,
     * which is how it comes back after Android kills the process or Helf is
     * reopened after a reboot (which clears alarms). Leaves a pending alarm
     * alone.
     */
    public void ensureArmed() {
        schedule(false);
    }

    /** {@code force}: a read just ran (or was skipped), so set the next noon regardless. */
    private void schedule(boolean force) {
        if (!isEnabled()) return;
        if (!isPaired() || consentCode() < 0 || baseUrl() == null) {
            log("Scale auto-sync is on but not set up: pair the scale and enter its code in Settings.", SyncEngine.WARNING);
            return;
        }
        long now = System.currentTimeMillis();
        long set = prefs.getLong("nextReadAt", 0);
        boolean pending = alarmIntent(context, PendingIntent.FLAG_NO_CREATE) != null;
        if (!force && pending && set > now - LATE_ALARM_GRACE_MS) {
            if (!"syncing".equals(status)) setStatus("waiting");
            return;
        }
        long at = nextReadAt(now, TimeZone.getDefault());
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = alarmIntent(context, PendingIntent.FLAG_UPDATE_CURRENT);
        // Exact when Android allows it, as the watch's poll does; otherwise
        // inexact but still allowed to fire in Doze.
        if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        } else if (Build.VERSION.SDK_INT >= 23) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi);
        } else {
            am.setExact(AlarmManager.RTC_WAKEUP, at, pi);
        }
        prefs.edit().putLong("nextReadAt", at).apply();
        if (!"syncing".equals(status)) setStatus("waiting");
    }

    /** Cancel the noon alarm and any read in flight. */
    public void disarm() {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pi = alarmIntent(context, PendingIntent.FLAG_UPDATE_CURRENT);
        am.cancel(pi);
        // Drop the token too, so ensureArmed's "still pending" check sees it gone.
        pi.cancel();
        prefs.edit().remove("nextReadAt").apply();
        ScaleGattLink link = linkInFlight;
        if (link != null) link.close();
        status = "off";
        notifyChange();
    }

    /** {@code mode}: FLAG_UPDATE_CURRENT to create, FLAG_NO_CREATE to look up (null if none). */
    private static PendingIntent alarmIntent(Context context, int mode) {
        Intent i = new Intent(context, WatchSyncService.class).setAction(WatchSyncService.ACTION_SCALE_READ);
        int flags = mode | PendingIntent.FLAG_IMMUTABLE;
        return Build.VERSION.SDK_INT >= 26
                ? PendingIntent.getForegroundService(context, ALARM_REQUEST, i, flags)
                : PendingIntent.getService(context, ALARM_REQUEST, i, flags);
    }

    /**
     * The noon alarm fired: read the scale once over a direct connection, then
     * set tomorrow's alarm. Skipped (but rescheduled) if a read is running.
     */
    public void readScheduled() {
        if (!isEnabled()) return;
        // Taken before the thread starts, so the CPU cannot sleep in between.
        wakeLock.acquire(WAKE_LOCK_MAX_MS);
        boolean started = read(true, outcome -> schedule(true));
        if (!started) {
            if (wakeLock.isHeld()) wakeLock.release();
            schedule(true);
        }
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
     * it first). False if a read is already running.
     */
    public boolean syncNow(Done done) {
        return read(false, done);
    }

    private boolean read(boolean scheduled, Done done) {
        synchronized (lock) {
            if (busy) return false;
            busy = true;
        }
        Thread t = new Thread(() -> {
            JSONObject json = null;
            try {
                ScaleSync.Outcome o = directRead(scheduled);
                record(o);
                json = outcomeJson(o);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } finally {
                if (wakeLock.isHeld()) wakeLock.release();
                synchronized (lock) {
                    busy = false;
                }
                setStatus(isEnabled() ? "waiting" : "off");
                done.onDone(json);
            }
        }, scheduled ? "helf-scale-noon" : "helf-scale-now");
        t.setDaemon(true);
        t.start();
        return true;
    }

    private ScaleSync.Outcome directRead(boolean scheduled) throws InterruptedException {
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
            if (scheduled) log("Noon: reading the scale.", SyncEngine.MUTED);
            link = ScaleGattLink.open(context, address(), false);
            linkInFlight = link;
            if (!link.awaitConnected(scheduled ? SCHEDULED_CONNECT_MS : DIRECT_CONNECT_MS)) {
                return new ScaleSync.Outcome("unreachable", System.currentTimeMillis(), scheduled
                        ? "The scale did not answer at noon. Trying again tomorrow."
                        : "The scale did not answer. Step on it to wake it and try again.", 0, 0, 0);
            }
            return runDrain(link);
        } catch (ScaleSync.Unreachable e) {
            return new ScaleSync.Outcome("unreachable", System.currentTimeMillis(), e.getMessage(), 0, 0, 0);
        } finally {
            linkInFlight = null;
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
