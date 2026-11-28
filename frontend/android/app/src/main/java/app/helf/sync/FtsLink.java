package app.helf.sync;

/**
 * One Raw Transfer characteristic: writes out, notifications in, in order.
 * {@link GattLink} is the radio; tests supply a simulated watch.
 */
public interface FtsLink {
    /** Write without response. Throws {@link FtsException.Disconnected} once the link is gone. */
    void write(byte[] data) throws InterruptedException;

    /**
     * The next notification, waiting at most {@code timeoutMs}; null on
     * timeout. Throws {@link FtsException.Disconnected} once the link is gone.
     */
    byte[] take(long timeoutMs) throws InterruptedException;

    /** Throw away notifications left over from an earlier command. */
    void drain();
}
