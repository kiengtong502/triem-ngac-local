"""Resolve only explicit or distinguishing visual evidence within a question."""
import re
from uuid import UUID

from app.imports.parser import choice_label, slice_runs
from app.imports.schemas import ChoiceDraft, Issue, ParsedDocument


EXPLICIT = re.compile(r'Đáp án(?:\s+đúng)?\s*(?:[:：]|là)\s*\(?([A-Z])\b\)?[.:：]?', re.I)
_GENERATED_ISSUES = {'missing_answer', 'answer_conflict'}


def _is_neutral_dark(color: str | None) -> bool:
    if not color or len(color) != 7 or not color.startswith('#'):
        return True
    try:
        r, g, b = int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)
    except ValueError:
        return True
    return max(r, g, b) <= 64 and (max(r, g, b) - min(r, g, b)) <= 24


def resolve_inline_answers(parsed: ParsedDocument) -> ParsedDocument:
    result = parsed.model_copy(deep=True)
    for question in result.questions:
        question.correct_choice_id = None
        question.issues = [i for i in question.issues if i.code not in _GENERATED_ISSUES]
        # Explicit markers have already been removed on a repeated resolution.
        evidence = [e for e in question.answer_evidence if e.code == 'explicit_answer']
        choices_by_label: dict[str, list[ChoiceDraft]] = {}
        label_by_choice_id: dict[UUID, str] = {}
        for index, choice in enumerate(question.choices):
            label = choice_label(''.join(r.text for r in choice.content)) or chr(ord('A') + index)
            choices_by_label.setdefault(label, []).append(choice)
            label_by_choice_id[choice.id] = label
        fields = [(question, 'stem', question.source_refs), (question, 'explanation', question.source_refs)]
        fields.extend((c, 'content', c.source_refs) for c in question.choices)
        for owner, field, sources in fields:
            runs = getattr(owner, field)
            text = ''.join(r.text for r in runs)
            matches = list(EXPLICIT.finditer(text))
            for match in matches:
                evidence.append(Issue(code='explicit_answer', message=f'Đáp án: {match.group(1).upper()}',
                                      question_id=question.id, source_refs=sources))
            for match in reversed(matches):
                runs = slice_runs(runs, 0, match.start()) + slice_runs(runs, match.end())
            if matches:
                remaining = ''.join(r.text for r in runs)
                runs = slice_runs(runs, len(remaining) - len(remaining.lstrip()), len(remaining.rstrip()))
            setattr(owner, field, runs)
        candidates = set()
        invalid_explicit = False
        for item in evidence:
            match = EXPLICIT.search(item.message)
            choices = choices_by_label.get(match.group(1).upper(), []) if match else []
            if len(choices) == 1:
                candidates.add(choices[0].id)
            else:
                invalid_explicit = True
        # Compare each signal across the whole group. Uniform styling says nothing.
        signals = [set(), set(), set()]
        for choice in question.choices:
            for run in choice.content:
                if not any(ch.isalnum() for ch in run.text):
                    continue
                if run.bold and run.underline:
                    signals[0].add(choice.id)
        for signal, field, default in zip(signals[1:], ('color', 'highlight'), ('#000000', '#FFFFFF'), strict=True):
            def _norm(value: str | None) -> str:
                normalized = (value or default).upper()
                if field == 'color' and _is_neutral_dark(normalized):
                    return default
                return normalized
            colors_by_choice = {c.id: {_norm(getattr(r, field)) for r in c.content if any(ch.isalnum() for ch in r.text)}
                                for c in question.choices}
            # Ignore the common baseline; retain all minority marks to expose conflicts.
            colors = set().union(*colors_by_choice.values())
            counts = {color: sum(color in values for values in colors_by_choice.values()) for color in colors}
            baseline = {color for color, count in counts.items() if count == len(question.choices)}
            if not baseline and len(counts) > 1 and default not in colors:
                most = max(counts.values())
                common = [color for color, count in counts.items() if count == most]
                if len(common) == 1 and most == len(question.choices) - 1:
                    baseline.update(common)
            baseline.update((default, '#FFFFFF'))
            signal.update(cid for cid, values in colors_by_choice.items() if values - baseline)
        for signal, code in zip(signals, ('bold_underline_answer', 'color_answer', 'highlight_answer'), strict=True):
            if len(signal) == len(question.choices):
                continue
            for choice in question.choices:
                if choice.id in signal:
                    evidence.append(Issue(code=code, message=f'Lựa chọn {label_by_choice_id[choice.id]} có bằng chứng định dạng.',
                                          question_id=question.id, source_refs=choice.source_refs or question.source_refs))
                    candidates.add(choice.id)
        question.answer_evidence = evidence
        if len(candidates) > 1 or invalid_explicit:
            question.issues.append(Issue(code='answer_conflict', message='Bằng chứng đáp án mâu thuẫn hoặc trỏ tới lựa chọn không tồn tại.',
                                         question_id=question.id, source_refs=question.source_refs))
        elif len(candidates) == 1:
            question.correct_choice_id = next(iter(candidates))
        else:
            question.issues.append(Issue(code='missing_answer', message='Không có bằng chứng đáp án phân biệt được.',
                                         question_id=question.id, source_refs=question.source_refs))
    return result
