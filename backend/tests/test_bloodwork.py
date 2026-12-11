"""Bloodwork CSV import (plan 0035). Synthetic data only - no real results."""

import io
import zipfile

import pytest
from sqlalchemy import text

from app.services.bloodwork_import import metric_name, parse_range, parse_value

pytestmark = pytest.mark.usefixtures("db_engine")

HEADER = "marker,value,unit,reference_range,status,time\n"
JAN = HEADER + (
    "ApoB,100,mg/dL,0 - 90,outOfRange,2026-01-10\n"
    "hs-CRP (High-Sensitivity C-Reactive Protein),<0.5,mg/L,0 - 3.0,optimal,2026-01-10\n"
    "Hematocrit,45.1,pct,39.8 - 51.6,optimal,2026-01-10\n"
)
FEB = HEADER + (
    "ApoB,95,mg/dL,0 - 90,outOfRange,2026-02-10\n"
    "LDL/ApoB Ratio,1.4,-,1.2 - 1.4,optimal,2026-02-10\n"
)


def _zip(files: dict[str, str]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, body in files.items():
            z.writestr(name, body)
        z.writestr("__MACOSX/._junk.csv", "junk")
    return buf.getvalue()


def _upload(client, payload: bytes, name="export.zip"):
    r = client.post("/api/bloodwork/import", content=payload, headers={"X-Filename": name})
    assert r.status_code == 200, r.text
    return r.json()


def test_names_values_and_ranges():
    assert metric_name("ApoB", "mg/dL") == "apob_mg_dl"
    assert metric_name("hs-CRP (High-Sensitivity C-Reactive Protein)", "mg/L") == "hs_crp_mg_l"
    assert metric_name("Alkaline Phosphatase (ALP)", "U/L") == "alkaline_phosphatase_u_l"
    assert metric_name("Hematocrit", "%") == "hematocrit_pct"
    assert metric_name("LDL/ApoB Ratio", None) == "ldl_apob_ratio"
    assert parse_value("9.67") == (9.67, None)
    assert parse_value("<0.5") == (0.5, "<0.5")
    assert parse_value("Negative") == (None, "Negative")
    assert parse_range("4.8 - 19.5") == (4.8, 19.5)
    assert parse_range("< 200") == (None, 200)
    assert parse_range(">60") == (60, None)


def test_a_zip_imports_one_observation_per_test(client, db_session):
    report = _upload(client, _zip({"a/jan.csv": JAN, "feb.csv": FEB}))
    assert report["files_found"] == 2  # the __MACOSX entry is not a file
    assert report["files_imported"] == 2
    assert report["results_written"] == 5
    assert report["tests"] == ["2026-01-10", "2026-02-10"]
    assert set(report["new_markers"]) == {"ApoB", "hs-CRP (High-Sensitivity C-Reactive Protein)", "Hematocrit", "LDL/ApoB Ratio"}

    crp = db_session.execute(text(
        "SELECT m.value, m.text_value, m.unit FROM metric m JOIN observation o ON o.id = m.observation_id "
        "WHERE o.source = 'rythm' AND m.name = 'hs_crp_mg_l'"
    )).one()
    assert tuple(crp) == (0.5, "<0.5", "mg/L")
    unit = db_session.execute(text("SELECT canonical_unit, ref_low, ref_high FROM metric_def WHERE name = 'apob_mg_dl'")).one()
    assert tuple(unit) == ("mg/dL", 0, 90)


def test_uploading_the_same_export_again_writes_nothing(client, db_session):
    payload = _zip({"jan.csv": JAN, "feb.csv": FEB})
    _upload(client, payload)
    before = db_session.execute(text("SELECT count(*) FROM metric")).scalar()
    again = _upload(client, payload)
    assert again["files_already_held"] == 2
    assert again["files_imported"] == 0
    assert again["results_written"] == 0
    assert db_session.execute(text("SELECT count(*) FROM metric")).scalar() == before


def test_a_new_export_adds_only_what_is_new(client):
    _upload(client, _zip({"jan.csv": JAN}))
    # The next export re-states January (a re-export, different bytes) and adds February.
    jan_again = JAN.replace("optimal,2026-01-10\n", "optimal,2026-01-10\n", 1) + "\n"
    report = _upload(client, _zip({"jan-2.csv": jan_again, "feb.csv": FEB}))
    assert report["files_imported"] == 2
    assert report["duplicates"] == 3
    assert report["results_written"] == 2
    assert report["conflicts"] == []


def test_a_changed_value_is_a_conflict_and_the_held_one_stays(client, db_session):
    _upload(client, JAN.encode(), name="jan.csv")
    changed = JAN.replace("ApoB,100", "ApoB,101")
    report = _upload(client, changed.encode(), name="jan-fixed.csv")
    assert report["conflicts"] == [{"date": "2026-01-10", "marker": "ApoB", "held": 100.0, "uploaded": 101.0}]
    held = db_session.execute(text("SELECT value FROM metric WHERE name = 'apob_mg_dl'")).scalar()
    assert held == 100


def test_a_bad_file_is_reported_and_the_rest_still_land(client):
    report = _upload(client, _zip({"jan.csv": JAN, "bad.csv": "foo,bar\n1,2\n"}))
    assert report["files_imported"] == 1
    assert any("missing column" in e for e in report["errors"])


def test_not_a_zip_or_csv_is_refused(client):
    r = client.post("/api/bloodwork/import", content=b"\x89PNG\r\n\x1a\n...", headers={"X-Filename": "x.png"})
    assert r.status_code == 400


def test_the_list_carries_each_result_as_reported(client):
    _upload(client, _zip({"jan.csv": JAN, "feb.csv": FEB}))
    tests = client.get("/api/bloodwork/").json()
    assert [t["date"] for t in tests] == ["2026-02-10", "2026-01-10"]
    jan = {r["marker"]: r for r in tests[1]["results"]}
    assert jan["ApoB"]["status"] == "outOfRange"
    assert jan["ApoB"]["reference_range"] == "0 - 90"
    assert jan["hs-CRP (High-Sensitivity C-Reactive Protein)"]["text_value"] == "<0.5"
