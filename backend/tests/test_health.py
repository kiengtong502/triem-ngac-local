import os

from sqlalchemy import text
from sqlalchemy.exc import OperationalError


def test_health_uses_postgres(session, client):
    assert session.bind.dialect.name == "postgresql"
    assert session.execute(text("SHOW server_version")).scalar().startswith("16.")
    response = client.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "ok"}


def test_health_database_unavailable(session, client, monkeypatch):
    secret = os.environ["TEST_DATABASE_URL"]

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
    assert session.bind.engine.url.password not in response.text
    assert session.bind.engine.url.host not in response.text


def test_rejects_nonlocal_host(client):
    assert client.get("/api/v1/health", headers={"host": "outside.example"}).status_code == 400
