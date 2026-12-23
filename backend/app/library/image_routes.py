from uuid import UUID

from fastapi import APIRouter, UploadFile
from pydantic import BaseModel

from app.auth.dependencies import CurrentUser
from .routes import DB
from .models import ImageAsset
from .service import require_owned_bank, require_owned_resource, lock_bank
from .image_assets import store_image, image_response

router = APIRouter(prefix='/api/v1')


class ImageAssetView(BaseModel):
    id: UUID
    media_type: str
    width: int
    height: int
    size_bytes: int


@router.post('/banks/{id}/images', response_model=ImageAssetView, status_code=201)
def upload_image(id: UUID, file: UploadFile, session: DB, user: CurrentUser):
    require_owned_bank(session, id, user.id)
    stored = None
    try:
        lock_bank(session, id)
        stored = store_image(file.file, id)
        asset = ImageAsset(id=stored.id, bank_id=id, storage_relpath=stored.relpath,
                           media_type='image/png', width=stored.width, height=stored.height,
                           size_bytes=stored.size, sha256=stored.sha256)
        session.add(asset)
        session.flush()
        result = ImageAssetView.model_validate(asset, from_attributes=True)
        session.commit()
        return result
    except BaseException:
        try:
            session.rollback()
        finally:
            if stored:
                stored.path.unlink(missing_ok=True)
        raise


@router.get('/images/{id}')
def read_image(id: UUID, session: DB, user: CurrentUser):
    asset = require_owned_resource(session, ImageAsset, id, user.id)
    return image_response(asset)
