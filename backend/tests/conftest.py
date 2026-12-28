import os
from pathlib import Path
from uuid import uuid4

import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from alembic import command
from alembic.config import Config
from sqlalchemy import text

load_dotenv(Path(__file__).resolve().parents[2] / ".env")
load_dotenv(Path(__file__).resolve().parents[1] / ".env")
os.environ.setdefault('SESSION_SECRET', 'test-only-session-secret-not-for-production')
os.environ['AUTH_MODE'] = 'multi_user'
os.environ['ALLOWED_ORIGINS'] = 'http://127.0.0.1:4306,http://localhost:4306,http://127.0.0.1:5173,http://localhost:5173'

PROTECTED_POSTGRES_DBS = frozenset({
    'triem_ngac_dev',
    'triem_ngac_document_images_acceptance_test',
    'triem_ngac_document_images_test',
    'triem_ngac_images_preview_test',
})


@pytest.fixture(scope='session')
def test_engine(tmp_path_factory):
    from app.config import get_settings
    from app.db import build_engine, get_engine, is_sqlite_url

    configured = os.environ.get("TEST_DATABASE_URL", "").strip()
    if configured:
        url = make_url(configured)
        if not is_sqlite_url(url):
            if not url.database or not url.database.endswith("_test"):
                raise ValueError("Test database name must end with _test")
            if url.database in PROTECTED_POSTGRES_DBS:
                raise ValueError(f"Protected PostgreSQL database {url.database!r} must not be used by test suites")
            if url.drivername != "postgresql+psycopg":
                raise ValueError("PostgreSQL tests require postgresql+psycopg")
    else:
        db_file = tmp_path_factory.mktemp("sqlite_db") / "triem_ngac_test.db"
        url = make_url(f"sqlite:///{db_file.as_posix()}")

    engine = build_engine(url)
    previous = os.environ.get('DATABASE_URL')
    os.environ['DATABASE_URL'] = url.render_as_string(hide_password=False)
    get_settings.cache_clear()
    if get_engine.cache_info().currsize:
        get_engine().dispose()
        get_engine.cache_clear()
    try:
        config = Config(str(Path(__file__).resolve().parents[1] / 'alembic.ini'))
        config.set_main_option('path_separator', 'os')
        command.upgrade(config, 'head')
        yield engine
    finally:
        if get_engine.cache_info().currsize:
            get_engine().dispose()
            get_engine.cache_clear()
        if previous is None:
            os.environ.pop('DATABASE_URL', None)
        else:
            os.environ['DATABASE_URL'] = previous
        get_settings.cache_clear()
        engine.dispose()


@pytest.fixture
def session(test_engine):
    from app.db import metadata

    # Real commits let another connection verify durability. Only the isolated test DB is cleared.
    def clear():
        with test_engine.begin() as connection:
            if test_engine.dialect.name == 'sqlite':
                for table in reversed(metadata.sorted_tables):
                    connection.execute(table.delete())
            else:
                connection.execute(text('TRUNCATE choices, questions, chapters, banks, user_sessions, users CASCADE'))
    clear()
    try:
        with Session(test_engine) as db_session:
            yield db_session
    finally:
        clear()


@pytest.fixture
def raw_client(session, monkeypatch):
    from app.db import get_session
    from app.main import create_app

    monkeypatch.setenv("APP_TESTING", "1")
    app = create_app()
    app.dependency_overrides[get_session] = lambda: session
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()


@pytest.fixture
def client(raw_client):
    response = raw_client.post('/api/v1/auth/register', json={
        'email': f'{uuid4()}@example.com', 'display_name': 'Test owner', 'password': 'password123'})
    assert response.status_code == 201, response.text
    return raw_client


@pytest.fixture
def auth_client(client):
    return client


@pytest.fixture
def user_clients(raw_client):
    """Independent cookie jars for user A and B, using the real auth endpoints."""
    clients = []
    try:
        for name in ('A', 'B'):
            independent = TestClient(raw_client.app)
            response = independent.post('/api/v1/auth/register', json={
                'email': f'{uuid4()}@example.com', 'display_name': name, 'password': 'password123'})
            assert response.status_code == 201, response.text
            clients.append(independent)
        yield tuple(clients)
    finally:
        for independent in clients:
            independent.close()
