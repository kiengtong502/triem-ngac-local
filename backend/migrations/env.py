from alembic import context
from sqlalchemy import create_engine, pool

from app.config import get_settings
from app.db import metadata
from app.library import models  # noqa: F401
from app.imports import models as import_models  # noqa: F401
from app.exams import models as exam_models  # noqa: F401
from app.attempts import models as attempt_models  # noqa: F401
from app.auth import models as auth_models  # noqa: F401
from app.sharing import models as sharing_models  # noqa: F401

target_metadata = metadata
url = get_settings().database_url.get_secret_value()

if context.is_offline_mode():
    context.configure(url=url, target_metadata=target_metadata, literal_binds=True)
    with context.begin_transaction():
        context.run_migrations()
else:
    engine = create_engine(url, poolclass=pool.NullPool)
    try:
        with engine.connect() as connection:
            context.configure(connection=connection, target_metadata=target_metadata)
            with context.begin_transaction():
                context.run_migrations()
    finally:
        engine.dispose()
