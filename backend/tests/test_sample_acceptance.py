import os
import time
from pathlib import Path
from uuid import UUID

import pytest

from test_uploads import upload, uploads  # noqa: F401


@pytest.mark.sample
def test_sample_acceptance(uploads):
    from app.imports.worker import run_job

    raw_path = os.environ.get('SAMPLE_PDF')
    assert raw_path, 'SAMPLE_PDF environment variable must be set'
    sample_path = Path(raw_path)
    assert sample_path.is_file(), f'SAMPLE_PDF does not point to an existing file: {sample_path}'

    started = time.monotonic()
    response = upload(uploads, data=sample_path.read_bytes(), name=sample_path.name)
    assert response.status_code == 202
    job = response.json()

    result = run_job(UUID(job['id']))
    elapsed = time.monotonic() - started

    assert result.state == 'succeeded', f'Expected succeeded, got {result.state}: {result.error_code} {result.error_message}'
    assert elapsed <= 600, f'Sample import exceeded 600s budget: {elapsed:.1f}s'

    bank_response = uploads.get(f"/api/v1/banks/{job['bank_id']}")
    assert bank_response.status_code == 200
    bank = bank_response.json()
    assert len(bank['sources']) == 1
    assert bank['sources'][0]['page_count'] == 215
    assert result.total_units == 215
    assert result.processed_units == 215
    assert result.imported_count > 0
    assert bank['question_count'] == result.imported_count

    expected_titles = ['CHƯƠNG NHẬP MÔN: ĐỐI TƯỢNG, CHỨC NĂNG, NHIỆM VỤ, NỘI DUNG VÀ PHƯƠNG PHÁP NGHIÊN CỨU, HỌC TẬP '
     'LỊCH SỬ ĐẢNG CỘNG SẢN VIỆT NAM (50 câu)',
     'Chương 1: ĐẢNG CỘNG SẢN VIỆT NAM RA ĐỜI VÀ LÃNH ĐẠO ĐẤU TRANH  GIÀNH CHÍNH QUYỀN (1930 - 1945) '
     '(232 câu)',
     'Chương 2: ĐẢNG LÃNH ĐẠO HAI CUỘC KHÁNG CHIẾN CHỐNG NGOẠI XÂM, HOÀN THÀNH GIẢI PHÓNG DÂN TỘC, '
     'THỐNG NHẤT ĐẤT NƯỚC (1945 - 1975) (387 câu)',
     'Chương 3: ĐẢNG LÃNH ĐẠO CẢ NƯỚC QUÁ ĐỘ LÊN CHỦ NGHĨA XÃ HỘI VÀ TIẾN HÀNH CÔNG CUỘC ĐỔI MỚI (TỪ '
     'NĂM 1975 ĐẾN NAY) (511 câu)']
    assert [c["title"] for c in bank["chapters"]] == expected_titles
    chapter_counts = []
    for chapter in bank["chapters"]:
        page = uploads.get(f"/api/v1/banks/{bank['id']}/questions", params={"chapter_id": chapter["id"], "limit": 1}).json()
        chapter_counts.append(page["total"])
        assert page["total"] > 0
    assert chapter_counts == [50, 232, 387, 505]
