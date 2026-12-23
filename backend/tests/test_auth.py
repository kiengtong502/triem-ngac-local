import pytest

from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

from fastapi import Request, Response
from sqlalchemy import select


def registration(client, **overrides):
    return client.post('/api/v1/auth/register', json={
        'email': f'{uuid4()}@example.com', 'display_name': 'Owner',
        'password': 'password123', **overrides,
    })


@pytest.mark.parametrize('value', ['', 'replace-with-a-private-random-secret-at-least-32-chars'])
def test_public_session_secret_values_are_rejected(value):
    from pydantic import ValidationError
    from app.config import Settings

    with pytest.raises(ValidationError) as error:
        Settings(database_url='postgresql+psycopg://localhost/triem_ngac_test', session_secret=value)
    assert [item['loc'] for item in error.value.errors()] == [('session_secret',)]


def test_private_generated_session_secret_is_accepted():
    from secrets import token_urlsafe
    from app.config import Settings

    secret = token_urlsafe(32)
    settings = Settings(database_url='postgresql+psycopg://localhost/triem_ngac_test', session_secret=secret)
    assert settings.session_secret.get_secret_value() == secret


def test_live_openapi_uses_approved_api_title(raw_client):
    response = raw_client.get('/openapi.json')
    assert response.status_code == 200
    assert response.json()['info']['title'] == 'Triếm Ngặc API'


def test_register_login_me_and_logout_revokes_session(client, session):
    email = f'{uuid4()}@example.com'
    result = registration(client, email=f'  {email.upper()}  ')
    assert result.status_code == 201
    assert result.json()['email'] == email
    cookie = result.headers['set-cookie'].lower()
    assert 'httponly' in cookie and 'samesite=lax' in cookie and 'path=/' in cookie
    token = client.cookies.get('triem_ngac_session')
    assert registration(client, email=email).status_code == 409
    assert client.get('/api/v1/auth/me').json() == result.json()
    from app.auth.models import UserSession
    from app.auth.security import hash_token
    stored = session.scalar(select(UserSession).where(UserSession.token_hash == hash_token(token)))
    assert stored is not None and stored.token_hash != token
    assert timedelta(days=13) < stored.expires_at - datetime.now(timezone.utc) <= timedelta(days=14)
    assert client.post('/api/v1/auth/logout', json={}).status_code == 204
    session.refresh(stored)
    assert stored.revoked_at is not None
    client.cookies.set('triem_ngac_session', token)
    assert client.get('/api/v1/auth/me').status_code == 401
    assert client.post('/api/v1/auth/login', json={'email': email, 'password': 'wrongpass'}).status_code == 401
    assert client.post('/api/v1/auth/login', json={'email': email.upper(), 'password': 'password123'}).status_code == 200


def test_password_validation_and_never_leaked(client, session):
    assert registration(client, password='short').status_code == 422
    result = registration(client)
    assert result.status_code == 201
    assert 'password' not in result.text
    from app.auth.models import User
    from app.auth.security import verify_password
    user = session.get(User, UUID(result.json()['id']))
    assert user.password_hash != 'password123'
    assert verify_password('password123', user.password_hash)
    assert not verify_password('incorrect', user.password_hash)
    assert not verify_password('password123', '!disabled')
    assert 'password' not in client.get('/api/v1/auth/me').text


def test_csrf_rejects_foreign_origin_on_mutation(client):
    assert registration(client).status_code == 201
    result = client.post('/api/v1/auth/logout', json={}, headers={'Origin': 'https://evil.example'})
    assert result.status_code == 403
    assert result.json()['code'] == 'invalid_origin'
    assert client.get('/api/v1/auth/me').status_code == 200
    assert client.post('/api/v1/auth/logout', json={}, headers={'Origin': 'http://localhost:5173'}).status_code == 204


def test_signed_taker_browser_cookie_tampering_reissues():
    from app.auth.dependencies import get_or_issue_taker_browser_id
    def issue(cookie=''):
        request = Request({'type': 'http', 'headers': [(b'cookie', cookie.encode())]})
        response = Response()
        taker_id = get_or_issue_taker_browser_id(request, response)
        return taker_id, response
    first, response = issue()
    cookie = response.headers['set-cookie'].split(';')[0]
    assert 'HttpOnly' in response.headers['set-cookie']
    assert 'Max-Age=7776000' in response.headers['set-cookie']
    assert issue(cookie)[0] == first
    tampered, response = issue(cookie[:-1] + ('0' if cookie[-1] != '0' else '1'))
    assert tampered != first
    assert 'set-cookie' in response.headers


def test_validation_errors_do_not_echo_password_values(client):
    short = 'secret7'
    response = registration(client, password=short)
    assert response.status_code == 422
    assert short not in response.text
    response = registration(client, email='invalid-email', password='private-password-value')
    assert response.status_code == 422
    assert 'private-password-value' not in response.text


@pytest.fixture
def client(raw_client):
    return raw_client
