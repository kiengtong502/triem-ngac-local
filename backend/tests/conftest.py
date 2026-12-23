import os
from pathlib import Path
from uuid import uuid4

import pytest
from dotenv import load_dotenv
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session
from alembic import command
from alembic.config import Config
from sqlalchemy import text

load_dotenv(Path(__file__).resolve().parents[2] / ".env")
load_dotenv(Path(__file__).resolve().parents[1] / ".env")
os.environ.setdefault('SESSION_SECRET', 'test-only-session-secret-not-for-production')


@pytest.fixture(scope='session')
def test_engine(request):
    url = make_url(os.environ["TEST_DATABASE_URL"])
    if not url.database or not url.database.endswith("_test"):
        raise ValueError("Test database name must end with _test")
    if url.drivername != "postgresql+psycopg":
        raise ValueError("Integration tests require PostgreSQL with psycopg")
    if url.database == 'triem_ngac_images_preview_test':
        raise ValueError('Acceptance preview data must never be used by test suites')
    if any(Path(str(item.path)).name.startswith('test_import_image_') for item in request.session.items):
        if url.database != 'triem_ngac_document_images_test':
            raise ValueError('Document image integration tests require triem_ngac_document_images_test')
        data_dir = Path(os.environ.get('DATA_DIR', '')).resolve()
        evidence_root = Path(__file__).resolve().parents[2] / 'tmp' / 'document-images'
        if not data_dir.is_relative_to(evidence_root.resolve()):
            raise ValueError('Document image tests require a dedicated DATA_DIR under worktree/tmp/document-images')
    engine = create_engine(url, connect_args={"connect_timeout": 3})
    from app.config import get_settings
    previous = os.environ.get('DATABASE_URL')
    os.environ['DATABASE_URL'] = url.render_as_string(hide_password=False)
    get_settings.cache_clear()
    try:
        config = Config(str(Path(__file__).resolve().parents[1] / 'alembic.ini'))
        config.set_main_option('path_separator', 'os')
        command.upgrade(config, 'head')
        yield engine
    finally:
        if previous is None:
            os.environ.pop('DATABASE_URL', None)
        else:
            os.environ['DATABASE_URL'] = previous
        get_settings.cache_clear()
        engine.dispose()


@pytest.fixture
def session(test_engine):
    # Real commits let another connection verify durability. Only the guarded _test DB is cleared.
    def clear():
        with test_engine.begin() as connection:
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
