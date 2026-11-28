package app.helf.sync;

import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.content.Context;
import android.os.Build;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * The watch's FTS characteristic over Android's own BluetoothGatt.
 *
 * Does what the Capacitor Bluetooth plugin did for the JS sync
 * ({@code nativeBle.ts} on top of {@code Device.kt}): connect over LE to the
 * bonded watch by address, discover services, ask for a large MTU, read the
 * FTS version (retrying while a first encrypted read waits on bonding), and
 * turn notifications on. Android allows one GATT operation in flight, so
 * every operation here waits for its callback before the next starts.
 *
 * Callbacks arrive on a binder thread and are handed to the worker thread
 * through queues; nothing here runs on the main thread.
 */
@SuppressLint("MissingPermission") // The caller checks BLUETOOTH_CONNECT first.
public final class GattLink implements FtsLink, WatchSync.Session {
    private static final long CONNECT_TIMEOUT_MS = 10_000;
    private static final long OP_TIMEOUT_MS = 10_000;
    private static final long VERSION_WAIT_MS = 90_000;
    private static final int REQUEST_MTU = 517;

    /** Sentinel queued when the link drops, so a waiting take() wakes at once. */
    private static final byte[] CLOSED = new byte[0];

    private final LinkedBlockingQueue<byte[]> notifications = new LinkedBlockingQueue<>();
    /** Results of the one GATT operation in flight: a status code, or CLOSED_OP. */
    private final LinkedBlockingQueue<Op> ops = new LinkedBlockingQueue<>();
    private volatile boolean connected;
    private volatile boolean closed;
    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic raw;
    private int version;

    private static final class Op {
        final String what;
        final int status;
        final byte[] value;

        Op(String what, int status, byte[] value) {
            this.what = what;
            this.status = status;
            this.value = value;
        }
    }

    private final BluetoothGattCallback callback = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                connected = true;
                ops.offer(new Op("connect", status, null));
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                connected = false;
                closed = true;
                ops.offer(new Op("closed", status, null));
                notifications.offer(CLOSED);
            }
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            ops.offer(new Op("discover", status, null));
        }

        @Override
        public void onMtuChanged(BluetoothGatt g, int mtu, int status) {
            ops.offer(new Op("mtu", status, null));
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            ops.offer(new Op("descriptor", status, null));
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            ops.offer(new Op("write", status, null));
        }

        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value, int status) {
            ops.offer(new Op("read", status, value == null ? null : value.clone()));
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            // Before Android 13.
            byte[] value = c.getValue();
            ops.offer(new Op("read", status, value == null ? null : value.clone()));
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            if (Fts.RAW_CHAR.equals(c.getUuid()) && value != null) notifications.offer(value.clone());
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            // Before Android 13. The value must be copied now: the stack reuses it.
            byte[] value = c.getValue();
            if (Fts.RAW_CHAR.equals(c.getUuid()) && value != null) notifications.offer(value.clone());
        }
    };

    private GattLink() {}

    /**
     * Connect to the bonded watch at {@code address} and get the FTS
     * characteristic ready. Throws {@link WatchSync.Unreachable} when it does
     * not answer, and a plain FtsException when it answers but refuses FTS.
     */
    public static GattLink open(Context context, String address) throws InterruptedException {
        BluetoothManager manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            throw new WatchSync.Unreachable("Bluetooth is off on this phone.");
        }
        BluetoothDevice device;
        try {
            device = adapter.getRemoteDevice(address);
        } catch (IllegalArgumentException e) {
            throw new FtsException("The remembered watch address is not valid: " + address);
        }

        GattLink link = new GattLink();
        try {
            link.gatt = device.connectGatt(context, false, link.callback, BluetoothDevice.TRANSPORT_LE);
            if (link.gatt == null) throw new WatchSync.Unreachable("Android would not open a Bluetooth connection.");
            Op c = link.await("connect", CONNECT_TIMEOUT_MS);
            if (c == null || !link.connected) {
                throw new WatchSync.Unreachable(
                        "The watch did not answer: out of range, or another paired device holds its only connection.");
            }
            link.setUp();
            return link;
        } catch (InterruptedException | RuntimeException e) {
            link.close();
            throw e;
        }
    }

    /** Waits for the callback named {@code what}; null on timeout. Throws Disconnected if the link drops. */
    private Op await(String what, long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        for (;;) {
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) return null;
            Op op = ops.poll(left, TimeUnit.MILLISECONDS);
            if (op == null) return null;
            if (op.what.equals(what)) return op;
            if (op.what.equals("closed")) {
                if (what.equals("connect")) return null;
                throw new FtsException.Disconnected("The watch disconnected.");
            }
            // A late callback from an earlier, timed-out operation: drop it.
        }
    }

    private void check(String what, Op op) {
        if (op == null) throw new FtsException("The watch did not finish " + what + ".");
        if (op.status != BluetoothGatt.GATT_SUCCESS) {
            throw new FtsException(what + " failed (GATT status " + op.status + ").");
        }
    }

    @SuppressWarnings("deprecation")
    private void setUp() throws InterruptedException {
        if (!gatt.discoverServices()) throw new FtsException("Could not start service discovery.");
        check("service discovery", await("discover", OP_TIMEOUT_MS));

        // Bigger MTU, bigger READ_DATA chunks. A refusal is not fatal: the
        // default MTU still works, just slower.
        if (gatt.requestMtu(REQUEST_MTU)) await("mtu", OP_TIMEOUT_MS);
        gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH);

        BluetoothGattService service = gatt.getService(Fts.SERVICE);
        if (service == null) throw new FtsException("The watch has no File Transfer Service.");
        raw = service.getCharacteristic(Fts.RAW_CHAR);
        BluetoothGattCharacteristic versionChar = service.getCharacteristic(Fts.VERSION_CHAR);
        if (raw == null || versionChar == null) throw new FtsException("The File Transfer Service is incomplete.");

        version = readVersion(versionChar);

        if (!gatt.setCharacteristicNotification(raw, true)) {
            throw new FtsException("Could not enable FTS notifications.");
        }
        BluetoothGattDescriptor cccd = raw.getDescriptor(Fts.CCCD);
        if (cccd == null) throw new FtsException("The FTS characteristic cannot notify.");
        byte[] enable = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE;
        boolean started;
        if (Build.VERSION.SDK_INT >= 33) {
            started = gatt.writeDescriptor(cccd, enable) == BluetoothGatt.GATT_SUCCESS;
        } else {
            cccd.setValue(enable);
            started = gatt.writeDescriptor(cccd);
        }
        if (!started) throw new FtsException("Could not start enabling FTS notifications.");
        check("enabling notifications", await("descriptor", OP_TIMEOUT_MS));
    }

    /**
     * The FTS version. The first encrypted read can wait on bonding (a passkey
     * on the watch), so failures are retried for a while, as nativeBle.ts does.
     */
    private int readVersion(BluetoothGattCharacteristic c) throws InterruptedException {
        long deadline = System.currentTimeMillis() + VERSION_WAIT_MS;
        String last = "no answer";
        while (System.currentTimeMillis() < deadline) {
            if (gatt.readCharacteristic(c)) {
                Op op = await("read", OP_TIMEOUT_MS);
                if (op != null && op.status == BluetoothGatt.GATT_SUCCESS && op.value != null && op.value.length >= 4) {
                    return ByteBuffer.wrap(op.value).order(ByteOrder.LITTLE_ENDIAN).getInt(0);
                }
                last = op == null ? "timed out" : "GATT status " + op.status;
            }
            if (closed) throw new FtsException.Disconnected("The watch disconnected.");
            Thread.sleep(2000);
        }
        throw new FtsException(
                "Connected, but the File Transfer Service refused (" + last + "): the phone and watch are not bonded. "
                        + "Remove the watch from Bluetooth settings, put it in pairing mode and pair again.");
    }

    // ------------------------------------------------------------- FtsLink

    @Override
    @SuppressWarnings("deprecation")
    public void write(byte[] data) throws InterruptedException {
        if (closed) throw new FtsException.Disconnected("The watch disconnected.");
        // The stack may be briefly busy with the previous packet; retry a little.
        long deadline = System.currentTimeMillis() + OP_TIMEOUT_MS;
        for (;;) {
            boolean started;
            if (Build.VERSION.SDK_INT >= 33) {
                started = gatt.writeCharacteristic(raw, data, BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE)
                        == BluetoothGatt.GATT_SUCCESS;
            } else {
                raw.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE);
                raw.setValue(data);
                started = gatt.writeCharacteristic(raw);
            }
            if (started) break;
            if (closed) throw new FtsException.Disconnected("The watch disconnected.");
            if (System.currentTimeMillis() > deadline) throw new FtsException("Could not write to the watch.");
            Thread.sleep(20);
        }
        Op op = await("write", OP_TIMEOUT_MS);
        if (op == null) throw new FtsException("The write to the watch did not complete.");
    }

    @Override
    public byte[] take(long timeoutMs) throws InterruptedException {
        if (closed && notifications.isEmpty()) throw new FtsException.Disconnected("The watch disconnected.");
        byte[] n = notifications.poll(timeoutMs, TimeUnit.MILLISECONDS);
        if (n == CLOSED) {
            notifications.offer(CLOSED);
            throw new FtsException.Disconnected("The watch disconnected.");
        }
        return n;
    }

    @Override
    public void drain() {
        boolean wasClosed = notifications.contains(CLOSED);
        notifications.clear();
        if (wasClosed) notifications.offer(CLOSED);
    }

    // ------------------------------------------------------------- Session

    @Override
    public FtsLink link() {
        return this;
    }

    @Override
    public int version() {
        return version;
    }

    @Override
    public void close() {
        closed = true;
        BluetoothGatt g = gatt;
        gatt = null;
        if (g != null) {
            try {
                g.disconnect();
            } catch (RuntimeException ignored) {
                // Already gone.
            }
            try {
                g.close();
            } catch (RuntimeException ignored) {
                // Already gone.
            }
        }
        notifications.offer(CLOSED);
    }
}
