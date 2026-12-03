"""sleep metric defs

Revision ID: cf5a55d2c5f7
Revises: 47920bce115b
Create Date: 2026-12-03 18:00:00.000000

The names Helf writes for a night scored from the watch (plan 0031 §7).
Definitions only: no table changes, so an older app running against this
revision is unaffected.

`sleep_hours` already exists (seeded with the first metric_def batch, never
written) and keeps its meaning: hours asleep, NREM plus REM. The rest are new.
Each night is one observation, stamped at its last scored epoch (the wake-up),
so it is filed under the morning's date like any other reading of that day;
its document (kind `sleep_night`) holds the summary the values came from.

Onset latency is deliberately absent: Sleep Log starts recording only after
~18 still minutes, so latency measured from the recording's start is ~0 by
construction and would read as a fact about the sleeper.
"""
from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "cf5a55d2c5f7"
down_revision: str | Sequence[str] | None = "47920bce115b"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (name, canonical_unit, description). Units in the name, per ADR-0003.
SLEEP_METRIC_DEFS = [
    (
        "sleep_rem_minutes",
        "minutes",
        "Minutes scored REM in a night, from the watch's heart rate and wrist "
        "motion (Walch method, plan 0031). Light and deep sleep are not "
        "separated: both are NREM.",
    ),
    (
        "sleep_nrem_minutes",
        "minutes",
        "Minutes scored NREM (light and deep together) in a night, from the "
        "watch (plan 0031).",
    ),
    (
        "sleep_wake_minutes",
        "minutes",
        "Minutes scored awake within the night's recording, including the end "
        "of the night after waking until the recording stopped.",
    ),
    (
        "sleep_waso_minutes",
        "minutes",
        "Wake after sleep onset: minutes awake between the first and last "
        "sleep epochs of the night.",
    ),
    (
        "sleep_recorded_minutes",
        "minutes",
        "Minutes the watch recorded and scored that night. Not time in bed: "
        "recording begins after ~18 still minutes, so the lead-in is missing.",
    ),
    (
        "sleep_efficiency_pct",
        "%",
        "Asleep as a percentage of sleep_recorded_minutes.",
    ),
    (
        "sleep_hr_avg_bpm",
        "bpm",
        "Mean heart rate over the night's sleep epochs (NREM and REM), from "
        "the watch's 1 Hz optical heart rate. The sensor reports no lower than "
        "40 bpm.",
    ),
]


def upgrade() -> None:
    for name, unit, description in SLEEP_METRIC_DEFS:
        op.execute(
            "INSERT OR IGNORE INTO metric_def (name, canonical_unit, description) "
            f"VALUES ('{name}', '{unit}', '{description.replace(chr(39), chr(39) * 2)}')"
        )
    op.execute(
        "UPDATE metric_def SET description = "
        "'Hours asleep in a night (NREM plus REM), scored from the watch (plan 0031).' "
        "WHERE name = 'sleep_hours'"
    )


def downgrade() -> None:
    names = ", ".join(f"'{n}'" for n, _, _ in SLEEP_METRIC_DEFS)
    # Metric rows reference metric_def by FK; remove the night documents'
    # values first so the definitions can go.
    op.execute(f"DELETE FROM metric WHERE name IN ({names})")
    op.execute(f"DELETE FROM metric_def WHERE name IN ({names})")
    op.execute("UPDATE metric_def SET description = 'Hours slept.' WHERE name = 'sleep_hours'")
