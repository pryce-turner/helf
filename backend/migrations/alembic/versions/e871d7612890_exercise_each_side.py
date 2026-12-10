"""exercise each_side: a one-sided movement's set covers both sides

Revision ID: e871d7612890
Revises: e7b2f9a4c1d3
Create Date: 2026-12-10 00:00:00.000000

Until now a one-sided movement was written as two sets, one per side, told
apart only by a comment ("Left side" / "Right side", "Chop, left side"). Plan
0034 makes the side a property of the movement instead: with `each_side` on,
one set means both sides, its reps (and timed holds) are per side, and the day
player runs a timed set once per side with a switch between.

`ADD COLUMN` rather than a rebuild: the CHECK is written **named** in the ADD
COLUMN, which is the one form that neither drifts under `alembic check` nor
needs the table rebuilt (docs/plans/README.md, "A CHECK added by ALTER TABLE
... ADD COLUMN is anonymous"). Every existing movement starts off; which
movements are one-sided is data, set through the API afterwards.

The audit triggers enumerate their columns into `json_object`, so they are
rebuilt with the new column — otherwise the log would keep working and
quietly stop recording it.

Harmless to the code before it: a NOT NULL column with a default is invisible
to an INSERT that does not name it, and nothing selects `*` from exercises.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "e871d7612890"
down_revision: str | Sequence[str] | None = "e7b2f9a4c1d3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


ACTOR = "(SELECT actor FROM audit_actor WHERE id = 1)"
OPS = ("INSERT", "UPDATE", "DELETE")

BASE = ["name", "category_id", "form", "application", "rating"]
# Same order as a3f9c21d7e48, so payload diffs read the same across revisions.
CONFIG = [
    "movement_break_enabled",
    "reps_enabled",
    "default_reps",
    "weight_enabled",
    "default_weight_lb",
    "distance_enabled",
    "default_distance",
    "default_distance_unit",
    "time_enabled",
    "default_work_seconds",
    "default_rest_seconds",
    "default_rest_after_seconds",
]


def _json_object(alias: str, columns: list[str]) -> str:
    pairs = ", ".join(f"'{c}', {alias}.\"{c}\"" for c in columns)
    return f"json_object({pairs})"


def _drop_triggers() -> None:
    for op_name in OPS:
        op.execute(f"DROP TRIGGER IF EXISTS audit_exercises_{op_name.lower()}")


def _create_triggers(columns: list[str]) -> None:
    for op_name in OPS:
        old = _json_object("old", columns) if op_name in ("UPDATE", "DELETE") else "NULL"
        new = _json_object("new", columns) if op_name in ("INSERT", "UPDATE") else "NULL"
        row = "old" if op_name == "DELETE" else "new"
        op.execute(f"""
CREATE TRIGGER audit_exercises_{op_name.lower()}
AFTER {op_name} ON exercises
BEGIN
    INSERT INTO audit_log (table_name, row_id, op, actor, old_values, new_values)
    VALUES ('exercises', {row}.id, '{op_name}', {ACTOR}, {old}, {new});
END
""")


def upgrade() -> None:
    _drop_triggers()
    op.execute(
        "ALTER TABLE exercises ADD COLUMN each_side BOOLEAN NOT NULL DEFAULT 0 "
        "CONSTRAINT ck_exercises_each_side CHECK (each_side IN (0, 1))"
    )
    _create_triggers([*BASE, *CONFIG, "each_side"])


def downgrade() -> None:
    _drop_triggers()
    # SQLite >= 3.35 drops a column in place; the triggers naming it are gone
    # already, which is what would otherwise block the drop.
    op.execute("ALTER TABLE exercises DROP COLUMN each_side")
    _create_triggers([*BASE, *CONFIG])
