package app.helf.sync;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

/**
 * What on the watch is worth fetching. A port of {@code discover()} in
 * {@code frontend/src/lib/unaSync.ts}, which stays the reference: the same
 * folders, the same name patterns, the same skips (today's {@code dh.tmp}, a
 * SleepLog {@code .part}, the {@code .fit} being recorded, {@code /Workouts/Schedule}).
 */
public final class Discovery {
    private Discovery() {}

    public static final class WatchFile {
        public final String path;
        public final long size;
        public final String mtime;

        public WatchFile(String path, long size, String mtime) {
            this.path = path;
            this.size = size;
            this.mtime = mtime;
        }
    }

    private static final Pattern MONTH_DIR = Pattern.compile("^\\d{6}$");
    private static final Pattern DAILY_FILE = Pattern.compile("^dh_\\d{8}\\.json$");
    private static final Pattern DAY_DIR = Pattern.compile("^\\d{8}$");
    private static final Pattern SLEEP_CHUNK = Pattern.compile("^\\d{6}(-\\d+)?\\.bin$");
    private static final Pattern DRINK_EVENT = Pattern.compile("^\\d{6}(-\\d+)?\\.json$");

    private static String join(String dir, String name) {
        return dir.endsWith("/") ? dir + name : dir + "/" + name;
    }

    private static WatchFile asFile(String dir, Fts.DirEntry e) {
        return new WatchFile(join(dir, e.name), e.size, e.mtime);
    }

    /** LISTDIR that treats "no such directory" as empty. */
    private static List<Fts.DirEntry> listOrEmpty(FtsClient client, String path) throws InterruptedException {
        try {
            return client.listDir(path);
        } catch (FtsException e) {
            if (!(e instanceof FtsException.Disconnected) && e.status == Fts.NO_FILE) return Collections.emptyList();
            throw e;
        }
    }

    private static void dailyHealth(FtsClient client, List<WatchFile> out) throws InterruptedException {
        for (Fts.DirEntry month : listOrEmpty(client, "/DailyHealth")) {
            if (!month.isDir || !MONTH_DIR.matcher(month.name).matches()) continue;
            String dir = "/DailyHealth/" + month.name;
            for (Fts.DirEntry e : listOrEmpty(client, dir)) {
                if (!e.isDir && DAILY_FILE.matcher(e.name).matches()) out.add(asFile(dir, e));
            }
        }
    }

    /** Sleep Log keeps this in its Sleep folder exactly while recording (plan 0025 §12). */
    public static final String RECORDING_MARKER = ".recording";

    private static boolean hasMarker(List<Fts.DirEntry> entries) {
        for (Fts.DirEntry e : entries) if (!e.isDir && e.name.equals(RECORDING_MARKER)) return true;
        return false;
    }

    /**
     * Day folders under {@code base}, files matching {@code pattern} in each.
     * Returns whether {@code base} holds the recording marker.
     */
    private static boolean dayFiles(FtsClient client, String base, Pattern pattern, List<WatchFile> out)
            throws InterruptedException {
        List<Fts.DirEntry> days = listOrEmpty(client, base);
        for (Fts.DirEntry day : days) {
            if (!day.isDir || !DAY_DIR.matcher(day.name).matches()) continue;
            String dir = base + "/" + day.name;
            for (Fts.DirEntry f : listOrEmpty(client, dir)) {
                if (!f.isDir && pattern.matcher(f.name).matches()) out.add(asFile(dir, f));
            }
        }
        return hasMarker(days);
    }

    /** The app-relative {@code .fit} being recorded, from {@code Activity/.recording}, or null. */
    private static String recordingPath(FtsClient client, String appDir, List<Fts.DirEntry> activity)
            throws InterruptedException {
        boolean marker = false;
        for (Fts.DirEntry e : activity) if (!e.isDir && e.name.equals(".recording")) marker = true;
        if (!marker) return null;
        try {
            String text = new String(client.readFile(appDir + "/Activity/.recording"), StandardCharsets.UTF_8);
            String first = text.split("\n", -1)[0].trim();
            return first.isEmpty() ? null : join(appDir, first.replaceFirst("^/+", ""));
        } catch (FtsException.Disconnected e) {
            throw e;
        } catch (FtsException e) {
            return null;
        }
    }

    /** Returns whether any app's Sleep folder holds the recording marker. */
    private static boolean apps(FtsClient client, List<WatchFile> out) throws InterruptedException {
        boolean recording = false;
        for (Fts.DirEntry app : listOrEmpty(client, "/Apps")) {
            if (!app.isDir) continue;
            String appDir = "/Apps/" + app.name;
            recording |= dayFiles(client, appDir + "/Sleep", SLEEP_CHUNK, out);
            dayFiles(client, appDir + "/Log", DRINK_EVENT, out);
            String activityDir = appDir + "/Activity";
            List<Fts.DirEntry> activity = listOrEmpty(client, activityDir);
            if (activity.isEmpty()) continue;
            String recordingFit = recordingPath(client, appDir, activity);
            for (Fts.DirEntry e : activity) {
                if (!e.isDir && e.name.endsWith(".json")) out.add(asFile(activityDir, e));
                if (!e.isDir || !MONTH_DIR.matcher(e.name).matches()) continue;
                String monthDir = activityDir + "/" + e.name;
                for (Fts.DirEntry f : listOrEmpty(client, monthDir)) {
                    WatchFile file = asFile(monthDir, f);
                    if (!f.isDir && f.name.endsWith(".fit") && !file.path.equals(recordingFit)) out.add(file);
                }
            }
        }
        return recording;
    }

    private static void workouts(FtsClient client, String dir, List<WatchFile> out) throws InterruptedException {
        for (Fts.DirEntry e : listOrEmpty(client, dir)) {
            if (e.isDir) {
                // Planned workouts a phone pushed to the watch: inputs, not records.
                if (dir.equals("/Workouts") && e.name.equals("Schedule")) continue;
                workouts(client, join(dir, e.name), out);
            } else {
                out.add(asFile(dir, e));
            }
        }
    }

    public static final class Result {
        public final List<WatchFile> files;
        /** The watch is recording sleep right now. */
        public final boolean recording;

        Result(List<WatchFile> files, boolean recording) {
            this.files = files;
            this.recording = recording;
        }
    }

    public static Result discover(FtsClient client) throws InterruptedException {
        List<WatchFile> out = new ArrayList<>();
        dailyHealth(client, out);
        boolean recording = apps(client, out);
        workouts(client, "/Workouts", out);
        return new Result(out, recording);
    }

    /** Only whether the watch is recording: a LISTDIR per app, nothing read. */
    public static boolean isRecording(FtsClient client) throws InterruptedException {
        for (Fts.DirEntry app : listOrEmpty(client, "/Apps")) {
            if (app.isDir && hasMarker(listOrEmpty(client, "/Apps/" + app.name + "/Sleep"))) return true;
        }
        return false;
    }
}
