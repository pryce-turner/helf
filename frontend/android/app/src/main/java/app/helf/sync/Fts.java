package app.helf.sync;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/**
 * The UNA Watch File Transfer Service wire format, the read half only.
 *
 * A port of {@code frontend/src/lib/fts.ts}, which stays the reference: the
 * same opcodes, the same layouts, the same reading of the firmware where it
 * disagrees with the SDK doc (errors carry the request opcode; mtimes are
 * microseconds, kept as an opaque decimal string). Change both together.
 *
 * Only read requests have encoders here, so the native sync cannot put a
 * write, delete, mkdir or move on the wire: it has no way to build one.
 */
public final class Fts {
    private Fts() {}

    public static final UUID SERVICE = UUID.fromString("0000febb-0000-1000-8000-00805f9b34fb");
    public static final UUID VERSION_CHAR = UUID.fromString("adaf0001-4669-6c65-5472-616e73666572");
    public static final UUID RAW_CHAR = UUID.fromString("adaf0002-4669-6c65-5472-616e73666572");
    public static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    public static final int READ = 0x10;
    public static final int READ_DATA = 0x11;
    public static final int READ_PACING = 0x12;
    public static final int LISTDIR = 0x50;
    public static final int LISTDIR_ENTRY = 0x51;
    public static final int DIGEST = 0x70;
    public static final int DIGEST_STATUS = 0x71;

    /** Every request opcode, read or write: an error reply is {request opcode, status}. */
    private static final int[] REQUEST_OPCODES = {0x10, 0x12, 0x50, 0x70, 0x20, 0x22, 0x30, 0x40, 0x60};

    public static final int OK = 0x01;
    public static final int ERROR = 0x02;
    public static final int NO_FILE = 0x03;
    public static final int PROTOCOL = 0x04;
    public static final int READ_ONLY = 0x05;

    public static String statusName(int status) {
        switch (status) {
            case ERROR: return "error";
            case NO_FILE: return "no such file";
            case PROTOCOL: return "protocol error";
            case READ_ONLY: return "read-only";
            default: return "status " + status;
        }
    }

    // ------------------------------------------------------------ encoders

    private static ByteBuffer withPath(int header, String path) {
        if (!path.startsWith("/")) throw new FtsException("FTS paths are absolute: " + path);
        byte[] encoded = path.getBytes(StandardCharsets.UTF_8);
        if (encoded.length > 0xffff) throw new FtsException("Path too long");
        ByteBuffer b = ByteBuffer.allocate(header + encoded.length).order(ByteOrder.LITTLE_ENDIAN);
        b.position(header);
        b.put(encoded);
        return b;
    }

    public static byte[] listDirRequest(String path) {
        ByteBuffer b = withPath(4, path);
        b.put(0, (byte) LISTDIR);
        b.putShort(2, (short) (b.capacity() - 4));
        return b.array();
    }

    public static byte[] readRequest(String path, long offset, long size) {
        ByteBuffer b = withPath(12, path);
        b.put(0, (byte) READ);
        b.putShort(2, (short) (b.capacity() - 12));
        b.putInt(4, (int) offset);
        b.putInt(8, (int) size);
        return b.array();
    }

    public static byte[] readPacingRequest(long offset, long size) {
        ByteBuffer b = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN);
        b.put(0, (byte) READ_PACING);
        b.put(1, (byte) OK);
        b.putInt(4, (int) offset);
        b.putInt(8, (int) size);
        return b.array();
    }

    public static byte[] digestRequest(String path) {
        ByteBuffer b = withPath(4, path);
        b.put(0, (byte) DIGEST);
        b.putShort(2, (short) (b.capacity() - 4));
        return b.array();
    }

    // ------------------------------------------------------------ decoders

    public static final class DirEntry {
        public final String name;
        public final boolean isDir;
        public final long size;
        /** Raw modificationTime as a decimal string, compared raw (see fts.ts). */
        public final String mtime;

        public DirEntry(String name, boolean isDir, long size, String mtime) {
            this.name = name;
            this.isDir = isDir;
            this.size = size;
            this.mtime = mtime;
        }
    }

    /** One decoded notification. {@code kind} says which fields mean anything. */
    public static final class Response {
        public enum Kind { ERROR, ENTRY, DATA, DIGEST }

        public Kind kind;
        public int command;
        public int status;
        // ENTRY
        public long entryNumber;
        public long totalEntries;
        /** Null on the LISTDIR terminator. */
        public DirEntry entry;
        // DATA
        public long chunkOffset;
        public long totalLength;
        public byte[] data;
        // DIGEST
        public long fileSize;
        public long crc32;
    }

    private static long u32(ByteBuffer b, int at) {
        return b.getInt(at) & 0xffffffffL;
    }

    /** Decode one Raw Transfer notification, or null for anything unplaceable. */
    public static Response parse(byte[] bytes) {
        if (bytes == null || bytes.length < 2) return null;
        ByteBuffer b = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
        Response r = new Response();
        r.command = bytes[0] & 0xff;
        r.status = bytes[1] & 0xff;

        for (int op : REQUEST_OPCODES) {
            if (op == r.command) {
                r.kind = Response.Kind.ERROR;
                return r;
            }
        }

        switch (r.command) {
            case LISTDIR_ENTRY: {
                if (bytes.length < 28) return null;
                int pathLength = b.getShort(2) & 0xffff;
                r.kind = Response.Kind.ENTRY;
                r.entryNumber = u32(b, 4);
                r.totalEntries = u32(b, 8);
                if (pathLength == 0) return r;
                long flags = u32(b, 12);
                long rawMtime = b.getLong(16);
                // Long.toUnsignedString is API 26; minSdk is 24.
                String mtime = rawMtime >= 0 ? Long.toString(rawMtime)
                        : java.math.BigInteger.valueOf(rawMtime).add(java.math.BigInteger.ONE.shiftLeft(64)).toString();
                long size = u32(b, 24);
                int carried = Math.min(pathLength, bytes.length - 28);
                String name = new String(bytes, 28, carried, StandardCharsets.UTF_8);
                r.entry = new DirEntry(name, (flags & 1) == 1, size, mtime);
                return r;
            }
            case READ_DATA: {
                if (bytes.length < 16) return null;
                r.kind = Response.Kind.DATA;
                r.chunkOffset = u32(b, 4);
                r.totalLength = u32(b, 8);
                long chunkLength = u32(b, 12);
                int carried = (int) Math.min(chunkLength, bytes.length - 16);
                r.data = new byte[carried];
                System.arraycopy(bytes, 16, r.data, 0, carried);
                return r;
            }
            case DIGEST_STATUS: {
                r.kind = Response.Kind.DIGEST;
                if (bytes.length >= 12) {
                    r.fileSize = u32(b, 4);
                    r.crc32 = u32(b, 8);
                }
                return r;
            }
            default:
                return null;
        }
    }

    /** Standard CRC-32 (zlib), matching the watch's DIGEST. */
    public static long crc32(byte[] bytes) {
        java.util.zip.CRC32 c = new java.util.zip.CRC32();
        c.update(bytes);
        return c.getValue();
    }
}
