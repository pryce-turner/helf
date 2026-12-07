"""watch daily metric defs

Revision ID: d1a5c8e2f4b7
Revises: cf5a55d2c5f7
Create Date: 2026-12-07 22:00:00.000000

The names Helf writes for a day's totals from the UNA watch's daily-health
file (`/DailyHealth/YYYYMM/dh_YYYYMMDD.json`). Definitions only: no table
changes, so an older app running against this revision is unaffected.

Each day is one observation (source `una_watch`) stamped at 23:59:59 that
day, so it is filed under its own date; its document (kind `daily_health`,
`external_id` the date) holds the file the values came from, per-minute
heart rate included.
"""
from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d1a5c8e2f4b7"
down_revision: str | Sequence[str] | None = "cf5a55d2c5f7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (name, canonical_unit, description). Units in the name, per ADR-0003; a
# step is its own unit.
WATCH_DAILY_METRIC_DEFS = [
    (
        "steps",
        "steps",
        "Steps in a day, counted by the UNA watch (its dailySteps), midnight "
        "to midnight in the watch's local time.",
    ),
    (
        "active_minutes",
        "minutes",
        "Minutes of activity in a day as the UNA watch counts them (its "
        "dailyActivityMinutes).",
    ),
    (
        "resting_hr_bpm",
        "bpm",
        "Resting heart rate for a day, as the UNA watch reports it (its "
        "restingHeartRate). The sensor reports no lower than 40 bpm.",
    ),
]


def upgrade() -> None:
    for name, unit, description in WATCH_DAILY_METRIC_DEFS:
        op.execute(
            "INSERT OR IGNORE INTO metric_def (name, canonical_unit, description) "
            f"VALUES ('{name}', '{unit}', '{description.replace(chr(39), chr(39) * 2)}')"
        )


def downgrade() -> None:
    names = ", ".join(f"'{n}'" for n, _, _ in WATCH_DAILY_METRIC_DEFS)
    # Metric rows reference metric_def by FK: remove the days' values first,
    # then their now-empty observations and documents, then the definitions.
    op.execute(f"DELETE FROM metric WHERE name IN ({names})")
    op.execute(
        "DELETE FROM observation WHERE source = 'una_watch' "
        "AND id NOT IN (SELECT observation_id FROM metric)"
    )
    op.execute("DELETE FROM document WHERE kind = 'daily_health'")
    op.execute(f"DELETE FROM metric_def WHERE name IN ({names})")
