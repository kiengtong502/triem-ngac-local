# Kiến trúc hệ thống

Triếm Ngặc tách thành bốn thành phần chính: giao diện React SPA, máy chủ API FastAPI, tiến trình worker nhập tài liệu, và lớp lưu trữ gồm cơ sở dữ liệu (mặc định SQLite cục bộ, tương thích PostgreSQL 16) cùng thư mục tệp `DATA_DIR`. Phần nghiệp vụ và luồng màn hình xem thêm tại [Chức năng sản phẩm](features.md).

## 1. Sơ đồ tổng thể

![Kiến trúc tổng thể Triếm Ngặc](diagrams/overview.svg)

*Hệ thống chạy ngoại tuyến trên máy local (`127.0.0.1:8100`), tách tiến trình API phục vụ React SPA với Background Worker xử lý tài liệu; cả hai cùng đọc ghi SQLite (`data/triem_ngac.db`) và thư mục `DATA_DIR`.*

Khi chạy cục bộ bằng `start.bat`, hệ thống mở 2 tiến trình nền trên một cổng duy nhất `http://127.0.0.1:8100/`:

1. FastAPI + Uvicorn phục vụ đồng thời bản build tĩnh `frontend/dist/` (React SPA, Be Vietnam Pro, KaTeX) và các endpoint REST `/api/v1/*`.
2. Import Worker (`python -m app.imports.worker`) giữ `COORDINATOR_LOCK`, quét hàng đợi `import_jobs` trong cơ sở dữ liệu và tạo subprocess riêng cho từng tác vụ (`--job <id>`) để không chặn các request HTTP.

Lúc phát triển giao diện có hot-reload, Vite chạy thêm ở cổng `5173` và proxy `/api` sang FastAPI.

## 2. Frontend (`frontend/src/`)

Giao diện viết bằng React 19, TypeScript 5.9, Vite 8, React Router 8, KaTeX, Lucide React và CSS thuần (`tokens.css`, `styles.css`). Mã nguồn chia theo miền nghiệp vụ trong `src/features/` (`home`, `auth`, `library`, `imports`, `exams`, `sharing`, `attempts`, `analytics`).

Khung màn hình trong `src/components/AppShell.tsx` có 3 chế độ:

- `AppShell` (`mode="app"`) dùng cho trang chủ `/` và các màn quản lý, gồm thanh điều hướng trái có thể thu gọn trên desktop/tablet, thanh đáy trên màn hình nhỏ hơn `768px`, và thanh ngữ cảnh kèm breadcrumb.
- `CompactShell` / `StandaloneLayout` (`mode="compact"`) dùng cho `/login`, `/register`, `/s/:token` và `/attempts/:attemptId/result`, ẩn điều hướng chính và giữ phần đầu gọn.
- `FocusShell` / `FocusLayout` (`mode="focus"`) dùng cho màn làm bài `/attempts/:attemptId`, bỏ điều hướng chung để giữ lại thanh nhiệm vụ `#header-task` và dải thao tác `#focus-actions`.

Trong `src/App.tsx`, trang chủ `/` nằm ngoài `HealthGate` nên mở được ngay cả khi API chưa chạy. Các trang còn lại đi qua `HealthGate` (gọi `GET /api/v1/health` một lần mỗi phiên tải và cho phép bấm Thử lại nếu mất kết nối). Khi chạy `AUTH_MODE=multi_user`, `CreatorGuard` bảo vệ các route quản lý (`/banks`, `/import`, `/exams/*`, `/my-attempts`, `/imports/*`) và chuyển khách sang `/login?returnTo=...` có kiểm tra đường dẫn nội bộ.

Để giữ kiểu dữ liệu khớp với backend, `backend/app/export_openapi.py` xuất `backend/openapi.json` rồi `npm run api:types` sinh `frontend/src/api/types.ts` bằng `openapi-typescript`.

## 3. Backend (`backend/app/`)

Backend chia theo các gói nghiệp vụ độc lập, mỗi gói gồm `models.py`, `schemas.py`, `service.py`, `routes.py` và các file xử lý riêng:

| Module       | Trách nhiệm chính                                                                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth/`      | Chế độ `local` (1 người dùng cục bộ không cần đăng nhập) và `multi_user`: đăng ký, đăng nhập, băm mật khẩu `scrypt`, quản lý `user_sessions`, ký cookie khách và kiểm tra `Origin`.   |
| `system/`    | Trạng thái lưu trữ SQLite (`/api/v1/system/storage`) và tải bản sao lưu trực tuyến nhất quán bằng `sqlite3.backup()` (`/api/v1/system/backup`).                                       |
| `library/`   | Kho câu hỏi, chương, câu hỏi, lựa chọn, bản xem sạch (`preview.py`), quản lý ảnh (`image_assets.py`, `image_routes.py`).                                                              |
| `imports/`   | Lưu tệp nguồn, bộ đọc PDF/DOCX/OMML/MD/TXT (`readers/`), parser, nhận diện đáp án, ghép đáp án và hoàn tác, lõi trích ảnh (`images/`), khay rà ảnh và worker nền.                     |
| `exams/`     | Cấu hình đề thi, phân bổ chương (`allocation.py`), kiểm tra hợp lệ (`validation.py`) và công bố phiên bản bất biến.                                                                   |
| `sharing/`   | Quản lý token chia sẻ `/s/:token`, 3 chế độ truy cập và lịch sử cá nhân (`/my/attempts`).                                                                                             |
| `attempts/`  | Tạo snapshot lượt làm (`snapshot.py`), tiến độ không lặp và lặp câu sai (`non_repeating.py`), chấm điểm, tự nộp khi hết giờ và `retry-wrong`.                                         |
| `analytics/` | Tổng hợp số liệu theo lượt, theo chương và tỷ lệ đúng cùng phân bố lựa chọn từng câu.                                                                                                 |

Danh mục endpoint xem tại [Tài liệu API](api.md), lược đồ 19 bảng xem tại [Cơ sở dữ liệu và ERD](database.md).

![Cấu trúc module Triếm Ngặc](diagrams/repo-structure.svg)

*Phân nhánh các module chính giữa `backend/app/` và `frontend/src/`, ánh xạ gần như 1-1 theo từng miền nghiệp vụ (`auth`, `library`, `imports`, `exams`, `attempts`, `sharing`, `analytics`).*

## 4. Đường ống nhập liệu và trích xuất ảnh

![Workflow import đề PDF và DOCX](diagrams/import-workflow.svg)

*Luồng xử lý tài liệu từ lúc tải lên đến khi rà soát: tạo `ImportJob`, worker đọc từng trang/block có checkpoint, tách câu hỏi, áp đáp án nội tuyến, bảo vệ vùng công thức lời giải (`explanation_math`) và gắn chú thích ảnh tự động.*

![Vòng đời trạng thái ImportJob](diagrams/import-lifecycle.svg)

*6 trạng thái thật của `ImportJob` trong cơ sở dữ liệu (`queued`, `running`, `succeeded`, `partial`, `failed`, `interrupted`). Khi gọi `POST /imports/{id}/retry`, hệ thống tạo `job_id` mới kế thừa checkpoint thay vì mở lại bản ghi cũ.*

Gói `backend/app/imports/images/` chỉ xử lý tài liệu và hình ảnh, không phụ thuộc FastAPI hay SQLAlchemy. Tầng adapter `image_candidates.py` lo phần lưu `image_assets`, `import_image_candidates`, theo dõi tệp đang ghi và cập nhật `checkpoint` để phục hồi sau khi bị ngắt.

Mọi ảnh tải lên thủ công hoặc trích tự động đều đi qua `normalize.py`: giải mã bằng Pillow, xoay theo EXIF, xóa metadata, kiểm tra giới hạn dung lượng và số điểm ảnh rồi xuất ra PNG. Các yêu cầu tạo tác vụ nhập và xử lý ảnh trong khay (`image-resolutions`, `image-crops`) dùng khóa chống lặp (`import_jobs`, `import_image_operations`) để client gửi lại không tạo bản ghi trùng.

## 5. Kiểm soát đồng thời và tính bất biến của lịch sử

Các thao tác thay đổi cấu trúc kho (chèn, di chuyển, xóa câu hoặc chương) và cập nhật câu hỏi khóa bản ghi kho trong transaction, đối chiếu `revision` từ client và trả `409` nếu dữ liệu đã đổi ở phiên khác.

Lịch sử thi được giữ bất biến qua hai lớp snapshot:

- Khi công bố đề (`exam_versions`), danh sách câu hỏi, lựa chọn, tham chiếu ảnh (`{asset_id, alt}`) và quy tắc rút câu được chụp thành JSON bất biến.
- Khi bắt đầu lượt làm (`attempts`, `attempt_items`), từng câu hỏi và thứ tự lựa chọn sau khi đảo được chụp riêng; lựa chọn của người làm lưu theo UUID (`selected_choice_id`), không phụ thuộc nhãn A/B/C/D.

Nhờ vậy, việc sửa hoặc xóa câu hỏi trong kho nháp không làm hỏng đề đã công bố hay các bài đã làm trước đó. Với chế độ `non_repeating`, quá trình tính câu đã gặp, rút câu mới và mở vòng ôn mới (`draw_round`) chạy trong transaction khóa bản ghi đề để tránh cấp trùng câu khi có nhiều request cùng lúc.

## 6. Lưu trữ tệp (`DATA_DIR`) và bảo vệ dữ liệu

Tệp nguồn (`<bank_id>/<uuid>.<ext>`) và ảnh chuẩn hóa (`images/...`) nằm trong `DATA_DIR` (mặc định là thư mục `data` tại gốc dự án). Cơ sở dữ liệu chỉ lưu đường dẫn tương đối (`storage_relpath`) và mã băm `sha256`; hàm `resolve_stored_path` chặn truy cập vượt ra ngoài `DATA_DIR`.

`DATA_DIR` không được mount công khai. Chủ kho đọc ảnh qua `/api/v1/images/{id}`, còn người làm bài chỉ đọc được ảnh gắn trong đúng câu hỏi của lượt làm qua `/api/v1/attempts/{id}/items/{item_id}/images/{asset_id}`.

Ở chế độ `AUTH_MODE=multi_user`, mật khẩu được băm bằng `scrypt` (`n=16384, r=8, p=1`, salt 16 byte ngẫu nhiên). Cookie phiên `triem_ngac_session` (`HttpOnly`, `Secure` theo `COOKIE_SECURE`) giữ token ngẫu nhiên ở trình duyệt và chỉ lưu hash SHA-256 trong `user_sessions`. Cookie khách `triem_ngac_taker` ký bằng HMAC-SHA256 với `SESSION_SECRET`. Ngoài ra, `TrustedHostMiddleware` giới hạn host hợp lệ, middleware kiểm tra `Origin` chặn yêu cầu ghi ngoài `ALLOWED_ORIGINS`, và lỗi validation tại `/api/v1/auth/*` bỏ trường `input` để không làm lộ mật khẩu.

Nếu triển khai công khai với `AUTH_MODE=multi_user`, cần chạy sau HTTPS và reverse proxy, đặt `COOKIE_SECURE=true`, cấu hình `ALLOWED_ORIGINS` chặt chẽ và sao lưu đồng bộ cả cơ sở dữ liệu lẫn `DATA_DIR`.
