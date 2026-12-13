"""Gzip for what is text: API answers and the app's own code."""

from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

_TEXT_SUFFIXES = (".js", ".css", ".svg", ".webmanifest", ".html")


def is_compressible(path: str) -> bool:
    """Whether a path answers with text.

    The APK and the watch apps under `/download` are zips already, as are PNG
    and WOFF2: gzipping them spends CPU to save nothing, and drops the
    Content-Length a download's progress bar is drawn from.
    """
    if path.startswith("/download/"):
        return False
    last = path.rsplit("/", 1)[-1]
    return path.startswith("/api/") or "." not in last or last.endswith(_TEXT_SUFFIXES)


class TextGZipMiddleware:
    """Starlette's gzip, on the paths `is_compressible` names.

    Level 5 rather than the default 9: on these payloads it is within a few
    percent of the size for a fraction of the time, and the app compresses on
    the event loop.
    """

    def __init__(self, app: ASGIApp, minimum_size: int = 1000) -> None:
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=minimum_size, compresslevel=5)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and is_compressible(scope["path"]):
            await self.gzip(scope, receive, send)
        else:
            await self.app(scope, receive, send)
