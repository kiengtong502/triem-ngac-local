"""Windows desktop launcher for Triếm Ngặc (runs under pythonw.exe without console)."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import logging
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import webbrowser

APP_DIR = Path(__file__).resolve().parent
BACKEND_DIR = APP_DIR / "backend"
FRONTEND_DIST_DIR = APP_DIR / "frontend" / "dist"
USER_DATA_ROOT = Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "TriemNgac"
DATA_DIR = USER_DATA_ROOT / "data"
LOGS_DIR = USER_DATA_ROOT / "logs"
CONFIG_PATH = USER_DATA_ROOT / "config.env"
RUNTIME_PORT_PATH = USER_DATA_ROOT / "runtime_port.txt"
LAUNCHER_LOG_PATH = LOGS_DIR / "launcher.log"
WORKER_LOG_PATH = LOGS_DIR / "worker.log"

MUTEX_NAME = "Local\\TriemNgacDesktopApp"
ERROR_ALREADY_EXISTS = 183
MAX_LOG_BYTES = 2 * 1024 * 1024
DEFAULT_PORT = 8100
FALLBACK_PORT_START = 8101
FALLBACK_PORT_END = 8130
CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)

_DIRECT_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _rotate_log(path: Path, max_bytes: int = MAX_LOG_BYTES) -> None:
    try:
        if path.is_file() and path.stat().st_size > max_bytes:
            backup = path.with_name(f"{path.name}.1")
            if backup.exists():
                backup.unlink(missing_ok=True)
            path.replace(backup)
    except OSError:
        pass


def _setup_logging():
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    _rotate_log(LAUNCHER_LOG_PATH)
    log_fp = open(LAUNCHER_LOG_PATH, "a", encoding="utf-8", buffering=1)
    sys.stdout = log_fp
    sys.stderr = log_fp
    logging.basicConfig(
        level=logging.INFO,
        stream=log_fp,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        force=True,
    )
    return log_fp


def _show_error_dialog(message: str) -> None:
    try:
        ctypes.windll.user32.MessageBoxW(
            0,
            message,
            "Triếm Ngặc — Lỗi khởi động",
            0x10,  # MB_ICONERROR
        )
    except Exception:
        pass


def _load_or_create_config() -> dict[str, str]:
    defaults = {
        "AUTH_MODE": "local",
        "SESSION_SECRET": secrets.token_hex(32),
        "PORT": str(DEFAULT_PORT),
        "AUTO_SHUTDOWN_SECONDS": "12",
        "AUTO_SHUTDOWN_STARTUP_GRACE_SECONDS": "45",
    }

    if not CONFIG_PATH.is_file():
        lines = [
            "# Cấu hình cục bộ cho Triếm Ngặc (tự tạo ở lần chạy đầu tiên)",
            f"AUTH_MODE={defaults['AUTH_MODE']}",
            f"SESSION_SECRET={defaults['SESSION_SECRET']}",
            f"PORT={defaults['PORT']}",
            f"AUTO_SHUTDOWN_SECONDS={defaults['AUTO_SHUTDOWN_SECONDS']}",
            f"AUTO_SHUTDOWN_STARTUP_GRACE_SECONDS={defaults['AUTO_SHUTDOWN_STARTUP_GRACE_SECONDS']}",
            "",
        ]
        CONFIG_PATH.write_text("\n".join(lines), encoding="utf-8")
        return defaults

    parsed: dict[str, str] = {}
    for raw_line in CONFIG_PATH.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        if key:
            parsed[key] = value

    needs_write = False
    if len(parsed.get("SESSION_SECRET", "")) < 32:
        parsed["SESSION_SECRET"] = secrets.token_hex(32)
        needs_write = True
    for key, default_val in defaults.items():
        if key not in parsed or not parsed[key]:
            parsed[key] = default_val
            needs_write = True

    if needs_write:
        with open(CONFIG_PATH, "a", encoding="utf-8") as fp:
            fp.write(f"\nSESSION_SECRET={parsed['SESSION_SECRET']}\n")

    return parsed


def _parse_port(value: str | None, fallback: int = DEFAULT_PORT) -> int:
    try:
        port = int((value or "").strip())
        if 1024 <= port <= 65535:
            return port
    except ValueError:
        pass
    return fallback


def _read_runtime_port(fallback: int = DEFAULT_PORT) -> int:
    try:
        if RUNTIME_PORT_PATH.is_file():
            return _parse_port(RUNTIME_PORT_PATH.read_text(encoding="utf-8"), fallback=fallback)
    except OSError:
        pass
    return fallback


def _is_health_ok(port: int, timeout: float = 1.5) -> bool:
    url = f"http://127.0.0.1:{port}/api/v1/health"
    try:
        with _DIRECT_OPENER.open(url, timeout=timeout) as response:
            return response.status == 200
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def _acquire_single_instance_mutex():
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateMutexW.argtypes = [wintypes.LPVOID, wintypes.BOOL, wintypes.LPCWSTR]
    kernel32.CreateMutexW.restype = wintypes.HANDLE
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    handle = kernel32.CreateMutexW(None, False, MUTEX_NAME)
    last_error = ctypes.get_last_error()
    return kernel32, handle, last_error == ERROR_ALREADY_EXISTS


def _find_available_port(preferred_port: int) -> int:
    candidates = [preferred_port] + [
        p for p in range(FALLBACK_PORT_START, FALLBACK_PORT_END + 1) if p != preferred_port
    ]
    for port in candidates:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            try:
                sock.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise RuntimeError(
        f"Không tìm thấy cổng trống trên 127.0.0.1 (đã thử {preferred_port} và {FALLBACK_PORT_START}-{FALLBACK_PORT_END})."
    )


def _open_browser_when_ready(port: int, stop_event: threading.Event, timeout_seconds: float = 25.0) -> None:
    deadline = time.monotonic() + timeout_seconds
    url = f"http://127.0.0.1:{port}/"
    while not stop_event.is_set() and time.monotonic() < deadline:
        if _is_health_ok(port, timeout=1.0):
            logging.info("Server ready; opening browser at %s", url)
            webbrowser.open(url)
            return
        stop_event.wait(0.25)
    if not stop_event.is_set():
        logging.warning("Health check timed out after %.1fs; not opening browser.", timeout_seconds)


def _stop_worker(proc: subprocess.Popen | None) -> None:
    if proc is None or proc.poll() is not None:
        return
    logging.info("Stopping import worker (PID %s)...", proc.pid)
    try:
        proc.terminate()
        proc.wait(timeout=3)
        return
    except subprocess.TimeoutExpired:
        logging.warning("Worker did not exit in 3s; forcing termination with taskkill.")
    except OSError:
        pass

    try:
        subprocess.run(
            ["taskkill", "/PID", str(proc.pid), "/T", "/F"],
            creationflags=CREATE_NO_WINDOW,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
        )
    except Exception:
        pass
    try:
        proc.kill()
        proc.wait(timeout=2)
    except Exception:
        pass


def _run_migrations() -> None:
    from alembic import command as alembic_command
    from alembic.config import Config as AlembicConfig

    alembic_ini = BACKEND_DIR / "alembic.ini"
    cfg = AlembicConfig(str(alembic_ini))
    cfg.set_main_option("path_separator", "os")
    logging.info("Running Alembic migrations using %s...", alembic_ini)
    alembic_command.upgrade(cfg, "head")
    logging.info("Database migrations complete.")


def _run() -> int:
    cfg = _load_or_create_config()
    preferred_port = _parse_port(cfg.get("PORT"), fallback=DEFAULT_PORT)

    kernel32, mutex_handle, already_running = _acquire_single_instance_mutex()
    try:
        if already_running:
            logging.info("Existing instance detected via mutex; locating active server...")
            deadline = time.monotonic() + 8.0
            while time.monotonic() < deadline:
                active_port = _read_runtime_port(fallback=preferred_port)
                if _is_health_ok(active_port, timeout=1.0):
                    url = f"http://127.0.0.1:{active_port}/"
                    logging.info("Opening browser for running instance at %s", url)
                    webbrowser.open(url)
                    return 0
                time.sleep(0.25)
            fallback_port = _read_runtime_port(fallback=preferred_port)
            webbrowser.open(f"http://127.0.0.1:{fallback_port}/")
            return 0

        if RUNTIME_PORT_PATH.is_file():
            existing_port = _read_runtime_port(fallback=preferred_port)
            if _is_health_ok(existing_port, timeout=1.0):
                url = f"http://127.0.0.1:{existing_port}/"
                logging.info("Server already healthy on port %s; opening browser.", existing_port)
                webbrowser.open(url)
                return 0

        port = _find_available_port(preferred_port)
        logging.info("Starting Triếm Ngặc on http://127.0.0.1:%s", port)

        if str(BACKEND_DIR) not in sys.path:
            sys.path.insert(0, str(BACKEND_DIR))

        db_path = (DATA_DIR / "triem_ngac.db").resolve()
        os.environ["DATABASE_URL"] = f"sqlite:///{db_path.as_posix()}"
        os.environ["DATA_DIR"] = str(DATA_DIR.resolve())
        os.environ["FRONTEND_DIST"] = str(FRONTEND_DIST_DIR.resolve())
        os.environ["AUTH_MODE"] = cfg.get("AUTH_MODE", "local")
        os.environ["SESSION_SECRET"] = cfg["SESSION_SECRET"]
        os.environ["ALLOWED_ORIGINS"] = f"http://127.0.0.1:{port},http://localhost:{port}"
        os.environ["AUTO_SHUTDOWN_SECONDS"] = cfg.get("AUTO_SHUTDOWN_SECONDS", "12")
        os.environ["AUTO_SHUTDOWN_STARTUP_GRACE_SECONDS"] = cfg.get(
            "AUTO_SHUTDOWN_STARTUP_GRACE_SECONDS", "45"
        )

        _run_migrations()

        worker_proc: subprocess.Popen | None = None
        worker_log_fp = None
        stop_event = threading.Event()
        try:
            RUNTIME_PORT_PATH.write_text(str(port), encoding="utf-8")

            pythonw_exe = APP_DIR / "runtime" / "pythonw.exe"
            worker_exe = str(pythonw_exe if pythonw_exe.is_file() else Path(sys.executable))
            _rotate_log(WORKER_LOG_PATH)
            worker_log_fp = open(WORKER_LOG_PATH, "a", encoding="utf-8", buffering=1)
            worker_proc = subprocess.Popen(
                [worker_exe, "-m", "app.imports.worker"],
                cwd=str(BACKEND_DIR),
                env=os.environ.copy(),
                stdout=worker_log_fp,
                stderr=worker_log_fp,
                creationflags=CREATE_NO_WINDOW,
            )
            logging.info("Started import worker (PID %s)", worker_proc.pid)

            import uvicorn
            from app.config import get_settings
            from app.main import create_app

            get_settings.cache_clear()
            app = create_app(frontend_dist=FRONTEND_DIST_DIR)
            uvicorn_config = uvicorn.Config(
                app,
                host="127.0.0.1",
                port=port,
                log_config=None,
            )
            server = uvicorn.Server(uvicorn_config)
            app.state.request_shutdown = lambda: setattr(server, "should_exit", True)

            browser_thread = threading.Thread(
                target=_open_browser_when_ready,
                args=(port, stop_event),
                daemon=True,
                name="open-browser",
            )
            browser_thread.start()

            server.run()
            logging.info("Uvicorn server stopped cleanly.")
            return 0
        finally:
            stop_event.set()
            _stop_worker(worker_proc)
            if worker_log_fp is not None:
                try:
                    worker_log_fp.close()
                except OSError:
                    pass
            try:
                RUNTIME_PORT_PATH.unlink(missing_ok=True)
            except OSError:
                pass
    finally:
        if mutex_handle:
            try:
                kernel32.CloseHandle(mutex_handle)
            except Exception:
                pass


def main() -> int:
    log_fp = _setup_logging()
    try:
        return _run()
    except Exception as exc:
        logging.error("Unhandled launcher error:\n%s", traceback.format_exc())
        _show_error_dialog(
            "Không thể khởi chạy Triếm Ngặc.\n\n"
            f"Chi tiết: {exc}\n\n"
            f"Vui lòng xem tệp nhật ký tại:\n{LAUNCHER_LOG_PATH}"
        )
        return 1
    finally:
        try:
            log_fp.flush()
            log_fp.close()
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
