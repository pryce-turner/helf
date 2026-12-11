"""Import bloodwork CSV exports (plan 0035).

A lab export is a zip of CSVs, one per test, each row one marker:

    marker,value,unit,reference_range,status,time
    ApoB,133,mg/dL,0 - 90,outOfRange,2026-11-10
    hs-CRP (High-Sensitivity C-Reactive Protein),<0.5,mg/L,0 - 3.0,optimal,2026-11-10

Nothing new in the schema. It is the tall model every other instrument uses:

- a **document** per CSV, kept whole (`kind='bloodwork_csv'`), so the
  reference range and status each result was reported with are never lost;
- an **observation** per test date, `source='rythm'`;
- a **metric** per marker, linked back to its document;
- a **metric_def** per marker, created the first time a marker is seen,
  because a lab adds markers over time (this export grew from 18 to 26).

Re-uploading is the normal case - every export carries the whole history - so
dedup is at two levels:

1. **File**: `document.external_id` is the SHA-256 of the CSV bytes, and the
   unique index on (kind, external_id) makes an identical file a no-op.
2. **Result**: one observation per (date, source) and one metric per
   (observation, name), both already unique in the schema. A result already
   held with the same value is a duplicate; with a *different* value it is a
   conflict, reported and left alone - a stored result is never silently
   overwritten.

Metric names follow ADR-0003: the unit is in the name (`apob_mg_dl`), so a
marker that changes unit becomes a second series rather than a silent jump.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import re
import zipfile
from dataclasses import dataclass, field

from sqlalchemy import select

import app.database as database
from app.db.models import Document, Metric, MetricDef, Observation
from app.utils.date_helpers import get_current_datetime

SOURCE = "rythm"
DOCUMENT_KIND = "bloodwork_csv"
REQUIRED_COLUMNS = ("marker", "value", "unit", "time")

# A zip bomb guard, generous for what a lab export is: a few dozen KB of CSV.
MAX_MEMBERS = 500
MAX_MEMBER_BYTES = 5 * 1024 * 1024
MAX_TOTAL_BYTES = 50 * 1024 * 1024

_VALUE = re.compile(r"^\s*(?P<op>[<>]=?|≤|≥)?\s*(?P<num>[-+]?\d+(?:\.\d+)?)\s*$")
_RANGE = re.compile(r"^\s*(?P<lo>[-+]?\d+(?:\.\d+)?)\s*[-–]\s*(?P<hi>[-+]?\d+(?:\.\d+)?)\s*$")
_BOUND = re.compile(r"^\s*(?P<op>[<>]=?|≤|≥)\s*(?P<num>[-+]?\d+(?:\.\d+)?)\s*$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}")

# Unit spellings that mean "none" or have a canonical form elsewhere in Helf.
_UNIT_ALIASES = {"-": None, "": None, "pct": "%", "percent": "%"}


class BloodworkError(ValueError):
    """The upload itself is unusable - not a zip or CSV, or too large."""


@dataclass
class ImportReport:
    files_found: int = 0
    files_imported: int = 0
    files_already_held: int = 0
    results_written: int = 0
    duplicates: int = 0
    tests: set[str] = field(default_factory=set)
    new_markers: list[str] = field(default_factory=list)
    conflicts: list[dict] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)

    def as_dict(self) -> dict:
        return {
            "files_found": self.files_found,
            "files_imported": self.files_imported,
            "files_already_held": self.files_already_held,
            "results_written": self.results_written,
            "duplicates": self.duplicates,
            "tests": sorted(self.tests),
            "new_markers": self.new_markers,
            "conflicts": self.conflicts,
            "errors": self.errors,
        }


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")


def canonical_unit(unit: str | None) -> str | None:
    if unit is None:
        return None
    unit = unit.strip()
    return _UNIT_ALIASES.get(unit.lower(), unit)


def metric_name(marker: str, unit: str | None) -> str:
    """`ApoB`, `mg/dL` -> `apob_mg_dl`; a unitless ratio keeps its own name.

    A parenthetical is a spelled-out alias (`hs-CRP (High-Sensitivity ...)`)
    or an abbreviation (`Alkaline Phosphatase (ALP)`) and is dropped, so the
    name stays short; the full label is kept in `metric_def.description`.
    """
    base = _slug(re.sub(r"\([^)]*\)", "", marker)) or _slug(marker)
    suffix = _slug(unit) if unit and unit != "%" else ("pct" if unit == "%" else "")
    name = f"{base}_{suffix}" if suffix and not base.endswith(f"_{suffix}") else base
    return name[:64]


def parse_value(raw: str) -> tuple[float | None, str | None]:
    """A number, a censored number (`<0.5`: value 0.5, text `<0.5`), or text."""
    raw = (raw or "").strip()
    if not raw:
        return None, None
    m = _VALUE.match(raw)
    if m:
        number = float(m.group("num"))
        return number, (raw if m.group("op") else None)
    return None, raw


def parse_range(raw: str | None) -> tuple[float | None, float | None]:
    raw = (raw or "").strip()
    m = _RANGE.match(raw)
    if m:
        return float(m.group("lo")), float(m.group("hi"))
    m = _BOUND.match(raw)
    if m:
        number = float(m.group("num"))
        return (None, number) if m.group("op") in ("<", "<=", "≤") else (number, None)
    return None, None


def csv_files(filename: str, payload: bytes) -> list[tuple[str, bytes]]:
    """The CSVs in an upload: the members of a zip, or the file itself."""
    if payload[:4] == b"PK\x03\x04":
        try:
            archive = zipfile.ZipFile(io.BytesIO(payload))
        except zipfile.BadZipFile as exc:
            raise BloodworkError(f"{filename} is not a readable zip: {exc}") from exc
        members = [
            info for info in archive.infolist()
            if not info.is_dir()
            and info.filename.lower().endswith(".csv")
            and not info.filename.startswith("__MACOSX/")
            and not info.filename.rsplit("/", 1)[-1].startswith("._")
        ]
        if len(members) > MAX_MEMBERS:
            raise BloodworkError(f"{filename} holds {len(members)} CSVs; the limit is {MAX_MEMBERS}.")
        total = 0
        files = []
        for info in members:
            if info.file_size > MAX_MEMBER_BYTES:
                raise BloodworkError(f"{info.filename} is {info.file_size} bytes uncompressed; too large.")
            total += info.file_size
            if total > MAX_TOTAL_BYTES:
                raise BloodworkError(f"{filename} unpacks to more than {MAX_TOTAL_BYTES} bytes.")
            with archive.open(info) as member:
                data = member.read(MAX_MEMBER_BYTES + 1)
            if len(data) > MAX_MEMBER_BYTES:
                raise BloodworkError(f"{info.filename} is larger than its header claims.")
            files.append((info.filename.rsplit("/", 1)[-1], data))
        return sorted(files)
    if filename.lower().endswith(".csv") or b"," in payload[:200]:
        return [(filename, payload)]
    raise BloodworkError(f"{filename} is neither a zip nor a CSV.")


def parse_csv(filename: str, data: bytes) -> list[dict]:
    """Rows of one export as dicts, each with its derived metric fields."""
    text = data.decode("utf-8-sig")
    reader = csv.DictReader(io.StringIO(text))
    columns = [c.strip().lower() for c in (reader.fieldnames or [])]
    missing = [c for c in REQUIRED_COLUMNS if c not in columns]
    if missing:
        raise ValueError(f"{filename}: missing column(s) {', '.join(missing)}")
    rows = []
    for line, raw in enumerate(reader, start=2):
        row = {(k or "").strip().lower(): (v or "").strip() for k, v in raw.items()}
        marker = row.get("marker", "")
        if not marker:
            continue
        if not _DATE.match(row.get("time", "")):
            raise ValueError(f"{filename} line {line}: no date in 'time' ({row.get('time')!r})")
        unit = canonical_unit(row.get("unit"))
        value, text_value = parse_value(row.get("value", ""))
        if value is None and text_value is None:
            continue
        ref_low, ref_high = parse_range(row.get("reference_range"))
        rows.append({
            **row,
            "date": row["time"][:10],
            "metric": metric_name(marker, unit),
            "canonical_unit": unit,
            "parsed_value": value,
            "parsed_text": text_value,
            "ref_low": ref_low,
            "ref_high": ref_high,
        })
    return rows


def _ensure_def(session, row: dict, report: ImportReport) -> bool:
    """Declare the marker on first sight. False if the name is taken by a
    different quantity (another unit) - that row is reported, not written."""
    existing = session.get(MetricDef, row["metric"])
    if existing is None:
        session.add(MetricDef(
            name=row["metric"],
            canonical_unit=row["canonical_unit"],
            description=(
                f"Blood marker: {row['marker']}"
                + (f" ({row['canonical_unit']})" if row["canonical_unit"] else "")
                + ". From lab CSV exports; the range and status each result was "
                "reported with are in its document."
            ),
            ref_low=row["ref_low"],
            ref_high=row["ref_high"],
        ))
        session.flush()
        report.new_markers.append(row["marker"])
        return True
    if (existing.canonical_unit or None) != row["canonical_unit"]:
        report.errors.append(
            f"{row['marker']}: metric {row['metric']} is defined in "
            f"{existing.canonical_unit!r}, not {row['canonical_unit']!r}; skipped."
        )
        return False
    return True


def _import_file(session, filename: str, data: bytes, report: ImportReport) -> None:
    digest = hashlib.sha256(data).hexdigest()
    held = session.execute(
        select(Document.id).where(Document.kind == DOCUMENT_KIND, Document.external_id == digest)
    ).first()
    if held:
        report.files_already_held += 1
        for row in parse_csv(filename, data):
            report.tests.add(row["date"])
        return

    rows = parse_csv(filename, data)
    document = Document(
        kind=DOCUMENT_KIND,
        source=SOURCE,
        external_id=digest,
        raw=json.dumps({"filename": filename, "rows": rows}),
    )
    session.add(document)
    session.flush()

    now = get_current_datetime()
    observations: dict[str, Observation] = {}
    written = 0
    for row in rows:
        report.tests.add(row["date"])
        if not _ensure_def(session, row, report):
            continue
        observation = observations.get(row["date"])
        if observation is None:
            observed_at = f"{row['date']} 00:00:00.000000"
            observation = session.execute(
                select(Observation).where(
                    Observation.observed_at == observed_at, Observation.source == SOURCE
                )
            ).scalar_one_or_none()
            if observation is None:
                observation = Observation(observed_at=observed_at, source=SOURCE, created_at=now)
                session.add(observation)
                session.flush()
            observations[row["date"]] = observation
        existing = session.execute(
            select(Metric).where(Metric.observation_id == observation.id, Metric.name == row["metric"])
        ).scalar_one_or_none()
        if existing is not None:
            same = existing.value == row["parsed_value"] and (existing.text_value or None) == row["parsed_text"]
            if same:
                report.duplicates += 1
            else:
                report.conflicts.append({
                    "date": row["date"],
                    "marker": row["marker"],
                    "held": existing.text_value or existing.value,
                    "uploaded": row["parsed_text"] or row["parsed_value"],
                })
            continue
        session.add(Metric(
            observation_id=observation.id,
            name=row["metric"],
            value=row["parsed_value"],
            text_value=row["parsed_text"],
            unit=row["canonical_unit"],
            document_id=document.id,
        ))
        written += 1

    report.results_written += written
    report.files_imported += 1


def import_upload(filename: str, payload: bytes) -> dict:
    """Import every CSV in an upload. One transaction per file, so a bad file
    is reported and the good ones still land."""
    report = ImportReport()
    files = csv_files(filename, payload)
    report.files_found = len(files)
    for name, data in files:
        with database.SessionLocal() as session:
            try:
                _import_file(session, name, data, report)
                session.commit()
            except (ValueError, UnicodeDecodeError) as exc:
                session.rollback()
                report.errors.append(str(exc) if isinstance(exc, ValueError) else f"{name}: not UTF-8 text")
    return report.as_dict()


def list_tests() -> list[dict]:
    """Every test held, newest first, each result with the range and status it
    was reported with (from its document)."""
    with database.SessionLocal() as session:
        rows = session.execute(
            select(Observation.date, Metric.name, Metric.value, Metric.text_value, Metric.unit,
                   Metric.document_id, MetricDef.description, MetricDef.ref_low, MetricDef.ref_high)
            .join(Metric, Metric.observation_id == Observation.id)
            .join(MetricDef, MetricDef.name == Metric.name)
            .where(Observation.source == SOURCE)
            .order_by(Observation.date.desc(), Metric.name)
        ).all()
        doc_ids = {r.document_id for r in rows if r.document_id}
        reported: dict[tuple[int, str, str], dict] = {}
        for doc in session.execute(select(Document).where(Document.id.in_(doc_ids))).scalars():
            for row in json.loads(doc.raw).get("rows", []):
                reported[(doc.id, row["date"], row["metric"])] = row

    tests: dict[str, list[dict]] = {}
    for r in rows:
        source_row = reported.get((r.document_id, r.date, r.name), {})
        label = source_row.get("marker") or (r.description or r.name).removeprefix("Blood marker: ").split(" (")[0]
        tests.setdefault(r.date, []).append({
            "metric": r.name,
            "marker": label,
            "value": r.value,
            "text_value": r.text_value,
            "unit": r.unit,
            "ref_low": source_row.get("ref_low", r.ref_low),
            "ref_high": source_row.get("ref_high", r.ref_high),
            "reference_range": source_row.get("reference_range"),
            "status": source_row.get("status"),
        })
    return [{"date": d, "results": results} for d, results in tests.items()]
