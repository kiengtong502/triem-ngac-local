import asyncio
import os
import signal
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Annotated, Literal

from dotenv import dotenv_values
from fastapi import Depends, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.exceptions import HTTPException

from .config import BACKEND_DIR, REPO_ROOT, get_settings
from .db import get_engine, get_session
from .library.routes import router as library_router
from .library.image_routes import router as image_router
from .imports.routes import router as imports_router
from .imports.image_routes import router as import_images_router
from .exams.routes import router as exams_router
from .attempts.routes import router as attempts_router
from .library.schemas import ErrorResponse
from .auth.routes import router as auth_router
from .auth.security import invalid_origin
from .sharing.routes import router as sharing_router
from .analytics.routes import router as analytics_router
from .system.routes import router as system_router
from .system.runtime import RuntimeSessionMonitor


class HealthResponse(BaseModel):
    status: Literal["ok"]
    database: Literal["ok"]
    auto_shutdown: bool = False


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = get_settings()

    def _request_shutdown() -> None:
        callback = getattr(app.state, "request_shutdown", None)
        if callable(callback):
            callback()
        else:
            os.kill(os.getpid(), signal.SIGTERM)

    monitor = RuntimeSessionMonitor(
        auto_shutdown_seconds=settings.auto_shutdown_seconds,
        startup_grace_seconds=settings.auto_shutdown_startup_grace_seconds,
        shutdown_callback=_request_shutdown,
    )
    app.state.runtime_monitor = monitor
    watchdog_task: asyncio.Task[None] | None = None
    if settings.auto_shutdown_seconds > 0:
        watchdog_task = asyncio.create_task(monitor.run_watchdog())
    try:
        yield
    finally:
        monitor.shutdown_event.set()
        if watchdog_task is not None:
            watchdog_task.cancel()
            with suppress(asyncio.CancelledError):
                await watchdog_task
        if get_engine.cache_info().currsize:
            get_engine().dispose()
            get_engine.cache_clear()


STATIC_ROOT_FILES = frozenset({
    "favicon.svg",
    "icon-192.png",
    "icon-512.png",
    "icon-maskable-512.png",
    "apple-touch-icon.png",
    "manifest.webmanifest",
})


def _resolve_frontend_dist(explicit: Path | str | None = None) -> Path | None:
    raw: Path | str | None = explicit
    if raw is None:
        env_value = os.environ.get("FRONTEND_DIST")
        if env_value is not None:
            raw = env_value.strip()
            if not raw:
                return None
        else:
            for env_path in (REPO_ROOT / ".env", BACKEND_DIR / ".env"):
                if env_path.is_file():
                    file_val = dotenv_values(env_path).get("FRONTEND_DIST")
                    if file_val is not None:
                        raw = file_val.strip()
                        if not raw:
                            return None
                        break
    if raw is None:
        candidate = (REPO_ROOT / "frontend" / "dist").resolve()
    else:
        path_obj = Path(raw)
        candidate = path_obj.resolve() if path_obj.is_absolute() else (REPO_ROOT / path_obj).resolve()
    if candidate.is_dir() and (candidate / "index.html").is_file():
        return candidate
    return None


def _has_traversal_attempt(request: Request) -> bool:
    raw_path = request.scope.get("raw_path")
    if isinstance(raw_path, (bytes, bytearray)):
        lowered = bytes(raw_path).lower()
        for token in (b"..", b"%2e%2e", b"%2e.", b".%2e", b"\\", b"%5c", b"\x00", b"%00"):
            if token in lowered:
                return True
    path = request.url.path
    return ".." in path or "\\" in path or "\x00" in path


def _safe_static_file(dist_root: Path, url_path: str) -> Path | None:
    rel = url_path.lstrip("/")
    if not rel or "\\" in rel or "\x00" in rel:
        return None
    parts = [part for part in rel.split("/") if part]
    if not parts or any(part in {".", ".."} for part in parts):
        return None
    candidate = (dist_root / Path(*parts)).resolve()
    try:
        candidate.relative_to(dist_root)
    except ValueError:
        return None
    if candidate.is_file() and (len(parts) > 1 or parts[0] in STATIC_ROOT_FILES):
        return candidate
    return None


def _file_response(file_path: Path) -> FileResponse:
    if file_path.suffix.lower() == ".webmanifest":
        return FileResponse(file_path, media_type="application/manifest+json")
    return FileResponse(file_path)


def create_app(frontend_dist: Path | str | None = None) -> FastAPI:
    app = FastAPI(title="Triếm Ngặc API", version="0.1.0", lifespan=lifespan)
    hosts = ["localhost", "127.0.0.1"]
    if os.environ.get("APP_TESTING") == "1":
        hosts.append("testserver")
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts)
    @app.middleware('http')
    async def check_origin(request: Request, call_next):
        if invalid_origin(request):
            return JSONResponse(status_code=403, content={'code': 'invalid_origin', 'message': 'Origin not allowed'})
        return await call_next(request)

    app.include_router(auth_router)
    app.include_router(library_router)
    app.include_router(image_router)
    app.include_router(imports_router)
    app.include_router(import_images_router)
    app.include_router(exams_router)
    app.include_router(attempts_router)
    app.include_router(sharing_router)
    app.include_router(analytics_router)
    app.include_router(system_router)

    dist_root = _resolve_frontend_dist(frontend_dist)
    if dist_root is not None:
        assets_dir = dist_root / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")
        fonts_dir = dist_root / "fonts"
        if fonts_dir.is_dir():
            app.mount("/fonts", StaticFiles(directory=str(fonts_dir)), name="frontend-fonts")

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        if (
            dist_root is not None
            and exc.status_code == 404
            and request.method in {"GET", "HEAD"}
        ):
            path = request.url.path
            is_api = path == "/api" or path.startswith("/api/")
            is_missing_bundle = path.startswith("/assets/") or path.startswith("/fonts/")
            if not is_api and not is_missing_bundle and not _has_traversal_attempt(request):
                static_file = _safe_static_file(dist_root, path)
                if static_file is not None:
                    return _file_response(static_file)
                return FileResponse(dist_root / "index.html", media_type="text/html; charset=utf-8")
        detail = exc.detail
        if not isinstance(detail, dict) or 'code' not in detail:
            detail = ErrorResponse(code='not_found' if exc.status_code == 404 else 'http_error', message=str(detail)).model_dump()
        return JSONResponse(status_code=exc.status_code, content=jsonable_encoder(detail))

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        errors = exc.errors()
        if request.url.path.startswith('/api/v1/auth/'):
            # Validation inputs may contain the password or the entire registration body.
            errors = [{key: value for key, value in error.items() if key != 'input'} for error in errors]
        return JSONResponse(status_code=422, content=jsonable_encoder(ErrorResponse(
            code='validation_error', message='Invalid request', details=errors).model_dump()))

    @app.exception_handler(SQLAlchemyError)
    async def database_unavailable(request: Request, exc: SQLAlchemyError):
        return JSONResponse(status_code=503, content=ErrorResponse(
            code="database_unavailable",
            message="Không thể kết nối cơ sở dữ liệu. Vui lòng thử lại.",
        ).model_dump())

    @app.get("/api/v1/health", response_model=HealthResponse,
             responses={503: {"model": ErrorResponse}})
    def health(session: Annotated[Session, Depends(get_session)]) -> HealthResponse:
        session.execute(text("SELECT 1"))
        return HealthResponse(
            status="ok",
            database="ok",
            auto_shutdown=get_settings().auto_shutdown_seconds > 0,
        )

    return app


app = create_app()
