from uuid import UUID

from fastapi import APIRouter

from app.auth.dependencies import CurrentUser
from app.exams.service import require_owned_exam
from app.library.routes import DB, mutate
from app.library.schemas import ErrorResponse
from .schemas import ExamAnalyticsResponse
from .service import get_exam_analytics

router = APIRouter(prefix='/api/v1', responses={code: {'model': ErrorResponse} for code in (401, 404, 422)})


@router.get('/exams/{exam_id}/analytics', response_model=ExamAnalyticsResponse)
def exam_analytics(exam_id: UUID, session: DB, user: CurrentUser, include_creator: bool = True):
    require_owned_exam(session, exam_id, user.id)
    return mutate(session, get_exam_analytics, exam_id, include_creator)
