package app.helf.sync;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.util.Calendar;
import java.util.TimeZone;

import org.junit.Test;

public class PollWindowTest {
    private static final TimeZone LA = TimeZone.getTimeZone("America/Los_Angeles");

    private static long at(int day, int hour, int minute) {
        Calendar c = Calendar.getInstance(LA);
        c.clear();
        c.set(2026, Calendar.NOVEMBER, day, hour, minute, 0);
        return c.getTimeInMillis();
    }

    private final PollWindow night = new PollWindow(22, 12);

    @Test
    public void aWindowAcrossMidnightContainsTheNightAndMorning() {
        assertTrue(night.contains(at(28, 23, 0), LA));
        assertTrue(night.contains(at(29, 3, 0), LA));
        assertTrue(night.contains(at(29, 11, 59), LA));
        assertFalse(night.contains(at(29, 12, 0), LA));
        assertFalse(night.contains(at(29, 15, 0), LA));
        assertFalse(night.contains(at(29, 21, 59), LA));
    }

    @Test
    public void insideTheWindowTheNextPollIsOneIntervalOn() {
        assertEquals(at(29, 3, 15), night.nextPollAt(at(29, 3, 0), 15, LA));
    }

    @Test
    public void theLastPollOfTheMorningWaitsForTonight() {
        assertEquals(at(29, 22, 0), night.nextPollAt(at(29, 11, 50), 15, LA));
    }

    @Test
    public void startedDuringTheDayItWaitsForTonight() {
        // Sync turned on at 12:35 PM: the immediate poll runs, the next is 10 PM.
        assertEquals(at(28, 22, 0), night.nextPollAt(at(28, 12, 35), 15, LA));
    }

    @Test
    public void startedJustBeforeTheWindowItWaitsUntilTheStart() {
        assertEquals(at(28, 22, 0), night.nextPollAt(at(28, 21, 30), 60, LA));
    }

    @Test
    public void aDaytimeWindowWorksToo() {
        PollWindow day = new PollWindow(9, 17);
        assertTrue(day.contains(at(28, 9, 0), LA));
        assertFalse(day.contains(at(28, 17, 0), LA));
        assertEquals(at(29, 9, 0), day.nextPollAt(at(28, 16, 50), 15, LA));
    }

    @Test
    public void equalHoursMeanAlways() {
        PollWindow always = new PollWindow(0, 0);
        assertTrue(always.contains(at(28, 15, 0), LA));
        assertEquals(at(28, 15, 15), always.nextPollAt(at(28, 15, 0), 15, LA));
    }
}
