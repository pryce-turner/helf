"""Sleep stages and Settings › Sleep (plan 0031).

Chunks are built here with the watch's record layout (Format.hpp); the
encoder itself is pinned by ``fixtures/sleep_log_v2.bin`` in test_sleep_log.
"""

import math
import struct
import zlib

import pytest

from app.config import settings
from app.services import sleep_scoring, sleep_settings


@pytest.fixture()
def una_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    sleep_scoring._cache.clear()
    return tmp_path / "una"


# ------------------------------------------------------------- inference


def test_inference_matches_sklearn_on_the_shipped_model():
    spec = sleep_scoring.model()
    assert spec["features"] == ["count", "hr", "cosine"]
    for x, p in zip(spec["check"]["x"], spec["check"]["p"]):
        assert sleep_scoring.proba(x) == pytest.approx(p, abs=1e-9)


def test_ovr_logistic_normalises_like_sklearn():
    spec = {"model": {"kind": "ovr_logistic", "coef": [[1, 0, 0], [0, 1, 0], [0, 0, 1]], "intercept": [0, 0, 0]}}
    p = sleep_scoring.proba([0.0, 0.0, 0.0], spec)
    assert p == pytest.approx([1 / 3] * 3)


def test_stage_rule():
    spec = {"wake_threshold": 0.5, "rem_threshold": 0.35}
    assert sleep_scoring.stage([0.5, 0.2, 0.3], spec) == "wake"
    assert sleep_scoring.stage([0.4, 0.2, 0.4], spec) == "rem"
    assert sleep_scoring.stage([0.4, 0.3, 0.3], spec) == "nrem"


# ---------------------------------------------------------------- nights

BOOT = 1_000_000
UNIX0 = 1796020200  # 2026-11-30 06:30 UTC = 22:30 PST on the 29th
PST = -8 * 3600


def _chunk(start_ms, seconds, *, alarm=None):
    """One chunk of a 1.3.0 recording: CLOCK, MODE, HR_BLOCKs, COUNTs."""
    out = bytearray(b"USL1" + struct.pack("<HH", 2, 0))
    unix = UNIX0 + (start_ms - BOOT) // 1000
    out += bytes([0x01]) + struct.pack("<IIi", start_ms, unix, PST)
    out += bytes([0x11, 4 + 5]) + struct.pack("<I", start_ms) + b"1.3.0"
    if start_ms == BOOT:
        out += bytes([0x07]) + struct.pack("<IBB", start_ms, 1, 1)
    for block in range(0, seconds, 60):
        n = min(60, seconds - block)
        t0 = start_ms + block * 1000
        out += bytes([0x12, 8 + 2 * n]) + struct.pack("<II", t0, t0 + (n - 1) * 1000)
        for i in range(n):
            s = (start_ms - BOOT) // 1000 + block + i
            bpm = 48 + int(4 * math.sin(s / 500)) + (8 if 3000 < s < 3300 else 0)
            out += bytes([bpm, 3])
    for p in range(seconds // 15):
        s = (start_ms - BOOT) // 1000 + p * 15
        total = 15 if not 3000 < s < 3300 else 120
        out += bytes([0x13, 6]) + struct.pack("<IH", start_ms + p * 15000, total)
    if alarm:
        out += bytes([0x15, 10]) + struct.pack("<IBBI", *alarm)
    return bytes(out)


def _store(client, path, data):
    r = client.put(
        "/api/watch/files",
        params={"path": path},
        content=data,
        headers={
            "Content-Type": "application/octet-stream",
            "X-Watch-Size": str(len(data)),
            "X-Watch-Mtime": "1",
            "X-Watch-Crc32": f"{zlib.crc32(data):08x}",
        },
    )
    assert r.status_code == 200, r.text


def test_a_night_is_scored_from_its_streams(client, una_dir):
    # Two hours in two chunks, an alarm ring in the second.
    _store(client, "/Apps/SleepLog/Sleep/20261129/223000.bin", _chunk(BOOT, 3600))
    _store(
        client,
        "/Apps/SleepLog/Sleep/20261129/233000.bin",
        _chunk(BOOT + 3_600_000, 3600, alarm=(BOOT + 7_000_000, 2, 1, UNIX0 + 7200)),
    )

    nights = client.get("/api/watch/sleep/nights", params={"days": 3650}).json()
    assert [n["night"] for n in nights] == ["2026-11-29"]
    n = nights[0]
    assert n["scored"] and not n["raw_only"]
    assert n["app_versions"] == ["1.3.0"]
    assert n["alarms"][0]["event"] == "ring" and n["alarms"][0]["reason"] == "arousal"
    assert n["alarms"][0]["t"].endswith("-08:00")
    s = n["summary"]
    assert s["scored_minutes"] == pytest.approx(s["wake_minutes"] + s["nrem_minutes"] + s["rem_minutes"])
    assert 100 < s["scored_minutes"] <= 120
    assert 40 < s["hr_avg_bpm"] < 60

    detail = client.get("/api/watch/sleep/nights/2026-11-29").json()
    assert len(detail["epochs"]) == s["scored_minutes"] * 2
    e = detail["epochs"][0]
    assert e["stage"] in {"wake", "nrem", "rem"}
    assert sum(e["p"]) == pytest.approx(1, abs=0.01)
    assert e["t"].startswith("2026-11-29T22:30")
    assert detail["model"]["kind"] == sleep_scoring.model()["model"]["kind"]


def test_raw_only_nights_are_listed_not_scored(client, una_dir):
    out = bytearray(b"USL1" + struct.pack("<HH", 2, 0))
    out += bytes([0x01]) + struct.pack("<IIi", BOOT, UNIX0, PST)
    out += bytes([0x02, 2]) + struct.pack("<I", BOOT) + struct.pack("<Bhhh", 0, 1, 2, 1000) * 2
    _store(client, "/Apps/SleepLog/Sleep/20261129/223000.bin", bytes(out))
    n = client.get("/api/watch/sleep/nights", params={"days": 3650}).json()[0]
    assert n["raw_only"] and not n["scored"] and n["summary"] is None


def test_unknown_night(client, una_dir):
    assert client.get("/api/watch/sleep/nights/2020-01-01").status_code == 404
    assert client.get("/api/watch/sleep/nights/yesterday").status_code == 422


# -------------------------------------------------------------- settings


def test_settings_round_trip_and_push(client, una_dir):
    s = client.get("/api/watch/sleep/settings").json()
    assert s["settings"]["alarm"]["enabled"] is False
    assert s["on_watch"] is False and s["pushed"] is None
    assert s["watch_path"] == "/Apps/SleepLog/alarm.json"

    body = {"alarm": {"enabled": True, "time": "06:45", "days": [5, 1, 1], "window_min": 20,
                      "hr_rise_bpm": 4, "buzzer": True}, "raw": False}
    s = client.put("/api/watch/sleep/settings", json=body).json()
    assert s["settings"]["alarm"]["days"] == [1, 5]
    assert s["config"] == (
        '{"v":1,"alarm":{"enabled":true,"time":"06:45","days":[1,5],"windowMin":20,'
        '"hrRiseBpm":4,"buzzer":true},"raw":false}\n'
    )
    assert s["crc32"] == zlib.crc32(s["config"].encode())

    s = client.post("/api/watch/sleep/settings/pushed", json={"crc32": s["crc32"]}).json()
    assert s["on_watch"] is True
    # A change makes the watch's copy stale again.
    body["raw"] = True
    assert client.put("/api/watch/sleep/settings", json=body).json()["on_watch"] is False


@pytest.mark.parametrize(
    "alarm",
    [{"time": "7:00"}, {"time": "24:00"}, {"days": [7]}, {"window_min": 500}, {"hr_rise_bpm": 0}],
)
def test_settings_refuse_what_the_watch_cannot_read(client, una_dir, alarm):
    r = client.put("/api/watch/sleep/settings", json={"alarm": alarm})
    assert r.status_code == 422


def test_settings_file_lives_beside_the_mirror(client, una_dir):
    client.put("/api/watch/sleep/settings", json={"raw": True})
    assert (una_dir / "sleep_settings.json").exists()
    assert sleep_settings.load().raw is True


# ---------------------------------------------------------------- metrics


def _rows(db_engine):
    from sqlalchemy import text

    with db_engine.connect() as c:
        obs = c.execute(text("SELECT id, observed_at, date FROM observation WHERE source = 'sleeplog'")).all()
        metrics = dict(
            c.execute(
                text("SELECT m.name, m.value FROM metric m JOIN observation o ON o.id = m.observation_id "
                     "WHERE o.source = 'sleeplog'")
            ).all()
        )
        docs = c.execute(text("SELECT external_id FROM document WHERE kind = 'sleep_night'")).scalars().all()
    return obs, metrics, docs


def test_an_uploaded_night_lands_in_metric_and_updates_in_place(client, una_dir, db_engine):
    _store(client, "/Apps/SleepLog/Sleep/20261129/223000.bin", _chunk(BOOT, 3600))
    obs, metrics, docs = _rows(db_engine)
    assert len(obs) == 1 and docs == ["2026-11-29"]
    # Filed under the morning it ended... here an hour in, still the 29th, Pacific.
    first_at = obs[0][1]
    assert set(metrics) >= {
        "sleep_hours", "sleep_rem_minutes", "sleep_nrem_minutes", "sleep_wake_minutes",
        "sleep_waso_minutes", "sleep_recorded_minutes", "sleep_efficiency_pct", "sleep_hr_avg_bpm",
    }
    assert metrics["sleep_hours"] * 60 == pytest.approx(metrics["sleep_rem_minutes"] + metrics["sleep_nrem_minutes"], abs=0.1)

    # The next hour arrives: the same observation, moved to the new end, values grown.
    _store(client, "/Apps/SleepLog/Sleep/20261129/233000.bin", _chunk(BOOT + 3_600_000, 3600))
    obs2, metrics2, docs2 = _rows(db_engine)
    assert [o[0] for o in obs2] == [obs[0][0]] and docs2 == ["2026-11-29"]
    assert obs2[0][1] > first_at
    assert metrics2["sleep_recorded_minutes"] > metrics["sleep_recorded_minutes"]

    # Re-deriving changes nothing.
    r = client.post("/api/watch/sleep/record", params={"days": 3650})
    assert r.status_code == 200 and r.json() == {"nights": {"2026-11-29": 0}}


def test_a_night_ending_after_midnight_is_filed_under_the_morning(client, una_dir, db_engine):
    # 22:30 PST start; three hours ends at 01:30 on the 30th.
    for h in range(3):
        _store(client, f"/Apps/SleepLog/Sleep/20261129/2{2 + h}3000.bin", _chunk(BOOT + h * 3_600_000, 3600))
    obs, _, docs = _rows(db_engine)
    assert docs == ["2026-11-29"]
    assert obs[0][2] == "2026-11-30"


def test_raw_only_nights_write_nothing(client, una_dir, db_engine):
    out = bytearray(b"USL1" + struct.pack("<HH", 2, 0))
    out += bytes([0x01]) + struct.pack("<IIi", BOOT, UNIX0, PST)
    out += bytes([0x02, 2]) + struct.pack("<I", BOOT) + struct.pack("<Bhhh", 0, 1, 2, 1000) * 2
    _store(client, "/Apps/SleepLog/Sleep/20261129/223000.bin", bytes(out))
    assert _rows(db_engine) == ([], {}, [])


# ------------------------------------------------------- one sleep, one night

H = 3_600_000


def test_a_sleep_past_noon_is_not_split(client, una_dir, db_engine):
    # 10:30 to 13:30 PST on the 30th, in hourly chunks: one sleep, named for
    # the evening it began in (the 29th), however far past noon it runs.
    for h in range(3):
        _store(client, f"/Apps/SleepLog/Sleep/20261130/1{h}3000.bin", _chunk(BOOT + (12 + h) * H, 3600))
    nights = client.get("/api/watch/sleep/nights", params={"days": 3650}).json()
    assert [n["night"] for n in nights] == ["2026-11-29"]
    assert nights[0]["summary"]["end"].startswith("2026-11-30T13:29")
    assert _rows(db_engine)[2] == ["2026-11-29"]


def test_a_gap_starts_a_new_night(client, una_dir):
    _store(client, "/Apps/SleepLog/Sleep/20261129/223000.bin", _chunk(BOOT, 3600))
    # Two hours later, 01:30: past SESSION_GAP_S, a separate sleep (same evening).
    _store(client, "/Apps/SleepLog/Sleep/20261130/013000.bin", _chunk(BOOT + 3 * H, 3600))
    # 13:30 the next day: a new evening's sleep.
    _store(client, "/Apps/SleepLog/Sleep/20261130/133000.bin", _chunk(BOOT + 15 * H, 3600))
    nights = client.get("/api/watch/sleep/nights", params={"days": 3650}).json()
    assert [n["night"] for n in nights] == ["2026-11-30", "2026-11-29"]


def test_a_chunk_bridging_two_sleeps_merges_them_and_drops_the_stale_night(client, una_dir, db_engine):
    # 10:30-11:30 and 12:30-13:30 on the 30th: just over an hour apart, so two
    # sleeps, the 29th's and (begun after noon) the 30th's.
    _store(client, "/Apps/SleepLog/Sleep/20261130/103000.bin", _chunk(BOOT + 12 * H, 3600))
    _store(client, "/Apps/SleepLog/Sleep/20261130/123000.bin", _chunk(BOOT + 14 * H, 3600))
    assert sorted(_rows(db_engine)[2]) == ["2026-11-29", "2026-11-30"]
    # 11:30-12:30 arrives late and closes the gap: one sleep, one written night.
    _store(client, "/Apps/SleepLog/Sleep/20261130/113000.bin", _chunk(BOOT + 13 * H, 3600))
    obs, metrics, docs = _rows(db_engine)
    assert docs == ["2026-11-29"] and len(obs) == 1
    assert metrics["sleep_recorded_minutes"] > 150
