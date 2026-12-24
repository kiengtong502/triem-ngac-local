from alembic import context
from sqlalchemy import pool

from app.config import get_settings
from app.db import build_engine, is_sqlite_url, metadata
from app.library import models  # noqa: F401
from app.imports import models as import_models  # noqa: F401
from app.exams import models as exam_models  # noqa: F401
from app.attempts import models as attempt_models  # noqa: F401
from app.auth import models as auth_models  # noqa: F401
from app.sharing import models as sharing_models  # noqa: F401

target_metadata = metadata
url = get_settings().database_url.get_secret_value()
sqlite_mode = is_sqlite_url(url)

if context.is_offline_mode():
    context.configure(
        url=url,
        target_metadata=target_metadata,
        literal_binds=True,
        render_as_batch=sqlite_mode,
    )
    with context.begin_transaction():
        context.run_migrations()
else:
    engine = build_engine(url, poolclass=pool.NullPool)
    try:
        with engine.connect() as connection:
            if sqlite_mode:
                connection.exec_driver_sql("PRAGMA foreign_keys=OFF")
                connection.commit()
            try:
                context.configure(
                    connection=connection,
                    target_metadata=target_metadata,
                    render_as_batch=sqlite_mode,
                )
                with context.begin_transaction():
                    context.run_migrations()
            finally:
                if sqlite_mode:
                    connection.exec_driver_sql("PRAGMA foreign_keys=ON")
                    connection.commit()
            if sqlite_mode:
                violations = connection.exec_driver_sql("PRAGMA foreign_key_check").fetchall()
                if violations:
                    raise RuntimeError(f"Foreign key violations after migration: {violations}")
    finally:
        engine.dispose()
