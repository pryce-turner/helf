"""Decoder for SleepLog chunk files from the UNA Watch (plan 0024 §4).

The format is defined in ``watch/sleep-log/Software/Libs/Header/Format.hpp``;
change both together and regenerate the fixture
(``make -C watch/sleep-log/Tests fixture``), which ``test_sleep_log.py`` reads.

Pure: bytes in, records out. Nothing here touches the database. Features
are in ``sleep_features``, scoring in ``sleep_scoring`` (plan 0031).
"""

from __future__ import annotations

import struct
from dataclasses import dataclass, field

MAGIC = b"USL1"
VERSION = 2
# v1 files are still on watches and in data/una/. v2 only adds the length-
# prefixed records from 0x10 up (BATTERY, APP), so one decoder reads both.
MIN_VERSION = 1
HEADER = struct.Struct("<4sHH")

MODE_NAMES = {0: "idle", 1: "recording"}
REASON_NAMES = {
    0: "none",
    1: "still",
    2: "walking",
    3: "unworn",
    4: "charging",
    5: "max_duration",
    6: "startup",
    7: "shutdown",
    8: "awake",
}


BATTERY_EVENT_NAMES = {
    1: "app_start",
    2: "recording_start",
    3: "recording_stop",
    4: "periodic",
}
BATTERY_UNKNOWN = 0xFFFF
# Plan 0031: ALARM records (AlarmPolicy.hpp).
ALARM_EVENT_NAMES = {1: "armed", 2: "ring", 3: "stop"}
ALARM_REASON_NAMES = {
    0: "none",
    1: "arousal",
    2: "motion",
    3: "heart_rate",
    4: "deadline",
    5: "steps",
    6: "unworn",
    7: "timeout",
    8: "disabled",
}
# Records from this tag up are `tag len:u8 payload`, so an unknown one can be skipped.
FIRST_PREFIXED_TAG = 0x10


class SleepLogError(ValueError):
    """Not a SleepLog file, or a version this decoder does not know."""


@dataclass
class Chunk:
    version: int
    # (boot_ms, unix_s, utc_offset_s); the first is always the file's own.
    clocks: list[tuple[int, int, int]] = field(default_factory=list)
    # (t_ms, x_mg, y_mg, z_mg)
    accel: list[tuple[int, int, int, int]] = field(default_factory=list)
    # (t_ms, bpm, trust)
    hr: list[tuple[int, float, float]] = field(default_factory=list)
    touch: list[tuple[int, bool]] = field(default_factory=list)
    charging: list[tuple[int, bool, bool]] = field(default_factory=list)
    steps: list[tuple[int, int]] = field(default_factory=list)
    # (t_ms, mode, reason) as names
    modes: list[tuple[int, str, str]] = field(default_factory=list)
    # (t_ms, samples, movement_mg, x_mg, y_mg, z_mg)
    minutes: list[tuple[int, int, int, int, int, int]] = field(default_factory=list)
    motion: list[tuple[int, int]] = field(default_factory=list)
    # Battery log (v2): (t_ms, event, level_percent | None, usb, charging,
    # voltage_mv | None, reason). `event` and `reason` are names.
    batteries: list[tuple[int, str, float | None, bool, bool, int | None, str]] = field(
        default_factory=list
    )
    # The build that wrote this file (APP record, v2); None for v1 files.
    app_version: str | None = None
    # Plan 0031 streams. HR_BLOCKs unpacked to (t_ms, bpm, trust), one a second.
    hr_seconds: list[tuple[int, int, int]] = field(default_factory=list)
    # (t_ms period start, sum of per-second peak bins over 15 s)
    counts: list[tuple[int, int]] = field(default_factory=list)
    # (t_ms, samples, mean_delta_mg, active)
    epochs: list[tuple[int, int, int, int]] = field(default_factory=list)
    # (t_ms, event, reason, target_unix); event and reason are names
    alarms: list[tuple[int, str, str, int]] = field(default_factory=list)
    # Bytes left over after the last whole record: a power loss mid-write.
    torn_bytes: int = 0

    def to_unix(self, t_ms: int) -> float:
        """Seconds since the epoch for a boot-relative timestamp.

        Uses the last CLOCK at or before ``t_ms``. Unsigned 32-bit
        subtraction, so a millisecond clock that wrapped still maps.
        """
        boot_ms, unix_s, _ = self.clocks[0]
        for c in self.clocks:
            if ((t_ms - c[0]) & 0xFFFFFFFF) < 0x80000000:
                boot_ms, unix_s, _ = c
        delta = (t_ms - boot_ms) & 0xFFFFFFFF
        if delta >= 0x80000000:
            delta -= 0x100000000
        return unix_s + delta / 1000.0


# Fixed-size records: tag -> payload struct (after the tag byte).
_FIXED = {
    0x01: struct.Struct("<IIi"),  # CLOCK
    0x03: struct.Struct("<Iff"),  # HR
    0x04: struct.Struct("<IB"),  # TOUCH
    0x05: struct.Struct("<IBB"),  # CHARGING
    0x06: struct.Struct("<II"),  # STEPS
    0x07: struct.Struct("<IBB"),  # MODE
    0x08: struct.Struct("<IHHhhh"),  # MINUTE
    0x09: struct.Struct("<IB"),  # MOTION
}
_ACCEL_HEAD = struct.Struct("<BI")
_ACCEL_SAMPLE = struct.Struct("<Bhhh")


_BATTERY = struct.Struct("<IBHBHB")
_HR_BLOCK_HEAD = struct.Struct("<II")
_COUNT = struct.Struct("<IH")
_EPOCH = struct.Struct("<IHHH")
_ALARM = struct.Struct("<IBBI")


def _hr_block(chunk: Chunk, payload: bytes) -> None:
    t0, t1 = _HR_BLOCK_HEAD.unpack_from(payload)
    body = payload[_HR_BLOCK_HEAD.size :]
    n = len(body) // 2
    span = (t1 - t0) & 0xFFFFFFFF
    for i in range(n):
        t = t0 if n == 1 else (t0 + round(span * i / (n - 1))) & 0xFFFFFFFF
        chunk.hr_seconds.append((t, body[2 * i], body[2 * i + 1]))


def _prefixed(chunk: Chunk, tag: int, payload: bytes) -> None:
    """One length-prefixed record. A tag this version does not know is skipped,
    and a known one shorter than it should be is ignored the same way."""
    if tag == 0x10 and len(payload) >= _BATTERY.size:
        t, event, level, flags, mv, reason = _BATTERY.unpack_from(payload)
        chunk.batteries.append(
            (
                t,
                BATTERY_EVENT_NAMES.get(event, str(event)),
                None if level == BATTERY_UNKNOWN else level / 10,
                bool(flags & 1),
                bool(flags & 2),
                mv or None,
                REASON_NAMES.get(reason, str(reason)),
            )
        )
    elif tag == 0x11 and len(payload) >= 4 and chunk.app_version is None:
        chunk.app_version = payload[4:].decode("ascii", errors="replace")
    elif tag == 0x12 and len(payload) >= _HR_BLOCK_HEAD.size:
        _hr_block(chunk, payload)
    elif tag == 0x13 and len(payload) >= _COUNT.size:
        chunk.counts.append(_COUNT.unpack_from(payload))
    elif tag == 0x14 and len(payload) >= _EPOCH.size:
        chunk.epochs.append(_EPOCH.unpack_from(payload))
    elif tag == 0x15 and len(payload) >= _ALARM.size:
        t, event, reason, target = _ALARM.unpack_from(payload)
        chunk.alarms.append(
            (t, ALARM_EVENT_NAMES.get(event, str(event)), ALARM_REASON_NAMES.get(reason, str(reason)), target)
        )


def decode(data: bytes) -> Chunk:
    if len(data) < HEADER.size:
        raise SleepLogError("too short for a SleepLog header")
    magic, version, _ = HEADER.unpack_from(data, 0)
    if magic != MAGIC:
        raise SleepLogError(f"bad magic {magic!r}")
    if not MIN_VERSION <= version <= VERSION:
        raise SleepLogError(f"unknown SleepLog version {version}")

    chunk = Chunk(version=version)
    at = HEADER.size
    end = len(data)
    while at < end:
        tag = data[at]
        if tag == 0x02:
            if at + 1 + _ACCEL_HEAD.size > end:
                break
            n, t = _ACCEL_HEAD.unpack_from(data, at + 1)
            size = 1 + _ACCEL_HEAD.size + n * _ACCEL_SAMPLE.size
            if at + size > end:
                break
            pos = at + 1 + _ACCEL_HEAD.size
            for _ in range(n):
                dt, x, y, z = _ACCEL_SAMPLE.unpack_from(data, pos)
                t = (t + dt) & 0xFFFFFFFF
                chunk.accel.append((t, x, y, z))
                pos += _ACCEL_SAMPLE.size
            at += size
            continue

        if tag >= FIRST_PREFIXED_TAG and version >= 2:
            if at + 2 > end:
                break
            length = data[at + 1]
            if at + 2 + length > end:
                break
            _prefixed(chunk, tag, data[at + 2 : at + 2 + length])
            at += 2 + length
            continue

        fmt = _FIXED.get(tag)
        if fmt is None:
            raise SleepLogError(f"unknown record tag 0x{tag:02x} at byte {at}")
        if at + 1 + fmt.size > end:
            break
        v = fmt.unpack_from(data, at + 1)
        at += 1 + fmt.size

        if tag == 0x01:
            chunk.clocks.append(v)
        elif tag == 0x03:
            chunk.hr.append(v)
        elif tag == 0x04:
            chunk.touch.append((v[0], bool(v[1])))
        elif tag == 0x05:
            chunk.charging.append((v[0], bool(v[1]), bool(v[2])))
        elif tag == 0x06:
            chunk.steps.append(v)
        elif tag == 0x07:
            chunk.modes.append(
                (v[0], MODE_NAMES.get(v[1], str(v[1])), REASON_NAMES.get(v[2], str(v[2])))
            )
        elif tag == 0x08:
            chunk.minutes.append(v)
        elif tag == 0x09:
            chunk.motion.append(v)

    chunk.torn_bytes = end - at
    if not chunk.clocks:
        raise SleepLogError("no CLOCK record: cannot place the chunk in time")
    return chunk
