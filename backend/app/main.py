"""Main FastAPI application."""

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api import (
    android_app,
    bloodwork,
    body_comp,
    exercises,
    food,
    library,
    mobility,
    notes,
    presets,
    programs,
    progression,
    stacks,
    upcoming,
    watch,
    watch_app,
    workouts,
)
from app.compression import TextGZipMiddleware
from app.config import settings
from app.database import close_db, init_db
from app.services.mqtt_service import MQTTService

logger = logging.getLogger(__name__)

# Global MQTT service instance. None whenever ingest is disabled, which since
# plan 0015 is the default.
mqtt_service: MQTTService | None = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Lifecycle manager for startup and shutdown."""
    global mqtt_service

    # Startup
    init_db()

    # Retired by plan 0015, kept as the fallback for scales the browser cannot
    # read. `MQTT_ENABLED=true` brings it back; see `config.py`.
    if settings.mqtt_enabled:
        mqtt_service = MQTTService(
            broker_host=settings.mqtt_broker_host,
            broker_port=settings.mqtt_broker_port,
        )
        mqtt_service.start()
    else:
        logger.info(
            "MQTT ingest disabled (MQTT_ENABLED unset). The scale is read over "
            "Web Bluetooth from the browser — plan 0015."
        )

    yield

    # Shutdown
    if mqtt_service:
        mqtt_service.stop()
    close_db()


# Create FastAPI app
app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    lifespan=lifespan,
)

app.add_middleware(TextGZipMiddleware)

# CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include routers
app.include_router(workouts.router, prefix="/api/workouts", tags=["workouts"])
app.include_router(exercises.router, prefix="/api/exercises", tags=["exercises"])
app.include_router(progression.router, prefix="/api/progression", tags=["progression"])
app.include_router(upcoming.router, prefix="/api/upcoming", tags=["upcoming"])
app.include_router(mobility.router, prefix="/api/mobility", tags=["mobility"])
app.include_router(body_comp.router, prefix="/api/body-composition", tags=["body-composition"])
app.include_router(bloodwork.router, prefix="/api/bloodwork", tags=["bloodwork"])
app.include_router(food.router, prefix="/api/food", tags=["food"])
app.include_router(notes.router, prefix="/api/notes", tags=["notes"])
app.include_router(stacks.router, prefix="/api/stacks", tags=["stacks"])
app.include_router(presets.router, prefix="/api/presets", tags=["presets"])
app.include_router(programs.router, prefix="/api/programs", tags=["programs"])
app.include_router(library.router, prefix="/api/library", tags=["library"])
app.include_router(watch.router, prefix="/api/watch", tags=["watch"])
app.include_router(android_app.router, prefix="/api/app", tags=["android-app"])
# Not under /api/: see android_app.py. Registered here, ahead of the static
# routes below, so no SPA route can answer it.
app.include_router(android_app.download_router, prefix="/download", tags=["android-app"])
app.include_router(watch_app.router, prefix="/api/app", tags=["watch-app"])
app.include_router(watch_app.download_router, prefix="/download", tags=["watch-app"])


@app.get("/api/health")
def health_check():
    """Health check endpoint."""
    return {
        "status": "healthy",
        "version": settings.app_version,
    }


@app.get("/api/mqtt/status")
def mqtt_status():
    """Get MQTT connection status.

    Reports `enabled` separately from `connected` so a deliberately retired
    ingest path cannot be mistaken for a broken one — "not connected" was the
    same answer for both, and that is the reading you get at 2am.
    """
    if mqtt_service:
        return {"enabled": True, **mqtt_service.get_status()}
    return {
        "enabled": False,
        "connected": False,
        "broker": None,
        "detail": (
            "MQTT ingest is retired (plan 0015); the scale is read over Web "
            "Bluetooth. Set MQTT_ENABLED=true to use it for another scale."
        ),
    }


@app.post("/api/mqtt/reconnect")
def mqtt_reconnect():
    """Trigger MQTT reconnection."""
    global mqtt_service

    if mqtt_service:
        mqtt_service.stop()
        mqtt_service.start()
        return {"message": "MQTT reconnection triggered"}

    raise HTTPException(
        status_code=409,
        detail=(
            "MQTT ingest is disabled. Set MQTT_ENABLED=true and restart to "
            "use it as a fallback for a scale the browser cannot read."
        ),
    )


def mount_frontend(app: FastAPI, static_dir: Path) -> None:
    """Serve the built React app from `static_dir`.

    Registered last, because the SPA fallback below matches every path and
    anything added after it would never be reached. The routers above
    (`/api/...`, `/download/...`) and FastAPI's own `/docs` and `/openapi.json`
    are matched first.
    """
    index = static_dir / "index.html"

    # Mount static files for assets
    app.mount("/assets", StaticFiles(directory=str(static_dir / "assets")), name="assets")

    # Serve static files (manifest, service worker, icons)
    @app.get("/manifest.webmanifest")
    async def manifest():
        return FileResponse(static_dir / "manifest.webmanifest", media_type="application/manifest+json")

    @app.get("/sw.js")
    async def service_worker():
        return FileResponse(static_dir / "sw.js", media_type="application/javascript")

    @app.get("/workbox-{filename:path}")
    async def workbox(filename: str):
        return FileResponse(static_dir / f"workbox-{filename}", media_type="application/javascript")

    @app.get("/{filename}.png")
    async def icons(filename: str):
        file_path = static_dir / f"{filename}.png"
        if not file_path.is_file():
            raise HTTPException(status_code=404, detail="Not Found")
        return FileResponse(file_path, media_type="image/png")

    # Root route serves index.html
    @app.get("/")
    async def root():
        return FileResponse(index, media_type="text/html")

    # Every other page is a React Router route, and the client decides what
    # exists. This used to be a list of paths, one per page, which went stale
    # the moment a page was added: a hard refresh (or a bookmark, or an
    # installed app resuming) on /exercises, then /library and /watch, fell
    # through to the 404 handler. Unknown pages now get index.html and the
    # app's own not-found handling.
    @app.get("/{full_path:path}", include_in_schema=False)
    async def spa_fallback(full_path: str):
        # An unknown API path is a client bug and must say so as JSON, not
        # arrive as an HTML page that a parser chokes on.
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")

        # A real file at the root of the build (favicon.svg and the like).
        root_dir = static_dir.resolve()
        candidate = (static_dir / full_path).resolve()
        if candidate.is_relative_to(root_dir) and candidate.is_file():
            return FileResponse(candidate)

        # A missing asset (something.js, something.map) is a 404, not a page:
        # answering it with HTML turns a stale reference into a baffling
        # syntax error.
        if Path(full_path).suffix:
            raise HTTPException(status_code=404, detail="Not Found")

        return FileResponse(index, media_type="text/html")


# Serve static files (React app) if they exist
# In development, look for frontend build in ../frontend/dist
# In production (Docker), look in /app/static
static_dir = Path("/app/static")
if not static_dir.exists():
    static_dir = Path(__file__).parent.parent.parent / "frontend" / "dist"

if static_dir.exists() and static_dir.is_dir():
    mount_frontend(app, static_dir)
else:
    @app.get("/")
    def root():
        """Root endpoint when frontend is not available."""
        return {
            "message": "Helf API",
            "version": settings.app_version,
            "docs": "/docs",
        }
