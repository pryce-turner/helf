"""DEXA-anchored scale body fat (plan 0033)."""

from datetime import datetime, timedelta

import pytest
from sqlalchemy import text

from app.models.body_composition import BodyCompositionCreate
from app.repositories.body_comp_repo import BodyCompositionRepository
from app.services import body_fat_calibration as cal
from app.utils.date_helpers import PACIFIC_TZ


def _m(date, source, bf, weight=190.0):
    return {"date": date, "source": source, "body_fat_pct": bf, "weight": weight}


class TestAnchors:
    def test_same_day_reading_alone_gives_the_plain_gap(self):
        anchors = cal.build_anchors(
            [_m("2026-03-10", "openscale", 23.4), _m("2026-03-10", "bodyspec", 17.25)]
        )
        assert len(anchors) == 1
        assert anchors[0].offset == pytest.approx(-6.15)
        assert anchors[0].scale_readings == 1

    def test_nearby_readings_count_less_the_further_they_are(self):
        # Same day weighs 1, three days off weighs 0.5 with a 7-day window.
        anchors = cal.build_anchors(
            [
                _m("2026-03-10", "openscale", 24.0),
                _m("2026-03-13", "openscale", 22.0),
                _m("2026-03-30", "openscale", 99.0),  # outside the window
                _m("2026-03-10", "bodyspec", 18.0),
            ]
        )
        baseline = (24.0 * 1 + 22.0 * (1 - 3 / 8)) / (1 + (1 - 3 / 8))
        assert anchors[0].scale_body_fat_pct == pytest.approx(baseline, abs=1e-3)
        assert anchors[0].scale_readings == 2
        assert anchors[0].offset == pytest.approx(18.0 - baseline, abs=1e-3)

    def test_a_scan_with_no_scale_reading_near_it_is_not_an_anchor(self):
        anchors = cal.build_anchors(
            [_m("2026-01-01", "openscale", 23.0), _m("2026-03-10", "bodyspec", 17.0)]
        )
        assert anchors == []

    def test_manual_entries_are_not_the_scale(self):
        anchors = cal.build_anchors(
            [_m("2026-03-10", "manual", 30.0), _m("2026-03-10", "bodyspec", 17.0)]
        )
        assert anchors == []


class TestOffsetOverTime:
    ANCHORS = cal.build_anchors(
        [
            _m("2026-01-01", "openscale", 24.0),
            _m("2026-01-01", "bodyspec", 18.0),  # offset -6
            _m("2026-01-11", "openscale", 24.0),
            _m("2026-01-11", "bodyspec", 19.0),  # offset -5
        ]
    )

    def test_interpolates_between_scans(self):
        assert cal.offset_on(self.ANCHORS, "2026-01-06") == pytest.approx(-5.5)

    def test_holds_the_first_scan_before_it(self):
        assert cal.offset_on(self.ANCHORS, "2025-06-01") == pytest.approx(-6.0)

    def test_holds_the_last_scan_after_it(self):
        """Every new weigh-in lands here."""
        assert cal.offset_on(self.ANCHORS, "2027-06-01") == pytest.approx(-5.0)

    def test_no_scans_means_no_offset(self):
        assert cal.offset_on([], "2026-01-01") is None


class TestAnnotate:
    ANCHORS = cal.build_anchors(
        [_m("2026-03-10", "openscale", 24.0), _m("2026-03-10", "bodyspec", 18.0)]
    )

    def test_scale_reading_is_shifted_and_split(self):
        m = cal.annotate(_m("2026-04-01", "openscale", 25.0, weight=200.0), self.ANCHORS)
        assert m["body_fat_pct_calibrated"] == pytest.approx(19.0)
        assert m["fat_mass_lb"] == pytest.approx(38.0)
        assert m["fat_free_mass_lb"] == pytest.approx(162.0)
        assert m["body_fat_pct"] == 25.0  # the measurement is untouched

    def test_a_scan_is_its_own_truth(self):
        m = cal.annotate(_m("2026-03-10", "bodyspec", 18.0), self.ANCHORS)
        assert m["body_fat_pct_calibrated"] == 18.0

    def test_nothing_is_claimed_without_an_anchor(self):
        m = cal.annotate(_m("2026-04-01", "openscale", 25.0), [])
        assert m["body_fat_pct_calibrated"] is None
        assert m["fat_mass_lb"] is None

    def test_other_instruments_are_left_alone(self):
        m = cal.annotate(_m("2026-04-01", "manual", 25.0), self.ANCHORS)
        assert m["body_fat_pct_calibrated"] is None


@pytest.mark.usefixtures("db_engine")
class TestThroughTheApi:
    @staticmethod
    def _seed():
        repo = BodyCompositionRepository()
        now = datetime.now(PACIFIC_TZ).replace(hour=12, minute=0, second=0, microsecond=0)
        for days_ago, source, weight, fat in (
            (3, "openscale", 190.0, 24.0),
            (2, "bodyspec", 193.0, 18.0),
            (2, "openscale", 190.5, 24.0),
            (1, "openscale", 191.0, 25.0),
        ):
            ts = now - timedelta(days=days_ago, hours=0 if source == "bodyspec" else 1)
            repo.create(
                BodyCompositionCreate(
                    timestamp=ts,
                    date=ts.date().isoformat(),
                    weight=weight,
                    body_fat_pct=fat,
                ),
                source=source,
            )

    def test_measurements_carry_raw_and_calibrated(self, client):
        self._seed()
        listed = client.get("/api/body-composition/").json()
        latest_scale = next(m for m in listed if m["source"] == "openscale")
        # Baseline: 24.0 on the day (w 1) and 24.0, 25.0 a day either side.
        # The 25.0 one is the newest; its calibrated value is 25 + offset.
        cal_info = client.get("/api/body-composition/calibration").json()
        offset = cal_info["anchors"][0]["offset"]
        assert latest_scale["body_fat_pct"] == 25.0
        assert latest_scale["body_fat_pct_calibrated"] == pytest.approx(25.0 + offset, abs=0.01)
        assert cal_info["current_offset"] == pytest.approx(offset)
        assert cal_info["anchors"][0]["scale_readings"] == 3

    def test_trends_and_stats_expose_the_calibration(self, client):
        self._seed()
        trends = client.get("/api/body-composition/trends?days=30").json()
        assert len(trends["body_fat_pcts_calibrated"]) == len(trends["dates"])
        dexa_index = trends["sources"].index("bodyspec")
        assert trends["body_fat_pcts_calibrated"][dexa_index] == 18.0

        stats = client.get("/api/body-composition/stats").json()
        assert stats["body_fat_offset_scans"] == 1
        assert stats["body_fat_offset"] < -5
        # Raw change and calibrated change agree while one scan anchors both
        # ends: the shift is the same constant.
        assert stats["body_fat_calibrated_change"] == pytest.approx(
            stats["body_fat_change"], abs=0.01
        )
        assert stats["latest_body_fat_calibrated"] == pytest.approx(
            25.0 + stats["body_fat_offset"], abs=0.01
        )

    def test_nothing_is_written(self, client, db_session):
        self._seed()
        before = db_session.execute(text("SELECT count(*) FROM metric")).scalar()
        client.get("/api/body-composition/")
        client.get("/api/body-composition/stats")
        client.get("/api/body-composition/calibration")
        after = db_session.execute(text("SELECT count(*) FROM metric")).scalar()
        assert before == after
