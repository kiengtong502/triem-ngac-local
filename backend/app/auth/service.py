from datetime import datetime, timedelta, timezone
import secrets

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.library.service import fail
from .models import User, UserSession
from .security import hash_password, hash_token, verify_password

LOCAL_USER_EMAIL = 'local@triemngac.local'
LOCAL_USER_DISPLAY_NAME = 'Cục bộ'


def get_or_create_local_user(session: Session) -> User:
    user = session.scalar(select(User).where(User.email == LOCAL_USER_EMAIL))
    if user is not None:
        return user
    user = User(
        email=LOCAL_USER_EMAIL,
        display_name=LOCAL_USER_DISPLAY_NAME,
        password_hash=hash_password(secrets.token_urlsafe(32)),
    )
    try:
        with session.begin_nested():
            session.add(user)
            session.flush()
        session.commit()
        return user
    except IntegrityError:
        existing = session.scalar(select(User).where(User.email == LOCAL_USER_EMAIL))
        if existing is None:
            session.rollback()
            existing = session.scalar(select(User).where(User.email == LOCAL_USER_EMAIL))
        if existing is None:
            raise
        return existing


def create_session(session: Session, user: User) -> str:
    token = secrets.token_urlsafe(32)
    session.add(UserSession(user_id=user.id, token_hash=hash_token(token),
                           expires_at=datetime.now(timezone.utc) + timedelta(days=get_settings().session_ttl_days)))
    session.commit()
    return token


def register_user(session: Session, body) -> tuple[User, str]:
    user = User(email=body.email, display_name=body.display_name, password_hash=hash_password(body.password))
    session.add(user)
    try:
        session.flush()
    except IntegrityError:
        session.rollback()
        fail(409, 'email_exists', 'Email already registered')
    return user, create_session(session, user)


def login_user(session: Session, body) -> tuple[User, str]:
    user = session.scalar(select(User).where(User.email == body.email))
    if user is None or not verify_password(body.password, user.password_hash):
        fail(401, 'invalid_credentials', 'Invalid email or password')
    return user, create_session(session, user)


def get_user_by_session_token(session: Session, token: str | None) -> User | None:
    if not token:
        return None
    return session.scalar(select(User).join(UserSession).where(
        UserSession.token_hash == hash_token(token), UserSession.revoked_at.is_(None),
        UserSession.expires_at > datetime.now(timezone.utc)))


def logout_session(session: Session, token: str | None):
    if token:
        row = session.scalar(select(UserSession).where(UserSession.token_hash == hash_token(token)))
        if row is not None and row.revoked_at is None:
            row.revoked_at = datetime.now(timezone.utc)
            session.commit()
