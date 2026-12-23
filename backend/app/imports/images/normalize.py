"""Bounded pixel-only PNG normalization shared with manual uploads."""
from io import BytesIO
import warnings

from PIL import Image, ImageOps, UnidentifiedImageError

from .types import ImageLimits


class ImageError(ValueError):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


class BoundedOutput(BytesIO):
    def __init__(self, limit):
        super().__init__()
        self.limit = limit

    def write(self, data):
        if self.tell() + len(data) > self.limit:
            raise ImageError('image_too_large')
        return super().write(data)


def normalize_image(data: bytes, limits: ImageLimits):
    if len(data) > limits.max_bytes:
        raise ImageError('image_too_large')
    try:
        with warnings.catch_warnings():
            warnings.simplefilter('error', Image.DecompressionBombWarning)
            with Image.open(BytesIO(data)) as source:
                if source.format not in ('PNG', 'JPEG', 'WEBP') or getattr(source, 'n_frames', 1) != 1:
                    raise ImageError('invalid_image')
                w, h = source.size
                if w <= 0 or h <= 0 or w * h > limits.max_pixels:
                    raise ImageError('image_pixel_limit')
                source.verify()
            with Image.open(BytesIO(data)) as source:
                oriented = ImageOps.exif_transpose(source)
                mode = 'RGBA' if 'A' in oriented.getbands() or 'transparency' in oriented.info else 'RGB'
                pixels = oriented.convert(mode)
                clean = Image.frombytes(mode, pixels.size, pixels.tobytes())
                output = BoundedOutput(limits.max_bytes)
                clean.save(output, 'PNG')
                return output.getvalue(), clean.width, clean.height
    except ImageError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError, Image.DecompressionBombWarning) as exc:
        raise ImageError('invalid_image') from exc
