"""The SPA fallback: every page URL is index.html, every API miss is JSON.

`main.py` used to list each page by hand, so a page added to the React router
404'd on a hard refresh until someone remembered the second list. These tests
pin the replacement: any non-API path serves the app shell, and the things
that must not be swallowed by it (API misses, missing assets, real routes
registered earlier) are not.
"""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.main import app as real_app
from app.main import mount_frontend


@pytest.fixture()
def client(tmp_path):
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<!doctype html><title>helf shell</title>")
    (dist / "assets" / "app.js").write_text("console.log('app')")
    (dist / "favicon.svg").write_text("<svg/>")
    (dist / "sw.js").write_text("// sw")

    app = FastAPI()

    @app.get("/api/ping")
    def ping():
        return {"ok": True}

    mount_frontend(app, dist)
    return TestClient(app)


@pytest.mark.parametrize(
    "path",
    [
        "/",
        "/library",
        "/library/movements",
        "/library/programs/builtin/wendler_531",
        "/progress/exercises/Bench%20Press",
        "/settings",
        "/watch",
        "/body-composition",
        "/some/page/nobody/registered",
    ],
)
def test_any_page_path_serves_the_app_shell(client, path):
    response = client.get(path)
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert "helf shell" in response.text


def test_api_routes_still_answer(client):
    assert client.get("/api/ping").json() == {"ok": True}


@pytest.mark.parametrize("path", ["/api/nope", "/api/nope/deeper", "/api"])
def test_unknown_api_path_is_a_json_404(client, path):
    response = client.get(path)
    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    assert response.json() == {"detail": "Not Found"}


def test_unknown_api_path_is_a_json_404_on_the_real_app():
    # With or without a frontend build on disk.
    response = TestClient(real_app).get("/api/definitely-not-a-route")
    assert response.status_code == 404
    assert response.json() == {"detail": "Not Found"}


def test_explicit_static_handlers_win_over_the_fallback(client):
    assert client.get("/sw.js").text == "// sw"
    assert client.get("/assets/app.js").text == "console.log('app')"
    # A real file at the root of the build is served as itself.
    assert client.get("/favicon.svg").text == "<svg/>"


def test_missing_asset_is_a_404_not_the_app_shell(client):
    # HTML where a script was expected is a syntax error with no clue why.
    assert client.get("/assets/gone.js").status_code == 404
    assert client.get("/missing.map").status_code == 404
    assert client.get("/missing.png").status_code == 404


def test_path_traversal_does_not_leave_the_build(client, tmp_path):
    (tmp_path / "secret.txt").write_text("secret")
    response = client.get("/..%2fsecret.txt")
    assert "secret" not in response.text
