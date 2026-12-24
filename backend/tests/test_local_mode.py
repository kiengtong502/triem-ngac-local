from datetime import datetime
import sqlite3

import pytest
from sqlalchemy import select

from app.auth.models import User
from app.auth.service import LOCAL_USER_DISPLAY_NAME, LOCAL_USER_EMAIL, get_or_create_local_user
from app.config import Settings, get_settings


@pytest.fixture
def local_client(raw_client, monkeypatch):
    monkeypatch.setenv("AUTH_MODE", "local")
    get_settings.cache_clear()
    try:
        yield raw_client
    finally:
        monkeypatch.setenv("AUTH_MODE", "multi_user")
        get_settings.cache_clear()


def test_default_auth_mode_is_local(monkeypatch):
    monkeypatch.delenv("AUTH_MODE", raising=False)
    settings = Settings(
        database_url="sqlite:///data/triem_ngac_test.db",
        session_secret="private-random-secret-value-at-least-32-chars",
    )
    assert settings.auth_mode == "local"


def test_local_mode_auto_user_banks_logout_storage_and_backup(local_client, tmp_path):
    # No cookies required for /me
    me1 = local_client.get("/api/v1/auth/me")
    assert me1.status_code == 200, me1.text
    user_data = me1.json()
    assert user_data["email"] == LOCAL_USER_EMAIL
    assert user_data["display_name"] == LOCAL_USER_DISPLAY_NAME

    # Idempotent across repeated calls
    me2 = local_client.get("/api/v1/auth/me")
    assert me2.status_code == 200
    assert me2.json()["id"] == user_data["id"]

    # List, create and update bank without cookie
    assert local_client.get("/api/v1/banks").status_code == 200
    assert local_client.get("/api/v1/banks").json() == []

    created = local_client.post("/api/v1/banks", json={"title": "Đề ôn cục bộ"})
    assert created.status_code == 200, created.text
    bank_id = created.json()["id"]
    revision = created.json()["revision"]

    updated = local_client.patch(
        f"/api/v1/banks/{bank_id}",
        json={"title": "Đề ôn cục bộ 2026", "revision": revision},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["title"] == "Đề ôn cục bộ 2026"

    banks = local_client.get("/api/v1/banks").json()
    assert len(banks) == 1
    assert banks[0]["id"] == bank_id
    assert banks[0]["title"] == "Đề ôn cục bộ 2026"

    # Logout is safe (204) and local user remains immediately usable
    logout = local_client.post("/api/v1/auth/logout")
    assert logout.status_code == 204
    me_after = local_client.get("/api/v1/auth/me")
    assert me_after.status_code == 200
    assert me_after.json()["id"] == user_data["id"]

    # Storage status endpoint
    storage_resp = local_client.get("/api/v1/system/storage")
    assert storage_resp.status_code == 200, storage_resp.text
    storage = storage_resp.json()
    assert storage["status"] == "ok"
    assert storage["auth_mode"] == "local"
    assert storage["database_dialect"] == "sqlite"
    assert storage["database_file_name"] == "triem_ngac_test.db"
    assert "/" not in storage["database_file_name"]
    assert "\\" not in storage["database_file_name"]
    assert storage["database_size_bytes"] > 0
    assert storage["banks_count"] == 1
    assert storage["questions_count"] == 0
    assert storage["exams_count"] == 0
    assert storage["attempts_count"] == 0

    # Backup endpoint returns valid SQLite DB with newly created data
    backup_resp = local_client.get("/api/v1/system/backup")
    assert backup_resp.status_code == 200, backup_resp.text
    assert backup_resp.headers["content-type"].startswith("application/octet-stream")
    today = datetime.now().strftime("%Y-%m-%d")
    disposition = backup_resp.headers.get("content-disposition", "")
    assert "attachment" in disposition.lower()
    assert f"triem-ngac-backup-{today}.db" in disposition

    backup_file = tmp_path / "downloaded_backup.db"
    backup_file.write_bytes(backup_resp.content)

    conn = sqlite3.connect(str(backup_file))
    try:
        assert conn.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        assert conn.execute("SELECT 1").fetchone()[0] == 1
        rows = conn.execute("SELECT title FROM banks").fetchall()
        assert rows == [("Đề ôn cục bộ 2026",)]
    finally:
        conn.close()


def test_get_or_create_local_user_recovers_from_integrity_race(session, monkeypatch):
    # Pre-create the local user directly in DB
    existing = get_or_create_local_user(session)
    assert existing.email == LOCAL_USER_EMAIL

    # Simulate initial lookup missing (race condition) followed by UNIQUE IntegrityError
    real_scalar = session.scalar
    calls = {"count": 0}

    def racing_scalar(stmt, *args, **kwargs):
        calls["count"] += 1
        if calls["count"] == 1:
            return None
        return real_scalar(stmt, *args, **kwargs)

    monkeypatch.setattr(session, "scalar", racing_scalar)
    recovered = get_or_create_local_user(session)
    assert recovered.id == existing.id
    assert recovered.email == LOCAL_USER_EMAIL

    # Ensure only one local user row exists
    all_local = session.scalars(select(User).where(User.email == LOCAL_USER_EMAIL)).all()
    assert len(all_local) == 1


def test_backup_returns_501_for_non_sqlite(local_client, monkeypatch):
    monkeypatch.setattr("app.system.routes.is_sqlite_session", lambda _session: False)
    response = local_client.get("/api/v1/system/backup")
    assert response.status_code == 501
    assert response.json()["code"] == "backup_unsupported"
