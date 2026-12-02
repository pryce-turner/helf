"""Walch sleep features from the watch's streams (plan 0031 §2, §7).

Inputs are what the watch sends: activity-count sums every 15 s and heart
rate every second. Output is one feature row per 30 s epoch, as Walch et al.
2019 define them (``ojwalch/sleep_classifiers``, ``source/preprocessing``):

- **count**: Walch's count ``(sum − 18) × 3.07`` (clipped at 0), interpolated
  to 1 s, then a Gaussian-weighted mean (σ = 50 s) over the epoch ± 285 s.
- **hr**: HR interpolated to 1 s, mean removed, a difference-of-Gaussians
  filter (σ 120 s and 600 s), divided by the night's 90th percentile of
  ``|hr|``; then the standard deviation over the epoch ± 285 s.
- **cosine**: ``−cos(2π (t − 5 h) / 24 h)``, t from the first epoch.

Plain Python (the API image carries no numpy), written to give numpy's
answers: ``np.interp``, ``np.percentile`` (linear), ``np.std`` (ddof 0), and
Walch's own padding in ``convolve_with_dog``, quirk included. Training
(``scripts/train_sleep_model.py``) imports this module, so the model is fitted
on exactly these numbers.
"""

from __future__ import annotations

import math
from bisect import bisect_left, bisect_right
from collections.abc import Sequence

EPOCH_S = 30
WINDOW_S = 10 * 30 - 15  # 285: the epoch ± this many seconds
COUNT_SIGMA_S = 50
DOG_SIGMA_1 = 120
DOG_SIGMA_2 = 600
DOG_SCALAR = 0.75
HR_PERCENTILE = 90
COSINE_SHIFT_S = 5 * 3600
DAY_S = 24 * 3600

FEATURES = ("count", "hr", "cosine")


def walch_count(total: int) -> float:
    """A 15 s sum of per-second peak bins → Walch's activity count."""
    return max(0.0, (total - 18) * 3.07)


def _arange(start: float, stop: float) -> list[float]:
    """``np.arange(start, stop, 1)``."""
    n = max(0, math.ceil(stop - start))
    return [start + i for i in range(n)]


def _interp(xs: Sequence[float], xp: Sequence[float], fp: Sequence[float]) -> list[float]:
    """``np.interp`` for ascending ``xs`` and ``xp``."""
    out = []
    j = 0
    last = len(xp) - 1
    for x in xs:
        if x <= xp[0]:
            out.append(fp[0])
            continue
        if x >= xp[last]:
            out.append(fp[last])
            continue
        while xp[j + 1] < x:
            j += 1
        x0, x1 = xp[j], xp[j + 1]
        if x == x1:
            out.append(fp[j + 1])
        else:
            out.append(fp[j] + (fp[j + 1] - fp[j]) * (x - x0) / (x1 - x0))
    return out


def _percentile(values: Sequence[float], q: float) -> float:
    s = sorted(values)
    pos = (len(s) - 1) * q / 100.0
    lo = math.floor(pos)
    hi = min(lo + 1, len(s) - 1)
    return s[lo] + (s[hi] - s[lo]) * (pos - lo)


def _std(values: Sequence[float]) -> float:
    n = len(values)
    m = sum(values) / n
    return math.sqrt(sum((v - m) ** 2 for v in values) / n)


def _smooth_gauss(y: Sequence[float]) -> float:
    """Walch's ``utils.smooth_gauss(y, len(y))``."""
    n = len(y)
    mu = int(n / 2.0)
    box = [math.exp(-0.5 * ((i - mu) / COUNT_SIGMA_S) ** 2) for i in range(n)]
    total = sum(box)
    return sum(b / total * v for b, v in zip(box, y))


def _convolve_with_dog(y: Sequence[float], box_pts: int) -> list[float]:
    """Walch's ``utils.convolve_with_dog``, padding included.

    The second ``np.insert`` puts the mirrored tail *before* the last sample,
    not after it; reproduced, since the model is trained on it.
    """
    mean = sum(y) / len(y)
    y = [v - mean for v in y]
    mu = int(box_pts / 2.0)
    box = [
        math.exp(-0.5 * ((i - mu) / DOG_SIGMA_1) ** 2)
        - DOG_SCALAR * math.exp(-0.5 * ((i - mu) / DOG_SIGMA_2) ** 2)
        for i in range(box_pts)
    ]
    half = int(box_pts / 2)
    y = y[:half][::-1] + y
    tail = y[-half:][::-1]
    y = y[:-1] + tail + y[-1:]
    # 'valid' convolution; the kernel is symmetric, so no flip is needed.
    n = len(y) - box_pts + 1
    return [sum(box[k] * y[i + k] for k in range(box_pts)) for i in range(n)]


def _window(ts: Sequence[float], epoch_start: float) -> tuple[int, int]:
    """Indices of ``ts`` strictly inside the epoch ± WINDOW_S."""
    lo = epoch_start - WINDOW_S
    hi = epoch_start + EPOCH_S + WINDOW_S
    return bisect_right(ts, lo), bisect_left(ts, hi)


def count_feature(times: Sequence[float], sums: Sequence[int], epochs: Sequence[float]) -> list[float | None]:
    """Per epoch; None where the window holds no data."""
    ts = _arange(min(times), max(times))
    vals = _interp(ts, times, [walch_count(s) for s in sums])
    out: list[float | None] = []
    for e in epochs:
        a, b = _window(ts, e)
        out.append(_smooth_gauss(vals[a:b]) if b > a else None)
    return out


def hr_feature(times: Sequence[float], bpm: Sequence[float], epochs: Sequence[float]) -> list[float | None]:
    ts = _arange(min(times), max(times))
    vals = _interp(ts, times, bpm)
    if len(vals) <= WINDOW_S:
        return [None] * len(epochs)
    vals = _convolve_with_dog(vals, WINDOW_S)
    scalar = _percentile([abs(v) for v in vals], HR_PERCENTILE)
    if scalar > 0:
        vals = [v / scalar for v in vals]
    out: list[float | None] = []
    for e in epochs:
        a, b = _window(ts, e)
        out.append(_std(vals[a:b]) if b > a else None)
    return out


def cosine_feature(epochs: Sequence[float], origin: float | None = None) -> list[float]:
    """Walch measures t from the first scored epoch, which in the study was
    lights-out. ``origin`` moves that zero (the watch starts recording only
    after ~20 still minutes)."""
    first = epochs[0] if origin is None else origin
    return [-math.cos((e - first - COSINE_SHIFT_S) * 2 * math.pi / DAY_S) for e in epochs]


def features(
    count_times: Sequence[float],
    count_sums: Sequence[int],
    hr_times: Sequence[float],
    hr_bpm: Sequence[float],
    epochs: Sequence[float],
    cosine_origin: float | None = None,
) -> list[list[float] | None]:
    """One ``[count, hr, cosine]`` row per epoch start (unix seconds,
    ascending), or None where count or HR has no data in the window."""
    if not epochs or not count_times or not hr_times:
        return [None] * len(epochs)
    c = count_feature(count_times, count_sums, epochs)
    h = hr_feature(hr_times, hr_bpm, epochs)
    cos = cosine_feature(epochs, cosine_origin)
    return [None if a is None or b is None else [a, b, z] for a, b, z in zip(c, h, cos)]
