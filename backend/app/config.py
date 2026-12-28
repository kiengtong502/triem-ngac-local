import json
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict
from sqlalchemy.engine import make_url

BACKEND_DIR = Path(__file__).resolve().parents[1]
REPO_ROOT = BACKEND_DIR.parent
DEFAULT_DATABASE_URL = "sqlite:///data/triem_ngac.db"
SUPPORTED_DB_DRIVERS = frozenset({"sqlite", "sqlite+pysqlite", "postgresql+psycopg"})
DEFAULT_ALLOWED_ORIGINS = [
    'http://127.0.0.1:4306',
    'http://localhost:4306',
    'http://127.0.0.1:5173',
    'http://localhost:5173',
]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(BACKEND_DIR / ".env", REPO_ROOT / ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )
    database_url: SecretStr = SecretStr(DEFAULT_DATABASE_URL)
    auth_mode: Literal["local", "multi_user"] = "local"
    session_secret: SecretStr = Field(min_length=32)
    cookie_secure: bool = False
    session_ttl_days: int = Field(default=14, gt=0)
    allowed_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: list(DEFAULT_ALLOWED_ORIGINS)
    )
    data_dir: Path = REPO_ROOT / 'data'
    frontend_dist: Path = REPO_ROOT / 'frontend' / 'dist'
    max_upload_bytes: int = Field(default=50 * 1024 * 1024, gt=0)
    max_image_upload_bytes: int = Field(default=5 * 1024 * 1024, gt=0)
    max_image_pixels: int = Field(default=20_000_000, gt=0)
    max_import_image_occurrences: int = Field(default=500, gt=0)
    max_import_image_bytes: int = Field(default=100 * 1024 * 1024, gt=0)
    import_image_pdf_dpi: int = Field(default=150, gt=0, le=300)
    max_pdf_pages: int = Field(default=500, gt=0)
    job_timeout_seconds: float = Field(default=600, gt=0)
    auto_shutdown_seconds: float = Field(default=0.0, ge=0)
    auto_shutdown_startup_grace_seconds: float = Field(default=45.0, ge=0)

    @field_validator('allowed_origins', mode='before')
    @classmethod
    def parse_allowed_origins(cls, value):
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                return list(DEFAULT_ALLOWED_ORIGINS)
            if stripped.startswith('['):
                parsed = json.loads(stripped)
                if not isinstance(parsed, list):
                    raise ValueError('ALLOWED_ORIGINS JSON value must be a list')
                return [str(item).strip() for item in parsed if str(item).strip()]
            return [item.strip() for item in stripped.split(',') if item.strip()]
        if isinstance(value, (list, tuple, set)):
            return [str(item).strip() for item in value if str(item).strip()]
        return value

    @field_validator('data_dir', 'frontend_dist', mode='after')
    @classmethod
    def resolve_relative_paths(cls, value: Path) -> Path:
        if not value.is_absolute():
            return (REPO_ROOT / value).resolve()
        return value.resolve()

    @field_validator('session_secret')
    @classmethod
    def reject_example_secret(cls, value: SecretStr) -> SecretStr:
        if value.get_secret_value().strip() == 'replace-with-a-private-random-secret-at-least-32-chars':
            raise ValueError('SESSION_SECRET must be a private random value')
        return value

    @field_validator("database_url")
    @classmethod
    def validate_database_url(cls, value: SecretStr) -> SecretStr:
        url = make_url(value.get_secret_value())
        if url.drivername not in SUPPORTED_DB_DRIVERS:
            raise ValueError("DATABASE_URL must use SQLite or PostgreSQL with psycopg")
        if url.drivername in {"sqlite", "sqlite+pysqlite"} and url.database and url.database != ":memory:":
            db_path = Path(url.database)
            resolved = (REPO_ROOT / db_path).resolve() if not db_path.is_absolute() else db_path.resolve()
            return SecretStr(url.set(database=resolved.as_posix()).render_as_string(hide_password=False))
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
