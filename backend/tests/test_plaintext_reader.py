from uuid import uuid4

import pytest

from app.imports.readers.plaintext import read_plaintext


def test_markdown_answer_and_plain_text(tmp_path):
    path = tmp_path / 'sample.md'
    path.write_text('Câu 1. Chọn đúng?\n\nA. Sai\nB. **Đúng**\n\nĐáp án: B\n\nĐáp án\n1. B', encoding='utf-8')
    doc = read_plaintext(path, uuid4(), 'md')
    from app.imports.parser import parse_document
    from app.imports.answers import resolve_inline_answers
    parsed = resolve_inline_answers(parse_document(doc))
    assert len(parsed.questions) == 1
    assert parsed.questions[0].correct_choice_id == parsed.questions[0].choices[1].id
    assert [(a.source_number, a.choice_label) for a in parsed.answer_entries] == [('1', 'B')]
    assert any(r.bold and r.text == 'Đúng' for b in doc.blocks for r in b.runs)


def test_txt_answers_and_multiblock_explanation_end_to_end(tmp_path):
    from app.imports.parser import parse_document
    from app.imports.answers import resolve_inline_answers
    path = tmp_path / 'answers.txt'
    path.write_text('Câu 1. Inline answer?\nA. Sai\nB. Đúng\nĐáp án: B\nGiải thích: First paragraph.\n\nSecond paragraph.\n\nCâu 2. Separate answer?\nA. Đúng\nB. Sai\n\nĐáp án\n\n1. B\n2. A', encoding='utf-8')
    extracted = read_plaintext(path, uuid4(), 'txt')
    assert all(not (r.bold or r.underline or r.color or r.highlight)
               for block in extracted.blocks for r in block.runs)
    parsed = resolve_inline_answers(parse_document(extracted))
    assert len(parsed.questions) == 2
    assert parsed.questions[0].choices[1].id == parsed.questions[0].correct_choice_id
    assert 'First paragraph.\nSecond paragraph.' in ''.join(r.text for r in parsed.questions[0].explanation)
    assert [(a.source_number, a.choice_label) for a in parsed.answer_entries] == [('1', 'B'), ('2', 'A')]


def test_utf8_bom_and_crlf(tmp_path):
    path = tmp_path / 'sample.txt'
    path.write_bytes('Câu 1. Đâu là đáp án đúng?\r\n\r\nA. Sai\r\nB. Đúng\r\nĐáp án: B'.encode('utf-8-sig'))
    result = read_plaintext(path, uuid4(), 'txt')
    assert result.blocks[0].runs[0].text == 'Câu 1. Đâu là đáp án đúng?'
    assert all(b.runs and ''.join(r.text for r in b.runs).strip() for b in result.blocks)


def test_non_utf8_rejected(tmp_path):
    path = tmp_path / 'bad.txt'
    path.write_bytes(b'\xff')
    with pytest.raises(ValueError, match='UTF-8'):
        read_plaintext(path, uuid4(), 'txt')


def test_raw_html_is_plain_text(tmp_path):
    path = tmp_path / 'raw.md'
    path.write_text('<script>alert(1)</script>', encoding='utf-8')
    result = read_plaintext(path, uuid4(), 'md')
    assert '<script>alert(1)</script>' in ''.join(r.text for b in result.blocks for r in b.runs)


def test_markdown_italic_and_bold_italic(tmp_path):
    path = tmp_path / 'italic.md'
    path.write_text('Tác phẩm *Lời kêu gọi* và _Bình Ngô_ cùng **đậm** và ***đậm nghiêng***.', encoding='utf-8')
    result = read_plaintext(path, uuid4(), 'md')
    runs = result.blocks[0].runs
    assert [(r.text, r.bold, r.italic) for r in runs] == [
        ('Tác phẩm ', False, False),
        ('Lời kêu gọi', False, True),
        (' và ', False, False),
        ('Bình Ngô', False, True),
        (' cùng ', False, False),
        ('đậm', True, False),
        (' và ', False, False),
        ('đậm nghiêng', True, True),
        ('.', False, False),
    ]
