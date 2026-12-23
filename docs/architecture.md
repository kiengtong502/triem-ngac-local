# Kiến trúc hệ thống

Tài liệu này mô tả kiến trúc kỹ thuật của **Triếm Ngặc**: cách phân tách giữa giao diện React, máy chủ API FastAPI, tiến trình worker nhập liệu, cơ sở dữ liệu PostgreSQL và vùng lưu trữ tệp cục bộ `DATA_DIR`. Phần mô tả chi tiết nghiệp vụ và trải nghiệm người dùng nằm tại [Chức năng sản phẩm](features.md).

## 1. Sơ đồ kiến trúc tổng thể

```mermaid
flowchart LR
    Browser["Trình duyệt (React 19 + Vite)"] -->|"/api/v1/* (Vite proxy khi dev)"| API["FastAPI API (Python 3.12+)"]
    API -->|"SQLAlchemy 2 + psycopg 3"| DB["PostgreSQL 16 (19 bảng + JSONB)"]
    API -->|"Đọc/ghi tệp & ảnh (kiểm tra quyền)"| Storage["DATA_DIR (tệp nguồn + images/)"]
    Worker["Import Worker (app.imports.worker)"] -->|"Khóa hàng đợi & checkpoint"| DB
    Worker -->|"Đọc PDF/DOCX/MD/TXT & chuẩn hóa ảnh"| Storage

```

Hệ thống vận hành theo 3 tiến trình độc lập ở môi trường phát triển cục bộ:

1. **Frontend (Vite / React):** Ứng dụng SPA giao tiếp với backend hoàn toàn qua REST `/api/v1/*`.

2. **Backend API (FastAPI + Uvicorn):** Xử lý xác thực, quản lý kho câu hỏi, đề thi, làm bài, chia sẻ, thống kê và phục vụ ảnh có kiểm tra quyền.

3. **Import Worker (`python -m app.imports.worker`):** Tiến trình nền đọc hàng đợi `import_jobs` trong PostgreSQL để phân tích tài liệu và trích xuất ảnh mà không làm nghẽn request HTTP.

## 2. Kiến trúc Frontend (`frontend/src/`)

- **Công nghệ cốt lõi:** React 19, TypeScript 5.9, Vite 8, React Router 8, KaTeX (kết xuất công thức toán học), Lucide React và CSS thuần (`tokens.css`, `styles.css`).

- **Tổ chức theo feature (`src/features/`):** Mỗi miền nghiệp vụ gom toàn bộ màn hình và tiện ích liên quan trong một thư mục riêng (`home`, `auth`, `library`, `imports`, `exams`, `sharing`, `attempts`, `analytics`).

- **Ba chế độ khung màn hình (`src/components/AppShell.tsx`):**
  - `AppShell` (`mode="app"`): Trang chủ `/` và toàn bộ không gian quản lý (Left Rail thu gọn được trên desktop/tablet, Bottom Bar trên di động `< 768px`, Smart Sticky Context Header kèm Breadcrumbs).

  - `CompactShell` / `StandaloneLayout` (`mode="compact"`): Dành cho `/login`, `/register`, `/s/:token`, `/attempts/:attemptId/result` — ẩn thanh điều hướng chính, giữ header gọn.

  - `FocusShell` / `FocusLayout` (`mode="focus"`): Dành cho màn làm bài `/attempts/:attemptId` — loại bỏ điều hướng website, chỉ giữ thanh nhiệm vụ `#header-task` và dải thao tác `#focus-actions`.

- **Cổng kiểm tra kết nối và bảo vệ định tuyến (`src/App.tsx`):**
  - Trang chủ `/` nằm ngoài `HealthGate` nên luôn mở được ngay cả khi API chưa sẵn sàng.

  - `HealthGate` gọi `GET /api/v1/health` một lần cho phiên tải trang và cho phép bấm **Thử lại** khi mất kết nối.

  - `CreatorGuard` bảo vệ các route quản lý (`/banks`, `/import`, `/exams/*`, `/my-attempts`, `/imports/*`), chuyển khách sang `/login?returnTo=...` với kiểm tra đích nội bộ.

- **Đồng bộ hợp đồng API (OpenAPI → TypeScript):** Backend xuất `backend/openapi.json` qua `backend/app/export_openapi.py`, frontend sinh kiểu dữ liệu tại `frontend/src/api/types.ts` bằng `openapi-typescript` (`npm run api:types`) để đảm bảo khớp DTO lúc biên dịch.

## 3. Kiến trúc Backend (`backend/app/`)

Backend tổ chức theo từng domain module độc lập (mỗi module gồm `models.py`, `schemas.py`, `service.py`, `routes.py` và các module xử lý chuyên biệt):

| Module       | Trách nhiệm chính                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth/`      | Đăng ký, đăng nhập, băm mật khẩu `scrypt`, quản lý phiên `user_sessions`, ký cookie khách và kiểm tra `Origin`.                                                                             |
| `library/`   | Kho câu hỏi, chương, câu hỏi, lựa chọn, bản xem sạch (`preview.py`), ảnh tài sản (`image_assets.py`, `image_routes.py`).                                                                    |
| `imports/`   | Lưu trữ tệp tải lên, bộ đọc PDF/DOCX/OMML/Markdown/TXT (`readers/`), máy trạng thái parser, nhận diện đáp án, ghép đáp án & hoàn tác, lõi trích ảnh (`images/`), khay rà ảnh và worker nền. |
| `exams/`     | Cấu hình đề thi, phân bổ chương (`allocation.py`), kiểm tra hợp lệ (`validation.py`) và công bố phiên bản bất biến.                                                                         |
| `sharing/`   | Quản lý token chia sẻ `/s/:token`, 3 chế độ truy cập và lịch sử cá nhân (`/my/attempts`).                                                                                                   |
| `attempts/`  | Tạo snapshot lượt làm (`snapshot.py`), tiến độ không lặp và lặp câu sai (`non_repeating.py`), chấm điểm, tự nộp hết giờ và `retry-wrong`.                                                   |
| `analytics/` | Tổng hợp số liệu theo lượt, theo chương và tỷ lệ đúng/phân bố lựa chọn từng câu.                                                                                                            |

Chi tiết toàn bộ 64 endpoint xem tại [Tài liệu API](api.md); lược đồ 19 bảng xem tại [Cơ sở dữ liệu và Sơ đồ ERD](database.md).

## 4. Kiến trúc đường ống nhập liệu và trích xuất ảnh

```mermaid
flowchart TD
    Upload["POST /api/v1/imports"] --> Store["Lưu tệp vào DATA_DIR + tạo import_jobs"]
    Store --> Worker["Import Worker đọc hàng đợi PostgreSQL"]
    Worker --> Readers["Readers: PDF / DOCX + OMML / MD / TXT"]
    Readers --> Parser["parser.py + answers.py"]
    Parser --> AutoMerge["Tự động ghép đáp án cuối DOCX (nếu có)"]
    Worker --> ImgCore["imports/images/ (không phụ thuộc web/DB)"]
    ImgCore --> ImgCand["image_candidates.py: tự gắn ảnh tin cậy cao + đưa phần còn lại vào khay rà"]

```

- **Tách biệt lõi xử lý ảnh:** Gói `backend/app/imports/images/` được thiết kế thuần xử lý tài liệu/ảnh, không phụ thuộc FastAPI, SQLAlchemy hay cấu hình môi trường; tầng adapter (`image_candidates.py`) chịu trách nhiệm lưu `image_assets`, `import_image_candidates`, theo dõi tệp đang ghi và cập nhật `checkpoint` để phục hồi an toàn sau gián đoạn.

- **Chuẩn hóa ảnh:** Mọi ảnh tải lên thủ công và trích xuất tự động đều đi qua cùng bộ chuẩn hóa `normalize.py` (giải mã bằng Pillow, xoay theo EXIF, bỏ toàn bộ metadata, kiểm tra giới hạn byte/pixel và xuất PNG bất biến).

- **Idempotency:** Yêu cầu tạo tác vụ nhập và các thao tác xử lý ảnh trong khay (`image-resolutions`, `image-crops`) sử dụng khóa chống lặp (`import_jobs`, `import_image_operations`) để tránh tạo trùng dữ liệu khi client gửi lại.

## 5. Kiểm soát đồng thời và tính bất biến của lịch sử

- **Optimistic locking theo `revision`:** Các thao tác thay đổi cấu trúc kho (chèn, di chuyển, xóa câu/chương) và cập nhật nội dung câu hỏi khóa bản ghi kho trong transaction, kiểm tra `revision` gửi lên từ client và trả `409` nếu dữ liệu đã thay đổi ở phiên khác.

- **Snapshot bất biến khi công bố đề và tạo lượt làm:**
  - Khi công bố đề (`exam_versions`), toàn bộ danh sách câu hỏi, lựa chọn, tham chiếu ảnh (`{asset_id, alt}`) và quy tắc chọn câu được chụp thành JSONB bất biến.

  - Khi bắt đầu lượt làm (`attempts`, `attempt_items`), từng câu hỏi và thứ tự lựa chọn sau khi đảo được chụp riêng; đáp án người làm lưu theo UUID lựa chọn (`selected_choice_id`), không phụ thuộc nhãn A/B/C/D.

  - Nhờ đó, chỉnh sửa hoặc xóa câu/chương trong kho nháp không làm hỏng đề đã công bố, bài đang làm hay lịch sử thống kê cũ.

- **Cấp câu không lặp (`non_repeating`):** Việc tính câu đã gặp, cấp câu cho lượt mới và mở vòng ôn mới (`draw_round`) được thực thi trong transaction khóa bản ghi đề để tránh cấp trùng câu hoặc nhảy vòng khi có nhiều yêu cầu đồng thời.

## 6. Lưu trữ tệp (`DATA_DIR`) và Bảo vệ dữ liệu

- **Tổ chức lưu trữ cục bộ:** Tệp tài liệu nguồn (`<bank_id>/<uuid>.<ext>`) và ảnh chuẩn hóa (`images/...`) lưu dưới `DATA_DIR` (mặc định `backend/data`). Cơ sở dữ liệu chỉ lưu đường dẫn tương đối (`storage_relpath`) và hàm băm `sha256`; hàm `resolve_stored_path` chặn path traversal ra ngoài `DATA_DIR`.

- **Phục vụ ảnh qua API có phân quyền:** Không mount `DATA_DIR` làm thư mục static công khai. Chủ kho đọc ảnh qua `/api/v1/images/{id}`; người làm bài chỉ đọc được ảnh gắn trong đúng câu hỏi đã cấp của lượt làm qua `/api/v1/attempts/{id}/items/{item_id}/images/{asset_id}`.

- **Xác thực và bảo vệ phiên:**
  - Mật khẩu băm bằng `scrypt` (`n=16384, r=8, p=1`, salt 16 byte ngẫu nhiên).

  - Cookie phiên `triem_ngac_session` (`HttpOnly`, `Secure` theo `COOKIE_SECURE`) lưu token ngẫu nhiên phía trình duyệt và chỉ lưu hash SHA-256 trong `user_sessions`.

  - Cookie khách `triem_ngac_taker` ký bằng HMAC-SHA256 dùng `SESSION_SECRET`.

  - Middleware `TrustedHostMiddleware` giới hạn host hợp lệ; middleware kiểm tra header `Origin` chặn yêu cầu ghi từ nguồn ngoài `ALLOWED_ORIGINS`; lỗi validation tại `/api/v1/auth/*` tự loại bỏ trường `input` để không làm lộ mật khẩu.

- **Phạm vi bảo vệ:** Các cơ chế trên phản ánh đúng hành vi hiện có trong mã nguồn; khi triển khai ra môi trường công khai vẫn cần kết hợp HTTPS, reverse proxy phù hợp, cấu hình `COOKIE_SECURE=true`, `ALLOWED_ORIGINS` chặt chẽ và lịch sao lưu đồng bộ cả PostgreSQL lẫn `DATA_DIR`.
