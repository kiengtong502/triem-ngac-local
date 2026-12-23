from io import BytesIO
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select


QUESTION = b'1. First question\nA. One\nB. Two\n2. Second question\nA. Three\nB. Four\n'


@pytest.fixture
def uploads(client, tmp_path, monkeypatch):
    from app.config import get_settings
    monkeypatch.setenv('DATA_DIR', str(tmp_path))
    get_settings.cache_clear()
    yield client
    get_settings.cache_clear()


def upload(client, data=QUESTION, name='questions.txt', bank=None, request=None, role='questions'):
    fields = {'role': role, 'request_id': str(request or uuid4())}
    if bank:
        fields['bank_id'] = str(bank)
    return client.post('/api/v1/imports', data=fields, files={'file': (name, data, 'application/octet-stream')})


def test_upload_idempotency(uploads):
    request = uuid4()
    first = upload(uploads, request=request)
    assert first.status_code == 202
    second = upload(uploads, request=request)
    assert second.json()['id'] == first.json()['id']
    changed_payload = upload(uploads, data=QUESTION + b'changed', request=request)
    assert changed_payload.status_code == 409
    assert uploads.get('/api/v1/imports/' + first.json()['id']).json() == first.json()


def test_delete_bank_cascades_and_removes_uploads(uploads, session, tmp_path):
    from app.imports.models import AnswerEntry, ImportJob, MergeOperation, SourceBlock, SourceDocument
    from app.imports.worker import run_job
    from app.library.models import Bank, Chapter, Choice, Question
    result = upload(uploads).json()
    bank_id = result['bank_id']
    run_job(UUID(result['id']))
    document = session.scalar(select(SourceDocument))
    path = tmp_path / document.storage_relpath
    assert path.exists()
    chapter = session.scalar(select(Chapter))
    session.add(AnswerEntry(id=uuid4(), bank_id=UUID(bank_id), import_job_id=UUID(result['id']),
                           document_id=document.id, source_number='1', choice_label='A',
                           explanation=[], source_refs=[]))
    session.add(MergeOperation(bank_id=UUID(bank_id), import_job_id=UUID(result['id']),
                              scope_chapter_id=chapter.id, state='preview', preview_bank_revision=1,
                              preview_rows=[]))
    session.commit()
    assert uploads.delete(f'/api/v1/banks/{bank_id}').status_code == 204
    assert uploads.get(f'/api/v1/banks/{bank_id}').status_code == 404
    for model in (Bank, Chapter, Choice, Question, SourceDocument, SourceBlock, ImportJob, AnswerEntry, MergeOperation):
        assert session.scalar(select(func.count()).select_from(model)) == 0
    assert not path.exists()
    assert not path.parent.exists()
    response = uploads.delete(f'/api/v1/banks/{bank_id}')
    assert response.status_code == 404
    assert set(response.json()) == {'code', 'message', 'details'}


def test_delete_upload_cleanup_rejects_outside_paths(uploads, tmp_path):
    from app.imports.storage import delete_stored_uploads
    outside = tmp_path.parent / f'{uuid4()}.txt'
    outside.write_text('keep', encoding='utf-8')
    try:
        for path in (str(outside), f'../{outside.name}', '.'):
            with pytest.raises(ValueError):
                delete_stored_uploads([path])
        assert outside.read_text(encoding='utf-8') == 'keep'
    finally:
        outside.unlink()


def test_delete_bank_keeps_upload_when_commit_fails(uploads, session, tmp_path, monkeypatch):
    from app.imports.models import SourceDocument
    result = upload(uploads).json()
    document = session.scalar(select(SourceDocument))
    path = tmp_path / document.storage_relpath

    def failed_commit():
        raise RuntimeError('commit failed')

    monkeypatch.setattr(session, 'commit', failed_commit)
    with pytest.raises(RuntimeError, match='commit failed'):
        uploads.delete(f"/api/v1/banks/{result['bank_id']}")
    assert path.exists()
    assert uploads.get(f"/api/v1/banks/{result['bank_id']}").status_code == 200


def test_same_name_different_bytes(uploads, session):
    from app.imports.models import SourceDocument
    from app.imports.worker import run_job
    first = upload(uploads).json()
    bank = first['bank_id']
    assert run_job(UUID(first['id'])).imported_count == 2
    second = upload(uploads, bank=bank).json()
    assert second['id'] == first['id']
    changed = upload(uploads, data=QUESTION.replace(b'First', b'Different'), bank=bank).json()
    assert changed['id'] != first['id']
    assert session.scalar(select(func.count()).select_from(SourceDocument)) == 2
    assert uploads.get(f'/api/v1/banks/{bank}').json()['question_count'] == 2
    assert len(uploads.get(f'/api/v1/banks/{bank}').json()['sources']) == 2


def test_concurrent_upload_idempotency(uploads):
    from concurrent.futures import ThreadPoolExecutor
    from fastapi.testclient import TestClient
    from app.main import create_app
    request = uuid4()
    def send(_):
        with TestClient(create_app()) as independent:
            independent.cookies.update(uploads.cookies)
            return upload(independent, request=request)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.map(send, range(2))
    assert first.status_code == second.status_code == 202
    assert first.json()['id'] == second.json()['id']
    assert len(uploads.get('/api/v1/banks').json()) == 1


def test_deduplicated_request_alias_conflicts(uploads):
    first = upload(uploads).json()
    request = uuid4()
    second = upload(uploads, bank=first['bank_id'], request=request)
    assert second.status_code == 202
    assert second.json()['id'] == first['id']
    assert upload(uploads, bank=first['bank_id'], request=request, data=QUESTION + b'changed').status_code == 409


def test_file_size_and_signature(uploads, tmp_path, monkeypatch):
    from app.config import get_settings
    from app.imports.storage import store_upload, resolve_stored_path
    monkeypatch.setenv('MAX_UPLOAD_BYTES', '64')
    get_settings.cache_clear()
    for name, content in [('large.txt', b'x' * 65), ('fake.pdf', b'not pdf'),
                          ('old.doc', b'PK\x03\x04'), ('fake.docx', b'PK\x03\x04'),
                          ('binary.txt', b'\xff\x00'), ('fake.txt', b'%PDF-1.7\n'),
                          ('broken.pdf', b'%PDF-1.7\nbroken')]:
        assert upload(uploads, data=content, name=name).status_code in (413, 422)
    assert uploads.get('/api/v1/banks').json() == []
    assert not list(tmp_path.rglob('*.*'))
    with pytest.raises(ValueError):
        resolve_stored_path('../outside')
    with pytest.raises(ValueError):
        resolve_stored_path(str(tmp_path.parent / 'outside'))
    # A hostile name never contributes to the disk path.
    from reportlab.pdfgen.canvas import Canvas
    buf = BytesIO()
    c = Canvas(buf)
    c.drawString(30, 750, 'safe')
    c.save()
    monkeypatch.setenv('MAX_UPLOAD_BYTES', '50000')
    get_settings.cache_clear()
    stored = store_upload(BytesIO(buf.getvalue()), '../../evil.pdf', 'questions', uuid4())
    assert stored.path.is_relative_to(tmp_path)
    assert 'evil' not in stored.relpath


def test_answer_key_requires_bank(uploads):
    assert upload(uploads, role='answer_key').status_code == 422
    assert upload(uploads, role='answer_key', bank=uuid4()).status_code == 404


def test_database_failure_removes_new_file(uploads, session, monkeypatch, tmp_path):
    from sqlalchemy.exc import OperationalError
    def fail():
        raise OperationalError('commit', {}, Exception('offline'))
    monkeypatch.setattr(session, 'commit', fail)
    assert upload(uploads).status_code == 503
    assert not list(tmp_path.rglob('*.*'))
    assert uploads.get('/api/v1/banks').json() == []
