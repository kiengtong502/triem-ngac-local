from importlib import util
import json
from pathlib import Path
from uuid import UUID, uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text

from app.db import build_engine


def test_0013_preserves_old_sources_as_not_processed(tmp_path):
    db_path = tmp_path / f'document_images_{uuid4().hex}.db'
    engine = build_engine(f'sqlite:///{db_path.as_posix()}')
    try:
        with engine.connect() as connection:
            connection.exec_driver_sql('PRAGMA foreign_keys=OFF')
            with Operations.context(MigrationContext.configure(connection, opts={'render_as_batch': True})):
                modules = []
                for path in sorted((Path(__file__).parents[1] / 'migrations/versions').glob('*.py')):
                    spec = util.spec_from_file_location(path.stem, path)
                    module = util.module_from_spec(spec)
                    spec.loader.exec_module(module)
                    modules.append(module)
                    if module.revision <= '0012':
                        module.upgrade()
                ids = {k: uuid4() for k in ('user', 'bank', 'doc')}
                connection.execute(text("INSERT INTO users(id,email,display_name,password_hash) VALUES (:user,'migration@example.test','Test','disabled')").bindparams(sa.bindparam('user', type_=sa.Uuid())), {'user': ids['user']})
                connection.execute(text("INSERT INTO banks(id,owner_id,title) VALUES (:bank,:user,'Keep')").bindparams(sa.bindparam('bank', type_=sa.Uuid()), sa.bindparam('user', type_=sa.Uuid())), {'bank': ids['bank'], 'user': ids['user']})
                connection.execute(text("INSERT INTO source_documents(id,bank_id,filename,role,kind,sha256,size_bytes,storage_relpath) VALUES (:doc,:bank,'old.docx','questions','docx','hash',10,'old.docx')").bindparams(sa.bindparam('doc', type_=sa.Uuid()), sa.bindparam('bank', type_=sa.Uuid())), {'doc': ids['doc'], 'bank': ids['bank']})
                next(m for m in modules if m.revision == '0013').upgrade()
                row = connection.execute(text('SELECT id,filename,image_discovery FROM source_documents')).one()
                assert (UUID(row[0]), row[1], json.loads(row[2])) == (ids['doc'], 'old.docx', {'state': 'not_processed'})
                assert connection.scalar(text('SELECT count(*) FROM import_image_candidates')) == 0
            connection.commit()
    finally:
        engine.dispose()
