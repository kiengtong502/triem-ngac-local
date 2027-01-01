import asyncio
from datetime import datetime
import os
from pathlib import Path
import sqlite3
import tempfile
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.background import BackgroundTask

from app.attempts.models import Attempt
from app.auth.dependencies import CurrentUser
from app.config import get_settings
from app.db import get_session, is_sqlite_session
from app.exams.models import Exam
from app.library.models import Bank, Question
from app.library.service import fail
from app.system.runtime import RuntimeSessionMonitor
from app.system.update_check import UpdateCheckResponse, check_for_update

router = APIRouter(prefix="/api/v1/system")
DB = Annotated[Session, Depends(get_session)]


class StorageStatusResponse(BaseModel):
    auth_mode: Literal["local", "multi_user"]
    database_dialect: str
    database_file_name: str | None
    database_size_bytes: int
    banks_count: int
    questions_count: int
    exams_count: int
    attempts_count: int
    status: Literal["ok"] = "ok"


def _sqlite_db_path(session: Session) -> Path | None:
    if not is_sqlite_session(session):
        return None
    bind = session.get_bind()
    url = getattr(bind, "engine", bind).url
    if not url.database or url.database == ":memory:":
        return None
    return Path(url.database).resolve()


def _sqlite_storage_size(db_path: Path | None) -> int:
    if db_path is None:
        return 0
    total = 0
    for candidate in (db_path, Path(f"{db_path}-wal")):
        try:
            if candidate.is_file():
                total += candidate.stat().st_size
        except OSError:
            continue
    return total


def _cleanup_temp_file(path: Path) -> None:
    for candidate in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
        try:
            candidate.unlink(missing_ok=True)
        except OSError:
            continue


@router.get("/storage", response_model=StorageStatusResponse)
def storage_status(session: DB) -> StorageStatusResponse:
    bind = session.get_bind()
    dialect = bind.dialect.name
    db_path = _sqlite_db_path(session)
    return StorageStatusResponse(
        auth_mode=get_settings().auth_mode,
        database_dialect=dialect,
        database_file_name=db_path.name if db_path is not None else None,
        database_size_bytes=_sqlite_storage_size(db_path),
        banks_count=int(session.scalar(select(func.count()).select_from(Bank)) or 0),
        questions_count=int(session.scalar(select(func.count()).select_from(Question)) or 0),
        exams_count=int(session.scalar(select(func.count()).select_from(Exam)) or 0),
        attempts_count=int(session.scalar(select(func.count()).select_from(Attempt)) or 0),
        status="ok",
    )


@router.get("/backup")
def download_backup(_user: CurrentUser, session: DB) -> FileResponse:
    if not is_sqlite_session(session):
        fail(501, "backup_unsupported", "Sao lưu trực tiếp chỉ hỗ trợ cơ sở dữ liệu SQLite.")
    db_path = _sqlite_db_path(session)
    if db_path is None or not db_path.is_file():
        fail(400, "backup_unavailable", "Không tìm thấy tệp cơ sở dữ liệu SQLite để sao lưu.")

    fd, tmp_name = tempfile.mkstemp(prefix="triem-ngac-backup-", suffix=".db")
    os.close(fd)
    tmp_path = Path(tmp_name)
    try:
        src_conn = sqlite3.connect(str(db_path), timeout=15)
        try:
            dst_conn = sqlite3.connect(str(tmp_path), timeout=15)
            try:
                src_conn.backup(dst_conn)
            finally:
                dst_conn.close()
        finally:
            src_conn.close()
    except Exception:
        _cleanup_temp_file(tmp_path)
        raise

    today = datetime.now().strftime("%Y-%m-%d")
    return FileResponse(
        path=tmp_path,
        filename=f"triem-ngac-backup-{today}.db",
        media_type="application/octet-stream",
        background=BackgroundTask(_cleanup_temp_file, tmp_path),
    )


@router.get("/session")
async def runtime_session(request: Request):
    if get_settings().auto_shutdown_seconds <= 0:
        return Response(status_code=204)

    monitor: RuntimeSessionMonitor | None = getattr(request.app.state, "runtime_monitor", None)
    if monitor is None:
        return Response(status_code=204)

    async def event_stream():
        monitor.client_connected()
        try:
            yield ": connected\n\n"
            elapsed = 0
            while not monitor.shutdown_event.is_set():
                if await request.is_disconnected():
                    break
                try:
                    await asyncio.wait_for(monitor.shutdown_event.wait(), timeout=1.0)
                    break
                except TimeoutError:
                    elapsed += 1
                    if elapsed >= 10:
                        elapsed = 0
                        yield ": ping\n\n"
        except asyncio.CancelledError:
            raise
        finally:
            monitor.client_disconnected()

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/update-check", response_model=UpdateCheckResponse)
def update_check(force: bool = False) -> UpdateCheckResponse:
    return check_for_update(force=force)
