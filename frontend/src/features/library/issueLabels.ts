const QUESTION_ISSUE_LABELS: Record<string, { label: string; detail: string }> = {
  missing_answer: {
    label: 'Chưa có đáp án',
    detail: 'Câu hỏi chưa chọn đáp án đúng.',
  },
  format_review: {
    label: 'Cần kiểm tra định dạng',
    detail: 'Định dạng lựa chọn cần xác nhận.',
  },
  choice_count_warning: {
    label: 'Cảnh báo số lựa chọn',
    detail: 'Số lượng lựa chọn chưa chuẩn.',
  },
  answer_conflict: {
    label: 'Đáp án xung đột',
    detail: 'Bằng chứng đáp án mâu thuẫn.',
  },
  invalid_answer: {
    label: 'Đáp án không hợp lệ',
    detail: 'Đáp án đúng không thuộc các lựa chọn của câu hỏi.',
  },
  unconfirmed_format_review: {
    label: 'Cần xác nhận định dạng',
    detail: 'Câu hỏi còn định dạng cần xác nhận.',
  },
  empty_stem: {
    label: 'Thiếu đề bài',
    detail: 'Câu hỏi chưa có nội dung.',
  },
  insufficient_choices: {
    label: 'Thiếu lựa chọn',
    detail: 'Câu hỏi cần ít nhất hai lựa chọn.',
  },
  empty_choice: {
    label: 'Lựa chọn trống',
    detail: 'Câu hỏi có lựa chọn chưa có nội dung.',
  },
  unresolved_issue: {
    label: 'Còn lỗi cần xử lý',
    detail: 'Câu hỏi còn lỗi cần xử lý.',
  },
  choice_shuffle_locked: {
    label: 'Khóa đảo lựa chọn',
    detail: 'Giữ thứ tự lựa chọn của câu hỏi.',
  },
  insufficient_chapter_questions: {
    label: 'Không đủ câu hợp lệ',
    detail: 'Chương không đủ câu hợp lệ.',
  },
  empty_scope: {
    label: 'Phạm vi trống',
    detail: 'Phạm vi đề chưa có câu hỏi.',
  },
  invalid_chapter: {
    label: 'Chương không hợp lệ',
    detail: 'Chương không thuộc bộ câu hỏi.',
  },
  invalid_allocation: {
    label: 'Phân bổ không hợp lệ',
    detail: 'Phân bổ số câu hoặc tỷ lệ chưa đúng.',
  },
  docx_unsupported_equation: {
    label: 'Công thức chưa hỗ trợ',
    detail: 'DOCX có công thức toán chưa được hỗ trợ.',
  },
  docx_nested_image_table: {
    label: 'Hình trong bảng lồng',
    detail: 'Hình trong bảng lồng cần chọn vị trí thủ công.',
  },
  pdf_encrypted: {
    label: 'PDF có mật khẩu',
    detail: 'PDF được mã hóa, cần bản không mật khẩu.',
  },
  pdf_corrupted: {
    label: 'Không đọc được PDF',
    detail: 'Không đọc được tệp PDF.',
  },
  pdf_no_text_layer: {
    label: 'PDF thiếu lớp chữ',
    detail: 'PDF chưa có lớp chữ, cần OCR trước khi nhập.',
  },
  pdf_complex_math_suspected: {
    label: 'Nghi có công thức toán khó đọc',
    detail: 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.',
  },
  unclassified_block: {
    label: 'Khối chưa phân loại',
    detail: 'Nội dung chưa phân loại, cần kiểm tra.',
  },
};

const ENGLISH_ISSUE_MESSAGES: Record<string, string> = {
  'Question has no answer': 'Chưa có đáp án',
  'Choice formatting needs confirmation.': 'Định dạng lựa chọn cần xác nhận.',
  'Image discovery did not finish': 'Quá trình quét ảnh chưa hoàn tất.',
};

const IMPORT_ERROR_LABELS: Record<string, string> = {
  invalid_image: 'Ảnh không hợp lệ hoặc bị hỏng',
  image_too_large: 'Ảnh vượt quá dung lượng cho phép',
  image_pixel_limit: 'Ảnh vượt quá số điểm ảnh cho phép',
  image_total_bytes_limit: 'Tổng dung lượng ảnh vượt giới hạn',
  external_image: 'Ảnh liên kết ngoài, không thể lấy tự động',
  invalid_image_path: 'Đường dẫn ảnh trong tệp không hợp lệ',
  unreadable_image: 'Không đọc được ảnh',
  image_occurrence_limit: 'Số lượng ảnh vượt giới hạn mỗi tệp',
  pdf_vector_complexity_limit: 'Trang PDF có quá nhiều nét vẽ phức tạp',
  pdf_image_page_error: 'Không quét được ảnh trên trang PDF này',
  pdf_scan_requires_ocr: 'Trang PDF dạng ảnh scan, cần OCR trước khi nhập',
  pdf_region_contains_question_text: 'Vùng ảnh chứa chữ câu hỏi, cần cắt vùng thủ công',
  image_discovery_error: 'Quá trình quét ảnh gặp lỗi',
  job_timeout: 'Quá thời gian xử lý tệp',
  upload_lost: 'Không tìm thấy tệp đã tải lên',
  pdf_encrypted: 'PDF được mã hóa, cần bản không mật khẩu',
  pdf_corrupted: 'Không đọc được tệp PDF',
  pdf_no_text_layer: 'PDF chưa có lớp chữ, cần OCR trước khi nhập',
  pdf_complex_math_suspected: 'Nghi có công thức toán học khó đọc từ PDF — hãy kiểm tra hoặc cắt vùng ảnh.',
  docx_unsupported_equation: 'DOCX có công thức toán chưa được hỗ trợ',
  docx_nested_image_table: 'Hình trong bảng lồng cần chọn vị trí thủ công',
};

const BLOCK_KIND_LABELS: Record<string, string> = {
  paragraph: 'Đoạn văn',
  table_row: 'Hàng bảng',
  heading: 'Tiêu đề',
  list_item: 'Mục danh sách',
};

export function formatQuestionIssueBadge(issue: { code: string; message?: string | null }): string {
  const mapped = QUESTION_ISSUE_LABELS[issue.code];
  if (issue.code === 'missing_answer' || issue.message === 'Question has no answer') {
    return QUESTION_ISSUE_LABELS.missing_answer.label;
  }
  if (issue.code === 'format_review' || issue.message === 'Choice formatting needs confirmation.') {
    return QUESTION_ISSUE_LABELS.format_review.label;
  }
  if (issue.code === 'pdf_complex_math_suspected') {
    return QUESTION_ISSUE_LABELS.pdf_complex_math_suspected.label;
  }
  if (issue.message && !ENGLISH_ISSUE_MESSAGES[issue.message]) {
    return issue.message;
  }
  return mapped?.label ?? 'Cần kiểm tra lại';
}

export function formatQuestionIssueDetail(issue: { code: string; message?: string | null }): {
  label: string;
  detail: string;
} {
  const mapped = QUESTION_ISSUE_LABELS[issue.code];
  const translatedMessage = issue.message ? ENGLISH_ISSUE_MESSAGES[issue.message] ?? issue.message : undefined;
  return {
    label: mapped?.label ?? 'Cảnh báo',
    detail: translatedMessage ?? mapped?.detail ?? 'Cần kiểm tra lại nội dung.',
  };
}

export function formatValidationMessage(issue: { code: string; message?: string | null }): string {
  if (issue.message && ENGLISH_ISSUE_MESSAGES[issue.message]) {
    return ENGLISH_ISSUE_MESSAGES[issue.message];
  }
  if (issue.message) return issue.message;
  return QUESTION_ISSUE_LABELS[issue.code]?.detail ?? 'Cần kiểm tra lại câu hỏi.';
}

export function formatImportErrorCode(code: string, message?: string | null): {
  label: string;
  detail?: string;
} {
  const label = IMPORT_ERROR_LABELS[code] ?? 'Không xử lý được nội dung này';
  if (!message) return { label };
  const detail = ENGLISH_ISSUE_MESSAGES[message] ?? message;
  if (detail === label) return { label };
  return { label, detail };
}

export function formatBlockKind(kind: string): string {
  return BLOCK_KIND_LABELS[kind] ?? 'Khối';
}
