from collections.abc import Iterator
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from uuid import UUID

from sqlalchemy import DateTime, Engine, MetaData, TypeDecorator, Uuid, create_engine, event
from sqlalchemy.engine import URL, make_url
from sqlalchemy.orm import DeclarativeBase, Session

from .config import REPO_ROOT, get_settings

metadata = MetaData()


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


class CoercedUUID(TypeDecorator):
    """Accept both UUID instances and canonical UUID strings across SQLite and PostgreSQL."""

    impl = Uuid
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if isinstance(value, str):
            return UUID(value)
        return value


class UTCDateTime(TypeDecorator):
    """Store UTC timestamps and always return timezone-aware UTC datetimes on SQLite and PostgreSQL."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)

    def process_result_value(self, value: datetime | None, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value.astimezone(timezone.utc)


class Base(DeclarativeBase):
    metadata = metadata
    type_annotation_map = {UUID: CoercedUUID}


def is_sqlite_url(url_value: str | URL) -> bool:
    url = make_url(url_value) if isinstance(url_value, str) else url_value
    return url.drivername in {"sqlite", "sqlite+pysqlite"}


def is_sqlite_session(session: Session) -> bool:
    bind = session.get_bind()
    return bind.dialect.name == "sqlite"


def resolve_database_url(url_value: str | URL) -> URL:
    url = make_url(url_value) if isinstance(url_value, str) else url_value
    if is_sqlite_url(url) and url.database and url.database != ":memory:":
        db_path = Path(url.database)
        resolved = (REPO_ROOT / db_path).resolve() if not db_path.is_absolute() else db_path.resolve()
        return url.set(database=resolved.as_posix())
    return url


def _configure_sqlite_connection(dbapi_connection, _connection_record) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA busy_timeout=5000")
    finally:
        cursor.close()


def build_engine(url_value: str | URL, **kwargs) -> Engine:
    url = resolve_database_url(url_value)
    if is_sqlite_url(url):
        if url.database and url.database != ":memory:":
            Path(url.database).parent.mkdir(parents=True, exist_ok=True)
        connect_args = {"check_same_thread": False, "timeout": 15}
        if "connect_args" in kwargs:
            connect_args.update(kwargs.pop("connect_args"))
        engine = create_engine(url, connect_args=connect_args, **kwargs)
        event.listen(engine, "connect", _configure_sqlite_connection)
        return engine
    kwargs.setdefault("pool_pre_ping", True)
    connect_args = {"connect_timeout": 3}
    if "connect_args" in kwargs:
        connect_args.update(kwargs.pop("connect_args"))
    return create_engine(url, connect_args=connect_args, **kwargs)


def acquire_write_lock(session: Session) -> None:
    """Serialize write transactions on SQLite using BEGIN IMMEDIATE before reading mutable state."""
    if not is_sqlite_session(session):
        return
    conn = session.connection()
    raw = conn.connection.dbapi_connection
    if raw is not None and not raw.in_transaction:
        conn.exec_driver_sql("BEGIN IMMEDIATE")


@lru_cache
def get_engine() -> Engine:
    return build_engine(get_settings().database_url.get_secret_value())


def get_session() -> Iterator[Session]:
    with Session(get_engine()) as session:
        yield session
