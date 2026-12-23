from copy import deepcopy
import random
from uuid import uuid4

from app.exams.models import ExamVersion


def pool_question(chapter, size=3, locked=False):
    choices = [{'id': str(uuid4()), 'content': [{'text': str(i)}]} for i in range(size)]
    return {'question_id': str(uuid4()), 'chapter_id': chapter, 'clean_stem': [{'text': 'Question'}],
            'clean_choices': choices, 'correct_choice_id': choices[0]['id'],
            'explanation': [], 'shuffle_locked': locked}


def version(pool, **changes):
    return ExamVersion(scope_kind='mixed', draw_mode='per_attempt', settings={},
                       question_pool_snapshot=pool, selection_rules=changes.pop('selection_rules', {}), **changes)


def test_fixed_vs_per_attempt_draw_no_duplicates():
    from app.attempts.snapshot import build_attempt_items
    chapters = [str(uuid4()), str(uuid4())]
    pool = [pool_question(c) for c in chapters for _ in range(8)]
    v = version(pool, selection_rules={'resolved_allocations': [
        {'chapter_id': chapters[0], 'count': 3}, {'chapter_id': chapters[1], 'count': 2}]})
    draws = []
    for seed in range(10):
        items = build_attempt_items(v, random.Random(seed))
        ids = [str(i.question_id) for i in items]
        assert len(ids) == len(set(ids)) == 5
        assert sum(q['question_id'] in ids for q in pool[:8]) == 3
        draws.append(ids)
    assert draws[0] != draws[1]
    v.draw_mode = 'fixed'
    v.selection_rules['fixed_question_ids'] = draws[0][::-1]
    assert [str(i.question_id) for i in build_attempt_items(v)] == draws[0][::-1]
    v.draw_mode, v.scope_kind = 'per_attempt', 'whole_bank'
    assert len(build_attempt_items(v)) == 16


def test_shuffle_choices_preserves_correct_uuid_and_respects_lock():
    from app.attempts.snapshot import build_attempt_items
    pool = [pool_question(str(uuid4()), n, locked) for n, locked in [(3, False), (5, False), (3, True)]]
    v = version(pool)
    v.scope_kind = 'whole_bank'
    v.settings = {'shuffle_choices': True, 'shuffle_questions': False}
    items = build_attempt_items(v, random.Random(1))
    for item, q in zip(items, pool):
        assert str(item.correct_choice_id) == q['correct_choice_id']
        assert set(item.displayed_choice_ids) == {c['id'] for c in q['clean_choices']}
    assert items[0].displayed_choice_ids != [c['id'] for c in pool[0]['clean_choices']]
    assert items[2].displayed_choice_ids == [c['id'] for c in pool[2]['clean_choices']]
    before = deepcopy(pool)
    v.settings['shuffle_questions'] = True
    assert [str(i.question_id) for i in build_attempt_items(v, random.Random(1))] != [q['question_id'] for q in pool]
    assert pool == before


def test_attempt_snapshot_strips_answer_formatting_and_sources():
    from app.attempts.snapshot import build_attempt_items
    q = pool_question(str(uuid4()))
    q['clean_choices'][0]['source_refs'] = ['secret']
    q['clean_choices'][0]['answer_evidence'] = ['secret']
    v = version([q])
    v.scope_kind = 'chapter'
    item = build_attempt_items(v)[0]
    assert 'source_refs' not in str(item.choices)
    assert 'answer_evidence' not in str(item.choices)
    assert not any(r.get('bold') or r.get('underline') or r.get('highlight') or r.get('color')
                   for c in item.choices for r in c['content'])


def test_images_whitelisted_follow_uuid_across_seeds_and_null_old_snapshot():
    from app.attempts.snapshot import build_attempt_items
    q = pool_question(str(uuid4()))
    ref = {'asset_id': str(uuid4()), 'alt': 'Diagram'}
    q['clean_stem_images'] = [ref | {'storage_relpath': 'secret', 'answer_evidence': 'secret'}]
    for i, c in enumerate(q['clean_choices']):
        c['images'] = [ref | {'alt': f'Choice {i}', 'filename': 'answer.png'}]
    v = version([q]); v.scope_kind = 'whole_bank'; v.settings = {'shuffle_choices': True}
    for seed in range(20):
        item = build_attempt_items(v, random.Random(seed))[0]
        assert item.stem_images == [ref]
        for i, c in enumerate(item.choices):
            assert c['id'] == q['clean_choices'][i]['id']
            assert c['images'] == [ref | {'alt': f'Choice {i}'}]
        assert str(item.correct_choice_id) == q['correct_choice_id']
    q['clean_stem_images'] = None
    for c in q['clean_choices']:
        c['images'] = None
    old = build_attempt_items(v)[0]
    assert old.stem_images == [] and all(c['images'] == [] for c in old.choices)
