"""One-sided movements: one set covers both sides (plan 0034)."""

import pytest
from sqlalchemy import text

pytestmark = pytest.mark.usefixtures("db_engine")

SIDE_PLANK = {
    "name": "Side Plank",
    "category": "Core",
    "each_side": True,
    "time_enabled": True,
}


def _side_plank(client):
    created = client.post("/api/exercises/", json=SIDE_PLANK)
    assert created.status_code == 201, created.text
    return created.json()


def test_the_flag_round_trips_and_defaults_off(client):
    assert _side_plank(client)["each_side"] is True
    plain = client.post("/api/exercises/", json={"name": "Plank", "category": "Core"}).json()
    assert plain["each_side"] is False

    flipped = client.put(f"/api/exercises/{plain['doc_id']}", json={"each_side": True}).json()
    assert flipped["each_side"] is True
    # Omitted is "leave it alone".
    renamed = client.put(f"/api/exercises/{plain['doc_id']}", json={"rating": 3}).json()
    assert renamed["each_side"] is True


def test_every_kind_of_tile_carries_it(client):
    _side_plank(client)
    tile = {"exercise": "Side Plank", "category": "Core", "reps": 6, "work_seconds": 10}

    day = client.post("/api/workouts/", json={"date": "2026-12-11", **tile}).json()
    assert day["each_side"] is True

    queued = client.post("/api/upcoming/", json={"session": 1, **tile}).json()
    assert queued["each_side"] is True

    preset = client.post("/api/presets/", json={"name": "Big 3"}).json()
    item = client.post(f"/api/presets/{preset['doc_id']}/items", json=tile).json()
    assert item["each_side"] is True

    other = client.post(
        "/api/workouts/",
        json={"date": "2026-12-11", "exercise": "Squat", "category": "Legs", "reps": 5},
    ).json()
    assert other["each_side"] is False


def test_a_completed_one_sided_set_claims_both_sides(client):
    _side_plank(client)
    tile = client.post(
        "/api/workouts/",
        json={
            "date": "2026-12-11",
            "exercise": "Side Plank",
            "category": "Core",
            "reps": 6,
            "work_seconds": 10,
            "rest_seconds": 2,
        },
    ).json()
    done = client.patch(f"/api/workouts/{tile['doc_id']}/complete", json={"completed": True}).json()
    # Reps stay per side; the time is both sides: 2 x 6 x 10s of work and
    # 2 x 5 x 2s of rest between reps.
    assert done["completed_reps"] == 6
    assert done["actual_work_seconds"] == 120
    assert done["actual_rest_seconds"] == 20


def test_created_already_completed_also_claims_both_sides(client):
    _side_plank(client)
    tile = client.post(
        "/api/workouts/",
        json={
            "date": "2026-12-11",
            "exercise": "Side Plank",
            "category": "Core",
            "reps": 2,
            "work_seconds": 30,
            "completed_at": "2026-12-11T10:00:00",
        },
    ).json()
    assert tile["actual_work_seconds"] == 120


def test_the_audit_log_records_the_flag(client, db_session):
    created = _side_plank(client)
    client.put(f"/api/exercises/{created['doc_id']}", json={"each_side": False})
    row = db_session.execute(
        text(
            "SELECT json_extract(old_values, '$.each_side'), json_extract(new_values, '$.each_side') "
            "FROM audit_log WHERE table_name = 'exercises' AND op = 'UPDATE' "
            "ORDER BY id DESC LIMIT 1"
        )
    ).one()
    assert tuple(row) == (1, 0)
