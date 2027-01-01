import json
import urllib.error

import pytest

from app.system import update_check as uc


class _FakeHTTPResponse:
    def __init__(self, body: bytes):
        self._body = body

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


@pytest.fixture(autouse=True)
def _reset_cache():
    uc.reset_update_cache_for_tests()
    yield
    uc.reset_update_cache_for_tests()


def _json_response(payload: object) -> _FakeHTTPResponse:
    return _FakeHTTPResponse(json.dumps(payload).encode("utf-8"))


def test_parse_semver_handles_valid_and_invalid_tags():
    assert uc._parse_semver("0.1.0") == (0, 1, 0)
    assert uc._parse_semver("v0.1.1") == (0, 1, 1)
    assert uc._parse_semver(" V1.23.45 ") == (1, 23, 45)
    assert uc._parse_semver("0.1.1-beta.1") is None
    assert uc._parse_semver("v0.1") is None
    assert uc._parse_semver("v0.1.1.2") is None
    assert uc._parse_semver("release-2027") is None
    assert uc._parse_semver("") is None


def test_update_available_prefers_setup_exe_and_sets_headers(raw_client, monkeypatch):
    captured: dict[str, object] = {}

    def fake_urlopen(req, timeout=None):
        captured["url"] = req.full_url
        captured["accept"] = req.get_header("Accept")
        captured["user_agent"] = req.get_header("User-agent")
        captured["timeout"] = timeout
        return _json_response(
            {
                "tag_name": "v0.1.1",
                "draft": False,
                "prerelease": False,
                "html_url": "https://github.com/kiengtong502/triem-ngac-local/releases/tag/v0.1.1",
                "assets": [
                    {
                        "name": "SHA256SUMS.txt",
                        "browser_download_url": "https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.1.1/SHA256SUMS.txt",
                    },
                    {
                        "name": "TriemNgac-Portable-0.1.1.exe",
                        "browser_download_url": "https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.1.1/TriemNgac-Portable-0.1.1.exe",
                    },
                    {
                        "name": "TriemNgac-Setup-0.1.1.exe",
                        "browser_download_url": "https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.1.1/TriemNgac-Setup-0.1.1.exe",
                    },
                ],
            }
        )

    monkeypatch.setattr(uc.urllib.request, "urlopen", fake_urlopen)

    resp = raw_client.get("/api/v1/system/update-check")
    assert resp.status_code == 200
    assert resp.json() == {
        "current_version": "0.1.0",
        "latest_version": "0.1.1",
        "update_available": True,
        "release_url": "https://github.com/kiengtong502/triem-ngac-local/releases/tag/v0.1.1",
        "installer_url": "https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.1.1/TriemNgac-Setup-0.1.1.exe",
        "checked_offline": False,
    }
    assert captured == {
        "url": "https://api.github.com/repos/kiengtong502/triem-ngac-local/releases/latest",
        "accept": "application/vnd.github+json",
        "user_agent": "TriemNgac/0.1.0",
        "timeout": 3.0,
    }


def test_update_available_falls_back_to_first_exe_asset(monkeypatch):
    monkeypatch.setattr(
        uc.urllib.request,
        "urlopen",
        lambda req, timeout=None: _json_response(
            {
                "tag_name": "v0.2.0",
                "draft": False,
                "prerelease": False,
                "html_url": "https://github.com/kiengtong502/triem-ngac-local/releases/tag/v0.2.0",
                "assets": [
                    {
                        "name": "installer-v0.2.0.exe",
                        "browser_download_url": "https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.2.0/installer-v0.2.0.exe",
                    },
                    {
                        "name": "second.exe",
                        "browser_download_url": "https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.2.0/second.exe",
                    },
                ],
            }
        ),
    )

    result = uc.check_for_update()
    assert result.update_available is True
    assert result.latest_version == "0.2.0"
    assert (
        result.installer_url
        == "https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.2.0/installer-v0.2.0.exe"
    )


@pytest.mark.parametrize(
    ("tag_name", "expected_latest"),
    [
        ("v0.1.0", "0.1.0"),
        ("0.0.9", "0.0.9"),
    ],
)
def test_same_or_older_version_reports_no_update(raw_client, monkeypatch, tag_name, expected_latest):
    monkeypatch.setattr(
        uc.urllib.request,
        "urlopen",
        lambda req, timeout=None: _json_response(
            {
                "tag_name": tag_name,
                "draft": False,
                "prerelease": False,
                "html_url": f"https://github.com/kiengtong502/triem-ngac-local/releases/tag/{tag_name}",
                "assets": [],
            }
        ),
    )

    resp = raw_client.get("/api/v1/system/update-check")
    assert resp.status_code == 200
    data = resp.json()
    assert data["current_version"] == "0.1.0"
    assert data["latest_version"] == expected_latest
    assert data["update_available"] is False
    assert data["checked_offline"] is False


@pytest.mark.parametrize(
    ("draft", "prerelease"),
    [
        (True, False),
        (False, True),
    ],
)
def test_draft_and_prerelease_are_ignored(raw_client, monkeypatch, draft, prerelease):
    monkeypatch.setattr(
        uc.urllib.request,
        "urlopen",
        lambda req, timeout=None: _json_response(
            {
                "tag_name": "v0.9.0",
                "draft": draft,
                "prerelease": prerelease,
                "html_url": "https://github.com/kiengtong502/triem-ngac-local/releases/tag/v0.9.0",
                "assets": [
                    {
                        "name": "TriemNgac-Setup-0.9.0.exe",
                        "browser_download_url": "https://github.com/kiengtong502/triem-ngac-local/releases/download/v0.9.0/TriemNgac-Setup-0.9.0.exe",
                    }
                ],
            }
        ),
    )

    resp = raw_client.get("/api/v1/system/update-check")
    assert resp.status_code == 200
    assert resp.json() == {
        "current_version": "0.1.0",
        "latest_version": None,
        "update_available": False,
        "release_url": None,
        "installer_url": None,
        "checked_offline": False,
    }


def test_malicious_urls_outside_allowlist_are_filtered(raw_client, monkeypatch):
    monkeypatch.setattr(
        uc.urllib.request,
        "urlopen",
        lambda req, timeout=None: _json_response(
            {
                "tag_name": "v0.1.2",
                "draft": False,
                "prerelease": False,
                "html_url": "https://evil.example.com/kiengtong502/triem-ngac-local/releases/tag/v0.1.2",
                "assets": [
                    {
                        "name": "TriemNgac-Setup-0.1.2.exe",
                        "browser_download_url": "https://evil.example.com/TriemNgac-Setup-0.1.2.exe",
                    },
                    {
                        "name": "fallback.exe",
                        "browser_download_url": "https://github.com/other-org/triem-ngac-local/releases/download/v0.1.2/fallback.exe",
                    },
                ],
            }
        ),
    )

    resp = raw_client.get("/api/v1/system/update-check")
    assert resp.status_code == 200
    assert resp.json() == {
        "current_version": "0.1.0",
        "latest_version": "0.1.2",
        "update_available": True,
        "release_url": None,
        "installer_url": None,
        "checked_offline": False,
    }


@pytest.mark.parametrize(
    "side_effect",
    [
        lambda req, timeout=None: (_ for _ in ()).throw(urllib.error.URLError("no network")),
        lambda req, timeout=None: (_ for _ in ()).throw(TimeoutError("timed out")),
        lambda req, timeout=None: _FakeHTTPResponse(b"{invalid-json"),
        lambda req, timeout=None: _FakeHTTPResponse(b"[]"),
    ],
)
def test_offline_timeout_and_bad_payload_return_safe_200(raw_client, monkeypatch, side_effect):
    monkeypatch.setattr(uc.urllib.request, "urlopen", side_effect)

    resp = raw_client.get("/api/v1/system/update-check")
    assert resp.status_code == 200
    assert resp.json() == {
        "current_version": "0.1.0",
        "latest_version": None,
        "update_available": False,
        "release_url": None,
        "installer_url": None,
        "checked_offline": True,
    }


def test_cache_ttl_and_force_query_param(raw_client, monkeypatch):
    calls = 0
    now = 1000.0
    tags = ["v0.1.0", "v0.1.1", "v0.1.2"]

    def fake_monotonic():
        return now

    def fake_urlopen(req, timeout=None):
        nonlocal calls
        tag = tags[calls]
        calls += 1
        return _json_response(
            {
                "tag_name": tag,
                "draft": False,
                "prerelease": False,
                "html_url": f"https://github.com/kiengtong502/triem-ngac-local/releases/tag/{tag}",
                "assets": [],
            }
        )

    monkeypatch.setattr(uc.time, "monotonic", fake_monotonic)
    monkeypatch.setattr(uc.urllib.request, "urlopen", fake_urlopen)

    first = raw_client.get("/api/v1/system/update-check")
    assert first.status_code == 200
    assert first.json()["latest_version"] == "0.1.0"
    assert calls == 1

    # Second call within 30-minute TTL returns cached response without hitting urlopen.
    now += 600.0
    second = raw_client.get("/api/v1/system/update-check")
    assert second.status_code == 200
    assert second.json()["latest_version"] == "0.1.0"
    assert calls == 1

    # force=true bypasses cache immediately.
    forced = raw_client.get("/api/v1/system/update-check?force=true")
    assert forced.status_code == 200
    assert forced.json()["latest_version"] == "0.1.1"
    assert forced.json()["update_available"] is True
    assert calls == 2

    # Advancing past 30-minute TTL refreshes cache on normal request.
    now += uc.CACHE_TTL_SECONDS + 1.0
    expired = raw_client.get("/api/v1/system/update-check")
    assert expired.status_code == 200
    assert expired.json()["latest_version"] == "0.1.2"
    assert calls == 3
