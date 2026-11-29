"""UNA Watch file mirror (plan 0023).

Routes shaped like the scale drain's (plan 0015 §4): the phone reads
the manifest, fetches over BLE only what differs, and hands each verified file
back. The server decides what is new; the phone remembers nothing.

A third reads the Sleep Log app's battery log (plan 0024 §11), which is decoded
from the chunks as they are stored.
"""

import logging

from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel

from app.services import watch_store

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
