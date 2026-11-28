package app.helf.sync;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Random;

import org.junit.Test;

/**
 * The native sync against a simulated watch. These mirror the cases
 * {@code fts.test.ts} and {@code unaSync.test.ts} cover for the JS sync, so
 * the two implementations are held to the same behaviour.
 */
public class WatchSyncTest {

    private static byte[] bytes(int n, long seed) {
        byte[] b = new byte[n];
        new Random(seed).nextBytes(b);
        return b;
    }

    /** A Helf that records uploads and starts from {@code held}. */
    private static final class FakeApi implements WatchSync.Api {
        final Map<String, WatchSync.Held> held = new HashMap<>();
        final Map<String, byte[]> uploaded = new LinkedHashMap<>();
        boolean down;

        @Override
        public Map<String, WatchSync.Held> manifest() throws IOException {
            if (down) throw new IOException("connection refused");
            return held;
        }

        @Override
        public void upload(Discovery.WatchFile file, byte[] data, long crc) throws IOException {
            if (down) throw new IOException("connection refused");
            assertEquals(Fts.crc32(data), crc);
            assertEquals(file.size, data.length);
            uploaded.put(file.path, data);
            held.put(file.path, new WatchSync.Held(file.size, file.mtime));
        }
    }

    private static final WatchSync.Listener QUIET = new WatchSync.Listener() {
        @Override
        public void log(String message) {}

        @Override
        public void progress(String phase, int done, int total, long bytesDone, long bytesTotal, String current) {}
    };

    private static WatchSync.Connector connectorFor(FakeWatch watch, int version) {
        return () -> new WatchSync.Session() {
            @Override
            public FtsLink link() {
                return watch;
            }

            @Override
            public int version() {
                return version;
            }

            @Override
            public void close() {}
        };
    }

    private static WatchSync.Outcome poll(FakeWatch watch, FakeApi api) throws InterruptedException {
        return WatchSync.pollOnce(connectorFor(watch, 5), api, QUIET, () -> false);
    }

    // ------------------------------------------------------------- FTS

    @Test
    public void readsAFileAcrossManyWindows() throws Exception {
        byte[] data = bytes(236_456, 1); // a 50 Hz SleepLog chunk
        FakeWatch watch = new FakeWatch().add("/Apps/SleepLog/Sleep/20261128/045329.bin", data);
        assertArrayEquals(data, new FtsClient(watch).readFile("/Apps/SleepLog/Sleep/20261128/045329.bin"));
    }

    @Test
    public void recoversFromDroppedNotifications() throws Exception {
        byte[] data = bytes(50_000, 2);
        FakeWatch watch = new FakeWatch().add("/a.bin", data);
        Random r = new Random(3);
        watch.drop = (b, i) -> (b[0] & 0xff) == Fts.READ_DATA && r.nextInt(10) == 0;
        assertArrayEquals(data, new FtsClient(watch).readFile("/a.bin"));
    }

    @Test
    public void recoversWhenTheLastChunkOfEveryBurstIsLost() throws Exception {
        byte[] data = bytes(10_000, 4);
        FakeWatch watch = new FakeWatch().add("/a.bin", data);
        // 4096 / 201 → the 21st chunk of a burst ends the window.
        watch.drop = (b, i) -> {
            if ((b[0] & 0xff) != Fts.READ_DATA) return false;
            long offset = java.nio.ByteBuffer.wrap(b).order(java.nio.ByteOrder.LITTLE_ENDIAN).getInt(4);
            return offset == 4020 && i < 40;
        };
        assertArrayEquals(data, new FtsClient(watch).readFile("/a.bin"));
    }

    @Test
    public void readsAnEmptyFile() throws Exception {
        FakeWatch watch = new FakeWatch().add("/empty.json", new byte[0]);
        assertEquals(0, new FtsClient(watch).readFile("/empty.json").length);
    }

    @Test
    public void listsADirectory() throws Exception {
        FakeWatch watch = new FakeWatch().addText("/DailyHealth/202611/dh_20261127.json", "{}");
        List<Fts.DirEntry> entries = new FtsClient(watch).listDir("/DailyHealth/202611");
        assertEquals(1, entries.size());
        assertEquals("dh_20261127.json", entries.get(0).name);
        assertEquals(2, entries.get(0).size);
        assertEquals("1763800000000000", entries.get(0).mtime);
    }

    @Test
    public void aMissingDirectoryIsNoFile() throws Exception {
        try {
            new FtsClient(new FakeWatch()).listDir("/Nope");
            fail();
        } catch (FtsException e) {
            assertEquals(Fts.NO_FILE, e.status);
        }
    }

    @Test
    public void sendsOnlyReadRequests() throws Exception {
        FakeWatch watch = new FakeWatch()
                .add("/Apps/SleepLog/Sleep/20261128/045329.bin", bytes(9000, 5))
                .addText("/DailyHealth/202611/dh_20261127.json", "{}");
        poll(watch, new FakeApi());
        for (byte[] req : watch.requests) {
            int op = req[0] & 0xff;
            assertTrue("opcode 0x" + Integer.toHexString(op),
                    op == Fts.READ || op == Fts.READ_PACING || op == Fts.LISTDIR || op == Fts.DIGEST);
        }
    }

    @Test
    public void crcMatchesZlib() {
        assertEquals(0xcbf43926L, Fts.crc32("123456789".getBytes()));
    }

    // ----------------------------------------------------------- discover

    @Test
    public void discoversWhatTheJsSyncDoesAndSkipsTheRest() throws Exception {
        FakeWatch watch = new FakeWatch()
                .addText("/DailyHealth/202611/dh_20261127.json", "{}")
                .addText("/DailyHealth/dh.tmp", "x")
                .add("/Apps/SleepLog/Sleep/20261128/045329.bin", bytes(10, 6))
                .add("/Apps/SleepLog/Sleep/20261128/055329.part", bytes(10, 7))
                .addText("/Apps/Drinks/Log/20261126/224151.json", "{}")
                .addText("/Apps/Drinks/Log/20261126/224151.tmp", "{}")
                .addText("/Apps/Run/Activity/summary.json", "{}")
                .add("/Apps/Run/Activity/202611/a.fit", bytes(10, 8))
                .add("/Apps/Run/Activity/202611/b.fit", bytes(10, 9))
                .addText("/Apps/Run/Activity/.recording", "Activity/202611/b.fit\n")
                .addText("/Workouts/Done/w1.json", "{}")
                .addText("/Workouts/Schedule/plan.json", "{}");
        List<String> paths = new ArrayList<>();
        Discovery.Result found = Discovery.discover(new FtsClient(watch));
        assertFalse(found.recording);
        for (Discovery.WatchFile f : found.files) paths.add(f.path);
        java.util.Collections.sort(paths);
        assertEquals(List.of(
                "/Apps/Drinks/Log/20261126/224151.json",
                "/Apps/Run/Activity/202611/a.fit",
                "/Apps/Run/Activity/summary.json",
                "/Apps/SleepLog/Sleep/20261128/045329.bin",
                "/DailyHealth/202611/dh_20261127.json",
                "/Workouts/Done/w1.json"), paths);
    }

    // ------------------------------------------------------ sleep marker

    @Test
    public void theRecordingMarkerSaysTheWatchIsAsleepAndIsNeverFetched() throws Exception {
        FakeWatch watch = new FakeWatch()
                .addText("/Apps/SleepLog/Sleep/.recording", "1795899209\n")
                .add("/Apps/SleepLog/Sleep/20261128/045329.bin", bytes(10, 20));
        WatchSync.Outcome o = poll(watch, new FakeApi());
        assertTrue(o.report.watchRecording);
        assertEquals(List.of("/Apps/SleepLog/Sleep/20261128/045329.bin"), o.report.fetched);
        assertEquals(Boolean.TRUE, WatchSync.probe(connectorFor(watch, 5)));
    }

    @Test
    public void noMarkerMeansAwake() throws Exception {
        FakeWatch watch = new FakeWatch().add("/Apps/SleepLog/Sleep/20261128/045329.bin", bytes(10, 21));
        assertFalse(poll(watch, new FakeApi()).report.watchRecording);
        assertEquals(Boolean.FALSE, WatchSync.probe(connectorFor(watch, 5)));
    }

    @Test
    public void aProbeReadsNothing() throws Exception {
        FakeWatch watch = new FakeWatch()
                .addText("/Apps/SleepLog/Sleep/.recording", "1\n")
                .addText("/DailyHealth/202611/dh_20261127.json", "{}");
        WatchSync.probe(connectorFor(watch, 5));
        for (byte[] req : watch.requests) assertEquals(Fts.LISTDIR, req[0] & 0xff);
    }

    @Test
    public void aProbeThatCannotReachTheWatchSaysNotYet() throws Exception {
        WatchSync.Connector away = () -> {
            throw new WatchSync.Unreachable("away");
        };
        assertEquals(null, WatchSync.probe(away));
        assertEquals(null, WatchSync.probe(connectorFor(new FakeWatch(), 4)));
    }

    // --------------------------------------------------------------- sync

    @Test
    public void uploadsOnlyWhatHelfLacks() throws Exception {
        byte[] a = bytes(236_201, 10);
        byte[] b = bytes(236_237, 11);
        FakeWatch watch = new FakeWatch()
                .add("/Apps/SleepLog/Sleep/20261128/050330.bin", a)
                .add("/Apps/SleepLog/Sleep/20261128/051330.bin", b);
        FakeApi api = new FakeApi();
        api.held.put("/Apps/SleepLog/Sleep/20261128/050330.bin", new WatchSync.Held(a.length, "1763800000000000"));

        WatchSync.Outcome o = poll(watch, api);
        assertEquals("synced", o.kind);
        assertEquals(List.of("/Apps/SleepLog/Sleep/20261128/051330.bin"), o.report.fetched);
        assertArrayEquals(b, api.uploaded.get("/Apps/SleepLog/Sleep/20261128/051330.bin"));
        assertEquals("1 file uploaded, 2 on the watch", o.describe());

        assertEquals("nothing new, 2 on the watch", poll(watch, api).describe());
    }

    @Test
    public void aChangedMtimeIsFetchedAgain() throws Exception {
        byte[] a = bytes(100, 12);
        FakeWatch watch = new FakeWatch().add("/Workouts/w.json", a);
        FakeApi api = new FakeApi();
        api.held.put("/Workouts/w.json", new WatchSync.Held(a.length, "1"));
        assertEquals(1, poll(watch, api).report.fetched.size());
    }

    @Test
    public void aLostLinkKeepsWhatWasUploaded() throws Exception {
        FakeWatch watch = new FakeWatch()
                .add("/Apps/S/Sleep/20261128/000001.bin", bytes(300, 13))
                .add("/Apps/S/Sleep/20261128/000002.bin", bytes(300000, 14));
        FakeApi api = new FakeApi();
        // Enough requests to list everything and fetch the first file, not the second.
        watch.disconnectAfter = 14;
        WatchSync.Outcome o = poll(watch, api);
        assertEquals("unreachable", o.kind);
        assertTrue(o.message.startsWith("Lost the watch mid-sync"));
        assertEquals(List.of("/Apps/S/Sleep/20261128/000001.bin"), new ArrayList<>(api.uploaded.keySet()));
    }

    @Test
    public void helfDownIsAnError() throws Exception {
        FakeApi api = new FakeApi();
        api.down = true;
        WatchSync.Outcome o = poll(new FakeWatch(), api);
        assertEquals("error", o.kind);
        assertTrue(o.message.contains("connection refused"));
    }

    @Test
    public void anOldWatchIsUnsupported() throws Exception {
        WatchSync.Outcome o = WatchSync.pollOnce(connectorFor(new FakeWatch(), 4), new FakeApi(), QUIET, () -> false);
        assertEquals("unsupported", o.kind);
    }

    @Test
    public void anUnreachableWatchIsNotAnError() throws Exception {
        WatchSync.Connector away = () -> {
            throw new WatchSync.Unreachable("The watch did not answer");
        };
        assertEquals("unreachable", WatchSync.pollOnce(away, new FakeApi(), QUIET, () -> false).kind);
    }

    @Test
    public void aHoldStopsBetweenFiles() throws Exception {
        FakeWatch watch = new FakeWatch()
                .add("/Apps/S/Sleep/20261128/000001.bin", bytes(300, 15))
                .add("/Apps/S/Sleep/20261128/000002.bin", bytes(300, 16));
        FakeApi api = new FakeApi();
        boolean[] held = {false};
        WatchSync.Listener stopAfterFirst = new WatchSync.Listener() {
            @Override
            public void log(String message) {
                if (message.startsWith("uploaded")) held[0] = true;
            }

            @Override
            public void progress(String phase, int done, int total, long bytesDone, long bytesTotal, String current) {}
        };
        WatchSync.Outcome o = WatchSync.pollOnce(connectorFor(watch, 5), api, stopAfterFirst, () -> held[0]);
        assertEquals("synced", o.kind);
        assertTrue(o.report.cancelled);
        assertEquals(1, o.report.fetched.size());
        assertFalse(o.describe().isEmpty());
    }
}
