"""Copy published presentation data; choice identity survives every shuffle."""
from copy import deepcopy
from dataclasses import dataclass, field
import random
from uuid import UUID

from app.exams.models import ExamVersion
from app.library.schemas import CleanChoice
from app.imports.schemas import TextRun, QuestionImageRef


@dataclass
class AttemptItemSnapshot:
    question_id: UUID
    order: int
    stem: list
    choices: list
    displayed_choice_ids: list[str]
    correct_choice_id: UUID
    explanation: list
    shuffle_locked: bool
    stem_images: list = field(default_factory=list)


def build_attempt_items(version: ExamVersion, rng: random.Random | None = None, *,
                        excluded_question_ids=None) -> list[AttemptItemSnapshot]:
    rng = rng if rng is not None else random.Random()
    pool = {q['question_id']: q for q in version.question_pool_snapshot}
    if version.draw_mode == 'non_repeating':
        excluded = {str(key) for key in (excluded_question_ids or ())}
        pool = {key: q for key, q in pool.items() if key not in excluded}
    if version.draw_mode == 'fixed':
        questions = [pool[key] for key in version.selection_rules['fixed_question_ids']]
    elif version.scope_kind == 'mixed':
        questions = []
        used = set()
        for rule in version.selection_rules['resolved_allocations']:
            candidates = [q for key, q in pool.items() if q['chapter_id'] == rule['chapter_id'] and key not in used]
            count = min(rule['count'], len(candidates)) if version.draw_mode == 'non_repeating' else rule['count']
            selected = rng.sample(candidates, count)
            questions.extend(selected)
            used.update(q['question_id'] for q in selected)
        if version.draw_mode == 'non_repeating':
            rules = version.selection_rules['resolved_allocations']
            chapters = {rule['chapter_id'] for rule in rules if rule['count'] > 0}
            remaining = [q for key, q in pool.items() if key not in used and q['chapter_id'] in chapters]
            missing = sum(rule['count'] for rule in rules) - len(questions)
            questions.extend(rng.sample(remaining, min(missing, len(remaining))))
    else:
        questions = list(pool.values())
    return _build_snapshots(version, questions, rng)


def _build_snapshots(version: ExamVersion, questions: list[dict], rng: random.Random) -> list[AttemptItemSnapshot]:
    if version.settings.get('shuffle_questions', False):
        rng.shuffle(questions)
    items = []
    for order, q in enumerate(questions):
        # Whitelist the clean preview schema; never copy evidence or source fields.
        choices = [CleanChoice.model_validate(c).model_dump(mode='json') for c in q['clean_choices']]
        displayed = [c['id'] for c in choices]
        locked = q['shuffle_locked']
        if version.settings.get('shuffle_choices', False) and not locked:
            rng.shuffle(displayed)
        items.append(AttemptItemSnapshot(
            question_id=UUID(q['question_id']), order=order,
            stem=[TextRun.model_validate(r).model_dump(mode='json') for r in q['clean_stem']],
            stem_images=[QuestionImageRef.model_validate(r).model_dump(mode='json') for r in (q.get('clean_stem_images') or [])],
            choices=choices, displayed_choice_ids=displayed, correct_choice_id=UUID(q['correct_choice_id']),
            explanation=deepcopy(q['explanation']), shuffle_locked=locked))
    return items


def build_retry_items(version: ExamVersion, question_ids: list[UUID],
                      rng: random.Random | None = None) -> list[AttemptItemSnapshot]:
    rng = rng if rng is not None else random.Random()
    pool = {q['question_id']: q for q in version.question_pool_snapshot}
    questions = [pool[str(qid)] for qid in question_ids if str(qid) in pool]
    return _build_snapshots(version, questions, rng)
