from importlib import util
import json
from pathlib import Path
from uuid import UUID, uuid4

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import inspect, text

from app.db import build_engine


def test_0012_preserves_0011_questions_choices_and_attempts(tmp_path):
    db_path = tmp_path / f'images_{uuid4().hex}.db'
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
                    if module.revision <= '0011':
                        module.upgrade()
                ids = {key: uuid4() for key in ('user', 'bank', 'chapter', 'question', 'choice', 'exam', 'version', 'attempt', 'item')}
                statements = [
                    ("INSERT INTO users(id,email,display_name,password_hash) VALUES (:user,'images@example.test','Migration','!disabled')", ['user']),
                    ("INSERT INTO banks(id,owner_id,title) VALUES (:bank,:user,'Old bank')", ['bank', 'user']),
                    ("INSERT INTO chapters(id,bank_id,title,\"order\") VALUES (:chapter,:bank,'Old chapter',0)", ['chapter', 'bank']),
                    ("INSERT INTO questions(id,bank_id,chapter_id,stem,explanation,source_refs,answer_evidence,issues) VALUES (:question,:bank,:chapter,'[{\"text\":\"Keep stem\"}]','[]','[]','[]','[]')", ['question', 'bank', 'chapter']),
                    ("INSERT INTO choices(id,question_id,\"order\",content,source_refs) VALUES (:choice,:question,0,'[{\"text\":\"Keep choice\"}]','[]')", ['choice', 'question']),
                    ("INSERT INTO exams(id,bank_id,owner_id,title,scope_kind,draw_mode,settings) VALUES (:exam,:bank,:user,'Old exam','whole_bank','non_repeating','{}')", ['exam', 'bank', 'user']),
                    ("INSERT INTO exam_versions(id,exam_id,version_number,title,scope_kind,draw_mode,settings,selection_rules,question_pool_snapshot) VALUES (:version,:exam,1,'Old exam','whole_bank','non_repeating','{}','{}','[]')", ['version', 'exam']),
                    ("INSERT INTO attempts(id,exam_id,exam_version_id,user_id,state,started_at,total_questions,draw_round) VALUES (:attempt,:exam,:version,:user,'submitted',CURRENT_TIMESTAMP,1,2)", ['attempt', 'exam', 'version', 'user']),
                    ("INSERT INTO attempt_items(id,attempt_id,question_id,\"order\",stem,choices,displayed_choice_ids,correct_choice_id,explanation,shuffle_locked) VALUES (:item,:attempt,:question,0,'[]','[]','[]',:choice,'[]',0)", ['item', 'attempt', 'question', 'choice']),
                ]
                for sql, keys in statements:
                    stmt = text(sql).bindparams(*[sa.bindparam(k, type_=sa.Uuid()) for k in keys])
                    connection.execute(stmt, {k: ids[k] for k in keys})
                next(m for m in modules if m.revision == '0012').upgrade()
                q_row = connection.execute(text('SELECT id,stem,stem_images FROM questions')).one()
                assert (UUID(q_row[0]), json.loads(q_row[1]), json.loads(q_row[2])) == (ids['question'], [{'text': 'Keep stem'}], [])
                c_row = connection.execute(text('SELECT id,content,images FROM choices')).one()
                assert (UUID(c_row[0]), json.loads(c_row[1]), json.loads(c_row[2])) == (ids['choice'], [{'text': 'Keep choice'}], [])
                i_row = connection.execute(text('SELECT id,stem_images FROM attempt_items')).one()
                assert (UUID(i_row[0]), json.loads(i_row[1])) == (ids['item'], [])
                assert connection.scalar(text('SELECT draw_round FROM attempts')) == 2
                assert len(inspect(connection).get_table_names()) == 17
            connection.commit()
    finally:
        engine.dispose()
