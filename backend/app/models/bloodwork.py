"""Bloodwork schemas (plan 0035)."""

from pydantic import BaseModel


class BloodworkConflict(BaseModel):
    """A result already held for that test with a different value. The held
    value is kept; the upload never overwrites."""
    date: str
    marker: str
    held: float | str | None
    uploaded: float | str | None


class BloodworkImportResult(BaseModel):
    files_found: int
    files_imported: int
    # Byte-identical to a file imported before: nothing read from it.
    files_already_held: int
    results_written: int
    # Results already held with the same value, from a new file.
    duplicates: int
    tests: list[str]
    new_markers: list[str]
    conflicts: list[BloodworkConflict]
    errors: list[str]


class BloodworkResult(BaseModel):
    metric: str
    marker: str
    value: float | None
    # Set for a censored or non-numeric result: "<0.5" (value 0.5).
    text_value: str | None
    unit: str | None
    ref_low: float | None
    ref_high: float | None
    reference_range: str | None
    # As the lab reported it: optimal, average, outOfRange ...
    status: str | None


class BloodworkTest(BaseModel):
    date: str
    results: list[BloodworkResult]
