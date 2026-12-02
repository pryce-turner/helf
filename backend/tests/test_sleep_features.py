"""Walch features in plain Python against Walch's own numpy code (plan 0031).

The expected values were computed with the numpy reference in
``scripts/train_sleep_model.py`` (``walch_reference``) on the synthetic night
below; the plain-Python port matched it to 1e-14 there. The training script's
``--check`` does the same comparison on real PhysioNet subjects.
"""

import math

import pytest

from app.services import sleep_features as sf

T0 = 1764500000.0


def _night():
    ct = [T0 + 15 * i for i in range(480)]
    cs = [15 + int(40 * max(0, math.sin(i / 23.0)) ** 3) for i in range(480)]
    ht = [T0 + i for i in range(7200)]
    hb = [50 + 6 * math.sin(i / 400.0) + (3 if (i // 300) % 5 == 0 else 0) for i in range(7200)]
    ep = [T0 + 30 * i for i in range(10, 230)]
    return ct, cs, ht, hb, ep


@pytest.fixture(scope="module")
def rows():
    return sf.features(*_night())


@pytest.mark.parametrize(
    "k, expected",
    [
        (0, [49.8910415617, 0.1683985224, -0.2588190451]),
        (77, [98.2232882944, 0.3419082288, -0.4166774817]),
        (219, [75.4910505566, 0.0851886354, -0.6739801115]),
    ],
)
def test_matches_walchs_numpy(rows, k, expected):
    assert rows[k] == pytest.approx(expected, abs=1e-9)


def test_walch_count_scaling():
    assert sf.walch_count(15) == 0.0  # a still wrist: 15 seconds of bin 1
    assert sf.walch_count(18) == 0.0
    assert sf.walch_count(118) == pytest.approx(307.0)


def test_epochs_outside_the_data_are_none():
    ct, cs, ht, hb, _ = _night()
    rows = sf.features(ct, cs, ht, hb, [T0 - 3600, T0 + 600])
    assert rows[0] is None
    assert rows[1] is not None


def test_cosine_origin_moves_the_zero():
    ep = [T0, T0 + 3600]
    assert sf.cosine_feature(ep)[0] == pytest.approx(-math.cos(-5 * 3600 * 2 * math.pi / 86400))
    shifted = sf.cosine_feature(ep, origin=T0 - 1200)
    assert shifted[0] == pytest.approx(-math.cos((1200 - 5 * 3600) * 2 * math.pi / 86400))


def test_nothing_to_score_without_streams():
    assert sf.features([], [], [T0], [50], [T0]) == [None]
