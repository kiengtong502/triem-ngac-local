from importlib import util
from pathlib import Path
from uuid import uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text


@pytest.mark.parametrize('new_data', [None, 'exam', 'version', 'round'])
def test_0011_preserves_old_data_and_refuses_lossy_downgrade(test_engine, new_data):
    assert test_engine.url.database.endswith('_test')
    schema = 'non_repeating_' + uuid4().hex
    versions = Path(__file__).resolve().parents[1] / 'migrations' / 'versions'
    with test_engine.connect() as connection:
        transaction = connection.begin()
        try:
            connection.execute(text(f'CREATE SCHEMA {schema}'))
            connection.execute(text(f'SET LOCAL search_path TO {schema}'))
            modules = []
            for path in sorted(versions.glob('*.py')):
                spec = util.spec_from_file_location(path.stem, path)
                module = util.module_from_spec(spec)
                spec.loader.exec_module(module)
                modules.append(module)
            with Operations.context(MigrationContext.configure(connection)):
                for module in modules:
                    if module.revision <= '0010':
                        module.upgrade()
                ids = {key: uuid4() for key in ('user', 'bank', 'exam', 'version', 'attempt')}
                connection.execute(text("INSERT INTO users(id,email,display_name,password_hash) VALUES (:user,'migration@example.test','Migration','!disabled')"), ids)
                connection.execute(text("INSERT INTO banks(id,owner_id,title) VALUES (:bank,:user,'Old bank')"), ids)
                connection.execute(text("INSERT INTO exams(id,bank_id,owner_id,title,scope_kind,draw_mode,settings) VALUES (:exam,:bank,:user,'Old exam','whole_bank','fixed','{}')"), ids)
                connection.execute(text("INSERT INTO exam_versions(id,exam_id,version_number,title,scope_kind,draw_mode,settings,selection_rules,question_pool_snapshot) VALUES (:version,:exam,1,'Old exam','whole_bank','fixed','{}','{}','[]')"), ids)
                connection.execute(text("INSERT INTO attempts(id,exam_id,exam_version_id,user_id,state,started_at,total_questions) VALUES (:attempt,:exam,:version,:user,'submitted',now(),1)"), ids)
                before = connection.execute(text('SELECT id,title,draw_mode FROM exams')).one()
                migration = next(m for m in modules if m.revision == '0011')
                migration.upgrade()
                assert connection.execute(text('SELECT id,title,draw_mode FROM exams')).one() == before
                assert connection.execute(text('SELECT id,draw_round FROM attempts')).one() == (ids['attempt'], None)
                assert connection.scalar(text('SELECT count(*) FROM information_schema.tables WHERE table_schema=:schema'), {'schema': schema}) == 16
                if new_data == 'exam':
                    connection.execute(text("UPDATE exams SET draw_mode='non_repeating'"))
                elif new_data == 'version':
                    connection.execute(text("UPDATE exam_versions SET draw_mode='non_repeating'"))
                elif new_data == 'round':
                    connection.execute(text('UPDATE attempts SET draw_round=1'))
                if new_data:
                    with pytest.raises(RuntimeError, match='Cannot downgrade'):
                        migration.downgrade()
                    assert connection.scalar(text("SELECT count(*) FROM information_schema.columns WHERE table_schema=:schema AND table_name='attempts' AND column_name='draw_round'"), {'schema': schema}) == 1
                else:
                    migration.downgrade()
                    assert connection.execute(text('SELECT id,title,draw_mode FROM exams')).one() == before
                    assert connection.scalar(text('SELECT id FROM attempts')) == ids['attempt']
        finally:
            transaction.rollback()
