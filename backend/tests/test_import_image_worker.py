from io import BytesIO
from uuid import UUID, uuid4

from docx import Document
import pytest
from sqlalchemy import select, func

from test_import_image_docx import png
from test_uploads import uploads


def test_answer_tables_merge_through_real_upload_worker_and_chapter_scoped_flow(uploads, session, tmp_path):
    from app.imports.worker import run_job
    from app.imports.models import AnswerEntry, ImportJob
    from test_import_image_pdf import answer_tables_pdf
    from test_matching import preview
    from test_merge import apply
    document = Document()
    for chapter in (1, 2):
        document.add_paragraph(f'Chương {chapter}. Synthetic')
        for number in (1, 2, 3):
            document.add_paragraph(f'Câu {number}. Synthetic question')
            for label in 'ABCD':
                document.add_paragraph(f'{label}. Option {label}')
    stream = BytesIO()
    document.save(stream)
    response = uploads.post('/api/v1/imports', files={'file': ('questions.docx', stream.getvalue())},
                            data={'request_id': str(uuid4()), 'role': 'questions'})
    assert response.status_code == 202
    questions_job = response.json()
    assert run_job(UUID(questions_job['id'])).imported_count == 6
    bank_id = questions_job['bank_id']
    before = uploads.get(f'/api/v1/banks/{bank_id}/questions').json()['items']
    assert len(before) == 6 and all(q['correct_choice_id'] is None for q in before)
    path = tmp_path / 'answer-tables.pdf'
    answer_tables_pdf(path)
    response = uploads.post('/api/v1/imports', files={'file': (path.name, path.read_bytes())},
                            data={'request_id': str(uuid4()), 'role': 'answer_key', 'bank_id': bank_id})
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded' and result.imported_count == 0 and result.answer_entry_count == 6
    assert result.image_counts == {} and result.image_discovery['complete']
    entries = session.scalars(select(AnswerEntry).where(AnswerEntry.import_job_id == UUID(job['id']))).all()
    assert len(entries) == 6 and all(e.source_refs for e in entries)
    bank = uploads.get(f'/api/v1/banks/{bank_id}').json()
    chapters = {c['id']: c['title'].split('.')[0] for c in bank['chapters']}
    expected_keys = {'Chương 1': 'ACB', 'Chương 2': 'BAD'}
    question_by_key = {(chapters[q['chapter_id']], q['source_number']): q for q in before}
    entry_by_id = {str(e.id): e for e in entries}
    p = preview(uploads, bank, session.get(ImportJob, UUID(job['id'])))
    assert len(p['rows']) == 6 and all(row['status'] == 'matched' for row in p['rows'])
    for row in p['rows']:
        entry = entry_by_id[row['entry_id']]
        q = question_by_key[(entry.chapter_hint, entry.source_number)]
        assert row['candidate_question_ids'] == [q['id']]
        assert row['proposed_choice_id'] == q['choices'][ord(entry.choice_label) - ord('A')]['id']
    merged = apply(uploads, bank, p, [{'entry_id': row['entry_id'], 'action': 'apply'} for row in p['rows']])
    assert merged.status_code == 200, merged.text
    after = uploads.get(f'/api/v1/banks/{bank_id}/questions').json()['items']
    assert [q['id'] for q in after] == [q['id'] for q in before]
    for q in after:
        chapter, index = chapters[q['chapter_id']], int(q['source_number']) - 1
        assert q['correct_choice_id'] == q['choices'][ord(expected_keys[chapter][index]) - ord('A')]['id']
        assert ''.join(r['text'] for r in q['explanation']) == (['Lý do một', 'Lý do hai', 'Lý do ba'][index] if chapter == 'Chương 2' else '')
        assert not any(i['code'] == 'missing_answer' for i in q['issues'])


@pytest.mark.parametrize('layout', ['grid', 'horizontal', 'mixed'])
def test_pdf_auto_attach_geometry_targets_and_revisions(uploads, session, tmp_path, layout):
    from app.imports.worker import run_job
    from test_import_image_pdf import choice_layout_pdf, fullwidth_above_columns_pdf
    path = tmp_path / 'geometry.pdf'
    if layout == 'mixed':
        fullwidth_above_columns_pdf(path)
    else:
        choice_layout_pdf(path, layout)
    response = uploads.post('/api/v1/imports', files={'file': (path.name, path.read_bytes())},
                            data={'request_id': str(uuid4()), 'role': 'questions'})
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    count = 3 if layout == 'mixed' else 4
    assert result.state == 'succeeded' and result.image_counts == {'applied': count}
    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    assert [c['source_order'] for c in candidates] == list(range(count))
    for i, candidate in enumerate(candidates):
        q = qs[i] if layout == 'mixed' else qs[0]
        choice = None if layout == 'mixed' else q['choices'][i]
        assert candidate['applied_targets'] == [{'question_id': q['id'], 'choice_id': choice['id'] if choice else None}]
        refs = choice['images'] if choice else q['stem_images']
        assert refs == [{'asset_id': candidate['asset_id'], 'alt': f'Hình lựa chọn {chr(65+i)}' if choice else f'Hình minh họa câu {i+1}'}]
        assert q['revision'] == (2 if layout == 'mixed' else 5)
        if choice:
            from app.library.models import Choice
            assert session.get(Choice, UUID(choice['id']), populate_existing=True).revision == 2
    if layout != 'mixed':
        assert qs[0]['stem_images'] == [] and qs[1]['stem_images'] == []


def context_pdf(path):
    from pathlib import Path
    from reportlab.pdfgen import canvas
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    font = next((p for p in [Path('C:/Windows/Fonts/arial.ttf'), Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'), Path('/Library/Fonts/Arial.ttf')] if p.exists()), None)
    assert font is not None, 'Portable Vietnamese fixture needs Arial or DejaVu Sans'
    pdfmetrics.registerFont(TTFont('PdfContextFixture', str(font)))
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    def page():
        c.setFont('PdfContextFixture', 12)
        c.drawImage(ImageReader(BytesIO(png())), 10, 775, width=20, height=15)
    page()
    c.drawString(30, 740, '1. Hình dùng chung Câu 1 và Câu 2')
    c.drawImage(ImageReader(BytesIO(png())), 100, 620, width=100, height=70)
    for number, top in [(1, 590), (2, 380)]:
        if number == 2:
            c.drawString(30, 420, '2. Select')
        c.drawString(30, top, 'A. Yes')
        c.drawString(30, top - 20, 'B. No')
    c.showPage()
    page()
    c.drawString(30, 740, '3. Use chart')
    c.circle(150, 620, 35)
    c.drawString(30, 540, 'A. Yes')
    c.drawString(30, 520, 'B. No')
    c.drawString(30, 100, '4. Use the figure on the next page.')
    c.showPage()
    page()
    c.drawImage(ImageReader(BytesIO(png())), 100, 620, width=100, height=70)
    c.drawString(30, 540, 'A. Yes')
    c.drawString(30, 520, 'B. No')
    c.save()


def test_pdf_auto_attach_shared_vector_continuation_crop_and_retry(uploads, session, tmp_path):
    from app.imports.worker import run_job
    from app.imports.models import ImportJob
    from app.library.models import Question
    path = tmp_path / 'context.pdf'
    context_pdf(path)
    response = uploads.post('/api/v1/imports', files={'file': (path.name, path.read_bytes())},
                            data={'request_id': str(uuid4()), 'role': 'questions'})
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded' and result.image_counts == {'applied': 3, 'pending': 3}
    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    images = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    by_reason = {c['suggestions'][0]['reason']: c for c in images if c['state'] == 'applied'}
    assert set(by_reason) == {'shared_context', 'inline_stem', 'page_continuation'}
    assert by_reason['inline_stem']['locator']['part'] == 'vector'
    assert by_reason['shared_context']['applied_targets'] == [{'question_id': q['id'], 'choice_id': None} for q in qs[:2]]
    assert by_reason['page_continuation']['applied_targets'] == [{'question_id': qs[3]['id'], 'choice_id': None}]
    assert all(len(q['stem_images']) == 1 and q['revision'] == 2 for q in qs)
    assert all(c['state'] == 'pending' and c['applied_targets'] == [] for c in images if c['suggestions'][0]['reason'] == 'decorative')
    before = [(q['stem_images'], [c['images'] for c in q['choices']]) for q in qs]
    crop = uploads.post(f"/api/v1/imports/{job['id']}/image-crops", json={
        'request_id': str(uuid4()), 'page': 1, 'bbox': [90, 100, 210, 190]})
    assert crop.status_code == 200
    assert crop.json()['state'] == 'pending' and crop.json()['applied_targets'] == []
    assert crop.json()['asset_id'] not in {c['asset_id'] for c in images}
    after = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert [(q['stem_images'], [c['images'] for c in q['choices']]) for q in after] == before
    # Persisted decision/identity must survive user removal, deletion, and a completed-discovery retry.
    session.expire_all()
    session.delete(session.get(Question, UUID(qs[0]['id'])))
    second = session.get(Question, UUID(qs[1]['id']))
    second.stem_images = []
    session.get(ImportJob, UUID(job['id'])).state = 'interrupted'
    session.commit()
    retry = uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': str(uuid4())}).json()
    assert run_job(UUID(retry['id'])).state == 'succeeded'
    current = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert [q['id'] for q in current] == [q['id'] for q in qs[1:]]
    assert current[0]['stem_images'] == []
    reloaded = uploads.get(f"/api/v1/imports/{retry['id']}/images").json()['items']
    assert [c['id'] for c in reloaded] == [c['id'] for c in images] + [crop.json()['id']]
    assert next(c for c in reloaded if c['id'] == crop.json()['id'])['state'] == 'pending'


def docx_upload(client, role='questions', *, bank_id=None):
    d = Document()
    d.add_paragraph('Câu 1. Chọn hình').add_run().add_picture(BytesIO(png()))
    d.add_paragraph('A. Đúng')
    d.add_paragraph('B. Sai')
    if role == 'answer_key':
        d.add_paragraph('Đáp án\n1. A')
    out = BytesIO()
    d.save(out)
    data = {'request_id': str(uuid4()), 'role': role}
    if bank_id is not None:
        data['bank_id'] = str(bank_id)
    response = client.post('/api/v1/imports', files={'file': ('synthetic.docx', out.getvalue())}, data=data)
    assert response.status_code == 202, response.text
    return response.json()


def test_worker_docx_candidates_survive_resume(uploads, session, monkeypatch):
    from app.imports import worker
    from app.imports.models import ImportJob, ImportImageCandidate
    from app.library.models import ImageAsset
    job = docx_upload(uploads)
    original = worker.discover_images
    def interrupted(*args):
        original(*args)
        raise KeyboardInterrupt()
    monkeypatch.setattr(worker, 'discover_images', interrupted)
    assert worker.run_job(UUID(job['id'])).state == 'interrupted'
    row = session.scalar(select(ImportImageCandidate))
    row.state = 'ignored'
    row.revision += 1
    session.commit()
    from app.library.models import Question
    for q in session.scalars(select(Question)):
        session.delete(q)
    session.commit()
    retry = uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': str(uuid4())}).json()
    monkeypatch.setattr(worker, 'discover_images', original)
    assert worker.run_job(UUID(retry['id'])).state == 'succeeded'
    session.expire_all()
    assert session.scalar(select(func.count()).select_from(ImportImageCandidate)) == 1
    assert session.scalar(select(func.count()).select_from(ImageAsset)) == 1
    assert session.scalar(select(ImportImageCandidate)).state == 'ignored'
    assert session.scalar(select(func.count()).select_from(Question)) == 0
    assert session.get(ImportJob, UUID(retry['id'])).checkpoint['images']


def test_answer_key_images_never_create_questions(uploads, session):
    from app.imports.worker import run_job
    from app.imports.models import AnswerEntry, ImportJob, ImportImageCandidate, SourceDocument
    from app.library.models import ImageAsset, Question
    from test_library import setup_bank, add_question, draft
    bank = setup_bank(uploads)
    existing = add_question(uploads, bank, draft(bank['chapters'][0]['id']))
    job = docx_upload(uploads, 'answer_key', bank_id=bank['id'])
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded' and result.imported_count == 0 and result.answer_entry_count == 1
    stored_job = session.get(ImportJob, UUID(job['id']))
    document = session.get(SourceDocument, stored_job.document_id)
    assert stored_job.role == document.role == 'answer_key'
    assert stored_job.bank_id == document.bank_id == UUID(bank['id'])
    entries = session.scalars(select(AnswerEntry).where(AnswerEntry.import_job_id == stored_job.id)).all()
    assert [(e.source_number, e.choice_label, e.explanation) for e in entries] == [('1', 'A', [])]
    assert entries[0].document_id == document.id and entries[0].bank_id == UUID(bank['id'])
    assert entries[0].source_refs and all(ref['document_id'] == str(document.id) for ref in entries[0].source_refs)
    assert list(session.scalars(select(Question.id).where(Question.bank_id == UUID(bank['id'])))) == [UUID(existing['id'])]
    images = uploads.get(f"/api/v1/imports/{job['id']}/images").json()
    assert images['counts'] == {'pending': 1}
    candidate = session.get(ImportImageCandidate, UUID(images['items'][0]['id']))
    assert candidate.document_id == document.id and candidate.bank_id == document.bank_id
    assert candidate.state == 'pending' and candidate.asset_id is not None
    assert session.get(ImageAsset, candidate.asset_id).bank_id == document.bank_id
    assert candidate.suggestions[0]['reason'] == 'answer_key_review' and candidate.suggestions[0]['targets'] == []


def test_partial_image_discovery_keeps_text_and_warning(uploads, session, monkeypatch):
    from app.config import get_settings
    from app.imports.worker import run_job
    monkeypatch.setenv('MAX_IMPORT_IMAGE_BYTES', '1')
    get_settings.cache_clear()
    try:
        job = docx_upload(uploads)
        result = run_job(UUID(job['id']))
        assert result.imported_count == 1 and result.state == 'partial'
        assert result.image_discovery['state'] == 'partial'
        assert result.image_counts == {'blocked': 1}
    finally:
        get_settings.cache_clear()


def test_discovery_limits_come_from_adapter():
    from app.imports.worker import image_limits
    from types import SimpleNamespace
    settings = SimpleNamespace(max_image_upload_bytes=7, max_image_pixels=8,
                               max_import_image_occurrences=9, max_import_image_bytes=10, import_image_pdf_dpi=150)
    limits = image_limits(settings)
    assert (limits.max_bytes, limits.max_pixels, limits.max_occurrences, limits.max_total_bytes) == (7, 8, 9, 10)


def test_candidate_commit_failure_leaves_tracked_file_and_resume_recovers(uploads, session, monkeypatch):
    from sqlalchemy.orm import Session
    from sqlalchemy.exc import SQLAlchemyError
    from app.imports.models import ImportImageCandidate, SourceDocument
    from app.library.models import ImageAsset
    from app.imports.worker import run_job
    from app.imports.storage import resolve_stored_path
    job = docx_upload(uploads)
    original = Session.commit
    failed = False
    def commit(db):
        nonlocal failed
        if not failed and any(isinstance(row, ImportImageCandidate) for row in db.new):
            failed = True
            raise SQLAlchemyError('Synthetic candidate commit failure')
        return original(db)
    monkeypatch.setattr(Session, 'commit', commit)
    assert run_job(UUID(job['id'])).state == 'partial'
    session.expire_all()
    doc = session.scalar(select(SourceDocument))
    staged = doc.image_discovery['staged_paths']
    assert len(staged) == 1 and resolve_stored_path(staged[0]).is_file()
    assert session.scalar(select(func.count()).select_from(ImageAsset)) == 0
    retry = uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': str(uuid4())}).json()
    monkeypatch.setattr(Session, 'commit', original)
    assert run_job(UUID(retry['id'])).state == 'succeeded'
    session.expire_all()
    assert session.scalar(select(func.count()).select_from(ImageAsset)) == 1
    assert session.scalar(select(func.count()).select_from(ImportImageCandidate)) == 1
    assert session.get(SourceDocument, doc.id).image_discovery.get('staged_paths') == []


def test_staged_temporary_is_recovered_after_process_death(uploads, session):
    from hashlib import sha256
    from uuid import uuid5
    from app.imports.models import ImportJob, SourceDocument, ImportImageCandidate
    from app.imports.worker import run_job
    from app.imports.storage import resolve_stored_path
    job = docx_upload(uploads)
    document = session.get(SourceDocument, session.get(ImportJob, UUID(job['id'])).document_id)
    identifier = uuid5(document.id, f'asset:{sha256(png()).hexdigest()}')
    relpath = f'images/{job["bank_id"]}/{identifier}.png'
    document.image_discovery = {'state': 'partial', 'staged_paths': [relpath]}
    session.commit()
    temporary = resolve_stored_path(relpath).with_suffix('.tmp')
    temporary.parent.mkdir(parents=True, exist_ok=True)
    temporary.write_bytes(b'incomplete image from stopped process')
    assert run_job(UUID(job['id'])).state == 'succeeded'
    assert not temporary.exists() and resolve_stored_path(relpath).is_file()
    assert session.scalar(select(func.count()).select_from(ImportImageCandidate)) == 1


def test_pdf_render_retry_preserves_checkpoint_edits_deletions_and_removed_refs(uploads, session, tmp_path, monkeypatch):
    from app.imports import worker
    from app.imports.images import pdf
    from app.imports.models import ImportJob
    from app.library.models import Question
    from test_import_image_review_fixes import retry_pdf
    path = tmp_path / 'retry.pdf'
    retry_pdf(path)
    response = uploads.post('/api/v1/imports', files={'file': ('retry.pdf', path.read_bytes())},
                            data={'request_id': str(uuid4()), 'role': 'questions'})
    assert response.status_code == 202
    job = response.json()
    crop = pdf.crop_pdf_image
    def failed_render(*args):
        raise ValueError('transient_render_failure')
    monkeypatch.setattr(pdf, 'crop_pdf_image', failed_render)
    assert worker.run_job(UUID(job['id'])).state == 'partial'
    questions = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(questions) == 2
    first, deleted = questions
    session.delete(session.get(Question, UUID(deleted['id'])))
    session.commit()
    monkeypatch.setattr(pdf, 'crop_pdf_image', crop)
    candidate = uploads.post(f"/api/v1/imports/{job['id']}/image-crops", json={
        'request_id': str(uuid4()), 'page': 1, 'bbox': [60, 110, 220, 220]}).json()
    revision = uploads.get(f"/api/v1/banks/{job['bank_id']}").json()['revision']
    applied = uploads.post(f"/api/v1/imports/{job['id']}/image-resolutions", json={
        'request_id': str(uuid4()), 'bank_revision': revision, 'actions': [{
            'candidate_id': candidate['id'], 'revision': 1, 'action': 'apply', 'alt': 'Chart',
            'targets': [{'question_id': first['id'], 'question_revision': first['revision']}]}]})
    assert applied.status_code == 200, applied.text
    current = uploads.get(f"/api/v1/questions/{first['id']}").json()
    current.update(stem=[{'text': 'Manual edit retained'}], stem_images=[])
    assert uploads.put(f"/api/v1/questions/{first['id']}", json={'revision': current['revision'], 'question': current}).status_code == 200
    retry = uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': str(uuid4())}).json()
    assert worker.run_job(UUID(retry['id'])).state == 'succeeded'
    # Model a stop after discovery completion but before final job completion.
    session.expire_all()
    session.get(ImportJob, UUID(retry['id'])).state = 'interrupted'
    session.commit()
    complete_retry = uploads.post(f"/api/v1/imports/{retry['id']}/retry", json={'request_id': str(uuid4())}).json()
    def no_new_discovery(*args):
        raise AssertionError('Completed PDF discovery rendered again')
    monkeypatch.setattr(worker, 'extract_images', no_new_discovery)
    assert worker.run_job(UUID(complete_retry['id'])).state == 'succeeded'
    after = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert [q['id'] for q in after] == [first['id']]
    assert after[0]['stem'][0]['text'] == 'Manual edit retained' and after[0]['stem_images'] == []
    candidates = uploads.get(f"/api/v1/imports/{complete_retry['id']}/images").json()['items']
    assert next(c for c in candidates if c['id'] == candidate['id'])['state'] == 'applied'


def test_candidate_source_order_survives_page_boundary_nine_to_ten(uploads):
    from app.imports.worker import run_job
    from app.imports.readers.docx import read_docx
    from app.imports.images.docx import extract_docx_images
    from app.imports.images.types import ImageLimits
    from pathlib import Path
    from tempfile import TemporaryDirectory
    d = Document()
    for n in range(12):
        d.add_paragraph(f'Source figure {n}').add_run().add_picture(BytesIO(png()))
    stream = BytesIO()
    d.save(stream)
    response = uploads.post('/api/v1/imports', files={'file': ('ordered.docx', stream.getvalue())},
                            data={'request_id': str(uuid4()), 'role': 'questions'})
    assert response.status_code == 202
    job = response.json()
    assert run_job(UUID(job['id'])).state == 'succeeded'
    with TemporaryDirectory() as directory:
        path = Path(directory) / 'ordered.docx'
        path.write_bytes(stream.getvalue())
        expected = [o.locator.source_key for o in extract_docx_images(path, read_docx(path, uuid4()), ImageLimits()).occurrences]
    first = uploads.get(f"/api/v1/imports/{job['id']}/images?limit=10&offset=0").json()
    second = uploads.get(f"/api/v1/imports/{job['id']}/images?limit=10&offset=10").json()
    assert first['total'] == second['total'] == 12
    assert [c['source_key'] for c in first['items'] + second['items']] == expected
    assert [c['source_order'] for c in first['items'] + second['items']] == list(range(12))


def test_docx_auto_attaches_confident_images_and_keeps_decorative_pending(uploads, session):
    from app.imports.worker import run_job
    d = Document()
    d.sections[0].header.paragraphs[0].add_run().add_picture(BytesIO(png()))
    d.add_paragraph('Câu 1. Quan sát hình').add_run().add_picture(BytesIO(png()))
    d.add_paragraph('A. ').add_run().add_picture(BytesIO(png()))
    d.add_paragraph('B. Không phải')
    stream = BytesIO()
    d.save(stream)
    response = uploads.post('/api/v1/imports', files={'file': ('auto-attach.docx', stream.getvalue())},
                            data={'request_id': str(uuid4()), 'role': 'questions'})
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.image_counts == {'applied': 2, 'pending': 1}
    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(qs) == 1
    assert len(qs[0]['stem_images']) == 1 and qs[0]['stem_images'][0]['alt'] == 'Hình minh họa câu 1'
    assert len(qs[0]['choices'][0]['images']) == 1 and qs[0]['choices'][0]['images'][0]['alt'] == 'Hình lựa chọn A'
    assert qs[0]['choices'][1]['images'] == []
    images = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    assert [c['state'] for c in images if c['suggestions'][0]['reason'] == 'decorative'] == ['pending']
    assert all(c['state'] == 'applied' and c['applied_targets'] for c in images if c['suggestions'][0]['reason'] != 'decorative')


def test_docx_auto_merges_trailing_answer_table_and_preserves_manual_edits_on_retry(uploads, session):
    from app.imports.models import ImportJob
    from app.imports.worker import run_job
    from app.library.models import Question
    d = Document()
    d.add_paragraph('Câu 1. Một cộng một bằng mấy?')
    d.add_paragraph('A. 1')
    d.add_paragraph('B. 2')
    d.add_paragraph('Câu 2. Hai cộng hai bằng mấy?')
    d.add_paragraph('A. 3')
    d.add_paragraph('B. 4')
    d.add_paragraph('Đáp án: B')
    d.add_paragraph('BẢNG ĐÁP ÁN')
    table = d.add_table(rows=3, cols=2)
    for row, values in zip(table.rows, [('Câu', 'Đáp án'), ('1', 'B'), ('2', 'A')]):
        row.cells[0].text, row.cells[1].text = values
    stream = BytesIO()
    d.save(stream)
    response = uploads.post('/api/v1/imports', files={'file': ('with-key.docx', stream.getvalue())},
                            data={'request_id': str(uuid4()), 'role': 'questions'})
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.imported_count == 2 and result.answer_entry_count == 2
    stored_job = session.get(ImportJob, UUID(job['id']))
    assert stored_job.checkpoint.get('auto_merged_answers') is True
    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    by_num = {q['source_number']: q for q in qs}
    assert by_num['1']['correct_choice_id'] == by_num['1']['choices'][1]['id']
    assert not any(issue['code'] == 'missing_answer' for issue in by_num['1']['issues'])
    # Existing inline answer (B) must not be overwritten by conflicting trailing entry (A).
    assert by_num['2']['correct_choice_id'] == by_num['2']['choices'][1]['id']
    # Manual edit to question 1 must survive retry.
    q1 = session.get(Question, UUID(by_num['1']['id']))
    q1.correct_choice_id = UUID(by_num['1']['choices'][0]['id'])
    stored_job.state = 'interrupted'
    session.commit()
    retry = uploads.post(f"/api/v1/imports/{job['id']}/retry", json={'request_id': str(uuid4())}).json()
    assert run_job(UUID(retry['id'])).state == 'succeeded'
    after = {q['source_number']: q for q in uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']}
    assert after['1']['correct_choice_id'] == by_num['1']['choices'][0]['id']


def test_answer_key_role_does_not_auto_merge_answers(uploads):
    from app.imports.worker import run_job
    from test_library import setup_bank, add_question, draft
    bank = setup_bank(uploads)
    existing = add_question(uploads, bank, draft(bank['chapters'][0]['id']))
    assert existing['correct_choice_id'] is None
    job = docx_upload(uploads, 'answer_key', bank_id=bank['id'])
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded' and result.answer_entry_count == 1
    after = uploads.get(f"/api/v1/banks/{bank['id']}/questions").json()['items']
    assert after[0]['id'] == existing['id'] and after[0]['correct_choice_id'] is None


def test_pdf_complex_math_propagates_to_discovery_questions_and_manual_crop(uploads, session, tmp_path):
    from pathlib import Path
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas
    from app.imports.models import ImportJob, SourceBlock
    from app.imports.worker import run_job
    from app.exams.models import Exam
    from app.exams.validation import validate_exam_scope
    from app.library.models import Question

    font_path = next(
        (p for p in (
            Path('C:/Windows/Fonts/arial.ttf'),
            Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),
            Path('/Library/Fonts/Arial.ttf'),
        ) if p.exists()),
        None,
    )
    assert font_path is not None
    if 'PdfMathWorkerFixture' not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont('PdfMathWorkerFixture', str(font_path)))

    path = tmp_path / 'complex-math.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setFont('PdfMathWorkerFixture', 12)
    c.drawString(40, 740, 'Câu 1: Tính P =')
    c.setFont('PdfMathWorkerFixture', 10)
    c.drawString(140, 749, 'x + 1')
    c.line(136, 745, 174, 745)
    c.drawString(140, 733, 'x - 1')
    c.setFont('PdfMathWorkerFixture', 12)
    c.drawString(40, 700, 'A. 1')
    c.drawString(40, 680, 'B. 2')
    c.drawString(40, 630, 'Câu 2: Nội dung thường không có công thức')
    c.drawString(40, 605, 'A. Đúng')
    c.drawString(40, 585, 'B. Sai')
    c.save()

    response = uploads.post(
        '/api/v1/imports',
        files={'file': (path.name, path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.error_code is None
    assert result.imported_count == 2
    assert result.image_counts == {'applied': 1}
    assert result.image_discovery['state'] == 'complete'
    assert result.image_discovery['pages'] == [{'page': 1, 'width': 600.0, 'height': 800.0}]
    assert [i for i in result.image_discovery['issues'] if i['code'] == 'pdf_complex_math_suspected'] == []

    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    assert len(candidates) == 1
    cand = candidates[0]
    assert cand['state'] == 'applied'
    assert cand['source_key'] == 'p1:math:0'
    assert cand['locator']['part'] == 'math_expression'
    assert cand['suggestions'][0]['reason'] == 'math_expression_stem'
    assert cand['asset_id'] is not None
    locator = cand['locator']
    assert locator['page'] == 1 and len(locator['bbox']) == 4 and locator['block_ids']

    questions = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(questions) == 2
    by_num = {q['source_number']: q for q in questions}
    q1 = by_num['1']
    q2 = by_num['2']
    assert q1['stem_images'] == [{'asset_id': cand['asset_id'], 'alt': 'Công thức toán học'}]
    q1_stem_text = ''.join(r['text'] for r in q1['stem'])
    assert q1_stem_text == f"Tính [[img:{cand['asset_id']}]]"
    assert 'x - 1' not in q1_stem_text
    assert 'pdf_complex_math_suspected' not in {i['code'] for i in q1['issues']}
    assert 'pdf_complex_math_suspected' not in {i['code'] for i in q2['issues']}
    assert q2['stem_images'] == []

    # Original source_blocks remain untouched in DB.
    stored_job = session.get(ImportJob, UUID(job['id']))
    raw_texts = [
        ''.join(r.get('text', '') for r in b.runs)
        for b in session.scalars(select(SourceBlock).where(SourceBlock.document_id == stored_job.document_id))
    ]
    assert any('Câu 1: Tính P =' in t for t in raw_texts)
    assert any('x + 1' in t for t in raw_texts)
    assert any('x - 1' in t for t in raw_texts)

    # Assigning a valid answer makes the question pass exam validation with zero unresolved_issue.
    db_q1 = session.get(Question, UUID(q1['id']))
    db_q1.correct_choice_id = UUID(q1['choices'][0]['id'])
    db_q1.issues = [i for i in db_q1.issues if i['code'] != 'missing_answer']
    db_q2 = session.get(Question, UUID(q2['id']))
    db_q2.correct_choice_id = UUID(q2['choices'][0]['id'])
    db_q2.issues = [i for i in db_q2.issues if i['code'] != 'missing_answer']
    from app.library.models import Bank, Question
    db_bank = session.get(Bank, UUID(job['bank_id']))
    exam = Exam(
        id=uuid4(),
        owner_id=db_bank.owner_id,
        bank_id=db_bank.id,
        title='Kiểm tra toán',
        scope_kind='whole_bank',
        draw_mode='fixed',
        total_questions=2,
        settings={},
    )
    session.add(exam)
    session.commit()
    report = validate_exam_scope(session, exam)
    assert report.valid is True
    assert not any(i.code == 'unresolved_issue' for i in report.blocking_issues)

    # Manual re-crop via PdfRegionPicker API still works.
    crop = uploads.post(
        f"/api/v1/imports/{job['id']}/image-crops",
        json={'request_id': str(uuid4()), 'page': locator['page'], 'bbox': locator['bbox']},
    )
    assert crop.status_code == 200, crop.text
    assert crop.json()['state'] == 'pending'
    assert crop.json()['asset_id'] is not None


def _ensure_worker_math_font() -> str:
    from pathlib import Path
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    name = 'PdfMathWorkerFixture'
    if name in pdfmetrics.getRegisteredFontNames():
        return name
    font_path = next(
        (p for p in (
            Path('C:/Windows/Fonts/arial.ttf'),
            Path('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf'),
            Path('/Library/Fonts/Arial.ttf'),
        ) if p.exists()),
        None,
    )
    assert font_path is not None
    pdfmetrics.registerFont(TTFont(name, str(font_path)))
    return name


def test_pdf_math_auto_crop_stem_choice_and_encoding_error(uploads, session, tmp_path):
    from reportlab.pdfgen import canvas
    from app.imports.models import ImportJob, SourceBlock
    from app.imports.worker import run_job
    from app.exams.models import Exam
    from app.exams.validation import validate_exam_scope
    from app.library.models import Question
    from test_pdf_reader import _patch_tounicode

    font = _ensure_worker_math_font()
    path = tmp_path / 'stem-choice-encoding.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    # Q1: superscript/subscript inline in stem with Vietnamese text before and after.
    c.setFont(font, 12)
    c.drawString(40, 740, 'Câu 1: Tìm x')
    c.setFont(font, 8)
    c.drawString(114, 745, '2')
    c.setFont(font, 12)
    c.drawString(122, 740, '+ a')
    c.setFont(font, 8)
    c.drawString(140, 737, 'n')
    c.setFont(font, 12)
    c.drawString(148, 740, 'biết n dương')
    c.drawString(40, 710, 'A. Đúng')
    c.drawString(40, 690, 'B. Sai')

    # Q2: stacked fraction purely inside choice A, normal text in choice B.
    c.drawString(40, 630, 'Câu 2: Chọn phân số đúng:')
    c.drawString(40, 590, 'A.')
    c.setFont(font, 10)
    c.drawString(62, 599, 'a + 1')
    c.drawString(62, 581, 'b - 1')
    c.setFont(font, 12)
    c.drawString(160, 590, 'B. Không có')

    # Q3: encoding error glyph in stem (X patched to PUA U+E001).
    c.drawString(40, 520, 'Câu 3: Giá trị X bằng')
    c.drawString(40, 490, 'A. 1')
    c.drawString(40, 470, 'B. 2')
    c.save()
    _patch_tounicode(path, 'E001')

    response = uploads.post(
        '/api/v1/imports',
        files={'file': (path.name, path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.imported_count == 3
    assert result.image_counts == {'applied': 3}
    assert [i for i in result.image_discovery['issues'] if i['code'] == 'pdf_complex_math_suspected'] == []

    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    assert all(cand['state'] == 'applied' and cand['locator']['part'] == 'math_expression' for cand in candidates)
    assert [cand['source_key'] for cand in candidates] == ['p1:math:0', 'p1:math:1', 'p1:math:2']

    qs = {q['source_number']: q for q in uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']}
    q1, q2, q3 = qs['1'], qs['2'], qs['3']

    # Q1: stem image attached, Vietnamese prose preserved, math replaced inline with [[img:<asset_id>]].
    assert len(q1['stem_images']) == 1 and q1['stem_images'][0]['alt'] == 'Công thức toán học'
    q1_asset = q1['stem_images'][0]['asset_id']
    q1_stem = ''.join(r['text'] for r in q1['stem'])
    assert q1_stem == f'Tìm [[img:{q1_asset}]] biết n dương'

    # Q2: choice A image attached, choice A text replaced inline with [[img:<asset_id>]], choice B untouched.
    assert len(q2['choices'][0]['images']) == 1
    assert q2['choices'][0]['images'][0]['alt'] == 'Công thức toán học'
    q2_a_asset = q2['choices'][0]['images'][0]['asset_id']
    assert ''.join(r['text'] for r in q2['choices'][0]['content']).strip() == f'[[img:{q2_a_asset}]]'
    assert 'Không có' in ''.join(r['text'] for r in q2['choices'][1]['content'])
    assert q2['choices'][1]['images'] == []

    # Q3: encoding error glyph replaced inline with [[img:<asset_id>]], Vietnamese prose preserved.
    assert len(q3['stem_images']) == 1
    q3_asset = q3['stem_images'][0]['asset_id']
    q3_stem = ''.join(r['text'] for r in q3['stem'])
    assert q3_stem == f'Giá trị [[img:{q3_asset}]] bằng'
    assert '\ue001' not in q3_stem

    assert all('pdf_complex_math_suspected' not in {i['code'] for i in q['issues']} for q in (q1, q2, q3))

    # Source blocks in DB remain untouched.
    stored_job = session.get(ImportJob, UUID(job['id']))
    raw_texts = [
        ''.join(r.get('text', '') for r in b.runs)
        for b in session.scalars(select(SourceBlock).where(SourceBlock.document_id == stored_job.document_id))
    ]
    assert any('\ue001' in t for t in raw_texts)

    # All 3 questions pass exam validation (including choice A with empty text + non-empty images).
    for q in (q1, q2, q3):
        db_q = session.get(Question, UUID(q['id']))
        db_q.correct_choice_id = UUID(q['choices'][0]['id'])
        db_q.issues = [i for i in db_q.issues if i['code'] != 'missing_answer']
    from app.library.models import Bank
    db_bank = session.get(Bank, UUID(job['bank_id']))
    exam = Exam(
        id=uuid4(),
        owner_id=db_bank.owner_id,
        bank_id=db_bank.id,
        title='Đề tổng hợp toán',
        scope_kind='whole_bank',
        draw_mode='fixed',
        total_questions=3,
        settings={},
    )
    session.add(exam)
    session.commit()
    report = validate_exam_scope(session, exam)
    assert report.valid is True
    assert not report.blocking_issues


def test_pdf_math_plain_vietnamese_has_no_math_images_or_warnings(uploads, tmp_path):
    from reportlab.pdfgen import canvas
    from app.imports.worker import run_job

    font = _ensure_worker_math_font()
    path = tmp_path / 'plain-vietnamese.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setFont(font, 12)
    c.drawString(40, 740, 'Câu 1: Thủ đô của Việt Nam là thành phố nào?')
    c.drawString(40, 710, 'A. Hà Nội')
    c.drawString(40, 690, 'B. Đà Nẵng')
    c.drawString(40, 640, 'Câu 2: Nước nào có diện tích lớn nhất thế giới?')
    c.drawString(40, 610, 'A. Nga')
    c.drawString(40, 590, 'B. Canada')
    c.save()

    response = uploads.post(
        '/api/v1/imports',
        files={'file': (path.name, path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.image_counts == {}
    assert [i for i in result.image_discovery['issues'] if i['code'] == 'pdf_complex_math_suspected'] == []
    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    assert candidates == []


def test_pdf_math_unsafe_and_ambiguous_regions_stay_unattached_with_warning(uploads, tmp_path, monkeypatch):
    from reportlab.pdfgen import canvas
    from app.imports import worker
    from app.imports.readers import pdf as pdf_reader
    from app.imports.schemas import Issue, SourceRef

    font = _ensure_worker_math_font()
    path = tmp_path / 'unsafe-ambiguous.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setFont(font, 12)
    c.drawString(40, 740, 'Câu 1: Nội dung câu hỏi thứ nhất?')
    c.drawString(40, 710, 'A. Một')
    c.drawString(40, 690, 'B. Hai')
    c.drawString(40, 640, 'Câu 2: Nội dung câu hỏi thứ hai?')
    c.drawString(40, 610, 'A. Ba')
    c.drawString(40, 590, 'B. Bốn')
    c.save()

    orig_read_pdf = worker.read_pdf

    def read_with_unsafe_and_ambiguous(p, doc_id, on_unit=None):
        doc = orig_read_pdf(p, doc_id, on_unit=on_unit)
        q1_bid = next(b.id for b in doc.blocks if 'Câu 1:' in ''.join(r.text for r in b.runs))
        q2_bid = next(b.id for b in doc.blocks if 'Câu 2:' in ''.join(r.text for r in b.runs))
        # Unsafe region overlapping protected label `Câu 1:` (top ~50 on 800pt page).
        unsafe_ref = SourceRef(document_id=doc_id, block_ids=[q1_bid], page=1, bbox=(36.0, 45.0, 140.0, 70.0))
        # Ambiguous region spanning both Câu 1 and Câu 2 (shifted slightly past `Câu 2:` label).
        ambig_ref = SourceRef(document_id=doc_id, block_ids=[q1_bid, q2_bid], page=1, bbox=(90.0, 50.0, 260.0, 165.0))
        doc.warnings.append(Issue(
            code=pdf_reader.COMPLEX_MATH_CODE,
            message=pdf_reader.COMPLEX_MATH_MESSAGE,
            source_refs=[unsafe_ref],
        ))
        doc.warnings.append(Issue(
            code=pdf_reader.COMPLEX_MATH_CODE,
            message=pdf_reader.COMPLEX_MATH_MESSAGE,
            source_refs=[ambig_ref],
        ))
        return doc

    monkeypatch.setattr(worker, 'read_pdf', read_with_unsafe_and_ambiguous)

    response = uploads.post(
        '/api/v1/imports',
        files={'file': (path.name, path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert response.status_code == 202
    job = response.json()
    result = worker.run_job(UUID(job['id']))
    assert result.state == 'partial'
    assert result.image_counts == {'blocked': 1, 'pending': 1}
    math_issues = [i for i in result.image_discovery['issues'] if i['code'] == 'pdf_complex_math_suspected']
    assert len(math_issues) == 2

    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    by_key = {cand['source_key']: cand for cand in candidates}
    assert by_key['p1:math:0']['state'] == 'blocked'
    assert by_key['p1:math:0']['error_code'] == 'pdf_region_contains_question_text'
    assert by_key['p1:math:0']['applied_targets'] == []
    assert by_key['p1:math:1']['state'] == 'pending'
    assert by_key['p1:math:1']['suggestions'][0]['reason'] == 'ambiguous'
    assert by_key['p1:math:1']['applied_targets'] == []

    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert all(q['stem_images'] == [] for q in qs)
    assert all(any(i['code'] == 'pdf_complex_math_suspected' for i in q['issues']) for q in qs)

    # Manual crop remains available for fallback.
    crop = uploads.post(
        f"/api/v1/imports/{job['id']}/image-crops",
        json={'request_id': str(uuid4()), 'page': 1, 'bbox': [90, 50, 220, 90]},
    )
    assert crop.status_code == 200, crop.text
    assert crop.json()['state'] == 'pending'


@pytest.mark.parametrize('choices_layout', ['stacked', 'inline_row'])
def test_pdf_math_line_grouping_cau1_inline_tokens_and_explanation_protection(uploads, session, tmp_path, choices_layout):
    import pdfplumber
    from reportlab.pdfgen import canvas
    from app.exams.models import Exam
    from app.exams.validation import validate_exam_scope
    from app.imports.models import ImportJob, SourceBlock
    from app.imports.worker import run_job
    from app.library.models import Bank

    font = _ensure_worker_math_font()
    path = tmp_path / f'cau1-{choices_layout}.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setStrokeColorRGB(0, 0, 0)
    c.setFillColorRGB(0, 0, 0)

    def draw_frac_x2_minus_1_over_x_minus_1(x: float, baseline_y: float) -> float:
        # Numerator: x² - 1 (higher than main baseline)
        c.setFont(font, 10)
        c.drawString(x + 2, baseline_y + 9, 'x')
        c.setFont(font, 7)
        c.drawString(x + 8, baseline_y + 13, '2')
        c.setFont(font, 10)
        c.drawString(x + 13, baseline_y + 9, '- 1')
        # Fraction bar at math axis (vertical center of main line)
        c.line(x, baseline_y + 4.5, x + 32, baseline_y + 4.5)
        # Denominator: x - 1 (lower than main baseline)
        c.drawString(x + 4, baseline_y - 7, 'x - 1')
        return x + 32

    def draw_radical_4x2(x: float, baseline_y: float) -> float:
        # Vector radical hook + horizontal overbar covering 4x²
        c.line(x, baseline_y + 4, x + 3, baseline_y - 1)
        c.line(x + 3, baseline_y - 1, x + 8, baseline_y + 13)
        c.line(x + 8, baseline_y + 13, x + 34, baseline_y + 13)
        c.setFont(font, 12)
        c.drawString(x + 10, baseline_y, '4x')
        c.setFont(font, 8)
        c.drawString(x + 25, baseline_y + 5, '2')
        return x + 34

    # Stem: Câu 1. Rút gọn biểu thức A = (x²-1)/(x-1) + √(4x²) với x > 1.
    stem_y = 740.0
    c.setFont(font, 12)
    c.drawString(40, stem_y, 'Câu 1. Rút gọn biểu thức A =')
    # Standard Word/LaTeX horizontal gap between `A =` and fraction.
    end_frac = draw_frac_x2_minus_1_over_x_minus_1(222, stem_y)
    c.setFont(font, 12)
    c.drawString(end_frac + 6, stem_y, '+')
    end_rad = draw_radical_4x2(end_frac + 18, stem_y)
    c.setFont(font, 12)
    c.drawString(end_rad + 6, stem_y, 'với x > 1.')

    # Choices: A. 3x + 1 | B. x + 1 | C. 3x - 1 | D. (x+1)/2
    if choices_layout == 'stacked':
        c.drawString(40, 704, 'A. 3x + 1')
        c.drawString(40, 682, 'B. x + 1')
        c.drawString(40, 660, 'C. 3x - 1')
        d_y = 636.0
        c.drawString(40, d_y, 'D.')
        c.setFont(font, 10)
        c.drawString(60, d_y + 9, 'x + 1')
        c.line(58, d_y + 4.5, 88, d_y + 4.5)
        c.drawString(70, d_y - 7, '2')
        ans_y = 602.0
    else:
        row_y = 700.0
        c.drawString(40, row_y, 'A. 3x + 1')
        c.drawString(140, row_y, 'B. x + 1')
        c.drawString(240, row_y, 'C. 3x - 1')
        c.drawString(340, row_y, 'D.')
        c.setFont(font, 10)
        c.drawString(360, row_y + 9, 'x + 1')
        c.line(358, row_y + 4.5, 388, row_y + 4.5)
        c.drawString(370, row_y - 7, '2')
        ans_y = 664.0

    # Đáp án: A
    c.setFont(font, 12)
    c.drawString(40, ans_y, 'Đáp án: A')

    # Lời giải: Với x > 1 ta có (x²-1)/(x-1) = x + 1 và √(4x²) = 2x, suy ra A = 3x + 1.
    exp_y = ans_y - 30.0
    c.setFont(font, 12)
    c.drawString(40, exp_y, 'Lời giải: Với x > 1 ta có')
    exp_f_end = draw_frac_x2_minus_1_over_x_minus_1(178, exp_y)
    c.setFont(font, 12)
    c.drawString(exp_f_end + 5, exp_y, '= x + 1 và')
    exp_r_end = draw_radical_4x2(exp_f_end + 66, exp_y)
    c.setFont(font, 12)
    c.drawString(exp_r_end + 5, exp_y, '= 2x, suy ra A = 3x + 1.')
    c.save()

    response = uploads.post(
        '/api/v1/imports',
        files={'file': (path.name, path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.imported_count == 1
    # Stem (1 applied) + Choice D (1 applied) + Explanation (2 applied with reason math_expression_explanation)
    assert result.image_counts == {'applied': 4}

    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    applied = [cand for cand in candidates if cand['state'] == 'applied']
    pending = [cand for cand in candidates if cand['state'] == 'pending']
    assert len(applied) == 4
    assert len(pending) == 0
    exp_cands = [cand for cand in applied if cand['suggestions'][0]['reason'] == 'math_expression_explanation']
    assert len(exp_cands) == 2

    # Assert tight bboxes: stem includes `A =` and NONE of the 4 cropped math bboxes swallow Vietnamese prose, comma before prose, or labels.
    with pdfplumber.open(path) as pdf:
        page_chars = pdf.pages[0].dedupe_chars().chars
    inside_by_key = {}
    for cand in candidates:
        bx0, by0, bx1, by1 = cand['locator']['bbox']
        inside_chars = [
            ch['text'] for ch in page_chars
            if bx0 <= (float(ch['x0']) + float(ch['x1'])) / 2 <= bx1
            and by0 <= (float(ch['top']) + float(ch['bottom'])) / 2 <= by1
            and ch['text'].strip()
        ]
        inside_joined = ''.join(inside_chars)
        inside_by_key[cand['source_key']] = inside_joined
        for forbidden in ('thức', 'có', 'với', 'và', ',', 'suy', 'Câu', 'Lời', 'A.', 'B.', 'C.', 'D.'):
            assert forbidden not in inside_joined, f'Bbox swallowed {forbidden!r}: {inside_joined!r}'
    assert 'A=' in inside_by_key['p1:math:0']

    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(qs) == 1
    q = qs[0]

    # 1. Stem: exact inline token between 'Rút gọn biểu thức' and 'với x > 1.', `A =` absorbed into the single formula image, no leaked 'x - 1' or '√4x2', no explanation images.
    assert len(q['stem_images']) == 1
    stem_asset_id = q['stem_images'][0]['asset_id']
    assert q['stem_images'][0]['alt'] == 'Công thức toán học'
    stem_text = ''.join(r['text'] for r in q['stem'])
    assert stem_text == f'Rút gọn biểu thức [[img:{stem_asset_id}]] với x > 1.'
    stem_outside = stem_text.replace(f'[[img:{stem_asset_id}]]', '')
    assert 'A =' not in stem_outside
    assert 'x - 1' not in stem_text
    assert '√' not in stem_text
    assert '4x' not in stem_text

    # 2. Choices A, B, C have 0 images and exact untouched text.
    assert len(q['choices']) == 4
    c_a, c_b, c_c, c_d = q['choices']
    assert c_a['images'] == [] and ''.join(r['text'] for r in c_a['content']).strip() == '3x + 1'
    assert c_b['images'] == [] and ''.join(r['text'] for r in c_b['content']).strip() == 'x + 1'
    assert c_c['images'] == [] and ''.join(r['text'] for r in c_c['content']).strip() == '3x - 1'

    # 3. Choice D has exactly 1 image ((x+1)/2), inline token content, no stray '2' or 'x + 1'.
    assert len(c_d['images']) == 1
    d_asset_id = c_d['images'][0]['asset_id']
    assert c_d['images'][0]['alt'] == 'Công thức toán học'
    d_text = ''.join(r['text'] for r in c_d['content']).strip()
    assert d_text == f'[[img:{d_asset_id}]]'
    assert d_text.replace(f'[[img:{d_asset_id}]]', '').strip() == ''

    # 3b. Explanation has BOTH cropped formula inline tokens, and NEITHER explanation asset leaked into stem or choices.
    exp_asset_ids = [cand['asset_id'] for cand in exp_cands]
    assert all(cand['applied_targets'] == [{'question_id': q['id'], 'choice_id': None, 'field': 'explanation'}] for cand in exp_cands)
    exp_text = ''.join(r['text'] for r in q['explanation'])
    assert exp_text == f'Với x > 1 ta có [[img:{exp_asset_ids[0]}]] và [[img:{exp_asset_ids[1]}]], suy ra A = 3x + 1.'
    for exp_aid in exp_asset_ids:
        assert exp_aid not in {img['asset_id'] for img in q['stem_images']}
        assert exp_aid not in stem_text
        for ch in q['choices']:
            assert exp_aid not in {img['asset_id'] for img in ch['images']}
            assert exp_aid not in ''.join(r['text'] for r in ch['content'])

    # 4. Answer is A, no pdf_complex_math_suspected issue remains, and exam validation passes cleanly.
    assert q['correct_choice_id'] == c_a['id']
    assert 'pdf_complex_math_suspected' not in {i['code'] for i in q['issues']}
    assert q['issues'] == []

    db_bank = session.get(Bank, UUID(job['bank_id']))
    exam = Exam(
        id=uuid4(),
        owner_id=db_bank.owner_id,
        bank_id=db_bank.id,
        title='Đề kiểm tra Câu 1 toán',
        scope_kind='whole_bank',
        draw_mode='fixed',
        total_questions=1,
        settings={},
    )
    session.add(exam)
    session.commit()
    report = validate_exam_scope(session, exam)
    assert report.valid is True
    assert not any(i.code == 'unresolved_issue' for i in report.blocking_issues)

    # 5. Original source_blocks remain intact in DB.
    stored_job = session.get(ImportJob, UUID(job['id']))
    raw_blocks = session.scalars(select(SourceBlock).where(SourceBlock.document_id == stored_job.document_id)).all()
    raw_texts = [''.join(r.get('text', '') for r in b.runs) for b in raw_blocks]
    assert any('Câu 1. Rút gọn biểu thức A =' in t and 'với x > 1.' in t for t in raw_texts)
    assert any('D.' in t and 'x + 1' in t for t in raw_texts)
    assert any('Lời giải:' in t for t in raw_texts)


@pytest.mark.parametrize('choices_layout', ['stacked', 'inline_row'])
def test_pdf_math_cau2_definite_integral_full_expression(uploads, session, tmp_path, choices_layout):
    import pdfplumber
    from reportlab.pdfgen import canvas
    from app.exams.models import Exam
    from app.exams.validation import validate_exam_scope
    from app.imports.worker import run_job
    from app.library.models import Bank, Question

    font = _ensure_worker_math_font()
    path = tmp_path / f'cau2-integral-{choices_layout}.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setStrokeColorRGB(0, 0, 0)
    c.setFillColorRGB(0, 0, 0)

    # Stem: Câu 2. Tính tích phân xác định: I = ∫_0^1 (3x² + 2x)dx
    stem_y = 740.0
    c.setFont(font, 12)
    c.drawString(40, stem_y, 'Câu 2. Tính tích phân xác định: I =')
    c.setFont(font, 20)
    c.drawString(236, stem_y - 4, '∫')
    c.setFont(font, 8)
    c.drawString(245, stem_y + 11, '1')
    c.drawString(245, stem_y - 7, '0')
    c.setFont(font, 12)
    c.drawString(255, stem_y, '(3x')
    c.setFont(font, 8)
    c.drawString(273, stem_y + 5, '2')
    c.setFont(font, 12)
    c.drawString(279, stem_y, '+ 2x)\u2009')
    # Thin space between `)` and `dx`, with `d` and `x` slightly separated as in Word/LaTeX math fonts.
    c.drawString(314, stem_y, 'd')
    c.drawString(322, stem_y, 'x')

    # Choices: A. 1 | B. 2 | C. 3 | D. 3/2
    if choices_layout == 'stacked':
        c.drawString(40, 704, 'A. 1')
        c.drawString(40, 682, 'B. 2')
        c.drawString(40, 660, 'C. 3')
        d_y = 636.0
        c.drawString(40, d_y, 'D.')
        c.setFont(font, 10)
        c.drawString(62, d_y + 9, '3')
        c.line(58, d_y + 4.5, 72, d_y + 4.5)
        c.drawString(62, d_y - 7, '2')
    else:
        row_y = 700.0
        c.drawString(40, row_y, 'A. 1')
        c.drawString(130, row_y, 'B. 2')
        c.drawString(220, row_y, 'C. 3')
        c.drawString(310, row_y, 'D.')
        c.setFont(font, 10)
        c.drawString(332, row_y + 9, '3')
        c.line(328, row_y + 4.5, 342, row_y + 4.5)
        c.drawString(332, row_y - 7, '2')
    c.save()

    response = uploads.post(
        '/api/v1/imports',
        files={'file': (path.name, path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.imported_count == 1
    assert result.image_counts == {'applied': 2}
    assert [i for i in result.image_discovery['issues'] if i['code'] == 'pdf_complex_math_suspected'] == []

    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    assert len(candidates) == 2
    assert all(cand['state'] == 'applied' and cand['locator']['part'] == 'math_expression' for cand in candidates)

    with pdfplumber.open(path) as pdf:
        page_chars = pdf.pages[0].dedupe_chars().chars

    stem_cand = next(cand for cand in candidates if cand['suggestions'][0]['reason'] == 'math_expression_stem')
    sbx0, sby0, sbx1, sby1 = stem_cand['locator']['bbox']
    stem_box_chars = [
        ch for ch in page_chars
        if sbx0 <= (float(ch['x0']) + float(ch['x1'])) / 2 <= sbx1
        and sby0 <= (float(ch['top']) + float(ch['bottom'])) / 2 <= sby1
        and ch['text'].strip()
    ]
    stem_box_joined = ''.join(ch['text'] for ch in stem_box_chars)
    # 2. Stem bbox covers from I through dx plus upper limit 1 and lower limit 0, never swallowing ':' or 'định'.
    for expected in ('I', '=', '∫', '1', '0', '(', '3', 'x', '2', '+', ')', 'dx'):
        assert expected in stem_box_joined, f'Stem bbox missing {expected!r}: {stem_box_joined!r}'
    for forbidden in (':', 'định', 'xác', 'Câu', 'A.', 'D.'):
        assert forbidden not in stem_box_joined, f'Stem bbox swallowed {forbidden!r}: {stem_box_joined!r}'

    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(qs) == 1
    q = qs[0]

    # 1. q.stem keeps only 'Tính tích phân xác định:' + 1 single [[img:...]] token; no leaked formula fragments.
    assert len(q['stem_images']) == 1
    stem_asset_id = q['stem_images'][0]['asset_id']
    assert q['stem_images'][0]['alt'] == 'Công thức toán học'
    stem_text = ''.join(r['text'] for r in q['stem'])
    assert stem_text == f'Tính tích phân xác định: [[img:{stem_asset_id}]]'
    stem_without_token = stem_text.replace(f'[[img:{stem_asset_id}]]', '')
    for leaked in ('1', '0', '∫', 'I', '=', '3x', '+ 2x', 'dx'):
        assert leaked not in stem_without_token

    # 3. Choices A/B/C have 0 images and exact text '1', '2', '3'; D has 1 inline image 3/2 and no stray digits.
    assert len(q['choices']) == 4
    c_a, c_b, c_c, c_d = q['choices']
    assert c_a['images'] == [] and ''.join(r['text'] for r in c_a['content']).strip() == '1'
    assert c_b['images'] == [] and ''.join(r['text'] for r in c_b['content']).strip() == '2'
    assert c_c['images'] == [] and ''.join(r['text'] for r in c_c['content']).strip() == '3'

    assert len(c_d['images']) == 1
    d_asset_id = c_d['images'][0]['asset_id']
    assert c_d['images'][0]['alt'] == 'Công thức toán học'
    d_text = ''.join(r['text'] for r in c_d['content']).strip()
    assert d_text == f'[[img:{d_asset_id}]]'
    assert d_text.replace(f'[[img:{d_asset_id}]]', '').strip() == ''

    # 4. No pdf_complex_math_suspected issue remains, and exam validation passes once answer is assigned.
    assert 'pdf_complex_math_suspected' not in {i['code'] for i in q['issues']}
    db_q = session.get(Question, UUID(q['id']))
    db_q.correct_choice_id = UUID(c_b['id'])
    db_q.issues = [i for i in db_q.issues if i['code'] != 'missing_answer']
    db_bank = session.get(Bank, UUID(job['bank_id']))
    exam = Exam(
        id=uuid4(),
        owner_id=db_bank.owner_id,
        bank_id=db_bank.id,
        title='Đề kiểm tra Câu 2 tích phân',
        scope_kind='whole_bank',
        draw_mode='fixed',
        total_questions=1,
        settings={},
    )
    session.add(exam)
    session.commit()
    report = validate_exam_scope(session, exam)
    assert report.valid is True
    assert not any(i.code == 'unresolved_issue' for i in report.blocking_issues)


@pytest.mark.parametrize('brace_mode', ['inline_tall_brace', 'display_tall_brace', 'vector_brace'])
def test_pdf_math_cau5_system_of_equations_single_inline_image(uploads, session, tmp_path, brace_mode):
    import pdfplumber
    from reportlab.pdfgen import canvas
    from app.exams.models import Exam
    from app.exams.validation import validate_exam_scope
    from app.imports.worker import run_job
    from app.library.models import Bank

    font = _ensure_worker_math_font()
    path = tmp_path / f'cau5-system-{brace_mode}.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setStrokeColorRGB(0, 0, 0)
    c.setFillColorRGB(0, 0, 0)

    if brace_mode == 'inline_tall_brace':
        c.setFont(font, 12)
        c.drawString(40, 736, 'Câu 5. Nghiệm của hệ phương trình sau là:')
        c.setFont(font, 28)
        c.drawString(282, 728, '{')
        c.setFont(font, 12)
        c.drawString(296, 744, 'x + y = 5')
        c.drawString(296, 726, '2x - y = 1')
        choice_top = 696
    elif brace_mode == 'display_tall_brace':
        c.setFont(font, 12)
        c.drawString(40, 748, 'Câu 5. Nghiệm của hệ phương trình sau là:')
        c.setFont(font, 28)
        c.drawString(58, 706, '{')
        c.setFont(font, 12)
        c.drawString(72, 722, 'x + y = 5')
        c.drawString(72, 704, '2x - y = 1')
        choice_top = 674
    else:
        c.setFont(font, 12)
        c.drawString(40, 748, 'Câu 5. Nghiệm của hệ phương trình sau là:')
        p = c.beginPath()
        p.moveTo(64, 734)
        p.curveTo(58, 734, 58, 724, 54, 718)
        p.curveTo(58, 712, 58, 702, 64, 702)
        c.drawPath(p, stroke=1, fill=0)
        c.drawString(70, 724, 'x + y = 5')
        c.drawString(70, 706, '2x - y = 1')
        choice_top = 674

    c.setFont(font, 12)
    c.drawString(40, choice_top, 'A. (x; y) = (2; 3)')
    c.drawString(40, choice_top - 22, 'B. (x; y) = (3; 2)')
    c.drawString(40, choice_top - 44, 'C. (x; y) = (1; 4)')
    c.drawString(40, choice_top - 66, 'D. (x; y) = (4; 1)')
    c.drawString(40, choice_top - 92, 'Đáp án: A')
    c.save()

    response = uploads.post(
        '/api/v1/imports',
        files={'file': (path.name, path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.imported_count == 1
    assert result.image_counts == {'applied': 1}
    assert [i for i in result.image_discovery['issues'] if i['code'] == 'pdf_complex_math_suspected'] == []

    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    assert len(candidates) == 1
    cand = candidates[0]
    assert cand['state'] == 'applied'
    assert cand['locator']['part'] == 'math_expression'
    assert cand['suggestions'][0]['reason'] == 'math_expression_stem'

    with pdfplumber.open(path) as pdf:
        page_chars = pdf.pages[0].dedupe_chars().chars
    bx0, by0, bx1, by1 = cand['locator']['bbox']
    inside_joined = ''.join(
        ch['text'] for ch in page_chars
        if bx0 <= (float(ch['x0']) + float(ch['x1'])) / 2 <= bx1
        and by0 <= (float(ch['top']) + float(ch['bottom'])) / 2 <= by1
        and ch['text'].strip()
    )
    assert 'x+y=5' in inside_joined
    assert '2x-y=1' in inside_joined
    if brace_mode != 'vector_brace':
        assert '{' in inside_joined
    for forbidden in ('là', ':', 'A.', 'B.', 'C.', 'D.', '(2;3)'):
        assert forbidden not in inside_joined, f'Bbox swallowed {forbidden!r}: {inside_joined!r}'

    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(qs) == 1
    q = qs[0]

    assert len(q['stem_images']) == 1
    stem_asset_id = q['stem_images'][0]['asset_id']
    assert q['stem_images'][0]['alt'] == 'Công thức toán học'
    stem_text = ''.join(r['text'] for r in q['stem'])
    expected_token = f'[[img:{stem_asset_id}]]'
    assert stem_text.count('[[img:') == 1
    assert expected_token in stem_text
    assert ' '.join(stem_text.split()) == f'Nghiệm của hệ phương trình sau là: {expected_token}'
    stem_without_token = stem_text.replace(expected_token, '')
    for leaked in ('x + y = 5', '2x - y = 1', '{'):
        assert leaked not in stem_without_token

    # Choices A-D are completely clean with 0 images.
    assert len(q['choices']) == 4
    expected_choices = ['(x; y) = (2; 3)', '(x; y) = (3; 2)', '(x; y) = (1; 4)', '(x; y) = (4; 1)']
    for choice, expected_text in zip(q['choices'], expected_choices, strict=True):
        assert choice['images'] == []
        assert ''.join(r['text'] for r in choice['content']).strip() == expected_text

    assert q['correct_choice_id'] == q['choices'][0]['id']
    assert q['issues'] == []

    db_bank = session.get(Bank, UUID(job['bank_id']))
    exam = Exam(
        id=uuid4(),
        owner_id=db_bank.owner_id,
        bank_id=db_bank.id,
        title='Đề kiểm tra Câu 5 hệ phương trình',
        scope_kind='whole_bank',
        draw_mode='fixed',
        total_questions=1,
        settings={},
    )
    session.add(exam)
    session.commit()
    report = validate_exam_scope(session, exam)
    assert report.valid is True
    assert not any(i.code == 'unresolved_issue' for i in report.blocking_issues)


def test_pdf_explanation_math_isolation_across_questions_and_attempt_image_serving(uploads, session, tmp_path):
    from reportlab.pdfgen import canvas
    from app.imports.worker import run_job

    font = _ensure_worker_math_font()
    path = tmp_path / 'two-questions-explanation-math.pdf'
    c = canvas.Canvas(str(path), pagesize=(600, 800), invariant=1)
    c.setStrokeColorRGB(0, 0, 0)
    c.setFillColorRGB(0, 0, 0)

    def draw_fraction(x: float, baseline_y: float, num: str, den: str) -> float:
        c.setFont(font, 10)
        c.drawString(x + 2, baseline_y + 9, num)
        c.line(x, baseline_y + 4.5, x + 36, baseline_y + 4.5)
        c.drawString(x + 4, baseline_y - 7, den)
        return x + 36

    # Câu 1: plain stem + plain choices, complex fraction ONLY in Lời giải
    c.setFont(font, 12)
    c.drawString(40, 740, 'Câu 1. Giá trị của biểu thức thứ nhất là bao nhiêu?')
    c.drawString(40, 718, 'A. 2')
    c.drawString(120, 718, 'B. 3')
    c.drawString(200, 718, 'C. 4')
    c.drawString(280, 718, 'D. 5')
    c.drawString(40, 696, 'Đáp án: A')
    c.drawString(40, 668, 'Lời giải: Ta biến đổi')
    f1_end = draw_fraction(156, 668, 'x + 2', 'x - 1')
    c.setFont(font, 12)
    c.drawString(f1_end + 6, 668, '= 2 nên chọn A.')

    # Câu 2: plain stem + plain choices, different complex fraction ONLY in Lời giải
    c.setFont(font, 12)
    c.drawString(40, 600, 'Câu 2. Giá trị của biểu thức thứ hai là bao nhiêu?')
    c.drawString(40, 578, 'A. 6')
    c.drawString(120, 578, 'B. 7')
    c.drawString(200, 578, 'C. 8')
    c.drawString(280, 578, 'D. 9')
    c.drawString(40, 556, 'Đáp án: B')
    c.drawString(40, 528, 'Lời giải: Áp dụng')
    f2_end = draw_fraction(146, 528, 'y + 5', 'y - 3')
    c.setFont(font, 12)
    c.drawString(f2_end + 6, 528, '= 7 nên chọn B.')
    c.save()

    response = uploads.post(
        '/api/v1/imports',
        files={'file': (path.name, path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert response.status_code == 202
    job = response.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded'
    assert result.imported_count == 2
    assert result.image_counts == {'applied': 2}

    candidates = uploads.get(f"/api/v1/imports/{job['id']}/images").json()['items']
    assert len(candidates) == 2
    assert all(cand['state'] == 'applied' for cand in candidates)
    assert all(cand['suggestions'][0]['reason'] == 'math_expression_explanation' for cand in candidates)

    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(qs) == 2
    q1, q2 = qs[0], qs[1]

    by_q = {cand['applied_targets'][0]['question_id']: cand for cand in candidates}
    assert set(by_q.keys()) == {q1['id'], q2['id']}
    a1 = by_q[q1['id']]['asset_id']
    a2 = by_q[q2['id']]['asset_id']
    assert a1 != a2

    # (a) Each explanation contains ONLY its own inline math image token.
    exp1 = ''.join(r['text'] for r in q1['explanation'])
    exp2 = ''.join(r['text'] for r in q2['explanation'])
    assert exp1 == f'Ta biến đổi [[img:{a1}]] nên chọn A.'
    assert exp2 == f'Áp dụng [[img:{a2}]] nên chọn B.'
    assert a2 not in exp1
    assert a1 not in exp2

    # (b) Explanation formulas NEVER leak into stem, stem_images, choices content, or choices images.
    for q in (q1, q2):
        assert q['stem_images'] == []
        stem_text = ''.join(r['text'] for r in q['stem'])
        assert '[[img:' not in stem_text
        for ch in q['choices']:
            assert ch['images'] == []
            assert '[[img:' not in ''.join(r['text'] for r in ch['content'])

    # (c) Attempt image endpoint blocks explanation images while in-progress unchecked, and serves them after submit.
    created_exam = uploads.post(
        f"/api/v1/banks/{job['bank_id']}/exams",
        json={
            'title': 'Đề kiểm tra công thức lời giải',
            'scope_kind': 'whole_bank',
            'draw_mode': 'fixed',
            'settings': {
                'mode': 'exam',
                'show_score': True,
                'show_correct_answers': True,
                'show_explanation': True,
            },
        },
    )
    assert created_exam.status_code == 201, created_exam.text
    exam_data = created_exam.json()
    pub = uploads.post(f"/api/v1/exams/{exam_data['id']}/publish", json={'revision': exam_data['revision']})
    assert pub.status_code == 200, pub.text
    started = uploads.post(f"/api/v1/exams/{exam_data['id']}/attempts")
    assert started.status_code == 200, started.text
    attempt_data = started.json()
    q1_item = next(it for it in attempt_data['items'] if 'thứ nhất' in ''.join(r['text'] for r in it['stem']))
    blocked_img = uploads.get(f"/api/v1/attempts/{attempt_data['id']}/items/{q1_item['id']}/images/{a1}")
    assert blocked_img.status_code == 404
    submitted = uploads.post(f"/api/v1/attempts/{attempt_data['id']}/submit")
    assert submitted.status_code == 200, submitted.text
    served_img = uploads.get(f"/api/v1/attempts/{attempt_data['id']}/items/{q1_item['id']}/images/{a1}")
    assert served_img.status_code == 200
    assert served_img.headers['content-type'] == 'image/png'
    wrong_item_img = uploads.get(f"/api/v1/attempts/{attempt_data['id']}/items/{q1_item['id']}/images/{a2}")
    assert wrong_item_img.status_code == 404


def test_association_explanation_math_never_leaks_to_stem_or_choices():
    from app.imports.images.association import suggest_image_targets
    from app.imports.images.types import ExtractedImage, ImageExtractionResult, ImageLocator
    from app.imports.schemas import (
        ChapterDraft, ChoiceDraft, ExtractedDocument, ParsedDocument,
        QuestionDraft, SourceBlock, SourceRef, TextRun,
    )

    doc_id = uuid4()
    ch_id = uuid4()
    q1_id, q2_id = uuid4(), uuid4()
    c1_id, c2_id = uuid4(), uuid4()

    def mk_block(bid: str, order: int, text: str, bbox: tuple[float, float, float, float]) -> SourceBlock:
        return SourceBlock(
            id=bid,
            order=order,
            kind='paragraph',
            runs=[TextRun(text=text)],
            source=SourceRef(document_id=doc_id, block_ids=[bid], page=1, bbox=bbox),
        )

    blocks = [
        mk_block('b1', 0, 'Câu 1. Đề bài 1', (40, 40, 400, 60)),
        mk_block('b2', 1, 'A. Đáp án 1', (40, 70, 200, 90)),
        mk_block('b3', 2, 'Lời giải: x/y = 1', (40, 100, 300, 120)),
        mk_block('b4', 3, 'Câu 2. Đề bài 2', (40, 160, 400, 180)),
        mk_block('b5', 4, 'A. Đáp án 2', (40, 190, 200, 210)),
        mk_block('b6', 5, 'Lời giải: a/b = 2', (40, 220, 300, 240)),
        mk_block('b7', 6, 'Lời giải: Câu không có đề', (40, 280, 300, 300)),
    ]
    document = ExtractedDocument(
        document_id=doc_id,
        suggested_title='Test',
        anchors=[{'kind': 'pdf_page', 'page': 1, 'width': 600, 'height': 800}],
        blocks=blocks,
        warnings=[],
    )
    q1 = QuestionDraft(
        id=q1_id, chapter_id=ch_id, source_number='1',
        stem=[TextRun(text='Đề bài 1')],
        choices=[ChoiceDraft(id=c1_id, content=[TextRun(text='Đáp án 1')], source_refs=[blocks[1].source])],
        explanation=[TextRun(text='x/y = 1')],
        source_refs=[blocks[0].source, blocks[1].source, blocks[2].source],
    )
    q2 = QuestionDraft(
        id=q2_id, chapter_id=ch_id, source_number='2',
        stem=[TextRun(text='Đề bài 2')],
        choices=[ChoiceDraft(id=c2_id, content=[TextRun(text='Đáp án 2')], source_refs=[blocks[4].source])],
        explanation=[TextRun(text='a/b = 2')],
        source_refs=[blocks[3].source, blocks[4].source, blocks[5].source],
    )
    parsed = ParsedDocument(
        title='Test',
        chapters=[ChapterDraft(id=ch_id, title='Chương 1', order=0)],
        questions=[q1, q2],
        answer_entries=[],
        unclassified=[blocks[6]],
        issues=[],
    )

    occurrences = [
        ExtractedImage(ImageLocator('p1:math:0', 'pdf', block_ids=('b3',), part='math_expression', page=1, bbox=(100, 102, 160, 118))),
        ExtractedImage(ImageLocator('p1:math:1', 'pdf', block_ids=('b6',), part='math_expression', page=1, bbox=(100, 222, 160, 238))),
        ExtractedImage(ImageLocator('p1:math:2', 'pdf', block_ids=('b3',), part='math_expression', page=1, bbox=(100, 82, 160, 112))),
        ExtractedImage(ImageLocator('p1:math:3', 'pdf', block_ids=('b1', 'b3'), part='math_expression', page=1, bbox=(100, 102, 160, 118))),
    ]
    suggestions = {s.source_key: s for s in suggest_image_targets(document, parsed, ImageExtractionResult(occurrences=occurrences))}

    assert suggestions['p1:math:0'].reason == 'math_expression_explanation'
    assert [(t.question_id, t.choice_id) for t in suggestions['p1:math:0'].targets] == [(q1_id, None)]

    assert suggestions['p1:math:1'].reason == 'math_expression_explanation'
    assert [(t.question_id, t.choice_id) for t in suggestions['p1:math:1'].targets] == [(q2_id, None)]

    assert suggestions['p1:math:2'].reason == 'explanation_math'
    assert suggestions['p1:math:2'].targets == []

    assert suggestions['p1:math:3'].reason == 'explanation_math'
    assert suggestions['p1:math:3'].targets == []


def test_pdf_and_docx_side_by_side_captions_end_to_end(uploads, tmp_path):
    from app.imports.worker import run_job
    from test_import_image_pdf import _side_by_side_figures_pdf

    # 1. PDF 2-column table with Hình 1 (circle) & Hình 2 (square)
    pdf_path = tmp_path / 'side-by-side-captions.pdf'
    _side_by_side_figures_pdf(pdf_path, bordered=True, include_captions=True)
    resp = uploads.post(
        '/api/v1/imports',
        files={'file': (pdf_path.name, pdf_path.read_bytes())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert resp.status_code == 202, resp.text
    job = resp.json()
    result = run_job(UUID(job['id']))
    assert result.state == 'succeeded' and result.image_counts == {'applied': 2}

    qs = uploads.get(f"/api/v1/banks/{job['bank_id']}/questions").json()['items']
    assert len(qs) == 1
    q = qs[0]
    assert [img['alt'] for img in q['stem_images']] == ['Hình 1', 'Hình 2']
    assert ''.join(r['text'] for r in q['stem']) == 'Quan sát Hình 1 và Hình 2 dưới đây. Phát biểu nào đúng?'

    # 2. DOCX 2-column table with Hình 1 & Hình 2
    d = Document()
    d.add_paragraph('Câu 2. Quan sát Hình 1 và Hình 2 dưới đây. Phát biểu nào đúng?')
    table = d.add_table(rows=1, cols=2)
    table.rows[0].cells[0].paragraphs[0].text = 'Hình 1'
    table.rows[0].cells[0].add_paragraph().add_run().add_picture(BytesIO(png()))
    table.rows[0].cells[1].paragraphs[0].text = 'Hình 2'
    table.rows[0].cells[1].add_paragraph().add_run().add_picture(BytesIO(png()))
    d.add_paragraph('A. Đúng')
    d.add_paragraph('B. Sai')
    out = BytesIO()
    d.save(out)
    resp2 = uploads.post(
        '/api/v1/imports',
        files={'file': ('side-by-side-captions.docx', out.getvalue())},
        data={'request_id': str(uuid4()), 'role': 'questions'},
    )
    assert resp2.status_code == 202, resp2.text
    job2 = resp2.json()
    result2 = run_job(UUID(job2['id']))
    assert result2.state == 'succeeded' and result2.image_counts == {'applied': 2}

    qs2 = uploads.get(f"/api/v1/banks/{job2['bank_id']}/questions").json()['items']
    assert len(qs2) == 1
    q2 = qs2[0]
    assert [img['alt'] for img in q2['stem_images']] == ['Hình 1', 'Hình 2']
    assert ''.join(r['text'] for r in q2['stem']) == 'Quan sát Hình 1 và Hình 2 dưới đây. Phát biểu nào đúng?'
