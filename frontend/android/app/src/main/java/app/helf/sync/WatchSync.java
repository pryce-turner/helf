package app.helf.sync;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * One poll: connect, list, diff against Helf's manifest, fetch, verify, upload.
 *
 * A port of {@code syncOnce} / {@code pollOnce} in
 * {@code frontend/src/lib/unaSync.ts}, which stays the reference. The phone
 * holds no state: what has been uploaded is the server's manifest, read fresh
 * every poll. Each file is uploaded as soon as it verifies, so a link lost
 * halfway keeps everything before it.
 *
 * Pure Java over {@link FtsLink} and {@link Api}, so it runs under JVM tests.
 */
public final class WatchSync {
    private WatchSync() {}

    /** Below this the watch has no DIGEST, so nothing can be verified. */
    public static final int MIN_FTS_VERSION = 5;

    public static final class Held {
        final long size;
        final String mtime;

        public Held(long size, String mtime) {
            this.size = size;
            this.mtime = mtime;
        }
    }

    public interface Api {
        Map<String, Held> manifest() throws IOException;

        void upload(Discovery.WatchFile file, byte[] bytes, long crc) throws IOException;
    }

    /** An open link to the watch. Always closed by {@link #pollOnce}. */
    public interface Session extends AutoCloseable {
        FtsLink link();

        int version();

        @Override
        void close();
    }

    public interface Connector {
        /** Throws {@link Unreachable} when the watch does not answer. */
        Session connect() throws InterruptedException;
    }

    /** No watch remembered on this phone. */
    public static class NotPaired extends Exception {
        public NotPaired(String message) {
            super(message);
        }
    }

    /** Out of range, asleep, or another device holds the watch's only connection. */
    public static class Unreachable extends RuntimeException {
        public Unreachable(String message) {
            super(message);
        }
    }

    public interface Listener {
        void log(String message);

        /** {@code phase} is "listing" or "fetching"; current may be null. */
        void progress(String phase, int done, int total, long bytesDone, long bytesTotal, String current);
    }

    /** Asked between files; true stops the run early (a hold for an app install, or Stop). */
    public interface Cancel {
        boolean requested();
    }

    public static final class Skipped {
        public final String path;
        public final String reason;

        Skipped(String path, String reason) {
            this.path = path;
            this.reason = reason;
        }
    }

    public static final class Report {
        public int listed;
        public int unchanged;
        public final List<String> fetched = new ArrayList<>();
        public final List<Skipped> skipped = new ArrayList<>();
        /** Stopped between files before the list was done; the rest come next poll. */
        public boolean cancelled;
        /** The watch had the recording marker when listed: still asleep. */
        public boolean watchRecording;
    }

    public static final class Outcome {
        /** synced, unpaired, unreachable, unsupported or error: the JS PollOutcome kinds. */
        public final String kind;
        public final long at;
        public final String message;
        public final Report report;

        Outcome(String kind, String message, Report report) {
            this.kind = kind;
            this.at = System.currentTimeMillis();
            this.message = message;
            this.report = report;
        }

        /** The same one-liner the JS runner shows ({@code describe()} in watchSyncRunner.ts). */
        public String describe() {
            if (!"synced".equals(kind)) return message;
            int n = report.fetched.size();
            StringBuilder s = new StringBuilder();
            s.append(n == 0 ? "nothing new" : n + " file" + (n == 1 ? "" : "s") + " uploaded");
            s.append(", ").append(report.listed).append(" on the watch");
            if (!report.skipped.isEmpty()) s.append(", ").append(report.skipped.size()).append(" skipped");
            if (report.cancelled) s.append(", paused (the rest next time)");
            return s.toString();
        }
    }

    static boolean needsFetch(Discovery.WatchFile f, Map<String, Held> held) {
        Held known = held.get(f.path);
        return known == null || known.size != f.size || !known.mtime.equals(f.mtime);
    }

    private static final class Verified {
        byte[] bytes;
        long crc;
        String reason;
    }

    /** Fetch and check against the watch's own CRC, retrying once on a mismatch. */
    private static Verified fetchVerified(FtsClient client, Discovery.WatchFile file, FtsClient.Progress onRead)
            throws InterruptedException {
        Verified v = new Verified();
        for (int attempt = 0; attempt < 2; attempt++) {
            byte[] bytes = client.readFile(file.path, onRead);
            if (bytes.length != file.size) {
                v.reason = "size changed (" + file.size + " → " + bytes.length + ")";
                return v;
            }
            FtsClient.Digest digest = client.digest(file.path);
            long crc = Fts.crc32(bytes);
            if (digest.fileSize == bytes.length && digest.crc32 == crc) {
                v.bytes = bytes;
                v.crc = crc;
                return v;
            }
            v.reason = "CRC mismatch (watch " + Long.toHexString(digest.crc32) + ", read " + Long.toHexString(crc) + ")";
        }
        return v;
    }

    public static Report syncOnce(FtsClient client, Api api, Listener listener, Cancel cancel)
            throws InterruptedException, IOException {
        listener.progress("listing", 0, 0, 0, 0, null);
        Map<String, Held> held = api.manifest();
        Discovery.Result found = Discovery.discover(client);
        List<Discovery.WatchFile> listed = found.files;
        List<Discovery.WatchFile> todo = new ArrayList<>();
        for (Discovery.WatchFile f : listed) if (needsFetch(f, held)) todo.add(f);
        listener.log(listed.size() + " files on the watch, " + todo.size() + " new or changed");

        long bytesTotal = 0;
        for (Discovery.WatchFile f : todo) bytesTotal += f.size;
        Report report = new Report();
        report.listed = listed.size();
        report.watchRecording = found.recording;
        report.unchanged = listed.size() - todo.size();

        int done = 0;
        long bytesBefore = 0;
        listener.progress("fetching", 0, todo.size(), 0, bytesTotal, null);
        for (Discovery.WatchFile file : todo) {
            if (cancel.requested()) {
                report.cancelled = true;
                break;
            }
            final int doneNow = done;
            final long before = bytesBefore;
            final long totalBytes = bytesTotal;
            final int count = todo.size();
            listener.progress("fetching", doneNow, count, before, totalBytes, file.path);
            try {
                Verified v;
                try {
                    v = fetchVerified(client, file, (received, total) -> listener.progress(
                            "fetching", doneNow, count, Math.min(totalBytes, before + received), totalBytes, file.path));
                } catch (FtsException.Disconnected e) {
                    throw e;
                } catch (FtsException e) {
                    report.skipped.add(new Skipped(file.path, e.getMessage()));
                    continue;
                }
                if (v.bytes == null) {
                    report.skipped.add(new Skipped(file.path, v.reason));
                    listener.log("skipped " + file.path + ": " + v.reason);
                    continue;
                }
                api.upload(file, v.bytes, v.crc);
                report.fetched.add(file.path);
                listener.log("uploaded " + file.path + " (" + file.size + " bytes)");
            } finally {
                done++;
                bytesBefore += file.size;
            }
        }
        return report;
    }

    /** Connect, check the version, sync, close. Never throws except on interrupt. */
    public static Outcome pollOnce(Connector connector, Api api, Listener listener, Cancel cancel)
            throws InterruptedException {
        Session session;
        try {
            session = connector.connect();
        } catch (Unreachable e) {
            return new Outcome("unreachable", e.getMessage(), null);
        } catch (RuntimeException e) {
            return new Outcome("error", String.valueOf(e.getMessage()), null);
        }
        try {
            if (session.version() < MIN_FTS_VERSION) {
                return new Outcome("unsupported", "The watch speaks FTS version " + session.version()
                        + "; DIGEST needs " + MIN_FTS_VERSION
                        + ", so nothing could be verified. Update the watch firmware.", null);
            }
            Report report = syncOnce(new FtsClient(session.link()), api, listener, cancel);
            return new Outcome("synced", null, report);
        } catch (FtsException.Disconnected e) {
            return new Outcome("unreachable", "Lost the watch mid-sync: " + e.getMessage(), null);
        } catch (IOException e) {
            return new Outcome("error", "Helf did not answer: " + e.getMessage(), null);
        } catch (RuntimeException e) {
            return new Outcome("error", String.valueOf(e.getMessage()), null);
        } finally {
            session.close();
        }
    }

    /**
     * A probe: connect, look for the recording marker, disconnect. Seconds of
     * Bluetooth and no reads, so it can run hourly through the day. Returns
     * true/false, or null when the watch could not be asked (out of range,
     * an old watch, a failure), which callers treat as "not yet".
     */
    public static Boolean probe(Connector connector) throws InterruptedException {
        Session session;
        try {
            session = connector.connect();
        } catch (RuntimeException e) {
            return null;
        }
        try {
            if (session.version() < MIN_FTS_VERSION) return null;
            return Discovery.isRecording(new FtsClient(session.link()));
        } catch (RuntimeException e) {
            return null;
        } finally {
            session.close();
        }
    }

    /** The not-paired case, for callers that know before connecting. */
    public static Outcome unpaired(String message) {
        return new Outcome("unpaired", message, null);
    }
}
