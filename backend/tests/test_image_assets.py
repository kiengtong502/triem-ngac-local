from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi import HTTPException
from PIL import Image


def picture(kind='PNG', size=(32, 24), **kwargs):
    output = BytesIO()
    alpha = kind in ('PNG', 'WEBP')
    Image.new('RGBA' if alpha else 'RGB', size, (255, 255, 255, 128) if alpha else 'white').save(output, kind, **kwargs)
    return output.getvalue()


@pytest.fixture
def image_dir(tmp_path, monkeypatch):
    from app.config import get_settings
    monkeypatch.setenv('DATA_DIR', str(tmp_path))
    get_settings.cache_clear()
    yield tmp_path
    get_settings.cache_clear()


@pytest.mark.parametrize('kind', ['PNG', 'JPEG', 'WEBP'])
def test_content_decoding_immutable_normalized_bytes(image_dir, kind):
    from app.library.image_assets import store_image
    first = store_image(BytesIO(picture(kind)), uuid4())
    second = store_image(BytesIO(picture(kind)), uuid4())
    assert first.relpath != second.relpath
    assert not Path(first.relpath).is_absolute()
    assert first.path.read_bytes() == second.path.read_bytes()
    with Image.open(first.path) as image:
        assert image.size == (32, 24)
        assert image.format == 'PNG'
        assert not image.info
        if kind != 'JPEG':
            assert image.mode == 'RGBA'


def test_orientation_metadata(image_dir):
    from app.library.image_assets import store_image
    exif = Image.Exif()
    exif[274], exif[270] = 6, 'private answer filename'
    stored = store_image(BytesIO(picture('JPEG', exif=exif)), uuid4())
    with Image.open(stored.path) as image:
        assert image.size == (24, 32)
        assert not image.getexif()
        assert not image.info


@pytest.mark.parametrize('data', [b'', b'junk', b'<svg/>', picture('GIF'), picture()[:50]])
def test_invalid_inputs_leave_no_files(image_dir, data):
    from app.library.image_assets import store_image
    with pytest.raises(HTTPException) as exc:
        store_image(BytesIO(data), uuid4())
    assert exc.value.status_code == 422
    assert not [p for p in image_dir.rglob('*') if p.is_file()]


def test_animation(image_dir):
    from app.library.image_assets import store_image
    output = BytesIO()
    Image.new('RGB', (8, 8), 'red').save(output, 'PNG', save_all=True,
        append_images=[Image.new('RGB', (8, 8), 'blue')], duration=100)
    with pytest.raises(HTTPException):
        store_image(BytesIO(output.getvalue()), uuid4())


def test_input_output_pixel_limits(image_dir, monkeypatch):
    from app.config import get_settings
    from app.library.image_assets import store_image
    monkeypatch.setenv('MAX_IMAGE_PIXELS', '100')
    get_settings.cache_clear()
    with pytest.raises(HTTPException) as exc:
        store_image(BytesIO(picture()), uuid4())
    assert exc.value.status_code == 422
    monkeypatch.setenv('MAX_IMAGE_PIXELS', '20000000')
    monkeypatch.setenv('MAX_IMAGE_UPLOAD_BYTES', '30')
    get_settings.cache_clear()
    with pytest.raises(HTTPException) as exc:
        store_image(BytesIO(picture()), uuid4())
    assert exc.value.status_code == 413
    import random
    image = Image.frombytes('RGB', (64, 64), random.Random(1).randbytes(64 * 64 * 3))
    data = BytesIO()
    image.save(data, 'JPEG', quality=20)
    monkeypatch.setenv('MAX_IMAGE_UPLOAD_BYTES', str(len(data.getvalue()) + 1))
    get_settings.cache_clear()
    with pytest.raises(HTTPException) as exc:
        store_image(BytesIO(data.getvalue()), uuid4())
    assert exc.value.status_code == 413
    assert not [p for p in image_dir.rglob('*') if p.is_file()]


def test_write_failure_cleans_files(image_dir, monkeypatch):
    from app.library.image_assets import store_image
    original = Path.open
    def broken(path, mode='r', *args, **kwargs):
        if mode == 'xb':
            raise OSError('disk full')
        return original(path, mode, *args, **kwargs)
    monkeypatch.setattr(Path, 'open', broken)
    with pytest.raises(OSError):
        store_image(BytesIO(picture()), uuid4())
    assert not [p for p in image_dir.rglob('*') if p.is_file()]


def test_resolver_escape(image_dir):
    from app.imports.storage import resolve_stored_path
    for path in ['../outside', str(image_dir.parent / 'outside')]:
        with pytest.raises(ValueError):
            resolve_stored_path(path)


def test_collision_never_removes_existing_temporary_or_asset_bytes(image_dir, monkeypatch):
    from app.library import image_assets
    identifier, bank = uuid4(), uuid4()
    monkeypatch.setattr(image_assets, 'uuid4', lambda: identifier)
    directory = image_dir / 'images' / str(bank)
    directory.mkdir(parents=True)
    temporary = directory / f'{identifier}.tmp'
    temporary.write_bytes(b'other upload in progress')
    with pytest.raises(FileExistsError):
        image_assets.store_image(BytesIO(picture()), bank)
    assert temporary.read_bytes() == b'other upload in progress'
    temporary.unlink()
    final = directory / f'{identifier}.png'
    final.write_bytes(b'old immutable asset')
    with pytest.raises(FileExistsError):
        image_assets.store_image(BytesIO(picture()), bank)
    assert final.read_bytes() == b'old immutable asset'
    assert not temporary.exists()
