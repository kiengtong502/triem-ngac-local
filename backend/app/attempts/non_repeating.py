"""Progress comes exclusively from committed attempt history for an immutable version."""
from datetime import datetime, timezone
from uuid import UUID

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.exams.models import ExamVersion
from .models import Attempt, AttemptItem
from .schemas import NonRepeatingProgress


def version_identity(version: ExamVersion, user_id: UUID | None, browser_id: UUID | None):
    # Browser shares remain browser identities even when their taker is logged in.
    identity = (Attempt.taker_browser_id == browser_id if browser_id is not None else
                (Attempt.user_id == user_id) & Attempt.taker_browser_id.is_(None))
    return [Attempt.exam_version_id == version.id, identity]


def eligible_pool(version: ExamVersion):
    pool = version.question_pool_snapshot
    if version.scope_kind == 'mixed':
        chapters = {r['chapter_id'] for r in version.selection_rules['resolved_allocations'] if r['count'] > 0}
        pool = [q for q in pool if q['chapter_id'] in chapters]
    return {UUID(q['question_id']) for q in pool}


def round_history(session: Session, version: ExamVersion, user_id=None, browser_id=None):
    identity = version_identity(version, user_id, browser_id)
    number = session.scalar(select(func.max(Attempt.draw_round)).where(*identity)) or 1
    filters = [*identity, Attempt.draw_round == number]
    if version.settings.get('repeat_wrong_in_round', False):
        filters.append(AttemptItem.is_correct.is_(True))
    seen = set(session.scalars(select(AttemptItem.question_id).join(Attempt)
        .where(*filters).distinct()))
    return number, seen


def draw_progress(session: Session, version: ExamVersion, *, user_id=None, browser_id=None,
                  limit_reached=False, now=None) -> NonRepeatingProgress | None:
    if version.draw_mode != 'non_repeating':
        return None
    now = now or datetime.now(timezone.utc)
    repeat_wrong = bool(version.settings.get('repeat_wrong_in_round', False))
    number, seen = round_history(session, version, user_id, browser_id)
    pool = eligible_pool(version)
    remaining = len(pool - seen)
    count = (sum(r['count'] for r in version.selection_rules['resolved_allocations'])
             if version.scope_kind == 'mixed' else len(pool))
    active = session.scalar(select(Attempt.id).where(*version_identity(version, user_id, browser_id),
        Attempt.state == 'in_progress', or_(Attempt.expires_at.is_(None), Attempt.expires_at > now)).limit(1))
    return NonRepeatingProgress(round_number=number, pool_total=len(pool), seen_count=len(pool & seen),
        remaining_count=remaining, next_attempt_count=min(count, remaining), has_active_attempt=active is not None,
        can_start_new_round=remaining == 0 and active is None and not limit_reached,
        repeat_wrong_in_round=repeat_wrong)
