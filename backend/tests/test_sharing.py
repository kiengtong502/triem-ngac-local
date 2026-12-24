from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from test_attempts import answer, assert_hidden, published, start
from test_exams import create, valid_bank


def link(client, exam, **body):
    response = client.post(f"/api/v1/exams/{exam['id']}/share-link", json=body)
    assert response.status_code in (200, 201), response.text
    return response.json()


def test_share_link_requires_published_valid_exam(client):
    bank, _ = valid_bank(client)
    exam = create(client, bank)
    assert client.post(f"/api/v1/exams/{exam['id']}/share-link", json={}).status_code == 409
    exam, questions = published(client)
    first = link(client, exam)
    assert len(first['token']) >= 40
    assert link(client, exam)['id'] == first['id']
    second = link(client, exam, rotate=True)
    assert second['token'] != first['token']
    assert client.get(f"/api/v1/shared/{first['token']}").status_code == 404
    assert client.get(f"/api/v1/shared/{second['token']}").status_code == 200
    question = questions[0]
    question['correct_choice_id'] = None
    assert client.put(f"/api/v1/questions/{question['id']}",
        json={'revision': question['revision'], 'question': question}).status_code == 200
    assert client.post(f"/api/v1/exams/{exam['id']}/share-link", json={'rotate': True}).status_code == 409
    assert client.patch(f"/api/v1/exams/{exam['id']}/share-link", json={'is_active': False}).status_code == 200
    assert client.patch(f"/api/v1/exams/{exam['id']}/share-link", json={'is_active': True}).status_code == 409


def test_toggle_share_link_off_blocks_new_access(client):
    exam, _ = published(client)
    shared = link(client, exam)
    for active, status in ((False, 404), (True, 200)):
        assert client.patch(f"/api/v1/exams/{exam['id']}/share-link", json={'is_active': active}).status_code == 200
        assert client.get(f"/api/v1/shared/{shared['token']}").status_code == status


def test_shared_exam_info_never_leaks_bank_or_questions(user_clients):
    owner, other = user_clients
    exam, _ = published(owner)
    shared = link(owner, exam)
    with TestClient(owner.app) as guest:
        response = guest.get(f"/api/v1/shared/{shared['token']}")
        assert response.status_code == 200
        assert set(response.json()) == {'token', 'exam_title', 'mode', 'access_mode', 'duration_minutes',
            'max_attempts', 'total_questions', 'show_score', 'show_correct_answers', 'show_explanation',
            'is_authenticated', 'current_user_name', 'has_active_attempt', 'used_attempts'}
        assert response.json()['total_questions'] == 3
        assert 'HttpOnly' in response.headers['set-cookie']
        assert guest.cookies.get('triem_ngac_taker')
        assert guest.get(f"/api/v1/exams/{exam['id']}/share-link").status_code == 401
    for method, body in (('get', None), ('post', {}), ('patch', {'is_active': False})):
        response = getattr(other, method)(f"/api/v1/exams/{exam['id']}/share-link", **({'json': body} if body is not None else {}))
        assert response.status_code == 404


def shared_start(client, shared, **body):
    return client.post(f"/api/v1/shared/{shared['token']}/attempts", json=body)


def register(client, name='Taker'):
    response = client.post('/api/v1/auth/register', json={
        'email': f'{uuid4()}@example.com', 'display_name': name, 'password': 'password123'})
    assert response.status_code == 201, response.text
    return response.json()


def test_shared_attempt_login_required_enforces_auth_and_per_user_limit(user_clients):
    owner, taker = user_clients
    exam, _ = published(owner, access_mode='login_required', max_attempts=1)
    shared = link(owner, exam)
    with TestClient(owner.app) as browser, TestClient(owner.app) as other:
        response = shared_start(browser, shared)
        assert response.status_code == 401 and response.json()['code'] == 'login_required'
        first = shared_start(taker, shared)
        assert first.status_code in (200, 201), first.text
        attempt = first.json()
        email = taker.get('/api/v1/auth/me').json()['email']
        assert browser.post('/api/v1/auth/login', json={'email': email, 'password': 'password123'}).status_code == 200
        assert browser.cookies.get('triem_ngac_session') != taker.cookies.get('triem_ngac_session')
        resumed = shared_start(browser, shared).json()
        assert resumed['id'] == attempt['id'] and resumed['resumed'] is True
        info = browser.get(f"/api/v1/shared/{shared['token']}").json()
        assert info['used_attempts'] == 1 and info['has_active_attempt'] is True
        assert taker.post(f"/api/v1/attempts/{attempt['id']}/submit").status_code == 200
        limited = shared_start(browser, shared)
        assert limited.status_code == 409 and limited.json()['code'] == 'attempt_limit_reached'
        register(other)
        assert other.get('/api/v1/my/attempts').json() == []
        assert shared_start(other, shared).status_code in (200, 201)


def test_shared_attempt_name_required_blocks_empty_and_keeps_browser_limit_on_rename(client):
    exam, _ = published(client, access_mode='name_required', max_attempts=1)
    shared = link(client, exam)
    with TestClient(client.app) as guest:
        for name in (None, '', '   '):
            assert shared_start(guest, shared, taker_display_name=name).status_code == 422
        attempt_response = shared_start(guest, shared, taker_display_name=' An ')
        assert attempt_response.status_code in (200, 201), attempt_response.text
        attempt = attempt_response.json()
        cookie = guest.cookies.get('triem_ngac_taker')
        assert guest.post(f"/api/v1/attempts/{attempt['id']}/submit").status_code == 200
        response = shared_start(guest, shared, taker_display_name='Bình')
        assert response.status_code == 409 and response.json()['code'] == 'attempt_limit_reached'
        assert guest.cookies.get('triem_ngac_taker') == cookie
        info = guest.get(f"/api/v1/shared/{shared['token']}").json()
        assert info['used_attempts'] == 1 and info['has_active_attempt'] is False
        summary = client.get(f"/api/v1/exams/{exam['id']}/attempts").json()[0]
        assert summary['taker_display_name'] == 'An' and summary['user_id'] is None


@pytest.mark.parametrize('expiry_entry', ['owner_history', 'shared_start'])
def test_shared_attempt_anonymous_resume_expiry_and_isolation(client, session, expiry_entry):
    from app.attempts.models import Attempt, AttemptItem
    exam, questions = published(client, access_mode='anonymous', max_attempts=1, duration_minutes=1)
    shared = link(client, exam)
    with TestClient(client.app) as guest, TestClient(client.app) as stranger:
        response = shared_start(guest, shared)
        assert response.status_code in (200, 201), response.text
        attempt = response.json()
        resumed = shared_start(guest, shared).json()
        assert resumed['id'] == attempt['id'] and resumed['resumed'] is True
        assert (resumed['started_at'], resumed['expires_at']) == (attempt['started_at'], attempt['expires_at'])
        assert guest.get(f"/api/v1/shared/{shared['token']}").json()['used_attempts'] == 1
        # Every endpoint rejects an unrelated signed browser, including mutation and creator view.
        stranger.get(f"/api/v1/shared/{shared['token']}")
        assert stranger.cookies.get('triem_ngac_taker') != guest.cookies.get('triem_ngac_taker')
        for method, path, body in (
            ('get', '', None), ('get', '/result', None), ('get', '/creator-result', None),
            ('put', f"/answers/{attempt['items'][0]['id']}", {'selected_choice_id': questions[0]['correct_choice_id']}),
            ('post', f"/items/{attempt['items'][0]['id']}/check", None), ('post', '/submit', None)):
            result = getattr(stranger, method)(f"/api/v1/attempts/{attempt['id']}{path}",
                **({'json': body} if body is not None else {}))
            assert result.status_code in (403, 404), result.text
        assert guest.get(f"/api/v1/attempts/{attempt['id']}/creator-result").status_code == 403
        assert shared_start(stranger, shared).status_code in (200, 201)
        assert answer(guest, attempt, 0, questions[0]['correct_choice_id']).status_code == 200
        stored = session.get(Attempt, UUID(attempt['id']))
        stored.started_at = datetime.now(timezone.utc) - timedelta(minutes=2)
        stored.expires_at = stored.started_at + timedelta(minutes=1)
        deadline = stored.expires_at
        session.commit()
        # With the taker's page closed, an owner history read finalizes at the stored deadline.
        if expiry_entry == 'owner_history':
            history = client.get(f"/api/v1/exams/{exam['id']}/attempts").json()
            assert next(a for a in history if a['id'] == attempt['id'])['state'] == 'expired_submitted'
        else:
            limited = shared_start(guest, shared)
            assert limited.status_code == 409 and limited.json()['code'] == 'attempt_limit_reached'
        late = answer(guest, attempt, 1, questions[1]['correct_choice_id'])
        assert late.status_code == 409 and late.json()['code'] == 'attempt_expired'
        with Session(session.bind) as fresh:
            saved = fresh.get(Attempt, UUID(attempt['id']))
            assert saved.state == 'expired_submitted' and saved.submitted_at == deadline
            assert fresh.get(AttemptItem, UUID(attempt['items'][1]['id'])).selected_choice_id is None
        result = guest.get(f"/api/v1/attempts/{attempt['id']}/result").json()
        assert result['state'] == 'expired_submitted' and result['correct_count'] == 1
        assert shared_start(guest, shared).status_code == 409


@pytest.mark.parametrize('access_mode', ['login_required', 'name_required', 'anonymous'])
def test_taker_cannot_access_creator_result_and_respects_hidden_settings(user_clients, access_mode):
    owner, taker = user_clients
    exam, questions = published(owner, access_mode=access_mode, show_score=False,
                                 show_correct_answers=False, show_explanation=False)
    shared = link(owner, exam)
    response = shared_start(taker, shared, taker_display_name='An')
    assert response.status_code in (200, 201), response.text
    attempt = response.json()
    assert all(item['explanation'] is None for item in attempt['items'])
    assert answer(taker, attempt, 0, questions[0]['correct_choice_id']).status_code == 200
    for value in (attempt, taker.get(f"/api/v1/attempts/{attempt['id']}").json()):
        for item in value['items']:
            assert_hidden(item)
        assert value.get('score') is None
    assert taker.get(f"/api/v1/attempts/{attempt['id']}/result").status_code == 409
    active_history = taker.get('/api/v1/my/attempts').json()
    assert len(active_history) == 1 and active_history[0]['score'] is None
    assert taker.get(f"/api/v1/attempts/{attempt['id']}/creator-result").status_code == 403
    submitted = taker.post(f"/api/v1/attempts/{attempt['id']}/submit")
    assert submitted.status_code == 200, submitted.text
    for value in (submitted.json(), taker.get(f"/api/v1/attempts/{attempt['id']}/result").json(),
                  taker.get(f"/api/v1/attempts/{attempt['id']}").json(),
                  taker.get('/api/v1/my/attempts').json()[0]):
        for key in ('score', 'correct_count', 'wrong_count', 'unanswered_count', 'correct_choice_id', 'explanation'):
            assert value.get(key) is None
        for item in value.get('items', []):
            assert_hidden(item)
        assert 'bank_id' not in value and 'source_refs' not in str(value)
    creator = owner.get(f"/api/v1/attempts/{attempt['id']}/creator-result")
    assert creator.status_code == 200 and creator.json()['correct_count'] == 1
    assert owner.get('/api/v1/my/attempts').json() == []
    with TestClient(owner.app) as outsider:
        register(outsider)
        assert outsider.get('/api/v1/my/attempts').json() == []
        for method, path, body in (
            ('get', '', None), ('get', '/result', None), ('get', '/creator-result', None),
            ('put', f"/answers/{attempt['items'][0]['id']}", {'selected_choice_id': questions[0]['correct_choice_id']}),
            ('post', f"/items/{attempt['items'][0]['id']}/check", None), ('post', '/submit', None)):
            denied = getattr(outsider, method)(f"/api/v1/attempts/{attempt['id']}{path}",
                **({'json': body} if body is not None else {}))
            assert denied.status_code == 404, denied.text


@pytest.mark.parametrize('revoke', ['rotate', 'disable'])
def test_owner_self_attempt_flagged_and_existing_attempt_survives_link_revoke(user_clients, revoke):
    owner, taker = user_clients
    exam, questions = published(owner, duration_minutes=2, max_attempts=1)
    self_attempt = start(owner, exam)
    shared = link(owner, exam)
    response = shared_start(taker, shared)
    assert response.status_code in (200, 201), response.text
    attempt = response.json()
    summaries = owner.get(f"/api/v1/exams/{exam['id']}/attempts").json()
    assert {a['id']: a['is_creator_attempt'] for a in summaries} == {self_attempt['id']: True, attempt['id']: False}
    question = questions[0]
    old_answer = question['correct_choice_id']
    question['correct_choice_id'] = question['choices'][1]['id']
    question['stem'] = [{'text': 'Owner edited this after start'}]
    assert owner.put(f"/api/v1/questions/{question['id']}",
        json={'revision': question['revision'], 'question': question}).status_code == 200
    assert owner.patch(f"/api/v1/exams/{exam['id']}", json={'revision': exam['revision'],
        'title': 'Changed title', 'settings': {'duration_minutes': 30, 'show_score': False}}).status_code == 200
    if revoke == 'rotate':
        replacement = link(owner, exam, rotate=True)
        assert replacement['token'] != shared['token']
        # Rotation cannot grant a new quota or reset an existing deadline.
        resumed = shared_start(taker, replacement).json()
        assert resumed['id'] == attempt['id'] and resumed['expires_at'] == attempt['expires_at']
    else:
        assert owner.patch(f"/api/v1/exams/{exam['id']}/share-link", json={'is_active': False}).status_code == 200
    assert shared_start(taker, shared).status_code == 404
    assert answer(taker, attempt, 0, old_answer).status_code == 200
    current = taker.get(f"/api/v1/attempts/{attempt['id']}").json()
    assert current['expires_at'] == attempt['expires_at'] and current['exam_title'] == attempt['exam_title']
    result = taker.post(f"/api/v1/attempts/{attempt['id']}/submit").json()
    assert result['correct_count'] == 1 and result['show_score'] is True
    assert result['items'][0]['stem'][0]['text'] == 'Question'
    assert result['items'][0]['correct_choice_id'] == old_answer


def test_signed_browser_identity_cannot_be_forged_to_read_another_attempt(client):
    from app.auth.security import verify_taker_cookie
    exam, _ = published(client, access_mode='anonymous')
    shared = link(client, exam)
    with TestClient(client.app) as guest, TestClient(client.app) as forged:
        response = shared_start(guest, shared)
        assert response.status_code in (200, 201), response.text
        attempt = response.json()
        cookie = guest.cookies.get('triem_ngac_taker')
        assert verify_taker_cookie(cookie) is not None
        forged.cookies.set('triem_ngac_taker', cookie.split('.')[0] + '.' + '0' * 64)
        assert forged.get(f"/api/v1/attempts/{attempt['id']}").status_code in (401, 403, 404)
        response = forged.get(f"/api/v1/shared/{shared['token']}")
        assert response.status_code == 200
        assert 'HttpOnly' in response.headers['set-cookie'] and 'SameSite=lax' in response.headers['set-cookie']
        replacement = response.cookies.get('triem_ngac_taker')
        assert verify_taker_cookie(replacement) is not None and replacement != cookie
        assert response.json()['used_attempts'] == 0


@pytest.mark.parametrize('access_mode', ['login_required', 'name_required', 'anonymous'])
def test_concurrent_shared_starts_serialize_per_user_or_browser(user_clients, session, access_mode):
    from app.auth.models import User
    from app.attempts.models import Attempt
    from app.sharing.service import start_shared_attempt
    owner, taker = user_clients
    exam, _ = published(owner, access_mode=access_mode, max_attempts=1)
    shared = link(owner, exam)
    taker_id = UUID(taker.get('/api/v1/auth/me').json()['id'])
    browser_id = uuid4()
    ready = Barrier(2, timeout=5)

    def begin():
        with Session(session.bind) as independent:
            if independent.get_bind().dialect.name == 'postgresql':
                independent.execute(text("SET LOCAL lock_timeout = '5s'"))
            user = independent.get(User, taker_id)
            ready.wait()
            result = start_shared_attempt(independent, shared['token'], user, browser_id, 'An')
            independent.commit()
            return result

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(begin) for _ in range(2)]
        results = [future.result(timeout=15) for future in futures]
    assert results[0].id == results[1].id
    assert sorted(result.resumed for result in results) == [False, True]
    assert session.scalar(select(func.count()).select_from(Attempt).where(Attempt.exam_id == UUID(exam['id']))) == 1


@pytest.mark.parametrize('entry', ['metadata', 'start', 'personal_history', 'owner_history'])
@pytest.mark.parametrize('expired', [False, True])
def test_multi_attempt_lock_order_after_access_policy_change(user_clients, session, monkeypatch, entry, expired):
    from app.attempts import service as attempts_service
    from app.attempts.models import Attempt

    owner, taker = user_clients
    exam, questions = published(owner, access_mode='anonymous', duration_minutes=10, max_attempts=2)
    shared = link(owner, exam)
    email = taker.get('/api/v1/auth/me').json()['email']
    with TestClient(owner.app) as second_browser:
        assert second_browser.post('/api/v1/auth/login',
            json={'email': email, 'password': 'password123'}).status_code == 200
        first = shared_start(taker, shared).json()
        second = shared_start(second_browser, shared).json()
    assert first['id'] != second['id']
    assert answer(taker, first, 0, questions[0]['correct_choice_id']).status_code == 200
    assert owner.patch(f"/api/v1/exams/{exam['id']}", json={'revision': exam['revision'],
        'settings': {'access_mode': 'login_required'}}).status_code == 200

    # Both browser attempts now match the account; give their order/deadlines fixed separation.
    base = datetime.now(timezone.utc) - timedelta(minutes=20 if expired else 2)
    deadlines = []
    for index, attempt in enumerate((first, second)):
        stored = session.get(Attempt, UUID(attempt['id']))
        stored.started_at = base + timedelta(seconds=index)
        stored.expires_at = stored.started_at + timedelta(minutes=10)
        deadlines.append(stored.expires_at)
    session.commit()

    locked = []
    original_lock = attempts_service._lock_attempt

    def record_lock(db, attempt_id):
        result = original_lock(db, attempt_id)
        locked.append(str(result.id))
        return result

    # Observe successful real PostgreSQL lock acquisitions, without replacing the database operation.
    monkeypatch.setattr(attempts_service, '_lock_attempt', record_lock)
    if entry == 'metadata':
        response = taker.get(f"/api/v1/shared/{shared['token']}")
        assert response.status_code == 200, response.text
        assert response.json()['used_attempts'] == 2
        assert response.json()['has_active_attempt'] is (not expired)
    elif entry == 'start':
        response = shared_start(taker, shared)
        if expired:
            assert response.status_code == 409 and response.json()['code'] == 'attempt_limit_reached'
        else:
            assert response.status_code == 200, response.text
            resumed = response.json()
            assert resumed['resumed'] is True and resumed['id'] == first['id']
            assert resumed['expires_at'] == deadlines[0].isoformat().replace('+00:00', 'Z')
    else:
        response = (taker.get('/api/v1/my/attempts') if entry == 'personal_history'
                    else owner.get(f"/api/v1/exams/{exam['id']}/attempts"))
        assert response.status_code == 200, response.text
        history = response.json()
        assert [a['id'] for a in history] == [second['id'], first['id']]
        assert [a['state'] for a in history] == ['expired_submitted' if expired else 'in_progress'] * 2
        assert [a['score'] for a in history] == ([0.0, 3.33] if expired else [None, None])

    assert locked == [first['id'], second['id']]
    # The request committed both finalizations, including the start-at-limit 409 path.
    with Session(session.bind) as fresh:
        assert fresh.scalar(select(func.count()).select_from(Attempt)
                            .where(Attempt.exam_id == UUID(exam['id']))) == 2
        for index, attempt in enumerate((first, second)):
            stored = fresh.get(Attempt, UUID(attempt['id']))
            assert stored.expires_at == deadlines[index]
            assert stored.state == ('expired_submitted' if expired else 'in_progress')
            assert stored.submitted_at == (deadlines[index] if expired else None)
            assert stored.score == ([3.33, 0.0][index] if expired else None)
    if expired:
        late = answer(taker, second, 0, questions[0]['correct_choice_id'])
        assert late.status_code == 409 and late.json()['code'] == 'attempt_expired'
