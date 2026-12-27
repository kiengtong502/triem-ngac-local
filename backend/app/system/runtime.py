import asyncio
from collections.abc import Callable
import time

from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db import get_engine
from app.imports.models import ImportJob

ACTIVE_IMPORT_STATES = ("queued", "running")


def has_active_import_jobs(session: Session | None = None) -> bool:
    """Return True if any ImportJob is currently queued or running."""
    try:
        if session is not None:
            active_id = session.scalar(
                select(ImportJob.id).where(ImportJob.state.in_(ACTIVE_IMPORT_STATES)).limit(1)
            )
            return active_id is not None
        with Session(get_engine()) as db_session:
            active_id = db_session.scalar(
                select(ImportJob.id).where(ImportJob.state.in_(ACTIVE_IMPORT_STATES)).limit(1)
            )
            return active_id is not None
    except SQLAlchemyError:
        return False


class RuntimeSessionMonitor:
    """Track active browser SSE tabs and trigger auto-shutdown when idle."""

    def __init__(
        self,
        *,
        auto_shutdown_seconds: float,
        startup_grace_seconds: float = 45.0,
        shutdown_callback: Callable[[], None] | None = None,
        has_active_jobs: Callable[[], bool] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.auto_shutdown_seconds = float(auto_shutdown_seconds)
        self.startup_grace_seconds = float(startup_grace_seconds)
        self.shutdown_callback = shutdown_callback
        self._has_active_jobs = has_active_jobs or has_active_import_jobs
        self._clock = clock

        now = self._clock()
        self.active_clients: int = 0
        self.ever_connected: bool = False
        self.started_at: float = now
        self.last_empty_at: float = now
        self.shutdown_event = asyncio.Event()
        self.shutdown_triggered: bool = False

    def client_connected(self) -> None:
        self.active_clients += 1
        self.ever_connected = True

    def client_disconnected(self) -> None:
        self.active_clients = max(0, self.active_clients - 1)
        if self.active_clients == 0:
            self.last_empty_at = self._clock()

    def should_shutdown(self, now: float | None = None) -> bool:
        if self.auto_shutdown_seconds <= 0:
            return False
        if self.active_clients > 0:
            return False
        current = self._clock() if now is None else now
        if not self.ever_connected:
            if current - self.started_at < self.startup_grace_seconds:
                return False
        else:
            if current - self.last_empty_at < self.auto_shutdown_seconds:
                return False
        if self._has_active_jobs():
            return False
        return True

    def trigger_shutdown(self) -> None:
        if self.shutdown_triggered:
            return
        self.shutdown_triggered = True
        self.shutdown_event.set()
        if self.shutdown_callback is not None:
            self.shutdown_callback()

    async def run_watchdog(self, poll_interval: float = 1.0) -> None:
        while not self.shutdown_event.is_set():
            try:
                await asyncio.wait_for(self.shutdown_event.wait(), timeout=poll_interval)
                break
            except TimeoutError:
                pass
            if self.should_shutdown():
                self.trigger_shutdown()
                break
