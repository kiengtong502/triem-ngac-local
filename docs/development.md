# Hướng dẫn phát triển và Chạy cục bộ

Tài liệu này hướng dẫn cài đặt môi trường, cấu hình biến môi trường, chạy ứng dụng **Triếm Ngặc** trên máy cá nhân, đồng bộ hợp đồng OpenAPI, chạy bộ kiểm thử và sao lưu dữ liệu.

## Yêu cầu môi trường

- **Python 3.12+**

- **Node.js và npm**

- **PostgreSQL 16** đang chạy cục bộ

## 1. Tạo cơ sở dữ liệu và cấu hình `.env`

Tạo hai database PostgreSQL tách biệt: `triem_ngac_dev` để chạy ứng dụng và `triem_ngac_test` cho kiểm thử. Thay `YOUR_POSTGRES_ROLE` bằng role PostgreSQL có quyền tạo database trên máy của bạn.

**Windows PowerShell** (tại thư mục gốc dự án):

```
psql -U YOUR_POSTGRES_ROLE -d postgres -c "CREATE DATABASE triem_ngac_dev"
psql -U YOUR_POSTGRES_ROLE -d postgres -c "CREATE DATABASE triem_ngac_test"
Copy-Item backend/.env.example backend/.env

```

**macOS / Linux** (tại thư mục gốc dự án):

```
psql -U YOUR_POSTGRES_ROLE -d postgres -c "CREATE DATABASE triem_ngac_dev"
psql -U YOUR_POSTGRES_ROLE -d postgres -c "CREATE DATABASE triem_ngac_test"
cp backend/.env.example backend/.env

```

Mở `backend/.env` và điền thông tin kết nối thực tế:

```
DATABASE_URL=postgresql+psycopg://USER:PASSWORD@127.0.0.1:5432/triem_ngac_dev
TEST_DATABASE_URL=postgresql+psycopg://USER:PASSWORD@127.0.0.1:5432/triem_ngac_test
SESSION_SECRET=<chuỗi ngẫu nhiên riêng tư dài tối thiểu 32 ký tự>
COOKIE_SECURE=false

```

- Tạo `SESSION_SECRET` nhanh bằng lệnh: `python -c "import secrets; print(secrets.token_urlsafe(48))"`.

- Nếu mật khẩu PostgreSQL có ký tự đặc biệt, cần percent-encode trong URL.

- Không commit hoặc chia sẻ `backend/.env`. Giữ `COOKIE_SECURE=false` khi chạy HTTP cục bộ và đặt `true` khi chạy qua HTTPS.

### Bảng biến môi trường backend (`backend/app/config.py`)

| Biến môi trường                | Bắt buộc | Mặc định                                             | Ý nghĩa                                                             |
| ------------------------------ | -------- | ---------------------------------------------------- | ------------------------------------------------------------------- |
| `DATABASE_URL`                 | Có       | —                                                    | URL PostgreSQL dùng driver `postgresql+psycopg` cho ứng dụng        |
| `TEST_DATABASE_URL`            | Khi test | —                                                    | URL PostgreSQL cho kiểm thử (tên DB bắt buộc kết thúc bằng `_test`) |
| `SESSION_SECRET`               | Có       | —                                                    | Khóa bí mật ký cookie phiên và cookie khách, tối thiểu 32 ký tự     |
| `COOKIE_SECURE`                | Không    | `false`                                              | Bật thuộc tính `Secure` cho cookie phiên (đặt `true` với HTTPS)     |
| `SESSION_TTL_DAYS`             | Không    | `14`                                                 | Thời hạn hiệu lực của phiên đăng nhập (ngày)                        |
| `ALLOWED_ORIGINS`              | Không    | `["http://127.0.0.1:5173", "http://localhost:5173"]` | Danh sách Origin được phép gửi yêu cầu ghi tới API                  |
| `DATA_DIR`                     | Không    | `backend/data`                                       | Thư mục lưu tài liệu nguồn tải lên và ảnh chuẩn hóa (`images/`)     |
| `MAX_UPLOAD_BYTES`             | Không    | `52428800` (50 MiB)                                  | Dung lượng tối đa cho mỗi tệp tài liệu tải lên                      |
| `MAX_IMAGE_UPLOAD_BYTES`       | Không    | `5242880` (5 MiB)                                    | Dung lượng tối đa cho mỗi ảnh câu hỏi (cả đầu vào và sau chuẩn hóa) |
| `MAX_IMAGE_PIXELS`             | Không    | `20000000` (20 MP)                                   | Số điểm ảnh tối đa của mỗi ảnh                                      |
| `MAX_IMPORT_IMAGE_OCCURRENCES` | Không    | `500`                                                | Số lần xuất hiện ảnh tối đa quét được trong một tài liệu nguồn      |
| `MAX_IMPORT_IMAGE_BYTES`       | Không    | `104857600` (100 MiB)                                | Tổng dung lượng ảnh chuẩn hóa tối đa trích từ một nguồn             |
| `IMPORT_IMAGE_PDF_DPI`         | Không    | `150` (tối đa `300`)                                 | Độ phân giải kết xuất vùng ảnh PDF                                  |
| `MAX_PDF_PAGES`                | Không    | `500`                                                | Số trang PDF tối đa cho một tác vụ nhập                             |
| `JOB_TIMEOUT_SECONDS`          | Không    | `600`                                                | Thời gian chờ tối đa (giây) cho một tác vụ worker nhập liệu         |

## 2. Cài đặt gói phụ thuộc và chạy migration

Chạy từ thư mục gốc dự án:

**Windows PowerShell:**

```
python -m venv backend/.venv
& backend/.venv/Scripts/python.exe -m pip install -r backend/requirements.lock
& backend/.venv/Scripts/python.exe -m alembic -c backend/alembic.ini upgrade head
cd frontend
npm ci
cd ..

```

**macOS / Linux:**

```
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.lock
backend/.venv/bin/python -m alembic -c backend/alembic.ini upgrade head
cd frontend
npm ci
cd ..

```

Lệnh Alembic sẽ nâng cấp `triem_ngac_dev` qua chuỗi migration `0001`–`0014` (19 bảng, xem chi tiết tại [Cơ sở dữ liệu và Sơ đồ ERD](database.md)). Luôn sao lưu PostgreSQL trước khi nâng cấp hoặc hạ cấp cơ sở dữ liệu có dữ liệu thật. Lưu ý: việc downgrade qua `0011` sẽ bị từ chối nếu đã tồn tại dữ liệu thuộc chế độ `non_repeating`.

## 3. Khởi động ứng dụng

Mở 3 cửa sổ terminal tại thư mục gốc dự án để chạy song song API, worker nhập liệu và giao diện.

**Terminal 1 — FastAPI (cổng 8000):**

```
# Windows PowerShell
cd backend
.venv/Scripts/python.exe -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000

```

```
# macOS / Linux
cd backend
.venv/bin/python -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000

```

**Terminal 2 — Worker nhập tài liệu:**

```
# Windows PowerShell
cd backend
.venv/Scripts/python.exe -m app.imports.worker

```

```
# macOS / Linux
cd backend
.venv/bin/python -m app.imports.worker

```

**Terminal 3 — Giao diện Vite (cổng 5173):**

```
cd frontend
npm run dev -- --host 127.0.0.1

```

Mở trình duyệt tại `http://127.0.0.1:5173/`. Vite tự động proxy mọi yêu cầu `/api` sang API ở `http://127.0.0.1:8000`. Tiến trình worker phải đang chạy để các tác vụ nhập tài liệu được xử lý.

### Đổi cổng khi cổng mặc định bị chiếm

Vite cấu hình `strictPort: true` nên không tự đổi cổng. Có thể đặt `VITE_PORT` và `VITE_API_TARGET` trước khi khởi động frontend, đồng thời bổ sung origin tương ứng vào `ALLOWED_ORIGINS` ở backend:

```
# Ví dụ PowerShell trong thư mục frontend/
$env:VITE_PORT = '5190'
$env:VITE_API_TARGET = 'http://127.0.0.1:8002'
npm run dev -- --host 127.0.0.1

```

### Đồng bộ kiểu TypeScript từ OpenAPI

Mỗi khi thay đổi schema request/response ở backend (xem [Tài liệu API](api.md)), xuất lại `backend/openapi.json` và sinh lại `frontend/src/api/types.ts`:

```
# Windows PowerShell (từ thư mục gốc dự án)
cd backend
.venv/Scripts/python.exe -m app.export_openapi
cd ../frontend
npm run api:types

```

```
# macOS / Linux (từ thư mục gốc dự án)
cd backend
.venv/bin/python -m app.export_openapi
cd ../frontend
npm run api:types

```

## 4. Kiểm thử

### Backend (`pytest`)

Bộ test backend đọc `TEST_DATABASE_URL` trong `backend/.env` và chỉ chấp nhận database có tên kết thúc bằng `_test` (fixture tự động migrate và dọn dữ liệu kiểm thử). Không trỏ `TEST_DATABASE_URL` vào database phát triển.

```
# Windows PowerShell
cd backend
.venv/Scripts/python.exe -m pytest -m "not sample" -q

```

```
# macOS / Linux
cd backend
.venv/bin/python -m pytest -m "not sample" -q

```

### Frontend (Vitest, Typecheck và Build)

Chạy từ thư mục `frontend/`:

```
npm test -- --run
npm run typecheck
npm run build

```

### Playwright E2E

Cài Chromium một lần và chạy từ thư mục `frontend/`:

```
npx playwright install chromium
npx playwright test

```

Playwright tự động khởi chạy `frontend/e2e/start-stack.mjs`: kiểm tra tên DB trong `TEST_DATABASE_URL` kết thúc bằng `_test`, chạy migration, dọn bảng bằng `TRUNCATE ... CASCADE` rồi bật stack kiểm thử cô lập (mặc định API cổng `8001`, Vite cổng `5174`, máy chủ điều khiển cổng `8009`) cùng thư mục dữ liệu tạm riêng.

Có thể tùy chỉnh bằng biến môi trường: `TEST_DATABASE_URL`, `PYTHON_EXE`, `E2E_API_PORT`, `E2E_VITE_PORT`, `E2E_CONTROL_PORT`, `E2E_REUSE_SERVER=1`. Với bộ kiểm thử bố cục giao diện riêng, chạy:

```
npx playwright test -c playwright.ui.config.ts

```

## 5. Vận hành và Sao lưu dữ liệu

- **Không gắn `DATA_DIR` làm thư mục static công khai:** Mọi tệp nguồn và ảnh trong `DATA_DIR/images/` phải được đọc qua API có kiểm tra quyền (xem [Kiến trúc hệ thống](architecture.md)).

- **Sao lưu đồng bộ:** Bản sao lưu đầy đủ cần bao gồm **cả cơ sở dữ liệu PostgreSQL lẫn toàn bộ thư mục `DATA_DIR`**. Vì DB chỉ lưu đường dẫn tương đối, có thể di chuyển toàn bộ `DATA_DIR` sang vị trí khác và cập nhật biến môi trường tương ứng.

- **Quyền ghi và dọn dẹp ảnh:** Tiến trình API và worker cần quyền đọc/ghi trong `DATA_DIR`. Gỡ ảnh khỏi bản nháp không xóa tệp vật lý đang phục vụ các phiên bản đề hoặc lượt làm cũ; hiện chưa có GC tự động cho ảnh bỏ dở, các tệp ảnh chỉ được dọn sau khi xóa toàn bộ kho thành công.
