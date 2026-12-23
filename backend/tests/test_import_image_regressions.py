from pathlib import Path
from uuid import UUID
import json

import pytest

from app.imports.readers.docx import read_docx
from app.imports.readers.pdf import read_pdf
from app.imports.parser import parse_document
from app.imports.answers import resolve_inline_answers
from app.imports.images.docx import extract_docx_images
from app.imports.images.pdf import extract_pdf_images, exclude_figure_text
from app.imports.images.types import ImageLimits

NAMESPACE = UUID('f30c5de0-f3e1-478c-a174-93f5a945f471')
CASES = json.loads((Path(__file__).parent / 'fixtures/import_image_cases.json').read_text())


def test_synthetic_image_manifests_match_occurrences_and_choices(tmp_path):
    from tests.fixtures.generate_import_images import generate_import_images
    generate_import_images(tmp_path)
    manifest = json.loads((tmp_path / 'image-manifest.json').read_text())
    assert manifest == CASES['image_sources']
    for kind, reader, extractor in [('docx', read_docx, extract_docx_images), ('pdf', read_pdf, extract_pdf_images)]:
        path = tmp_path / f'image-questions.{kind}'
        doc = reader(path, NAMESPACE)
        images = extractor(path, doc, ImageLimits())
        parsed = parse_document(exclude_figure_text(doc, images) if kind == 'pdf' else doc)
        assert len(parsed.questions) == manifest[kind]['questions']
        assert all(len(q.choices) == manifest[kind]['choices_per_question'] for q in parsed.questions)
        expected = manifest[kind].get('occurrences', manifest[kind].get('raster_occurrences', 0) + manifest[kind].get('vector_regions', 0))
        assert len(images.occurrences) == expected and images.complete


@pytest.mark.parametrize('kind', ['docx', 'pdf'])
def test_no_image_suite_keeps_73_questions_and_answer_modes(tmp_path, kind):
    from tests.fixtures.generate_import_images import generate_no_image_suite
    manifest = generate_no_image_suite(tmp_path)
    assert [m['questions'] for m in manifest] == CASES['no_image_question_counts']
    assert [m['key_entries'] for m in manifest] == CASES['no_image_key_counts']
    reader, extractor = (read_docx, extract_docx_images) if kind == 'docx' else (read_pdf, extract_pdf_images)
    question_count, question_sources = 0, 0
    for item in manifest:
        path = tmp_path / f"{item['name']}.{kind}"
        doc = reader(path, NAMESPACE)
        images = extractor(path, doc, ImageLimits())
        parsed = resolve_inline_answers(parse_document(doc))
        assert len(parsed.questions) == item['questions'], item['name']
        assert len(parsed.answer_entries) == item['key_entries'], item['name']
        assert images.complete and images.occurrences == [], item['name']
        assert [len(q.choices) for q in parsed.questions] == item['choice_counts'], item['name']
        assert all(all('Option' in ''.join(r.text for r in c.content) for c in q.choices) for q in parsed.questions)
        if item['name'] == '10_combined':
            assert len(parsed.chapters) == 5 and len(parsed.answer_entries) == 13
        if item['name'] == '08B_keys':
            assert parsed.questions == []
        question_count += len(parsed.questions)
        question_sources += bool(parsed.questions)
    assert question_count == 73 and question_sources == 10 and len(manifest) == 11
