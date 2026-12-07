"""Drinks from the watch's log files (plan 0027): read back for the calendar."""

import json
import zlib

import pytest

from app.config import settings


@pytest.fixture()
def una_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    return tmp_path / "una"


def _put(client, path, event: dict):
    data = json.dumps(event).encode()
    r = client.put(
        "/api/watch/files",
        params={"path": path},
        content=data,
        headers={
            "Content-Type": "application/octet-stream",
            "X-Watch-Size": str(len(data)),
            "X-Watch-Mtime": "1763800000000000",
            "X-Watch-Crc32": f"{zlib.crc32(data):08x}",
        },
    )
    assert r.status_code == 200


PST = -28800


def _drink(t, oz=16.0, abv=5.0):
    return {"v": 1, "kind": "drink", "t": t, "tz": PST, "oz": oz, "abv": abv}


def test_drinks_by_local_date_without_undone(client, una_dir):
    # 2026-12-03 22:02 PST is 2026-12-04 06:02 UTC: filed under the 3rd.
    _put(client, "/Apps/Drinks/Log/20261203/220226.json", _drink(1796364146, 10.0, 15.0))
    _put(client, "/Apps/Drinks/Log/20261204/192008.json", _drink(1796440808, 3.5, 35.0))
    _put(
        client,
        "/Apps/Drinks/Log/20261204/192029.json",
        {"v": 1, "kind": "undo", "t": 1796440829, "tz": PST, "ref": "20261204/192008"},
    )
    _put(client, "/Apps/Drinks/Log/20261204/192046.json", _drink(1796440846, 3.5, 35.0))
    # Not a drinks event: a sleep chunk elsewhere, and a log file of another shape.
    _put(client, "/Apps/Drinks/Log/20261204/notes.json", _drink(1796440900))

    r = client.get("/api/watch/drinks", params={"start": "2026-12-01", "end": "2026-12-31"})
    assert r.status_code == 200
    got = r.json()
    assert [d["id"] for d in got] == ["Drinks/20261203/220226", "Drinks/20261204/192046"]
    assert got[0]["date"] == "2026-12-03"
    assert got[0]["t"] == "2026-12-03T22:02:26-08:00"
    # 10 oz at 15 %: 35.0 g, 2.5 standard drinks.
    assert got[0]["grams"] == pytest.approx(35.0, abs=0.1)
    assert got[0]["standard_drinks"] == pytest.approx(2.5, abs=0.01)


def test_range_is_inclusive_and_checked(client, una_dir):
    _put(client, "/Apps/Drinks/Log/20261203/220226.json", _drink(1796364146))
    one_day = client.get("/api/watch/drinks", params={"start": "2026-12-03", "end": "2026-12-03"}).json()
    assert len(one_day) == 1
    assert client.get("/api/watch/drinks", params={"start": "2026-12-04", "end": "2026-12-31"}).json() == []
    assert client.get("/api/watch/drinks", params={"start": "2026-12-04", "end": "2026-12-03"}).status_code == 422


def test_no_mirror_is_no_drinks(client, una_dir):
    assert client.get("/api/watch/drinks", params={"start": "2026-12-01", "end": "2026-12-31"}).json() == []
