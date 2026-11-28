package app.helf.sync;

import java.util.Calendar;
import java.util.TimeZone;

/**
 * The hours of the day the background sync polls in (plan 0025 §12).
 *
 * The user wants the watch left alone during the day: polling exists for the
 * night's SleepLog chunks, and a 15-minute poll all day costs both batteries
 * for files that can wait. Outside the window nothing polls; the first poll
 * of the next window catches up on everything, and Sync now works any time.
 *
 * Hours are local, {@code start == end} means always, and a window may cross
 * midnight (22 → 12 is 10 PM to noon). Pure, for JVM tests.
 */
public final class PollWindow {
    public final int startHour;
    public final int endHour;

    public PollWindow(int startHour, int endHour) {
        this.startHour = clamp(startHour);
        this.endHour = clamp(endHour);
    }

    private static int clamp(int h) {
        return Math.max(0, Math.min(23, h));
    }

    public boolean always() {
        return startHour == endHour;
    }

    public boolean contains(long atMs, TimeZone tz) {
        if (always()) return true;
        Calendar c = Calendar.getInstance(tz);
        c.setTimeInMillis(atMs);
        int h = c.get(Calendar.HOUR_OF_DAY);
        return startHour < endHour ? h >= startHour && h < endHour : h >= startHour || h < endHour;
    }

    /**
     * When the poll after one at {@code nowMs} is due: one interval on if that
     * is inside the window, otherwise the window's next start. From outside
     * the window, the start wins whenever it comes sooner than the interval.
     */
    public long nextPollAt(long nowMs, int intervalMin, TimeZone tz) {
        long next = nowMs + intervalMin * 60_000L;
        if (always()) return next;
        long start = nextStart(nowMs, tz);
        if (!contains(next, tz)) return start;
        return contains(nowMs, tz) ? next : Math.min(next, start);
    }

    private long nextStart(long nowMs, TimeZone tz) {
        Calendar c = Calendar.getInstance(tz);
        c.setTimeInMillis(nowMs);
        c.set(Calendar.HOUR_OF_DAY, startHour);
        c.set(Calendar.MINUTE, 0);
        c.set(Calendar.SECOND, 0);
        c.set(Calendar.MILLISECOND, 0);
        if (c.getTimeInMillis() <= nowMs) c.add(Calendar.DAY_OF_MONTH, 1);
        return c.getTimeInMillis();
    }
}
