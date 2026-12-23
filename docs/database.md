# Cơ sở dữ liệu và Sơ đồ ERD

Tài liệu này mô tả cấu trúc cơ sở dữ liệu PostgreSQL 16 của **Triếm Ngặc**, phản ánh chính xác các SQLAlchemy model trong `backend/app/*/models.py` và chuỗi migration Alembic từ `0001_library` đến `0014_bank_created_at`. Hệ thống gồm **19 bảng** chia thành 5 nhóm logic.

## 1. Sơ đồ quan hệ thực thể (ERD)

Các đường nối trong sơ đồ Mermaid dưới đây chỉ biểu diễn **khóa ngoại (Foreign Key) được khai báo thật trong schema**. Các tham chiếu logic không dùng FK được ghi rõ ở mục 3.

```mermaid
erDiagram
    users ||--o{ user_sessions : owns
    users ||--o{ banks : owns
    users ||--o{ exams : owns
    users o|--o{ attempts : takes

    banks ||--o{ chapters : contains
    banks ||--o{ questions : contains
    banks ||--o{ image_assets : stores
    chapters ||--o{ questions : groups
    questions ||--o{ choices : offers

    banks ||--o{ source_documents : stores
    banks ||--o{ source_blocks : contains
    source_documents ||--o{ source_blocks : extracts
    source_documents ||--o{ import_image_candidates : discovers
    banks ||--o{ import_image_candidates : reviews
    image_assets o|--o{ import_image_candidates : renders
    banks ||--o{ import_image_operations : records
    banks ||--o{ import_jobs : queues
    source_documents ||--o{ import_jobs : processes
    banks ||--o{ answer_entries : stages
    import_jobs ||--o{ answer_entries : produces
    source_documents ||--o{ answer_entries : references
    banks ||--o{ merge_operations : records
    import_jobs ||--o{ merge_operations : applies
    chapters o|--o{ merge_operations : scopes

    banks ||--o{ exams : supplies
    chapters o|--o{ exams : scopes
    exams ||--o{ exam_versions : publishes
    exams ||--o{ exam_share_links : shares
    exams ||--o{ attempts : receives
    exam_versions ||--o{ attempts : snapshots
    exam_share_links o|--o{ attempts : attributes
    attempts ||--o{ attempt_items : contains

```

## 2. Chi tiết 19 bảng theo nhóm

| Nhóm          | Bảng                      | Mô tả và các cột / ràng buộc đáng chú ý                                                                                                                                                                                                                                                                                                                             |
| ------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Xác thực      | `users`                   | Lưu tài khoản (`email`, `display_name`, hash mật khẩu `scrypt`); là chủ sở hữu của `banks`/`exams` và người làm bài đã đăng nhập.                                                                                                                                                                                                                                   |
| Xác thực      | `user_sessions`           | Lưu phiên đăng nhập (hash SHA-256 của token, thời hạn hết hiệu lực, thời điểm thu hồi); FK `user_id -> users.id` (`ON DELETE CASCADE`).                                                                                                                                                                                                                             |
| Thư viện      | `banks`                   | Kho câu hỏi thuộc chủ sở hữu (`owner_id -> users.id`), có `title`, `revision` và `created_at` (`TIMESTAMPTZ`, mặc định `now()`).                                                                                                                                                                                                                                    |
| Thư viện      | `chapters`                | Chương thuộc kho (`bank_id -> banks.id` cascade), có `title`, `order` và `revision`.                                                                                                                                                                                                                                                                                |
| Thư viện      | `questions`               | Câu hỏi thuộc kho và chương (`bank_id` cascade, `chapter_id`); lưu `order`, `source_number`, `revision`, các cột JSONB (`stem`, `stem_images`, `explanation`, `source_refs`, `answer_evidence`, `issues`, `choice_format_decisions`) và `correct_choice_id` (tham chiếu logic, không FK).                                                                           |
| Thư viện      | `choices`                 | Lựa chọn thuộc câu hỏi (`question_id -> questions.id` cascade); lưu `order`, `revision` và các cột JSONB (`content`, `images`, `source_refs`).                                                                                                                                                                                                                      |
| Thư viện      | `image_assets`            | Tài sản ảnh chuẩn hóa thuộc kho (`bank_id -> banks.id` cascade); lưu `storage_relpath` (unique), `media_type`, `width`, `height`, `size_bytes`, `sha256` và `created_at`.                                                                                                                                                                                           |
| Nhập liệu     | `source_documents`        | Metadata tệp tải lên thuộc kho (`bank_id -> banks.id` cascade): vai trò (`questions`/`answer_key`), định dạng, `sha256`, đường dẫn lưu tương đối và trạng thái/độ phủ quét ảnh.                                                                                                                                                                                     |
| Nhập liệu     | `source_blocks`           | Các khối văn bản trích xuất từ tài liệu nguồn (`bank_id`, `source_document_id` đều cascade); lưu thứ tự, loại khối, runs định dạng, tham chiếu nguồn, ô bảng và trạng thái chưa phân loại.                                                                                                                                                                          |
| Nhập liệu     | `import_jobs`             | Hàng đợi tác vụ nhập tài liệu/khóa đáp án (`bank_id`, `source_document_id` cascade); lưu trạng thái, tiến độ, lỗi, khóa chống lặp và `checkpoint` JSONB (gồm trạng thái tự ghép đáp án và trích ảnh).                                                                                                                                                               |
| Nhập liệu     | `import_image_candidates` | Các lần xuất hiện ảnh phát hiện từ tài liệu nguồn (`bank_id`, `source_document_id`, `image_asset_id` nullable đều cascade); lưu `source_key`, vị trí/gợi ý JSONB, trạng thái (`pending`/`applied`/`ignored`/`blocked`) và đích đã xác nhận.                                                                                                                         |
| Nhập liệu     | `import_image_operations` | Lưu idempotency cho thao tác gắn, bỏ qua hoặc cắt ảnh trên kho (`bank_id -> banks.id` cascade), gồm fingerprint payload và kết quả thực thi.                                                                                                                                                                                                                        |
| Nhập liệu     | `answer_entries`          | Các dòng đáp án trích xuất từ khóa đáp án riêng hoặc bảng đáp án cuối tài liệu (`bank_id`, `import_job_id`, `source_document_id` cascade); lưu gợi ý chương, số câu, nhãn đáp án, lời giải và tham chiếu nguồn.                                                                                                                                                     |
| Nhập liệu     | `merge_operations`        | Lưu bản xem trước, quyết định xử lý xung đột, thay đổi đã áp dụng và trạng thái hoàn tác khi ghép khóa đáp án (`bank_id`, `import_job_id` cascade; `chapter_id` `SET NULL`).                                                                                                                                                                                        |
| Đề và chia sẻ | `exams`                   | Đề thi thuộc kho và chủ sở hữu (`owner_id`, `bank_id` cascade, `chapter_id` `SET NULL`); lưu phạm vi, `draw_mode` (CHECK chỉ cho phép `fixed`, `per_attempt`, `non_repeating`), `settings` JSONB (gồm `repeat_wrong_in_round`, chế độ luyện tập/kiểm tra, thời lượng, giới hạn lượt, cài đặt hiển thị), trạng thái và chế độ truy cập chia sẻ.                      |
| Đề và chia sẻ | `exam_versions`           | Phiên bản đề đã công bố bất biến (`exam_id -> exams.id` cascade, duy nhất theo cặp đề và số phiên bản); lưu `selection_rules`, `settings` và `question_pool_snapshot` JSONB (gồm `clean_stem_images` và ảnh trong `clean_choices`).                                                                                                                                 |
| Đề và chia sẻ | `exam_share_links`        | Token chia sẻ của đề (`exam_id -> exams.id` cascade), trạng thái bật/tắt và thời điểm thu hồi; chỉ mục duy nhất có điều kiện đảm bảo mỗi đề chỉ có tối đa một liên kết chưa thu hồi.                                                                                                                                                                                |
| Lượt làm      | `attempts`                | Phiên làm bài gắn với `exam_id` và `exam_version_id` (cascade), `user_id` (nullable), `exam_share_link_id` (nullable, `SET NULL`), tên hiển thị, `taker_browser_id` và `draw_round` (nullable hoặc `>= 1`). Có hai chỉ mục phục vụ tiến độ không lặp theo danh tính: `(exam_version_id, user_id, draw_round)` và `(exam_version_id, taker_browser_id, draw_round)`. |
| Lượt làm      | `attempt_items`           | Ảnh chụp từng câu hỏi trong một lượt làm (`attempt_id -> attempts.id` cascade); lưu nội dung, `stem_images` JSONB, danh sách lựa chọn đã chụp theo thứ tự hiển thị (kèm `images`), `question_id`, `correct_choice_id`, `selected_choice_id` và kết quả chấm (`is_correct`).                                                                                         |

## 3. Ghi chú về khóa, JSONB và tính toàn vẹn dữ liệu

- **Tham chiếu logic không khai báo FK:**
  - `questions.correct_choice_id` trỏ tới UUID lựa chọn đúng ở tầng ứng dụng, không dùng FK để tránh vòng phụ thuộc khi cập nhật câu và lựa chọn trong cùng transaction.

  - `attempt_items.question_id`, `correct_choice_id` và `selected_choice_id` là bản sao định danh trong snapshot, không gắn FK về `questions`/`choices` để bảo toàn hoàn toàn lịch sử làm bài khi kho câu hỏi bị sửa hoặc xóa.

  - Mỗi phần tử ảnh trong `questions.stem_images`, `choices.images`, `attempt_items.stem_images` và trong `exam_versions.question_pool_snapshot` có dạng `{asset_id, alt}` theo đúng thứ tự hiển thị; ứng dụng kiểm tra đồng nhất cùng kho theo lô. Snapshot cũ thiếu trường này được đọc mặc định là `[]`.

- **Ràng buộc cùng kho:** `source_blocks` và `questions` giữ FK trực tiếp tới cả `banks` lẫn bảng cha (`source_documents` / `chapters`) để tối ưu truy vấn; tính đồng nhất `bank_id` giữa các bản ghi được đảm bảo ở tầng dịch vụ.

- **Sử dụng JSONB:** Nội dung định dạng (text runs), tham chiếu nguồn, bằng chứng đáp án, cảnh báo, cấu hình đề thi (`exams.settings`), quy tắc chọn câu, snapshot đề/lượt làm và `checkpoint` của worker đều lưu bằng JSONB để giữ schema gọn và linh hoạt.

## 4. Lịch sử migration Alembic (`0001`–`0014`)

| Revision | Tên tệp                           | Thay đổi chính                                                                                                         |
| -------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `0001`   | `0001_library.py`                 | Tạo các bảng nền tảng của thư viện (`banks`, `chapters`, `questions`, `choices`, `source_documents`, `source_blocks`). |
| `0002`   | `0002_import_jobs.py`             | Bổ sung hàng đợi `import_jobs` và bảng trung gian `answer_entries`.                                                    |
| `0003`   | `0003_merge_operations.py`        | Bổ sung `merge_operations` cho ghép khóa đáp án và hoàn tác.                                                           |
| `0004`   | `0004_choice_format_decisions.py` | Thêm cột quyết định định dạng lựa chọn `choice_format_decisions` trên `questions`.                                     |
| `0005`   | `0005_question_order.py`          | Chuẩn hóa cột thứ tự `order` cho câu hỏi trong chương.                                                                 |
| `0006`   | `0006_exams.py`                   | Tạo `exams` và `exam_versions`.                                                                                        |
| `0007`   | `0007_attempts.py`                | Tạo `attempts` và `attempt_items`.                                                                                     |
| `0008`   | `0008_auth.py`                    | Tạo `users` và `user_sessions`.                                                                                        |
| `0009`   | `0009_ownership.py`               | Gắn quyền sở hữu (`owner_id` / `user_id`) cho kho, đề và lượt làm.                                                     |
| `0010`   | `0010_share_links.py`             | Tạo `exam_share_links` và liên kết vào `attempts`.                                                                     |
| `0011`   | `0011_non_repeating_draw.py`      | Bổ sung chế độ `non_repeating`, cột `attempts.draw_round` và hai index tiến độ vòng ôn.                                |
| `0012`   | `0012_question_images.py`         | Tạo `image_assets` và các cột JSONB lưu tham chiếu ảnh (`stem_images`, `images`).                                      |
| `0013`   | `0013_import_image_candidates.py` | Tạo `import_image_candidates`, `import_image_operations` và metadata quét ảnh trên `source_documents`.                 |
| `0014`   | `0014_bank_created_at.py`         | Bổ sung cột `created_at` (`TIMESTAMPTZ`, mặc định `now()`) cho bảng `banks`.                                           |
