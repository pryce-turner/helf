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

import java.util.TimeZone;

import androidx.core.app.NotificationCompat;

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
 */
public class WatchSyncService extends Service {
    public static final String ACTION_START = "app.helf.sync.START";
    public static final String ACTION_POLL = "app.helf.sync.POLL";
    public static final String ACTION_STOP = "app.helf.sync.STOP";

    private static final int NOTIFICATION_ID = 2025;
    /** The same channel phase 3 created, so the user's settings for it carry over. */
    private static final String CHANNEL_ID = "helf-watch-sync";
    /** A poll that has not finished in this long has hung; let the CPU sleep regardless. */
    private static final long WAKE_LOCK_MAX_MS = 30 * 60_000L;

    private PowerManager.WakeLock wakeLock;
    private SyncEngine engine;
    private final SyncEngine.Listener onChange = progressOnly -> {
        if (!progressOnly) updateNotification();
    };

    /** {@code resume}: polling was already on (the app is reopening); poll only if in the window. */
    public static void start(Context context, boolean resume) {
        Intent i = new Intent(context, WatchSyncService.class).setAction(resume ? ACTION_POLL : ACTION_START);
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(i);
        else context.startService(i);
    }

    public static void stop(Context context) {
        SyncEngine.get(context).setPolling(false);
        SyncEngine.get(context).setNextPollAt(0);
        cancelAlarm(context);
        context.stopService(new Intent(context, WatchSyncService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        engine = SyncEngine.get(this);
        engine.addListener(onChange);
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "helf:watch-sync");
        wakeLock.setReferenceCounted(false);
    }

    @Override
    public void onDestroy() {
        engine.removeListener(onChange);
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
            stop(this);
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!engine.isPolling()) {
            // A stale alarm, or a restart after polling was switched off.
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_START.equals(action)) {
            PollWindow w = engine.window();
            engine.log("Polling every " + engine.intervalMin() + " min, in the background"
                    + (w.always() ? "." : ", from " + hour(w.startHour) + " to " + hour(w.endHour) + "."),
                    SyncEngine.MUTED);
            // Turning sync on always polls once, whatever the hour.
            pollNow();
            return START_STICKY;
        }
        // POLL, or null (Android restarted the service): poll if in the window.
        if (engine.window().contains(System.currentTimeMillis(), TimeZone.getDefault())) {
            pollNow();
        } else {
            scheduleNext();
        }
        return START_STICKY;
    }

    private void pollNow() {
        wakeLock.acquire(WAKE_LOCK_MAX_MS);
        boolean started = engine.poll(outcome -> {
            scheduleNext();
            if (wakeLock.isHeld()) wakeLock.release();
        });
        if (!started) {
            // A Sync now or an app install has the watch; try again next interval.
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
        // The window is wall-clock hours; the alarm counts elapsed time, which
        // keeps running in sleep. A clock change in between moves it at most
        // one poll's worth, and the POLL handler re-checks the window.
        long now = System.currentTimeMillis();
        long target = engine.window().nextPollAt(now, engine.intervalMin(), TimeZone.getDefault());
        engine.setNextPollAt(target);
        long at = SystemClock.elapsedRealtime() + (target - now);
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

    private static String hour(int h) {
        java.util.Calendar c = java.util.Calendar.getInstance();
        c.set(java.util.Calendar.HOUR_OF_DAY, h);
        c.set(java.util.Calendar.MINUTE, 0);
        return java.text.DateFormat.getTimeInstance(java.text.DateFormat.SHORT).format(c.getTime());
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
        String text = engine.isRunning() ? "Syncing now…" : engine.notificationText();
        return new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(R.drawable.ic_stat_watch_sync)
                .setContentTitle("Syncing your watch")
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
        if (!engine.isPolling()) return;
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
