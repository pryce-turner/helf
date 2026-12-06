"""Sleep stages from the watch's streams (plan 0031 §7).

The watch sends activity counts (15 s) and heart rate (1 s) as COUNT and
HR_BLOCK records in its Sleep chunks. Here they are gathered into nights,
turned into Walch features (``sleep_features``) and scored with the model
``scripts/train_sleep_model.py`` wrote to ``sleep_model.json``: wake, NREM or
REM per 30 s epoch, and a summary of the night.

Computed on demand from the mirrored files, nothing stored: no migration,
and a retrained model re-scores every night. Nights recorded before 1.3.0
carry raw acceleration and no counts, so they are listed but not scored.
"""

from __future__ import annotations

import json
import math
import threading
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path

from app.services import sleep_features as sf
from app.services import sleep_log, watch_store

MODEL_PATH = Path(__file__).with_name("sleep_model.json")
STAGES = ("wake", "nrem", "rem")
# Recording starts after ~18 of 20 still minutes (SleepPolicy); Walch's time
# feature counts from lights-out, so measure it from about then.
LEAD_IN_S = 20 * 60
# A night is one sleep: chunks whose data follows on with no gap longer than
# this (the watch rolls a recording into a new chunk every hour, so within one
# recording there is no gap at all; a short stop and restart, getting up in
# the night, stays the same sleep).
SESSION_GAP_S = 60 * 60
# A sleep is named for the evening it began in: one starting before this hour
# belongs to the previous day's evening. Only the name; a sleep is never split.
NIGHT_SPLIT_H = 12


@lru_cache(maxsize=1)
def model() -> dict:
    return json.loads(MODEL_PATH.read_text())


def _softmax(z: list[float]) -> list[float]:
    m = max(z)
    e = [math.exp(v - m) for v in z]
    s = sum(e)
    return [v / s for v in e]


def proba(row: list[float], spec: dict | None = None) -> list[float]:
    """P(wake), P(NREM), P(REM) for one feature row, as sklearn's
    ``predict_proba`` gives them for the exported model."""
    m = (spec or model())["model"]
    if m["kind"] == "mlp_relu_softmax":
        h = list(row)
        layers = list(zip(m["weights"], m["biases"]))
        for i, (w, b) in enumerate(layers):
            # sklearn's coefs_: one row per input, one column per unit.
            z = [b[j] + sum(h[k] * w[k][j] for k in range(len(h))) for j in range(len(b))]
            h = _softmax(z) if i == len(layers) - 1 else [max(0.0, v) for v in z]
        return h
    if m["kind"] == "ovr_logistic":
        p = []
        for coef, b in zip(m["coef"], m["intercept"]):
            z = b + sum(c * x for c, x in zip(coef, row))
            p.append(1.0 / (1.0 + math.exp(-z)))
        total = sum(p)
        return [v / total for v in p]
    raise ValueError(f"unknown model kind {m['kind']!r}")


def stage(p: list[float], spec: dict | None = None) -> str:
    """Walch's rule: wake past its threshold, else REM past its own, else NREM."""
    s = spec or model()
    if p[0] >= s["wake_threshold"]:
        return "wake"
    return "rem" if p[2] >= s["rem_threshold"] else "nrem"


# ------------------------------------------------------------------ nights


@dataclass
class _Night:
    key: str
    offset_s: int = 0
    counts: dict[float, int] = field(default_factory=dict)
    hr: dict[float, int] = field(default_factory=dict)
    alarms: list[tuple[float, str, str, int]] = field(default_factory=list)
    recording_starts: list[float] = field(default_factory=list)
    raw_only: bool = False
    app_versions: set[str] = field(default_factory=set)
    files: list[tuple[str, int]] = field(default_factory=list)
    # First and last instant of the sleep's data, unix seconds.
    first: float = 0.0
    last: float = 0.0


def _night_key(unix: float, offset_s: int) -> str:
    local = datetime.fromtimestamp(unix + offset_s, UTC) - timedelta(hours=NIGHT_SPLIT_H)
    return local.date().isoformat()


def _anchor(chunk: sleep_log.Chunk) -> float:
    """The first instant of a chunk's data."""
    for series in (chunk.counts, chunk.hr_seconds, chunk.accel, chunk.alarms):
        if series:
            return chunk.to_unix(series[0][0])
    return chunk.to_unix(chunk.clocks[0][0])


def _end(chunk: sleep_log.Chunk) -> float:
    """The last instant of a chunk's data."""
    ends = [chunk.to_unix(s[-1][0]) for s in (chunk.counts, chunk.hr_seconds, chunk.accel, chunk.alarms) if s]
    return max(ends) if ends else _anchor(chunk)


def night_of_chunk(data: bytes) -> str | None:
    """The night (evening date) a stored Sleep chunk's streams belong to, or
    None when it carries none (an idle chunk) or does not decode. Which sleep
    a chunk is part of depends on its neighbours, so this reads the store."""
    try:
        chunk = sleep_log.decode(data)
    except sleep_log.SleepLogError:
        return None
    if not (chunk.counts or chunk.hr_seconds):
        return None
    t = _anchor(chunk)
    for key, n in _gather().items():
        if n.first <= t <= n.last:
            return key
    return _night_key(t, chunk.clocks[0][2])


def _chunks() -> list[tuple[float, float, str, int, sleep_log.Chunk]]:
    """(first, last, path, crc32, chunk) for each stored Sleep chunk with
    data, in time order."""
    out = []
    root = watch_store._root() / "files"
    for path, entry in watch_store.current().items():
        if not watch_store.is_sleep_chunk(path):
            continue
        file = root / entry.stored_as
        if not file.exists():
            continue
        try:
            chunk = sleep_log.decode(file.read_bytes())
        except sleep_log.SleepLogError:
            continue
        if not (chunk.counts or chunk.hr_seconds or chunk.accel or chunk.alarms):
            continue
        out.append((_anchor(chunk), _end(chunk), path, entry.crc32, chunk))
    out.sort(key=lambda c: (c[0], c[2]))
    return out


def _gather() -> dict[str, _Night]:
    """Stored chunks grouped into sleeps, keyed by the evening each began in.

    Chunks are cut on a timer on the watch, so their boundaries mean nothing:
    a sleep is a run of chunks with no gap over SESSION_GAP_S, however long and
    whatever the clock says. Two separate sleeps that begin in the same
    evening (a nap, then the night) share the one date key, so they are
    merged: nights are addressed by date everywhere downstream.
    """
    nights: dict[str, _Night] = {}
    current: _Night | None = None
    for first, last, path, crc32, chunk in _chunks():
        offset = chunk.clocks[0][2]
        if current is None or first - current.last > SESSION_GAP_S:
            key = _night_key(first, offset)
            current = nights.setdefault(key, _Night(key=key, offset_s=offset, first=first))
        n = current
        n.last = max(n.last, last)
        recording = [chunk.to_unix(t) for t, mode, _ in chunk.modes if mode == "recording"]
        n.files.append((path, crc32))
        if chunk.app_version:
            n.app_versions.add(chunk.app_version)
        n.recording_starts += recording
        for t, total in chunk.counts:
            n.counts[chunk.to_unix(t)] = total
        for t, bpm, _trust in chunk.hr_seconds:
            if bpm:
                n.hr[round(chunk.to_unix(t), 3)] = bpm
        for t, event, reason, target in chunk.alarms:
            n.alarms.append((chunk.to_unix(t), event, reason, target))
        if chunk.accel and not chunk.counts:
            n.raw_only = True
    for n in nights.values():
        if n.counts:
            n.raw_only = False
    return nights


def _iso(unix: float, offset_s: int) -> str:
    """Local time as the watch kept it, with its UTC offset."""
    return datetime.fromtimestamp(unix, timezone(timedelta(seconds=offset_s))).isoformat(timespec="seconds")


def _score(n: _Night) -> dict:
    spec = model()
    ct = sorted(n.counts)
    ht = sorted(n.hr)
    first, last = ct[0], ct[-1] + 15
    count_epochs = {math.floor((t - first) / sf.EPOCH_S) for t in ct}
    hr_epochs = {math.floor((t - first) / sf.EPOCH_S) for t in ht}
    starts = [first + i * sf.EPOCH_S for i in range(int((last - first) // sf.EPOCH_S))]
    starts = [e for i, e in enumerate(starts) if i in count_epochs and i in hr_epochs]
    origin = (min(n.recording_starts) if n.recording_starts else first) - LEAD_IN_S
    rows = sf.features(ct, [n.counts[t] for t in ct], ht, [n.hr[t] for t in ht], starts, cosine_origin=origin)

    # HR per epoch, for the chart.
    hr_by_epoch: dict[int, list[int]] = defaultdict(list)
    for t in ht:
        hr_by_epoch[math.floor((t - first) / sf.EPOCH_S)].append(n.hr[t])

    epochs = []
    for e, row in zip(starts, rows):
        if row is None:
            continue
        p = proba(row, spec)
        i = math.floor((e - first) / sf.EPOCH_S)
        hrs = hr_by_epoch.get(i, [])
        epochs.append({
            "t": _iso(e, n.offset_s),
            "unix": e,
            "stage": stage(p, spec),
            "p": [round(v, 3) for v in p],
            "hr": round(sum(hrs) / len(hrs), 1) if hrs else None,
            "count": round(row[0], 1),
        })
    return {"epochs": epochs, "summary": _summary(epochs)}


def _summary(epochs: list[dict]) -> dict:
    if not epochs:
        return {"scored_minutes": 0}
    minutes = {s: sum(1 for e in epochs if e["stage"] == s) / 2 for s in STAGES}
    asleep = [i for i, e in enumerate(epochs) if e["stage"] != "wake"]
    onset = asleep[0] if asleep else None
    end = asleep[-1] if asleep else None
    waso = sum(1 for e in epochs[onset : end + 1] if e["stage"] == "wake") / 2 if asleep else 0
    total = len(epochs) / 2
    sleep = minutes["nrem"] + minutes["rem"]
    hrs = [e["hr"] for e in epochs if e["stage"] != "wake" and e.get("hr")]
    return {
        "hr_avg_bpm": round(sum(hrs) / len(hrs), 1) if hrs else None,
        "scored_minutes": total,
        "sleep_minutes": sleep,
        "wake_minutes": minutes["wake"],
        "nrem_minutes": minutes["nrem"],
        "rem_minutes": minutes["rem"],
        "onset_latency_minutes": onset / 2 if onset is not None else None,
        "waso_minutes": waso,
        "efficiency": round(sleep / total, 3) if total else None,
        "start": epochs[0]["t"],
        "end": epochs[-1]["t"],
    }


_cache: dict[tuple, dict] = {}
_cache_lock = threading.Lock()


def _scored(n: _Night) -> dict:
    key = (n.key, tuple(sorted(n.files)), model()["trained"]["date"])
    with _cache_lock:
        hit = _cache.get(key)
    if hit is not None:
        return hit
    result = _score(n)
    with _cache_lock:
        if len(_cache) > 64:
            _cache.clear()
        _cache[key] = result
    return result


def _alarms(n: _Night) -> list[dict]:
    return [
        {"t": _iso(t, n.offset_s), "event": event, "reason": reason, "target": _iso(target, n.offset_s)}
        for t, event, reason, target in sorted(n.alarms)
    ]


def _header(n: _Night) -> dict:
    return {
        "night": n.key,
        "scored": bool(n.counts and n.hr),
        "raw_only": n.raw_only,
        "app_versions": sorted(n.app_versions),
        "alarms": _alarms(n),
    }


def nights(days: int, today: date | None = None) -> list[dict]:
    """The last ``days`` nights, newest first, each with its summary."""
    cutoff = ((today or datetime.now(UTC).date()) - timedelta(days=days)).isoformat()
    out = []
    for key, n in sorted(_gather().items(), reverse=True):
        if key < cutoff:
            continue
        row = _header(n)
        row["summary"] = _scored(n)["summary"] if row["scored"] else None
        out.append(row)
    return out


def night(key: str) -> dict | None:
    """One night, epoch by epoch. None when nothing was recorded that night."""
    n = _gather().get(key)
    if n is None:
        return None
    row = _header(n)
    if row["scored"]:
        row.update(_scored(n))
    else:
        row.update({"epochs": [], "summary": None})
    row["model"] = {
        "kind": model()["model"]["kind"],
        "trained": model()["trained"]["date"],
        "wake_threshold": model()["wake_threshold"],
        "rem_threshold": model()["rem_threshold"],
    }
    return row
