from io import BytesIO
from uuid import UUID

from PIL import Image
from reportlab.pdfgen.canvas import Canvas

from test_uploads import upload, uploads


def test_source_route_bounds(uploads, session, monkeypatch):
    from app.imports.models import ImportJob, SourceDocument
    from app.imports.worker import run_job
    buf = BytesIO()
    c = Canvas(buf)
    c.drawString(30, 750, 'Unclassified first')
    c.drawString(30, 720, 'Unclassified second')
    c.save()
    job = upload(uploads, data=buf.getvalue(), name='source.pdf').json()
    assert run_job(UUID(job['id'])).state == 'succeeded'
    session.expire_all()
    document_id = session.get(ImportJob, UUID(job['id'])).document_id
    url = f'/api/v1/sources/{document_id}'
    for page in (0, 2, 999):
        assert uploads.get(url + f'/pages/{page}.png').status_code == 404
    response = uploads.get(url + '/pages/1.png')
    assert response.status_code == 200
    assert response.headers['content-type'] == 'image/png'
    image = Image.open(BytesIO(response.content))
    assert image.format == 'PNG' and max(image.size) <= 1600
    blocks = uploads.get(url + '/blocks?offset=1&limit=1').json()
    assert blocks['total'] == 2 and len(blocks['items']) == 1
    unclassified = uploads.get(f"/api/v1/banks/{job['bank_id']}/unclassified?offset=1&limit=1").json()
    assert unclassified == blocks
    assert uploads.get(url + '/blocks?limit=101').status_code == 422
    source = session.get(SourceDocument, document_id)
    source.storage_relpath = '../outside.pdf'
    session.commit()
    assert uploads.get(url + '/pages/1.png').status_code == 404


def test_pdf_page_limit_and_non_pdf(uploads, monkeypatch):
    from app.config import get_settings
    monkeypatch.setenv('MAX_PDF_PAGES', '1')
    get_settings.cache_clear()
    buf = BytesIO()
    c = Canvas(buf)
    c.drawString(30, 750, 'one')
    c.showPage()
    c.drawString(30, 750, 'two')
    c.save()
    assert upload(uploads, data=buf.getvalue(), name='too-many.pdf').status_code == 422
    assert uploads.get('/api/v1/banks').json() == []
    job = upload(uploads).json()
    source = uploads.get('/api/v1/banks/' + job['bank_id']).json()['sources'][0]
    assert uploads.get(f"/api/v1/sources/{source['id']}/pages/1.png").status_code == 404


def test_png_openapi_declares_binary_response(uploads):
    schema = uploads.get('/openapi.json').json()
    content = schema['paths']['/api/v1/sources/{id}/pages/{page}.png']['get']['responses']['200']['content']
    assert set(content) == {'image/png'}
    assert content['image/png']['schema'] == {'type': 'string', 'format': 'binary'}
