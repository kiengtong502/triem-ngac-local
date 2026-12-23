from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Query

from app.auth.dependencies import CurrentUser
from app.imports.routes import DB
from app.library.routes import mutate
from .schemas import ImageCandidatePage, ImageResolutionRequest, ImageResolutionResult, ImageCropRequest, ImageCandidateView
from .image_candidates import list_candidates, apply_image_resolutions, create_pdf_crop

router = APIRouter(prefix='/api/v1/imports')


@router.get('/{id}/images', response_model=ImageCandidatePage)
def images(id: UUID, session: DB, user: CurrentUser,
           state: Literal['pending', 'applied', 'ignored', 'blocked'] | None = None,
           offset: int = Query(default=0, ge=0), limit: int = Query(default=50, ge=1, le=100)):
    return list_candidates(session, id, user.id, state, offset, limit)


@router.post('/{id}/image-resolutions', response_model=ImageResolutionResult)
def resolutions(id: UUID, body: ImageResolutionRequest, session: DB, user: CurrentUser):
    return mutate(session, apply_image_resolutions, id, user.id, body)


@router.post('/{id}/image-crops', response_model=ImageCandidateView)
def crop(id: UUID, body: ImageCropRequest, session: DB, user: CurrentUser):
    return mutate(session, create_pdf_crop, id, user.id, body)
