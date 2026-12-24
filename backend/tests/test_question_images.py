from io import BytesIO
from uuid import uuid4

import pytest
from sqlalchemy import select
from test_library import setup_bank, draft, add_question
from test_image_assets import picture, image_dir


def upload(client, bank):
    response = client.post(f"/api/v1/banks/{bank['id']}/images",
                           files={'file': ('answer-secret.svg', picture(), 'image/svg+xml')})
    assert response.status_code == 201, response.text
    return response.json()


def test_owner_upload_read_and_no_tenant_access(user_clients, image_dir):
    owner, other = user_clients
    bank = setup_bank(owner)
    asset = upload(owner, bank)
    assert set(asset) == {'id', 'media_type', 'width', 'height', 'size_bytes'}
    response = owner.get(f"/api/v1/images/{asset['id']}")
    assert response.status_code == 200
    assert response.headers['content-type'] == 'image/png'
    assert response.headers['x-content-type-options'] == 'nosniff'
    assert response.headers['cache-control'] == 'private, no-store'
    assert other.get(f"/api/v1/images/{asset['id']}").status_code == 404
    assert other.post(f"/api/v1/banks/{bank['id']}/images", files={'file': ('a.png', picture())}).status_code == 404
    assert owner.post(f"/api/v1/banks/{bank['id']}/images", headers={'Origin': 'https://evil.invalid'}, files={'file': ('a.png', picture())}).status_code == 403
    owner.cookies.clear()
    assert owner.get(f"/api/v1/images/{asset['id']}").status_code == 401


def test_draft_refs_trim_required_alt_and_same_bank(client, image_dir):
    bank = setup_bank(client)
    asset = upload(client, bank)
    q = draft(bank['chapters'][0]['id'], stem_images=[{'asset_id': asset['id'], 'alt': '  diagram  '}])
    q['choices'][0]['images'] = q['stem_images']
    saved = add_question(client, bank, q)
    assert saved['stem_images'][0]['alt'] == 'diagram'
    assert saved['choices'][0]['images'] == saved['stem_images']
    for refs in [[{'asset_id': asset['id'], 'alt': ' '}], [{'asset_id': asset['id'], 'alt': 'x' * 501}], [{'asset_id': str(uuid4()), 'alt': 'x'}]]:
        changed = saved | {'stem_images': refs}
        assert client.put(f"/api/v1/questions/{saved['id']}", json={'revision': saved['revision'], 'question': changed}).status_code == 422
    other_bank = setup_bank(client)
    other = upload(client, other_bank)
    saved['choices'][0]['images'] = [{'asset_id': other['id'], 'alt': 'foreign'}]
    assert client.put(f"/api/v1/questions/{saved['id']}", json={'revision': saved['revision'], 'question': saved}).status_code == 422
    current_bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    assert client.post(f"/api/v1/banks/{bank['id']}/restructure", json={'bank_revision': current_bank['revision'], 'question_ids': [saved['id']], 'source_block_ids': [], 'replacements': [saved]}).status_code == 422


def test_upload_commit_failure_cleans_files(client, session, image_dir, monkeypatch):
    bank = setup_bank(client)
    from sqlalchemy.exc import SQLAlchemyError
    def fail():
        raise SQLAlchemyError('failed commit')
    monkeypatch.setattr(session, 'commit', fail)
    assert client.post(f"/api/v1/banks/{bank['id']}/images", files={'file': ('a.png', picture())}).status_code == 503
    assert not [p for p in image_dir.rglob('*') if p.is_file()]


def test_upload_cleanup_still_runs_if_database_rollback_raises(client, session, image_dir, monkeypatch):
    from sqlalchemy.exc import SQLAlchemyError
    bank = setup_bank(client)
    def failed_commit():
        raise SQLAlchemyError('commit disconnected')
    def failed_rollback():
        raise RuntimeError('rollback disconnected')
    with monkeypatch.context() as changes:
        changes.setattr(session, 'commit', failed_commit)
        changes.setattr(session, 'rollback', failed_rollback)
        with pytest.raises(RuntimeError, match='rollback disconnected'):
            client.post(f"/api/v1/banks/{bank['id']}/images", files={'file': ('a.png', picture())})
    session.rollback()
    assert not [p for p in image_dir.rglob('*') if p.is_file()]


def test_delete_bank_only_its_files_after_commit(client, session, image_dir):
    from app.library.models import ImageAsset
    from app.imports.storage import resolve_stored_path
    bank, other = setup_bank(client), setup_bank(client)
    a, b = upload(client, bank), upload(client, other)
    row = session.get(ImageAsset, a['id'])
    path = resolve_stored_path(row.storage_relpath)
    other_path = resolve_stored_path(session.get(ImageAsset, b['id']).storage_relpath)
    original = row.storage_relpath
    row.storage_relpath = '../outside'
    session.commit()
    with pytest.raises(ValueError):
        client.delete(f"/api/v1/banks/{bank['id']}")
    session.rollback()
    assert path.exists() and other_path.exists()
    row.storage_relpath = original
    session.commit()
    assert client.delete(f"/api/v1/banks/{bank['id']}").status_code == 204
    assert not path.exists() and other_path.exists()


def image_question(client, bank):
    assets = [upload(client, bank) for _ in range(3)]
    refs = [{'asset_id': a['id'], 'alt': f'Diagram {i}'} for i, a in enumerate(assets)]
    q = draft(bank['chapters'][0]['id'], stem=[], stem_images=refs[:1])
    for i, c in enumerate(q['choices'][:2]):
        c['content'], c['images'] = [], refs[i+1:i+2]
    q['correct_choice_id'] = q['choices'][0]['id']
    return add_question(client, bank, q), refs


def test_image_only_publish_snapshot_and_immutable_after_replacement_deletion(client, session, image_dir):
    from test_exams import create, publish
    from test_attempts import start
    from app.exams.models import ExamVersion
    from app.library.models import Question
    bank = setup_bank(client)
    q, refs = image_question(client, bank)
    preview = client.get(f"/api/v1/questions/{q['id']}/preview").json()
    assert preview['stem_images'] == refs[:1]
    assert preview['choices'][0]['images'] == refs[1:2]
    assert set(preview) == {'id', 'stem', 'stem_images', 'choices', 'issues'}
    exam = publish(client, create(client, bank, settings={'shuffle_choices': True})).json()
    assert exam.get('published_version') == 1, exam
    version = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == exam['id']))
    assert version.question_pool_snapshot[0]['clean_stem_images'] == refs[:1]
    attempt = start(client, exam)
    item = attempt['items'][0]
    assert item['stem_images'] == refs[:1]
    assert next(c for c in item['choices'] if c['id'] == q['choices'][0]['id'])['images'] == refs[1:2]
    endpoint = f"/api/v1/attempts/{attempt['id']}/items/{item['id']}/images/{refs[0]['asset_id']}"
    before = client.get(endpoint)
    assert before.status_code == 200
    replacement = upload(client, bank)
    q['stem_images'] = [{'asset_id': replacement['id'], 'alt': 'Replacement'}]
    q['choices'][0]['images'] = []
    assert client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q}).status_code == 200
    assert client.get(endpoint).content == before.content
    session.delete(session.get(Question, q['id']))
    session.commit()
    assert client.get(endpoint).content == before.content
    again = client.get(f"/api/v1/attempts/{attempt['id']}").json()
    assert again['items'][0]['stem_images'] == refs[:1]
    assert version.question_pool_snapshot[0]['clean_stem_images'] == refs[:1]
    choice_id = q['correct_choice_id']
    assert client.put(f"/api/v1/attempts/{attempt['id']}/answers/{item['id']}", json={'selected_choice_id': choice_id}).status_code == 200
    assert client.post(f"/api/v1/attempts/{attempt['id']}/submit").json()['correct_count'] == 1


@pytest.mark.parametrize('mode', ['anonymous', 'login_required'])
def test_taker_read_only_issued_item_snapshot(user_clients, session, image_dir, mode):
    from fastapi.testclient import TestClient
    from test_exams import create, publish
    from test_sharing import link, shared_start
    from app.library.models import ImageAsset
    from app.imports.storage import resolve_stored_path
    owner, other = user_clients
    bank = setup_bank(owner)
    questions, refs = [], []
    for _ in range(3):
        q, images = image_question(owner, bank)
        questions.append(q)
        refs.append(images)
        bank = owner.get(f"/api/v1/banks/{bank['id']}").json()
    exam = publish(owner, create(owner, bank, scope_kind='mixed', total_questions=1,
        allocations=[{'chapter_id': bank['chapters'][0]['id'], 'count': 1}],
        draw_mode='non_repeating', settings={'access_mode': mode, 'shuffle_choices': True})).json()
    shared = link(owner, exam)
    with TestClient(owner.app) as guest, TestClient(owner.app) as stranger:
        taker = guest if mode == 'anonymous' else other
        started = shared_start(taker, shared)
        assert started.status_code in (200, 201), started.text
        attempt = started.json()
        item = attempt['items'][0]
        used = {r['asset_id'] for r in item['stem_images'] + [r for c in item['choices'] for r in c['images']]}
        root = f"/api/v1/attempts/{attempt['id']}/items/{item['id']}/images/"
        for identifier in used:
            assert taker.get(root + identifier).status_code == 200
            assert owner.get(root + identifier).status_code == 200
            assert stranger.get(root + identifier).status_code == 401
            assert taker.get(f'/api/v1/images/{identifier}').status_code in (401, 404)
        unused = next(r['asset_id'] for images in refs for r in images if r['asset_id'] not in used)
        assert taker.get(root + unused).status_code == 404
        assert taker.get(root.replace(item['id'], str(uuid4())) + next(iter(used))).status_code == 404
        if mode == 'anonymous':
            assert other.get(root + next(iter(used))).status_code == 404
        owner.patch(f"/api/v1/exams/{exam['id']}/share-link", json={'is_active': False})
        assert taker.get(root + next(iter(used))).status_code == 200
        row = session.get(ImageAsset, next(iter(used)))
        resolve_stored_path(row.storage_relpath).unlink()
        assert taker.get(root + str(row.id)).status_code == 404


def test_publish_batch_checks_asset_bank_and_empty_choices(client, session, image_dir):
    from test_exams import create, publish
    from app.library.models import Question
    bank = setup_bank(client)
    q, refs = image_question(client, bank)
    exam = create(client, bank)
    row = session.get(Question, q['id'])
    row.stem_images = [{'asset_id': str(uuid4()), 'alt': 'Missing'}]
    session.commit()
    assert publish(client, exam).status_code == 422
    row.stem_images = []
    session.commit()
    response = publish(client, exam)
    assert response.status_code == 422
    assert 'empty_stem' in str(response.json())


def test_image_questions_non_repeating_last_short_attempt(client, image_dir):
    from test_exams import create, publish
    from test_attempts import start
    bank = setup_bank(client)
    for _ in range(3):
        image_question(client, bank)
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    exam = publish(client, create(client, bank, scope_kind='mixed', total_questions=2,
        allocations=[{'chapter_id': bank['chapters'][0]['id'], 'count': 2}], draw_mode='non_repeating')).json()
    seen = set()
    for count in (2, 1):
        attempt = start(client, exam)
        assert len(attempt['items']) == count and attempt['draw_round'] == 1
        for item in attempt['items']:
            identifier = item['stem_images'][0]['asset_id']
            assert identifier not in seen
            seen.add(identifier)
            assert client.get(f"/api/v1/attempts/{attempt['id']}/items/{item['id']}/images/{identifier}").status_code == 200
        result = client.post(f"/api/v1/attempts/{attempt['id']}/submit").json()
        assert result['total_questions'] == count
    assert len(seen) == 3


def test_publish_and_restructure_batch_asset_queries(client, session, image_dir):
    from sqlalchemy import event
    from test_exams import create, publish
    bank = setup_bank(client)
    questions = []
    for _ in range(3):
        question, _ = image_question(client, bank)
        questions.append(question)
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    exam = create(client, bank)
    queries = []
    def capture(connection, cursor, statement, parameters, context, executemany):
        if statement.lstrip().upper().startswith('SELECT') and 'image_assets' in statement:
            queries.append(statement)
    event.listen(session.bind, 'before_cursor_execute', capture)
    try:
        assert publish(client, exam).status_code == 200
        # Publish validates once and its existing ExamDetail response validates again.
        assert len(queries) == 2
        assert all(' IN (' in query for query in queries)
        queries.clear()
        response = client.post(f"/api/v1/banks/{bank['id']}/restructure", json={
            'bank_revision': bank['revision'], 'question_ids': [q['id'] for q in questions],
            'source_block_ids': [], 'replacements': questions})
        assert response.status_code == 200, response.text
        assert len(queries) == 1
    finally:
        event.remove(session.bind, 'before_cursor_execute', capture)


def test_delete_bank_rejects_source_path_pointing_to_other_bank_image(client, session, image_dir):
    from app.imports.models import SourceDocument
    from app.library.models import ImageAsset
    from app.imports.storage import resolve_stored_path
    from test_uploads import upload as upload_document
    bank, other = setup_bank(client), setup_bank(client)
    asset = upload(client, other)
    assert upload_document(client, bank=bank['id']).status_code == 202
    source = session.scalar(select(SourceDocument).where(SourceDocument.bank_id == bank['id']))
    foreign = session.get(ImageAsset, asset['id'])
    source.storage_relpath = foreign.storage_relpath
    session.commit()
    with pytest.raises(ValueError):
        client.delete(f"/api/v1/banks/{bank['id']}")
    session.rollback()
    assert resolve_stored_path(foreign.storage_relpath).is_file()
    assert client.get(f"/api/v1/banks/{bank['id']}").status_code == 200


def test_explanation_inline_image_upload_saves_scale_without_touching_stem_or_choices(client, image_dir):
    from test_exams import create, publish
    from test_attempts import start
    bank = setup_bank(client)
    q = draft(bank['chapters'][0]['id'])
    q['correct_choice_id'] = q['choices'][0]['id']
    saved = add_question(client, bank, q)
    exp_asset = upload(client, bank)

    updated_draft = saved | {
        'explanation': [
            {'text': f"Ta có [[img:{exp_asset['id']}|140]] nên chọn A.", 'bold': False, 'underline': False}
        ],
    }
    put = client.put(
        f"/api/v1/questions/{saved['id']}",
        json={'revision': saved['revision'], 'question': updated_draft},
    )
    assert put.status_code == 200, put.text
    reloaded = client.get(f"/api/v1/questions/{saved['id']}").json()
    assert reloaded['stem_images'] == []
    assert all(c['images'] == [] for c in reloaded['choices'])
    assert reloaded['explanation'][0]['text'] == f"Ta có [[img:{exp_asset['id']}|140]] nên chọn A."
    assert client.get(f"/api/v1/images/{exp_asset['id']}").status_code == 200

    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    exam = publish(
        client,
        create(client, bank, settings={'mode': 'exam', 'show_score': True, 'show_answers': True, 'show_explanations': True}),
    ).json()
    attempt = start(client, exam)
    item = attempt['items'][0]
    assert client.put(
        f"/api/v1/attempts/{attempt['id']}/answers/{item['id']}",
        json={'selected_choice_id': saved['correct_choice_id']},
    ).status_code == 200
    assert client.post(f"/api/v1/attempts/{attempt['id']}/submit").status_code == 200
    assert client.get(
        f"/api/v1/attempts/{attempt['id']}/items/{item['id']}/images/{exp_asset['id']}"
    ).status_code == 200
