from dataclasses import dataclass, field, asdict
from uuid import UUID


@dataclass(frozen=True)
class ImageLimits:
    max_bytes: int = 5 * 1024 * 1024
    max_pixels: int = 20_000_000
    max_occurrences: int = 500
    max_total_bytes: int = 100 * 1024 * 1024
    pdf_dpi: int = 150


@dataclass(frozen=True)
class ImageLocator:
    source_key: str
    kind: str
    block_ids: tuple[str, ...] = ()
    offset: int = 0
    cell_path: str | None = None
    part: str = ''
    floating: bool = False
    page: int | None = None
    bbox: tuple[float, float, float, float] | None = None

    def to_dict(self):
        return asdict(self)


@dataclass(frozen=True)
class ExtractedImage:
    locator: ImageLocator
    png: bytes | None = None
    width: int = 0
    height: int = 0
    alt_hint: str = ''
    error_code: str | None = None


@dataclass
class ImageExtractionResult:
    occurrences: list[ExtractedImage] = field(default_factory=list)
    issues: list[dict] = field(default_factory=list)
    complete: bool = True
    extractor_version: int = 1
    pages: list[dict] = field(default_factory=list)


@dataclass(frozen=True)
class ImageTarget:
    question_id: UUID
    choice_id: UUID | None = None


@dataclass(frozen=True)
class ImageSuggestion:
    source_key: str
    targets: list[ImageTarget]
    reason: str
