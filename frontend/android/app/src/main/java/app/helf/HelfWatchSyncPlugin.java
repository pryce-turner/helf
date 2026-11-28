package app.helf;

import android.Manifest;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONException;
import org.json.JSONObject;

import app.helf.sync.PollWindow;
import app.helf.sync.SyncEngine;
import app.helf.sync.WatchSyncService;

/**
 * The page's handle on the native watch sync (plan 0025 §12).
 *
 * Its presence is the feature check: {@code Capacitor.isPluginAvailable("HelfWatchSync")}
 * is true only in an APK that has the native sync, and the web code (which
 * comes from the server and may be newer than the APK) keeps the old JS path
 * otherwise.
 *
 * Methods: {@code start}, {@code stop}, {@code syncNow}, {@code getState},
 * {@code hold} / {@code release}. Event: {@code state}, the whole
 * {@link SyncEngine#state()}, on every change (byte progress at most 4 a second).
 */
@CapacitorPlugin(
        name = "HelfWatchSync",
        permissions = {@Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS})})
public class HelfWatchSyncPlugin extends Plugin {
    private static final long PROGRESS_EVERY_MS = 250;

    private SyncEngine engine;
    private long lastProgressAt;
    private final SyncEngine.Listener listener = progressOnly -> {
        long now = System.currentTimeMillis();
        if (progressOnly && now - lastProgressAt < PROGRESS_EVERY_MS) return;
        if (progressOnly) lastProgressAt = now;
        notifyListeners("state", js(engine.state()));
    };

    @Override
    public void load() {
        engine = SyncEngine.get(getContext());
        engine.addListener(listener);
    }

    @Override
    protected void handleOnDestroy() {
        engine.removeListener(listener);
        super.handleOnDestroy();
    }

    private static JSObject js(JSONObject o) {
        try {
            return new JSObject(o.toString());
        } catch (JSONException e) {
            return new JSObject();
        }
    }

    /** Saves where to sync from and to; every method that syncs takes these. */
    private boolean configure(PluginCall call) {
        String deviceId = call.getString("deviceId");
        String baseUrl = call.getString("baseUrl");
        if (deviceId == null || baseUrl == null) {
            call.reject("deviceId and baseUrl are required");
            return false;
        }
        PollWindow w = engine.window();
        engine.configure(deviceId, baseUrl, call.getInt("intervalMin", engine.intervalMin()),
                call.getInt("windowStartHour", w.startHour), call.getInt("windowEndHour", w.endHour));
        return true;
    }

    @PluginMethod
    public void getState(PluginCall call) {
        call.resolve(js(engine.state()));
    }

    /** Start background polling: {deviceId, baseUrl, intervalMin, windowStartHour, windowEndHour}. Idempotent. */
    @PluginMethod
    public void start(PluginCall call) {
        if (!configure(call)) return;
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterNotificationPermission");
            return;
        }
        startService(call);
    }

    @PermissionCallback
    private void afterNotificationPermission(PluginCall call) {
        // Refused is fine: the service runs, its notification is just hidden.
        startService(call);
    }

    private void startService(PluginCall call) {
        // Already on means the page is reopening after Android killed the
        // process (an app update does): the setting survived, the service and
        // its alarm did not. So always start it; the service only resumes.
        boolean resume = engine.isPolling();
        engine.setPolling(true);
        try {
            WatchSyncService.start(getContext(), resume);
        } catch (RuntimeException e) {
            if (!resume) engine.setPolling(false);
            call.reject("Could not start background sync: " + e.getMessage());
            return;
        }
        call.resolve(js(engine.state()));
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (engine.isPolling()) {
            engine.log("Stopped polling.", SyncEngine.MUTED);
            WatchSyncService.stop(getContext());
        }
        call.resolve(js(engine.state()));
    }

    /** One poll now, in the foreground: {deviceId, baseUrl}. Resolves with the outcome. */
    @PluginMethod
    public void syncNow(PluginCall call) {
        if (!configure(call)) return;
        // Resolved later from the worker thread; a one-shot call needs no keep-alive.
        boolean started = engine.poll(outcome -> {
            if (outcome == null) call.reject("The sync was interrupted.");
            else call.resolve(js(outcome));
        });
        if (!started) call.reject("A sync is already running.");
    }

    /**
     * Keep polls off the watch while the page uses it (an app install).
     * Resolves once no poll is running; a running poll stops between files.
     */
    @PluginMethod
    public void hold(PluginCall call) {
        Thread t = new Thread(() -> {
            try {
                engine.hold();
                call.resolve();
            } catch (InterruptedException e) {
                engine.release();
                call.reject("Interrupted");
            }
        }, "helf-watch-hold");
        t.setDaemon(true);
        t.start();
    }

    @PluginMethod
    public void release(PluginCall call) {
        engine.release();
        call.resolve();
    }
}
