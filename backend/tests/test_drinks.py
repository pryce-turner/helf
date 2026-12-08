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


# --- Estimated BAC: the watch's model (Bac.cpp), checked against its tests ----

from datetime import datetime  # noqa: E402

from app.db.models import Metric, Observation  # noqa: E402

T0 = 1795813200  # 2026-11-27 13:00 PST, as in the watch's host tests


def _beer(t):
    return _drink(t, 12.0, 5.0)  # one US standard drink, 14 g


def _weigh(session, observed_at, lb):
    obs = Observation(observed_at=observed_at, source="openscale", created_at=datetime(2026, 1, 1))
    obs.metrics.append(Metric(name="body_weight_lb", value=lb, unit="lb"))
    session.add(obs)
    session.commit()


def _bac_at(curve, h):
    return min(curve["points"], key=lambda p: abs(p["h"] - h))["bac"]


def test_bac_three_beers_at_once(client, una_dir):
    for i in range(3):
        _put(client, f"/Apps/Drinks/Log/20261127/13000{i}.json", _beer(T0))
    r = client.get("/api/watch/drinks/bac", params={"date": "2026-11-27"})
    assert r.status_code == 200
    curve = r.json()
    # No weigh-in: the watch's default weight.
    assert curve["weight_lb"] == 180.0
    assert curve["weight_date"] is None
    # 42 g / (180 lb x 453.592 x 0.68) = 0.0756 %, less 0.015 %/h from the start.
    assert curve["peak_bac"] == pytest.approx(0.0756 - 0.0075, abs=0.001)
    assert curve["peak_at"].startswith("2026-11-27T13:30")
    assert _bac_at(curve, 15.0) == pytest.approx(0.0456, abs=0.001)  # 2 h after
    # Starts at zero half an hour before, back to zero ~5 h after.
    assert curve["points"][0]["h"] == pytest.approx(12.5, abs=0.02)
    assert curve["points"][0]["bac"] == 0
    assert curve["points"][-1]["bac"] == 0
    sober = datetime.fromisoformat(curve["sober_at"]).timestamp()
    assert T0 + 4.9 * 3600 <= sober <= T0 + 5.2 * 3600


def test_bac_uses_the_weigh_in_on_or_before_the_day(client, una_dir, db_session):
    _weigh(db_session, "2026-11-20 08:00:00.000000", 240.0)
    _weigh(db_session, "2026-11-28 08:00:00.000000", 120.0)  # after: not used
    _put(client, "/Apps/Drinks/Log/20261127/130000.json", _beer(T0))
    curve = client.get("/api/watch/drinks/bac", params={"date": "2026-11-27"}).json()
    assert curve["weight_lb"] == 240.0
    assert curve["weight_date"] == "2026-11-20"
    # Lighter body, higher BAC: 14 g at 240 lb peaks lower than at 180.
    assert curve["peak_bac"] < 0.0252 * 180 / 240


def test_bac_carries_over_midnight(client, una_dir):
    # Four beers at 23:30 PST on the 27th; a fifth at 00:30 on the 28th.
    late = T0 + 10.5 * 3600
    for i in range(4):
        _put(client, f"/Apps/Drinks/Log/20261127/23300{i}.json", _beer(int(late)))
    _put(client, "/Apps/Drinks/Log/20261128/003000.json", _beer(int(late + 3600)))
    curve = client.get("/api/watch/drinks/bac", params={"date": "2026-11-28"}).json()
    # The 28th's curve starts half an hour before its first drink, at the
    # BAC still left from the 27th: four beers, an hour of clearing.
    assert curve["points"][0]["h"] == 0
    assert curve["points"][0]["bac"] == pytest.approx(4 * 0.0252 - 0.015 * 0.5, abs=0.002)
    # The peak is the 28th's, after its own drink, not the 27th's.
    assert curve["peak_at"] >= "2026-11-28T00:30"


def test_bac_does_not_start_from_a_cleared_night(client, una_dir):
    _put(client, "/Apps/Drinks/Log/20261127/130000.json", _beer(T0))
    _put(client, "/Apps/Drinks/Log/20261128/130000.json", _beer(T0 + 86400))
    curve = client.get("/api/watch/drinks/bac", params={"date": "2026-11-28"}).json()
    assert curve["points"][0]["h"] == pytest.approx(12.5, abs=0.02)
    assert curve["points"][0]["bac"] == 0


def test_bac_places_buzzpoints_on_the_curve(client, una_dir):
    for i in range(3):
        _put(client, f"/Apps/Drinks/Log/20261127/13000{i}.json", _beer(T0))
    buzz = {"v": 1, "kind": "buzz", "tz": PST}
    _put(client, "/Apps/Drinks/Log/20261127/150000.json", buzz | {"t": T0 + 2 * 3600})
    _put(client, "/Apps/Drinks/Log/20261127/133000.json", buzz | {"t": T0 + 1800})
    # Outside the curve (the next day, long sober): left out.
    _put(client, "/Apps/Drinks/Log/20261128/130000.json", buzz | {"t": T0 + 86400})
    curve = client.get("/api/watch/drinks/bac", params={"date": "2026-11-27"}).json()
    assert [b["t"] for b in curve["buzzes"]] == ["2026-11-27T13:30:00-08:00", "2026-11-27T15:00:00-08:00"]
    assert curve["buzzes"][0]["h"] == pytest.approx(13.5)
    assert curve["buzzes"][0]["bac"] == pytest.approx(curve["peak_bac"], abs=0.0005)
    assert curve["buzzes"][1]["bac"] == pytest.approx(0.0456, abs=0.001)
    # A buzzpoint is not a drink.
    assert len(client.get("/api/watch/drinks", params={"start": "2026-11-27", "end": "2026-11-28"}).json()) == 3


def test_bac_404_without_drinks(client, una_dir):
    assert client.get("/api/watch/drinks/bac", params={"date": "2026-11-27"}).status_code == 404
