"""SQLAlchemy ORM models."""

from datetime import datetime

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Computed,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class Category(Base):
    """Exercise category."""

    __tablename__ = "categories"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, index=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    exercises: Mapped[list["Exercise"]] = relationship(
        "Exercise", back_populates="category", cascade="all, delete-orphan"
    )
    workouts: Mapped[list["Workout"]] = relationship("Workout", back_populates="category")
    upcoming_workouts: Mapped[list["UpcomingWorkout"]] = relationship(
        "UpcomingWorkout", back_populates="category"
    )


class Exercise(Base):
    """Exercise definition."""

    __tablename__ = "exercises"
    # CHECK constraints belong in `__table_args__`, not in `mapped_column()`.
    # Passed positionally to a column they bind to the *Column*, which still
    # renders correct DDL - so the database is right either way - but
    # `alembic check` compares `Table.constraints`, where a column-bound
    # constraint does not appear. Every one of these read as "removed" against
    # migrations that had in fact created them, and the drift outlived four
    # revisions because the schema was never actually wrong.
    __table_args__ = (
        CheckConstraint(
            "rating IS NULL OR rating BETWEEN 1 AND 5", name="ck_exercises_rating"
        ),
        CheckConstraint(
            "movement_break_enabled IN (0, 1)", name="ck_exercises_movement_break_enabled"
        ),
        CheckConstraint("reps_enabled IN (0, 1)", name="ck_exercises_reps_enabled"),
        CheckConstraint(
            "default_reps IS NULL OR default_reps BETWEEN 1 AND 500",
            name="ck_exercises_default_reps",
        ),
        CheckConstraint(
            "weight_enabled IN (0, 1)", name="ck_exercises_weight_enabled"
        ),
        CheckConstraint(
            "default_weight_lb IS NULL OR default_weight_lb BETWEEN 0 AND 2000",
            name="ck_exercises_default_weight_lb",
        ),
        CheckConstraint(
            "distance_enabled IN (0, 1)", name="ck_exercises_distance_enabled"
        ),
        CheckConstraint(
            "default_distance IS NULL OR default_distance BETWEEN 0 AND 1000",
            name="ck_exercises_default_distance",
        ),
        CheckConstraint("time_enabled IN (0, 1)", name="ck_exercises_time_enabled"),
        CheckConstraint(
            "default_work_seconds IS NULL OR default_work_seconds BETWEEN 1 AND 3600",
            name="ck_exercises_default_work_seconds",
        ),
        CheckConstraint(
            "default_rest_seconds IS NULL OR default_rest_seconds BETWEEN 0 AND 3600",
            name="ck_exercises_default_rest_seconds",
        ),
        CheckConstraint(
            "default_rest_after_seconds IS NULL OR default_rest_after_seconds BETWEEN 0 AND 3600",
            name="ck_exercises_default_rest_after_seconds",
        ),
        CheckConstraint("each_side IN (0, 1)", name="ck_exercises_each_side"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(150), unique=True, index=True, nullable=False)
    category_id: Mapped[int] = mapped_column(ForeignKey("categories.id"), nullable=False)
    # How to perform the movement. Reference material: written once, changed
    # only when the movement itself is set up differently.
    form: Mapped[str | None] = mapped_column(Text, nullable=True)
    # symptom -> likely cause -> what to change. What the mobility loop
    # *learns*, and the layer that turns a comment on a set into a programming
    # decision. Split from `form` by e2b9c4d17a05 because the agent replaces
    # what it writes wholesale: with one field it had to re-emit the form
    # instructions from memory every time it recorded something, and any drift
    # there silently rewrote reference material it never meant to touch.
    application: Mapped[str | None] = mapped_column(Text, nullable=True)
    # **Enjoyment**, 1-5 — how much this person wants to do the movement, and
    # nothing else. It exists to protect adherence: a routine only works if it
    # gets run. NULL is unrated, a different fact from a bad rating, which is
    # why there is no default.
    #
    # Emphatically *not* how valuable the movement is; that lives in
    # `application`.
    # The divergence is the signal (Plan 0012 §8) — a 5-rated movement of low
    # value is a candidate to cut, and a 1-rated movement of high value needs
    # its friction diagnosed rather than its place defended.
    rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Membership of the movement break pool. Until a3f9c21d7e48 this was one
    # nullable column (`movement_break_seconds`) carrying membership *and* the
    # default bout; the flag and the bout are separate now, the bout living in
    # the ordinary time defaults below.
    #
    # This is **not** the `is_mobility` that d7e4f2a91b83 dropped from this
    # table. That flag claimed a movement *was* mobility work, which is a fact
    # about a performance; a good morning is a loaded hinge in one session and
    # a loaded stretch in the next. This claims only that the movement can be
    # done **with no equipment** — a property of its setup, in the same family
    # as `form`. A pushup is in the pool and is still a lift, and nothing
    # stops it being logged as one.
    movement_break_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="0"
    )
    # One-sided (plan 0034): a set of this movement covers **both** sides.
    # Its reps, and its timed holds, are per side, and the day player runs a
    # timed set once per side. Replaces writing the movement as two sets told
    # apart by a "Left side" / "Right side" comment.
    each_side: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="0"
    )
    # Field configuration (plan 0018): which of the four field groups a new
    # set tile for this movement offers, and what each offers as a default.
    # `reps_enabled`/`weight_enabled` default on because that is what the day
    # view's editor has always offered. Enabled with a NULL default means
    # "offer the input, leave it blank". Disabled means new tiles do not offer
    # the field at all — it never rewrites existing tiles, which are
    # snapshots.
    reps_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="1"
    )
    default_reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    weight_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="1"
    )
    # Total pounds (ADR-0003) — for a Farmer Carry, what is carried across
    # both hands, not per hand.
    default_weight_lb: Mapped[float | None] = mapped_column(Float, nullable=True)
    distance_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="0"
    )
    default_distance: Mapped[float | None] = mapped_column(Float, nullable=True)
    default_distance_unit: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Time is one group because work, per-rep rest and rest-after-set are all
    # timing configuration; any of the three defaults may be blank on its own.
    time_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="0"
    )
    default_work_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    default_rest_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    default_rest_after_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_used: Mapped[str | None] = mapped_column(String(10), nullable=True, index=True)
    use_count: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    category: Mapped[Category] = relationship("Category", back_populates="exercises")
    workouts: Mapped[list["Workout"]] = relationship("Workout", back_populates="exercise")
    upcoming_workouts: Mapped[list["UpcomingWorkout"]] = relationship(
        "UpcomingWorkout", back_populates="exercise"
    )


class Workout(Base):
    """Historical workout entry — one logged set.

    `is_mobility` lives here rather than on `Exercise` because it is a fact
    about *this performance*, not about the movement: a good morning is a
    loaded hinge in one session and a loaded stretch in the next, and an
    exercise row cannot hold both answers. It is also what makes a mobility
    *day* derivable — a mobility day is a day with mobility sets — which
    retired the `note`-row marker that used to assert it (d7e4f2a91b83).

    Contrast `Exercise.rating`, which stays on the movement: that is an
    opinion about the exercise, so re-rating rewrites no history. This is not
    an opinion, so it is copied onto the set the way `weight` and `reps` are.
    """

    __tablename__ = "workouts"
    __table_args__ = (
        Index("ix_workouts_date_order", "date", "order"),
        CheckConstraint("is_mobility IN (0, 1)", name="ck_workouts_is_mobility"),
        CheckConstraint(
            "work_seconds IS NULL OR work_seconds BETWEEN 1 AND 3600",
            name="ck_workouts_work_seconds",
        ),
        CheckConstraint(
            "rest_seconds IS NULL OR rest_seconds BETWEEN 0 AND 3600",
            name="ck_workouts_rest_seconds",
        ),
        CheckConstraint(
            "rest_after_seconds IS NULL OR rest_after_seconds BETWEEN 0 AND 3600",
            name="ck_workouts_rest_after_seconds",
        ),
        CheckConstraint(
            "completed_reps IS NULL OR completed_reps >= 0",
            name="ck_workouts_completed_reps",
        ),
        CheckConstraint(
            "actual_work_seconds IS NULL OR actual_work_seconds >= 0",
            name="ck_workouts_actual_work_seconds",
        ),
        CheckConstraint(
            "actual_rest_seconds IS NULL OR actual_rest_seconds >= 0",
            name="ck_workouts_actual_rest_seconds",
        ),
        CheckConstraint(
            "actual_rest_after_seconds IS NULL OR actual_rest_after_seconds >= 0",
            name="ck_workouts_actual_rest_after_seconds",
        ),
        CheckConstraint("ended_early IN (0, 1)", name="ck_workouts_ended_early"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    date: Mapped[str] = mapped_column(String(10), index=True, nullable=False)
    exercise_id: Mapped[int] = mapped_column(
        ForeignKey("exercises.id"), nullable=False, index=True
    )
    category_id: Mapped[int] = mapped_column(
        ForeignKey("categories.id"), nullable=False, index=True
    )
    weight: Mapped[float | None] = mapped_column(Float, nullable=True)
    reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    distance: Mapped[float | None] = mapped_column(Float, nullable=True)
    distance_unit: Mapped[str | None] = mapped_column(String(16), nullable=True)
    # Legacy free-form duration ('0:30'), read-only since b7e2d4f81a05: new
    # tiles write the numeric target fields below, and the column drops in a
    # follow-up once no consumer reads it.
    time: Mapped[str | None] = mapped_column(String(32), nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    order: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    is_mobility: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        server_default="0",
    )
    # Target timing (plan 0018): what the tile asks the player to run.
    # `rest_after_seconds` belongs to *this* tile and renders as the rest
    # divider after it — deliberately not a row of its own.
    work_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rest_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rest_after_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Actual performance: what the player measured, NULL until performed.
    # A planned tile (completed_at NULL) has none of these; a performed one
    # keeps them beside the targets so the shortfall stays readable. The
    # seconds are REAL — a partial rep measures in wall-clock seconds.
    completed_reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    actual_work_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    actual_rest_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    actual_rest_after_seconds: Mapped[float | None] = mapped_column(Float, nullable=True)
    # Natural completion vs Stop. A stopped tile is still complete — it is
    # skipped on replay — but the flag keeps the two apart.
    ended_early: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="0"
    )

    exercise: Mapped[Exercise] = relationship("Exercise", back_populates="workouts")
    category: Mapped[Category] = relationship("Category", back_populates="workouts")


class MobilityPlan(Base):
    """One pending mobility session's name and reasoning.

    The *items* live in `upcoming_workouts` with `kind = 'mobility'` and this
    row's `session`; that column always supported several sessions and mobility
    merely pinned itself to one (b6f31a90c4de). What had nowhere to live was
    per-session metadata, and without it two pending sessions are
    indistinguishable on the page and unaddressable by the agent.

    `label` is the **addressing key**, not decoration: the agent writes
    "Low back" or "Shoulder", and an existing label replaces that session while
    leaving the others alone. Unique, because a key that can repeat is not one.

    Deliberately **not audited**, matching `upcoming_workouts` — 0007's audited
    set is history, and a session that has not been run is not history yet.
    Transfer is the moment it becomes history, and that writes a `note`.
    """

    __tablename__ = "mobility_plan"
    __table_args__ = (
        CheckConstraint("trim(label) <> ''", name="ck_mobility_plan_label"),
        CheckConstraint("trim(rationale) <> ''", name="ck_mobility_plan_rationale"),
    )

    session: Mapped[int] = mapped_column(Integer, primary_key=True)
    label: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    rationale: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)


class UpcomingWorkout(Base):
    """Planned upcoming workout entry.

    One row per prescribed set, waiting to be copied onto a date. Undated on
    purpose: a plan becomes dated at the moment it is transferred into
    `workouts`, and until then "when" is not a fact about it.

    The queue is one program now (9c4e7b21f806). Lifting sessions come from a
    Liftoscript program the user edits; mobility sessions are written one at a
    time by the agent, and both list together on the upcoming page, the agent's
    carrying the label and rationale `mobility_plan` holds. `is_mobility` marks
    which *sets* of a prescription are mobility work — the same fact
    `workouts.is_mobility` records once they are logged (d7e4f2a91b83) — and
    transfer carries it across.

    Session numbers are one sequence across both authors: a new agent session
    takes the global max + 1, and the Liftoscript generator clears the whole
    board (rows and plans) before renumbering from 1, so a number never picks
    out two sessions.
    """

    __tablename__ = "upcoming_workouts"
    __table_args__ = (
        CheckConstraint("is_mobility IN (0, 1)", name="ck_upcoming_is_mobility"),
        CheckConstraint(
            "work_seconds IS NULL OR work_seconds BETWEEN 1 AND 3600",
            name="ck_upcoming_work_seconds",
        ),
        CheckConstraint(
            "rest_seconds IS NULL OR rest_seconds BETWEEN 0 AND 3600",
            name="ck_upcoming_rest_seconds",
        ),
        CheckConstraint(
            "rest_after_seconds IS NULL OR rest_after_seconds BETWEEN 0 AND 3600",
            name="ck_upcoming_rest_after_seconds",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    session: Mapped[int] = mapped_column(Integer, index=True, nullable=False)
    is_mobility: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        server_default="0",
    )
    exercise_id: Mapped[int] = mapped_column(
        ForeignKey("exercises.id"), nullable=False, index=True
    )
    category_id: Mapped[int] = mapped_column(
        ForeignKey("categories.id"), nullable=False, index=True
    )
    weight: Mapped[float | None] = mapped_column(Float, nullable=True)
    reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    distance: Mapped[float | None] = mapped_column(Float, nullable=True)
    distance_unit: Mapped[str | None] = mapped_column(String(16), nullable=True)
    time: Mapped[str | None] = mapped_column(String(32), nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    # The set tile's target timing (plan 0018), held until transfer copies it
    # onto the day (842c1976c18a). Liftoscript writes it; `time` above is the
    # read-only legacy string transfer still promotes when these are empty.
    work_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rest_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rest_after_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)

    exercise: Mapped[Exercise] = relationship("Exercise", back_populates="upcoming_workouts")
    category: Mapped[Category] = relationship("Category", back_populates="upcoming_workouts")


class WorkoutPreset(Base):
    """A hand-built workout, kept to be applied to a day (plan 0020).

    Like a stack, a preset is an **input method, not a record**: applying one
    writes ordinary planned `workouts` rows and nothing points back here, so
    editing a preset tomorrow cannot change what a past day says was planned
    or done.

    Distinct from the Liftoscript presets (`app/presets/*.liftoscript`), which
    are program *templates* that generate the upcoming queue. These are built
    tile by tile on the day editor and land on one date.

    Not audited, matching `upcoming_workouts` and `mobility_plan`: a plan that
    has not been run is not history yet, and applying it is the moment it
    becomes some — as ordinary, audited workout rows.
    """

    __tablename__ = "workout_preset"
    __table_args__ = (
        CheckConstraint("trim(name) <> ''", name="ck_workout_preset_name"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    # Unique: the name is how the list tells two presets apart.
    name: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    items: Mapped[list["WorkoutPresetItem"]] = relationship(
        "WorkoutPresetItem",
        back_populates="preset",
        cascade="all, delete-orphan",
        order_by="WorkoutPresetItem.order",
    )


class WorkoutPresetItem(Base):
    """One set tile of a preset — the *targets* of a `workouts` row, no actuals.

    The columns mirror a planned workout tile on purpose: the day editor
    renders both with the same card, and applying a preset copies these onto
    new rows field for field. There is no `completed_at` or performance here,
    because a preset is never performed — the day it is applied to is.
    """

    __tablename__ = "workout_preset_item"
    __table_args__ = (
        Index("ix_workout_preset_item_preset_order", "preset_id", "order"),
        CheckConstraint("is_mobility IN (0, 1)", name="ck_workout_preset_item_is_mobility"),
        CheckConstraint(
            "work_seconds IS NULL OR work_seconds BETWEEN 1 AND 3600",
            name="ck_workout_preset_item_work_seconds",
        ),
        CheckConstraint(
            "rest_seconds IS NULL OR rest_seconds BETWEEN 0 AND 3600",
            name="ck_workout_preset_item_rest_seconds",
        ),
        CheckConstraint(
            "rest_after_seconds IS NULL OR rest_after_seconds BETWEEN 0 AND 3600",
            name="ck_workout_preset_item_rest_after_seconds",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    preset_id: Mapped[int] = mapped_column(
        ForeignKey("workout_preset.id", ondelete="CASCADE"), nullable=False
    )
    # No cascade from the catalog, deliberately: deleting an exercise a preset
    # uses must not silently empty the preset. The FK refuses instead.
    exercise_id: Mapped[int] = mapped_column(
        ForeignKey("exercises.id"), nullable=False, index=True
    )
    category_id: Mapped[int] = mapped_column(
        ForeignKey("categories.id"), nullable=False, index=True
    )
    order: Mapped[int] = mapped_column(Integer, nullable=False)
    weight: Mapped[float | None] = mapped_column(Float, nullable=True)
    reps: Mapped[int | None] = mapped_column(Integer, nullable=True)
    distance: Mapped[float | None] = mapped_column(Float, nullable=True)
    distance_unit: Mapped[str | None] = mapped_column(String(16), nullable=True)
    work_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rest_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    rest_after_seconds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_mobility: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="0")

    preset: Mapped[WorkoutPreset] = relationship("WorkoutPreset", back_populates="items")
    exercise: Mapped[Exercise] = relationship("Exercise")
    category: Mapped[Category] = relationship("Category")


class WorkoutProgram(Base):
    """A program of yours, kept as script (plan 0022).

    The library's other half from `workout_preset`: a preset is a block, part
    of a day; this is days and weeks, the thing Generate turns into the
    upcoming queue. Built-in programs stay files in `app/presets/`; these are
    the ones you saved, duplicated or built.

    `builder` holds the program builder's own model when the builder wrote the
    script, so it can be reopened as blocks and waves rather than text. Editing
    the script by hand detaches it - set to NULL - because the builder cannot
    read a script back. Not audited: a plan, not history.
    """

    __tablename__ = "workout_program"
    __table_args__ = (
        CheckConstraint("trim(name) <> ''", name="ck_workout_program_name"),
        CheckConstraint("builder IS NULL OR json_valid(builder)", name="ck_workout_program_builder"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    script: Mapped[str] = mapped_column(Text, nullable=False)
    builder: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)


class Document(Base):
    """A raw imported payload, kept whole.

    Promotion into `metric` is deliberately lossy - a BodySpec DEXA scan
    flattens to well over a hundred scalars and thirteen are worth charting
    (docs/plans/0008-bodyspec-integration.md §5). The rest live here, reachable
    with `json_extract`, so promoting one later is a re-run over stored
    documents rather than a re-fetch from an API.

    `external_id` is the upstream identity - BodySpec's `result_id` - and the
    unique index over (kind, external_id) is what makes a re-poll a no-op
    instead of duplicate history.
    """

    __tablename__ = "document"
    __table_args__ = (
        CheckConstraint("json_valid(raw)", name="ck_document_raw_is_json"),
        # NULLs are distinct in a SQLite UNIQUE index, so documents with no
        # upstream identity coexist freely while a `result_id` appears at most
        # once per kind.
        Index("ux_document_kind_external", "kind", "external_id", unique=True),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    imported_at: Mapped[str] = mapped_column(
        Text, server_default=text("(datetime('now'))"), nullable=False
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str | None] = mapped_column(Text, nullable=True)
    external_id: Mapped[str | None] = mapped_column(Text, nullable=True)
    raw: Mapped[str] = mapped_column(Text, nullable=False)

    metrics: Mapped[list["Metric"]] = relationship("Metric", back_populates="document")


class MetricDef(Base):
    """Vocabulary of measurable quantities.

    A definition, not storage. Declaring a metric here costs nothing and fixes
    its name and unit before anything writes it, which is the cheapest moment to
    get those right. A definition with no rows behind it is reported honestly by
    the `v_metric_coverage` view (n_rows = 0) rather than looking like a series
    that happens to be flat.
    """

    __tablename__ = "metric_def"

    name: Mapped[str] = mapped_column(String(64), primary_key=True)
    canonical_unit: Mapped[str | None] = mapped_column(String(32), nullable=True)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    ref_low: Mapped[float | None] = mapped_column(Float, nullable=True)
    ref_high: Mapped[float | None] = mapped_column(Float, nullable=True)

    metrics: Mapped[list["Metric"]] = relationship("Metric", back_populates="definition")


class Observation(Base):
    """One act of measuring: a time, an instrument, and the values it produced.

    The tall model needs this because a "measurement" is several `metric` rows -
    a scale reports weight, body fat, muscle and water in one step off. Without
    an observation to hang them on there is nothing to give a stable id to, no
    home for ingestion time, and no way for `DELETE /{id}` to name what to
    remove.
    """

    __tablename__ = "observation"
    __table_args__ = (
        # An instrument produces at most one reading per instant. This is what
        # keeps a bioimpedance estimate and a DEXA scan on the same day as two
        # observations rather than one overwriting the other.
        UniqueConstraint("observed_at", "source", name="uq_observation_instant"),
        Index("ix_observation_date", "date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    observed_at: Mapped[str] = mapped_column(String(32), nullable=False)
    # STORED rather than VIRTUAL so it can be indexed. The universal join key
    # across every quantity the system records.
    date: Mapped[str] = mapped_column(
        String(10),
        Computed("substr(observed_at, 1, 10)", persisted=True),
        nullable=False,
    )
    source: Mapped[str] = mapped_column(String(32), nullable=False, default="manual")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    metrics: Mapped[list["Metric"]] = relationship(
        "Metric", back_populates="observation", cascade="all, delete-orphan"
    )


class Metric(Base):
    """A single named value belonging to an observation.

    Replaces the wide `body_composition` table, five of whose nine columns have
    never held a value. Adding a quantity here is a row, not a migration.
    """

    __tablename__ = "metric"
    __table_args__ = (
        # One value per name per observation. Equivalent to the old
        # UNIQUE(observed_at, name, source), since `observation` is itself
        # unique on (observed_at, source).
        UniqueConstraint("observation_id", "name", name="uq_metric_observation"),
        CheckConstraint(
            "value IS NOT NULL OR text_value IS NOT NULL",
            name="ck_metric_has_a_value",
        ),
        Index("ix_metric_name", "name"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    observation_id: Mapped[int] = mapped_column(
        ForeignKey("observation.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(
        ForeignKey("metric_def.name"), nullable=False
    )
    value: Mapped[float | None] = mapped_column(Float, nullable=True)
    text_value: Mapped[str | None] = mapped_column(Text, nullable=True)
    unit: Mapped[str | None] = mapped_column(String(32), nullable=True)
    # Provenance: the payload this value was promoted from, where there was
    # one. NULL for anything entered by hand or read off an MQTT topic.
    document_id: Mapped[int | None] = mapped_column(
        ForeignKey("document.id"), nullable=True
    )

    observation: Mapped[Observation] = relationship(
        "Observation", back_populates="metrics"
    )
    definition: Mapped[MetricDef] = relationship("MetricDef", back_populates="metrics")
    document: Mapped["Document | None"] = relationship(
        "Document", back_populates="metrics"
    )


class Food(Base):
    """A food and the macros in one serving of it.

    Macros live here, not on `FoodLog`: a serving's numbers are derived
    (`servings x kcal_per_serving`), so correcting a food's macros
    retroactively corrects every past log entry. The cost is that editing a
    food rewrites history silently, which is what Plan 0007's audit log is for.

    `brand` is `''` rather than NULL for brandless foods. SQLite treats NULLs
    as distinct in a UNIQUE index, so a nullable column would make
    `UNIQUE (name, brand)` decorative.
    """

    __tablename__ = "food"
    __table_args__ = (UniqueConstraint("name", "brand", name="uq_food_name_brand"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    brand: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    # 'food' or 'supplement'. A vitamin is a thing with a serving size that you
    # swallow at a time, which is what this table already models - but it has
    # no macros to be missing, and mixing the two would put creatine in the
    # meal list and warn that every logged day was understated.
    kind: Mapped[str] = mapped_column(Text, nullable=False, server_default="food")
    # Free text, and deliberately so: "1 softgel, 1000mg EPA", "1 tablet,
    # 5000 IU". A structured dose needs a unit per substance, which is what
    # `metric` + `metric_def` are for - promote a supplement there when you
    # want arithmetic on the dose (docs/plans/0005-food-and-notes.md §1a).
    serving_desc: Mapped[str | None] = mapped_column(Text, nullable=True)
    kcal_per_serving: Mapped[float | None] = mapped_column(Float, nullable=True)
    protein_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    carb_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    fat_g: Mapped[float | None] = mapped_column(Float, nullable=True)
    created_at: Mapped[str] = mapped_column(
        Text, server_default=text("(datetime('now'))"), nullable=False
    )

    logs: Mapped[list["FoodLog"]] = relationship("FoodLog", back_populates="food")


class FoodLog(Base):
    """One consumption event: a food, an amount, and when."""

    __tablename__ = "food_log"
    __table_args__ = (
        CheckConstraint(
            "meal IN ('breakfast','lunch','dinner','snack') OR meal IS NULL",
            name="ck_food_log_meal",
        ),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    consumed_at: Mapped[str] = mapped_column(Text, nullable=False)
    # STORED, so it can be indexed and joined against `observation.date`,
    # `workouts.date` and `note.date`. `Computed` is what stops SQLAlchemy
    # trying to INSERT into it, which SQLite refuses outright.
    date: Mapped[str] = mapped_column(
        Text,
        Computed("substr(consumed_at, 1, 10)", persisted=True),
        nullable=False,
        index=True,
    )
    food_id: Mapped[int] = mapped_column(
        ForeignKey("food.id"), nullable=False, index=True
    )
    servings: Mapped[float] = mapped_column(Float, nullable=False, server_default="1.0")
    meal: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[str] = mapped_column(
        Text, server_default=text("(datetime('now'))"), nullable=False
    )

    food: Mapped[Food] = relationship("Food", back_populates="logs")


class Stack(Base):
    """A named group of consumables logged in one action.

    "Morning" is omega, vitamin D and CholestOff; "evening" is magnesium and
    omega. A food may appear in several stacks with different servings - the
    amount belongs to the membership, not to the food.

    The stack is an *input method*, not a record of what happened. Logging one
    writes ordinary `food_log` rows and nothing points back here, so editing
    "morning" tomorrow cannot change what today says was taken.
    """

    __tablename__ = "stack"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    order: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")
    created_at: Mapped[str] = mapped_column(
        Text, server_default=text("(datetime('now'))"), nullable=False
    )

    items: Mapped[list["StackItem"]] = relationship(
        "StackItem",
        back_populates="stack",
        cascade="all, delete-orphan",
        order_by="StackItem.order",
    )


class StackItem(Base):
    """One consumable in a stack, with how much of it that stack takes."""

    __tablename__ = "stack_item"
    __table_args__ = (
        # Two rows for the same vitamin in one group is always a mistake, and
        # it would silently double the dose on every log.
        UniqueConstraint("stack_id", "food_id", name="uq_stack_item_food"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    stack_id: Mapped[int] = mapped_column(
        ForeignKey("stack.id", ondelete="CASCADE"), nullable=False, index=True
    )
    # No cascade, deliberately: removing a food from the catalog must not
    # silently empty a stack. The FK refuses the delete instead.
    food_id: Mapped[int] = mapped_column(ForeignKey("food.id"), nullable=False)
    servings: Mapped[float] = mapped_column(Float, nullable=False, server_default="1.0")
    order: Mapped[int] = mapped_column(Integer, nullable=False, server_default="1")

    stack: Mapped[Stack] = relationship("Stack", back_populates="items")
    food: Mapped[Food] = relationship("Food")


class Note(Base):
    """Prose with a date on it: the landing zone for anything unshaped.

    Together with `Document` this is the journal (Plan 0005 §1a) - staging,
    expected to be superseded, explicitly *not* the audit log. A named scalar
    over time does not belong here; that already has a shape and goes in
    `metric` with a `metric_def` entry.

    `kind` is unconstrained on purpose. `source` distinguishes what was
    observed from what a model inferred, which becomes unanswerable once the
    agent can write notes.
    """

    __tablename__ = "note"
    __table_args__ = (Index("ix_note_date_kind", "date", "kind"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    noted_at: Mapped[str] = mapped_column(Text, nullable=False)
    date: Mapped[str] = mapped_column(
        Text,
        Computed("substr(noted_at, 1, 10)", persisted=True),
        nullable=False,
    )
    kind: Mapped[str | None] = mapped_column(Text, nullable=True)
    body: Mapped[str] = mapped_column(Text, nullable=False)
    source: Mapped[str] = mapped_column(Text, nullable=False, server_default="manual")


class AuditActor(Base):
    """Who the database should attribute the next write to. Exactly one row.

    Plan 0007 §3 wanted a per-connection `TEMP` marker. SQLite forbids it
    outright - *"trigger cannot reference objects in database temp"* - and an
    unqualified name binds to `main` when the trigger is compiled, so a
    connection's temp shadow is never seen. The marker therefore has to be a
    real table.

    That is safe only because SQLite has **one writer at a time**: an actor set
    inside a write transaction cannot have another writer's rows attributed to
    it, provided the writer takes the write lock up front. A writer that never
    touches this row is `'app'`, which is the PWA, and stays correct because
    the only other writer has to opt in explicitly.
    """

    __tablename__ = "audit_actor"
    __table_args__ = (
        CheckConstraint("id = 1", name="ck_audit_actor_single_row"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    actor: Mapped[str] = mapped_column(Text, nullable=False, server_default="app")


class AuditLog(Base):
    """What changed, when, and who changed it.

    Append-only, enforced by `BEFORE UPDATE`/`BEFORE DELETE` triggers that
    `RAISE(ABORT)`. Populated by triggers too, not by this application: there
    are two writers (ADR-0002) and application-level auditing would cover one
    of them.

    Emphatically **not** the journal. `note` and `document` hold observations
    awaiting a shape and exist to be restructured; this holds mutations and
    exists to be unchangeable. Staging data in an append-only table can never
    be corrected.

    No relationships and no repository writes - it is written by the database
    and read by the agent over the read-only connection.
    """

    __tablename__ = "audit_log"
    __table_args__ = (
        CheckConstraint("op IN ('INSERT','UPDATE','DELETE')", name="ck_audit_log_op"),
        CheckConstraint(
            "old_values IS NULL OR json_valid(old_values)",
            name="ck_audit_log_old_is_json",
        ),
        CheckConstraint(
            "new_values IS NULL OR json_valid(new_values)",
            name="ck_audit_log_new_is_json",
        ),
        Index("ix_audit_log_table_row", "table_name", "row_id"),
        Index("ix_audit_log_changed_at", "changed_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    changed_at: Mapped[str] = mapped_column(
        Text, server_default=text("(datetime('now'))"), nullable=False
    )
    table_name: Mapped[str] = mapped_column(Text, nullable=False)
    row_id: Mapped[int] = mapped_column(Integer, nullable=False)
    op: Mapped[str] = mapped_column(Text, nullable=False)
    actor: Mapped[str] = mapped_column(Text, nullable=False, server_default="app")
    old_values: Mapped[str | None] = mapped_column(Text, nullable=True)
    new_values: Mapped[str | None] = mapped_column(Text, nullable=True)
