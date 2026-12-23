from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from app.imports.schemas import QuestionDraft
from test_library import setup_bank, draft, add_question


def test_percentage_largest_remainder_and_tie_break():
    from app.exams.allocation import resolve_chapter_allocations
    from app.exams.schemas import ChapterAllocationRule
    def rules(values, key='percentage'):
        return [ChapterAllocationRule(chapter_id=uuid4(), **{key: v}) for v in values]
    for values, expected in [([33.34, 33.33, 33.33], [4, 3, 3]),
                             ([33.33, 33.33, 33.34], [3, 3, 4]),
                             ([100 / 3] * 3, [4, 3, 3])]:
        assert [r.count for r in resolve_chapter_allocations(10, rules(values))] == expected
    assert [r.count for r in resolve_chapter_allocations(10, rules([0, 10], 'count'))] == [0, 10]
    assert [r.count for r in resolve_chapter_allocations(5, rules([14.0, 54.0, 16.0, 16.0]))] == [1, 2, 1, 1]
    for values, key in [([30, 30], 'percentage'), ([-1, 11], 'count'), ([1, 2], 'count')]:
        with pytest.raises(HTTPException) as error:
            resolve_chapter_allocations(10, rules(values, key))
        assert error.value.status_code == 422
    with pytest.raises(HTTPException):
        resolve_chapter_allocations(10, rules([float('nan'), 100]))


@pytest.mark.parametrize('text', ['Cả A, B và C', 'Cả A và B', 'A và B đều đúng', 'A, B, C đều đúng',
                                  'Đáp án A và C', 'Tất cả các phương án A, B, C', 'Cả hai phương án A và B',
                                  'Câu A và câu B', 'Ý A và ý C'])
def test_detect_shuffle_lock_choice_and_explanation(text):
    from app.exams.allocation import detect_shuffle_lock
    question = draft(str(uuid4()))
    question['choices'][0]['content'] = [{'text': text}]
    assert detect_shuffle_lock(QuestionDraft.model_validate(question))


@pytest.mark.parametrize('text', ['Chọn A', 'Đáp án B', 'Phương án C', 'Câu trả lời D', 'A đúng vì...', 'loại B và C',
                                  'Đáp án đúng là B.', 'Phương án đúng là A', 'Câu trả lời đúng là D',
                                  'B là đáp án đúng.', 'A là phương án sai.', 'Chọn B vì...'])
def test_explanation_label_locks(text):
    from app.exams.allocation import detect_shuffle_lock
    assert detect_shuffle_lock(QuestionDraft.model_validate(draft(str(uuid4()), explanation=[{'text': text}])))


@pytest.mark.parametrize('text', ['C. Mác', 'V.I. Lênin', 'Ph. Ăngghen', 'Cả hai nhà tư tưởng đều đúng', 'Vitamin A có lợi',
                                  'Loại a dua theo địch', 'Đ/c đúng đắn trong chỉ đạo', 'Hạng A đúng tiêu chuẩn'])
def test_normal_prose_does_not_lock(text):
    from app.exams.allocation import detect_shuffle_lock
    question = draft(str(uuid4()), explanation=[{'text': text}])
    question['choices'][0]['content'] = [{'text': text}]
    assert detect_shuffle_lock(QuestionDraft.model_validate(question)) is None


def test_validate_exam_scope_blocks_errors_but_ignores_unrelated_drafts(client, session):
    from app.exams.models import Exam
    from app.exams.validation import validate_exam_scope
    bank = setup_bank(client)
    first = bank['chapters'][0]['id']
    bank = client.post(f"/api/v1/banks/{bank['id']}/chapters", json={'bank_revision': bank['revision'], 'title': 'Other'}).json()
    second = bank['chapters'][1]['id']
    q = draft(first, explanation=[], source_number='66')
    q['correct_choice_id'] = q['choices'][0]['id']
    good = add_question(client, bank, q)
    bank = client.get(f"/api/v1/banks/{bank['id']}").json()
    add_question(client, bank, draft(second))
    exam = Exam(bank_id=UUID(bank['id']), title='Scope', scope_kind='chapter', scope_chapter_id=UUID(first),
                draw_mode='fixed', settings={}, allocations=[])
    assert validate_exam_scope(session, exam).valid
    for changes, code in [({'stem': [{'text': ' '}]}, 'empty_stem'),
                           ({'choices': good['choices'][:1]}, 'insufficient_choices'),
                           ({'correct_choice_id': None}, 'missing_answer'),
                           ({'correct_choice_id': uuid4()}, 'invalid_answer'),
                           ({'issues': [{'code': 'answer_conflict', 'message': 'Conflict'}]}, 'unresolved_issue'),
                           ({'choices': [good['choices'][0] | {'content': [{'text': ' '}]}, good['choices'][1]]}, 'empty_choice'),
                           ({'choices': [good['choices'][0] | {'content': [{'text': 'Bold', 'bold': True}]}, *good['choices'][1:]]}, 'unconfirmed_format_review')]:
        from app.library.models import Question, Choice
        original = session.get(Question, UUID(good['id']))
        # Change the persisted source directly to exercise malformed imported drafts too.
        saved = {field: getattr(original, field) for field in changes if field != 'choices'}
        old_choices = [(c, c.content) for c in session.query(Choice).filter_by(question_id=original.id).order_by(Choice.order)]
        if 'choices' in changes:
            for index, (choice, _) in enumerate(old_choices):
                choice.content = changes['choices'][index]['content'] if index < len(changes['choices']) else []
            if code == 'insufficient_choices':
                for choice, _ in old_choices[1:]:
                    session.delete(choice)
        else:
            for field, value in changes.items():
                setattr(original, field, value)
        session.flush()
        report = validate_exam_scope(session, exam)
        assert any(i.code == code and str(i.question_id) == good['id'] for i in report.blocking_issues)
        messages = {
            'missing_answer': 'Câu hỏi chưa có đáp án đúng.',
            'unconfirmed_format_review': 'Câu hỏi còn định dạng cần xác nhận.',
            'insufficient_choices': 'Câu hỏi cần ít nhất hai lựa chọn.',
        }
        if code in messages:
            issue = next(i for i in report.blocking_issues if i.code == code)
            assert issue.source_number == '66'
            assert issue.message == messages[code]
        session.rollback()
        # API commits above survive the rollback, so each case starts from the same source.
    exam.scope_kind = 'mixed'
    exam.total_questions = 2
    exam.allocations = [{'chapter_id': first, 'count': 1}, {'chapter_id': second, 'count': 1}]
    report = validate_exam_scope(session, exam)
    issue = next(i for i in report.blocking_issues if i.code == 'insufficient_chapter_questions')
    assert (str(issue.chapter_id), issue.available, issue.required) == (second, 0, 1)


def test_validation_warning_includes_source_number(client, session):
    from app.exams.models import Exam
    from app.exams.validation import validate_exam_scope
    bank = setup_bank(client)
    question = draft(bank['chapters'][0]['id'], source_number='67', explanation=[])
    question['choices'][0]['content'] = [{'text': 'Cả A và B'}]
    question['correct_choice_id'] = question['choices'][0]['id']
    add_question(client, bank, question)
    exam = Exam(bank_id=UUID(bank['id']), title='Scope', scope_kind='whole_bank',
                draw_mode='fixed', settings={}, allocations=[])
    warning = validate_exam_scope(session, exam).warnings[0]
    assert warning.source_number == '67'
