from fastapi.testclient import TestClient
from sqlalchemy import select

from app.attempts.models import AttemptItem
from test_attempts import answer, published, start
from test_non_repeating_draw import finish, progress, published_pool, start_response


def _wrong_choice_id(item, correct_choice_id: str) -> str:
    return next(c['id'] for c in item['choices'] if c['id'] != correct_choice_id)


def _question_ids(session, attempt_id: str) -> set:
    return set(session.scalars(select(AttemptItem.question_id).where(AttemptItem.attempt_id == attempt_id)))


def test_repeat_wrong_in_round_keeps_wrong_and_unanswered_until_all_correct(client, session):
    exam = published_pool(client, size=4, count=3, repeat_wrong_in_round=True)
    initial = progress(client, exam)
    assert initial == dict(
        round_number=1, pool_total=4, seen_count=0, remaining_count=4,
        next_attempt_count=3, has_active_attempt=False, can_start_new_round=False,
        repeat_wrong_in_round=True,
    )

    # Attempt 1: 3 questions -> 1 correct, 1 wrong, 1 unanswered
    first = start_response(client, exam).json()
    assert first['draw_round'] == 1 and len(first['items']) == 3
    # While in_progress, round_number stays 1 and cannot start new round
    in_prog = progress(client, exam)
    assert in_prog['round_number'] == 1 and in_prog['has_active_attempt'] and not in_prog['can_start_new_round']

    stored_0 = session.get(AttemptItem, first['items'][0]['id'])
    stored_1 = session.get(AttemptItem, first['items'][1]['id'])
    stored_2 = session.get(AttemptItem, first['items'][2]['id'])
    answer(client, first, 0, str(stored_0.correct_choice_id))
    answer(client, first, 1, _wrong_choice_id(first['items'][1], str(stored_1.correct_choice_id)))
    # item 2 left unanswered
    finish(client, first)

    after_1 = progress(client, exam)
    assert after_1['round_number'] == 1
    assert after_1['seen_count'] == 1
    assert after_1['remaining_count'] == 3
    assert after_1['next_attempt_count'] == 3
    assert after_1['can_start_new_round'] is False
    assert after_1['repeat_wrong_in_round'] is True

    # Attempt 2: must exclude the 1 correct question and include the wrong + unanswered + unseen
    second = start_response(client, exam).json()
    assert second['draw_round'] == 1 and len(second['items']) == 3
    second_qids = _question_ids(session, second['id'])
    assert stored_0.question_id not in second_qids
    assert stored_1.question_id in second_qids
    assert stored_2.question_id in second_qids

    # Answer 2 correct, 1 wrong
    for idx in (0, 1):
        st = session.get(AttemptItem, second['items'][idx]['id'])
        answer(client, second, idx, str(st.correct_choice_id))
    last_wrong = session.get(AttemptItem, second['items'][2]['id'])
    answer(client, second, 2, _wrong_choice_id(second['items'][2], str(last_wrong.correct_choice_id)))
    finish(client, second)

    after_2 = progress(client, exam)
    assert after_2['round_number'] == 1
    assert after_2['seen_count'] == 3
    assert after_2['remaining_count'] == 1
    assert after_2['next_attempt_count'] == 1
    assert after_2['can_start_new_round'] is False

    # Attempt 3: draws only the last wrong question -> answer right -> round complete
    third = start_response(client, exam).json()
    assert third['draw_round'] == 1 and len(third['items']) == 1
    assert _question_ids(session, third['id']) == {last_wrong.question_id}
    st_last = session.get(AttemptItem, third['items'][0]['id'])
    answer(client, third, 0, str(st_last.correct_choice_id))
    finish(client, third)

    after_3 = progress(client, exam)
    assert after_3['round_number'] == 1
    assert after_3['seen_count'] == 4
    assert after_3['remaining_count'] == 0
    assert after_3['next_attempt_count'] == 0
    assert after_3['can_start_new_round'] is True

    # Can explicitly start round 2
    round2 = start_response(client, exam, restart_after_round=1).json()
    assert round2['draw_round'] == 2 and len(round2['items']) == 3


def test_repeat_wrong_in_round_false_keeps_legacy_behavior(client):
    exam = published_pool(client, size=3, count=3, repeat_wrong_in_round=False)
    assert progress(client, exam)['repeat_wrong_in_round'] is False
    first = start_response(client, exam).json()
    # Submit all unanswered -> still exhausts pool in legacy mode
    finish(client, first)
    p = progress(client, exam)
    assert p['seen_count'] == 3 and p['remaining_count'] == 0 and p['can_start_new_round'] is True


def test_retry_wrong_owner_and_non_repeating_isolation(client, session):
    exam = published_pool(client, size=5, count=3, repeat_wrong_in_round=False, shuffle_choices=True)
    first = start_response(client, exam).json()
    stored = [session.get(AttemptItem, item['id']) for item in first['items']]
    # 1 correct, 1 wrong, 1 unanswered
    answer(client, first, 0, str(stored[0].correct_choice_id))
    answer(client, first, 1, _wrong_choice_id(first['items'][1], str(stored[1].correct_choice_id)))
    result = finish(client, first)

    assert result['wrong_count'] == 1
    assert result['unanswered_count'] == 1
    assert result['can_retry_wrong'] is True
    assert result['retry_wrong_count'] == 2

    fetched = client.get(f"/api/v1/attempts/{first['id']}/result").json()
    assert fetched['can_retry_wrong'] is True and fetched['retry_wrong_count'] == 2

    creator = client.get(f"/api/v1/attempts/{first['id']}/creator-result").json()
    assert creator['can_retry_wrong'] is False and creator['retry_wrong_count'] == 0

    before_progress = progress(client, exam)
    assert before_progress['seen_count'] == 3 and before_progress['remaining_count'] == 2

    retry_resp = client.post(f"/api/v1/attempts/{first['id']}/retry-wrong")
    assert retry_resp.status_code == 200, retry_resp.text
    retry = retry_resp.json()
    assert retry['resumed'] is False
    assert retry['draw_round'] is None
    assert retry['state'] == 'in_progress'
    assert len(retry['items']) == 2
    assert _question_ids(session, retry['id']) == {stored[1].question_id, stored[2].question_id}

    # While retry is in progress, another retry-wrong is blocked by active_attempt_exists
    dup = client.post(f"/api/v1/attempts/{first['id']}/retry-wrong")
    assert dup.status_code == 409 and dup.json()['code'] == 'active_attempt_exists'

    # Complete retry attempt with 100% correct
    for idx, item in enumerate(retry['items']):
        st = session.get(AttemptItem, item['id'])
        answer(client, retry, idx, str(st.correct_choice_id))
    retry_result = finish(client, retry)
    assert retry_result['score'] == 10.0
    assert retry_result['can_retry_wrong'] is False
    assert retry_result['retry_wrong_count'] == 0

    # Non-repeating progress is completely unaffected by retry-wrong (draw_round=None)
    after_progress = progress(client, exam)
    assert after_progress == before_progress

    # Retrying a 100% correct attempt returns 422 no_wrong_questions
    no_wrong = client.post(f"/api/v1/attempts/{retry['id']}/retry-wrong")
    assert no_wrong.status_code == 422 and no_wrong.json()['code'] == 'no_wrong_questions'


def test_retry_wrong_validation_guards(client):
    # 1. attempt_not_finished
    exam, questions = published(client)
    in_progress = start(client, exam)
    r = client.post(f"/api/v1/attempts/{in_progress['id']}/retry-wrong")
    assert r.status_code == 409 and r.json()['code'] == 'attempt_not_finished'

    # 2. show_correct_answers=False -> can_retry_wrong=False and 403 retry_wrong_disabled
    hidden_exam, _ = published(client, show_correct_answers=False)
    hidden_attempt = start(client, hidden_exam)
    hidden_result = finish(client, hidden_attempt)
    assert hidden_result['can_retry_wrong'] is False and hidden_result['retry_wrong_count'] == 0
    r = client.post(f"/api/v1/attempts/{hidden_attempt['id']}/retry-wrong")
    assert r.status_code == 403 and r.json()['code'] == 'retry_wrong_disabled'

    # 3. max_attempts reached -> can_retry_wrong=False and 409 attempt_limit_reached
    limited_exam, _ = published(client, max_attempts=1)
    limited_attempt = start(client, limited_exam)
    limited_result = finish(client, limited_attempt)
    assert limited_result['can_retry_wrong'] is False and limited_result['retry_wrong_count'] == 0
    r = client.post(f"/api/v1/attempts/{limited_attempt['id']}/retry-wrong")
    assert r.status_code == 409 and r.json()['code'] == 'attempt_limit_reached'


def test_retry_wrong_shared_login_and_guest_and_owner_forbidden(user_clients, raw_client, session):
    owner, taker = user_clients

    # Login-required shared exam
    exam, questions = published(owner, access_mode='login_required')
    token = owner.post(f"/api/v1/exams/{exam['id']}/share-link", json={}).json()['token']
    taker_attempt = taker.post(f'/api/v1/shared/{token}/attempts', json={}).json()
    answer(taker, taker_attempt, 0, questions[0]['correct_choice_id'])
    taker_result = finish(taker, taker_attempt)
    assert taker_result['can_retry_wrong'] is True and taker_result['retry_wrong_count'] == 2

    # Owner viewing taker's result sees can_retry_wrong=False and cannot retry-wrong on taker's behalf
    owner_view = owner.get(f"/api/v1/attempts/{taker_attempt['id']}/result").json()
    assert owner_view['can_retry_wrong'] is False and owner_view['retry_wrong_count'] == 0
    owner_creator = owner.get(f"/api/v1/attempts/{taker_attempt['id']}/creator-result").json()
    assert owner_creator['can_retry_wrong'] is False and owner_creator['retry_wrong_count'] == 0
    forbidden = owner.post(f"/api/v1/attempts/{taker_attempt['id']}/retry-wrong")
    assert forbidden.status_code == 403 and forbidden.json()['code'] == 'retry_wrong_forbidden'

    # Taker can retry-wrong their own shared attempt
    taker_retry = taker.post(f"/api/v1/attempts/{taker_attempt['id']}/retry-wrong")
    assert taker_retry.status_code == 200, taker_retry.text
    assert len(taker_retry.json()['items']) == 2
    assert taker_retry.json()['draw_round'] is None

    # Anonymous guest via share link
    anon_exam, anon_qs = published(owner, access_mode='anonymous')
    anon_token = owner.post(f"/api/v1/exams/{anon_exam['id']}/share-link", json={}).json()['token']
    with TestClient(raw_client.app) as guest:
        guest_attempt = guest.post(f'/api/v1/shared/{anon_token}/attempts', json={}).json()
        answer(guest, guest_attempt, 0, anon_qs[0]['correct_choice_id'])
        guest_result = finish(guest, guest_attempt)
        assert guest_result['can_retry_wrong'] is True and guest_result['retry_wrong_count'] == 2

        # Owner cannot retry guest's attempt
        assert owner.post(f"/api/v1/attempts/{guest_attempt['id']}/retry-wrong").status_code == 403

        # Guest can retry and submit
        guest_retry_resp = guest.post(f"/api/v1/attempts/{guest_attempt['id']}/retry-wrong")
        assert guest_retry_resp.status_code == 200, guest_retry_resp.text
        guest_retry = guest_retry_resp.json()
        assert len(guest_retry['items']) == 2
        assert guest_retry['draw_round'] is None
        for idx, item in enumerate(guest_retry['items']):
            st = session.get(AttemptItem, item['id'])
            answer(guest, guest_retry, idx, str(st.correct_choice_id))
        done = finish(guest, guest_retry)
        assert done['score'] == 10.0 and done['can_retry_wrong'] is False
