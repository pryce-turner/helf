"""The UNA Watch file mirror - plan 0023.

What matters: a file lands only if its bytes match the CRC the watch computed,
a re-upload is a no-op, changed content never overwrites what came before, and
no path can escape the mirror directory.
"""

import json
import zlib

import pytest

from app.config import settings


@pytest.fixture()
def una_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    return tmp_path / "una"


def _put(client, path, data: bytes, mtime="1763800000000000", crc=None, size=None):
    return client.put(
        "/api/watch/files",
        params={"path": path},
        content=data,
        headers={
            "Content-Type": "application/octet-stream",
            "X-Watch-Size": str(len(data) if size is None else size),
            "X-Watch-Mtime": mtime,
            "X-Watch-Crc32": f"{zlib.crc32(data) if crc is None else crc:08x}",
        },
    )


PATH = "/DailyHealth/202611/dh_20261121.json"


def test_upload_then_manifest(client, una_dir):
    body = b'{"dailySteps": 7000}'
    r = _put(client, PATH, body)
    assert r.status_code == 200
    assert r.json() == {"path": PATH, "status": "stored", "stored_as": PATH[1:]}
    assert (una_dir / "files" / PATH[1:]).read_bytes() == body

    files = client.get("/api/watch/files").json()["files"]
    assert len(files) == 1
    assert files[0] | {"received_at": None} == {
        "path": PATH,
        "size": len(body),
        "mtime": "1763800000000000",
        "crc32": zlib.crc32(body),
        "received_at": None,
    }


def test_reupload_is_a_noop(client, una_dir):
    _put(client, PATH, b"{}")
    assert _put(client, PATH, b"{}").json()["status"] == "unchanged"
    lines = (una_dir / "manifest.jsonl").read_text().splitlines()
    assert len(lines) == 1


def test_same_bytes_new_mtime_is_recorded_without_a_second_copy(client, una_dir):
    _put(client, PATH, b"{}")
    r = _put(client, PATH, b"{}", mtime="1763900000000000")
    assert r.json()["status"] == "touched"
    assert client.get("/api/watch/files").json()["files"][0]["mtime"] == "1763900000000000"
    assert len(list((una_dir / "files").rglob("*.json*"))) == 1


def test_changed_content_is_kept_beside_the_original(client, una_dir):
    _put(client, PATH, b'{"v": 1}')
    second = b'{"v": 2}'
    r = _put(client, PATH, second, mtime="1763900000000000")
    assert r.json()["status"] == "stored"
    assert r.json()["stored_as"] == f"{PATH[1:]}.v{zlib.crc32(second):08x}"
    assert (una_dir / "files" / PATH[1:]).read_bytes() == b'{"v": 1}'
    assert client.get("/api/watch/files").json()["files"][0]["crc32"] == zlib.crc32(second)


def test_crc_mismatch_is_refused_and_writes_nothing(client, una_dir):
    r = _put(client, PATH, b"{}", crc=0xDEADBEEF)
    assert r.status_code == 422
    assert "CRC" in r.json()["detail"]
    assert client.get("/api/watch/files").json()["files"] == []


def test_size_mismatch_is_refused(client, una_dir):
    assert _put(client, PATH, b"{}", size=99).status_code == 422


@pytest.mark.parametrize(
    "path",
    ["relative.json", "/a/../../etc/passwd", "/a/./b", "/", "/a\\b", "/dir/"],
)
def test_paths_cannot_escape_the_mirror(client, una_dir, path):
    assert _put(client, path, b"x").status_code == 422
    assert not (una_dir / "files").exists() or not any((una_dir / "files").rglob("*"))


def test_binary_files_survive_byte_for_byte(client, una_dir):
    fit = bytes(range(256)) * 40
    path = "/Apps/Running/Activity/202611/activity_1.fit"
    assert _put(client, path, fit).status_code == 200
    assert (una_dir / "files" / path[1:]).read_bytes() == fit


def test_manifest_is_append_only_json_lines(client, una_dir):
    _put(client, PATH, b"1")
    _put(client, PATH, b"2")
    lines = [json.loads(x) for x in (una_dir / "manifest.jsonl").read_text().splitlines()]
    assert [x["crc32"] for x in lines] == [zlib.crc32(b"1"), zlib.crc32(b"2")]


# --- battery log (plan 0024 §11) --------------------------------------------

import struct  # noqa: E402
from datetime import UTC, datetime  # noqa: E402

CHUNK = "/Apps/SleepLog/Sleep/20261128/230000.bin"


def _chunk(unix_s: int, app_version: str, entries: list[tuple]) -> bytes:
    """A v2 SleepLog chunk: header, CLOCK (boot 1000 ms = unix_s), APP, then
    BATTERY records of (offset_ms, event, tenths, flags, mv, reason)."""
    out = b"USL1" + struct.pack("<HH", 2, 0)
    out += b"\x01" + struct.pack("<IIi", 1000, unix_s, 0)
    version = app_version.encode()
    out += b"\x11" + bytes([4 + len(version)]) + struct.pack("<I", 1000) + version
    for off, event, tenths, flags, mv, reason in entries:
        out += b"\x10\x0b" + struct.pack("<IBHBHB", 1000 + off, event, tenths, flags, mv, reason)
    return out


def _now_s() -> int:
    return int(datetime.now(UTC).timestamp())


def test_battery_log_comes_from_uploaded_chunks_newest_first(client, una_dir):
    t0 = _now_s() - 3600
    data = _chunk(
        t0,
        "1.1.0",
        [
            (0, 1, 873, 0, 4012, 0),  # app_start
            (60_000, 2, 861, 0, 3990, 1),  # recording_start, still
            (1_800_000, 3, 0xFFFF, 3, 0, 8),  # recording_stop, awake, level unknown
        ],
    )
    assert _put(client, CHUNK, data).json()["status"] == "stored"

    r = client.get("/api/watch/battery-log")
    assert r.status_code == 200
    entries = r.json()["entries"]
    assert [e["event"] for e in entries] == ["recording_stop", "recording_start", "app_start"]
    stop, start, boot = entries
    assert stop["level_percent"] is None and stop["reason"] == "awake"
    assert stop["usb_connected"] is True and stop["charging"] is True
    assert stop["voltage_mv"] is None
    assert start["level_percent"] == 86.1 and start["reason"] == "still"
    assert boot["level_percent"] == 87.3 and boot["voltage_mv"] == 4012
    assert boot["reason"] is None and boot["app_version"] == "1.1.0"
    assert boot["ts"] == datetime.fromtimestamp(t0, UTC).isoformat()


def test_a_transition_written_to_two_chunks_is_logged_once(client, una_dir):
    t0 = _now_s() - 600
    both = [(0, 3, 850, 0, 0, 2)]
    _put(client, CHUNK, _chunk(t0, "1.1.0", both))
    _put(client, "/Apps/SleepLog/Sleep/20261128/231000.bin", _chunk(t0, "1.1.0", both))
    assert len(client.get("/api/watch/battery-log").json()["entries"]) == 1


def test_battery_log_days_window(client, una_dir):
    old = _now_s() - 5 * 86400
    _put(client, CHUNK, _chunk(old, "1.1.0", [(0, 4, 500, 0, 0, 0)]))
    assert client.get("/api/watch/battery-log?days=3").json()["entries"] == []
    assert len(client.get("/api/watch/battery-log?days=7").json()["entries"]) == 1
    assert client.get("/api/watch/battery-log?days=0").status_code == 422


def test_battery_log_is_empty_with_nothing_uploaded(client, una_dir):
    assert client.get("/api/watch/battery-log").json() == {"entries": []}


def test_files_that_are_not_sleep_chunks_or_do_not_decode_are_still_stored(client, una_dir):
    assert _put(client, PATH, b'{"dailySteps": 1}').status_code == 200
    assert _put(client, CHUNK, b"not a sleep log").status_code == 200
    assert client.get("/api/watch/battery-log").json() == {"entries": []}


def test_rebuild_regenerates_a_lost_log(client, una_dir):
    from app.services import watch_store

    _put(client, CHUNK, _chunk(_now_s() - 60, "1.1.0", [(0, 1, 900, 0, 0, 0), (5000, 4, 899, 0, 0, 0)]))
    (una_dir / "battery_log.jsonl").unlink()
    assert client.get("/api/watch/battery-log").json() == {"entries": []}
    assert watch_store.rebuild_battery_log() == 2
    assert len(client.get("/api/watch/battery-log").json()["entries"]) == 2
    # Idempotent.
    assert watch_store.rebuild_battery_log() == 2


def test_a_chunk_with_no_battery_records_adds_nothing(client, una_dir):
    # The old (v1) format fixture, uploaded as a Sleep chunk.
    from pathlib import Path

    old = (Path(__file__).parent / "fixtures" / "sleep_log_v1.bin").read_bytes()
    assert _put(client, CHUNK, old).json()["status"] == "stored"
    assert client.get("/api/watch/battery-log?days=365").json() == {"entries": []}
    assert not (una_dir / "battery_log.jsonl").exists()
