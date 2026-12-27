"""PostgreSQL contract tests; run only on the dedicated document image suite."""
from uuid import UUID, uuid4
import pytest

from test_library import setup_bank, draft, add_question
from test_question_images import upload
from test_image_assets import image_dir


@pytest.mark.parametrize('kind', ['docx', 'pdf'])
def test_manual_crop_confident_suggestion_never_auto_applies(client, session, image_dir, kind):
    from app.imports.models import ImportJob, SourceDocument, ImportImageCandidate
    from app.imports.image_candidates import persist_candidates
    from app.imports.images.types import ExtractedImage, ImageLocator, ImageExtractionResult, ImageSuggestion, ImageTarget
    from test_import_image_docx import png
    from sqlalchemy import select
    bank = setup_bank(client)
    q = add_question(client, bank, draft(bank['chapters'][0]['id']))
    jid, _ = candidate(client, session, bank)
    job = session.get(ImportJob, UUID(jid))
    document = session.get(SourceDocument, job.document_id)
    document.kind = kind
    session.commit()
    before = client.get(f"/api/v1/banks/{bank['id']}").json()['revision']
    occurrence = ExtractedImage(ImageLocator('manual:confident', kind), png(), 32, 24, 'Source description')
    suggestion = ImageSuggestion(occurrence.locator.source_key, [ImageTarget(UUID(q['id']))], 'inline_stem')
    persist_candidates(session, job, document, ImageExtractionResult([occurrence]), [suggestion], finalize=False)
    row = session.scalar(select(ImportImageCandidate).where(ImportImageCandidate.source_key == 'manual:confident'))
    assert row.state == 'pending' and row.applied_targets == [] and row.asset_id
    assert client.get(f"/api/v1/questions/{q['id']}").json()['stem_images'] == []
    assert client.get(f"/api/v1/banks/{bank['id']}").json()['revision'] == before


@pytest.mark.parametrize('case', ['answer_key', 'ambiguous', 'decorative', 'blocked', 'foreign_target'])
def test_pdf_autoattach_requires_safe_role_reason_asset_and_all_targets(client, session, image_dir, case):
    from app.imports.models import ImportJob, SourceDocument, ImportImageCandidate
    from app.imports.image_candidates import persist_candidates
    from app.imports.images.types import ExtractedImage, ImageLocator, ImageExtractionResult, ImageSuggestion, ImageTarget
    from test_import_image_docx import png
    from sqlalchemy import select
    bank = setup_bank(client)
    q = add_question(client, bank, draft(bank['chapters'][0]['id']))
    jid, _ = candidate(client, session, bank)
    job = session.get(ImportJob, UUID(jid))
    document = session.get(SourceDocument, job.document_id)
    document.kind = 'pdf'
    document.role = 'answer_key' if case == 'answer_key' else 'questions'
    targets = [ImageTarget(UUID(q['id']))]
    if case == 'foreign_target':
        foreign = setup_bank(client)
        other = add_question(client, foreign, draft(foreign['chapters'][0]['id']))
        targets.append(ImageTarget(UUID(other['id'])))
    session.commit()
    before = client.get(f"/api/v1/banks/{bank['id']}").json()['revision']
    occurrence = ExtractedImage(ImageLocator('guarded:' + case, 'pdf'),
        None if case == 'blocked' else png(), 32, 24, error_code='render_failure' if case == 'blocked' else None)
    reason = case if case in ('ambiguous', 'decorative') else 'inline_stem'
    persist_candidates(session, job, document, ImageExtractionResult([occurrence]), [ImageSuggestion(occurrence.locator.source_key, targets, reason)])
    row = session.scalar(select(ImportImageCandidate).where(ImportImageCandidate.source_key == occurrence.locator.source_key))
    assert row.state == ('blocked' if case == 'blocked' else 'pending') and row.applied_targets == []
    assert client.get(f"/api/v1/questions/{q['id']}").json()['stem_images'] == []
    assert client.get(f"/api/v1/banks/{bank['id']}").json()['revision'] == before


def test_pdf_autoattach_preserves_source_alt_order_and_decisions_on_rediscovery(client, session, image_dir):
    from app.imports.models import ImportJob, SourceDocument, ImportImageCandidate
    from app.imports.image_candidates import persist_candidates
    from app.imports.images.types import ExtractedImage, ImageLocator, ImageExtractionResult, ImageSuggestion, ImageTarget
    from test_import_image_docx import png
    from sqlalchemy import select
    bank = setup_bank(client)
    q = add_question(client, bank, draft(bank['chapters'][0]['id']))
    jid, _ = candidate(client, session, bank)
    job = session.get(ImportJob, UUID(jid))
    document = session.get(SourceDocument, job.document_id)
    document.kind = 'pdf'
    session.commit()
    before = client.get(f"/api/v1/banks/{bank['id']}").json()['revision']
    occurrences = [ExtractedImage(ImageLocator(f'ordered:{i}', 'pdf'), png(), 32, 24, hint) for i, hint in enumerate(['Source alt', ''])]
    suggestions = [ImageSuggestion(o.locator.source_key, [ImageTarget(UUID(q['id']))], 'inline_stem') for o in occurrences]
    persist_candidates(session, job, document, ImageExtractionResult(occurrences), suggestions)
    current = client.get(f"/api/v1/questions/{q['id']}").json()
    assert [r['alt'] for r in current['stem_images']] == ['Source alt', f"Hình minh họa câu {q['source_number']}"]
    assert current['revision'] == q['revision'] + 2
    assert client.get(f"/api/v1/banks/{bank['id']}").json()['revision'] == before + 2
    rows = session.scalars(select(ImportImageCandidate).where(ImportImageCandidate.source_key.like('ordered:%')).order_by(ImportImageCandidate.source_order)).all()
    assert [r.source_order for r in rows] == [0, 1]
    # User removed one applied ref and ignored the other candidate. Rediscovery cannot undo either decision.
    current['stem_images'] = []
    assert client.put(f"/api/v1/questions/{q['id']}", json={'revision': current['revision'], 'question': current}).status_code == 200
    rows[1].state = 'ignored'
    session.commit()
    revision = client.get(f"/api/v1/banks/{bank['id']}").json()['revision']
    persist_candidates(session, job, document, ImageExtractionResult(occurrences), suggestions)
    assert client.get(f"/api/v1/questions/{q['id']}").json()['stem_images'] == []
    assert client.get(f"/api/v1/banks/{bank['id']}").json()['revision'] == revision
    session.refresh(rows[1])
    assert rows[1].state == 'ignored'


def candidate(client, session, bank):
    from app.imports.models import SourceDocument, ImportJob, ImportImageCandidate
    asset = upload(client, bank)
    doc = SourceDocument(bank_id=UUID(bank['id']), filename='synthetic.docx', role='questions', kind='docx',
                         sha256=str(uuid4()), size_bytes=1, storage_relpath='synthetic.docx')
    session.add(doc)
    session.flush()
    job = ImportJob(bank_id=doc.bank_id, document_id=doc.id, role='questions', request_id=str(uuid4()),
                    payload_fingerprint='synthetic', state='succeeded')
    row = ImportImageCandidate(bank_id=doc.bank_id, document_id=doc.id, source_key='body/p0/image0',
                               extractor_version=1, asset_id=UUID(asset['id']), locator={}, suggestions=[])
    session.add_all([job, row])
    session.commit()
    return str(job.id), str(row.id)


def resolution(client, bank, cid, questions, **changes):
    return {'request_id': str(uuid4()), 'bank_revision': client.get(f"/api/v1/banks/{bank['id']}").json()['revision'],
            'actions': [{'candidate_id': cid, 'revision': 1, 'action': 'apply', 'alt': 'Sơ đồ',
                         'targets': [{'question_id': q['id'], 'question_revision': q['revision'],
                                      'choice_id': None} for q in questions]}], **changes}


def test_apply_candidate_targets_same_bank_atomically(client, session, image_dir):
    bank = setup_bank(client)
    qs = []
    for _ in range(2):
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
        qs.append(add_question(client, bank, draft(bank['chapters'][0]['id'])))
    job, cid = candidate(client, session, bank)
    body = resolution(client, bank, cid, qs)
    body['actions'][0]['targets'][1]['choice_id'] = str(uuid4())
    url = f'/api/v1/imports/{job}/image-resolutions'
    assert client.post(url, json=body).status_code == 422
    assert client.get(f"/api/v1/questions/{qs[0]['id']}").json()['stem_images'] == []
    body['actions'][0]['targets'][1]['choice_id'] = None
    result = client.post(url, json=body)
    assert result.status_code == 200, result.text
    for q in qs:
        current = client.get(f"/api/v1/questions/{q['id']}").json()
        assert current['stem'] == q['stem'] and current['revision'] == q['revision'] + 1
        assert len(current['stem_images']) == 1
    assert client.get(f'/api/v1/imports/{job}/images').json()['items'][0]['state'] == 'applied'


def test_stale_candidate_or_question_rejected(client, session, image_dir):
    bank = setup_bank(client)
    q = add_question(client, bank, draft(bank['chapters'][0]['id']))
    job, cid = candidate(client, session, bank)
    body = resolution(client, bank, cid, [q])
    body['actions'][0]['targets'][0]['question_revision'] += 1
    assert client.post(f'/api/v1/imports/{job}/image-resolutions', json=body).status_code == 409
    body['actions'][0]['targets'][0]['question_revision'] = q['revision']
    body['actions'][0]['revision'] = 2
    assert client.post(f'/api/v1/imports/{job}/image-resolutions', json=body).status_code == 409
    body['actions'][0]['revision'] = 1
    body['actions'][0]['alt'] = 'x' * 501
    assert client.post(f'/api/v1/imports/{job}/image-resolutions', json=body).status_code == 422


def test_apply_allows_blank_alt_with_default_fallback(client, session, image_dir):
    bank = setup_bank(client)
    q = add_question(client, bank, draft(bank['chapters'][0]['id']))
    job, cid = candidate(client, session, bank)
    body = resolution(client, bank, cid, [q])
    body['actions'][0]['alt'] = ''
    result = client.post(f'/api/v1/imports/{job}/image-resolutions', json=body)
    assert result.status_code == 200, result.text
    current = client.get(f"/api/v1/questions/{q['id']}").json()
    assert len(current['stem_images']) == 1
    assert current['stem_images'][0]['alt'] == 'Hình minh họa'


def test_resolution_request_replay(client, session, image_dir):
    bank = setup_bank(client)
    q = add_question(client, bank, draft(bank['chapters'][0]['id']))
    job, cid = candidate(client, session, bank)
    body = resolution(client, bank, cid, [q])
    url = f'/api/v1/imports/{job}/image-resolutions'
    first = client.post(url, json=body)
    assert first.status_code == 200
    assert client.post(url, json=body).json() == first.json()
    body['actions'][0]['alt'] = 'Khác'
    assert client.post(url, json=body).status_code == 409
    assert len(client.get(f"/api/v1/questions/{q['id']}").json()['stem_images']) == 1


def test_cross_owner_and_cross_bank_denied(user_clients, session, image_dir):
    owner, other = user_clients
    bank, foreign = setup_bank(owner), setup_bank(owner)
    q = add_question(owner, foreign, draft(foreign['chapters'][0]['id']))
    job, cid = candidate(owner, session, bank)
    body = resolution(owner, bank, cid, [q])
    url = f'/api/v1/imports/{job}/image-resolutions'
    assert other.get(f'/api/v1/imports/{job}/images').status_code == 404
    assert other.post(url, json=body).status_code == 404
    assert owner.post(url, json=body).status_code == 422


def test_manual_pdf_crop_is_bounded_owned_and_idempotent(user_clients, session, image_dir):
    from app.imports.models import SourceDocument, ImportJob
    from app.imports.storage import resolve_stored_path
    from reportlab.pdfgen import canvas
    owner, other = user_clients
    bank = setup_bank(owner)
    doc = SourceDocument(bank_id=UUID(bank['id']), filename='crop.pdf', role='questions', kind='pdf',
        sha256='synthetic-pdf', size_bytes=1, storage_relpath=f"{bank['id']}/synthetic.pdf", page_count=1)
    session.add(doc)
    session.flush()
    path = resolve_stored_path(doc.storage_relpath)
    path.parent.mkdir(parents=True, exist_ok=True)
    c = canvas.Canvas(str(path), pagesize=(400, 500))
    c.rect(40, 200, 100, 100)
    c.save()
    job = ImportJob(bank_id=doc.bank_id, document_id=doc.id, role='questions', request_id=str(uuid4()),
                    payload_fingerprint='crop', state='succeeded')
    session.add(job)
    session.commit()
    url = f'/api/v1/imports/{job.id}/image-crops'
    body = {'request_id': str(uuid4()), 'page': 1, 'bbox': [35, 195, 145, 305]}
    assert other.post(url, json=body).status_code == 404
    for page, bbox in [(2, body['bbox']), (1, [-1, 0, 10, 10]), (1, [0, 0, 401, 20])]:
        assert owner.post(url, json={**body, 'page': page, 'bbox': bbox}).status_code == 422
    first = owner.post(url, json=body)
    assert first.status_code == 200, first.text
    assert first.json()['state'] == 'pending' and first.json()['asset_id']
    assert owner.post(url, json=body).json()['id'] == first.json()['id']
    assert owner.post(url, json={**body, 'bbox': [0, 0, 100, 100]}).status_code == 409
    assert owner.get(f'/api/v1/imports/{job.id}/images').json()['total'] == 1


def test_concurrent_resolutions_have_one_winner(client, session, test_engine, image_dir):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from sqlalchemy.orm import Session
    from fastapi import HTTPException
    from app.imports.schemas import ImageResolutionRequest
    from app.imports.image_candidates import apply_image_resolutions
    from app.library.models import Bank
    bank = setup_bank(client)
    q = add_question(client, bank, draft(bank['chapters'][0]['id']))
    job, cid = candidate(client, session, bank)
    owner = session.get(Bank, UUID(bank['id'])).owner_id
    bodies = [ImageResolutionRequest(**resolution(client, bank, cid, [q])) for _ in range(2)]
    barrier = Barrier(2)
    def apply(body):
        with Session(test_engine) as db:
            barrier.wait(timeout=10)
            try:
                apply_image_resolutions(db, UUID(job), owner, body)
                db.commit()
                return 200
            except HTTPException as exc:
                db.rollback()
                return exc.status_code
    with ThreadPoolExecutor(max_workers=2) as executor:
        assert sorted(executor.map(apply, bodies)) == [200, 409]
    assert len(client.get(f"/api/v1/questions/{q['id']}").json()['stem_images']) == 1
