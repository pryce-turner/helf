"""Settings › Sleep, and the ``alarm.json`` they become on the watch (plan 0031 §6).

Kept as one JSON file beside the watch mirror (``<data_dir>/una/sleep_settings.json``),
like the battery log: not a table, so no migration. The phone writes the
bytes ``config_bytes`` returns to ``/Apps/SleepLog/alarm.json`` and reports
back with their CRC, so Settings can say whether the watch has the current
settings.

The watch parses only this shape (``SleepConfig.cpp``); keep the two together.
"""

from __future__ import annotations

import fcntl
import json
import os
import re
import zlib
from datetime import UTC, datetime
from pathlib import Path

from pydantic import BaseModel, Field, field_validator

from app.services import watch_store

WATCH_PATH = "/Apps/SleepLog/alarm.json"
_TIME = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


class AlarmSettings(BaseModel):
    enabled: bool = False
    time: str = "07:00"
    # tm_wday: 0 = Sunday … 6 = Saturday, the day the alarm rings.
    days: list[int] = Field(default_factory=lambda: [1, 2, 3, 4, 5])
    window_min: int = Field(30, ge=0, le=120)
    hr_rise_bpm: int = Field(5, ge=1, le=59)
    buzzer: bool = False

    @field_validator("time")
    @classmethod
    def _time(cls, v: str) -> str:
        if not _TIME.match(v):
            raise ValueError("time must be HH:MM, 24-hour")
        return v

    @field_validator("days")
    @classmethod
    def _days(cls, v: list[int]) -> list[int]:
        if any(d < 0 or d > 6 for d in v):
            raise ValueError("days are 0 (Sunday) to 6 (Saturday)")
        return sorted(set(v))


class SleepSettings(BaseModel):
    alarm: AlarmSettings = Field(default_factory=AlarmSettings)
    # Raw acceleration and per-sample HR on the watch, for validation nights.
    raw: bool = False


def _path() -> Path:
    return watch_store._root() / "sleep_settings.json"


def _read() -> dict:
    p = _path()
    if not p.exists():
        return {}
    return json.loads(p.read_text(encoding="utf-8"))


def _write(doc: dict) -> None:
    root = watch_store._root()
    root.mkdir(parents=True, exist_ok=True)
    with (root / ".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            tmp = _path().with_name(_path().name + ".part")
            tmp.write_text(json.dumps(doc, indent=1) + "\n", encoding="utf-8")
            os.replace(tmp, _path())
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


def load() -> SleepSettings:
    return SleepSettings.model_validate(_read().get("settings", {}))


def config_bytes(s: SleepSettings) -> bytes:
    """``alarm.json`` exactly as the watch should hold it."""
    a = s.alarm
    doc = {
        "v": 1,
        "alarm": {
            "enabled": a.enabled,
            "time": a.time,
            "days": a.days,
            "windowMin": a.window_min,
            "hrRiseBpm": a.hr_rise_bpm,
            "buzzer": a.buzzer,
        },
        "raw": s.raw,
    }
    return (json.dumps(doc, separators=(",", ":")) + "\n").encode("ascii")


def crc(data: bytes) -> int:
    return zlib.crc32(data) & 0xFFFFFFFF


def save(s: SleepSettings) -> SleepSettings:
    doc = _read()
    doc["settings"] = s.model_dump()
    doc["saved_at"] = datetime.now(UTC).isoformat(timespec="seconds")
    _write(doc)
    return s


def mark_pushed(crc32: int) -> dict:
    """The phone wrote alarm.json with this CRC and the watch verified it."""
    doc = _read()
    doc["pushed"] = {"crc32": crc32, "at": datetime.now(UTC).isoformat(timespec="seconds")}
    _write(doc)
    return doc["pushed"]


def status() -> dict:
    """Settings, the bytes for the watch, and whether the watch has them."""
    s = load()
    data = config_bytes(s)
    pushed = _read().get("pushed")
    return {
        "settings": s.model_dump(),
        "watch_path": WATCH_PATH,
        "config": data.decode("ascii"),
        "crc32": crc(data),
        "pushed": pushed,
        "on_watch": bool(pushed and pushed.get("crc32") == crc(data)),
    }
