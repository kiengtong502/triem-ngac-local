from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from test_exams import create, publish
from test_library import setup_bank, draft, add_question


def published(client, **settings):
    bank = setup_bank(client)
    questions = []
    for index, size in enumerate((3, 5, 3)):
        q = draft(bank['chapters'][0]['id'], source_number=str(index + 1),
                  choices=[{'id': str(uuid4()), 'content': [{'text': f'Option {i}'}]} for i in range(size)],
                  explanation=[{'text': 'Because it follows.'}] if index < 2 else [])
        q['correct_choice_id'] = q['choices'][0]['id']
        q = add_question(client, bank, q)
        questions.append(q)
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    response = publish(client, create(client, bank, settings={'mode': 'exam', **settings}))
    assert response.status_code == 200, response.text
    return response.json(), questions


def start(client, exam):
    response = client.post(f"/api/v1/exams/{exam['id']}/attempts")
    assert response.status_code == 200, response.text
    return response.json()


def answer(client, attempt, index, choice):
    return client.put(f"/api/v1/attempts/{attempt['id']}/answers/{attempt['items'][index]['id']}",
                      json={'selected_choice_id': choice})


def check(client, attempt, index):
    return client.post(f"/api/v1/attempts/{attempt['id']}/items/{attempt['items'][index]['id']}/check")


def assert_hidden(item):
    assert item.get('correct_choice_id') is None
    assert item.get('is_correct') is None
    assert item.get('explanation') is None
    assert 'answer_evidence' not in str(item)
    assert 'source_refs' not in str(item)


def test_exam_mode_never_leaks_answers_before_submit(client):
    exam, questions = published(client)
    attempt = start(client, exam)
    for item in attempt['items']:
        assert_hidden(item)
    saved = answer(client, attempt, 0, questions[0]['correct_choice_id'])
    assert saved.status_code == 200
    assert_hidden(saved.json())
    view = client.get(f"/api/v1/attempts/{attempt['id']}")
    assert view.status_code == 200
    for item in view.json()['items']:
        assert_hidden(item)
    assert check(client, attempt, 0).json()['code'] == 'check_not_allowed_in_exam_mode'
    assert client.get(f"/api/v1/attempts/{attempt['id']}/result").json()['code'] == 'attempt_not_submitted'


@pytest.mark.parametrize('show_correct_answers', [False, True])
@pytest.mark.parametrize('show_explanation', [False, True])
def test_practice_mode_reveals_only_checked_item_per_settings(client, show_correct_answers, show_explanation):
    exam, questions = published(client, mode='practice', show_correct_answers=show_correct_answers,
                                 show_explanation=show_explanation)
    attempt = start(client, exam)
    assert check(client, attempt, 0).json()['code'] == 'answer_required'
    assert_hidden(answer(client, attempt, 0, questions[0]['correct_choice_id']).json())
    item = check(client, attempt, 0).json()
    assert item['checked'] and item['is_correct'] is True
    assert item['correct_choice_id'] == (questions[0]['correct_choice_id'] if show_correct_answers else None)
    assert bool(item['explanation']) == show_explanation
    assert answer(client, attempt, 0, None).json()['code'] == 'item_already_checked'
    for item in client.get(f"/api/v1/attempts/{attempt['id']}").json()['items'][1:]:
        assert_hidden(item)
    answer(client, attempt, 2, questions[2]['correct_choice_id'])
    assert check(client, attempt, 2).json()['explanation'] is None


def test_hide_score_omits_score_and_counts_for_taker_but_keeps_for_creator(client):
    exam, questions = published(client, show_score=False, show_correct_answers=False, show_explanation=False)
    attempt = start(client, exam)
    answer(client, attempt, 0, questions[0]['correct_choice_id'])
    result = client.post(f"/api/v1/attempts/{attempt['id']}/submit").json()
    for field in ('score', 'correct_count', 'wrong_count', 'unanswered_count'):
        assert result[field] is None
    for item in result['items']:
        assert_hidden(item)
    taker = client.get(f"/api/v1/attempts/{attempt['id']}/result").json()
    assert taker == result
    creator = client.get(f"/api/v1/attempts/{attempt['id']}/creator-result").json()
    assert creator['show_score'] is True
    assert [creator[k] for k in ('score', 'correct_count', 'wrong_count', 'unanswered_count')] == [3.33, 1, 0, 2]
    assert creator['items'][0]['correct_choice_id'] == questions[0]['correct_choice_id']
    assert creator['items'][0]['is_correct'] is True
    assert creator['items'][0]['explanation']
    assert creator['items'][2]['explanation'] is None
    summary = client.get(f"/api/v1/exams/{exam['id']}/attempts").json()[0]
    assert summary['score'] is summary['correct_count'] is None


def test_scoring_after_choice_shuffle_and_variable_choice_counts(client):
    exam, questions = published(client, shuffle_choices=True)
    attempt = start(client, exam)
    assert [len(i['choices']) for i in attempt['items']] == [3, 5, 3]
    for item in attempt['items']:
        assert [c['label'] for c in item['choices']] == list('ABCDE')[:len(item['choices'])]
    answer(client, attempt, 0, questions[0]['correct_choice_id'])
    answer(client, attempt, 1, questions[1]['correct_choice_id'])
    result = client.post(f"/api/v1/attempts/{attempt['id']}/submit").json()
    assert [result[k] for k in ('score', 'correct_count', 'wrong_count', 'unanswered_count')] == [6.67, 2, 0, 1]
    assert result['items'][2]['is_correct'] is False
    assert client.post(f"/api/v1/attempts/{attempt['id']}/submit").json() == result


def test_attempt_limit_counted_on_start_and_resume_does_not_create_new(client):
    exam, _ = published(client, max_attempts=1, duration_minutes=1)
    first = start(client, exam)
    resumed = start(client, exam)
    assert resumed['resumed'] is True and resumed['id'] == first['id']
    assert resumed['started_at'] == first['started_at'] and resumed['expires_at'] == first['expires_at']
    assert len(client.get(f"/api/v1/exams/{exam['id']}/attempts").json()) == 1
    assert client.get(f"/api/v1/exams/{exam['id']}").json()['attempt_count'] == 1
    assert client.get(f"/api/v1/banks/{exam['bank_id']}/exams").json()[0]['attempt_count'] == 1
    client.post(f"/api/v1/attempts/{first['id']}/submit")
    response = client.post(f"/api/v1/exams/{exam['id']}/attempts")
    assert response.status_code == 409 and response.json()['code'] == 'attempt_limit_reached'


def test_expiry_auto_submits_without_browser_and_blocks_late_answers(client, session):
    from app.attempts.models import Attempt, AttemptItem
    exam, questions = published(client, duration_minutes=1)
    attempt = start(client, exam)
    answer(client, attempt, 0, questions[0]['correct_choice_id'])
    stored = session.get(Attempt, UUID(attempt['id']))
    stored.started_at = datetime.now(timezone.utc) - timedelta(minutes=2)
    stored.expires_at = stored.started_at + timedelta(minutes=1)
    session.commit()
    response = answer(client, attempt, 1, questions[1]['correct_choice_id'])
    assert response.status_code == 409 and response.json()['code'] == 'attempt_expired'
    assert 'details' in response.json()
    # Verify expiry survives the rejected request's transaction boundary.
    with Session(session.bind) as fresh:
        assert fresh.get(Attempt, stored.id).state == 'expired_submitted'
        assert fresh.get(AttemptItem, UUID(attempt['items'][1]['id'])).selected_choice_id is None
    result = client.get(f"/api/v1/attempts/{attempt['id']}/result").json()
    assert result['state'] == 'expired_submitted'
    assert result['submitted_at'] == stored.expires_at.isoformat().replace('+00:00', 'Z')
    assert result['duration_seconds'] == 60
    assert (result['score'], result['correct_count'], result['unanswered_count']) == (3.33, 1, 2)
    assert client.post(f"/api/v1/attempts/{attempt['id']}/submit").json() == result


def test_bank_edits_after_attempt_start_do_not_change_grading(client):
    exam, questions = published(client)
    attempt = start(client, exam)
    old = questions[0]['correct_choice_id']
    questions[0]['correct_choice_id'] = questions[0]['choices'][1]['id']
    questions[0]['stem'] = [{'text': 'Edited'}]
    q = questions[0]
    assert client.put(f"/api/v1/questions/{q['id']}", json={'revision': q['revision'], 'question': q}).status_code == 200
    answer(client, attempt, 0, old)
    result = client.post(f"/api/v1/attempts/{attempt['id']}/submit").json()
    assert result['correct_count'] == 1
    assert result['items'][0]['stem'][0]['text'] == 'Question'
    assert result['items'][0]['correct_choice_id'] == old


def test_invalid_item_choice_and_finished_answer_requests(client):
    exam, questions = published(client)
    attempt = start(client, exam)
    assert answer(client, attempt, 0, str(uuid4())).json()['code'] == 'invalid_choice'
    assert client.put(f"/api/v1/attempts/{attempt['id']}/answers/{uuid4()}", json={}).status_code == 404
    assert answer(client, attempt, 0, questions[0]['choices'][1]['id']).status_code == 200
    assert answer(client, attempt, 1, questions[1]['correct_choice_id']).status_code == 200
    assert answer(client, attempt, 1, None).status_code == 200
    result = client.post(f"/api/v1/attempts/{attempt['id']}/submit").json()
    assert (result['score'], result['wrong_count'], result['unanswered_count']) == (0.0, 1, 2)
    assert answer(client, attempt, 0, None).json()['code'] == 'attempt_already_submitted'
    assert check(client, attempt, 0).json()['code'] == 'attempt_already_submitted'
    assert client.get(f'/api/v1/attempts/{uuid4()}').status_code == 404
    assert client.get(f'/api/v1/exams/{uuid4()}/attempts').status_code == 404


def test_start_requires_published_exam(client):
    bank = setup_bank(client)
    exam = create(client, bank)
    response = client.post(f"/api/v1/exams/{exam['id']}/attempts")
    assert response.status_code == 409 and response.json()['code'] == 'exam_not_published'


@pytest.mark.parametrize('entry', ['session', 'list', 'start', 'check', 'result', 'submit'])
def test_every_entry_point_finalizes_expired_attempt(client, session, entry):
    from app.attempts import service
    from app.attempts.models import Attempt
    exam, _ = published(client, duration_minutes=1)
    attempt = start(client, exam)
    stored = session.get(Attempt, UUID(attempt['id']))
    deadline = stored.expires_at
    now = deadline  # Equality already expires the attempt.
    if entry == 'session':
        service.get_attempt_session(session, stored.id, now=now)
    elif entry == 'list':
        service.list_exam_attempts(session, stored.exam_id, now=now)
    elif entry == 'start':
        new = service.start_or_resume_attempt(session, stored.exam_id, now=now)
        assert new.id != stored.id
    elif entry == 'check':
        from fastapi import HTTPException
        with pytest.raises(HTTPException) as error:
            service.check_practice_item(session, stored.id, UUID(attempt['items'][0]['id']), now=now)
        assert error.value.detail['code'] == 'attempt_expired'
    elif entry == 'result':
        service.get_attempt_result(session, stored.id, now=now)
    else:
        service.submit_attempt(session, stored.id, now=now)
    session.flush()
    assert stored.state == 'expired_submitted' and stored.submitted_at == deadline


def test_concurrent_starts_resume_one_attempt(client, session):
    from app.attempts.service import start_or_resume_attempt
    from app.attempts.models import Attempt
    exam, _ = published(client, max_attempts=1)
    def run():
        with Session(session.bind) as fresh:
            view = start_or_resume_attempt(fresh, UUID(exam['id']))
            fresh.commit()
            return view
    with ThreadPoolExecutor(max_workers=2) as executor:
        first, second = list(executor.map(lambda _: run(), range(2)))
    assert first.id == second.id
    assert sorted([first.resumed, second.resumed]) == [False, True]
    assert session.scalar(select(func.count()).select_from(Attempt)) == 1


def test_expired_start_at_limit_commits_finalization(client, session):
    from app.attempts.models import Attempt
    exam, _ = published(client, max_attempts=1, duration_minutes=1)
    attempt = start(client, exam)
    stored = session.get(Attempt, UUID(attempt['id']))
    stored.expires_at = datetime.now(timezone.utc) - timedelta(seconds=1)
    session.commit()
    response = client.post(f"/api/v1/exams/{exam['id']}/attempts")
    assert response.status_code == 409 and response.json()['code'] == 'attempt_limit_reached'
    with Session(session.bind) as fresh:
        assert fresh.get(Attempt, stored.id).state == 'expired_submitted'


def test_running_attempt_keeps_original_version_settings_on_republish(client):
    exam, questions = published(client, mode='practice', show_score=False, show_correct_answers=False)
    attempt = start(client, exam)
    response = client.patch(f"/api/v1/exams/{exam['id']}", json={
        'revision': exam['revision'], 'title': 'New version', 'settings': {'mode': 'exam', 'show_score': True}})
    assert response.status_code == 200
    assert publish(client, response.json()).status_code == 200
    resumed = start(client, exam)
    assert resumed['id'] == attempt['id'] and resumed['exam_version_id'] == attempt['exam_version_id']
    assert resumed['mode'] == 'practice' and resumed['exam_title'] == 'Draft bank'
    answer(client, attempt, 0, questions[0]['correct_choice_id'])
    item = check(client, attempt, 0).json()
    assert item['is_correct'] is True and item['correct_choice_id'] is None
    result = client.post(f"/api/v1/attempts/{attempt['id']}/submit").json()
    assert result['score'] is None
    assert result['items'][0]['is_correct'] is True
    assert result['items'][1]['is_correct'] is None
    next_attempt = start(client, exam)
    assert next_attempt['exam_version_id'] != attempt['exam_version_id'] and next_attempt['mode'] == 'exam'
    assert answer(client, next_attempt, 0, questions[1]['correct_choice_id']).json()['code'] == 'invalid_choice'
    response = client.put(f"/api/v1/attempts/{next_attempt['id']}/answers/{attempt['items'][0]['id']}", json={})
    assert response.status_code == 404


@pytest.mark.parametrize('expired', [False, True])
def test_concurrent_submissions_are_idempotent(client, session, expired):
    from app.attempts.service import submit_attempt
    exam, questions = published(client, duration_minutes=1)
    attempt = start(client, exam)
    answer(client, attempt, 0, questions[0]['correct_choice_id'])
    now = datetime.fromisoformat(attempt['expires_at']) if expired else datetime.now(timezone.utc)
    def run():
        with Session(session.bind) as fresh:
            result = submit_attempt(fresh, UUID(attempt['id']), now=now)
            fresh.commit()
            return result
    with ThreadPoolExecutor(max_workers=2) as executor:
        first, second = list(executor.map(lambda _: run(), range(2)))
    assert first == second
    assert first.score == 3.33 and first.correct_count == 1
    assert first.state == ('expired_submitted' if expired else 'submitted')


def test_completed_history_does_not_query_once_per_attempt(client, session):
    from sqlalchemy import event
    exam, _ = published(client)
    for _ in range(4):
        attempt = start(client, exam)
        client.post(f"/api/v1/attempts/{attempt['id']}/submit")
    statements = []
    def capture(connection, cursor, statement, parameters, context, executemany):
        statements.append(statement)
    event.listen(session.bind, 'before_cursor_execute', capture)
    try:
        response = client.get(f"/api/v1/exams/{exam['id']}/attempts")
    finally:
        event.remove(session.bind, 'before_cursor_execute', capture)
    assert response.status_code == 200 and len(response.json()) == 4
    assert len(statements) <= 2
