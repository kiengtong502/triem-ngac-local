from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints, model_validator
from typing import Annotated


class ImageResolutionTarget(BaseModel):
    question_id: UUID
    choice_id: UUID | None = None
    question_revision: int = Field(ge=1)
    position: int | None = Field(default=None, ge=0)


class ImageResolution(BaseModel):
    candidate_id: UUID
    revision: int = Field(ge=1)
    action: Literal['apply', 'ignore']
    alt: Annotated[str, StringConstraints(strip_whitespace=True, max_length=500)] = ''
    targets: list[ImageResolutionTarget] = Field(default_factory=list, max_length=500)

    @model_validator(mode='after')
    def valid_apply(self):
        if self.action == 'apply' and not self.targets:
            raise ValueError('Apply requires at least one target')
        keys = [(t.question_id, t.choice_id) for t in self.targets]
        if len(keys) != len(set(keys)):
            raise ValueError('Duplicate image target')
        return self


class ImageResolutionRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=200)
    bank_revision: int = Field(ge=1)
    actions: list[ImageResolution] = Field(min_length=1, max_length=500)

    @model_validator(mode='after')
    def unique_actions(self):
        if len({a.candidate_id for a in self.actions}) != len(self.actions):
            raise ValueError('Duplicate candidate action')
        return self


class ImageCandidateView(BaseModel):
    id: UUID
    source_key: str
    source_order: int = 0
    document_id: UUID
    asset_id: UUID | None
    locator: dict
    suggestions: list[dict]
    state: Literal['pending', 'applied', 'ignored', 'blocked']
    revision: int
    error_code: str | None
    applied_targets: list[dict]


class ImageCandidatePage(BaseModel):
    items: list[ImageCandidateView]
    total: int
    counts: dict[str, int]
    discovery: dict
    bank_revision: int
    document_id: UUID
    source_kind: str


class ImageResolutionResult(BaseModel):
    bank_revision: int
    question_revisions: dict[str, int]


class ImageCropRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=200)
    page: int = Field(ge=1)
    bbox: tuple[float, float, float, float]


class SourceRef(BaseModel):
    document_id: UUID
    block_ids: list[str]
    page: int | None = None
    bbox: tuple[float, float, float, float] | None = None


class TextRun(BaseModel):
    text: str
    bold: bool = False
    italic: bool = False
    underline: bool = False
    color: str | None = None
    highlight: str | None = None


class SourceBlock(BaseModel):
    id: str
    order: int
    kind: Literal['heading', 'paragraph', 'table_row', 'unknown']
    runs: list[TextRun]
    source: SourceRef
    cells: list[str] | None = None


class Issue(BaseModel):
    code: str
    message: str
    source_refs: list[SourceRef] = Field(default_factory=list)
    question_id: UUID | None = None


class ExtractedDocument(BaseModel):
    anchors: list[dict] = Field(default_factory=list)
    source_block_indices: dict[str, int] = Field(default_factory=dict)
    document_id: UUID
    suggested_title: str
    blocks: list[SourceBlock]
    warnings: list[Issue]


class QuestionImageRef(BaseModel):
    asset_id: UUID
    alt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class ChoiceDraft(BaseModel):
    images: list[QuestionImageRef] = Field(default_factory=list)
    id: UUID
    content: list[TextRun]
    source_refs: list[SourceRef] = Field(default_factory=list)


class QuestionDraft(BaseModel):
    stem_images: list[QuestionImageRef] = Field(default_factory=list)
    id: UUID
    chapter_id: UUID
    source_number: str | None = None
    bank_position: int | None = None
    stem: list[TextRun]
    choices: list[ChoiceDraft]
    choice_format_decisions: dict[str, Literal['strip_answer_marks', 'keep_semantic']] = Field(default_factory=dict)
    correct_choice_id: UUID | None = None
    explanation: list[TextRun] = Field(default_factory=list)
    source_refs: list[SourceRef] = Field(default_factory=list)
    answer_source_refs: list[SourceRef] = Field(default_factory=list)
    answer_evidence: list[Issue] = Field(default_factory=list)
    issues: list[Issue] = Field(default_factory=list)
    revision: int = Field(default=1, ge=1)


class ChapterDraft(BaseModel):
    id: UUID
    title: str
    order: int
    question_count: int = 0


class AnswerEntry(BaseModel):
    id: UUID
    chapter_hint: str | None = None
    source_number: str
    choice_label: str | None = None
    explanation: list[TextRun] = Field(default_factory=list)
    source_refs: list[SourceRef] = Field(default_factory=list)


class ParsedDocument(BaseModel):
    title: str
    chapters: list[ChapterDraft]
    questions: list[QuestionDraft]
    answer_entries: list[AnswerEntry]
    unclassified: list[SourceBlock]
    issues: list[Issue]


class ImportStatus(BaseModel):
    image_discovery: dict = Field(default_factory=lambda: {'state': 'not_processed'})
    image_counts: dict[str, int] = Field(default_factory=dict)
    id: UUID
    bank_id: UUID
    role: Literal['questions', 'answer_key']
    filename: str | None = None
    state: Literal['queued', 'running', 'succeeded', 'partial', 'failed', 'interrupted']
    processed_units: int
    total_units: int | None
    imported_count: int
    answer_entry_count: int = 0
    inline_answer_count: int = 0
    issue_count: int
    error_code: str | None


class RetryImport(BaseModel):
    request_id: str = Field(min_length=1, max_length=128)


class SourceBlockPage(BaseModel):
    items: list[SourceBlock]
    total: int


class SourceDocumentSummary(BaseModel):
    image_discovery: dict = Field(default_factory=lambda: {'state': 'not_processed'})
    id: UUID
    filename: str
    role: Literal['questions', 'answer_key']
    kind: Literal['pdf', 'docx', 'md', 'txt']
    sha256: str
    size_bytes: int
    page_count: int | None


class MergeRow(BaseModel):
    entry_id: UUID
    status: Literal['matched', 'ambiguous', 'unmatched', 'conflict']
    candidate_question_ids: list[UUID]
    proposed_choice_id: UUID | None
    explanation: list[TextRun]
    conflicts: list[str]
    source_number: str | None = None
    proposed_answer_label: str | None = None
    question_preview: str | None = None


class MergePreview(BaseModel):
    id: UUID
    bank_revision: int
    rows: list[MergeRow]


class MergeResolution(BaseModel):
    entry_id: UUID
    question_id: UUID | None = None
    action: Literal['apply', 'skip']
    replace_answer: bool = False
    replace_explanation: bool = False


class MergeResult(BaseModel):
    operation_id: UUID
    revision: int


class MergeOperationSummary(BaseModel):
    id: UUID
    created_at: datetime
    changed_count: int
    undone_at: datetime | None = None


class UndoFieldDiff(BaseModel):
    question_id: UUID
    field: Literal['correct_choice_id', 'explanation']
    before: Any
    after: Any
    current: Any
    conflict: bool
    question_label: str | None = None
    before_label: str | None = None
    after_label: str | None = None
    current_label: str | None = None


class UndoPreview(BaseModel):
    operation_id: UUID
    bank_revision: int
    items: list[UndoFieldDiff]


class UndoResolution(BaseModel):
    question_id: UUID
    field: Literal['correct_choice_id', 'explanation']
    action: Literal['keep_current', 'restore_before']


class MergePreviewRequest(BaseModel):
    import_id: UUID
    scope_chapter_id: UUID | None = None


class MergeRequest(BaseModel):
    preview_id: UUID
    bank_revision: int = Field(ge=1)
    resolutions: list[MergeResolution]


class UndoPreviewRequest(BaseModel):
    bank_revision: int = Field(ge=1)


class UndoRequest(UndoPreviewRequest):
    resolutions: list[UndoResolution]


class UndoResult(BaseModel):
    revision: int
