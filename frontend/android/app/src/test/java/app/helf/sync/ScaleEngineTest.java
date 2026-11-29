package app.helf.sync;

import static org.junit.Assert.assertEquals;

import java.util.Calendar;
import java.util.TimeZone;

import org.junit.Test;

/** The daily noon read's schedule (plan 0029 §9). */
public class ScaleEngineTest {
    private static final TimeZone LA = TimeZone.getTimeZone("America/Los_Angeles");

    private static long at(int y, int month, int d, int h, int min) {
        Calendar c = Calendar.getInstance(LA);
        c.clear();
        c.set(y, month - 1, d, h, min, 0);
        return c.getTimeInMillis();
    }

    @Test
    public void morningReadsTodayAtNoon() {
        assertEquals(at(2026, 11, 29, 12, 0), ScaleEngine.nextReadAt(at(2026, 11, 29, 8, 15), LA));
    }

    @Test
    public void noonItselfAndAfterReadTomorrow() {
        assertEquals(at(2026, 11, 30, 12, 0), ScaleEngine.nextReadAt(at(2026, 11, 29, 12, 0), LA));
        assertEquals(at(2026, 11, 30, 12, 0), ScaleEngine.nextReadAt(at(2026, 11, 29, 12, 0) + 30_000, LA));
        assertEquals(at(2026, 11, 30, 12, 0), ScaleEngine.nextReadAt(at(2026, 11, 29, 23, 59), LA));
    }

    @Test
    public void staysAtLocalNoonAcrossDst() {
        // 2026-11-01 02:00 PDT -> PST: the next noon is a 25-hour day away.
        assertEquals(at(2026, 11, 1, 12, 0), ScaleEngine.nextReadAt(at(2026, 10, 31, 13, 0), LA));
        // 2027-03-14 PST -> PDT.
        assertEquals(at(2027, 3, 14, 12, 0), ScaleEngine.nextReadAt(at(2027, 3, 13, 12, 30), LA));
    }
}
