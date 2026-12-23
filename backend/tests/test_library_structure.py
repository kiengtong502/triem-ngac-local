from concurrent.futures import ThreadPoolExecutor
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.library import service
from app.library.models import Chapter, Choice, Question
from test_library import setup_bank, draft, add_question
from test_image_assets import image_dir


def latest(client, bank):
    return client.get(f"/api/v1/banks/{bank['id']}").json()


def rows(session, chapter):
    return list(session.scalars(select(Question).where(Question.chapter_id == UUID(chapter)).order_by(Question.order, Question.id)))


def create(client, bank, chapter, question_id=None, **anchor):
    question = draft(chapter)
    if question_id is not None:
        question['id'] = question_id
    body = {'bank_revision': latest(client, bank)['revision'], 'question': question, **anchor}
    response = client.post(f"/api/v1/banks/{bank['id']}/questions", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_insert_move_delete_dense_and_source_numbers(client, session):
    bank = setup_bank(client)
    chapter = bank['chapters'][0]['id']
    a = create(client, bank, chapter)
    b = create(client, bank, chapter)
    middle = create(client, bank, chapter, before_id=b['id'])
    first = create(client, bank, chapter, before_id=a['id'])
    last = create(client, bank, chapter, after_id=b['id'])
    expected = [first, a, middle, b, last]
    position = client.get(f"/api/v1/questions/{middle['id']}/position")
    assert position.status_code == 200
    assert position.json() == {'index': 2, 'total': 5, 'previous_id': a['id'], 'next_id': b['id']}
    assert [str(q.id) for q in rows(session, chapter)] == [q['id'] for q in expected]
    revision = latest(client, bank)['revision']
    response = client.post(f"/api/v1/questions/{middle['id']}/move", json={'bank_revision': revision, 'direction': 'down'})
    assert response.status_code == 200, response.text
    assert response.json()['revision'] == revision + 1
    assert [str(q.id) for q in rows(session, chapter)] == [q['id'] for q in [first, a, b, middle, last]]
    assert session.get(Question, UUID(middle['id']), populate_existing=True).revision == middle['revision']
    response = client.delete(f"/api/v1/questions/{middle['id']}?bank_revision={revision+1}&revision={middle['revision']}")
    assert response.status_code == 200, response.text
    assert [q.order for q in rows(session, chapter)] == list(range(4))
    assert all(q.source_number == '1' for q in rows(session, chapter))
    assert session.scalar(select(Choice.id).where(Choice.question_id == UUID(middle['id']))) is None


def test_anchor_validation_stale_delete_and_cross_bank(client, session):
    bank = setup_bank(client)
    chapter = bank['chapters'][0]['id']
    a = create(client, bank, chapter)
    other = setup_bank(client)
    foreign = create(client, other, other['chapters'][0]['id'])
    body = {'bank_revision': latest(client, bank)['revision'], 'question': draft(chapter), 'before_id': foreign['id']}
    assert client.post(f"/api/v1/banks/{bank['id']}/questions", json=body).status_code == 422
    body.update(before_id=a['id'], after_id=a['id'])
    assert client.post(f"/api/v1/banks/{bank['id']}/questions", json=body).status_code == 422
    revision = latest(client, bank)['revision']
    assert client.delete(f"/api/v1/questions/{a['id']}?bank_revision={revision}&revision=99").status_code == 409
    assert client.delete(f"/api/v1/questions/{a['id']}?bank_revision={revision-1}&revision=1").status_code == 409
    assert latest(client, bank)['revision'] == revision
    assert len(rows(session, chapter)) == 1


@pytest.mark.parametrize('action', ['move_questions', 'delete_questions'])
def test_delete_chapter_explicit_actions_and_last_chapter(client, session, action):
    bank = setup_bank(client)
    source = bank['chapters'][0]['id']
    a = create(client, bank, source)
    b = create(client, bank, source)
    bank = latest(client, bank)
    bank = client.post(f"/api/v1/banks/{bank['id']}/chapters", json={'bank_revision': bank['revision'], 'title': 'Target'}).json()
    target = bank['chapters'][1]['id']
    first = create(client, bank, target)
    revision = latest(client, bank)['revision']
    url = f"/api/v1/chapters/{source}?bank_revision={revision}"
    assert client.delete(url).status_code == 422
    assert client.delete(url + '&action=move_questions&target_chapter_id=' + source).status_code == 422
    assert latest(client, bank)['revision'] == revision
    response = client.delete(url + f'&action={action}&target_chapter_id={target}')
    assert response.status_code == 200, response.text
    assert response.json()['revision'] == revision + 1
    assert [c['order'] for c in response.json()['chapters']] == [0]
    if action == 'move_questions':
        assert [str(q.id) for q in rows(session, target)] == [first['id'], a['id'], b['id']]
        saved = client.get(f"/api/v1/questions/{a['id']}").json()
        assert saved['revision'] == a['revision'] + 1
        assert saved['choices'] == a['choices']
        assert saved['source_refs'] == a['source_refs']
    else:
        assert client.get(f"/api/v1/questions/{a['id']}").status_code == 404
    revision = latest(client, bank)['revision']
    assert client.delete(f"/api/v1/chapters/{target}?bank_revision={revision}&action=delete_questions").json()['chapters'] == []


def test_chapter_insert_move_legacy_order_and_question_transfer(client, session):
    bank = setup_bank(client)
    a = bank['chapters'][0]
    bank = client.post(f"/api/v1/banks/{bank['id']}/chapters", json={'bank_revision': bank['revision'], 'title': 'Before', 'before_id': a['id']}).json()
    assert [c['title'] for c in bank['chapters']] == ['Before', 'Chapter']
    target = bank['chapters'][0]
    first_chapter = a['id'] < target['id']
    q = create(client, bank, a['id'], question_id=str(UUID(int=2 if first_chapter else 1)))
    existing = create(client, bank, target['id'], question_id=str(UUID(int=1 if first_chapter else 2)))
    for chapter in session.scalars(select(Chapter).where(Chapter.bank_id == UUID(bank['id']))):
        chapter.order = 7
    session.commit()
    all_questions = client.get(f"/api/v1/banks/{bank['id']}/questions").json()['items']
    assert [item['chapter_id'] for item in all_questions] == sorted([a['id'], target['id']])
    moved = q | {'chapter_id': target['id']}
    response = client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': moved})
    assert response.status_code == 200
    assert [str(q.id) for q in rows(session, target['id'])] == [existing['id'], q['id']]
    bank = latest(client, bank)
    response = client.patch(f"/api/v1/chapters/{a['id']}", json={'bank_revision': bank['revision'], 'title': 'Renamed', 'order': 0})
    assert response.status_code == 200
    assert [c['title'] for c in response.json()['chapters']] == ['Renamed', 'Before']
    assert [c['order'] for c in response.json()['chapters']] == [0, 1]


def test_whole_chapter_neighbor_over_50_and_legacy_duplicates(client, session):
    bank = setup_bank(client)
    chapter = bank['chapters'][0]['id']
    ids = [create(client, bank, chapter)['id'] for _ in range(52)]
    revision = latest(client, bank)['revision']
    response = client.post(f'/api/v1/questions/{ids[49]}/move', json={'bank_revision': revision, 'direction': 'down'})
    assert response.status_code == 200
    assert [str(q.id) for q in rows(session, chapter)][49:51] == [ids[50], ids[49]]
    for q in rows(session, chapter):
        q.order = 7
    session.commit()
    stable = sorted(ids)
    response = client.post(f'/api/v1/questions/{stable[0]}/move', json={'bank_revision': revision+1, 'direction': 'up'})
    assert response.status_code == 200
    assert [str(q.id) for q in rows(session, chapter)] == stable
    assert [q.order for q in rows(session, chapter)] == list(range(52))


def test_transaction_rollback_and_two_postgres_sessions(client, session, test_engine, monkeypatch):
    bank = setup_bank(client)
    chapter = bank['chapters'][0]['id']
    q = create(client, bank, chapter)
    bank = latest(client, bank)
    original = service.get_bank
    def broken(*args):
        raise RuntimeError('mid-transaction')
    monkeypatch.setattr(service, 'get_bank', broken)
    with pytest.raises(RuntimeError, match='mid-transaction'):
        client.delete(f"/api/v1/questions/{q['id']}?bank_revision={bank['revision']}&revision={q['revision']}")
    monkeypatch.setattr(service, 'get_bank', original)
    assert latest(client, bank)['revision'] == bank['revision']
    assert client.get(f"/api/v1/questions/{q['id']}").status_code == 200
    session.rollback()
    def move():
        with Session(test_engine) as db:
            try:
                service.move_question(db, UUID(q['id']), bank['revision'], 'up')
                db.commit()
                return 200
            except HTTPException as exc:
                db.rollback()
                return exc.status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: move(), range(2)))
    assert sorted(results) == [200, 409]
    assert latest(client, bank)['revision'] == bank['revision'] + 1


@pytest.mark.parametrize('delete', ['question', 'chapter'])
def test_image_snapshot_attempt_and_exam_validation_after_delete(client, session, image_dir, delete):
    from test_question_images import image_question
    from test_exams import create as exam_create, publish
    from test_attempts import start
    from app.exams.models import ExamVersion
    bank = setup_bank(client)
    q, refs = image_question(client, bank)
    exam = publish(client, exam_create(client, bank, scope_kind='chapter', scope_chapter_id=q['chapter_id'])).json()
    assert exam['status'] == 'published'
    attempt = start(client, exam)
    item = attempt['items'][0]
    image_url = f"/api/v1/attempts/{attempt['id']}/items/{item['id']}/images/{refs[0]['asset_id']}"
    before_image = client.get(image_url).content
    snapshot = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == UUID(exam['id']))).question_pool_snapshot
    bank = latest(client, bank)
    if delete == 'question':
        response = client.delete(f"/api/v1/questions/{q['id']}?bank_revision={bank['revision']}&revision={q['revision']}")
    else:
        response = client.delete(f"/api/v1/chapters/{q['chapter_id']}?bank_revision={bank['revision']}&action=delete_questions")
    assert response.status_code == 200, response.text
    assert client.get(image_url).content == before_image
    assert client.get(f"/api/v1/images/{refs[0]['asset_id']}").status_code == 200
    assert session.scalar(select(ExamVersion).where(ExamVersion.exam_id == UUID(exam['id']))).question_pool_snapshot == snapshot
    report = client.post(f"/api/v1/exams/{exam['id']}/validate").json()
    assert not report['valid']
    if delete == 'chapter':
        assert any(i['code'] == 'invalid_chapter' for i in report['blocking_issues'])
    assert publish(client, exam).status_code == 422
    from test_attempts import answer as submit_answer
    assert submit_answer(client, attempt, 0, q['correct_choice_id']).status_code == 200
    assert client.post(f"/api/v1/attempts/{attempt['id']}/submit").json()['correct_count'] == 1


def test_undo_deleted_question_and_stale_merge_preview(client, session):
    from test_matching import seed, preview
    from test_merge import apply
    bank, qs, job, entry = seed(client, session)
    p = preview(client, bank, job)
    moved = client.post(f"/api/v1/questions/{qs[0]['id']}/move", json={'bank_revision': p['bank_revision'], 'direction': 'down'})
    assert moved.status_code == 200
    assert apply(client, bank, p).status_code == 409
    assert apply(client, bank, p, bank_revision=moved.json()['revision']).status_code == 409
    p = preview(client, bank, job)
    operation = apply(client, bank, p).json()
    q = client.get(f"/api/v1/questions/{qs[0]['id']}").json()
    revision = latest(client, bank)['revision']
    assert client.delete(f"/api/v1/questions/{q['id']}?bank_revision={revision}&revision={q['revision']}").status_code == 200
    for endpoint in ['undo-preview', 'undo']:
        response = client.post(f"/api/v1/merge-operations/{operation['operation_id']}/{endpoint}", json={'bank_revision': revision+1, 'resolutions': []})
        assert response.status_code == 409
        assert response.json()['code'] == 'question_missing'
    assert apply(client, bank, p, bank_revision=revision+1).status_code == 200  # applied operation is idempotent


def test_structural_owner_origin_and_foreign_target(user_clients):
    owner, other = user_clients
    bank = setup_bank(owner)
    q = create(owner, bank, bank['chapters'][0]['id'])
    revision = latest(owner, bank)['revision']
    foreign = setup_bank(other)
    chapter = bank['chapters'][0]['id']
    for kind, identifier in [('questions', q['id']), ('chapters', chapter)]:
        path = f'/api/v1/{kind}/{identifier}'
        assert other.post(path + '/move', json={'bank_revision': revision, 'direction': 'up'}).status_code == 404
        assert other.delete(path + f'?bank_revision={revision}&revision=1').status_code == 404
        assert owner.post(path + '/move', headers={'Origin': 'https://evil.invalid'}, json={'bank_revision': revision, 'direction': 'up'}).status_code == 403
        assert owner.delete(path + f'?bank_revision={revision}&revision=1', headers={'Origin': 'https://evil.invalid'}).status_code == 403
    response = owner.delete(f"/api/v1/chapters/{chapter}?bank_revision={revision}&action=move_questions&target_chapter_id={foreign['chapters'][0]['id']}")
    assert response.status_code == 422
    assert latest(owner, bank)['revision'] == revision
