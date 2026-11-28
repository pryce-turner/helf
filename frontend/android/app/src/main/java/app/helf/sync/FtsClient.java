package app.helf.sync;

import java.util.ArrayList;
import java.util.List;

/**
 * Read-only FTS client, blocking, for one worker thread.
 *
 * A port of {@code FtsClient} in {@code frontend/src/lib/fts.ts}: the same
 * idle timeouts, the same windowed READ reassembled by offset and always
 * re-requested from the contiguous end, the same stall limit. Commands are
 * strictly one at a time, which here is simply the calling thread: the
 * firmware cancels a parked read the moment any other command arrives.
 */
public class FtsClient {
    public interface Progress {
        void onRead(long received, long total);
    }

    private final FtsLink link;

    public FtsClient(FtsLink link) {
        this.link = link;
    }

    /** Waits for the next decodable response until {@code deadline}; null when it passes. */
    private Fts.Response next(long deadline) throws InterruptedException {
        for (;;) {
            long left = deadline - System.currentTimeMillis();
            if (left <= 0) return null;
            byte[] raw = link.take(left);
            if (raw == null) return null;
            Fts.Response r = Fts.parse(raw);
            if (r != null) return r;
        }
    }

    private static long now() {
        return System.currentTimeMillis();
    }

    public List<Fts.DirEntry> listDir(String path) throws InterruptedException {
        return listDir(path, 4000);
    }

    /** LISTDIR. Returns on the terminating entry. */
    public List<Fts.DirEntry> listDir(String path, long idleMs) throws InterruptedException {
        link.drain();
        link.write(Fts.listDirRequest(path));
        List<Fts.DirEntry> entries = new ArrayList<>();
        long deadline = now() + idleMs;
        for (;;) {
            Fts.Response r = next(deadline);
            if (r == null) throw new FtsException("The watch stopped answering.");
            deadline = now() + idleMs;
            if (r.kind == Fts.Response.Kind.ERROR && r.command == Fts.LISTDIR) {
                throw new FtsException("LISTDIR " + path + ": " + Fts.statusName(r.status), r.status);
            }
            if (r.kind != Fts.Response.Kind.ENTRY) continue;
            if (r.entry == null) {
                if (r.entryNumber == r.totalEntries) return entries;
                continue;
            }
            // A per-entry error is a name too long for the MTU: skip it.
            if (r.status == Fts.OK) entries.add(r.entry);
        }
    }

    public static final class Digest {
        public final long fileSize;
        public final long crc32;

        Digest(long fileSize, long crc32) {
            this.fileSize = fileSize;
            this.crc32 = crc32;
        }
    }

    /** DIGEST: the watch's own CRC-32 of the file. Generous timeout: it hashes off eMMC first. */
    public Digest digest(String path) throws InterruptedException {
        link.drain();
        link.write(Fts.digestRequest(path));
        long deadline = now() + 15000;
        for (;;) {
            Fts.Response r = next(deadline);
            if (r == null) throw new FtsException("The watch stopped answering.");
            deadline = now() + 15000;
            if (r.kind == Fts.Response.Kind.ERROR && r.command == Fts.DIGEST) {
                throw new FtsException("DIGEST " + path + ": " + Fts.statusName(r.status), r.status);
            }
            if (r.kind == Fts.Response.Kind.DIGEST) {
                if (r.status == Fts.OK) return new Digest(r.fileSize, r.crc32);
                throw new FtsException("DIGEST " + path + ": status " + r.status, r.status);
            }
        }
    }

    public byte[] readFile(String path) throws InterruptedException {
        return readFile(path, 4096, 2000, 6, null);
    }

    public byte[] readFile(String path, Progress progress) throws InterruptedException {
        return readFile(path, 4096, 2000, 6, progress);
    }

    /** READ with windowed pacing, reassembled by offset. See fts.ts for the reasoning. */
    public byte[] readFile(String path, int window, long idleMs, int maxStalls, Progress progress)
            throws InterruptedException {
        link.drain();
        long total = -1;
        byte[] buffer = new byte[0];
        boolean[] have = new boolean[0];
        long contiguous = 0;
        long windowEnd = window;
        int stalls = 0;
        long lastContiguous = 0;

        link.write(Fts.readRequest(path, 0, window));
        long deadline = now() + idleMs;
        for (;;) {
            Fts.Response r = next(deadline);
            if (r == null) {
                // Idle: the burst's last chunk was lost, or nothing came at all.
                if (contiguous > lastContiguous) {
                    stalls = 0;
                } else if (++stalls > maxStalls) {
                    throw new FtsException(
                            "READ " + path + ": no progress after " + maxStalls + " re-requests at byte " + contiguous + ".");
                }
                lastContiguous = contiguous;
                if (total < 0) {
                    link.write(Fts.readRequest(path, 0, window));
                } else {
                    windowEnd = Math.min(contiguous + window, total);
                    link.write(Fts.readPacingRequest(contiguous, window));
                }
                deadline = now() + idleMs;
                continue;
            }
            deadline = now() + idleMs;

            if (r.kind == Fts.Response.Kind.ERROR && (r.command == Fts.READ || r.command == Fts.READ_PACING)) {
                throw new FtsException("READ " + path + ": " + Fts.statusName(r.status), r.status);
            }
            if (r.kind != Fts.Response.Kind.DATA) continue;
            if (r.status != Fts.OK) throw new FtsException("READ " + path + ": status " + r.status, r.status);

            if (total < 0) {
                total = r.totalLength;
                if (total > Integer.MAX_VALUE - 8) throw new FtsException("READ " + path + ": file too large");
                buffer = new byte[(int) total];
                have = new boolean[(int) total];
                windowEnd = Math.min(windowEnd, total);
            } else if (r.totalLength != total) {
                throw new FtsException(
                        "READ " + path + ": the file changed size mid-read (" + total + " → " + r.totalLength + ").");
            }

            long start = r.chunkOffset;
            long end = Math.min(start + r.data.length, total);
            if (end > start) {
                System.arraycopy(r.data, 0, buffer, (int) start, (int) (end - start));
                for (int i = (int) start; i < end; i++) have[i] = true;
                while (contiguous < total && have[(int) contiguous]) contiguous++;
            }
            if (progress != null) progress.onRead(contiguous, total);

            if (contiguous >= total) return buffer;
            if (end >= windowEnd) {
                stalls = 0;
                lastContiguous = contiguous;
                windowEnd = Math.min(contiguous + window, total);
                link.write(Fts.readPacingRequest(contiguous, window));
            }
        }
    }
}
