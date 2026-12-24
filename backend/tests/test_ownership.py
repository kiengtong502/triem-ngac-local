import re

import pytest

from importlib import util
from io import BytesIO
from pathlib import Path
from uuid import UUID, uuid4

from alembic.migration import MigrationContext
from alembic.operations import Operations
from reportlab.pdfgen import canvas
from sqlalchemy import event, select, text
from sqlalchemy.orm import Session

from test_auth import registration
from test_exams import create, publish, valid_bank
from test_matching import preview, seed


@pytest.fixture
def select_statements(test_engine):
    statements = []

    def capture(connection, cursor, statement, parameters, context, executemany):
        stripped = statement.lstrip()
        if stripped.startswith('SELECT') or stripped.startswith('BEGIN IMMEDIATE'):
            statements.append(statement)

    event.listen(test_engine, 'before_cursor_execute', capture)
    try:
        yield statements
    finally:
        event.remove(test_engine, 'before_cursor_execute', capture)


@pytest.mark.parametrize('operation', ['detail', 'preview', 'list', 'validate', 'publish'])
def test_question_reads_keep_choices_in_bank_scoped_statement(user_clients, select_statements, operation):
    owner, other = user_clients
    bank, question = valid_bank(owner)
    valid_bank(other)
    exam = create(owner, bank)
    select_statements.clear()

    question_path = f"/api/v1/questions/{question['id']}"
    if operation == 'detail':
        response = owner.get(question_path)
        assert response.json() == question
    elif operation == 'preview':
        response = owner.get(question_path + '/preview')
    elif operation == 'list':
        response = owner.get(f"/api/v1/banks/{bank['id']}/questions")
        assert response.json() == {'items': [question], 'total': 1}
    elif operation == 'validate':
        response = owner.post(f"/api/v1/exams/{exam['id']}/validate")
        assert response.json()['valid']
    else:
        response = publish(owner, exam)
        assert response.json()['status'] == 'published'
    assert response.status_code == 200, response.text

    choice_reads = [sql for sql in select_statements if re.search(r'\b(?:FROM|JOIN) choices\b', sql)]
    assert choice_reads
    for sql in choice_reads:
        assert re.search(r'\bFROM questions\b', sql)
        assert re.search(r'\bquestions\.bank_id\s*=', sql)


def test_question_update_resolves_bank_once_before_lock(user_clients, select_statements):
    owner, other = user_clients
    bank, question = valid_bank(owner)
    other_bank, other_question = valid_bank(other)
    select_statements.clear()

    updated = question | {'stem': [{'text': 'Updated by the owner'}]}
    response = owner.put(f"/api/v1/questions/{question['id']}", json={
        'revision': question['revision'], 'question': updated,
    })
    assert response.status_code == 200, response.text
    assert response.json()['stem'][0]['text'] == 'Updated by the owner'

    if any('FOR UPDATE' in sql for sql in select_statements):
        bank_lock = next(index for index, sql in enumerate(select_statements)
                         if 'FROM banks' in sql and 'FOR UPDATE' in sql)
    else:
        begin_idx = next(index for index, sql in enumerate(select_statements)
                         if sql.lstrip().startswith('BEGIN IMMEDIATE'))
        bank_lock = next(index for index in range(begin_idx + 1, len(select_statements))
                         if 'FROM banks' in select_statements[index])
    assert sum('FROM questions' in sql for sql in select_statements[:bank_lock]) == 1
    scoped_reads = [sql for sql in select_statements[bank_lock + 1:] if 'FROM questions' in sql]
    assert len(scoped_reads) == 2
    assert all(re.search(r'\bquestions\.bank_id\s*=', sql) for sql in scoped_reads)
    assert owner.get(f"/api/v1/banks/{bank['id']}").json()['revision'] == bank['revision'] + 1
    assert other.get(f"/api/v1/banks/{other_bank['id']}").json()['revision'] == other_bank['revision']
    assert other.get(f"/api/v1/questions/{other_question['id']}").json() == other_question


def test_question_transactions_in_different_banks_commit_and_roll_back_independently(user_clients, test_engine):
    from app.imports.schemas import QuestionDraft
    from app.library.service import save_question

    first, second = user_clients
    first_bank, first_question = valid_bank(first)
    second_bank, second_question = valid_bank(second)
    first_edit = QuestionDraft.model_validate(first_question | {'stem': [{'text': 'Rolled back'}]})
    second_edit = QuestionDraft.model_validate(second_question | {'stem': [{'text': 'Committed'}]})

    if test_engine.dialect.name == 'sqlite':
        with Session(test_engine) as pending:
            save_question(pending, UUID(first_bank['id']), first_edit, first_question['revision'])
            pending.rollback()
        with Session(test_engine) as committing:
            saved = save_question(committing, UUID(second_bank['id']), second_edit, second_question['revision'])
            committing.commit()
    else:
        with Session(test_engine) as pending, Session(test_engine) as committing:
            for db in (pending, committing):
                db.execute(text("SET LOCAL lock_timeout = '3s'"))
                db.execute(text("SET LOCAL statement_timeout = '5s'"))
            assert pending.scalar(text('SELECT pg_backend_pid()')) != committing.scalar(text('SELECT pg_backend_pid()'))

            save_question(pending, UUID(first_bank['id']), first_edit, first_question['revision'])
            saved = save_question(committing, UUID(second_bank['id']), second_edit, second_question['revision'])
            committing.commit()
            pending.rollback()

    first_path = f"/api/v1/questions/{first_question['id']}"
    second_path = f"/api/v1/questions/{second_question['id']}"
    assert first.get(first_path).json() == first_question
    assert second.get(second_path).json() == saved.model_dump(mode='json')
    assert first.get(second_path).status_code == 404
    assert second.get(first_path).status_code == 404


def test_unauthenticated_creator_endpoints_return_401(client):
    client.cookies.clear()
    for method, path, kwargs in [
        ('get', '/banks', {}), ('post', '/imports', {}),
        ('post', f'/banks/{uuid4()}/exams', {'json': {'scope_kind': 'whole_bank'}}),
        ('get', f'/exams/{uuid4()}', {}),
    ]:
        assert getattr(client, method)('/api/v1' + path, **kwargs).status_code == 401


def test_cross_user_idor_blocked_across_all_resources(client, session, tmp_path, monkeypatch):
    from app.config import get_settings
    from app.imports.models import SourceDocument, MergeOperation
    monkeypatch.setenv('DATA_DIR', str(tmp_path))
    get_settings.cache_clear()
    assert registration(client).status_code == 201
    bank, question = valid_bank(client)
    pdf = BytesIO()
    page = canvas.Canvas(pdf)
    page.drawString(40, 700, 'Question source')
    page.save()
    request_id = str(uuid4())
    upload_fields = {'role': 'questions', 'request_id': request_id, 'bank_id': bank['id']}
    job = client.post('/api/v1/imports', data=upload_fields,
                      files={'file': ('source.pdf', pdf.getvalue(), 'application/pdf')})
    assert job.status_code == 202, job.text
    job = job.json()
    document = session.scalar(select(SourceDocument).where(SourceDocument.bank_id == UUID(bank['id'])))
    merge = MergeOperation(bank_id=UUID(bank['id']), import_job_id=UUID(job['id']), state='preview',
                           preview_bank_revision=bank['revision'], preview_rows=[])
    session.add(merge)
    session.commit()
    exam = publish(client, create(client, bank)).json()
    attempt = client.post(f"/api/v1/exams/{exam['id']}/attempts").json()
    assert client.get(f'/api/v1/sources/{document.id}/pages/1.png').status_code == 200
    assert registration(client).status_code == 201
    assert client.get('/api/v1/banks').json() == []
    checks = [
        ('get', f"/banks/{bank['id']}", None),
        ('patch', f"/banks/{bank['id']}", {'revision': bank['revision'], 'title': 'stolen'}),
        ('delete', f"/banks/{bank['id']}", None),
        ('get', f"/banks/{bank['id']}/questions", None),
        ('post', f"/banks/{bank['id']}/questions", {'bank_revision': bank['revision'], 'question': question}),
        ('post', f"/banks/{bank['id']}/restructure", {'bank_revision': bank['revision'],
            'question_ids': [question['id']], 'source_block_ids': [], 'replacements': [question]}),
        ('post', f"/banks/{bank['id']}/chapters", {'bank_revision': bank['revision'], 'title': 'stolen'}),
        ('patch', f"/chapters/{bank['chapters'][0]['id']}", {'bank_revision': bank['revision'], 'title': 'stolen', 'order': 0}),
        ('get', f"/questions/{question['id']}", None),
        ('put', f"/questions/{question['id']}", {'revision': question['revision'], 'question': question}),
        ('get', f"/questions/{question['id']}/preview", None),
        ('get', f"/imports/{job['id']}", None),
        ('post', f"/imports/{job['id']}/retry", {'request_id': str(uuid4())}),
        ('get', f"/banks/{bank['id']}/imports", None),
        ('get', f"/banks/{bank['id']}/unclassified", None),
        ('get', f'/sources/{document.id}/blocks', None),
        ('get', f'/sources/{document.id}/pages/1.png', None),
        ('post', f"/banks/{bank['id']}/merge-preview", {'import_id': job['id']}),
        ('post', f"/banks/{bank['id']}/merge", {'preview_id': str(merge.id), 'bank_revision': bank['revision'], 'resolutions': []}),
        ('post', f'/merge-operations/{merge.id}/undo-preview', {'bank_revision': bank['revision']}),
        ('post', f'/merge-operations/{merge.id}/undo', {'bank_revision': bank['revision'], 'resolutions': []}),
        ('get', f"/exams/{exam['id']}", None),
        ('patch', f"/exams/{exam['id']}", {'revision': exam['revision'], 'title': 'stolen'}),
        ('delete', f"/exams/{exam['id']}", None),
        ('post', f"/exams/{exam['id']}/publish", {'revision': exam['revision']}),
        ('post', f"/exams/{exam['id']}/validate", None),
        ('get', f"/banks/{bank['id']}/exams", None),
        ('post', f"/banks/{bank['id']}/exams", {'scope_kind': 'whole_bank'}),
        ('get', f"/exams/{exam['id']}/attempts", None),
        ('post', f"/exams/{exam['id']}/attempts", None),
        ('get', f"/attempts/{attempt['id']}", None),
        ('get', f"/attempts/{attempt['id']}/creator-result", None),
        ('get', f"/attempts/{attempt['id']}/result", None),
        ('post', f"/attempts/{attempt['id']}/submit", None),
        ('put', f"/attempts/{attempt['id']}/answers/{attempt['items'][0]['id']}", {'selected_choice_id': question['choices'][0]['id']}),
        ('post', f"/attempts/{attempt['id']}/items/{attempt['items'][0]['id']}/check", None),
    ]
    for method, path, body in checks:
        response = getattr(client, method)('/api/v1' + path, **({'json': body} if body is not None else {}))
        assert response.status_code in (403, 404), (method, path, response.status_code, response.text)
    # Cross-user request-id replay and bank uploads must not return another user's job.
    response = client.post('/api/v1/imports', data=upload_fields,
                           files={'file': ('source.pdf', pdf.getvalue(), 'application/pdf')})
    assert response.status_code == 404
    # A replay without bank_id also traverses the global request-id lookup.
    response = client.post('/api/v1/imports', data={'role': 'questions', 'request_id': request_id},
                           files={'file': ('source.pdf', pdf.getvalue(), 'application/pdf')})
    assert response.status_code == 404
    get_settings.cache_clear()


def test_independent_users_keep_separate_banks_and_access_settings(user_clients):
    owner, other = user_clients
    bank, _ = valid_bank(owner)
    assert other.get('/api/v1/banks').json() == []
    assert other.get(f"/api/v1/banks/{bank['id']}").status_code == 404
    exam = create(owner, bank, settings={'access_mode': 'name_required'})
    assert exam['access_mode'] == exam['settings']['access_mode'] == 'name_required'
    response = owner.patch(f"/api/v1/exams/{exam['id']}", json={
        'revision': exam['revision'], 'settings': {'access_mode': 'anonymous'}})
    assert response.status_code == 200
    assert response.json()['access_mode'] == response.json()['settings']['access_mode'] == 'anonymous'


@pytest.mark.parametrize('reference', ['chapter_create', 'chapter_update', 'restructure_question',
                                       'matching_import', 'matching_chapter', 'merge_preview',
                                       'requested_merge_target', 'requested_merge_entry',
                                       'stale_merge_target', 'stale_merge_entry'])
def test_nested_bank_references_hide_foreign_resources(user_clients, session, reference):
    owner, other = user_clients
    bank, [question], job, entry = seed(owner, session)
    foreign_bank, [foreign_question], foreign_job, foreign_entry = seed(other, session)
    own_chapter = bank['chapters'][0]['id']
    foreign_chapter = foreign_bank['chapters'][0]['id']
    bank_path = f"/api/v1/banks/{bank['id']}"
    revision = bank['revision']

    if reference == 'chapter_create':
        new_question = {**question, 'id': str(uuid4())}
        call = lambda value: owner.post(bank_path + '/questions', json={
            'bank_revision': revision, 'question': {**new_question, 'chapter_id': value}})
        foreign = foreign_chapter
    elif reference == 'chapter_update':
        call = lambda value: owner.put(f"/api/v1/questions/{question['id']}", json={
            'revision': question['revision'], 'question': {**question, 'chapter_id': value}})
        foreign = foreign_chapter
    elif reference == 'restructure_question':
        call = lambda value: owner.post(bank_path + '/restructure', json={
            'bank_revision': revision, 'question_ids': [question['id'], value],
            'source_block_ids': [], 'replacements': [question]})
        foreign = foreign_question['id']
    elif reference == 'matching_import':
        call = lambda value: owner.post(bank_path + '/merge-preview', json={
            'import_id': value, 'scope_chapter_id': own_chapter})
        foreign = str(foreign_job.id)
    elif reference == 'matching_chapter':
        call = lambda value: owner.post(bank_path + '/merge-preview', json={
            'import_id': str(job.id), 'scope_chapter_id': value})
        foreign = foreign_chapter
    elif reference == 'merge_preview':
        call = lambda value: owner.post(bank_path + '/merge', json={
            'preview_id': value, 'bank_revision': revision, 'resolutions': []})
        foreign = preview(other, foreign_bank, foreign_job)['id']
    elif reference in {'requested_merge_target', 'requested_merge_entry'}:
        owned_preview = preview(owner, bank, job)
        field = 'question_id' if reference == 'requested_merge_target' else 'entry_id'
        resolution = {'entry_id': str(entry.id), 'question_id': question['id'], 'action': 'apply'}
        call = lambda value: owner.post(bank_path + '/merge', json={
            'preview_id': owned_preview['id'], 'bank_revision': revision,
            'resolutions': [{**resolution, field: value}]})
        foreign = foreign_question['id'] if field == 'question_id' else str(foreign_entry.id)
    else:
        from app.imports.models import MergeOperation

        def call(value):
            # Seed inconsistent preview state to exercise the second lookup after candidate validation.
            entry_id = value if reference == 'stale_merge_entry' else str(entry.id)
            target = value if reference == 'stale_merge_target' else question['id']
            operation = MergeOperation(bank_id=UUID(bank['id']), import_job_id=job.id,
                                       state='preview', preview_bank_revision=revision,
                                       preview_rows=[{'entry_id': entry_id, 'candidate_question_ids': [target]}])
            session.add(operation)
            session.commit()
            return owner.post(bank_path + '/merge', json={
                'preview_id': str(operation.id), 'bank_revision': revision,
                'resolutions': [{'entry_id': entry_id, 'action': 'apply', 'question_id': target}]})

        foreign = foreign_question['id'] if reference == 'stale_merge_target' else str(foreign_entry.id)

    missing = call(str(uuid4()))
    denied = call(foreign)
    body_validation = {'chapter_create', 'chapter_update', 'requested_merge_target', 'requested_merge_entry'}
    expected = 422 if reference in body_validation else 404
    assert denied.status_code == missing.status_code == expected
    assert denied.json() == missing.json()
    assert owner.get(bank_path).json()['revision'] == revision


@pytest.mark.parametrize('collision', [False, True], ids=['ordinary', 'collision'])
def test_legacy_data_migration_0009_preserves_existing_banks(tmp_path, collision):
    from datetime import datetime, timedelta, timezone
    import sqlalchemy as sa
    from app.db import UTCDateTime, build_engine

    db_path = tmp_path / f'migration_0009_{uuid4().hex}.db'
    engine = build_engine(f'sqlite:///{db_path.as_posix()}')
    versions = Path(__file__).resolve().parents[1] / 'migrations' / 'versions'
    try:
        with engine.connect() as connection:
            connection.exec_driver_sql('PRAGMA foreign_keys=OFF')
            context = MigrationContext.configure(connection, opts={'render_as_batch': True})
            modules = []
            for path in sorted(versions.glob('*.py')):
                spec = util.spec_from_file_location(path.stem, path)
                module = util.module_from_spec(spec)
                spec.loader.exec_module(module)
                modules.append(module)
            with Operations.context(context):
                for module in modules:
                    if module.revision <= '0008':
                        module.upgrade()
                ownership = next(m for m in modules if m.revision == '0009')
                # Empty installations must not receive a fake user.
                ownership.upgrade()
                assert connection.scalar(text('SELECT count(*) FROM users')) == 0
                ownership.downgrade()
                if collision:
                    from secrets import token_urlsafe
                    from app.auth.security import hash_password, hash_token, verify_password
                    from app.auth.service import get_user_by_session_token

                    account_id, session_id = uuid4(), uuid4()
                    password, token = token_urlsafe(24), token_urlsafe(32)
                    password_hash = hash_password(password)
                    connection.execute(text("""
                        INSERT INTO users (id,email,display_name,password_hash)
                        VALUES (:id,'local@triemngac.local','Existing account',:hash)
                    """).bindparams(sa.bindparam('id', type_=sa.Uuid())), {'id': account_id, 'hash': password_hash})
                    connection.execute(text("""
                        INSERT INTO user_sessions (id,user_id,token_hash,expires_at)
                        VALUES (:id,:user_id,:hash,:expires_at)
                    """).bindparams(
                        sa.bindparam('id', type_=sa.Uuid()),
                        sa.bindparam('user_id', type_=sa.Uuid()),
                        sa.bindparam('expires_at', type_=UTCDateTime()),
                    ), {'id': session_id, 'user_id': account_id, 'hash': hash_token(token),
                        'expires_at': datetime.now(timezone.utc) + timedelta(days=1)})
                    before_account = connection.execute(text('SELECT * FROM users')).one()
                    before_session = connection.execute(text('SELECT * FROM user_sessions')).one()
                bank_id, exam_id = uuid4(), uuid4()
                connection.execute(
                    text('INSERT INTO banks (id,title) VALUES (:id, :title)').bindparams(sa.bindparam('id', type_=sa.Uuid())),
                    {'id': bank_id, 'title': 'Legacy bank'},
                )
                connection.execute(
                    text("INSERT INTO exams (id,bank_id,title,scope_kind,draw_mode,settings) VALUES (:id,:bank,'Legacy exam','whole_bank','fixed','{}')")
                    .bindparams(sa.bindparam('id', type_=sa.Uuid()), sa.bindparam('bank', type_=sa.Uuid())),
                    {'id': exam_id, 'bank': bank_id},
                )
                ownership.upgrade()
                connection.commit()
                connection.exec_driver_sql('PRAGMA foreign_keys=ON')
                assert connection.exec_driver_sql('PRAGMA foreign_key_check').fetchall() == []
                row = connection.execute(text('SELECT b.id,b.title,e.id,e.title,u.id,u.email,u.password_hash FROM banks b JOIN exams e ON e.bank_id=b.id JOIN users u ON u.id=b.owner_id AND u.id=e.owner_id')).one()
                assert (UUID(row[0]), row[1], UUID(row[2]), row[3]) == (bank_id, 'Legacy bank', exam_id, 'Legacy exam')
                disabled = row.password_hash == '!disabled'
                assert disabled
                if collision:
                    assert UUID(row[4]) != account_id
                    assert row.email != 'local@triemngac.local'
                    account_preserved = connection.execute(
                        text('SELECT * FROM users WHERE id=:id').bindparams(sa.bindparam('id', type_=sa.Uuid())),
                        {'id': account_id},
                    ).one() == before_account
                    session_preserved = connection.execute(text('SELECT * FROM user_sessions')).one() == before_session
                    assert account_preserved and session_preserved
                    assert connection.scalar(text('SELECT count(*) FROM users')) == 2
                    with Session(bind=connection) as db_session:
                        original = get_user_by_session_token(db_session, token)
                        assert original.id == account_id
                        credential_preserved = verify_password(password, original.password_hash)
                        assert credential_preserved
                else:
                    assert row.email == 'local@triemngac.local'
    finally:
        engine.dispose()


@pytest.fixture
def client(raw_client):
    return raw_client
