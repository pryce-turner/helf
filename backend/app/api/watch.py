"""UNA Watch file mirror (plan 0023).

Routes shaped like the scale drain's (plan 0015 §4): the phone reads
the manifest, fetches over BLE only what differs, and hands each verified file
back. The server decides what is new; the phone remembers nothing.

A third reads the Sleep Log app's battery log (plan 0024 §11), which is decoded
from the chunks as they are stored.

The /daily-health routes write the watch's daily-health files (totals and
per-minute heart rate) to `metric` and read a day's back.

The /drinks route reads the Drinks app's log back for the calendar (plan
0027).

The /sleep routes (plan 0031) hold Settings › Sleep and the alarm.json the
phone writes to the watch, and score the nights from the chunks' streams.
"""

import logging
import re
from datetime import date

from fastapi import APIRouter, BackgroundTasks, Header, HTTPException, Query, Request
from pydantic import BaseModel

import app.database as database
from app.services import daily_health
from app.services import drinks as drinks_service
from app.services import sleep_metrics, sleep_scoring, sleep_settings, watch_store

logger = logging.getLogger(__name__)

router = APIRouter()


class WatchFileOut(BaseModel):
    path: str
    size: int
    # A decimal string: the watch's raw uint64 timestamp, compared verbatim
    # and never interpreted (its unit differs between the doc and firmware).
    mtime: str
    crc32: int
    received_at: str


class WatchManifest(BaseModel):
    files: list[WatchFileOut]


class BatteryLogEntry(BaseModel):
    # ISO 8601 in UTC, to the second, placed through the chunk's CLOCK record.
    ts: str
    # app_start | recording_start | recording_stop | periodic
    event: str
    # 0..100 in tenths; null when the watch had not reported a level yet.
    level_percent: float | None
    usb_connected: bool
    charging: bool
    voltage_mv: int | None
    # Why a recording started or stopped (still, awake, walking, unworn,
    # charging, max_duration); null for the other events.
    reason: str | None
    # The Sleep Log build that wrote the entry; null for files from before it logged.
    app_version: str | None


class BatteryLog(BaseModel):
    entries: list[BatteryLogEntry]


class WatchUploadResult(BaseModel):
    path: str
    status: str  # stored | touched | unchanged
    stored_as: str


@router.get("/files", response_model=WatchManifest)
def list_files():
    """Everything already held, by watch path: the phone's diff baseline."""
    entries = sorted(watch_store.current().values(), key=lambda e: e.path)
    return WatchManifest(
        files=[
            WatchFileOut(
                path=e.path, size=e.size, mtime=e.mtime, crc32=e.crc32, received_at=e.received_at
            )
            for e in entries
        ]
    )


@router.put("/files", response_model=WatchUploadResult)
async def upload_file(
    request: Request,
    background: BackgroundTasks,
    path: str = Query(..., description="Absolute path on the watch"),
    x_watch_size: int = Header(...),
    x_watch_mtime: str = Header(...),
    x_watch_crc32: str = Header(..., description="CRC-32 as 8 hex digits"),
):
    """Keep one file read off the watch, after checking it is what it claims.

    The body is the raw bytes. PUT, because uploading the same file twice is
    the same as uploading it once.
    """
    if x_watch_size > watch_store.MAX_FILE_BYTES:
        raise HTTPException(status_code=413, detail="File too large")
    try:
        crc = int(x_watch_crc32, 16)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail="X-Watch-Crc32 must be hex") from exc

    body = await request.body()
    try:
        outcome, entry = watch_store.store(
            path, body, size=x_watch_size, mtime=x_watch_mtime, crc32=crc
        )
    except watch_store.WatchFileRejected as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    if outcome == "stored":
        try:
            watch_store.record_battery(entry.path, body)
        except Exception:
            # The raw file is safe and rebuild_battery_log re-derives the log.
            logger.exception("Battery log: could not record entries from %s", entry.path)
        if watch_store.is_sleep_chunk(entry.path):
            # Scoring a night takes a few seconds; after the response.
            background.add_task(sleep_metrics.record_chunk_night, body)
        elif daily_health.day_of(entry.path):
            background.add_task(daily_health.record_file, entry.path, body)

    logger.info("Watch file %s: %s (%d bytes)", entry.path, outcome, entry.size)
    return WatchUploadResult(path=entry.path, status=outcome, stored_as=entry.stored_as)


@router.get("/battery-log", response_model=BatteryLog)
def get_battery_log(days: int = Query(7, ge=1, le=365)):
    """The watch app's battery entries from the last ``days`` days, newest first.

    Arrives with the Sleep chunks, so the newest entries are as old as the last
    sync: idle entries from the day come with the lead-in chunk of the next
    night (or a Sync now).
    """
    return BatteryLog(entries=[BatteryLogEntry(**e) for e in watch_store.battery_log(days)])


# --- sleep: settings, alarm.json, stages (plan 0031) ------------------------


class SleepPushed(BaseModel):
    crc32: int
    at: str


class SleepSettingsStatus(BaseModel):
    settings: sleep_settings.SleepSettings
    # Where the phone writes `config` on the watch, and its CRC-32.
    watch_path: str
    config: str
    crc32: int
    # The last verified write the phone reported; on_watch when it is these bytes.
    pushed: SleepPushed | None
    on_watch: bool


class SleepPushedIn(BaseModel):
    crc32: int


class SleepAlarmEvent(BaseModel):
    t: str
    event: str  # armed | ring | stop
    reason: str  # arousal | motion | heart_rate | deadline | steps | unworn | timeout | disabled | none
    target: str


class SleepSummary(BaseModel):
    scored_minutes: float
    sleep_minutes: float | None = None
    wake_minutes: float | None = None
    nrem_minutes: float | None = None
    rem_minutes: float | None = None
    onset_latency_minutes: float | None = None
    waso_minutes: float | None = None
    efficiency: float | None = None
    # Mean heart rate over the sleep epochs (NREM and REM).
    hr_avg_bpm: float | None = None
    start: str | None = None
    end: str | None = None


class SleepNight(BaseModel):
    # The evening's date: "2026-11-29" is the night of the 29th into the 30th.
    night: str
    scored: bool
    # Recorded by a Sleep Log before 1.3.0: raw acceleration, no counts to score.
    raw_only: bool
    app_versions: list[str]
    alarms: list[SleepAlarmEvent]
    summary: SleepSummary | None


class SleepEpoch(BaseModel):
    t: str
    unix: float
    stage: str  # wake | nrem | rem
    p: list[float]
    hr: float | None
    count: float


class SleepModelInfo(BaseModel):
    kind: str
    trained: str
    wake_threshold: float
    rem_threshold: float


class SleepNightDetail(SleepNight):
    epochs: list[SleepEpoch]
    model: SleepModelInfo


@router.get("/sleep/settings", response_model=SleepSettingsStatus)
def get_sleep_settings():
    return sleep_settings.status()


@router.put("/sleep/settings", response_model=SleepSettingsStatus)
def put_sleep_settings(body: sleep_settings.SleepSettings):
    """Save Settings › Sleep. The watch has them once the phone writes
    `config` and reports it (POST …/pushed)."""
    sleep_settings.save(body)
    return sleep_settings.status()


@router.post("/sleep/settings/pushed", response_model=SleepSettingsStatus)
def sleep_settings_pushed(body: SleepPushedIn):
    """The phone wrote alarm.json and the watch's DIGEST matched these bytes."""
    sleep_settings.mark_pushed(body.crc32)
    return sleep_settings.status()


@router.get("/sleep/nights", response_model=list[SleepNight])
def get_sleep_nights(days: int = Query(14, ge=1, le=3650)):
    """Recorded nights, newest first, each with its stage summary."""
    return sleep_scoring.nights(days)


@router.get("/sleep/nights/{night}", response_model=SleepNightDetail)
def get_sleep_night(night: str):
    """One night, epoch by epoch."""
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", night):
        raise HTTPException(status_code=422, detail="night is YYYY-MM-DD")
    result = sleep_scoring.night(night)
    if result is None:
        raise HTTPException(status_code=404, detail="Nothing recorded that night")
    return result


class SleepRecordResult(BaseModel):
    # Night (evening date) -> metric values written or changed.
    nights: dict[str, int]


@router.post("/sleep/record", response_model=SleepRecordResult)
def record_sleep_metrics(days: int = Query(2, ge=1, le=3650)):
    """Score the last `days` nights and write them to `metric`.

    Runs on its own after every Sleep chunk upload (the last two nights);
    by hand after a retrained model, or to backfill.
    """
    from app import database

    return SleepRecordResult(nights=sleep_metrics.record_recent(database.SessionLocal, days))


class Drink(BaseModel):
    # "<app>/<YYYYMMDD>/<HHMMSS>", the log file's stem: what an undo names.
    id: str
    # ISO 8601 in the watch's offset when logged, and the same moment in UTC.
    t: str
    utc: str
    # The local date the drink is filed under.
    date: str
    oz: float
    abv: float
    grams: float
    standard_drinks: float


@router.get("/drinks", response_model=list[Drink])
def get_drinks(start: date, end: date):
    """Drinks logged on the watch from `start` to `end` (local dates, inclusive), oldest first.

    Undone drinks are left out. Read from the mirrored log files (plan 0027).
    """
    if end < start:
        raise HTTPException(status_code=422, detail="end is before start")
    if (end - start).days > 3660:
        raise HTTPException(status_code=422, detail="at most ten years at a time")
    return drinks_service.drinks(start, end)


class BacPoint(BaseModel):
    # The watch's local time, and hours since that date's midnight (past 24
    # when the curve runs into the next morning).
    t: str
    h: float
    bac: float


class BacCurve(BaseModel):
    date: str
    weight_lb: float
    # The weigh-in the weight came from; null when none exists and the
    # watch's default (180 lb) was used.
    weight_date: str | None
    peak_bac: float
    peak_at: str
    sober_at: str
    points: list[BacPoint]
    # Buzzpoints ("feeling good now") pressed during the curve's span, with
    # the estimate at that minute.
    buzzes: list[BacPoint] = []


@router.get("/drinks/bac", response_model=BacCurve)
def get_drinks_bac(date: date):
    """Estimated BAC (%) through one day's drinking, the watch's model (plan 0027).

    Weight is the latest weigh-in on or before the day: the watch's own
    weight setting is not synced. 404 when no drinks were logged that day.
    """
    weight, weight_date = drinks_service.body_weight_lb(date)
    curve = drinks_service.bac_curve(date, weight)
    if curve is None:
        raise HTTPException(status_code=404, detail="No drinks logged that day")
    return curve | {"weight_date": weight_date}


class DailyHealthOut(BaseModel):
    date: str
    steps: int | None
    floors_up: int | None
    floors_down: int | None
    active_minutes: int | None
    resting_hr_bpm: float | None
    hr_avg_bpm: float | None


@router.get("/daily-health/{day}", response_model=DailyHealthOut)
def get_daily_health(day: date):
    """One day's totals from the watch: steps, active minutes, resting heart rate.

    Read from `metric`, where each synced daily-health file is written. 404
    when the watch sent nothing for that day; today's file arrives after
    midnight.
    """
    with database.SessionLocal() as session:
        totals = daily_health.day_totals(session, day)
    if totals is None:
        raise HTTPException(status_code=404, detail="No watch totals for that day")
    return totals


class HeartRateMinute(BaseModel):
    # "HH:MM" in the watch's local time.
    t: str
    bpm: float


@router.get("/daily-health/{day}/heart-rate", response_model=list[HeartRateMinute])
def get_daily_heart_rate(day: date):
    """The day's heart rate minute by minute, from the watch's daily-health file.

    Empty when the watch sent nothing for that day.
    """
    with database.SessionLocal() as session:
        return daily_health.day_heart_rate(session, day)


class DailyHealthRecordResult(BaseModel):
    # Day -> metric values written or changed.
    days: dict[str, int]


@router.post("/daily-health/record", response_model=DailyHealthRecordResult)
def record_daily_health():
    """Write every mirrored daily-health file to `metric`: a backfill.

    Runs on its own for each file as it is stored; by hand for the days
    mirrored before this existed.
    """
    return {"days": daily_health.record_all(database.SessionLocal)}
