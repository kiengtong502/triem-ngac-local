from datetime import datetime, timedelta, timezone
import random
from uuid import UUID

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.attempts.models import Attempt
from test_attempts import answer, published, start
from test_exams import create, publish
from test_library import add_question, draft, setup_bank
from test_sharing import link, shared_start


def analytics(client, exam, include_creator=True):
    response = client.get(f"/api/v1/exams/{exam['id']}/analytics",
                          params={'include_creator': include_creator})
    assert response.status_code == 200, response.text
    return response.json()


def test_analytics_requires_exam_owner(user_clients):
    owner, taker = user_clients
    exam, _ = published(owner, access_mode='anonymous')
    shared = link(owner, exam)
    path = f"/api/v1/exams/{exam['id']}/analytics"
    with TestClient(owner.app) as guest:
        assert guest.get(path).status_code == 401
        assert shared_start(guest, shared).status_code == 200
        assert guest.cookies.get('triem_ngac_taker')
        assert guest.get(path).status_code == 401
    assert shared_start(taker, shared).status_code == 200
    assert taker.get(path).status_code == 404
    assert owner.get(path).status_code == 200


def test_analytics_per_attempt_uses_seen_count_and_choice_distribution(client, session, monkeypatch):
    from app.attempts import service
    from app.attempts.snapshot import build_attempt_items

    bank = setup_bank(client)
    chapter_id = bank['chapters'][0]['id']
    questions = []
    for number in ('11', '12', '13'):
        question = draft(chapter_id, source_number=number, explanation=[])
        question['correct_choice_id'] = question['choices'][0]['id']
        questions.append(add_question(client, bank, question))
        bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    exam = publish(client, create(client, bank, scope_kind='mixed', draw_mode='per_attempt',
        total_questions=2, allocations=[{'chapter_id': chapter_id, 'count': 2}],
        settings={'mode': 'exam', 'shuffle_choices': True})).json()
    # Real sampler and shuffler, with repeatable draws: (11,13), (12,13), (12,13).
    rngs = iter(random.Random(seed) for seed in (1, 0, 0))
    monkeypatch.setattr(service, 'build_attempt_items', lambda version: build_attempt_items(version, next(rngs)))
    attempts = []
    shuffled = False
    for index in range(3):
        attempt = start(client, exam)
        attempts.append(attempt)
        assert len(attempt['items']) == 2
        for item_index, item in enumerate(attempt['items']):
            question = next(q for q in questions if q['stem'] == item['stem']
                            and any(c['id'] == q['choices'][0]['id'] for c in item['choices']))
            shuffled |= [c['id'] for c in item['choices']] != [c['id'] for c in question['choices']]
            if question == questions[0]:
                assert answer(client, attempt, item_index, question['choices'][0]['id']).status_code == 200
            elif question == questions[1]:
                assert answer(client, attempt, item_index, question['choices'][1]['id']).status_code == 200
        assert client.post(f"/api/v1/attempts/{attempt['id']}/submit").status_code == 200
        stored = session.get(Attempt, UUID(attempt['id']))
        stored.started_at = datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(minutes=index)
        stored.submitted_at = stored.started_at + timedelta(seconds=(index + 1) * 10)
        session.commit()
    assert shuffled
    result = analytics(client, exam)
    assert result['exam_id'] == exam['id'] and result['exam_title'] == exam['title']
    assert (result['total_attempts'], result['completed_attempts'], result['in_progress_attempts']) == (3, 3, 0)
    assert result['average_score'] == 1.67
    assert (result['highest_score'], result['lowest_score'], result['average_duration_seconds']) == (5.0, 0.0, 20)
    assert [row['id'] for row in result['attempts']] == [a['id'] for a in reversed(attempts)]
    assert [row['duration_seconds'] for row in result['attempts']] == [30, 20, 10]
    by_id = {row['question_id']: row for row in result['question_stats']}
    for question, seen, correct, wrong, unanswered in zip(questions, (1, 2, 3), (1, 0, 0), (0, 2, 0), (0, 0, 3)):
        row = by_id[question['id']]
        assert (row['seen_count'], row['correct_count'], row['wrong_count'], row['unanswered_count']) == (seen, correct, wrong, unanswered)
        assert row['correct_rate'] == correct / seen
        assert row['chapter_id'] == chapter_id and row['chapter_title'] == 'Chapter'
        assert row['source_number'] == question['source_number'] and row['stem_preview'] == 'Question'
        distribution = row['choice_distribution']
        assert [c['choice_id'] for c in distribution] == [c['id'] for c in question['choices']]
        assert [c['label'] for c in distribution] == ['A', 'B', 'C']
        assert [c['content_preview'] for c in distribution] == ['0', '1', '2']
        assert [c['is_correct'] for c in distribution] == [True, False, False]
        assert [c['selected_count'] for c in distribution] == [correct, wrong, 0]
    chapter = result['chapter_stats'][0]
    assert (chapter['seen_count'], chapter['correct_count'], chapter['wrong_count'], chapter['unanswered_count']) == (6, 1, 2, 3)
    assert chapter['correct_rate'] == 1 / 6


def test_analytics_filters_creator_attempts_and_handles_empty(client, session):
    exam, questions = published(client, access_mode='name_required', show_score=False)
    assert analytics(client, exam)['total_attempts'] == 0
    creator = start(client, exam)
    for index, question in enumerate(questions):
        assert answer(client, creator, index, question['correct_choice_id']).status_code == 200
    assert client.post(f"/api/v1/attempts/{creator['id']}/submit").status_code == 200
    stored = session.get(Attempt, UUID(creator['id']))
    stored.started_at = datetime(2026, 1, 1, tzinfo=timezone.utc)
    stored.submitted_at = stored.started_at + timedelta(seconds=90)
    session.commit()
    empty = analytics(client, exam, False)
    assert empty['include_creator'] is False
    assert (empty['total_attempts'], empty['completed_attempts'], empty['in_progress_attempts']) == (0, 0, 0)
    assert all(empty[key] is None for key in ('average_score', 'highest_score', 'lowest_score', 'average_duration_seconds'))
    assert empty['attempts'] == empty['chapter_stats'] == empty['question_stats'] == []
    shared = link(client, exam)
    with TestClient(client.app) as guest:
        attempt = shared_start(guest, shared, taker_display_name='Lan').json()
        assert guest.post(f"/api/v1/attempts/{attempt['id']}/submit").status_code == 200
    stored = session.get(Attempt, UUID(attempt['id']))
    stored.started_at = datetime(2026, 1, 2, tzinfo=timezone.utc)
    stored.submitted_at = stored.started_at + timedelta(seconds=30)
    session.commit()
    included = analytics(client, exam)
    assert included['include_creator'] is True
    assert (included['total_attempts'], included['completed_attempts'], included['average_score']) == (2, 2, 5.0)
    assert {row['taker_label'] for row in included['attempts']} == {'Test owner', 'Lan'}
    assert sorted(row['score'] for row in included['attempts']) == [0, 10]
    assert included['average_duration_seconds'] == 60
    assert (included['chapter_stats'][0]['seen_count'], included['chapter_stats'][0]['correct_count']) == (6, 3)
    filtered = analytics(client, exam, False)
    assert (filtered['total_attempts'], filtered['completed_attempts'], filtered['average_score']) == (1, 1, 0.0)
    assert (filtered['highest_score'], filtered['lowest_score']) == (0, 0)
    assert filtered['average_duration_seconds'] == 30
    assert [row['id'] for row in filtered['attempts']] == [attempt['id']]
    assert filtered['attempts'][0]['is_creator_attempt'] is False
    assert filtered['attempts'][0]['taker_label'] == 'Lan'
    for row in filtered['question_stats']:
        assert (row['seen_count'], row['correct_count'], row['unanswered_count'], row['correct_rate']) == (1, 0, 1, 0.0)
        assert all(c['selected_count'] == 0 for c in row['choice_distribution'])
    chapter = filtered['chapter_stats'][0]
    assert (chapter['seen_count'], chapter['correct_count'], chapter['wrong_count'], chapter['unanswered_count']) == (3, 0, 0, 3)
    assert chapter['correct_rate'] == 0


def test_analytics_finalizes_expired_attempts_before_aggregating(client, session):
    exam, questions = published(client, duration_minutes=1)
    attempt = start(client, exam)
    assert answer(client, attempt, 0, questions[0]['correct_choice_id']).status_code == 200
    stored = session.get(Attempt, UUID(attempt['id']))
    stored.started_at = datetime.now(timezone.utc) - timedelta(minutes=2)
    stored.expires_at = stored.started_at + timedelta(minutes=1)
    deadline = stored.expires_at
    session.commit()
    result = analytics(client, exam)
    assert (result['completed_attempts'], result['in_progress_attempts'], result['average_score']) == (1, 0, 3.33)
    assert result['average_duration_seconds'] == 60
    row = result['attempts'][0]
    assert row['state'] == 'expired_submitted' and row['duration_seconds'] == 60
    assert (row['correct_count'], row['wrong_count'], row['unanswered_count']) == (1, 0, 2)
    assert sum(q['seen_count'] for q in result['question_stats']) == 3
    assert sum(q['correct_count'] for q in result['question_stats']) == 1
    with Session(session.bind) as independent:
        persisted = independent.get(Attempt, UUID(attempt['id']))
        assert persisted.state == 'expired_submitted' and persisted.submitted_at == deadline
    assert analytics(client, exam) == result


def test_analytics_in_progress_is_listed_without_grading(client, session):
    exam, questions = published(client)
    attempt = start(client, exam)
    assert answer(client, attempt, 0, questions[0]['correct_choice_id']).status_code == 200
    stored = session.get(Attempt, UUID(attempt['id']))
    stored.started_at = datetime.now(timezone.utc) - timedelta(seconds=12)
    session.commit()
    result = analytics(client, exam)
    assert (result['total_attempts'], result['completed_attempts'], result['in_progress_attempts']) == (1, 0, 1)
    assert result['average_score'] is result['average_duration_seconds'] is None
    assert result['question_stats'] == result['chapter_stats'] == []
    row = result['attempts'][0]
    assert row['state'] == 'in_progress' and row['duration_seconds'] >= 12
    assert row['score'] is row['correct_count'] is row['wrong_count'] is row['unanswered_count'] is row['submitted_at'] is None
    filtered = analytics(client, exam, False)
    assert (filtered['total_attempts'], filtered['in_progress_attempts']) == (0, 0)
    assert filtered['attempts'] == []


def test_analytics_returns_structured_content_and_sanitizes_inline_image_tokens(client):
    from test_image_assets import picture

    bank = setup_bank(client)
    chapter_id = bank['chapters'][0]['id']
    stem_formula = client.post(
        f"/api/v1/banks/{bank['id']}/images",
        files={'file': ('stem_formula.png', picture())},
    ).json()
    stem_diagram = client.post(
        f"/api/v1/banks/{bank['id']}/images",
        files={'file': ('stem_diagram.png', picture())},
    ).json()
    choice_formula = client.post(
        f"/api/v1/banks/{bank['id']}/images",
        files={'file': ('choice_formula.png', picture())},
    ).json()

    question = draft(chapter_id, source_number='7', explanation=[])
    question['stem'] = [
        {
            'text': f"Tính A = [[img:{stem_formula['id']}|120]] theo hình [[img:{stem_diagram['id']}]]",
            'bold': False,
            'underline': False,
        }
    ]
    question['stem_images'] = [
        {'asset_id': stem_formula['id'], 'alt': 'Công thức toán học'},
        {'asset_id': stem_diagram['id'], 'alt': 'Đồ thị hàm số'},
    ]
    question['choices'][0]['content'] = [
        {'text': f"Kết quả [[img:{choice_formula['id']}|110]]", 'bold': False, 'underline': False}
    ]
    question['choices'][0]['images'] = [
        {'asset_id': choice_formula['id'], 'alt': 'Công thức toán học'}
    ]
    question['correct_choice_id'] = question['choices'][0]['id']

    added = add_question(client, bank, question)
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    exam = publish(
        client,
        create(client, bank, scope_kind='whole_bank', draw_mode='fixed', settings={'mode': 'exam'}),
    ).json()
    attempt = start(client, exam)
    assert answer(client, attempt, 0, added['correct_choice_id']).status_code == 200
    assert client.post(f"/api/v1/attempts/{attempt['id']}/submit").status_code == 200

    result = analytics(client, exam)
    assert len(result['question_stats']) == 1
    row = result['question_stats'][0]

    # Preview text never exposes raw [[img:<uuid>]] tokens.
    assert '[[img:' not in row['stem_preview']
    assert stem_formula['id'] not in row['stem_preview']
    assert stem_diagram['id'] not in row['stem_preview']
    assert row['stem_preview'] == 'Tính A = [biểu thức] theo hình [ảnh]'

    # Structured stem and stem_images are included for rich rendering.
    assert row['stem'] == added['stem']
    assert row['stem_images'] == added['stem_images']

    choice_a = row['choice_distribution'][0]
    assert '[[img:' not in choice_a['content_preview']
    assert choice_formula['id'] not in choice_a['content_preview']
    assert choice_a['content_preview'] == 'Kết quả [biểu thức]'
    assert choice_a['content'] == added['choices'][0]['content']
    assert choice_a['images'] == added['choices'][0]['images']

    # Owner can fetch every referenced image via /api/v1/images/{asset_id}.
    for asset in (stem_formula, stem_diagram, choice_formula):
        assert client.get(f"/api/v1/images/{asset['id']}").status_code == 200
