from uuid import UUID, uuid4
import subprocess
import sys

from sqlalchemy import func, select, text

from test_uploads import QUESTION, upload, uploads


def test_worker_interrupted_preserves_progress(uploads, session, monkeypatch):
    from app.imports import worker
    from app.imports.models import ImportJob, SourceBlock, SourceDocument
    from app.library.models import Question
    job = upload(uploads).json()
    original = worker.import_question_group
    calls = 0
    def interrupt(*args, **kwargs):
        nonlocal calls
        calls += 1
        result = original(*args, **kwargs)
        if calls == 2:
            raise KeyboardInterrupt()
        return result
    monkeypatch.setattr(worker, 'import_question_group', interrupt)
    status = worker.run_job(UUID(job['id']))
    assert status.state == 'interrupted'
    assert status.imported_count == 1
    assert session.scalar(select(func.count()).select_from(Question)) == 1
    assert session.scalar(select(func.count()).select_from(SourceBlock)) == 6
    assert worker.worker_main(once=True) == 0
    assert session.scalar(select(func.count()).select_from(Question)) == 1
    request = str(uuid4())
    retry = uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': request})
    assert retry.status_code == 202
    assert uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': request}).json()['id'] == retry.json()['id']
    monkeypatch.setattr(worker, 'import_question_group', original)
    done = worker.run_job(UUID(retry.json()['id']))
    assert done.state == 'succeeded'
    assert done.imported_count == 2
    assert done.issue_count == 2
    session.expire_all()
    assert session.scalar(select(func.count()).select_from(Question)) == 2
    assert session.scalar(select(func.count()).select_from(SourceDocument)) == 1
    assert session.scalar(select(func.count()).select_from(SourceBlock)) == 6
    assert session.get(ImportJob, UUID(retry.json()['id'])).document_id == session.get(ImportJob, UUID(job['id'])).document_id
    assert uploads.post(f"/api/v1/imports/{retry.json()['id']}/retry", json={'request_id': str(uuid4())}).status_code == 409


def test_answer_entries_do_not_apply_answers(uploads, session):
    from app.imports.models import AnswerEntry
    from app.imports.worker import run_job
    job = upload(uploads).json()
    run_job(UUID(job['id']))
    key = upload(uploads, data='ĐÁP ÁN\n1. A\n2. B'.encode(), bank=job['bank_id'], role='answer_key').json()
    assert run_job(UUID(key['id'])).state == 'succeeded'
    entries = session.scalars(select(AnswerEntry)).all()
    assert {e.choice_label for e in entries} == {'A', 'B'}
    questions = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert all(q['correct_choice_id'] is None for q in questions)


def test_worker_subprocess_and_health(uploads):
    from app.config import get_settings
    import os
    job = upload(uploads).json()
    env = dict(os.environ, DATABASE_URL=get_settings().database_url.get_secret_value())
    proc = subprocess.Popen([sys.executable, '-m', 'app.imports.worker', '--once'], env=env)
    try:
        assert uploads.get('/api/v1/health').status_code == 200
        assert proc.wait(timeout=30) == 0
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()
    assert uploads.get('/api/v1/imports/' + job['id']).json()['state'] == 'succeeded'


def test_timeout_marks_job_and_only_queued_jobs_run(uploads, monkeypatch):
    from app.imports import worker
    job = upload(uploads).json()
    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired(args[0], .01)
    monkeypatch.setattr(worker.subprocess, 'run', timeout)
    assert worker.worker_main(once=True) == 0
    status = uploads.get('/api/v1/imports/' + job['id']).json()
    assert status['state'] == 'failed'
    assert status['error_code'] == 'job_timeout'
    assert worker.worker_main(once=True) == 0


def test_edited_title_survives_import(uploads):
    from app.imports import worker
    job = upload(uploads).json()
    bank = uploads.get('/api/v1/banks/' + job['bank_id']).json()
    assert uploads.patch('/api/v1/banks/' + job['bank_id'], json={'revision': bank['revision'], 'title': 'User title'}).status_code == 200
    assert worker.run_job(UUID(job['id'])).state == 'succeeded'
    assert uploads.get('/api/v1/banks/' + job['bank_id']).json()['title'] == 'User title'


def test_coordinator_advisory_lock_excludes_second_worker(uploads, test_engine):
    from app.imports import worker
    job = upload(uploads).json()
    with test_engine.connect() as connection:
        assert connection.scalar(text('SELECT pg_try_advisory_lock(:key)'), {'key': worker.COORDINATOR_LOCK})
        connection.commit()
        try:
            assert worker.worker_main(once=True) == 0
            assert uploads.get('/api/v1/imports/' + job['id']).json()['state'] == 'queued'
        finally:
            connection.execute(text('SELECT pg_advisory_unlock(:key)'), {'key': worker.COORDINATOR_LOCK})
            connection.commit()


def test_real_subprocess_timeout(uploads, monkeypatch):
    from app.config import get_settings
    from app.imports.worker import worker_main
    monkeypatch.setenv('JOB_TIMEOUT_SECONDS', '0.001')
    get_settings.cache_clear()
    job = upload(uploads).json()
    assert worker_main(once=True) == 0
    result = uploads.get('/api/v1/imports/' + job['id']).json()
    assert result['state'] == 'failed'
    assert result['error_code'] == 'job_timeout'


def test_restart_marks_stale_running_without_replaying(uploads, session):
    from app.imports.models import ImportJob
    from app.imports.worker import worker_main
    job = upload(uploads).json()
    session.get(ImportJob, UUID(job['id'])).state = 'running'
    session.commit()
    assert worker_main(once=True) == 0
    result = uploads.get('/api/v1/imports/' + job['id']).json()
    assert result['state'] == 'interrupted' and result['imported_count'] == 0


def test_retry_preserves_edited_completed_question(uploads, monkeypatch):
    from app.imports import worker
    original = worker.import_question_group
    calls = 0
    def interrupt(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise KeyboardInterrupt()
        return original(*args, **kwargs)
    monkeypatch.setattr(worker, 'import_question_group', interrupt)
    job = upload(uploads).json()
    worker.run_job(UUID(job['id']))
    question = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items'][0]
    question['stem'] = [{'text': 'Edited by user'}]
    assert uploads.put('/api/v1/questions/' + question['id'], json={'revision': question['revision'], 'question': question}).status_code == 200
    retry = uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': str(uuid4())}).json()
    monkeypatch.setattr(worker, 'import_question_group', original)
    assert worker.run_job(UUID(retry['id'])).state == 'succeeded'
    assert uploads.get('/api/v1/questions/' + question['id']).json()['stem'] == [{'text': 'Edited by user', 'bold': False, 'underline': False, 'color': None, 'highlight': None}]


def test_import_status_and_bank_imports_listing(uploads):
    from app.imports.worker import run_job

    q_job = upload(uploads, name='de-thi.txt').json()
    assert q_job['role'] == 'questions'
    assert q_job['filename'] == 'de-thi.txt'
    assert q_job['answer_entry_count'] == 0
    run_job(UUID(q_job['id']))

    q_status = uploads.get(f"/api/v1/imports/{q_job['id']}").json()
    assert q_status['role'] == 'questions'
    assert q_status['filename'] == 'de-thi.txt'
    assert q_status['imported_count'] == 2
    assert q_status['answer_entry_count'] == 0

    key1 = upload(uploads, data='ĐÁP ÁN\n1. A\n2. B'.encode(), name='dap-an-1.txt',
                  bank=q_job['bank_id'], role='answer_key').json()
    run_job(UUID(key1['id']))
    key2 = upload(uploads, data='ĐÁP ÁN\n1. A'.encode(), name='dap-an-2.txt',
                  bank=q_job['bank_id'], role='answer_key').json()
    run_job(UUID(key2['id']))

    key1_status = uploads.get(f"/api/v1/imports/{key1['id']}").json()
    assert key1_status['role'] == 'answer_key'
    assert key1_status['filename'] == 'dap-an-1.txt'
    assert key1_status['imported_count'] == 0
    assert key1_status['answer_entry_count'] == 2

    all_resp = uploads.get(f"/api/v1/banks/{q_job['bank_id']}/imports")
    assert all_resp.status_code == 200, all_resp.text
    all_items = all_resp.json()
    assert [item['id'] for item in all_items] == [key2['id'], key1['id'], q_job['id']]

    keys_resp = uploads.get(f"/api/v1/banks/{q_job['bank_id']}/imports", params={'role': 'answer_key'})
    assert keys_resp.status_code == 200, keys_resp.text
    keys_items = keys_resp.json()
    assert [(item['id'], item['filename'], item['answer_entry_count']) for item in keys_items] == [
        (key2['id'], 'dap-an-2.txt', 1),
        (key1['id'], 'dap-an-1.txt', 2),
    ]

    assert uploads.get(f'/api/v1/banks/{uuid4()}/imports').status_code == 404
