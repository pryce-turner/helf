package app.helf;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;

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

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import app.helf.sync.ScaleEngine;
import app.helf.sync.ScaleSync;
import app.helf.sync.WatchSyncService;

/**
 * The page's handle on the native scale auto-sync (plan 0029).
 *
 * As with {@link HelfWatchSyncPlugin}, its presence is the feature check:
 * {@code Capacitor.isPluginAvailable("HelfScaleSync")} is true only in an APK
 * that has it, and the web code (which comes from the server) falls back to
 * the Web Bluetooth button otherwise.
 *
 * Methods: {@code getState}, {@code pair}, {@code forget}, {@code start},
 * {@code resume}, {@code stop}, {@code syncNow}. Event: {@code state}, the whole
 * {@link ScaleEngine#state()}, on every change.
 */
@CapacitorPlugin(
        name = "HelfScaleSync",
        permissions = {
            // Android 12+: scanning to find the scale, connecting to read it.
            @Permission(alias = "bluetooth", strings = {Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT}),
            // Below Android 12 a scan needs location.
            @Permission(alias = "location", strings = {Manifest.permission.ACCESS_FINE_LOCATION}),
            @Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS})
        })
public class HelfScaleSyncPlugin extends Plugin {
    private static final long SCAN_MS = 30_000;

    private ScaleEngine engine;
    private final ScaleEngine.Listener listener = () -> notifyListeners("state", js(engine.state()));
    private final Handler main = new Handler(Looper.getMainLooper());
    private ScanCallback scan;

    @Override
    public void load() {
        engine = ScaleEngine.get(getContext());
        engine.addListener(listener);
    }

    @Override
    protected void handleOnDestroy() {
        engine.removeListener(listener);
        stopScan();
        super.handleOnDestroy();
    }

    private static JSObject js(JSONObject o) {
        try {
            return new JSObject(o.toString());
        } catch (JSONException e) {
            return new JSObject();
        }
    }

    private String bluetoothAlias() {
        return Build.VERSION.SDK_INT >= 31 ? "bluetooth" : "location";
    }

    private boolean hasBluetooth() {
        return getPermissionState(bluetoothAlias()) == PermissionState.GRANTED;
    }

    /** Asks for Bluetooth (then notifications), then runs {@code next}. */
    private void withPermissions(PluginCall call, String next) {
        if (!hasBluetooth()) {
            requestPermissionForAlias(bluetoothAlias(), call, "after" + next + "Bluetooth");
            return;
        }
        afterBluetooth(call, next);
    }

    private void afterBluetooth(PluginCall call, String next) {
        if (!hasBluetooth()) {
            call.reject("Helf needs Bluetooth permission to find the scale.");
            return;
        }
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "after" + next + "Notifications");
            return;
        }
        run(call, next);
    }

    private void run(PluginCall call, String next) {
        switch (next) {
            case "Pair": doPair(call); break;
            case "Start": doStart(call); break;
            default: call.reject("Unknown step");
        }
    }

    @PermissionCallback
    private void afterPairBluetooth(PluginCall call) {
        afterBluetooth(call, "Pair");
    }

    @PermissionCallback
    private void afterPairNotifications(PluginCall call) {
        run(call, "Pair"); // Refused notifications are fine.
    }

    @PermissionCallback
    private void afterStartBluetooth(PluginCall call) {
        afterBluetooth(call, "Start");
    }

    @PermissionCallback
    private void afterStartNotifications(PluginCall call) {
        run(call, "Start"); // Refused notifications are fine: the service just shows none.
    }

    @PluginMethod
    public void getState(PluginCall call) {
        call.resolve(js(engine.state()));
    }

    /**
     * Find the scale and remember its address. The scale only advertises
     * after a weigh-in, so the page tells the user to step on it first; this
     * scans for {@code SCAN_MS}. Resolves with the state, rejects if none.
     */
    @PluginMethod
    public void pair(PluginCall call) {
        withPermissions(call, "Pair");
    }

    @SuppressLint("MissingPermission")
    private void doPair(PluginCall call) {
        BluetoothManager manager = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("Bluetooth is off on this phone.");
            return;
        }
        BluetoothLeScanner scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) {
            call.reject("Bluetooth scanning is not available.");
            return;
        }
        stopScan();
        scan = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                BluetoothDevice device = result.getDevice();
                List<UUID> services = new ArrayList<>();
                if (result.getScanRecord() != null && result.getScanRecord().getServiceUuids() != null) {
                    for (ParcelUuid p : result.getScanRecord().getServiceUuids()) services.add(p.getUuid());
                }
                String name = result.getScanRecord() != null ? result.getScanRecord().getDeviceName() : null;
                if (name == null) name = device.getName();
                if (!ScaleSync.isScale(name, services)) return;
                stopScan();
                engine.pair(device.getAddress(), name);
                call.resolve(js(engine.state()));
            }

            @Override
            public void onScanFailed(int errorCode) {
                stopScan();
                call.reject("Bluetooth scan failed (code " + errorCode + ").");
            }
        };
        // An active scan, which is what wakes a sleeping scale (see scale.ts).
        scanner.startScan(null, new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), scan);
        main.postDelayed(() -> {
            if (scan != null) {
                stopScan();
                call.reject("No scale found. Step on it to wake it, keep it close to the phone, and try again.");
            }
        }, SCAN_MS);
    }

    @SuppressLint("MissingPermission")
    private void stopScan() {
        main.removeCallbacksAndMessages(null);
        ScanCallback s = scan;
        scan = null;
        if (s == null) return;
        try {
            BluetoothManager manager = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
            BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
            BluetoothLeScanner scanner = adapter == null ? null : adapter.getBluetoothLeScanner();
            if (scanner != null) scanner.stopScan(s);
        } catch (RuntimeException ignored) {
            // Bluetooth went away mid-scan.
        }
    }

    /** Forget the scale and switch auto-sync off. */
    @PluginMethod
    public void forget(PluginCall call) {
        engine.forget();
        WatchSyncService.stopIfIdle(getContext());
        call.resolve(js(engine.state()));
    }

    /** Switch auto-sync on: {baseUrl, consentCode}. Needs a paired scale. */
    @PluginMethod
    public void start(PluginCall call) {
        if (!configure(call)) return;
        if (!engine.isPaired()) {
            call.reject("No scale paired with this phone yet. Pair it first.");
            return;
        }
        withPermissions(call, "Start");
    }

    private boolean configure(PluginCall call) {
        String baseUrl = call.getString("baseUrl");
        Integer code = call.getInt("consentCode");
        if (baseUrl == null || code == null || code < 0 || code > 0xffff) {
            call.reject("baseUrl and a consentCode between 0 and 65535 are required");
            return false;
        }
        engine.configure(baseUrl, code);
        return true;
    }

    private void doStart(PluginCall call) {
        engine.setEnabled(true);
        try {
            WatchSyncService.startForScale(getContext());
        } catch (RuntimeException e) {
            engine.setEnabled(false);
            call.reject("Could not start background sync: " + e.getMessage());
            return;
        }
        call.resolve(js(engine.state()));
    }

    /**
     * The app reopened with auto-sync on: start the service again (Android
     * kills it with the process; an app update does too). No-op when off.
     */
    @PluginMethod
    public void resume(PluginCall call) {
        if (engine.isEnabled()) {
            try {
                WatchSyncService.startForScale(getContext());
            } catch (RuntimeException e) {
                call.reject("Could not resume background sync: " + e.getMessage());
                return;
            }
        }
        call.resolve(js(engine.state()));
    }

    @PluginMethod
    public void stop(PluginCall call) {
        engine.setEnabled(false);
        WatchSyncService.stopIfIdle(getContext());
        call.resolve(js(engine.state()));
    }

    /** Read the scale now, over a direct connection: {baseUrl, consentCode}. Step on it first. */
    @PluginMethod
    public void syncNow(PluginCall call) {
        if (!configure(call)) return;
        if (!hasBluetooth()) {
            call.reject("Helf needs Bluetooth permission to read the scale. Pair it first.");
            return;
        }
        boolean started = engine.syncNow(outcome -> {
            if (outcome == null) call.reject("The read was interrupted.");
            else call.resolve(js(outcome));
        });
        if (!started) call.reject("A read is already running.");
    }
}
