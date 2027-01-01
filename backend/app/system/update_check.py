from __future__ import annotations

import json
import re
import threading
import time
import urllib.request

from pydantic import BaseModel

APP_VERSION = "0.1.0"
GITHUB_REPO = "kiengtong502/triem-ngac-local"
GITHUB_LATEST_RELEASE_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
ALLOWED_URL_PREFIX = f"https://github.com/{GITHUB_REPO}/"
CACHE_TTL_SECONDS = 30 * 60
REQUEST_TIMEOUT_SECONDS = 3.0

_SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)$", re.ASCII)

_cache_lock = threading.Lock()
_cached_response: UpdateCheckResponse | None = None
_cached_at: float | None = None


class UpdateCheckResponse(BaseModel):
    current_version: str
    latest_version: str | None = None
    update_available: bool = False
    release_url: str | None = None
    installer_url: str | None = None
    checked_offline: bool = False


def _parse_semver(tag: str) -> tuple[int, int, int] | None:
    if not isinstance(tag, str):
        return None
    cleaned = tag.strip()
    if cleaned[:1] in ("v", "V"):
        cleaned = cleaned[1:]
    match = _SEMVER_RE.fullmatch(cleaned)
    if match is None:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def _sanitize_allowed_url(value: object) -> str | None:
    if not isinstance(value, str):
        return None
    candidate = value.strip()
    if not candidate or any(ch.isspace() for ch in candidate):
        return None
    if not candidate.startswith(ALLOWED_URL_PREFIX):
        return None
    return candidate


def _select_installer_url(assets: object) -> str | None:
    if not isinstance(assets, list):
        return None
    fallback_url: str | None = None
    for asset in assets:
        if not isinstance(asset, dict):
            continue
        name = asset.get("name")
        if not isinstance(name, str) or not name.lower().endswith(".exe"):
            continue
        download_url = _sanitize_allowed_url(asset.get("browser_download_url"))
        if download_url is None:
            continue
        if name.startswith("TriemNgac-Setup-"):
            return download_url
        if fallback_url is None:
            fallback_url = download_url
    return fallback_url


def _offline_response() -> UpdateCheckResponse:
    return UpdateCheckResponse(
        current_version=APP_VERSION,
        latest_version=None,
        update_available=False,
        release_url=None,
        installer_url=None,
        checked_offline=True,
    )


def _fetch_latest_release() -> UpdateCheckResponse:
    request = urllib.request.Request(
        GITHUB_LATEST_RELEASE_URL,
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": f"TriemNgac/{APP_VERSION}",
        },
    )
    with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SECONDS) as response:
        raw_body = response.read()
    payload = json.loads(raw_body.decode("utf-8"))
    if not isinstance(payload, dict):
        return _offline_response()

    if payload.get("draft") or payload.get("prerelease"):
        return UpdateCheckResponse(
            current_version=APP_VERSION,
            latest_version=None,
            update_available=False,
            release_url=None,
            installer_url=None,
            checked_offline=False,
        )

    latest_tuple = _parse_semver(payload.get("tag_name"))
    current_tuple = _parse_semver(APP_VERSION)
    if latest_tuple is None or current_tuple is None:
        return UpdateCheckResponse(
            current_version=APP_VERSION,
            latest_version=None,
            update_available=False,
            release_url=None,
            installer_url=None,
            checked_offline=False,
        )

    latest_version = f"{latest_tuple[0]}.{latest_tuple[1]}.{latest_tuple[2]}"
    update_available = latest_tuple > current_tuple
    release_url = _sanitize_allowed_url(payload.get("html_url"))
    installer_url = _select_installer_url(payload.get("assets"))

    return UpdateCheckResponse(
        current_version=APP_VERSION,
        latest_version=latest_version,
        update_available=update_available,
        release_url=release_url,
        installer_url=installer_url,
        checked_offline=False,
    )


def reset_update_cache_for_tests() -> None:
    global _cached_response, _cached_at
    with _cache_lock:
        _cached_response = None
        _cached_at = None


def check_for_update(*, force: bool = False) -> UpdateCheckResponse:
    global _cached_response, _cached_at

    if not force:
        with _cache_lock:
            if (
                _cached_response is not None
                and _cached_at is not None
                and (time.monotonic() - _cached_at) < CACHE_TTL_SECONDS
            ):
                return _cached_response

    try:
        result = _fetch_latest_release()
    except Exception:
        result = _offline_response()

    with _cache_lock:
        _cached_response = result
        _cached_at = time.monotonic()

    return result
