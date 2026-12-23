from importlib import util
from pathlib import Path
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text


def test_0013_preserves_old_sources_as_not_processed(test_engine):
    schema = 'document_images_' + uuid4().hex
    with test_engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text(f'CREATE SCHEMA {schema}'))
            connection.execute(text(f'SET LOCAL search_path TO {schema}'))
            with Operations.context(MigrationContext.configure(connection)):
                modules = []
                for path in sorted((Path(__file__).parents[1] / 'migrations/versions').glob('*.py')):
                    spec = util.spec_from_file_location(path.stem, path)
                    module = util.module_from_spec(spec)
                    spec.loader.exec_module(module)
                    modules.append(module)
                    if module.revision <= '0012':
                        module.upgrade()
                ids = {k: uuid4() for k in ('user', 'bank', 'doc')}
                connection.execute(text("INSERT INTO users(id,email,display_name,password_hash) VALUES (:user,'migration@example.test','Test','disabled')"), ids)
                connection.execute(text("INSERT INTO banks(id,owner_id,title) VALUES (:bank,:user,'Keep')"), ids)
                connection.execute(text("INSERT INTO source_documents(id,bank_id,filename,role,kind,sha256,size_bytes,storage_relpath) VALUES (:doc,:bank,'old.docx','questions','docx','hash',10,'old.docx')"), ids)
                next(m for m in modules if m.revision == '0013').upgrade()
                assert connection.execute(text('SELECT id,filename,image_discovery FROM source_documents')).one() == (ids['doc'], 'old.docx', {'state': 'not_processed'})
                assert connection.scalar(text('SELECT count(*) FROM import_image_candidates')) == 0
        finally:
            transaction.rollback()
