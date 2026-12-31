"""Construct a presentation-only DTO; never copy source issues or answer metadata."""
from app.imports.answers import _is_neutral_dark
from app.imports.schemas import QuestionDraft, TextRun
from .schemas import CleanChoice, CleanIssue, CleanQuestion


def _has_highlight(highlight: str | None) -> bool:
    if not highlight:
        return False
    normalized = highlight.strip().upper()
    return bool(normalized) and normalized != '#FFFFFF'


def _is_marked_run(run: TextRun) -> bool:
    color = run.color.strip() if run.color else None
    return run.bold or run.underline or not _is_neutral_dark(color) or _has_highlight(run.highlight)


def build_clean_preview(question: QuestionDraft) -> CleanQuestion:
    choices = []
    needs_review = False
    format_evidence = any(issue.code in {'bold_underline_answer', 'bold_answer', 'color_answer', 'highlight_answer'}
                          for issue in question.answer_evidence)
    for choice in question.choices:
        decision = question.choice_format_decisions.get(str(choice.id))
        marked = any(_is_marked_run(run) for run in choice.content if any(ch.isalnum() for ch in run.text))
        known_answer_mark = format_evidence and choice.id == question.correct_choice_id
        if marked and decision is None and not known_answer_mark:
            needs_review = True
        content = [run.model_copy(deep=True) if decision == 'keep_semantic' else TextRun(text=run.text, italic=run.italic)
                   for run in choice.content]
        choices.append(CleanChoice(id=choice.id, content=content, images=[r.model_copy(deep=True) for r in choice.images]))
    issues = [CleanIssue(code='format_review', message='Choice formatting needs confirmation.')] if needs_review else []
    return CleanQuestion(id=question.id, stem_images=[r.model_copy(deep=True) for r in question.stem_images], stem=[run.model_copy(deep=True) for run in question.stem],
                         choices=choices, issues=issues)
