package app.helf.sync;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.UUID;

/**
 * The Bluetooth SIG Weight Scale and Body Composition packets, and Beurer's
 * vendor user list: what the BF720 sends and what Helf writes back.
 *
 * A port of {@code frontend/src/lib/bcs.ts}, which stays the reference: the
 * same field layouts, the same 0xFFFF-is-unavailable rule, the same pairing
 * of packets and the same conversions to Helf's units. Change both together;
 * {@code BcsTest} uses the byte fixtures from {@code bcs.test.ts}.
 *
 * Pure Java (no Android, no org.json) so it runs under JVM tests.
 * {@code REGISTER_NEW_USER} has no constant here, as in the TypeScript: this
 * code cannot name the opcode that would create a user on the scale.
 */
public final class Bcs {
    private Bcs() {}

    /** A 16-bit SIG (or Beurer) id on the Bluetooth base UUID. */
    public static UUID uuid(int id) {
        return UUID.fromString(String.format(Locale.ROOT, "%08x-0000-1000-8000-00805f9b34fb", id));
    }

    public static final UUID WEIGHT_SCALE_SERVICE = uuid(0x181d);
    public static final UUID WEIGHT_MEASUREMENT_CHAR = uuid(0x2a9d);
    public static final UUID BODY_COMPOSITION_SERVICE = uuid(0x181b);
    public static final UUID BODY_COMPOSITION_CHAR = uuid(0x2a9c);
    public static final UUID USER_DATA_SERVICE = uuid(0x181c);
    public static final UUID USER_CONTROL_POINT_CHAR = uuid(0x2a9f);
    public static final UUID DB_CHANGE_INCREMENT_CHAR = uuid(0x2a99);
    public static final UUID USER_DOB_CHAR = uuid(0x2a85);
    public static final UUID USER_GENDER_CHAR = uuid(0x2a8c);
    public static final UUID USER_HEIGHT_CHAR = uuid(0x2a8e);
    public static final UUID CURRENT_TIME_SERVICE = uuid(0x1805);
    public static final UUID CURRENT_TIME_CHAR = uuid(0x2a2b);
    /** Beurer's vendor service: the user list and the release of stored readings. */
    public static final UUID BEURER_SERVICE = uuid(0xffff);
    public static final UUID BEURER_USER_LIST_CHAR = uuid(0x0001);
    public static final UUID BEURER_REQUEST_STORED_CHAR = uuid(0x0006);
    /** The Client Characteristic Configuration descriptor. */
    public static final UUID CCCD = uuid(0x2902);

    public static final int USER_LIST_END = 0x01;
    public static final int USER_LIST_EMPTY = 0x02;

    /** The only User Control Point opcode used: consent. There is no register. */
    public static final int UDS_CONSENT = 0x02;
    public static final int UDS_RESPONSE = 0x20;
    public static final int UDS_RESP_SUCCESS = 0x01;
    public static final int UDS_RESP_OP_NOT_SUPPORTED = 0x02;
    public static final int UDS_RESP_INVALID_PARAMETER = 0x03;
    public static final int UDS_RESP_OPERATION_FAILED = 0x04;
    public static final int UDS_RESP_USER_NOT_AUTHORIZED = 0x05;

    private static final double KG_TO_LB = 2.2046226218487757;
    private static final int UNAVAILABLE = 0xffff;

    // --------------------------------------------------------------- bytes

    private static int u8(byte[] b, int o) {
        if (o < 0 || o >= b.length) throw new IndexOutOfBoundsException();
        return b[o] & 0xff;
    }

    private static int rawU16(byte[] b, int o) {
        return u8(b, o) | (u8(b, o + 1) << 8);
    }

    /** 0xFFFF is the spec's "could not be measured". */
    private static Integer u16(byte[] b, int o) {
        int raw = rawU16(b, o);
        return raw == UNAVAILABLE ? null : raw;
    }

    private static Double scale(Integer raw, double factor) {
        return raw == null ? null : raw * factor;
    }

    /** The scale's wall clock, field by field: never converted through a time zone. */
    public static final class Stamp {
        public final int year, month, day, hour, minute, second;

        Stamp(int year, int month, int day, int hour, int minute, int second) {
            this.year = year;
            this.month = month;
            this.day = day;
            this.hour = hour;
            this.minute = minute;
            this.second = second;
        }

        private Calendar normalised() {
            // Lenient and in UTC, so an out-of-range field rolls over as JS's
            // Date does and a DST gap in the phone's zone cannot move the hour.
            Calendar c = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.ROOT);
            c.clear();
            c.setLenient(true);
            c.set(year, Math.max(month - 1, 0), day, hour, minute, second);
            return c;
        }

        /** {@code formatLocalTimestamp}: "2026-08-20T07:31:12", never UTC-shifted. */
        public String timestamp() {
            Calendar c = normalised();
            return String.format(Locale.ROOT, "%04d-%02d-%02dT%02d:%02d:%02d",
                    c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH),
                    c.get(Calendar.HOUR_OF_DAY), c.get(Calendar.MINUTE), c.get(Calendar.SECOND));
        }

        public String date() {
            return timestamp().substring(0, 10);
        }
    }

    private static Stamp readStamp(byte[] b, int o) {
        return new Stamp(rawU16(b, o), u8(b, o + 2), u8(b, o + 3), u8(b, o + 4), u8(b, o + 5), u8(b, o + 6));
    }

    // -------------------------------------------------------------- packets

    public static final class WeightPacket {
        public boolean isKg;
        public Double weight;
        public Stamp measuredAt;
        public Integer userIndex;
        public Double bmi;
    }

    public static final class CompositionPacket {
        public boolean isKg;
        public Double bodyFatPct;
        public Stamp measuredAt;
        public Integer userIndex;
        public Double musclePct;
        public Double muscleMass;
        public Double fatFreeMass;
        public Double softLeanMass;
        public Double bodyWaterMass;
        public Double impedanceOhm;
        public Double weight;
        public boolean multiPacket;
    }

    /** Decode 0x2A9D. Null for a packet too short to read. */
    public static WeightPacket parseWeightMeasurement(byte[] v) {
        if (v.length < 3) return null;
        try {
            int o = 0;
            int flags = u8(v, o++);
            WeightPacket p = new WeightPacket();
            p.isKg = (flags & 0x01) == 0;
            boolean hasTimestamp = (flags & 0x02) != 0;
            boolean hasUser = (flags & 0x04) != 0;
            boolean hasBmiHeight = (flags & 0x08) != 0;
            // Bit 0 picks the unit and nothing converts it here: a scale set
            // to lb reports lb (plan 0015 section 5).
            double massFactor = p.isKg ? 0.005 : 0.01;
            p.weight = scale(u16(v, o), massFactor);
            o += 2;
            if (hasTimestamp) {
                p.measuredAt = readStamp(v, o);
                o += 7;
            }
            if (hasUser) p.userIndex = u8(v, o++);
            if (hasBmiHeight) {
                p.bmi = scale(u16(v, o), 0.1);
                o += 2;
            }
            return p;
        } catch (IndexOutOfBoundsException e) {
            return null;
        }
    }

    /** Decode 0x2A9C. Field order is flag-driven; every offset is load-bearing. */
    public static CompositionPacket parseBodyComposition(byte[] v) {
        if (v.length < 4) return null;
        try {
            int o = 0;
            int flags = rawU16(v, o);
            o += 2;
            CompositionPacket p = new CompositionPacket();
            p.isKg = (flags & 0x0001) == 0;
            boolean hasTimestamp = (flags & 0x0002) != 0;
            boolean hasUser = (flags & 0x0004) != 0;
            boolean hasBasal = (flags & 0x0008) != 0;
            boolean hasMusclePct = (flags & 0x0010) != 0;
            boolean hasMuscleMass = (flags & 0x0020) != 0;
            boolean hasFatFree = (flags & 0x0040) != 0;
            boolean hasSoftLean = (flags & 0x0080) != 0;
            boolean hasWaterMass = (flags & 0x0100) != 0;
            boolean hasImpedance = (flags & 0x0200) != 0;
            boolean hasWeight = (flags & 0x0400) != 0;
            boolean hasHeight = (flags & 0x0800) != 0;
            p.multiPacket = (flags & 0x1000) != 0;
            double massFactor = p.isKg ? 0.005 : 0.01;

            p.bodyFatPct = scale(u16(v, o), 0.1);
            o += 2;
            if (hasTimestamp) {
                p.measuredAt = readStamp(v, o);
                o += 7;
            }
            if (hasUser) p.userIndex = u8(v, o++);
            if (hasBasal) o += 2; // kJ; Helf has no metric for it
            if (hasMusclePct) {
                p.musclePct = scale(u16(v, o), 0.1);
                o += 2;
            }
            if (hasMuscleMass) {
                p.muscleMass = scale(u16(v, o), massFactor);
                o += 2;
            }
            if (hasFatFree) {
                p.fatFreeMass = scale(u16(v, o), massFactor);
                o += 2;
            }
            if (hasSoftLean) {
                p.softLeanMass = scale(u16(v, o), massFactor);
                o += 2;
            }
            if (hasWaterMass) {
                p.bodyWaterMass = scale(u16(v, o), massFactor);
                o += 2;
            }
            if (hasImpedance) {
                p.impedanceOhm = scale(u16(v, o), 0.1);
                o += 2;
            }
            if (hasWeight) {
                p.weight = scale(u16(v, o), massFactor);
                o += 2;
            }
            return p;
        } catch (IndexOutOfBoundsException e) {
            return null;
        }
    }

    // -------------------------------------------------------------- readings

    /**
     * One drained reading in the shape {@code POST /api/body-composition/sync/scale}
     * takes ({@code ScaleReading} in bcs.ts): weight in pounds, {@code muscle_mass}
     * a percentage, {@code bone_mass_kg} in kilograms (ADR-0003, AGENTS.md).
     */
    public static final class Reading {
        public final String timestamp;
        public final String date;
        public final double weight;
        public final Double bodyFatPct, muscleMass, waterPct, boneMassKg, bmi;

        Reading(String timestamp, String date, double weight, Double bodyFatPct, Double muscleMass,
                Double waterPct, Double boneMassKg, Double bmi) {
            this.timestamp = timestamp;
            this.date = date;
            this.weight = weight;
            this.bodyFatPct = bodyFatPct;
            this.muscleMass = muscleMass;
            this.waterPct = waterPct;
            this.boneMassKg = boneMassKg;
            this.bmi = bmi;
        }

        private static String num(Double d) {
            return d == null ? "null" : Double.toString(d);
        }

        /** One JSON object, the same keys as the TypeScript. */
        public String toJson() {
            return "{\"timestamp\":\"" + timestamp + "\",\"date\":\"" + date + "\",\"weight\":" + weight
                    + ",\"body_fat_pct\":" + num(bodyFatPct) + ",\"muscle_mass\":" + num(muscleMass)
                    + ",\"water_pct\":" + num(waterPct) + ",\"bone_mass_kg\":" + num(boneMassKg)
                    + ",\"bmi\":" + num(bmi) + "}";
        }
    }

    private static Double round(Double n) {
        return n == null ? null : Math.round(n * 100) / 100.0;
    }

    /** {@code toScaleReading}: fold one weighing's packets into Helf's units. Null if unusable. */
    public static Reading toReading(CompositionPacket comp, WeightPacket weightPacket) {
        boolean compHasWeight = comp != null && comp.weight != null;
        Double nativeWeight = compHasWeight ? comp.weight : (weightPacket == null ? null : weightPacket.weight);
        boolean weightIsKg;
        if (compHasWeight) weightIsKg = comp.isKg;
        else if (weightPacket != null) weightIsKg = weightPacket.isKg;
        else weightIsKg = comp == null || comp.isKg;

        Stamp measuredAt = comp != null && comp.measuredAt != null ? comp.measuredAt
                : (weightPacket == null ? null : weightPacket.measuredAt);
        // No weight, or no instant to deduplicate on, is no measurement.
        if (nativeWeight == null || nativeWeight <= 0 || measuredAt == null) return null;

        double weightKg = weightIsKg ? nativeWeight : nativeWeight / KG_TO_LB;
        boolean compKg = comp != null && comp.isKg;
        Double bodyFat = comp == null ? null : comp.bodyFatPct;

        Double waterPct = null;
        if (comp != null && comp.bodyWaterMass != null) {
            double kg = compKg ? comp.bodyWaterMass : comp.bodyWaterMass / KG_TO_LB;
            waterPct = kg / weightKg * 100;
        }
        Double boneKg = null;
        if (comp != null && comp.softLeanMass != null && bodyFat != null) {
            double leanKg = weightKg - weightKg * (bodyFat / 100);
            double softKg = compKg ? comp.softLeanMass : comp.softLeanMass / KG_TO_LB;
            double bone = leanKg - softKg;
            if (bone > 0) boneKg = bone;
        }
        return new Reading(measuredAt.timestamp(), measuredAt.date(), round(weightKg * KG_TO_LB),
                round(bodyFat), round(comp == null ? null : comp.musclePct), round(waterPct), round(boneKg),
                round(weightPacket == null ? null : weightPacket.bmi));
    }

    /** One packet in arrival order; order is all that pairs an unstamped one. */
    public static final class Packet {
        public final WeightPacket weight;
        public final CompositionPacket composition;

        public Packet(WeightPacket weight, CompositionPacket composition) {
            this.weight = weight;
            this.composition = composition;
        }
    }

    private static final class Group {
        final String at;
        WeightPacket weight;
        CompositionPacket comp;

        Group(String at, WeightPacket weight, CompositionPacket comp) {
            this.at = at;
            this.weight = weight;
            this.comp = comp;
        }
    }

    private static Group find(List<Group> groups, String at) {
        if (at.isEmpty()) return null;
        for (Group g : groups) if (g.at.equals(at)) return g;
        return null;
    }

    /**
     * {@code pairPackets}: by timestamp where there is one, by arrival order
     * where there is not (a live weighing's composition packet is unstamped
     * and belongs to the weight packet just before it).
     */
    public static List<Reading> pairPackets(List<Packet> packets) {
        List<Group> groups = new ArrayList<>();
        for (Packet packet : packets) {
            if (packet.weight != null) {
                String at = packet.weight.measuredAt == null ? "" : packet.weight.measuredAt.timestamp();
                Group existing = find(groups, at);
                if (existing != null && existing.weight == null) existing.weight = packet.weight;
                else groups.add(new Group(at, packet.weight, null));
                continue;
            }
            String at = packet.composition.measuredAt == null ? "" : packet.composition.measuredAt.timestamp();
            Group existing = find(groups, at);
            if (existing != null && existing.comp == null) {
                existing.comp = packet.composition;
                continue;
            }
            if (!at.isEmpty()) {
                groups.add(new Group(at, null, packet.composition));
                continue;
            }
            // Unstamped: the most recent weighing without composition. Searching
            // backwards keeps a stamped replay from stealing it.
            for (int i = groups.size() - 1; i >= 0; i--) {
                Group g = groups.get(i);
                if (g.weight != null && g.comp == null) {
                    g.comp = packet.composition;
                    break;
                }
            }
        }
        List<Reading> readings = new ArrayList<>();
        for (Group g : groups) {
            Reading r = toReading(g.comp, g.weight);
            if (r != null) readings.add(r);
        }
        Collections.sort(readings, (a, b) -> a.timestamp.compareTo(b.timestamp));
        return readings;
    }

    // ------------------------------------------------------- control point

    public static final class ControlPointResponse {
        public final int requestOpcode;
        public final int value;
        public final Integer userIndex;

        ControlPointResponse(int requestOpcode, int value, Integer userIndex) {
            this.requestOpcode = requestOpcode;
            this.value = value;
            this.userIndex = userIndex;
        }
    }

    /** Decode a User Control Point indication: {@code [0x20, opcode, result, ...]}. */
    public static ControlPointResponse parseUserControlPointResponse(byte[] v) {
        if (v.length < 3 || (v[0] & 0xff) != UDS_RESPONSE) return null;
        return new ControlPointResponse(v[1] & 0xff, v[2] & 0xff, v.length >= 4 ? (v[3] & 0xff) : null);
    }

    public static String describeControlPointFailure(ControlPointResponse r) {
        switch (r.value) {
            case UDS_RESP_USER_NOT_AUTHORIZED:
                return "P01 rejected that code. The scale is now showing the right one on its display - read it off and enter it in Settings.";
            case UDS_RESP_INVALID_PARAMETER:
                return "This scale has no P01 in its Bluetooth user registry. Set up P01 on the scale itself, then try again.";
            case UDS_RESP_OP_NOT_SUPPORTED:
                return "This scale does not accept a consent code over Bluetooth, which means it is not the BF720 this was written for.";
            case UDS_RESP_OPERATION_FAILED:
                return "The scale failed the consent for P01 without saying why. If it was just reset, set P01 up on the scale first.";
            default:
                return "The scale refused consent for P01 (code " + r.value + ").";
        }
    }

    // ------------------------------------------------------------ user list

    public static final class UserEntry {
        public final int index;
        public final String initials;
        public final int birthYear, birthMonth, birthDay, heightCm;
        public final boolean female;
        public final int activityLevel;

        UserEntry(int index, String initials, int birthYear, int birthMonth, int birthDay, int heightCm,
                boolean female, int activityLevel) {
            this.index = index;
            this.initials = initials;
            this.birthYear = birthYear;
            this.birthMonth = birthMonth;
            this.birthDay = birthDay;
            this.heightCm = heightCm;
            this.female = female;
            this.activityLevel = activityLevel;
        }
    }

    public static final class UserListEvent {
        /** "user", "end" or "empty". */
        public final String kind;
        public final UserEntry user;

        UserListEvent(String kind, UserEntry user) {
            this.kind = kind;
            this.user = user;
        }
    }

    /** Decode a notification from 0xFFFF/0x0001; null for a truncated record. */
    public static UserListEvent parseScaleUserList(byte[] v) {
        if (v.length < 1) return null;
        int status = v[0] & 0xff;
        if (status == USER_LIST_EMPTY) return new UserListEvent("empty", null);
        if (status == USER_LIST_END) return new UserListEvent("end", null);
        if (v.length < 12) return null;

        int[] raw = {v[2] & 0xff, v[3] & 0xff, v[4] & 0xff};
        String initials = null;
        if (!(raw[0] == 0xff && raw[1] == 0xff && raw[2] == 0xff)) {
            StringBuilder s = new StringBuilder();
            for (int b : raw) if (b > 0x20 && b < 0x7f) s.append((char) b);
            initials = s.length() == 0 ? null : s.toString();
        }
        return new UserListEvent("user", new UserEntry(
                v[1] & 0xff, initials, rawU16(v, 5), v[7] & 0xff, v[8] & 0xff, v[9] & 0xff,
                (v[10] & 0xff) != 0, v[11] & 0xff));
    }

    // -------------------------------------------------------------- payloads

    /** The SIG Current Time payload, so replayed history is stamped correctly. */
    public static byte[] currentTimePayload(Calendar now) {
        int year = now.get(Calendar.YEAR);
        int dow = now.get(Calendar.DAY_OF_WEEK); // 1 = Sunday
        return new byte[] {
            (byte) (year & 0xff), (byte) ((year >> 8) & 0xff),
            (byte) (now.get(Calendar.MONTH) + 1), (byte) now.get(Calendar.DAY_OF_MONTH),
            (byte) now.get(Calendar.HOUR_OF_DAY), (byte) now.get(Calendar.MINUTE), (byte) now.get(Calendar.SECOND),
            // ISO weekday: 1 = Monday .. 7 = Sunday.
            (byte) (dow == Calendar.SUNDAY ? 7 : dow - 1),
            0, 0};
    }

    /** Consent for P01 only: {@code [UDS_CONSENT, slot, code LE]}. */
    public static byte[] consentPayload(int slot, int consentCode) {
        return new byte[] {(byte) UDS_CONSENT, (byte) slot, (byte) (consentCode & 0xff), (byte) ((consentCode >> 8) & 0xff)};
    }

    public static byte[] dateOfBirthPayload(UserEntry u) {
        return new byte[] {(byte) (u.birthYear & 0xff), (byte) ((u.birthYear >> 8) & 0xff), (byte) u.birthMonth, (byte) u.birthDay};
    }

    public static byte[] genderPayload(UserEntry u) {
        return new byte[] {(byte) (u.female ? 1 : 0)};
    }

    /** Centimetres as uint16 LE, clamped to 0..300. */
    public static byte[] heightPayload(UserEntry u) {
        int cm = Math.min(Math.max(u.heightCm, 0), 300);
        return new byte[] {(byte) (cm & 0xff), (byte) ((cm >> 8) & 0xff)};
    }

    public static byte[] changeIncrementPayload() {
        return new byte[] {1, 0, 0, 0};
    }

    public static byte[] userListRequestPayload() {
        return new byte[] {0x00};
    }

    /** Ask the scale to show a slot's consent code on its own display: P01 is 0x11. */
    public static byte[] pinDisplayPayload(int userIndex) {
        return new byte[] {(byte) ((0x10 + userIndex) & 0xff)};
    }

    /** The byte that turns a live-only connection into a drain. */
    public static byte[] requestStoredPayload() {
        return new byte[] {0x00};
    }
}
