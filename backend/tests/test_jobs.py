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
    with worker.advisory_lock(test_engine, worker.COORDINATOR_LOCK) as locked:
        assert locked
        assert worker.worker_main(once=True) == 0
        assert uploads.get('/api/v1/imports/' + job['id']).json()['state'] == 'queued'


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
    assert uploads.get('/api/v1/questions/' + question['id']).json()['stem'] == [{'text': 'Edited by user', 'bold': False, 'italic': False, 'underline': False, 'color': None, 'highlight': None}]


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


def test_retry_preserves_answer_entry_count_merge_preview_and_auto_apply(uploads, session, monkeypatch):
    from app.imports import worker
    from app.imports.models import ImportJob

    content = (
        'Chương 1: Khởi đầu\n'
        'Câu 1. Hỏi một?\nA. Một\nB. Hai\n'
        'Câu 2. Hỏi hai?\nA. Ba\nB. Bốn\n'
        'ĐÁP ÁN CHƯƠNG 1\n'
        '1. B\n'
        '2. A\n'
    ).encode()
    job = upload(uploads, data=content, name='with-answers.txt', role='questions').json()

    # Interrupt right after AnswerEntry rows are saved, before auto-apply finishes.
    orig_auto_apply = worker.auto_apply_document_answers

    def fail_once(*args, **kwargs):
        raise KeyboardInterrupt()

    monkeypatch.setattr(worker, 'auto_apply_document_answers', fail_once)
    interrupted = worker.run_job(UUID(job['id']))
    assert interrupted.state == 'interrupted'
    assert interrupted.answer_entry_count == 2

    retry_resp = uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': str(uuid4())})
    assert retry_resp.status_code == 202, retry_resp.text
    retry_job = retry_resp.json()
    assert retry_job['answer_entry_count'] == 2

    monkeypatch.setattr(worker, 'auto_apply_document_answers', orig_auto_apply)
    done = worker.run_job(UUID(retry_job['id']))
    assert done.state == 'succeeded'
    assert done.answer_entry_count == 2

    fetched = uploads.get(f"/api/v1/imports/{retry_job['id']}").json()
    assert fetched['answer_entry_count'] == 2

    listed = uploads.get(f"/api/v1/banks/{job['bank_id']}/imports").json()
    by_id = {item['id']: item for item in listed}
    assert by_id[retry_job['id']]['answer_entry_count'] == 2

    preview = uploads.post(f"/api/v1/banks/{job['bank_id']}/merge-preview", json={'import_id': retry_job['id']})
    assert preview.status_code == 200, preview.text
    assert len(preview.json()['rows']) == 2

    questions = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    by_num = {q['source_number']: q for q in questions}
    assert by_num['1']['correct_choice_id'] == by_num['1']['choices'][1]['id']
    assert by_num['2']['correct_choice_id'] == by_num['2']['choices'][0]['id']

    # Second retry after answers were already auto-merged must STILL keep answer_entry_count == 2.
    stored_retry = session.get(ImportJob, UUID(retry_job['id']))
    stored_retry.state = 'partial'
    session.commit()
    retry2 = uploads.post(f"/api/v1/imports/{retry_job['id']}/retry", json={'request_id': str(uuid4())}).json()
    assert retry2['answer_entry_count'] == 2
    done2 = worker.run_job(UUID(retry2['id']))
    assert done2.state == 'succeeded'
    assert done2.answer_entry_count == 2
    assert uploads.get(f"/api/v1/imports/{retry2['id']}").json()['answer_entry_count'] == 2


def test_import_status_reports_inline_answer_count_without_faking_answer_entries(uploads):
    from app.imports.worker import run_job

    content = (
        'Chương 1: Khởi đầu\n'
        'Câu 1. Một cộng một bằng mấy?\nA. Một\nB. Hai\nĐáp án: B\n'
        'Câu 2. Hai cộng hai bằng mấy?\nA. Bốn\nB. Năm\nĐáp án: A\n'
        'Câu 3. Chưa có đáp án?\nA. X\nB. Y\n'
    ).encode()
    q_job = upload(uploads, data=content, name='inline-answers.txt', role='questions').json()
    assert q_job['inline_answer_count'] == 0
    assert q_job['answer_entry_count'] == 0

    done = run_job(UUID(q_job['id']))
    assert done.state == 'succeeded'
    assert done.imported_count == 3
    assert done.answer_entry_count == 0
    assert done.inline_answer_count == 2

    fetched = uploads.get(f"/api/v1/imports/{q_job['id']}").json()
    assert fetched['answer_entry_count'] == 0
    assert fetched['inline_answer_count'] == 2

    key_job = upload(uploads, data='ĐÁP ÁN\n3. A'.encode(), name='key.txt',
                     bank=q_job['bank_id'], role='answer_key').json()
    run_job(UUID(key_job['id']))

    listed = uploads.get(f"/api/v1/banks/{q_job['bank_id']}/imports").json()
    by_id = {item['id']: item for item in listed}
    assert by_id[q_job['id']]['answer_entry_count'] == 0
    assert by_id[q_job['id']]['inline_answer_count'] == 2
    assert by_id[key_job['id']]['answer_entry_count'] == 1
    assert by_id[key_job['id']]['inline_answer_count'] == 0
