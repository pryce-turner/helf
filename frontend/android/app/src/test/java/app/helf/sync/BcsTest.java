package app.helf.sync;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Calendar;
import java.util.List;

import org.junit.Test;

/**
 * The BCS decoder against the byte fixtures of {@code bcs.test.ts}, so the
 * two implementations are held to the same cases.
 */
public class BcsTest {
    static byte[] bytes(int... v) {
        byte[] b = new byte[v.length];
        for (int i = 0; i < v.length; i++) b[i] = (byte) v[i];
        return b;
    }

    static int[] u16(int n) {
        return new int[] {n & 0xff, (n >> 8) & 0xff};
    }

    static int[] stamp(int y, int mo, int d, int h, int mi, int s) {
        int[] yy = u16(y);
        return new int[] {yy[0], yy[1], mo, d, h, mi, s};
    }

    /** Concatenates int[] pieces into bytes. */
    static byte[] cat(int[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (int[] p : parts) for (int v : p) out.write(v);
        return out.toByteArray();
    }

    static final int FLAG_IMPERIAL = 0x01;
    static final int FLAG_TIMESTAMP = 0x02;

    // ---------------------------------------------------------- weight

    @Test
    public void weightKilogramsScaleBy0005() {
        Bcs.WeightPacket m = Bcs.parseWeightMeasurement(cat(new int[] {0x00}, u16(17000)));
        assertTrue(m.isKg);
        assertEquals(85, m.weight, 1e-5);
    }

    @Test
    public void weightPoundsScaleBy001AndAreNotConverted() {
        Bcs.WeightPacket m = Bcs.parseWeightMeasurement(cat(new int[] {FLAG_IMPERIAL}, u16(18840)));
        assertFalse(m.isKg);
        assertEquals(188.4, m.weight, 1e-5);
    }

    @Test
    public void weightTimestampIsTheScalesWallClock() {
        Bcs.WeightPacket m = Bcs.parseWeightMeasurement(
                cat(new int[] {FLAG_IMPERIAL | FLAG_TIMESTAMP}, u16(18840), stamp(2026, 8, 20, 7, 31, 12)));
        assertEquals("2026-08-20T07:31:12", m.measuredAt.timestamp());
        assertEquals("2026-08-20", m.measuredAt.date());
    }

    @Test
    public void truncatedPacketsAreNullNotExceptions() {
        assertNull(Bcs.parseWeightMeasurement(bytes(0x02, 0x10)));
        // Timestamp flagged but missing.
        assertNull(Bcs.parseWeightMeasurement(cat(new int[] {FLAG_TIMESTAMP}, u16(18840))));
        assertNull(Bcs.parseBodyComposition(bytes(0x00, 0x04)));
    }

    // ------------------------------------------------------ composition

    static final int FLAGS = 0x0001 | 0x0002 | 0x0010 | 0x0080 | 0x0100 | 0x0400;

    static byte[] fullPacket() {
        return cat(u16(FLAGS), u16(185), stamp(2026, 8, 20, 7, 31, 12), u16(387), u16(14584), u16(10000), u16(18840));
    }

    @Test
    public void compositionDecodesFlagDrivenFieldOrder() {
        Bcs.CompositionPacket c = Bcs.parseBodyComposition(fullPacket());
        assertFalse(c.isKg);
        assertEquals(18.5, c.bodyFatPct, 1e-5);
        assertEquals(38.7, c.musclePct, 1e-5);
        assertEquals(145.84, c.softLeanMass, 1e-5);
        assertEquals(100, c.bodyWaterMass, 1e-5);
        assertEquals(188.4, c.weight, 1e-5);
        assertNull(c.muscleMass);
        assertNull(c.impedanceOhm);
    }

    @Test
    public void compositionTreats0xFFFFAsUnavailable() {
        Bcs.CompositionPacket c = Bcs.parseBodyComposition(cat(u16(0x0001 | 0x0400), u16(0xffff), u16(18840)));
        assertNull(c.bodyFatPct);
        assertEquals(188.4, c.weight, 1e-5);
    }

    // --------------------------------------------------------- readings

    @Test
    public void readingKeepsPoundsAndDerivesWaterAsPercentage() {
        Bcs.Reading r = Bcs.toReading(Bcs.parseBodyComposition(fullPacket()), null);
        assertEquals(188.4, r.weight, 0.01);
        assertEquals(18.5, r.bodyFatPct, 0.01);
        assertEquals(38.7, r.muscleMass, 0.01);
        assertEquals(100 / 188.4 * 100, r.waterPct, 0.1);
    }

    @Test
    public void readingDerivesBoneInKilogramsWhileWeightStaysInPounds() {
        Bcs.Reading r = Bcs.toReading(Bcs.parseBodyComposition(fullPacket()), null);
        double leanLb = 188.4 - 188.4 * 0.185;
        double boneLb = leanLb - 145.84;
        assertEquals(boneLb / 2.2046226218487757, r.boneMassKg, 0.1);
        assertTrue(r.boneMassKg < r.weight);
    }

    @Test
    public void readingConvertsAKilogramScaleToPounds() {
        Bcs.CompositionPacket kg = Bcs.parseBodyComposition(
                cat(u16(0x0002 | 0x0400), u16(185), stamp(2026, 8, 20, 7, 31, 12), u16(17000)));
        assertEquals(187.39, Bcs.toReading(kg, null).weight, 0.1);
    }

    @Test
    public void readingWithoutTimestampOrWeightIsDropped() {
        assertNull(Bcs.toReading(Bcs.parseBodyComposition(cat(u16(0x0001 | 0x0400), u16(185), u16(18840))), null));
        assertNull(Bcs.toReading(
                Bcs.parseBodyComposition(cat(u16(0x0001 | 0x0002), u16(185), stamp(2026, 8, 20, 7, 31, 0))), null));
    }

    @Test
    public void timestampIsZeroPaddedWallClock() {
        assertEquals("2026-01-05T06:07:08", new Bcs.Stamp(2026, 1, 5, 6, 7, 8).timestamp());
    }

    @Test
    public void readingJsonHasTheKeysTheEndpointTakes() {
        Bcs.Reading r = Bcs.toReading(null, Bcs.parseWeightMeasurement(
                cat(new int[] {FLAG_IMPERIAL | FLAG_TIMESTAMP}, u16(18840), stamp(2026, 8, 20, 7, 0, 0))));
        assertEquals("{\"timestamp\":\"2026-08-20T07:00:00\",\"date\":\"2026-08-20\",\"weight\":188.4,"
                + "\"body_fat_pct\":null,\"muscle_mass\":null,\"water_pct\":null,\"bone_mass_kg\":null,\"bmi\":null}",
                r.toJson());
    }

    // ----------------------------------------------------------- pairing

    static Bcs.Packet compAt(int h, int weightRaw) {
        return new Bcs.Packet(null, Bcs.parseBodyComposition(
                cat(u16(0x0001 | 0x0002 | 0x0400), u16(185), stamp(2026, 8, 20, h, 0, 0), u16(weightRaw))));
    }

    static Bcs.Packet weightAt(int h, int weightRaw) {
        return new Bcs.Packet(Bcs.parseWeightMeasurement(
                cat(new int[] {FLAG_IMPERIAL | FLAG_TIMESTAMP}, u16(weightRaw), stamp(2026, 8, 20, h, 0, 0))), null);
    }

    /** A live weighing: flags 0x0398, no timestamp and no weight of its own. */
    static Bcs.Packet liveComposition() {
        return new Bcs.Packet(null, Bcs.parseBodyComposition(
                cat(u16(0x0398), u16(265), u16(7817), u16(382), u16(12624), u16(8904), u16(5100))));
    }

    @Test
    public void stampedPacketsPairOnTheInstantNotArrivalOrder() {
        List<Bcs.Reading> r = Bcs.pairPackets(Arrays.asList(weightAt(9, 18900), weightAt(7, 18840), compAt(7, 18840), compAt(9, 18900)));
        assertEquals(2, r.size());
        assertEquals("2026-08-20T07:00:00", r.get(0).timestamp);
        assertEquals("2026-08-20T09:00:00", r.get(1).timestamp);
        assertNotNull(r.get(0).bodyFatPct);
    }

    @Test
    public void unstampedCompositionAttachesToTheWeighingItFollowed() {
        List<Bcs.Reading> r = Bcs.pairPackets(Arrays.asList(weightAt(7, 18840), liveComposition()));
        assertEquals(1, r.size());
        assertEquals(188.4, r.get(0).weight, 0.1);
        assertEquals(26.5, r.get(0).bodyFatPct, 0.1);
        assertEquals(38.2, r.get(0).muscleMass, 0.1);
        assertTrue(r.get(0).waterPct > 0);
    }

    @Test
    public void aStampedReplayDoesNotStealAnUnstampedPacket() {
        List<Bcs.Reading> r = Bcs.pairPackets(Arrays.asList(weightAt(7, 18840), compAt(7, 18840), weightAt(9, 18900), liveComposition()));
        assertEquals(2, r.size());
        assertEquals("2026-08-20T09:00:00", r.get(1).timestamp);
        assertEquals(26.5, r.get(1).bodyFatPct, 0.1);
        assertEquals(18.5, r.get(0).bodyFatPct, 0.1);
    }

    @Test
    public void aWeightWithNoCompositionIsKept() {
        List<Bcs.Reading> r = Bcs.pairPackets(Arrays.asList(weightAt(7, 18840)));
        assertEquals(1, r.size());
        assertNull(r.get(0).bodyFatPct);
    }

    @Test
    public void anUnstampedCompositionWithNoWeighingIsDropped() {
        assertTrue(Bcs.pairPackets(Arrays.asList(liveComposition())).isEmpty());
    }

    // ----------------------------------------------------- control point

    @Test
    public void controlPointResponseReadsOpcodeAndVerdict() {
        Bcs.ControlPointResponse ok = Bcs.parseUserControlPointResponse(bytes(0x20, 0x02, 0x01));
        assertEquals(0x02, ok.requestOpcode);
        assertEquals(0x01, ok.value);
        assertNull(ok.userIndex);
        assertEquals(Integer.valueOf(4), Bcs.parseUserControlPointResponse(bytes(0x20, 0x01, 0x01, 0x04)).userIndex);
    }

    @Test
    public void aRejectedCodeSaysToReadTheDisplay() {
        String m = Bcs.describeControlPointFailure(Bcs.parseUserControlPointResponse(bytes(0x20, 0x02, 0x05)));
        assertTrue(m.toLowerCase().contains("p01 rejected"));
        assertTrue(m.toLowerCase().contains("display"));
    }

    @Test
    public void everyFailureNamesP01ExceptOpNotSupported() {
        for (int value : new int[] {0x03, 0x04, 0x05, 0x7f}) {
            String m = Bcs.describeControlPointFailure(Bcs.parseUserControlPointResponse(bytes(0x20, 0x02, value)));
            assertTrue(m, m.contains("P01"));
        }
    }

    @Test
    public void nonResponsesAreIgnored() {
        assertNull(Bcs.parseUserControlPointResponse(bytes(0x01, 0x02, 0x03)));
        assertNull(Bcs.parseUserControlPointResponse(bytes(0x20, 0x02)));
        assertNull(Bcs.parseUserControlPointResponse(bytes()));
    }

    // ------------------------------------------------------------ payloads

    static final Bcs.UserEntry PROFILE = new Bcs.UserEntry(1, "PT", 1989, 7, 4, 183, false, 3);

    @Test
    public void profilePayloads() {
        assertArrayEquals(bytes(0xc5, 0x07, 7, 4), Bcs.dateOfBirthPayload(PROFILE));
        assertArrayEquals(bytes(183, 0), Bcs.heightPayload(PROFILE));
        assertArrayEquals(bytes(3, 1), Bcs.heightPayload(new Bcs.UserEntry(1, null, 1989, 7, 4, 259, false, 3)));
        assertArrayEquals(bytes(44, 1), Bcs.heightPayload(new Bcs.UserEntry(1, null, 1989, 7, 4, 5000, false, 3)));
        assertArrayEquals(bytes(0, 0), Bcs.heightPayload(new Bcs.UserEntry(1, null, 1989, 7, 4, -10, false, 3)));
        assertArrayEquals(bytes(0), Bcs.genderPayload(PROFILE));
        assertArrayEquals(bytes(1), Bcs.genderPayload(new Bcs.UserEntry(1, null, 1989, 7, 4, 183, true, 3)));
        assertArrayEquals(bytes(1, 0, 0, 0), Bcs.changeIncrementPayload());
    }

    @Test
    public void pinDisplayOffsetsTheSlotIntoTheTopNibble() {
        assertArrayEquals(bytes(0x11), Bcs.pinDisplayPayload(1));
        assertArrayEquals(bytes(0x12), Bcs.pinDisplayPayload(2));
        assertNotEquals(0x00, Bcs.pinDisplayPayload(1)[0]);
    }

    @Test
    public void consentIsOpcode02ForTheSlotThenTheCodeLittleEndian() {
        assertArrayEquals(bytes(0x02, 0x01, 0x34, 0x12), Bcs.consentPayload(1, 0x1234));
    }

    @Test
    public void currentTimePayloadUsesIsoWeekday() {
        Calendar c = Calendar.getInstance();
        c.clear();
        c.set(2026, Calendar.NOVEMBER, 29, 8, 5, 3); // a Sunday
        assertArrayEquals(bytes(0xea, 0x07, 11, 29, 8, 5, 3, 7, 0, 0), Bcs.currentTimePayload(c));
        c.set(2026, Calendar.NOVEMBER, 30);
        assertEquals(1, Bcs.currentTimePayload(c)[7]);
    }

    // ------------------------------------------------------------ user list

    public static byte[] entry(int index, int... initials) {
        return cat(new int[] {0x00, index}, initials, new int[] {0xc2, 0x07, 0x03, 0x11, 0xb2, 0x00, 0x03});
    }

    @Test
    public void userListDecodesARecord() {
        Bcs.UserListEvent e = Bcs.parseScaleUserList(entry(1, 0x50, 0x54, 0x00));
        assertEquals("user", e.kind);
        assertEquals(1, e.user.index);
        assertEquals("PT", e.user.initials);
        assertEquals(1986, e.user.birthYear);
        assertEquals(3, e.user.birthMonth);
        assertEquals(17, e.user.birthDay);
        assertEquals(178, e.user.heightCm);
        assertFalse(e.user.female);
        assertEquals(3, e.user.activityLevel);
    }

    @Test
    public void userListReadsAll0xFFNameAsUnnamed() {
        assertNull(Bcs.parseScaleUserList(entry(1, 0xff, 0xff, 0xff)).user.initials);
    }

    @Test
    public void userListDistinguishesEndFromEmpty() {
        assertEquals("end", Bcs.parseScaleUserList(bytes(0x01)).kind);
        assertEquals("empty", Bcs.parseScaleUserList(bytes(0x02)).kind);
    }

    @Test
    public void userListRefusesATruncatedRecord() {
        assertNull(Bcs.parseScaleUserList(bytes(0x00, 0x01, 0x50)));
        assertNull(Bcs.parseScaleUserList(bytes()));
    }

    @Test
    public void uuidsExpandOnTheBluetoothBase() {
        assertEquals("0000181d-0000-1000-8000-00805f9b34fb", Bcs.WEIGHT_SCALE_SERVICE.toString());
        assertEquals("00000001-0000-1000-8000-00805f9b34fb", Bcs.BEURER_USER_LIST_CHAR.toString());
        assertEquals("0000ffff-0000-1000-8000-00805f9b34fb", Bcs.BEURER_SERVICE.toString());
    }
}
