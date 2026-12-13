"""Responses are gzipped where that helps, and only there."""

import pytest
from fastapi import FastAPI, Response
from fastapi.testclient import TestClient

from app.compression import TextGZipMiddleware, is_compressible
from app.main import app as real_app

BIG = "squat " * 1000


@pytest.fixture()
def client():
    app = FastAPI()
    app.add_middleware(TextGZipMiddleware)

    @app.get("/api/big")
    def big():
        return {"text": BIG}

    @app.get("/api/small")
    def small():
        return {"ok": True}

    @app.get("/download/helf.apk")
    def apk():
        return Response(BIG, media_type="application/octet-stream")

    return TestClient(app)


def test_a_large_api_answer_is_compressed_and_intact(client):
    r = client.get("/api/big", headers={"Accept-Encoding": "gzip"})
    assert r.headers["content-encoding"] == "gzip"
    assert int(r.headers["content-length"]) < len(BIG) / 10
    assert r.json() == {"text": BIG}


def test_small_answers_and_clients_without_gzip_are_left_alone(client):
    assert "content-encoding" not in client.get("/api/small").headers
    plain = client.get("/api/big", headers={"Accept-Encoding": "identity"})
    assert "content-encoding" not in plain.headers


def test_a_download_keeps_its_length(client):
    r = client.get("/download/helf.apk", headers={"Accept-Encoding": "gzip"})
    assert "content-encoding" not in r.headers
    assert int(r.headers["content-length"]) == len(BIG)


@pytest.mark.parametrize(
    ("path", "expected"),
    [
        ("/api/upcoming/", True),
        ("/assets/index-abc.js", True),
        ("/assets/index-abc.css", True),
        ("/", True),
        ("/progress/body", True),
        ("/pwa-512x512.png", False),
        ("/download/helf.apk", False),
        ("/download/watch/SleepLog/SleepLog.uapp", False),
    ],
)
def test_which_paths_are_text(path, expected):
    assert is_compressible(path) is expected


def test_the_app_uses_it():
    assert TextGZipMiddleware in [m.cls for m in real_app.user_middleware]
