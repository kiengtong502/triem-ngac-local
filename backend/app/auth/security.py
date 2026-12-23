import hashlib
import hmac
import secrets
from uuid import UUID

from app.config import get_settings

SESSION_COOKIE = 'triem_ngac_session'
TAKER_COOKIE = 'triem_ngac_taker'


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1)
    return f'scrypt${salt.hex()}${digest.hex()}'


def verify_password(password: str, stored: str) -> bool:
    try:
        algorithm, salt, expected = stored.split('$')
        if algorithm != 'scrypt' or len(salt) != 32 or len(expected) != 128:
            return False
        actual = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=16384, r=8, p=1)
        return hmac.compare_digest(actual, bytes.fromhex(expected))
    except (ValueError, TypeError):
        return False


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def sign_taker_cookie(taker_id: str) -> str:
    signature = hmac.new(get_settings().session_secret.get_secret_value().encode(),
                         taker_id.encode(), hashlib.sha256).hexdigest()
    return f'{taker_id}.{signature}'


def verify_taker_cookie(value: str) -> str | None:
    try:
        taker_id, signature = value.split('.')
        if str(UUID(taker_id)) != taker_id:
            return None
        if hmac.compare_digest(sign_taker_cookie(taker_id), value):
            return taker_id
    except (ValueError, TypeError):
        pass
    return None


def invalid_origin(request) -> bool:
    return (request.method in {'POST', 'PUT', 'PATCH', 'DELETE'}
            and request.headers.get('origin') is not None
            and request.headers['origin'] not in get_settings().allowed_origins)
