from importlib import util
from pathlib import Path
from uuid import uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from sqlalchemy import text


def test_0012_preserves_0011_questions_choices_and_attempts(test_engine):
    assert test_engine.url.database.endswith('_test')
    schema = 'images_' + uuid4().hex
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
                    if module.revision <= '0011':
                        module.upgrade()
                ids = {key: uuid4() for key in ('user', 'bank', 'chapter', 'question', 'choice', 'exam', 'version', 'attempt', 'item')}
                statements = [
                    "INSERT INTO users(id,email,display_name,password_hash) VALUES (:user,'images@example.test','Migration','!disabled')",
                    "INSERT INTO banks(id,owner_id,title) VALUES (:bank,:user,'Old bank')",
                    "INSERT INTO chapters(id,bank_id,title,\"order\") VALUES (:chapter,:bank,'Old chapter',0)",
                    "INSERT INTO questions(id,bank_id,chapter_id,stem,explanation,source_refs,answer_evidence,issues) VALUES (:question,:bank,:chapter,'[{\"text\":\"Keep stem\"}]','[]','[]','[]','[]')",
                    "INSERT INTO choices(id,question_id,\"order\",content,source_refs) VALUES (:choice,:question,0,'[{\"text\":\"Keep choice\"}]','[]')",
                    "INSERT INTO exams(id,bank_id,owner_id,title,scope_kind,draw_mode,settings) VALUES (:exam,:bank,:user,'Old exam','whole_bank','non_repeating','{}')",
                    "INSERT INTO exam_versions(id,exam_id,version_number,title,scope_kind,draw_mode,settings,selection_rules,question_pool_snapshot) VALUES (:version,:exam,1,'Old exam','whole_bank','non_repeating','{}','{}','[]')",
                    "INSERT INTO attempts(id,exam_id,exam_version_id,user_id,state,started_at,total_questions,draw_round) VALUES (:attempt,:exam,:version,:user,'submitted',now(),1,2)",
                    "INSERT INTO attempt_items(id,attempt_id,question_id,\"order\",stem,choices,displayed_choice_ids,correct_choice_id,explanation,shuffle_locked) VALUES (:item,:attempt,:question,0,'[]','[]','[]',:choice,'[]',false)",
                ]
                for statement in statements:
                    connection.execute(text(statement), ids)
                next(m for m in modules if m.revision == '0012').upgrade()
                assert connection.execute(text('SELECT id,stem,stem_images FROM questions')).one() == (ids['question'], [{'text': 'Keep stem'}], [])
                assert connection.execute(text('SELECT id,content,images FROM choices')).one() == (ids['choice'], [{'text': 'Keep choice'}], [])
                assert connection.execute(text('SELECT id,stem_images FROM attempt_items')).one() == (ids['item'], [])
                assert connection.scalar(text('SELECT draw_round FROM attempts')) == 2
                assert connection.scalar(text('SELECT count(*) FROM information_schema.tables WHERE table_schema=:schema'), {'schema': schema}) == 17
        finally:
            transaction.rollback()
