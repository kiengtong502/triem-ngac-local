import random
from uuid import uuid4

import pytest

from app.attempts.snapshot import build_attempt_items
from app.exams.models import ExamVersion
from test_attempt_snapshot import pool_question
from test_exams import create, publish, valid_bank


def published_pool(client, size=23, count=10, **settings):
    from test_library import setup_bank, draft, add_question
    bank = setup_bank(client)
    for i in range(size):
        q = draft(bank['chapters'][0]['id'], source_number=str(i + 1), stem=[{'text': f'Question {i + 1}'}])
        q['correct_choice_id'] = q['choices'][0]['id']
        add_question(client, bank, q)
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    response = publish(client, create(client, bank, scope_kind='mixed', total_questions=count,
        allocations=[{'chapter_id': bank['chapters'][0]['id'], 'count': count}],
        draw_mode='non_repeating', settings={'mode': 'exam', **settings}))
    assert response.status_code == 200, response.text
    return response.json()


def progress(client, exam):
    r = client.get(f"/api/v1/exams/{exam['id']}/draw-progress")
    assert r.status_code == 200, r.text
    return r.json()


def start_response(client, exam, **body):
    return client.post(f"/api/v1/exams/{exam['id']}/attempts", json=body)


def finish(client, attempt):
    r = client.post(f"/api/v1/attempts/{attempt['id']}/submit")
    assert r.status_code == 200, r.text
    return r.json()


def test_committed_issued_items_progress_short_grade_and_explicit_restart(client, session):
    from sqlalchemy import select
    from app.attempts.models import AttemptItem
    exam = published_pool(client)
    assert progress(client, exam) == dict(round_number=1, pool_total=23, seen_count=0, remaining_count=23,
        next_attempt_count=10, has_active_attempt=False, can_start_new_round=False, repeat_wrong_in_round=False)
    seen = set()
    for count in (10, 10, 3):
        response = start_response(client, exam)
        assert response.status_code == 200, response.text
        attempt = response.json()
        assert attempt['draw_round'] == 1 and len(attempt['items']) == count
        ids = set(session.scalars(select(AttemptItem.question_id).where(AttemptItem.attempt_id == attempt['id'])))
        assert not seen & ids
        seen |= ids
        assert start_response(client, exam).json()['id'] == attempt['id']
        assert progress(client, exam)['seen_count'] == len(seen)
        for item in attempt['items']:
            stored = session.get(AttemptItem, item['id'])
            client.put(f"/api/v1/attempts/{attempt['id']}/answers/{item['id']}", json={'selected_choice_id': str(stored.correct_choice_id)})
        assert finish(client, attempt)['score'] == 10
    assert progress(client, exam)['can_start_new_round']
    exhausted = start_response(client, exam)
    assert exhausted.status_code == 409 and exhausted.json()['code'] == 'question_pool_exhausted'
    assert exhausted.json()['details']['remaining_count'] == 0
    second = start_response(client, exam, restart_after_round=1).json()
    assert second['draw_round'] == 2
    assert start_response(client, exam, restart_after_round=1).json()['id'] == second['id']
    finish(client, second)
    assert start_response(client, exam, restart_after_round=1).json()['code'] == 'stale_draw_round'
    assert len(client.get(f"/api/v1/exams/{exam['id']}/attempts").json()) == 4


def test_early_restart_and_invalid_body_and_old_mode(client):
    exam = published_pool(client, size=3, count=2)
    assert start_response(client, exam, restart_after_round=1).json()['code'] == 'draw_round_not_exhausted'
    for value in (0, -1, True, 1.5, '1'):
        assert start_response(client, exam, restart_after_round=value).status_code == 422
    from test_attempts import published
    old, _ = published(client)
    assert progress(client, old) is None
    assert start_response(client, old, restart_after_round=1).json()['code'] == 'draw_mode_not_supported'


def test_expired_exhaustion_conflict_commits_and_get_is_read_only(client, session):
    from datetime import datetime, timedelta, timezone
    from sqlalchemy.orm import Session
    from app.attempts.models import Attempt
    exam = published_pool(client, size=2, count=2, duration_minutes=1)
    first = start_response(client, exam).json()
    stored = session.get(Attempt, first['id'])
    stored.expires_at = datetime.now(timezone.utc) - timedelta(seconds=2)
    session.commit()
    assert not progress(client, exam)['has_active_attempt']
    with Session(session.bind) as db:
        assert db.get(Attempt, stored.id).state == 'in_progress'
    assert start_response(client, exam).json()['code'] == 'question_pool_exhausted'
    with Session(session.bind) as db:
        assert db.get(Attempt, stored.id).state == 'expired_submitted'


def make_version(sizes=(48,), counts=(20,), scope='mixed'):
    chapters = [str(uuid4()) for _ in sizes]
    pool = [pool_question(c) for c, size in zip(chapters, sizes) for _ in range(size)]
    return ExamVersion(scope_kind=scope, draw_mode='non_repeating', settings={},
        question_pool_snapshot=pool, selection_rules={'resolved_allocations': [
            {'chapter_id': c, 'count': count} for c, count in zip(chapters, counts)]})


def test_three_draws_exhaust_pool_without_repeats():
    v = make_version()
    seen = set()
    for count in (20, 20, 8, 0):
        items = build_attempt_items(v, random.Random(3), excluded_question_ids=seen)
        ids = {i.question_id for i in items}
        assert len(items) == len(ids) == count
        assert not seen & ids
        seen |= ids
    assert len(seen) == 48


def test_mixed_fill_only_positive_chapters_and_short_tail():
    v = make_version((10, 30, 20), (10, 10, 0))
    seen = {q['question_id'] for q in v.question_pool_snapshot[:8]}
    items = build_attempt_items(v, random.Random(2), excluded_question_ids=seen)
    ids = {str(i.question_id) for i in items}
    assert len(ids) == 20
    assert sum(q['question_id'] in ids for q in v.question_pool_snapshot[:10]) == 2
    seen |= ids
    items = build_attempt_items(v, excluded_question_ids=seen)
    assert len(items) == 12
    assert not {str(i.question_id) for i in items} & seen
    assert not {str(i.question_id) for i in items} & {q['question_id'] for q in v.question_pool_snapshot[40:]}


def test_mixed_eight_remaining_and_old_mode_ignores_exclusions():
    v = make_version((10, 30, 20), (10, 10, 0))
    seen = {q['question_id'] for q in v.question_pool_snapshot[:32]}
    assert len(build_attempt_items(v, excluded_question_ids=seen)) == 8
    v.draw_mode = 'per_attempt'
    assert len(build_attempt_items(v, excluded_question_ids=seen)) == 20


def test_non_repeating_preserves_choice_identity_lock_and_whitelist():
    v = make_version((3,), (3,))
    v.settings = {'shuffle_choices': True, 'shuffle_questions': True}
    v.question_pool_snapshot[0]['shuffle_locked'] = True
    for q in v.question_pool_snapshot:
        q['source_refs'] = ['private']
        q['clean_choices'][0]['answer_evidence'] = ['private']
    items = build_attempt_items(v, random.Random(1))
    for item in items:
        q = next(q for q in v.question_pool_snapshot if q['question_id'] == str(item.question_id))
        assert str(item.correct_choice_id) == q['correct_choice_id']
        assert set(item.displayed_choice_ids) == {c['id'] for c in q['clean_choices']}
        if q['shuffle_locked']:
            assert item.displayed_choice_ids == [c['id'] for c in q['clean_choices']]
        assert 'private' not in str(item)


@pytest.mark.parametrize('scope', ['chapter', 'whole_bank'])
def test_non_mixed_scope_still_uses_entire_published_pool(scope):
    v = make_version((23,), (10,), scope)
    items = build_attempt_items(v)
    assert len(items) == 23
    assert build_attempt_items(v, excluded_question_ids={i.question_id for i in items}) == []


def test_non_repeating_can_be_persisted_and_published(client, session):
    bank, _ = valid_bank(client)
    exam = create(client, bank, draw_mode='non_repeating')
    response = publish(client, exam)
    assert response.status_code == 200, response.text
    assert response.json()['draw_mode'] == 'non_repeating'


def test_account_identity_shared_across_owner_login_and_independent_people(user_clients):
    from test_sharing import link
    owner, other = user_clients
    exam = published_pool(owner, size=3, count=2)
    shared = link(owner, exam)
    endpoint = f"/api/v1/shared/{shared['token']}"
    first = start_response(owner, exam).json()
    finish(owner, first)
    assert owner.get(endpoint).json()['draw_progress']['remaining_count'] == 1
    assert other.get(endpoint).json()['draw_progress']['remaining_count'] == 3
    assert other.get(f"/api/v1/exams/{exam['id']}/draw-progress").status_code == 404
    second = owner.post(endpoint + '/attempts', json={}).json()
    assert len(second['items']) == 1
    assert progress(owner, exam)['has_active_attempt']
    assert start_response(owner, exam, restart_after_round=1).json()['code'] == 'draw_round_active'
    finish(owner, second)
    assert progress(owner, exam)['can_start_new_round']
    # Self-practice and login share keep their own established limits and access.
    third = start_response(owner, exam, restart_after_round=1).json()
    assert third['draw_round'] == 2
    assert other.post(endpoint + '/attempts', json={}).json()['draw_round'] == 1


@pytest.mark.parametrize('access_mode', ['name_required', 'anonymous'])
def test_browser_identity_name_token_rotation_and_logged_in_account(user_clients, access_mode):
    from fastapi.testclient import TestClient
    from test_sharing import link
    owner, logged_in = user_clients
    exam = published_pool(owner, size=3, count=2, access_mode=access_mode)
    shared = link(owner, exam)
    path = f"/api/v1/shared/{shared['token']}"
    first = logged_in.post(path + '/attempts', json={'taker_display_name': 'First'}).json()
    assert len(first['items']) == 2
    finish(logged_in, first)
    # Another browser with the same logged-in account still has its own browser progress.
    with TestClient(owner.app) as fresh:
        fresh.cookies.set('triem_ngac_session', logged_in.cookies.get('triem_ngac_session', ''))
        assert fresh.get(path).json()['draw_progress']['remaining_count'] == 3
    rotated = link(owner, exam, rotate=True)
    assert logged_in.get(path).status_code == 404
    path = f"/api/v1/shared/{rotated['token']}"
    assert logged_in.get(path).json()['draw_progress']['remaining_count'] == 1
    second = logged_in.post(path + '/attempts', json={'taker_display_name': 'Changed'}).json()
    assert len(second['items']) == 1
    finish(logged_in, second)
    assert logged_in.get(path).json()['draw_progress']['can_start_new_round']
    owner.patch(f"/api/v1/exams/{exam['id']}/share-link", json={'is_active': False})
    assert logged_in.post(path + '/attempts', json={'taker_display_name': 'Changed', 'restart_after_round': 1}).status_code == 404


def test_limits_resume_and_restart_do_not_reset_history(client):
    exam = published_pool(client, size=2, count=2, max_attempts=1)
    first = start_response(client, exam).json()
    assert start_response(client, exam).json()['id'] == first['id']
    assert start_response(client, exam, restart_after_round=1).json()['code'] == 'draw_round_active'
    finish(client, first)
    assert not progress(client, exam)['can_start_new_round']
    assert start_response(client, exam, restart_after_round=1).json()['code'] == 'attempt_limit_reached'


@pytest.mark.parametrize('mode', ['login_required', 'name_required', 'anonymous'])
def test_shared_limits_progress_access_and_optional_body(user_clients, mode):
    from fastapi.testclient import TestClient
    from test_sharing import link
    owner, taker = user_clients
    exam = published_pool(owner, size=2, count=2, access_mode=mode, max_attempts=1)
    shared = link(owner, exam)
    path = f"/api/v1/shared/{shared['token']}"
    with TestClient(owner.app) as anonymous:
        if mode == 'login_required':
            assert anonymous.get(path).json().get('draw_progress') is None
            assert anonymous.post(path + '/attempts').status_code == 401
        assert anonymous.get(f"/api/v1/exams/{exam['id']}/draw-progress").status_code == 401
    body = {'taker_display_name': 'First'} if mode == 'name_required' else None
    r = taker.post(path + '/attempts', **({'json': body} if body else {}))
    assert r.status_code == 200, r.text
    first = r.json()
    assert taker.post(path + '/attempts', json=body or {}).json()['id'] == first['id']
    finish(taker, first)
    info = taker.get(path).json()
    assert not info['draw_progress']['can_start_new_round'] and info['used_attempts'] == 1
    response = taker.post(path + '/attempts', json={'taker_display_name': 'Changed', 'restart_after_round': 1})
    assert response.json()['code'] == 'attempt_limit_reached'


@pytest.mark.parametrize('restart', [False, True])
def test_two_postgresql_sessions_serialize_start_and_restart(client, session, restart):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier
    from uuid import UUID
    from sqlalchemy.orm import Session
    from app.attempts.service import start_or_resume_attempt
    exam = published_pool(client, size=2, count=2)
    if restart:
        finish(client, start_response(client, exam).json())
    barrier = Barrier(2)
    def run():
        with Session(session.bind) as fresh:
            barrier.wait(timeout=10)
            result = start_or_resume_attempt(fresh, UUID(exam['id']), restart_after_round=1 if restart else None)
            fresh.commit()
            return result
    with ThreadPoolExecutor(max_workers=2) as executor:
        a, b = list(executor.map(lambda _: run(), range(2)))
    assert a.id == b.id and a.draw_round == b.draw_round == (2 if restart else 1)
    assert sorted([a.resumed, b.resumed]) == [False, True]


def test_failed_item_creation_rolls_back_without_consuming_questions(client, session, monkeypatch):
    from app.attempts import service
    exam = published_pool(client, size=3, count=2)
    original = service._session_view
    def broken(*args, **kwargs):
        raise RuntimeError('simulated response failure after items flushed')
    with monkeypatch.context() as m:
        m.setattr(service, '_session_view', broken)
        with pytest.raises(RuntimeError, match='simulated response failure'):
            start_response(client, exam)
    assert progress(client, exam)['remaining_count'] == 3
    assert client.get(f"/api/v1/exams/{exam['id']}/attempts").json() == []
    assert len(start_response(client, exam).json()['items']) == 2


def test_new_version_and_old_null_round_records_do_not_consume_progress(client, session):
    from app.attempts.models import Attempt
    from app.exams.models import ExamVersion
    from sqlalchemy import select
    exam = published_pool(client, size=3, count=2)
    first = start_response(client, exam).json()
    version_id = first['exam_version_id']
    assert publish(client, exam).status_code == 200
    assert progress(client, exam)['remaining_count'] == 3
    assert start_response(client, exam).json()['id'] == first['id']
    finish(client, first)
    second = start_response(client, exam).json()
    assert second['exam_version_id'] != version_id
    assert session.scalar(select(ExamVersion).where(ExamVersion.id == version_id)).draw_mode == 'non_repeating'
    finish(client, second)
    stored = session.get(Attempt, second['id'])
    stored.draw_round = None
    session.commit()
    assert progress(client, exam)['remaining_count'] == 3


def test_non_repeating_analytics_counts_actual_issued_items(client):
    exam = published_pool(client, size=3, count=2)
    for _ in range(2):
        finish(client, start_response(client, exam).json())
    response = client.get(f"/api/v1/exams/{exam['id']}/analytics").json()
    assert response['total_attempts'] == 2
    assert sorted(r['total_questions'] for r in response['attempts']) == [1, 2]
    assert all(q['seen_count'] == 1 for q in response['question_stats'])
