"""Bloodwork: import lab CSV exports, list the tests held (plan 0035)."""

import logging

from fastapi import APIRouter, Header, HTTPException, Request

from app.models.bloodwork import BloodworkImportResult, BloodworkTest
from app.services import bloodwork_import
from app.services.bloodwork_import import BloodworkError

logger = logging.getLogger(__name__)

router = APIRouter()

MAX_UPLOAD_BYTES = 20 * 1024 * 1024


@router.post("/import", response_model=BloodworkImportResult)
async def import_bloodwork(
    request: Request,
    x_filename: str = Header("upload.zip", alias="X-Filename"),
):
    """Import a zip of CSV exports, or one CSV, sent as the raw request body.

    The raw body rather than multipart: the app has no multipart parser
    installed and needs none for one file. `X-Filename` is only used in
    messages and to recognise a bare CSV.

    Idempotent: an export carries the whole history every time, so uploading
    it again writes nothing and says so (`files_already_held`, `duplicates`).
    """
    payload = await request.body()
    if not payload:
        raise HTTPException(status_code=400, detail="Empty upload.")
    if len(payload) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Upload larger than 20 MB.")
    try:
        result = bloodwork_import.import_upload(x_filename, payload)
    except BloodworkError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    logger.info(
        "Bloodwork import %s: %s files, %s imported, %s held, %s results, %s conflicts",
        x_filename,
        result["files_found"],
        result["files_imported"],
        result["files_already_held"],
        result["results_written"],
        len(result["conflicts"]),
    )
    return result


@router.get("/", response_model=list[BloodworkTest])
def list_bloodwork():
    """Every test held, newest first, with each result's reported range and status."""
    return bloodwork_import.list_tests()
