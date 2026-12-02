"""SleepLog decoder against bytes the watch app's own encoder wrote.

``fixtures/sleep_log_v2.bin`` is produced by ``make -C watch/sleep-log/Tests
fixture`` from the C++ RecordWriter, so this test is the check that the two
sides of the format agree. The values asserted are the ones ``writeFixture``
in ``watch/sleep-log/Tests/test_main.cpp`` writes.
"""

from pathlib import Path

import pytest

from app.services.sleep_log import SleepLogError, decode

FIXTURE = Path(__file__).parent / "fixtures" / "sleep_log_v2.bin"
# The format as the first night's app wrote it. Frozen: old files still exist
# on watches and in data/una/, so the decoder must keep reading them.
FIXTURE_V1 = Path(__file__).parent / "fixtures" / "sleep_log_v1.bin"


@pytest.fixture(scope="module")
def chunk():
    return decode(FIXTURE.read_bytes())


def test_clock_places_the_chunk_on_the_wall_clock(chunk):
    assert chunk.clocks == [(5000, 1763938800, -28800)]
    assert chunk.to_unix(5000) == 1763938800
    assert chunk.to_unix(70000) == 1763938800 + 65


def test_every_record_type_decodes(chunk):
    assert chunk.touch == [(5100, True)]
    assert chunk.charging == [(5200, False, False)]
    assert chunk.steps == [(5300, 4321)]
    assert chunk.motion == [(5400, 0)]
    assert chunk.minutes == [(65000, 60, 12, -20, 15, 990)]
    assert chunk.modes == [
        (5000, "idle", "startup"),
        (70000, "recording", "still"),
        (80000, "idle", "walking"),
    ]
    assert chunk.hr == [(71000, 58.5, 0.75), (72000, 57.25, 1.0)]


def test_accel_timestamps_rebuild_from_deltas(chunk):
    assert len(chunk.accel) == 100
    assert chunk.accel[0] == (70000, -50, 0, 1000)
    assert chunk.accel[99] == (70000 + 99 * 20, 49, -99, 1000)


def test_a_torn_final_record_is_dropped_not_fatal(chunk):
    assert chunk.torn_bytes == 3
    assert len(chunk.hr) == 2


def test_rejects_what_is_not_a_sleep_log():
    with pytest.raises(SleepLogError):
        decode(b"{}")
    with pytest.raises(SleepLogError):
        decode(b"USL1\x03\x00\x00\x00")
    with pytest.raises(SleepLogError):
        decode(b"USL1\x00\x00\x00\x00")


def test_clock_wrap_maps_forward():
    data = FIXTURE.read_bytes()
    chunk = decode(data)
    chunk.clocks = [(0xFFFFFF00, 1000, 0)]
    assert chunk.to_unix(0x00000100) == pytest.approx(1000 + 0x200 / 1000)


def test_battery_log_entries_decode(chunk):
    assert chunk.version == 2
    assert chunk.app_version == "1.1.0"
    assert chunk.batteries == [
        (5000, "app_start", 87.3, False, False, 4012, "none"),
        (70000, "recording_start", 86.1, False, False, 3990, "still"),
        (80000, "recording_stop", 85.5, True, True, 4100, "walking"),
        (90000, "periodic", None, False, False, None, "none"),
    ]
    assert chunk.to_unix(70000) == 1763938800 + 65


def test_a_v1_file_still_decodes_with_no_battery_log():
    old = decode(FIXTURE_V1.read_bytes())
    assert old.version == 1
    assert old.batteries == []
    assert old.app_version is None
    assert old.modes[1] == (70000, "recording", "still")
    assert old.torn_bytes == 3


def test_an_unknown_prefixed_tag_is_skipped():
    # A record a later version adds: tag 0x20, length 3, three bytes. The
    # decoder steps over it and still reads what follows.
    data = FIXTURE.read_bytes()
    clock_end = 8 + 13
    data = data[:clock_end] + bytes([0x20, 3, 1, 2, 3]) + data[clock_end:]
    assert decode(data).batteries == decode(FIXTURE.read_bytes()).batteries


def test_a_torn_prefixed_record_is_dropped_not_fatal():
    data = FIXTURE.read_bytes()[: 8 + 13] + bytes([0x10, 11, 0, 0])
    chunk = decode(data)
    assert chunk.batteries == []
    assert chunk.torn_bytes == 4


def test_plan_0031_streams_decode(chunk):
    # Three regular samples share a block spread evenly from t0 to t1; the
    # fourth came after a gap and is a block of its own.
    assert chunk.hr_seconds == [(100000, 44, 3), (101000, 45, 2), (101999, 46, 3), (110000, 60, 1)]
    assert chunk.counts == [(100000, 15), (115000, 423)]
    assert chunk.epochs == [(100000, 1500, 7, 12)]
    assert chunk.alarms == [(120000, "ring", "arousal", 1763967600)]
    # Still version 2: the new records are length-prefixed and skippable.
    assert chunk.version == 2


def test_a_v1_file_does_not_know_prefixed_tags():
    # Version 1 had no such tags: one there is corruption, not an extension.
    data = bytearray(FIXTURE.read_bytes())
    data[4] = 1
    with pytest.raises(SleepLogError):
        decode(bytes(data))
