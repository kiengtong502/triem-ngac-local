import asyncio
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from app.config import get_settings
from app.db import get_session
from app.imports.models import ImportJob, SourceDocument
from app.main import create_app
from app.system.runtime import RuntimeSessionMonitor, has_active_import_jobs


def test_session_disabled_returns_204_and_health_auto_shutdown_false(raw_client):
    health = raw_client.get("/api/v1/health")
    assert health.status_code == 200
    assert health.json() == {"status": "ok", "database": "ok", "auto_shutdown": False}

    session_res = raw_client.get("/api/v1/system/session")
    assert session_res.status_code == 204


def test_health_reports_auto_shutdown_true_when_enabled(session, monkeypatch):
    monkeypatch.setenv("APP_TESTING", "1")
    monkeypatch.setenv("AUTO_SHUTDOWN_SECONDS", "12")
    monkeypatch.setenv("AUTO_SHUTDOWN_STARTUP_GRACE_SECONDS", "45")
    get_settings.cache_clear()
    try:
        app = create_app()
        app.dependency_overrides[get_session] = lambda: session
        app.state.request_shutdown = lambda: None
        with TestClient(app) as client:
            health = client.get("/api/v1/health")
            assert health.status_code == 200
            assert health.json() == {"status": "ok", "database": "ok", "auto_shutdown": True}
    finally:
        get_settings.cache_clear()


def test_watchdog_never_shuts_down_while_clients_connected():
    now = 100.0
    monitor = RuntimeSessionMonitor(
        auto_shutdown_seconds=12.0,
        startup_grace_seconds=45.0,
        has_active_jobs=lambda: False,
        clock=lambda: now,
    )
    monitor.client_connected()
    assert monitor.active_clients == 1
    assert monitor.ever_connected is True
    assert monitor.should_shutdown(now=1000.0) is False


def test_watchdog_shuts_down_after_startup_grace_when_no_client_ever_connected():
    now = 50.0
    monitor = RuntimeSessionMonitor(
        auto_shutdown_seconds=12.0,
        startup_grace_seconds=45.0,
        has_active_jobs=lambda: False,
        clock=lambda: now,
    )
    assert monitor.ever_connected is False
    assert monitor.should_shutdown(now=94.9) is False
    assert monitor.should_shutdown(now=95.0) is True


def test_watchdog_defers_shutdown_while_import_job_queued_or_running(client, session):
    bank_res = client.post("/api/v1/banks", json={"title": "Test Bank"})
    assert bank_res.status_code == 200, bank_res.text
    bank_id = UUID(bank_res.json()["id"])
    doc = SourceDocument(
        id=uuid4(),
        bank_id=bank_id,
        filename="sample.pdf",
        kind="pdf",
        role="questions",
        storage_relpath="uploads/sample.pdf",
        sha256="a" * 64,
        size_bytes=128,
    )
    session.add(doc)
    session.flush()
    job = ImportJob(
        id=uuid4(),
        bank_id=bank_id,
        document_id=doc.id,
        role="questions",
        request_id=f"req-{uuid4()}",
        payload_fingerprint="b" * 64,
        state="queued",
    )
    session.add(job)
    session.commit()

    now = 10.0
    monitor = RuntimeSessionMonitor(
        auto_shutdown_seconds=12.0,
        startup_grace_seconds=45.0,
        has_active_jobs=has_active_import_jobs,
        clock=lambda: now,
    )
    monitor.client_connected()
    monitor.client_disconnected()

    assert has_active_import_jobs() is True
    assert monitor.should_shutdown(now=100.0) is False

    job.state = "running"
    session.commit()
    assert has_active_import_jobs() is True
    assert monitor.should_shutdown(now=100.0) is False

    job.state = "succeeded"
    session.commit()
    assert has_active_import_jobs() is False
    assert monitor.should_shutdown(now=100.0) is True


def test_watchdog_triggers_shutdown_callback_after_idle_timeout():
    triggered = []
    current_time = [100.0]

    monitor = RuntimeSessionMonitor(
        auto_shutdown_seconds=12.0,
        startup_grace_seconds=45.0,
        shutdown_callback=lambda: triggered.append(True),
        has_active_jobs=lambda: False,
        clock=lambda: current_time[0],
    )
    monitor.client_connected()
    current_time[0] = 105.0
    monitor.client_disconnected()

    assert monitor.should_shutdown(now=116.9) is False
    assert monitor.should_shutdown(now=117.0) is True

    async def _run():
        current_time[0] = 117.5
        await asyncio.wait_for(monitor.run_watchdog(poll_interval=0.01), timeout=1.0)

    asyncio.run(_run())
    assert triggered == [True]
    assert monitor.shutdown_triggered is True
    assert monitor.shutdown_event.is_set() is True
