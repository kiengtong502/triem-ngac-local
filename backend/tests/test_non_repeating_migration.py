from importlib import util
from pathlib import Path
from uuid import UUID, uuid4

import pytest
import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import inspect, text

from app.db import build_engine


@pytest.mark.parametrize('new_data', [None, 'exam', 'version', 'round'])
def test_0011_preserves_old_data_and_refuses_lossy_downgrade(tmp_path, new_data):
    db_path = tmp_path / f'non_repeating_{uuid4().hex}.db'
    engine = build_engine(f'sqlite:///{db_path.as_posix()}')
    versions = Path(__file__).resolve().parents[1] / 'migrations' / 'versions'
    try:
        with engine.connect() as connection:
            connection.exec_driver_sql('PRAGMA foreign_keys=OFF')
            modules = []
            for path in sorted(versions.glob('*.py')):
                spec = util.spec_from_file_location(path.stem, path)
                module = util.module_from_spec(spec)
                spec.loader.exec_module(module)
                modules.append(module)
            with Operations.context(MigrationContext.configure(connection, opts={'render_as_batch': True})):
                for module in modules:
                    if module.revision <= '0010':
                        module.upgrade()
                ids = {key: uuid4() for key in ('user', 'bank', 'exam', 'version', 'attempt')}
                uuid_params = [sa.bindparam(k, type_=sa.Uuid()) for k in ids]
                connection.execute(text("INSERT INTO users(id,email,display_name,password_hash) VALUES (:user,'migration@example.test','Migration','!disabled')").bindparams(uuid_params[0]), {'user': ids['user']})
                connection.execute(text("INSERT INTO banks(id,owner_id,title) VALUES (:bank,:user,'Old bank')").bindparams(uuid_params[1], uuid_params[0]), {'bank': ids['bank'], 'user': ids['user']})
                connection.execute(text("INSERT INTO exams(id,bank_id,owner_id,title,scope_kind,draw_mode,settings) VALUES (:exam,:bank,:user,'Old exam','whole_bank','fixed','{}')").bindparams(uuid_params[2], uuid_params[1], uuid_params[0]), {'exam': ids['exam'], 'bank': ids['bank'], 'user': ids['user']})
                connection.execute(text("INSERT INTO exam_versions(id,exam_id,version_number,title,scope_kind,draw_mode,settings,selection_rules,question_pool_snapshot) VALUES (:version,:exam,1,'Old exam','whole_bank','fixed','{}','{}','[]')").bindparams(uuid_params[3], uuid_params[2]), {'version': ids['version'], 'exam': ids['exam']})
                connection.execute(text("INSERT INTO attempts(id,exam_id,exam_version_id,user_id,state,started_at,total_questions) VALUES (:attempt,:exam,:version,:user,'submitted',CURRENT_TIMESTAMP,1)").bindparams(uuid_params[4], uuid_params[2], uuid_params[3], uuid_params[0]), {'attempt': ids['attempt'], 'exam': ids['exam'], 'version': ids['version'], 'user': ids['user']})
                before = connection.execute(text('SELECT id,title,draw_mode FROM exams')).one()
                migration = next(m for m in modules if m.revision == '0011')
                migration.upgrade()
                assert connection.execute(text('SELECT id,title,draw_mode FROM exams')).one() == before
                row = connection.execute(text('SELECT id,draw_round FROM attempts')).one()
                assert (UUID(row[0]), row[1]) == (ids['attempt'], None)
                assert len(inspect(connection).get_table_names()) == 16
                if new_data == 'exam':
                    connection.execute(text("UPDATE exams SET draw_mode='non_repeating'"))
                elif new_data == 'version':
                    connection.execute(text("UPDATE exam_versions SET draw_mode='non_repeating'"))
                elif new_data == 'round':
                    connection.execute(text('UPDATE attempts SET draw_round=1'))
                if new_data:
                    with pytest.raises(RuntimeError, match='Cannot downgrade'):
                        migration.downgrade()
                    cols = {c['name'] for c in inspect(connection).get_columns('attempts')}
                    assert 'draw_round' in cols
                else:
                    migration.downgrade()
                    assert connection.execute(text('SELECT id,title,draw_mode FROM exams')).one() == before
                    assert UUID(connection.scalar(text('SELECT id FROM attempts'))) == ids['attempt']
            connection.commit()
    finally:
        engine.dispose()
