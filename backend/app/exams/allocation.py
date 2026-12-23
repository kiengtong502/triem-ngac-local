import math
import re
from fractions import Fraction

from app.imports.schemas import QuestionDraft
from app.library.service import fail
from .schemas import ChapterAllocationRule, ResolvedChapterAllocation


def resolve_chapter_allocations(total_questions: int, rules: list[ChapterAllocationRule]) -> list[ResolvedChapterAllocation]:
    def invalid():
        fail(422, 'invalid_allocation', 'Phân bổ phải có tổng số câu đúng hoặc tổng tỷ lệ bằng 100%.')
    if total_questions < 1 or not rules or len({r.chapter_id for r in rules}) != len(rules):
        invalid()
    if all(r.count is not None and r.percentage is None for r in rules):
        counts = [r.count for r in rules]
        if any(c < 0 for c in counts) or sum(counts) != total_questions:
            invalid()
    elif all(r.percentage is not None and r.count is None for r in rules):
        percentages = [r.percentage for r in rules]
        if any(not math.isfinite(p) or p < 0 for p in percentages) or abs(sum(percentages) - 100) > 1e-6:
            invalid()
        # Normalize the accepted rounding tolerance so counts always sum exactly.
        percentages = [Fraction(str(p)) for p in percentages]
        exact = [total_questions * p / sum(percentages) for p in percentages]
        counts = [math.floor(x) for x in exact]
        order = sorted(range(len(rules)), key=lambda i: (-(exact[i] - counts[i]), i))
        for i in order[:total_questions - sum(counts)]:
            counts[i] += 1
    else:
        invalid()
    return [ResolvedChapterAllocation(chapter_id=r.chapter_id, count=c, percentage=r.percentage)
            for r, c in zip(rules, counts)]


_LABEL = r'(?<![\w./])[A-D](?!\w)'
_ANSWER = r'(?i:đáp án|phương án|câu trả lời)'
_REFERENCE = re.compile(r'\b(?i:chọn|đáp án|phương án|câu trả lời|loại)'
                        r'(?:\s*[:–-]\s*|\s+)(?i:(?:(?:đúng|sai)\s+)?(?:là\s+)?)' + _LABEL)
_LABEL_LIST = re.compile(_LABEL + r'\s*(?i:,\s*(?:và\s+)?|và\s+|hoặc\s+|/\s*)'
                         r'(?i:(?:câu|ý)\s+)?' + _LABEL)
# Bare assertions need a sentence boundary: "Hạng A đúng tiêu chuẩn" is ordinary prose.
_LABEL_ASSERTION = re.compile(r'(?:^|[.!?;:\n])\s*' + _LABEL + r'\s+(?i:đúng|sai|đều đúng|đều sai)\b')
_ANSWER_ASSERTION = re.compile(_LABEL + r'\s+(?i:là)\s+' + _ANSWER + r'\s+(?i:đúng|sai)\b')


def detect_shuffle_lock(question: QuestionDraft) -> str | None:
    def refers(runs):
        text = ''.join(run.text for run in runs)
        text = re.sub(r'\bC\.\s*Mác\b', ' ', text, flags=re.IGNORECASE)
        return (_REFERENCE.search(text) or _LABEL_LIST.search(text)
                or _LABEL_ASSERTION.search(text) or _ANSWER_ASSERTION.search(text))
    if any(refers(choice.content) for choice in question.choices):
        return 'Lựa chọn tham chiếu chữ cái A/B/C/D'
    if refers(question.explanation):
        return 'Giải thích tham chiếu chữ cái đáp án A/B/C/D'
    return None
