"""Immutable bank images. Unreferenced uploads remain until bank deletion."""
from dataclasses import dataclass
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from typing import BinaryIO
from uuid import UUID, uuid4
import os

from sqlalchemy import select

from app.config import get_settings
from app.imports.storage import resolve_stored_path
from .models import ImageAsset
from .service import fail


@dataclass(frozen=True)
class StoredImage:
    id: UUID
    path: Path
    relpath: str
    width: int
    height: int
    size: int
    sha256: str


def store_image(stream: BinaryIO, bank_id: UUID, *, identifier: UUID | None = None) -> StoredImage:
    settings = get_settings()
    data = bytearray()
    while chunk := stream.read(min(64 * 1024, settings.max_image_upload_bytes + 1 - len(data))):
        data.extend(chunk)
        if len(data) > settings.max_image_upload_bytes:
            fail(413, 'image_too_large', 'Image exceeds the image byte limit')
    from app.imports.images.normalize import normalize_image, ImageError
    from app.imports.images.types import ImageLimits
    try:
        normalized, width, height = normalize_image(bytes(data), ImageLimits(
            max_bytes=settings.max_image_upload_bytes, max_pixels=settings.max_image_pixels))
    except ImageError as exc:
        fail(413 if exc.code == 'image_too_large' else 422, exc.code, 'Image is corrupt, unsupported or exceeds limits')
    identifier = identifier or uuid4()
    relpath = f'images/{bank_id}/{identifier}.png'
    path = resolve_stored_path(relpath)
    temporary = path.with_suffix('.tmp')
    path.parent.mkdir(parents=True, exist_ok=True)
    completed = False
    temporary_created = False
    try:
        with temporary.open('xb') as destination:
            temporary_created = True
            destination.write(normalized)
            destination.flush()
            os.fsync(destination.fileno())
        # Atomic completion without overwriting even on platforms where rename replaces.
        os.link(temporary, path)
        completed = True
        temporary.unlink()
    except BaseException:
        if completed:
            path.unlink(missing_ok=True)
        if temporary_created:
            temporary.unlink(missing_ok=True)
        raise
    return StoredImage(identifier, path, relpath, width, height, len(normalized), sha256(normalized).hexdigest())


def image_ids(questions):
    return {ref.asset_id for q in questions for ref in [*q.stem_images, *(r for c in q.choices for r in c.images)]}


def validate_image_refs(session, bank_id, questions):
    identifiers = image_ids(questions)
    if identifiers:
        found = set(session.scalars(select(ImageAsset.id).where(ImageAsset.bank_id == bank_id, ImageAsset.id.in_(identifiers))))
        if found != identifiers:
            fail(422, 'invalid_image_asset', 'Image must belong to this bank')


def image_response(asset):
    from fastapi.responses import FileResponse
    try:
        if asset.storage_relpath != f'images/{asset.bank_id}/{asset.id}.png':
            raise ValueError('Image path does not match its bank and asset')
        path = resolve_stored_path(asset.storage_relpath)
    except ValueError:
        fail(404, 'not_found', 'Image not found')
    if not path.is_file():
        fail(404, 'not_found', 'Image not found')
    return FileResponse(path, media_type=asset.media_type,
                        headers={'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'})
