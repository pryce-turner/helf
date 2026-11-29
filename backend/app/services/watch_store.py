"""A verified, append-only mirror of files read off the UNA Watch (plan 0023).

Raw files, not rows. The watch's daily-health JSON is still changing upstream
(a time-stamped HR series is planned) and its `.fit` workouts are binary, so
neither belongs in `document.raw` (JSON-only) or in `metric` until a promotion
step is designed against real files. Keeping the bytes exactly as the watch
wrote them means that step is a re-run over this directory, never a re-read of
a watch that may have rotated the file away.

Layout under ``<data_dir>/una/``:

- ``files/<watch path>`` — the first content received for that path.
- ``files/<watch path>.v<crc32>`` — any later, different content. Nothing is
  overwritten, matching the rule for everything else in ``data/``.
- ``manifest.jsonl`` — one line per accepted upload, append-only. The current
  state of a path is its last line. This is what the phone diffs against, so
  the phone itself remembers nothing (plan 0015 §4's rule).
- ``battery_log.jsonl`` — the Sleep Log app's battery entries (plan 0024 §11),
  one line each, decoded from the chunks as they arrive. Derived data, so it
  lives beside the raw files rather than in the database (no migration, and
  ``rebuild_battery_log`` regenerates it from ``files/``).
"""

from __future__ import annotations

import fcntl
import json
import os
import logging
import posixpath
import re
import zlib
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path

from app.config import settings
from app.services import sleep_log

logger = logging.getLogger(__name__)

MAX_FILE_BYTES = 32 * 1024 * 1024


class WatchFileRejected(ValueError):
    """The upload is malformed or does not match what it claims to be."""


@dataclass(frozen=True)
class ManifestEntry:
    path: str
    size: int
    mtime: str
    crc32: int
    stored_as: str
    received_at: str


def _root() -> Path:
    # Read at call time, not import time, so tests can point it elsewhere.
    return Path(settings.data_dir) / "una"


def normalise_path(path: str) -> str:
    """The watch path, or a rejection. Never lets a path leave ``files/``."""
    if not path.startswith("/") or "\x00" in path or "\\" in path:
        raise WatchFileRejected(f"not an absolute watch path: {path!r}")
    parts = path.split("/")
    if any(p in {"..", "."} for p in parts):
        raise WatchFileRejected(f"path traversal: {path!r}")
    clean = posixpath.normpath(path)
    if clean == "/" or clean != path:
        raise WatchFileRejected(f"not a file path: {path!r}")
    return clean


def current() -> dict[str, ManifestEntry]:
    """The last manifest line for every path."""
    manifest = _root() / "manifest.jsonl"
    latest: dict[str, ManifestEntry] = {}
    if not manifest.exists():
        return latest
    with manifest.open(encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            entry = ManifestEntry(**json.loads(line))
            latest[entry.path] = entry
    return latest


def store(path: str, data: bytes, *, size: int, mtime: str, crc32: int) -> tuple[str, ManifestEntry]:
    """Verify and keep one file. Returns (outcome, entry).

    ``outcome`` is ``stored`` (new content), ``touched`` (same bytes, new
    mtime — recorded so the phone stops re-fetching it) or ``unchanged``.

    The CRC is checked again here, against the bytes that crossed HTTP. The
    phone already compared the watch's DIGEST with what it read over BLE; this
    closes the last hop, so what lands on disk is what the watch hashed.
    """
    path = normalise_path(path)
    if not mtime.isdigit():
        raise WatchFileRejected(f"mtime must be a decimal integer, got {mtime!r}")
    if len(data) != size:
        raise WatchFileRejected(f"size mismatch: header says {size}, body is {len(data)}")
    actual = zlib.crc32(data) & 0xFFFFFFFF
    if actual != crc32:
        raise WatchFileRejected(f"CRC mismatch: header says {crc32:08x}, body is {actual:08x}")

    root = _root()
    files = root / "files"
    files.mkdir(parents=True, exist_ok=True)
    manifest = root / "manifest.jsonl"

    # One writer at a time across uvicorn workers: the lock covers the
    # read-decide-write, so two uploads of one path cannot both "store".
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            held = current().get(path)
            if held and held.crc32 == crc32 and held.size == size:
                if held.mtime == mtime:
                    return "unchanged", held
                outcome, stored_as = "touched", held.stored_as
            else:
                outcome = "stored"
                stored_as = path.lstrip("/")
                if (files / stored_as).exists():
                    stored_as = f"{stored_as}.v{crc32:08x}"
                target = files / stored_as
                if not target.exists():
                    target.parent.mkdir(parents=True, exist_ok=True)
                    tmp = target.with_name(target.name + ".part")
                    tmp.write_bytes(data)
                    os.replace(tmp, target)

            entry = ManifestEntry(
                path=path,
                size=size,
                mtime=mtime,
                crc32=crc32,
                stored_as=stored_as,
                received_at=datetime.now(UTC).isoformat(timespec="seconds"),
            )
            with manifest.open("a", encoding="utf-8") as fh:
                fh.write(json.dumps(asdict(entry)) + "\n")
                fh.flush()
                os.fsync(fh.fileno())
            return outcome, entry
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


# --- battery log (plan 0024 §11) -------------------------------------------

# A SleepLog chunk as the watch names it: /Apps/<folder>/Sleep/YYYYMMDD/HHMMSS[-n].bin
_SLEEP_CHUNK = re.compile(r"^/Apps/[^/]+/Sleep/\d{8}/[^/]+\.bin$")


def is_sleep_chunk(path: str) -> bool:
    return bool(_SLEEP_CHUNK.match(path))


def _battery_entries(data: bytes) -> list[dict]:
    """Battery entries in one chunk, as the JSON lines the log keeps.

    A file that does not decode, or a v1 file with no battery records, gives
    none: the mirror already holds the bytes, and a bad chunk is not a reason
    to refuse an upload.
    """
    try:
        chunk = sleep_log.decode(data)
    except sleep_log.SleepLogError as exc:
        logger.warning("Battery log: chunk does not decode: %s", exc)
        return []
    entries = []
    for t_ms, event, level, usb, charging, mv, reason in chunk.batteries:
        entries.append(
            {
                "ts": datetime.fromtimestamp(round(chunk.to_unix(t_ms)), UTC).isoformat(),
                "event": event,
                "level_percent": level,
                "usb_connected": usb,
                "charging": charging,
                "voltage_mv": mv,
                "reason": None if reason == "none" else reason,
                "app_version": chunk.app_version,
            }
        )
    return entries


def _read_battery_log(log: Path) -> list[dict]:
    if not log.exists():
        return []
    out = []
    with log.open(encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                out.append(json.loads(line))
    return out


def record_battery(path: str, data: bytes) -> int:
    """Append a stored Sleep chunk's battery entries to the log. Returns how many.

    Entries are keyed on (ts, event): the watch writes a transition's entry at
    the end of one chunk and again at the start of the next, and a re-sent
    chunk must not double them.
    """
    if not is_sleep_chunk(path):
        return 0
    entries = _battery_entries(data)
    if not entries:
        return 0
    root = _root()
    root.mkdir(parents=True, exist_ok=True)
    log = root / "battery_log.jsonl"
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            seen = {(e["ts"], e["event"]) for e in _read_battery_log(log)}
            fresh = []
            for e in entries:
                key = (e["ts"], e["event"])
                if key not in seen:
                    seen.add(key)
                    fresh.append(e)
            if fresh:
                with log.open("a", encoding="utf-8") as fh:
                    for e in fresh:
                        fh.write(json.dumps(e) + "\n")
                    fh.flush()
                    os.fsync(fh.fileno())
            return len(fresh)
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def battery_log(days: int, now: datetime | None = None) -> list[dict]:
    """Entries from the last ``days`` days, newest first."""
    cutoff = ((now or datetime.now(UTC)).timestamp()) - days * 86400
    rows = [
        e
        for e in _read_battery_log(_root() / "battery_log.jsonl")
        if datetime.fromisoformat(e["ts"]).timestamp() >= cutoff
    ]
    rows.sort(key=lambda e: e["ts"], reverse=True)
    return rows


def rebuild_battery_log() -> int:
    """Regenerate the log from every Sleep chunk held, for a lost or stale log.

    Returns the number of entries. Reads the newest content of each path.
    """
    held = current()
    entries: dict[tuple[str, str], dict] = {}
    for path, entry in held.items():
        if not is_sleep_chunk(path):
            continue
        file = _root() / "files" / entry.stored_as
        if not file.exists():
            continue
        for e in _battery_entries(file.read_bytes()):
            entries.setdefault((e["ts"], e["event"]), e)
    root = _root()
    root.mkdir(parents=True, exist_ok=True)
    log = root / "battery_log.jsonl"
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            tmp = log.with_name(log.name + ".part")
            with tmp.open("w", encoding="utf-8") as fh:
                for _, e in sorted(entries.items()):
                    fh.write(json.dumps(e) + "\n")
            os.replace(tmp, log)
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)
    return len(entries)
