"""Train Helf's sleep stage model on Walch's PhysioNet data (plan 0031 §7).

    make -C watch/sleep-log/Tests build/count_cli
    uv run --no-project --with numpy --with scipy --with scikit-learn \\
        python scripts/train_sleep_model.py --physionet <dir> \\
        --count-cli watch/sleep-log/Tests/build/count_cli \\
        --out backend/app/services/sleep_model.json

<dir> is the unpacked "Motion and heart rate from a wrist-worn wearable and
labeled sleep from polysomnography" (PhysioNet sleep-accel 1.0.0, 31 subjects).

Counts come from the watch's own C++ (count_cli) and features from the
backend's own ``sleep_features``, so the model sees exactly what it will be fed.
The setup follows Walch: data cropped to where PSG, motion and HR overlap,
epochs with no data or no score dropped, balanced class weights, a 3-fold grid
search inside each fold, leave-one-subject-out evaluation, and the 3-class
rule wake if p(wake) ≥ 0.5, else REM if p(REM) ≥ 0.35, else NREM.

``--check`` instead compares ``sleep_features`` with Walch's numpy code on a
few subjects and exits.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import warnings
from datetime import date
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
from app.services import sleep_features as sf  # noqa: E402

WAKE_THRESHOLD = 0.5
REM_THRESHOLD = 0.35
CLASSES = ("wake", "nrem", "rem")


# ------------------------------------------------------------------ loading


def load(path: Path, sep: str | None) -> np.ndarray:
    a = np.loadtxt(path, delimiter=sep)
    a = np.unique(a, axis=0)  # Walch's utils.remove_repeats
    return a[np.argsort(a[:, 0])]


def counts_from_cli(cli: str, t: np.ndarray, z_g: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    t0 = t[0]
    ms = np.round((t - t0) * 1000).astype(np.int64)
    mg = np.clip(np.round(z_g * 1000), -32768, 32767).astype(np.int64)
    keep = np.concatenate([[True], np.diff(ms) > 0])
    inp = "".join(f"{a} {b}\n" for a, b in zip(ms[keep], mg[keep]))
    out = subprocess.run([cli], input=inp, capture_output=True, text=True, check=True).stdout
    rows = [line.split() for line in out.splitlines() if line]
    return (
        np.array([t0 + int(r[0]) / 1000.0 for r in rows]),
        np.array([int(r[1]) for r in rows]),
    )


def subject(base: Path, sid: str, cli: str) -> dict:
    motion = load(base / "motion" / f"{sid}_acceleration.txt", None)
    hr = load(base / "heart_rate" / f"{sid}_heartrate.txt", ",")
    psg = np.loadtxt(base / "labels" / f"{sid}_labeled_sleep.txt")

    start = max(motion[0, 0], hr[0, 0], psg[0, 0])
    end = min(motion[-1, 0], hr[-1, 0], psg[-1, 0])

    def crop(a):
        return a[(a[:, 0] >= start) & (a[:, 0] < end)]

    motion, hr, psg = crop(motion), crop(hr), crop(psg)
    ct, cs = counts_from_cli(cli, motion[:, 0], motion[:, 3])

    first = psg[0, 0]

    def epochs_with(ts):
        return set(np.round(ts - np.mod(ts - first, sf.EPOCH_S), 6))

    have_m, have_h = epochs_with(motion[:, 0]), epochs_with(hr[:, 0])
    epochs, stages = [], []
    for t, stage in psg:
        if stage >= 0 and round(t, 6) in have_m and round(t, 6) in have_h:
            epochs.append(float(t))
            stages.append(int(stage))

    rows = sf.features(ct.tolist(), cs.tolist(), hr[:, 0].tolist(), hr[:, 1].tolist(), epochs)
    x, y = [], []
    for r, s in zip(rows, stages):
        if r is None:
            continue
        x.append(r)
        y.append(0 if s == 0 else (2 if s == 5 else 1))
    return {"x": np.array(x), "y": np.array(y), "ct": ct, "cs": cs, "hr": hr, "epochs": epochs}


# ------------------------------------------------------------- the check


def walch_reference(d: dict) -> np.ndarray:
    """Walch's feature code (numpy), for --check."""

    def smooth_gauss(y):
        n = len(y)
        box = np.exp(-0.5 * ((np.arange(n) - int(n / 2.0)) / 50) ** 2)
        return float(np.sum(box / box.sum() * y))

    def dog(y, box_pts):
        y = y - np.mean(y)
        i = np.arange(box_pts)
        mu = int(box_pts / 2.0)
        box = np.exp(-0.5 * ((i - mu) / 120) ** 2) - 0.75 * np.exp(-0.5 * ((i - mu) / 600) ** 2)
        y = np.insert(y, 0, np.flip(y[0 : int(box_pts / 2)]))
        y = np.insert(y, len(y) - 1, np.flip(y[int(-box_pts / 2) :]))
        return np.convolve(y, box, mode="valid")

    def window(ts, e):
        return np.where((ts > e - 285) & (ts < e + 30 + 285))[0]

    counts = np.maximum(0, (d["cs"] - 18) * 3.07)
    ts_c = np.arange(d["ct"].min(), d["ct"].max(), 1)
    c = np.interp(ts_c, d["ct"], counts)
    ts_h = np.arange(d["hr"][:, 0].min(), d["hr"][:, 0].max(), 1)
    h = dog(np.interp(ts_h, d["hr"][:, 0], d["hr"][:, 1]), 285)
    h = h / np.percentile(np.abs(h), 90)
    out = []
    first = d["epochs"][0]
    for e in d["epochs"]:
        wc, wh = window(ts_c, e), window(ts_h, e)
        if len(wc) == 0 or len(wh) == 0:
            continue
        out.append([smooth_gauss(c[wc]), np.std(h[wh]), -np.cos((e - first - 5 * 3600) * 2 * np.pi / 86400)])
    return np.array(out)


# ------------------------------------------------------------- the models


def models():
    from sklearn.linear_model import LogisticRegression
    from sklearn.multiclass import OneVsRestClassifier
    from sklearn.neural_network import MLPClassifier

    # Walch: liblinear, which is one-vs-rest for three classes.
    lr = (
        OneVsRestClassifier(LogisticRegression(solver="liblinear")),
        {"estimator__C": [0.001, 0.01, 0.1, 1, 10, 100], "estimator__penalty": ["l1", "l2"]},
    )
    mlp = (
        MLPClassifier(activation="relu", hidden_layer_sizes=(15, 15, 15), max_iter=2000,
                      solver="adam", n_iter_no_change=20, random_state=0),
        {"alpha": [0.1, 0.01, 0.001, 0.0001, 0.00001]},
    )
    return {"logistic_regression": lr, "neural_net": mlp}


def fit(name: str, x: np.ndarray, y: np.ndarray):
    from sklearn.model_selection import GridSearchCV
    from sklearn.utils.class_weight import compute_sample_weight

    est, grid = models()[name]
    # Balanced classes, as Walch (class_weight); the MLP takes it as sample weight.
    w = compute_sample_weight("balanced", y)
    gs = GridSearchCV(est, grid, scoring="neg_log_loss", cv=3, n_jobs=-1)
    if name == "logistic_regression":
        est.set_params(estimator__class_weight="balanced")
        gs.fit(x, y)
    else:
        gs.fit(x, y, sample_weight=w)
    return gs.best_estimator_, gs.best_params_


def kappa(a: np.ndarray, b: np.ndarray) -> float:
    from sklearn.metrics import cohen_kappa_score

    return float(cohen_kappa_score(a, b))


def score(held_out: dict[str, tuple[np.ndarray, np.ndarray]], wake_t: float, rem_t: float) -> dict:
    """Mean per-subject metrics for held-out probabilities under one rule."""
    per = []
    for p, true in held_out.values():
        pred = np.where(p[:, 0] >= wake_t, 0, np.where(p[:, 2] >= rem_t, 2, 1))
        per.append({
            "accuracy": float(np.mean(pred == true)),
            "kappa": kappa(true, pred),
            "wake_correct": float(np.mean(pred[true == 0] == 0)) if np.any(true == 0) else None,
            "nrem_correct": float(np.mean(pred[true == 1] == 1)) if np.any(true == 1) else None,
            "rem_correct": float(np.mean(pred[true == 2] == 2)) if np.any(true == 2) else None,
            "sleep_wake_accuracy": float(np.mean((pred == 0) == (true == 0))),
        })

    def mean(k):
        v = [q[k] for q in per if q[k] is not None]
        return round(float(np.mean(v)), 3)

    return {k: mean(k) for k in per[0]}


def evaluate(name: str, subjects: dict[str, dict]) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    """Leave-one-subject-out: each subject's probabilities from a model
    trained on the other thirty."""
    held_out = {}
    ids = sorted(subjects)
    for sid in ids:
        train = [s for s in ids if s != sid]
        x = np.vstack([subjects[s]["x"] for s in train])
        y = np.concatenate([subjects[s]["y"] for s in train])
        model, _ = fit(name, x, y)
        held_out[sid] = (model.predict_proba(subjects[sid]["x"]), subjects[sid]["y"])
        print(f"  {name} {sid}", flush=True)
    return held_out


def best_thresholds(held_out) -> tuple[float, float]:
    """The (wake, REM) thresholds with the best mean kappa on held-out
    probabilities. Two numbers over 31 subjects: a little optimistic, and
    reported as such."""
    best = (WAKE_THRESHOLD, REM_THRESHOLD, -1.0)
    for w in np.arange(0.30, 0.71, 0.025):
        for r in np.arange(0.20, 0.71, 0.025):
            k = score(held_out, w, r)["kappa"]
            if k > best[2]:
                best = (round(float(w), 3), round(float(r), 3), k)
    return best[0], best[1]


def export(name: str, model, params: dict, thresholds: tuple[float, float],
           summary: dict, n_subjects: int, n_epochs: int) -> dict:
    if name == "logistic_regression":
        spec = {
            "kind": "ovr_logistic",
            "coef": [m.coef_[0].tolist() for m in model.estimators_],
            "intercept": [float(m.intercept_[0]) for m in model.estimators_],
        }
    else:
        spec = {
            "kind": "mlp_relu_softmax",
            "weights": [w.tolist() for w in model.coefs_],
            "biases": [b.tolist() for b in model.intercepts_],
        }
    return {
        "model": spec,
        "classes": list(CLASSES),
        "features": list(sf.FEATURES),
        "wake_threshold": thresholds[0],
        "rem_threshold": thresholds[1],
        "trained": {
            "date": date.today().isoformat(),
            "data": "PhysioNet sleep-accel 1.0.0 (Walch et al. 2019)",
            "subjects": n_subjects,
            "epochs": n_epochs,
            "params": dict(params),
            "leave_one_subject_out": summary,
        },
    }


def main() -> None:
    # sklearn 1.8 deprecates `penalty`; Walch's grid still uses it.
    warnings.filterwarnings("ignore", category=FutureWarning)
    warnings.filterwarnings("ignore", category=UserWarning, module="sklearn")
    ap = argparse.ArgumentParser()
    ap.add_argument("--physionet", required=True, type=Path)
    ap.add_argument("--count-cli", required=True)
    ap.add_argument("--out", type=Path)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--model", choices=["auto", "logistic_regression", "neural_net"], default="auto")
    a = ap.parse_args()

    ids = sorted(p.name.split("_")[0] for p in (a.physionet / "motion").glob("*_acceleration.txt"))
    if a.check:
        for sid in ids[:3]:
            d = subject(a.physionet, sid, a.count_cli)
            ref = walch_reference(d)
            print(f"{sid}: {len(d['x'])} epochs (reference {len(ref)}), "
                  f"max |diff| per feature {np.abs(d['x'] - ref).max(axis=0)}")
        return

    subjects = {}
    for sid in ids:
        subjects[sid] = subject(a.physionet, sid, a.count_cli)
        print(f"{sid}: {len(subjects[sid]['y'])} epochs", flush=True)

    names = ["logistic_regression", "neural_net"] if a.model == "auto" else [a.model]
    results, thresholds = {}, {}
    for n in names:
        held = evaluate(n, subjects)
        thresholds[n] = best_thresholds(held)
        results[n] = {
            "walch_thresholds": {"wake": WAKE_THRESHOLD, "rem": REM_THRESHOLD,
                                 **score(held, WAKE_THRESHOLD, REM_THRESHOLD)},
            "tuned_thresholds": {"wake": thresholds[n][0], "rem": thresholds[n][1],
                                 "note": "chosen on these held-out probabilities: optimistic",
                                 **score(held, *thresholds[n])},
        }
        print(n, json.dumps(results[n]), flush=True)
    # The simpler model unless the net is clearly better on kappa.
    best = names[0]
    if len(names) == 2 and (results["neural_net"]["tuned_thresholds"]["kappa"]
                            > results["logistic_regression"]["tuned_thresholds"]["kappa"] + 0.02):
        best = "neural_net"

    x = np.vstack([s["x"] for s in subjects.values()])
    y = np.concatenate([s["y"] for s in subjects.values()])
    model, params = fit(best, x, y)
    out = export(best, model, params, thresholds[best], results, len(subjects), len(y))
    # sklearn's own answers for a few rows, so Helf's test can check its
    # plain-Python inference against them (test_sleep_scoring.py).
    pick = np.linspace(0, len(x) - 1, 8).astype(int)
    out["check"] = {"x": x[pick].tolist(), "p": model.predict_proba(x[pick]).tolist()}
    if a.out:
        a.out.write_text(json.dumps(out, indent=1) + "\n")
        print(f"wrote {a.out} ({best})")


if __name__ == "__main__":
    main()
