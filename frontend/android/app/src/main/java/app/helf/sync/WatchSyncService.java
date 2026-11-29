package app.helf.sync;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;


import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import app.helf.MainActivity;
import app.helf.R;

/**
 * Polls the UNA Watch every N minutes with the screen off (plan 0025 §12).
 *
 * Phase 3 kept the poll loop in the WebView's JavaScript under a foreground
 * service, on the theory that Capacitor leaves WebView timers running when
 * the activity pauses. The first night proved otherwise: with the screen off
 * the page froze outright (no polls from 12:57 AM until the screen came on at
 * 10:36), and a sync in progress stopped mid-file and went on only while
 * someone held the screen awake. So the whole poll is native now:
 *
 * - **AlarmManager** wakes the phone for each poll. A Handler or a JS timer
 *   counts uptime, which stops while the CPU sleeps.
 * - **A partial wake lock** is held for the length of one poll only, so the
 *   CPU stays up for the Bluetooth transfer and the upload, and sleeps between.
 * - **The foreground service** keeps the process, shows the notification
 *   with its Stop button, and makes the app count as in use, so the alarm may
 *   start work.
 *
 * The page is not involved at all; when it is open it just watches
 * {@link SyncEngine}'s state through the plugin.
 *
 * It is also the scale auto-sync's service (plan 0029): {@link ScaleEngine}
 * sets a daily noon alarm that lands here as {@link #ACTION_SCALE_READ}.
 * The service runs while either the watch poll or the scale sync is on, and
 * stops when neither is; the notification says what each is doing.
 */
public class WatchSyncService extends Service {
    public static final String ACTION_START = "app.helf.sync.START";
    public static final String ACTION_POLL = "app.helf.sync.POLL";
    public static final String ACTION_STOP = "app.helf.sync.STOP";
    /** Scale auto-sync was switched on, or the app reopened: set its noon alarm. */
    public static final String ACTION_SCALE = "app.helf.sync.SCALE";
    /** The scale's noon alarm fired: read it once. */
    public static final String ACTION_SCALE_READ = "app.helf.sync.SCALE_READ";

    private static final int NOTIFICATION_ID = 2025;
    /** The same channel phase 3 created, so the user's settings for it carry over. */
    private static final String CHANNEL_ID = "helf-watch-sync";
    /** A poll that has not finished in this long has hung; let the CPU sleep regardless. */
    private static final long WAKE_LOCK_MAX_MS = 30 * 60_000L;

    private PowerManager.WakeLock wakeLock;
    private SyncEngine engine;
    private ScaleEngine scale;
    private final SyncEngine.Listener onChange = progressOnly -> {
        if (!progressOnly) updateNotification();
    };
    private final ScaleEngine.Listener onScaleChange = this::updateNotification;

    /** {@code resume}: polling was already on (the app is reopening); carry on in the current mode. */
    public static void start(Context context, boolean resume) {
        Intent i = new Intent(context, WatchSyncService.class).setAction(resume ? ACTION_POLL : ACTION_START);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i);
        else context.startService(i);
    }

    /** Start (or refresh) the service for the scale auto-sync. */
    public static void startForScale(Context context) {
        Intent i = new Intent(context, WatchSyncService.class).setAction(ACTION_SCALE);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i);
        else context.startService(i);
    }

    /** Stops the watch poll; the service itself stays while the scale sync needs it. */
    public static void stop(Context context) {
        SyncEngine.get(context).setPolling(false);
        SyncEngine.get(context).setNextPollAt(0);
        cancelAlarm(context);
        stopIfIdle(context);
    }

    /** Called after either sync is switched off: stop the service if neither is on. */
    public static void stopIfIdle(Context context) {
        if (SyncEngine.get(context).isPolling() || ScaleEngine.get(context).isEnabled()) {
            // Still wanted: let it refresh its notification.
            try {
                startForScale(context);
            } catch (RuntimeException ignored) {
                // Cannot start from the background; the notification catches up on the next change.
            }
            return;
        }
        context.stopService(new Intent(context, WatchSyncService.class));
    }

    private boolean wanted() {
        return engine.isPolling() || scale.isEnabled();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        engine = SyncEngine.get(this);
        engine.addListener(onChange);
        scale = ScaleEngine.get(this);
        scale.addListener(onScaleChange);
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "helf:watch-sync");
        wakeLock.setReferenceCounted(false);
    }

    @Override
    public void onDestroy() {
        engine.removeListener(onChange);
        scale.removeListener(onScaleChange);
        if (wakeLock.isHeld()) wakeLock.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        // Whatever started us, Android wants startForeground promptly.
        try {
            goForeground();
        } catch (RuntimeException e) {
            // Android 12+ refuses a foreground start from the background in
            // some cases (e.g. a restart after the process was killed). Say so
            // and stop; opening Helf starts polling again.
            engine.log("Background sync could not restart: " + e.getMessage() + ". Open Helf to resume.",
                    SyncEngine.WARNING);
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_STOP.equals(action)) {
            engine.log("Stopped from the notification.", SyncEngine.MUTED);
            // Stop means stop everything this service does.
            if (scale.isEnabled()) scale.log("Stopped from the notification.", SyncEngine.MUTED);
            scale.setEnabled(false);
            stop(this);
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!wanted()) {
            // A stale alarm, or a restart after everything was switched off.
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_SCALE_READ.equals(action)) {
            // Reads, then sets tomorrow's alarm. The watch keeps its own alarm.
            scale.readScheduled();
            updateNotification();
            return START_STICKY;
        }
        // Whatever woke us, the scale's noon alarm has to be set (a restart
        // after Android killed the process lands here too).
        scale.ensureArmed();
        if (ACTION_SCALE.equals(action) || !engine.isPolling()) {
            // A scale start or refresh, or only the scale is on: no watch poll.
            updateNotification();
            return START_STICKY;
        }
        if (ACTION_START.equals(action)) {
            engine.log("Background sync on: checking the watch hourly for sleep, then syncing every "
                    + engine.intervalMin() + " min while it records.", SyncEngine.MUTED);
            // Turning sync on always syncs once, which also says whether the
            // watch is recording right now.
            pollNow();
            return START_STICKY;
        }
        // POLL, or null (Android restarted the service): sync while the watch
        // records sleep, otherwise just look for the marker.
        if (engine.isSleeping()) pollNow();
        else probeNow();
        return START_STICKY;
    }

    private void pollNow() {
        wakeLock.acquire(WAKE_LOCK_MAX_MS);
        boolean started = engine.poll(outcome -> {
            // Only a sync that listed the watch can say sleep ended; one that
            // could not reach it keeps the current mode. When the marker is
            // gone, this sync already fetched the last chunk (the watch
            // closes it before removing the marker).
            JSONObject report = outcome == null ? null : outcome.optJSONObject("report");
            if (report != null) engine.setSleeping(report.optBoolean("watchRecording"));
            scheduleNext();
            if (wakeLock.isHeld()) wakeLock.release();
        });
        if (!started) {
            // A Sync now or an app install has the watch; try again next interval.
            scheduleNext();
            if (wakeLock.isHeld()) wakeLock.release();
        }
    }

    private void probeNow() {
        wakeLock.acquire(WAKE_LOCK_MAX_MS);
        boolean started = engine.probe(recording -> {
            if (Boolean.TRUE.equals(recording)) {
                // Sleep started: sync now (the idle lead-in chunk is already
                // closed), and every interval from here. The wake lock stays
                // held across the hand-off; pollNow releases it.
                engine.setSleeping(true);
                new android.os.Handler(android.os.Looper.getMainLooper()).post(this::pollNow);
            } else {
                scheduleNext();
                if (wakeLock.isHeld()) wakeLock.release();
            }
        });
        if (!started) {
            scheduleNext();
            if (wakeLock.isHeld()) wakeLock.release();
        }
    }

    private static PendingIntent alarmIntent(Context context) {
        Intent i = new Intent(context, WatchSyncService.class).setAction(ACTION_POLL);
        return PendingIntent.getService(context, 1, i,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void scheduleNext() {
        if (!engine.isPolling()) return;
        AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
        long delayMs = (engine.isSleeping() ? engine.intervalMin() : SyncEngine.PROBE_MIN) * 60_000L;
        engine.setNextPollAt(System.currentTimeMillis() + delayMs);
        long at = SystemClock.elapsedRealtime() + delayMs;
        PendingIntent pi = alarmIntent(this);
        // Exact when Android allows it; otherwise inexact but still allowed to
        // fire in Doze. The phone that syncs sits on its charger, where Doze
        // does not apply and the inexact alarm lands close to on time.
        if (Build.VERSION.SDK_INT >= 31 && !am.canScheduleExactAlarms()) {
            am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi);
        } else if (Build.VERSION.SDK_INT >= 23) {
            am.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi);
        } else {
            am.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, at, pi);
        }
    }

    private static void cancelAlarm(Context context) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        am.cancel(alarmIntent(context));
    }

    // ------------------------------------------------------- notification

    private Notification buildNotification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26 && nm.getNotificationChannel(CHANNEL_ID) == null) {
            // Low: no sound or pop-up, just the icon, on a phone on the nightstand.
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Watch sync", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while Helf syncs the UNA Watch in the background");
            nm.createNotificationChannel(ch);
        }
        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 2,
                new Intent(this, WatchSyncService.class).setAction(ACTION_STOP),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String text;
        String title;
        if (engine.isPolling()) {
            title = engine.notificationTitle();
            text = engine.isRunning() ? "Syncing now…" : engine.notificationText();
            if (scale.isEnabled()) text += ". " + scale.notificationText();
        } else {
            title = "Waiting for the scale";
            text = scale.notificationText();
        }
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_watch_sync)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(open)
                .setOngoing(true)
                .setSilent(true)
                .setOnlyAlertOnce(true)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .addAction(0, "Stop", stop)
                .build();
    }

    private void goForeground() {
        Notification n = buildNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
        } else {
            startForeground(NOTIFICATION_ID, n);
        }
    }

    private void updateNotification() {
        if (!wanted()) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        try {
            nm.notify(NOTIFICATION_ID, buildNotification());
        } catch (SecurityException ignored) {
            // Notifications refused: the service runs without a visible one.
        }
    }

    @SuppressWarnings("deprecation")
    private void stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
    }
}
