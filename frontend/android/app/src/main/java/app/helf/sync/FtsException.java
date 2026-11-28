package app.helf.sync;

/** An FTS command failed. {@code status} is the watch's status byte, or -1. */
public class FtsException extends RuntimeException {
    public final int status;

    public FtsException(String message) {
        this(message, -1);
    }

    public FtsException(String message, int status) {
        super(message);
        this.status = status;
    }

    /** The link went away mid-command: "try later", not a fault. */
    public static class Disconnected extends FtsException {
        public Disconnected(String message) {
            super(message);
        }
    }
}
