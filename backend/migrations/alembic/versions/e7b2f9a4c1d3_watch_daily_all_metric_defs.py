"""watch daily: the rest of the daily-health file

Revision ID: e7b2f9a4c1d3
Revises: d1a5c8e2f4b7
Create Date: 2026-12-07 23:45:00.000000

Every remaining value in the UNA watch's daily-health file, after steps,
active minutes and resting heart rate (d1a5c8e2f4b7): floors, the day's
average heart rate, and the heart rate for each minute. Definitions only:
no table changes, so an older app running against this revision is
unaffected.

`hr_bpm` is a series: one observation per minute with a reading (source
`una_watch`, stamped at that minute in the watch's local time), each with
the day's `daily_health` document behind it.
"""
from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e7b2f9a4c1d3"
down_revision: str | Sequence[str] | None = "d1a5c8e2f4b7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (name, canonical_unit, description). Units in the name, per ADR-0003; a
# floor is its own unit.
WATCH_DAILY_ALL_METRIC_DEFS = [
    (
        "floors_up",
        "floors",
        "Floors climbed in a day, as the UNA watch's barometer counts them (its "
        "dailyFloorsUp).",
    ),
    (
        "floors_down",
        "floors",
        "Floors descended in a day, as the UNA watch's barometer counts them "
        "(its dailyFloorsDown).",
    ),
    (
        "hr_avg_bpm",
        "bpm",
        "Average heart rate over a day, as the UNA watch reports it (its "
        "averageHeartRate).",
    ),
    (
        "hr_bpm",
        "bpm",
        "Heart rate for one minute, from the UNA watch's daily-health file "
        "(its hrPerMinute): one observation per minute with a reading, in the "
        "watch's local time. The sensor reports no lower than 40 bpm.",
    ),
]


def upgrade() -> None:
    for name, unit, description in WATCH_DAILY_ALL_METRIC_DEFS:
        op.execute(
            "INSERT OR IGNORE INTO metric_def (name, canonical_unit, description) "
            f"VALUES ('{name}', '{unit}', '{description.replace(chr(39), chr(39) * 2)}')"
        )


def downgrade() -> None:
    names = ", ".join(f"'{n}'" for n, _, _ in WATCH_DAILY_ALL_METRIC_DEFS)
    # Metric rows reference metric_def by FK: remove the values, then the
    # per-minute observations left empty, then the definitions. The days'
    # documents stay: d1a5c8e2f4b7's values still point at them.
    op.execute(f"DELETE FROM metric WHERE name IN ({names})")
    op.execute(
        "DELETE FROM observation WHERE source = 'una_watch' "
        "AND id NOT IN (SELECT observation_id FROM metric)"
    )
    op.execute(f"DELETE FROM metric_def WHERE name IN ({names})")
