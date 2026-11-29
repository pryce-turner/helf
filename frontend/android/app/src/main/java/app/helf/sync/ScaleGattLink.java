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

import java.util.UUID;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/**
 * The BF720's GATT services over Android's own BluetoothGatt (plan 0029).
 *
 * The scale sleeps and only advertises after a weigh-in, so this is opened
 * two ways. {@link #open} with {@code autoConnect=true} leaves a connection
 * request pending in the Bluetooth controller indefinitely: it costs nothing
 * while the scale is silent, and completes by itself when the scale next
 * advertises, whenever that is. With {@code autoConnect=false} it is a direct
 * connect with a timeout, for "Read now" while the scale is awake.
 *
 * Same shape as {@link GattLink}: one GATT operation in flight at a time, each
 * waiting for its callback; callbacks arrive on a binder thread and are handed
 * to the worker through queues. Notifications from every characteristic go
 * into one ordered queue, because a live composition packet is identified
 * only by following its weight packet.
 */
@SuppressLint("MissingPermission") // The caller checks BLUETOOTH_CONNECT first.
public final class ScaleGattLink implements ScaleSync.ScaleLink {
    private static final long OP_TIMEOUT_MS = 10_000;
    /** First encrypted access can wait on bonding. */
    private static final long BOND_WAIT_MS = 30_000;
    private static final int GATT_INSUFFICIENT_AUTHENTICATION = 5;
    private static final int GATT_INSUFFICIENT_ENCRYPTION = 15;

    private static final ScaleSync.Note CLOSED = new ScaleSync.Note(null, new byte[0]);

    private final LinkedBlockingQueue<ScaleSync.Note> notifications = new LinkedBlockingQueue<>();
    private final LinkedBlockingQueue<Op> ops = new LinkedBlockingQueue<>();
    private volatile boolean connected;
    private volatile boolean closed;
    private BluetoothGatt gatt;

    private static final class Op {
        final String what;
        final int status;

        Op(String what, int status) {
            this.what = what;
            this.status = status;
        }
    }

    private final BluetoothGattCallback callback = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                ever = true;
                connected = true;
                ops.offer(new Op("connect", status));
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                connected = false;
                // With autoConnect the stack keeps trying after a failed
                // attempt, so a disconnect before ever connecting is not the
                // end; after connecting it is.
                if (ever) {
                    closed = true;
                    notifications.offer(CLOSED);
                }
                ops.offer(new Op("closed", status));
            }
        }

        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            ops.offer(new Op("discover", status));
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            ops.offer(new Op("descriptor", status));
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            ops.offer(new Op("write", status));
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            if (value != null) notifications.offer(new ScaleSync.Note(c.getUuid(), value.clone()));
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            // Before Android 13. Copied now: the stack reuses the value.
            byte[] value = c.getValue();
            if (value != null) notifications.offer(new ScaleSync.Note(c.getUuid(), value.clone()));
        }
    };

    private volatile boolean ever;

    private ScaleGattLink() {}

    /**
     * Start connecting to the scale at {@code address}; does not wait. Throws
     * {@link ScaleSync.Unreachable} when Bluetooth is off.
     */
    public static ScaleGattLink open(Context context, String address, boolean autoConnect) {
        BluetoothManager manager = (BluetoothManager) context.getSystemService(Context.BLUETOOTH_SERVICE);
        BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
        if (adapter == null || !adapter.isEnabled()) throw new ScaleSync.Unreachable("Bluetooth is off on this phone.");
        BluetoothDevice device;
        try {
            device = adapter.getRemoteDevice(address);
        } catch (IllegalArgumentException e) {
            throw new ScaleSync.ScaleException("The remembered scale address is not valid: " + address);
        }
        ScaleGattLink link = new ScaleGattLink();
        link.gatt = device.connectGatt(context, autoConnect, link.callback, BluetoothDevice.TRANSPORT_LE);
        if (link.gatt == null) throw new ScaleSync.Unreachable("Android would not open a Bluetooth connection.");
        return link;
    }

    /** Waits for the connection; false on timeout or when the link was closed. */
    public boolean awaitConnected(long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        for (;;) {
            if (connected) {
                // Drop what queued while waiting (a failed attempt's "closed").
                ops.clear();
                return true;
            }
            if (closed) return false;
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) return false;
            Op op = ops.poll(Math.min(left, 1_000), TimeUnit.MILLISECONDS);
            if (op != null && op.what.equals("connect")) {
                ops.clear();
                return true;
            }
        }
    }

    public boolean isClosed() {
        return closed;
    }

    /** Service discovery; call once connected, before subscribing. */
    public void discover() throws InterruptedException {
        if (!gatt.discoverServices()) throw new ScaleSync.ScaleException("Could not start service discovery.");
        Op op = await("discover", OP_TIMEOUT_MS);
        if (op == null || op.status != BluetoothGatt.GATT_SUCCESS) {
            throw new ScaleSync.ScaleException("The scale did not finish service discovery.");
        }
    }

    private Op await(String what, long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        for (;;) {
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) return null;
            Op op = ops.poll(left, TimeUnit.MILLISECONDS);
            if (op == null) return null;
            if (op.what.equals(what)) return op;
            if (op.what.equals("closed")) throw new ScaleSync.Disconnected("The scale disconnected.");
            // A late callback from an earlier, timed-out operation: drop it.
        }
    }

    private BluetoothGattCharacteristic characteristic(UUID service, UUID chr) {
        BluetoothGattService s = gatt == null ? null : gatt.getService(service);
        BluetoothGattCharacteristic c = s == null ? null : s.getCharacteristic(chr);
        if (c == null) throw new ScaleSync.ScaleException("The scale has no characteristic " + chr + ".");
        return c;
    }

    private static boolean authRefusal(int status) {
        return status == GATT_INSUFFICIENT_AUTHENTICATION || status == GATT_INSUFFICIENT_ENCRYPTION;
    }

    // ----------------------------------------------------------- ScaleLink

    @Override
    @SuppressWarnings("deprecation")
    public void subscribe(UUID service, UUID chr) throws InterruptedException {
        BluetoothGattCharacteristic c = characteristic(service, chr);
        int props = c.getProperties();
        // The User Control Point only indicates; the measurements notify.
        boolean indicate = (props & BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0
                && (props & BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0;
        if (!indicate && (props & BluetoothGattCharacteristic.PROPERTY_NOTIFY) == 0) {
            throw new ScaleSync.ScaleException("Characteristic " + chr + " cannot notify.");
        }
        if (!gatt.setCharacteristicNotification(c, true)) throw new ScaleSync.ScaleException("Could not enable notifications.");
        BluetoothGattDescriptor cccd = c.getDescriptor(Bcs.CCCD);
        if (cccd == null) throw new ScaleSync.ScaleException("Characteristic " + chr + " has no CCCD.");
        byte[] value = indicate ? BluetoothGattDescriptor.ENABLE_INDICATION_VALUE : BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE;

        long deadline = System.currentTimeMillis() + BOND_WAIT_MS;
        for (;;) {
            boolean started;
            if (Build.VERSION.SDK_INT >= 33) {
                started = gatt.writeDescriptor(cccd, value) == BluetoothGatt.GATT_SUCCESS;
            } else {
                cccd.setValue(value);
                started = gatt.writeDescriptor(cccd);
            }
            if (!started) throw new ScaleSync.ScaleException("Could not start enabling notifications.");
            Op op = await("descriptor", OP_TIMEOUT_MS);
            if (op == null) throw new ScaleSync.ScaleException("The scale did not finish enabling notifications.");
            if (op.status == BluetoothGatt.GATT_SUCCESS) return;
            // Android bonds on an authentication refusal; retry once it has.
            if (authRefusal(op.status) && System.currentTimeMillis() < deadline) {
                Thread.sleep(2_000);
                continue;
            }
            throw new ScaleSync.ScaleException("Enabling notifications failed (GATT status " + op.status + ").");
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    public void write(UUID service, UUID chr, byte[] data) throws InterruptedException {
        if (closed) throw new ScaleSync.Disconnected("The scale disconnected.");
        BluetoothGattCharacteristic c = characteristic(service, chr);
        long deadline = System.currentTimeMillis() + BOND_WAIT_MS;
        for (;;) {
            boolean started;
            if (Build.VERSION.SDK_INT >= 33) {
                started = gatt.writeCharacteristic(c, data, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)
                        == BluetoothGatt.GATT_SUCCESS;
            } else {
                c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                c.setValue(data);
                started = gatt.writeCharacteristic(c);
            }
            if (!started) {
                if (closed) throw new ScaleSync.Disconnected("The scale disconnected.");
                if (System.currentTimeMillis() > deadline) throw new ScaleSync.ScaleException("Could not write to the scale.");
                Thread.sleep(50);
                continue;
            }
            Op op = await("write", OP_TIMEOUT_MS);
            if (op == null) throw new ScaleSync.ScaleException("The write to the scale did not complete.");
            if (op.status == BluetoothGatt.GATT_SUCCESS) return;
            if (authRefusal(op.status) && System.currentTimeMillis() < deadline) {
                Thread.sleep(2_000);
                continue;
            }
            throw new ScaleSync.ScaleException("Writing " + chr + " failed (GATT status " + op.status + ").");
        }
    }

    @Override
    public ScaleSync.Note take(long timeoutMs) throws InterruptedException {
        if (closed && notifications.isEmpty()) throw new ScaleSync.Disconnected("The scale disconnected.");
        ScaleSync.Note n = notifications.poll(timeoutMs, TimeUnit.MILLISECONDS);
        if (n == CLOSED) {
            notifications.offer(CLOSED);
            throw new ScaleSync.Disconnected("The scale disconnected.");
        }
        return n;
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
        ops.offer(new Op("closed", 0));
    }
}
