package app.helf.sync;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.BiPredicate;

/**
 * A simulated watch FTS server, the read half of {@code frontend/src/lib/fakeWatch.ts}:
 * READ / READ_PACING answer with READ_DATA bursts capped at the MTU payload,
 * errors are {request opcode, status}, LISTDIR ends on a pathLength-0 entry,
 * mtimes are seconds × 1e6. {@code drop} loses chosen notifications in the air.
 *
 * Answers synchronously into a queue, and {@link #take} returns null at once
 * when the queue is empty, so the client's idle path runs without waiting.
 */
final class FakeWatch implements FtsLink {
    static final class Node {
        byte[] data;
        boolean dir;
        long mtimeSeconds = 1_763_800_000L;
    }

    final Map<String, Node> files = new TreeMap<>();
    int maxChunk = 201;
    BiPredicate<byte[], Integer> drop = (b, i) -> false;
    final List<byte[]> requests = new ArrayList<>();
    boolean disconnected;
    /** Disconnect after this many requests; -1 never. */
    int disconnectAfter = -1;
    private final ArrayDeque<byte[]> out = new ArrayDeque<>();
    private int sent;
    private String readPath = "";

    FakeWatch add(String path, byte[] data) {
        Node n = new Node();
        n.data = data;
        files.put(path, n);
        String[] parts = path.substring(1).split("/");
        StringBuilder dir = new StringBuilder();
        for (int i = 0; i < parts.length - 1; i++) {
            dir.append('/').append(parts[i]);
            files.computeIfAbsent(dir.toString(), k -> {
                Node d = new Node();
                d.dir = true;
                return d;
            });
        }
        return this;
    }

    FakeWatch addText(String path, String text) {
        return add(path, text.getBytes(StandardCharsets.UTF_8));
    }

    @Override
    public void write(byte[] data) {
        if (disconnected) throw new FtsException.Disconnected("The watch disconnected.");
        requests.add(data.clone());
        if (disconnectAfter >= 0 && requests.size() > disconnectAfter) {
            disconnected = true;
            throw new FtsException.Disconnected("The watch disconnected.");
        }
        handle(data);
    }

    @Override
    public byte[] take(long timeoutMs) {
        if (out.isEmpty() && disconnected) throw new FtsException.Disconnected("The watch disconnected.");
        return out.poll();
    }

    @Override
    public void drain() {
        out.clear();
    }

    private void notify(byte[] bytes) {
        if (drop.test(bytes, sent++)) return;
        out.add(bytes);
    }

    private void err(int cmd, int status) {
        notify(new byte[] {(byte) cmd, (byte) status});
    }

    private static ByteBuffer le(int n) {
        return ByteBuffer.allocate(n).order(ByteOrder.LITTLE_ENDIAN);
    }

    private void handle(byte[] req) {
        ByteBuffer v = ByteBuffer.wrap(req).order(ByteOrder.LITTLE_ENDIAN);
        int cmd = req[0] & 0xff;
        switch (cmd) {
            case Fts.LISTDIR: {
                int len = v.getShort(2) & 0xffff;
                String path = new String(req, 4, len, StandardCharsets.UTF_8);
                Node node = files.get(path);
                if (!path.equals("/") && (node == null || !node.dir)) {
                    err(cmd, Fts.NO_FILE);
                    return;
                }
                String prefix = path.equals("/") ? "/" : path + "/";
                List<Map.Entry<String, Node>> children = new ArrayList<>();
                for (Map.Entry<String, Node> e : files.entrySet()) {
                    String p = e.getKey();
                    if (p.startsWith(prefix) && !p.equals(path) && !p.substring(prefix.length()).contains("/")) {
                        children.add(e);
                    }
                }
                for (int i = 0; i < children.size(); i++) {
                    Map.Entry<String, Node> e = children.get(i);
                    byte[] name = e.getKey().substring(prefix.length()).getBytes(StandardCharsets.UTF_8);
                    ByteBuffer o = le(28 + name.length);
                    o.put(0, (byte) Fts.LISTDIR_ENTRY);
                    o.put(1, (byte) Fts.OK);
                    o.putShort(2, (short) name.length);
                    o.putInt(4, i);
                    o.putInt(8, children.size());
                    o.putInt(12, e.getValue().dir ? 1 : 0);
                    o.putLong(16, e.getValue().mtimeSeconds * 1_000_000L);
                    o.putInt(24, e.getValue().data == null ? 0 : e.getValue().data.length);
                    o.position(28);
                    o.put(name);
                    notify(o.array());
                }
                ByteBuffer end = le(28);
                end.put(0, (byte) Fts.LISTDIR_ENTRY);
                end.put(1, (byte) Fts.OK);
                end.putInt(4, children.size());
                end.putInt(8, children.size());
                notify(end.array());
                return;
            }
            case Fts.READ:
            case Fts.READ_PACING: {
                long offset = v.getInt(4) & 0xffffffffL;
                long size = v.getInt(8) & 0xffffffffL;
                if (cmd == Fts.READ) {
                    int len = v.getShort(2) & 0xffff;
                    readPath = new String(req, 12, len, StandardCharsets.UTF_8);
                }
                Node node = files.get(readPath);
                if (node == null || node.data == null) {
                    err(cmd, Fts.NO_FILE);
                    return;
                }
                byte[] data = node.data;
                long end = Math.min(data.length, offset + size);
                if (offset >= end) {
                    notify(readData(offset, data.length, new byte[0]));
                    return;
                }
                for (long at = offset; at < end; at += maxChunk) {
                    int n = (int) Math.min(end - at, maxChunk);
                    byte[] chunk = new byte[n];
                    System.arraycopy(data, (int) at, chunk, 0, n);
                    notify(readData(at, data.length, chunk));
                }
                return;
            }
            case Fts.DIGEST: {
                int len = v.getShort(2) & 0xffff;
                Node node = files.get(new String(req, 4, len, StandardCharsets.UTF_8));
                if (node == null || node.data == null) {
                    err(cmd, Fts.NO_FILE);
                    return;
                }
                ByteBuffer o = le(12);
                o.put(0, (byte) Fts.DIGEST_STATUS);
                o.put(1, (byte) Fts.OK);
                o.putInt(4, node.data.length);
                o.putInt(8, (int) Fts.crc32(node.data));
                notify(o.array());
                return;
            }
            default:
                err(cmd, Fts.PROTOCOL);
        }
    }

    private static byte[] readData(long offset, long total, byte[] chunk) {
        ByteBuffer o = le(16 + chunk.length);
        o.put(0, (byte) Fts.READ_DATA);
        o.put(1, (byte) Fts.OK);
        o.putInt(4, (int) offset);
        o.putInt(8, (int) total);
        o.putInt(12, chunk.length);
        o.position(16);
        o.put(chunk);
        return o.array();
    }
}
