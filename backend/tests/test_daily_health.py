"""The watch's daily totals into `metric`: steps, active minutes, resting HR."""

import json
import zlib

import pytest
from sqlalchemy import select

from app.config import settings
from app.db.models import Document, Metric, Observation
from app.services import daily_health


@pytest.fixture()
def una_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    return tmp_path / "una"


def _put(client, path, payload: dict, mtime="1796572800000000"):
    data = json.dumps(payload).encode()
    r = client.put(
        "/api/watch/files",
        params={"path": path},
        content=data,
        headers={
            "Content-Type": "application/octet-stream",
            "X-Watch-Size": str(len(data)),
            "X-Watch-Mtime": mtime,
            "X-Watch-Crc32": f"{zlib.crc32(data):08x}",
        },
    )
    assert r.status_code == 200
    return r


def _day(steps=11140, active=116, resting=46):
    return {
        "dailySteps": steps,
        "dailyFloorsUp": 0,
        "dailyFloorsDown": 12,
        "dailyActivityMinutes": active,
        "restingHeartRate": resting,
        "averageHeartRate": 73,
        "hrPerMinute": [62, 61, 60],
    }


PATH = "/DailyHealth/202612/dh_20261205.json"


def test_upload_writes_the_day(client, una_dir, db_session):
    _put(client, PATH, _day())
    r = client.get("/api/watch/daily-health/2026-12-05")
    assert r.status_code == 200
    assert r.json() == {
        "date": "2026-12-05",
        "steps": 11140,
        "floors_up": 0,
        "floors_down": 12,
        "active_minutes": 116,
        "resting_hr_bpm": 46.0,
        "hr_avg_bpm": 73.0,
    }

    obs = db_session.execute(
        select(Observation).where(Observation.observed_at == "2026-12-05 23:59:59.000000")
    ).scalar_one()
    assert obs.source == "una_watch"
    assert obs.date == "2026-12-05"
    doc = db_session.execute(select(Document).where(Document.kind == "daily_health")).scalar_one()
    assert doc.external_id == "2026-12-05"
    assert json.loads(doc.raw)["hrPerMinute"] == [62, 61, 60]


def test_new_content_updates_in_place(client, una_dir, db_session):
    _put(client, PATH, _day(steps=9000))
    _put(client, PATH, _day(steps=11140), mtime="1796572900000000")
    assert client.get("/api/watch/daily-health/2026-12-05").json()["steps"] == 11140
    rows = db_session.execute(select(Metric).where(Metric.name == "steps")).scalars().all()
    assert len(rows) == 1
    # The day's totals and three minutes of heart rate: no duplicates.
    assert len(db_session.execute(select(Observation)).scalars().all()) == 4
    assert len(db_session.execute(select(Metric).where(Metric.name == "hr_bpm")).scalars().all()) == 3


def test_unworn_and_unset_clock_days_are_skipped(client, una_dir):
    _put(client, "/DailyHealth/202612/dh_20261201.json", _day(steps=0, active=0, resting=0))
    _put(client, "/DailyHealth/200005/dh_20000522.json", _day())
    assert client.get("/api/watch/daily-health/2026-12-01").status_code == 404
    assert client.get("/api/watch/daily-health/2000-05-22").status_code == 404


def test_no_resting_hr_is_not_zero(client, una_dir):
    _put(client, PATH, _day(resting=0))
    got = client.get("/api/watch/daily-health/2026-12-05").json()
    assert got["steps"] == 11140
    assert got["resting_hr_bpm"] is None


def test_record_backfills_mirrored_days(client, una_dir, monkeypatch):
    # Files stored while recording was off, as before this existed.
    monkeypatch.setattr(daily_health, "record_file", lambda path, body: None)
    _put(client, PATH, _day())
    _put(client, "/DailyHealth/202612/dh_20261204.json", _day(steps=13656, active=152, resting=54))
    assert client.get("/api/watch/daily-health/2026-12-04").status_code == 404

    r = client.post("/api/watch/daily-health/record")
    assert r.status_code == 200
    # Six totals and three minutes of heart rate each.
    assert r.json() == {"days": {"2026-12-04": 9, "2026-12-05": 9}}
    assert client.get("/api/watch/daily-health/2026-12-04").json()["steps"] == 13656
    # Again: nothing changes.
    assert client.post("/api/watch/daily-health/record").json() == {"days": {"2026-12-04": 0, "2026-12-05": 0}}


def test_heart_rate_by_the_minute(client, una_dir, db_session):
    day = _day()
    series = [0] * 1440
    series[0], series[1], series[61], series[1439] = 62, 61, 0, 58
    series[90] = 120
    day["hrPerMinute"] = series
    _put(client, PATH, day)
    got = client.get("/api/watch/daily-health/2026-12-05/heart-rate").json()
    # Minutes without a reading (0) are left out; times are the watch's own.
    assert got == [
        {"t": "00:00", "bpm": 62.0},
        {"t": "00:01", "bpm": 61.0},
        {"t": "01:30", "bpm": 120.0},
        {"t": "23:59", "bpm": 58.0},
    ]
    # Each minute files under the day, like the totals.
    dates = {o.date for o in db_session.execute(select(Observation)).scalars()}
    assert dates == {"2026-12-05"}
    assert client.get("/api/watch/daily-health/2026-12-06/heart-rate").json() == []


def test_body_comp_views_ignore_watch_days(client, una_dir):
    _put(client, PATH, _day())
    assert client.get("/api/body-composition/").json() == []


@pytest.mark.parametrize(
    "path, day",
    [
        ("/DailyHealth/202612/dh_20261205.json", "2026-12-05"),
        ("/DailyHealth/202612/dh_20261332.json", None),
        ("/DailyHealth/200005/dh_20000522.json", None),
        ("/Apps/SleepLog/Sleep/20261205/x.bin", None),
    ],
)
def test_day_of(path, day):
    got = daily_health.day_of(path)
    assert (got.isoformat() if got else None) == day
