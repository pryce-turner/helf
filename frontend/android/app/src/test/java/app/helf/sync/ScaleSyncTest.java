package app.helf.sync;

import static app.helf.sync.BcsTest.bytes;
import static app.helf.sync.BcsTest.cat;
import static app.helf.sync.BcsTest.stamp;
import static app.helf.sync.BcsTest.u16;
import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

import org.junit.Test;

/**
 * The scale drain against a simulated BF720, as {@code WatchSyncTest} does for
 * the watch. Time is a fake clock that a silent {@code take} advances, so the
 * quiet period is exercised without waiting.
 */
public class ScaleSyncTest {

    /** A scale answering writes the way the BF720 does, from scripted replies. */
    static final class FakeScale implements ScaleSync.ScaleLink {
        long now;
        final ArrayDeque<ScaleSync.Note> queue = new ArrayDeque<>();
        final List<String> writes = new ArrayList<>();
        final List<byte[]> consents = new ArrayList<>();
        /** Everything written to the User Control Point. */
        final List<byte[]> controlPoint = new ArrayList<>();
        List<byte[]> users = Collections.singletonList(BcsTest.entry(1, 0x50, 0x54, 0x00));
        int consentVerdict = Bcs.UDS_RESP_SUCCESS;
        boolean silentConsent;
        boolean refuseStoredRequest;
        boolean disconnectAfterReplay;
        boolean missingService;
        List<byte[]> weightHistory = new ArrayList<>();
        List<byte[]> compHistory = new ArrayList<>();
        boolean closed;

        void push(UUID chr, byte[] v) {
            queue.add(new ScaleSync.Note(chr, v));
        }

        @Override
        public void subscribe(UUID service, UUID chr) {
            if (missingService && chr.equals(Bcs.BODY_COMPOSITION_CHAR)) throw new ScaleSync.ScaleException("no such service");
            if (missingService && chr.equals(Bcs.DB_CHANGE_INCREMENT_CHAR)) throw new ScaleSync.ScaleException("optional");
        }

        @Override
        public void write(UUID service, UUID chr, byte[] data) {
            writes.add(chr.toString().substring(4, 8) + ":" + hex(data));
            if (chr.equals(Bcs.BEURER_USER_LIST_CHAR) && Arrays.equals(data, Bcs.userListRequestPayload())) {
                for (byte[] u : users) push(Bcs.BEURER_USER_LIST_CHAR, u);
                push(Bcs.BEURER_USER_LIST_CHAR, bytes(0x01));
            } else if (chr.equals(Bcs.USER_CONTROL_POINT_CHAR)) {
                controlPoint.add(data);
                if (!silentConsent) push(Bcs.USER_CONTROL_POINT_CHAR, bytes(0x20, data[0], consentVerdict));
            } else if (chr.equals(Bcs.BEURER_REQUEST_STORED_CHAR)) {
                if (refuseStoredRequest) throw new ScaleSync.ScaleException("write refused");
                for (byte[] w : weightHistory) push(Bcs.WEIGHT_MEASUREMENT_CHAR, w);
                for (byte[] c : compHistory) push(Bcs.BODY_COMPOSITION_CHAR, c);
            }
        }

        @Override
        public ScaleSync.Note take(long timeoutMs) {
            ScaleSync.Note n = queue.poll();
            if (n != null) {
                now += 50;
                return n;
            }
            now += timeoutMs;
            if (disconnectAfterReplay) throw new ScaleSync.Disconnected("hung up");
            return null;
        }

        @Override
        public void close() {
            closed = true;
        }
    }

    static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    static final class FakeApi implements ScaleSync.Api {
        boolean down;
        boolean uploadFails;
        final List<List<String>> uploads = new ArrayList<>();

        @Override
        public void reachable() throws IOException {
            if (down) throw new IOException("connection refused");
        }

        @Override
        public ScaleSync.Uploaded upload(List<String> readingsJson) throws IOException {
            if (uploadFails) throw new IOException("HTTP 500");
            uploads.add(new ArrayList<>(readingsJson));
            return new ScaleSync.Uploaded(readingsJson.size(), readingsJson.size(), 0);
        }
    }

    static final class MemStore implements ScaleSync.Store {
        Set<String> pending = new LinkedHashSet<>();

        @Override
        public Set<String> loadPending() {
            return new LinkedHashSet<>(pending);
        }

        @Override
        public void savePending(Set<String> readingsJson) {
            pending = new LinkedHashSet<>(readingsJson);
        }
    }

    static byte[] stampedWeight(int h, int raw) {
        return cat(new int[] {0x03}, u16(raw), stamp(2026, 8, 20, h, 0, 0));
    }

    static byte[] stampedComp(int h, int raw) {
        return cat(u16(0x0001 | 0x0002 | 0x0400), u16(185), stamp(2026, 8, 20, h, 0, 0), u16(raw));
    }

    static FakeScale scaleWithTwoWeighings() {
        FakeScale s = new FakeScale();
        s.weightHistory = Arrays.asList(stampedWeight(7, 18840), stampedWeight(9, 18900));
        s.compHistory = Arrays.asList(stampedComp(7, 18840), stampedComp(9, 18900));
        return s;
    }

    private ScaleSync.Outcome run(FakeScale scale, FakeApi api, MemStore store) throws InterruptedException {
        return ScaleSync.sync(scale, 0x1234, api, store, () -> scale.now, m -> {});
    }

    @Test
    public void drainsTheHistoryAndUploadsIt() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        FakeApi api = new FakeApi();
        MemStore store = new MemStore();
        ScaleSync.Outcome o = run(scale, api, store);

        assertEquals("synced", o.kind);
        assertEquals(2, o.readings);
        assertEquals(1, api.uploads.size());
        assertTrue(api.uploads.get(0).get(0).contains("\"timestamp\":\"2026-08-20T07:00:00\""));
        assertTrue(api.uploads.get(0).get(1).contains("\"timestamp\":\"2026-08-20T09:00:00\""));
        assertTrue("nothing left pending", store.pending.isEmpty());
        // The vendor write that releases the history was made.
        assertTrue(scale.writes.contains("0006:00"));
    }

    @Test
    public void onlyEverConsentsToP01AndNeverRegisters() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        run(scale, new FakeApi(), new MemStore());
        assertEquals(1, scale.controlPoint.size());
        // [CONSENT, slot 1, code LE]: opcode 0x01 (REGISTER_NEW_USER) never appears.
        assertArrayEquals(bytes(0x02, 0x01, 0x34, 0x12), scale.controlPoint.get(0));
    }

    @Test
    public void refusesWithoutConsentingWhenThereIsNoP01() throws Exception {
        FakeScale scale = new FakeScale();
        scale.users = Collections.singletonList(BcsTest.entry(2, 0x41, 0x42, 0x00));
        ScaleSync.Outcome o = run(scale, new FakeApi(), new MemStore());
        assertEquals("error", o.kind);
        assertTrue(o.message, o.message.contains("no P01") && o.message.contains("P02"));
        assertTrue("no consent, no register", scale.controlPoint.isEmpty());
    }

    @Test
    public void anEmptyScaleIsAnErrorNotAReasonToRegister() throws Exception {
        FakeScale scale = new FakeScale();
        scale.users = Collections.singletonList(bytes(0x02));
        ScaleSync.Outcome o = run(scale, new FakeApi(), new MemStore());
        assertEquals("error", o.kind);
        assertTrue(o.message.contains("Create P01 on the scale itself"));
        assertTrue(scale.controlPoint.isEmpty());
    }

    @Test
    public void aRefusedCodeMakesTheScaleShowItsOwnAndStops() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        scale.consentVerdict = Bcs.UDS_RESP_USER_NOT_AUTHORIZED;
        FakeApi api = new FakeApi();
        ScaleSync.Outcome o = run(scale, api, new MemStore());
        assertEquals("error", o.kind);
        assertTrue(o.message.toLowerCase().contains("display"));
        assertTrue(scale.writes.contains("0001:11"));
        assertFalse("stored readings never requested", scale.writes.contains("0006:00"));
        assertTrue(api.uploads.isEmpty());
    }

    @Test
    public void aSilentScaleCountsAsConsentedLikeTheWebDrain() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        scale.silentConsent = true;
        ScaleSync.Outcome o = run(scale, new FakeApi(), new MemStore());
        assertEquals("synced", o.kind);
        assertEquals(2, o.readings);
    }

    @Test
    public void writesP01sOwnProfileAfterConsent() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        run(scale, new FakeApi(), new MemStore());
        int consent = scale.writes.indexOf("2a9f:02013412");
        int dob = scale.writes.indexOf("2a85:c2070311");
        assertTrue(consent >= 0 && dob > consent);
        assertTrue(scale.writes.contains("2a8c:00"));
        assertTrue(scale.writes.contains("2a8e:b200"));
        assertTrue(scale.writes.contains("2a99:01000000"));
        assertTrue(scale.writes.indexOf("0006:00") > dob);
    }

    @Test
    public void doesNotTouchTheScaleWhenHelfIsUnreachable() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        FakeApi api = new FakeApi();
        api.down = true;
        ScaleSync.Outcome o = run(scale, api, new MemStore());
        assertEquals("error", o.kind);
        assertTrue(o.message.contains("still on it"));
        assertTrue("no write before the destination is known good", scale.writes.isEmpty());
    }

    @Test
    public void keepsADrainThatCouldNotBeUploadedAndSendsItNextTime() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        FakeApi api = new FakeApi();
        api.uploadFails = true;
        MemStore store = new MemStore();
        ScaleSync.Outcome o = run(scale, api, store);
        assertEquals("error", o.kind);
        assertEquals(2, store.pending.size());

        // Next time the scale is empty (it never sends a drain twice), Helf is back.
        api.uploadFails = false;
        FakeScale empty = new FakeScale();
        ScaleSync.Outcome again = run(empty, api, store);
        assertEquals("synced", again.kind);
        assertEquals(2, again.readings);
        assertTrue(store.pending.isEmpty());
        assertEquals(2, api.uploads.get(0).size());
    }

    @Test
    public void aReplayedHistoryDoesNotDoubleThePendingSet() throws Exception {
        FakeApi api = new FakeApi();
        api.uploadFails = true;
        MemStore store = new MemStore();
        run(scaleWithTwoWeighings(), api, store);
        run(scaleWithTwoWeighings(), api, store);
        assertEquals(2, store.pending.size());
    }

    @Test
    public void anEmptyScaleIsASuccessNotAHang() throws Exception {
        FakeScale scale = new FakeScale();
        FakeApi api = new FakeApi();
        ScaleSync.Outcome o = run(scale, api, new MemStore());
        assertEquals("synced", o.kind);
        assertEquals(0, o.readings);
        assertEquals("nothing new on the scale", o.describe());
        assertTrue(api.uploads.isEmpty());
        // Ended on the first-packet wait, not the 45 s ceiling.
        assertTrue(scale.now < ScaleSync.DRAIN_TIMEOUT_MS);
    }

    @Test
    public void theReplayEndsAfterTheQuietPeriodNotTheCeiling() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        run(scale, new FakeApi(), new MemStore());
        assertTrue(scale.now < 20_000);
    }

    @Test
    public void aScaleThatHangsUpAfterItsReplayStillCountsAsDrained() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        scale.disconnectAfterReplay = true;
        ScaleSync.Outcome o = run(scale, new FakeApi(), new MemStore());
        assertEquals("synced", o.kind);
        assertEquals(2, o.readings);
    }

    @Test
    public void aMissingMeasurementServiceIsAnErrorNotAWeightOnlyDrain() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        scale.missingService = true;
        ScaleSync.Outcome o = run(scale, new FakeApi(), new MemStore());
        assertEquals("error", o.kind);
        assertTrue(o.message.contains("would not expose"));
    }

    @Test
    public void aRefusedStoredReadingsRequestIsAnError() throws Exception {
        FakeScale scale = scaleWithTwoWeighings();
        scale.refuseStoredRequest = true;
        ScaleSync.Outcome o = run(scale, new FakeApi(), new MemStore());
        assertEquals("error", o.kind);
        assertTrue(o.message.contains("stored readings"));
    }

    @Test
    public void recognisesTheScaleByNameOrService() {
        assertTrue(ScaleSync.isScale("BF720", null));
        assertTrue(ScaleSync.isScale("bf720-1234", Collections.<UUID>emptyList()));
        assertTrue(ScaleSync.isScale(null, Collections.singletonList(Bcs.WEIGHT_SCALE_SERVICE)));
        assertTrue(ScaleSync.isScale("x", Collections.singletonList(Bcs.BODY_COMPOSITION_SERVICE)));
        assertFalse(ScaleSync.isScale("UNA Watch", Collections.singletonList(Bcs.uuid(0x180f))));
        assertFalse(ScaleSync.isScale(null, null));
    }
}
