package app.helf.sync;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.BooleanSupplier;

/**
 * One drain of the Beurer BF720, in native code (plan 0029).
 *
 * A port of {@code drainScale} in {@code frontend/src/lib/scale.ts}, which
 * stays the reference for behaviour: attach to slot P01 only, consent with the
 * stored code, release the stored readings with Beurer's vendor write, call
 * the replay finished after a quiet period, never register a user. Pure Java
 * over {@link ScaleLink}, {@link Api} and {@link Store}, so it runs under JVM
 * tests; the Bluetooth plumbing is {@code ScaleGattLink}.
 *
 * Two things differ from the web drain, both because nobody is watching:
 * a drain the scale has handed over is **kept on the phone** until Helf has
 * accepted it (the scale never sends it twice), and the server is asked
 * whether it is reachable before the first write to the scale, as the page
 * does.
 */
public final class ScaleSync {
    private ScaleSync() {}

    /** The only slot Helf touches (SCALE_SLOT in scale.ts). */
    public static final int SCALE_SLOT = 1;

    public static final long QUIET_PERIOD_MS = 2_500;
    public static final long FIRST_PACKET_MS = 8_000;
    public static final long CONSENT_RESPONSE_MS = 5_000;
    public static final long DRAIN_TIMEOUT_MS = 45_000;
    public static final long USER_LIST_TIMEOUT_MS = 5_000;

    /** A notification from the scale: which characteristic, and its bytes. */
    public static final class Note {
        public final UUID characteristic;
        public final byte[] value;

        public Note(UUID characteristic, byte[] value) {
            this.characteristic = characteristic;
            this.value = value;
        }
    }

    /** The scale refused or could not do something; the message says what to do. */
    public static class ScaleException extends RuntimeException {
        public ScaleException(String message) {
            super(message);
        }
    }

    /** The link dropped. Ends the replay quietly; anywhere earlier it is an error. */
    public static class Disconnected extends ScaleException {
        public Disconnected(String message) {
            super(message);
        }
    }

    /** The scale did not answer a direct connect (asleep, out of range, held by another phone). */
    public static class Unreachable extends RuntimeException {
        public Unreachable(String message) {
            super(message);
        }
    }

    /** A connected, service-discovered link to the scale. */
    public interface ScaleLink extends AutoCloseable {
        /** Turn on notifications (or indications) for a characteristic. Throws ScaleException. */
        void subscribe(UUID service, UUID characteristic) throws InterruptedException;

        /** Write with response. Throws ScaleException. */
        void write(UUID service, UUID characteristic, byte[] data) throws InterruptedException;

        /** The next notification, or null after {@code timeoutMs}. Throws Disconnected. */
        Note take(long timeoutMs) throws InterruptedException;

        @Override
        void close();
    }

    public interface Clock {
        long nowMs();
    }

    public static final class Uploaded {
        public final int received, imported, skipped;

        public Uploaded(int received, int imported, int skipped) {
            this.received = received;
            this.imported = imported;
            this.skipped = skipped;
        }
    }

    public interface Api {
        /** Throws IOException unless Helf answers: asked before the scale is written to. */
        void reachable() throws IOException;

        /** POST the readings (JSON objects, as {@link Bcs.Reading#toJson}) to /sync/scale. */
        Uploaded upload(List<String> readingsJson) throws IOException;
    }

    /** Readings drained but not yet accepted by Helf, so a failed upload loses nothing. */
    public interface Store {
        Set<String> loadPending();

        void savePending(Set<String> readingsJson);
    }

    public interface Listener {
        void log(String message);
    }

    public static final class Outcome {
        /** synced, unpaired, unreachable or error: like the watch's outcome kinds. */
        public final String kind;
        public final long at;
        public final String message;
        public final int readings;
        public final int imported;
        public final int skipped;

        public Outcome(String kind, long at, String message, int readings, int imported, int skipped) {
            this.kind = kind;
            this.at = at;
            this.message = message;
            this.readings = readings;
            this.imported = imported;
            this.skipped = skipped;
        }

        public String describe() {
            if (!"synced".equals(kind)) return message;
            if (readings == 0) return "nothing new on the scale";
            return readings + " reading" + (readings == 1 ? "" : "s") + ", " + imported + " new";
        }
    }

    public static final class Result {
        public final List<Bcs.Reading> readings;
        public final int weightPackets;
        public final int compositionPackets;

        Result(List<Bcs.Reading> readings, int weightPackets, int compositionPackets) {
            this.readings = readings;
            this.weightPackets = weightPackets;
            this.compositionPackets = compositionPackets;
        }
    }

    /** Whether an advertisement is the BF720: its name prefix or either SIG scale service. */
    public static boolean isScale(String name, List<UUID> services) {
        if (name != null && name.toUpperCase(java.util.Locale.ROOT).startsWith("BF720")) return true;
        return services != null
                && (services.contains(Bcs.WEIGHT_SCALE_SERVICE) || services.contains(Bcs.BODY_COMPOSITION_SERVICE));
    }

    /**
     * Drain, then upload. Never throws for a scale or server fault: those are
     * outcomes. The link is not closed here.
     */
    public static Outcome sync(ScaleLink link, int consentCode, Api api, Store store, Clock clock, Listener listener)
            throws InterruptedException {
        try {
            api.reachable();
        } catch (IOException e) {
            return new Outcome("error", clock.nowMs(),
                    "Helf is unreachable (" + e.getMessage() + "). The scale was not read, so its readings are still on it.",
                    0, 0, 0);
        }

        Result drained;
        try {
            drained = drain(link, consentCode, clock, listener);
        } catch (ScaleException e) {
            return new Outcome("error", clock.nowMs(), e.getMessage(), 0, 0, 0);
        }
        listener.log(drained.weightPackets + " weight and " + drained.compositionPackets
                + " body composition packets, " + drained.readings.size() + " readings.");
        if (drained.weightPackets > 0 && drained.compositionPackets == 0) {
            listener.log("The scale sent weight but no body composition: check P01's profile on the scale.");
        }

        Set<String> pending = new LinkedHashSet<>(store.loadPending());
        for (Bcs.Reading r : drained.readings) pending.add(r.toJson());
        // Written before the upload: the scale will not send these again.
        store.savePending(pending);
        if (pending.isEmpty()) return new Outcome("synced", clock.nowMs(), null, 0, 0, 0);

        try {
            Uploaded up = api.upload(new ArrayList<>(pending));
            store.savePending(new LinkedHashSet<>());
            return new Outcome("synced", clock.nowMs(), null, up.received, up.imported, up.skipped);
        } catch (IOException e) {
            return new Outcome("error", clock.nowMs(),
                    "Read " + drained.readings.size() + " readings but Helf did not take them (" + e.getMessage()
                            + "). They are kept on this phone and will be sent next time.",
                    pending.size(), 0, 0);
        }
    }

    private static final class State {
        final List<Bcs.Packet> packets = new ArrayList<>();
        final List<Bcs.UserEntry> users = new ArrayList<>();
        boolean listDone;
        Bcs.ControlPointResponse verdict;
        int weightPackets, compositionPackets;
    }

    /** Applies one notification; true when it was a measurement packet. */
    private static boolean handle(Note n, State s) {
        if (Bcs.WEIGHT_MEASUREMENT_CHAR.equals(n.characteristic)) {
            Bcs.WeightPacket m = Bcs.parseWeightMeasurement(n.value);
            if (m != null) {
                s.packets.add(new Bcs.Packet(m, null));
                s.weightPackets++;
            }
            return true;
        }
        if (Bcs.BODY_COMPOSITION_CHAR.equals(n.characteristic)) {
            Bcs.CompositionPacket m = Bcs.parseBodyComposition(n.value);
            if (m != null) {
                s.packets.add(new Bcs.Packet(null, m));
                s.compositionPackets++;
            }
            return true;
        }
        if (Bcs.USER_CONTROL_POINT_CHAR.equals(n.characteristic)) {
            Bcs.ControlPointResponse r = Bcs.parseUserControlPointResponse(n.value);
            if (r != null && r.requestOpcode == Bcs.UDS_CONSENT && s.verdict == null) s.verdict = r;
        } else if (Bcs.BEURER_USER_LIST_CHAR.equals(n.characteristic)) {
            Bcs.UserListEvent e = Bcs.parseScaleUserList(n.value);
            if (e != null) {
                if ("user".equals(e.kind)) s.users.add(e.user);
                else s.listDone = true;
            }
        }
        return false;
    }

    private static boolean waitFor(ScaleLink link, State s, Clock clock, BooleanSupplier done, long timeoutMs)
            throws InterruptedException {
        long deadline = clock.nowMs() + timeoutMs;
        for (;;) {
            if (done.getAsBoolean()) return true;
            long left = deadline - clock.nowMs();
            if (left <= 0) return false;
            Note n = link.take(left);
            if (n != null) handle(n, s);
        }
    }

    /** {@code drainScale}, steps in the same order and for the same reasons. */
    public static Result drain(ScaleLink link, int consentCode, Clock clock, Listener listener)
            throws InterruptedException {
        State s = new State();

        subscribeRequired(link, Bcs.WEIGHT_SCALE_SERVICE, Bcs.WEIGHT_MEASUREMENT_CHAR);
        subscribeRequired(link, Bcs.BODY_COMPOSITION_SERVICE, Bcs.BODY_COMPOSITION_CHAR);
        // The control point goes on before consent is written or the reply is lost.
        subscribeOptional(link, Bcs.USER_DATA_SERVICE, Bcs.USER_CONTROL_POINT_CHAR);
        subscribeOptional(link, Bcs.USER_DATA_SERVICE, Bcs.DB_CHANGE_INCREMENT_CHAR);
        subscribeRequired(link, Bcs.BEURER_SERVICE, Bcs.BEURER_USER_LIST_CHAR);

        // Best effort: a wrong clock on the scale stamps its history wrongly.
        try {
            link.write(Bcs.CURRENT_TIME_SERVICE, Bcs.CURRENT_TIME_CHAR,
                    Bcs.currentTimePayload(java.util.Calendar.getInstance()));
        } catch (ScaleException e) {
            if (e instanceof Disconnected) throw e;
        }

        link.write(Bcs.BEURER_SERVICE, Bcs.BEURER_USER_LIST_CHAR, Bcs.userListRequestPayload());
        waitFor(link, s, clock, () -> s.listDone, USER_LIST_TIMEOUT_MS);

        Bcs.UserEntry p01 = null;
        for (Bcs.UserEntry u : s.users) if (u.index == SCALE_SLOT) p01 = u;
        if (p01 == null) {
            // Fatal, never routed around: the alternative is registering a slot.
            if (s.users.isEmpty()) {
                throw new ScaleException("This scale has no users set up. Create P01 on the scale itself, then pair again - Helf will not create one for you.");
            }
            StringBuilder have = new StringBuilder();
            for (Bcs.UserEntry u : s.users) {
                if (have.length() > 0) have.append(", ");
                have.append("P0").append(u.index);
            }
            throw new ScaleException("This scale has no P01 - it holds " + have
                    + ". Helf only ever reads P01. Set P01 up on the scale itself.");
        }

        // The verdict is awaited but not required: firmware that consents
        // silently stays usable; only an explicit refusal is acted on.
        s.verdict = null;
        try {
            link.write(Bcs.USER_DATA_SERVICE, Bcs.USER_CONTROL_POINT_CHAR, Bcs.consentPayload(SCALE_SLOT, consentCode));
        } catch (Disconnected e) {
            throw e;
        } catch (ScaleException e) {
            throw new ScaleException("The scale does not expose a User Data Service, so there is no slot to consent to.");
        }
        waitFor(link, s, clock, () -> s.verdict != null, CONSENT_RESPONSE_MS);
        if (s.verdict != null && s.verdict.value != Bcs.UDS_RESP_SUCCESS) {
            // Make the scale print its own code: the only way to recover one.
            try {
                link.write(Bcs.BEURER_SERVICE, Bcs.BEURER_USER_LIST_CHAR, Bcs.pinDisplayPayload(SCALE_SLOT));
            } catch (ScaleException ignored) {
                // Older firmware without the vendor escape.
            }
            throw new ScaleException(Bcs.describeControlPointFailure(s.verdict));
        }

        // P01's own profile (read from the scale's user list) into the slot
        // after consent, or the scale computes no bioimpedance.
        Object[][] profile = {
            {Bcs.USER_DOB_CHAR, Bcs.dateOfBirthPayload(p01)},
            {Bcs.USER_GENDER_CHAR, Bcs.genderPayload(p01)},
            {Bcs.USER_HEIGHT_CHAR, Bcs.heightPayload(p01)},
            {Bcs.DB_CHANGE_INCREMENT_CHAR, Bcs.changeIncrementPayload()},
        };
        for (Object[] field : profile) {
            try {
                link.write(Bcs.USER_DATA_SERVICE, (UUID) field[0], (byte[]) field[1]);
            } catch (Disconnected e) {
                throw e;
            } catch (ScaleException ignored) {
                // Not writable on this firmware; the other three still count.
            }
        }

        try {
            link.write(Bcs.BEURER_SERVICE, Bcs.BEURER_REQUEST_STORED_CHAR, Bcs.requestStoredPayload());
        } catch (Disconnected e) {
            throw e;
        } catch (ScaleException e) {
            throw new ScaleException("The scale would not accept a request for its stored readings, so only a weighing taken right now would be captured.");
        }

        // The history has no terminator: it ends when the scale goes quiet.
        long start = clock.nowMs();
        long hard = start + DRAIN_TIMEOUT_MS;
        long quietAt = start + FIRST_PACKET_MS;
        try {
            for (;;) {
                long now = clock.nowMs();
                long wait = Math.min(quietAt, hard) - now;
                if (wait <= 0) break;
                Note n = link.take(wait);
                if (n != null && handle(n, s)) quietAt = clock.nowMs() + QUIET_PERIOD_MS;
            }
        } catch (Disconnected e) {
            // The scale hanging up once it has sent everything is normal.
            listener.log("The scale disconnected after its replay.");
        }
        return new Result(Bcs.pairPackets(s.packets), s.weightPackets, s.compositionPackets);
    }

    private static void subscribeRequired(ScaleLink link, UUID service, UUID chr) throws InterruptedException {
        try {
            link.subscribe(service, chr);
        } catch (Disconnected e) {
            throw e;
        } catch (ScaleException e) {
            // Swallowing this would turn "unreachable" into a weight-only drain.
            throw new ScaleException("The scale would not expose characteristic " + chr.toString().substring(0, 8)
                    + ", which this needs to read a measurement.");
        }
    }

    private static void subscribeOptional(ScaleLink link, UUID service, UUID chr) throws InterruptedException {
        try {
            link.subscribe(service, chr);
        } catch (Disconnected e) {
            throw e;
        } catch (ScaleException ignored) {
            // Absent on some firmware.
        }
    }
}
