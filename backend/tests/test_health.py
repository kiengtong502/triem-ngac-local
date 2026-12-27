from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from app.config import get_settings


def test_health_uses_sqlite(session, client):
    assert session.bind.dialect.name == "sqlite"
    assert session.execute(text("PRAGMA foreign_keys")).scalar() == 1
    assert session.execute(text("PRAGMA journal_mode")).scalar().lower() == "wal"
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok", "auto_shutdown": False}


def test_health_database_unavailable(session, client, monkeypatch):
    secret = get_settings().database_url.get_secret_value()

    def unavailable(*args, **kwargs):
        raise OperationalError("SELECT 1", {}, Exception(secret))

    monkeypatch.setattr(session, "execute", unavailable)
    response = client.get("/api/v1/health")
    assert response.status_code == 503
    assert response.json() == {
        "code": "database_unavailable",
        "message": "Không thể kết nối cơ sở dữ liệu. Vui lòng thử lại.",
        "details": None,
    }
    assert secret not in response.text
    if session.bind.engine.url.password:
        assert session.bind.engine.url.password not in response.text
    if session.bind.engine.url.host:
        assert session.bind.engine.url.host not in response.text


def test_rejects_nonlocal_host(client):
    assert client.get("/api/v1/health", headers={"host": "outside.example"}).status_code == 400
