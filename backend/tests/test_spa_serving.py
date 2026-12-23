from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.db import get_session
from app.main import create_app


def _make_fake_dist(tmp_path: Path) -> Path:
    dist = tmp_path / "dist"
    assets = dist / "assets"
    fonts = dist / "fonts"
    assets.mkdir(parents=True)
    fonts.mkdir(parents=True)
    (dist / "index.html").write_text(
        "<!doctype html><html lang=\"vi\"><head><title>Triếm Ngặc</title></head>"
        "<body><div id=\"root\"></div></body></html>",
        encoding="utf-8",
    )
    (dist / "favicon.svg").write_text("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>", encoding="utf-8")
    (dist / "manifest.webmanifest").write_text('{"name":"Triếm Ngặc"}', encoding="utf-8")
    (assets / "app.js").write_text("console.log('triem-ngac');", encoding="utf-8")
    (fonts / "sample.woff2").write_bytes(b"wOF2")
    return dist


def test_spa_routes_static_assets_and_api_404(session, tmp_path, monkeypatch):
    dist = _make_fake_dist(tmp_path)
    monkeypatch.setenv("APP_TESTING", "1")
    monkeypatch.setenv("FRONTEND_DIST", str(dist))
    app = create_app()
    app.dependency_overrides[get_session] = lambda: session

    with TestClient(app) as client:
        root = client.get("/")
        assert root.status_code == 200
        assert "text/html" in root.headers["content-type"]
        assert "<title>Triếm Ngặc</title>" in root.text

        deep = client.get("/banks")
        assert deep.status_code == 200
        assert "text/html" in deep.headers["content-type"]
        assert "<title>Triếm Ngặc</title>" in deep.text

        nested = client.get("/banks/abc/review")
        assert nested.status_code == 200
        assert "<title>Triếm Ngặc</title>" in nested.text

        favicon = client.get("/favicon.svg")
        assert favicon.status_code == 200
        assert "<svg" in favicon.text

        manifest = client.get("/manifest.webmanifest")
        assert manifest.status_code == 200
        assert "application/manifest+json" in manifest.headers["content-type"]

        asset = client.get("/assets/app.js")
        assert asset.status_code == 200
        assert "triem-ngac" in asset.text

        font = client.get("/fonts/sample.woff2")
        assert font.status_code == 200
        assert font.content == b"wOF2"

        missing_asset = client.get("/assets/khong-ton-tai.js")
        assert missing_asset.status_code == 404
        assert missing_asset.json()["code"] == "not_found"

        health = client.get("/api/v1/health")
        assert health.status_code == 200
        assert health.json() == {"status": "ok", "database": "ok"}

        missing_api = client.get("/api/v1/khong-ton-tai")
        assert missing_api.status_code == 404
        assert missing_api.headers["content-type"].startswith("application/json")
        assert missing_api.json()["code"] == "not_found"

        missing_api_post = client.post("/api/v1/khong-ton-tai")
        assert missing_api_post.status_code == 404
        assert missing_api_post.json()["code"] == "not_found"

        for traversal_url in (
            "/..%2F..%2Fpyproject.toml",
            "/%2e%2e/%2e%2e/pyproject.toml",
            "/assets/..%2F..%2Fpyproject.toml",
        ):
            res = client.get(traversal_url)
            assert res.status_code == 404
            assert "triem-ngac-backend" not in res.text
            assert "requires-python" not in res.text

    app.dependency_overrides.clear()


def test_allowed_origins_parses_comma_separated_and_defaults(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql+psycopg://postgres:postgres@127.0.0.1:5432/triem_ngac_test")
    monkeypatch.setenv("SESSION_SECRET", "a" * 40)
    monkeypatch.delenv("ALLOWED_ORIGINS", raising=False)
    defaults = Settings(_env_file=None)
    assert "http://127.0.0.1:8100" in defaults.allowed_origins
    assert "http://localhost:8100" in defaults.allowed_origins
    assert "http://127.0.0.1:5173" in defaults.allowed_origins
    assert "http://localhost:5173" in defaults.allowed_origins

    monkeypatch.setenv("ALLOWED_ORIGINS", "http://127.0.0.1:8100, http://localhost:8100")
    parsed = Settings(_env_file=None)
    assert parsed.allowed_origins == ["http://127.0.0.1:8100", "http://localhost:8100"]
