# Hướng dẫn phát triển và chạy cục bộ

## Yêu cầu môi trường

- Python 3.12 trở lên
- Node.js 20 trở lên và npm (khi build lại `frontend/dist` hoặc chạy dev, test frontend)

## 1. Cấu hình cơ sở dữ liệu và `.env`

Mặc định Triếm Ngặc dùng SQLite cục bộ (`sqlite:///data/triem_ngac.db`) và chế độ một người dùng (`AUTH_MODE=local`).

Trên Windows PowerShell, bạn có thể nhấp đúp `setup.bat` để tự động tạo môi trường và file `.env`, hoặc sao chép thủ công từ gốc dự án:

```powershell
Copy-Item .env.example .env
```

Nếu muốn chuyển sang PostgreSQL 16 cho chế độ nhiều người dùng, tạo database riêng rồi bỏ comment dòng PostgreSQL trong `.env`:

```powershell
psql -U YOUR_POSTGRES_ROLE -d postgres -c "CREATE DATABASE triem_ngac_app"
```

```env
DATABASE_URL=sqlite:///data/triem_ngac.db
DATA_DIR=data
AUTH_MODE=local
SESSION_SECRET=<chuỗi ngẫu nhiên riêng tư dài tối thiểu 32 ký tự>
ALLOWED_ORIGINS=http://127.0.0.1:4306,http://localhost:4306
PORT=4306
FRONTEND_DIST=frontend/dist
```

Sinh nhanh `SESSION_SECRET` bằng lệnh `python -c "import secrets; print(secrets.token_urlsafe(48))"`. Nếu mật khẩu PostgreSQL có ký tự đặc biệt thì cần percent-encode trong URL. Không commit `.env`; giữ `COOKIE_SECURE=false` khi chạy HTTP cục bộ và đặt `true` khi chạy sau HTTPS.

### Biến môi trường backend (`backend/app/config.py`)

| Biến môi trường                | Bắt buộc | Mặc định                                             | Ý nghĩa                                                               |
| ------------------------------ | -------- | ---------------------------------------------------- | --------------------------------------------------------------------- |
| `DATABASE_URL`                 | Có       | `sqlite:///data/triem_ngac.db`                       | URL SQLite (mặc định) hoặc PostgreSQL (`postgresql+psycopg://...`)    |
| `AUTH_MODE`                    | Không    | `local`                                              | `local` (1 người dùng, không cần đăng nhập) hoặc `multi_user`         |
| `TEST_DATABASE_URL`            | Khi test | (không)                                              | URL DB cho kiểm thử (SQLite tạm hoặc PostgreSQL tên kết thúc `_test`) |
| `PORT`                         | Không    | `4306`                                               | Cổng chạy cục bộ phục vụ cả FastAPI lẫn `frontend/dist`               |
| `FRONTEND_DIST`                | Không    | `frontend/dist`                                      | Thư mục bản build tĩnh của frontend                                   |
| `SESSION_SECRET`               | Có       | (không)                                              | Khóa bí mật ký cookie phiên và cookie khách, tối thiểu 32 ký tự       |
| `COOKIE_SECURE`                | Không    | `false`                                              | Bật thuộc tính `Secure` cho cookie phiên (đặt `true` với HTTPS)       |
| `SESSION_TTL_DAYS`             | Không    | `14`                                                 | Thời hạn hiệu lực của phiên đăng nhập (ngày)                          |
| `ALLOWED_ORIGINS`              | Không    | `["http://127.0.0.1:5173", "http://localhost:5173"]` | Danh sách Origin được phép gửi yêu cầu ghi tới API                    |
| `DATA_DIR`                     | Không    | `data`                                               | Thư mục lưu tài liệu nguồn tải lên và ảnh chuẩn hóa (`images/`)       |
| `MAX_UPLOAD_BYTES`             | Không    | `52428800` (50 MiB)                                  | Dung lượng tối đa cho mỗi tệp tài liệu tải lên                        |
| `MAX_IMAGE_UPLOAD_BYTES`       | Không    | `5242880` (5 MiB)                                    | Dung lượng tối đa cho mỗi ảnh câu hỏi (cả đầu vào và sau chuẩn hóa)   |
| `MAX_IMAGE_PIXELS`             | Không    | `20000000` (20 MP)                                   | Số điểm ảnh tối đa của mỗi ảnh                                        |
| `MAX_IMPORT_IMAGE_OCCURRENCES` | Không    | `500`                                                | Số lần xuất hiện ảnh tối đa quét được trong một tài liệu nguồn        |
| `MAX_IMPORT_IMAGE_BYTES`       | Không    | `104857600` (100 MiB)                                | Tổng dung lượng ảnh chuẩn hóa tối đa trích từ một nguồn               |
| `IMPORT_IMAGE_PDF_DPI`         | Không    | `150` (tối đa `300`)                                 | Độ phân giải kết xuất vùng ảnh PDF                                    |
| `MAX_PDF_PAGES`                | Không    | `500`                                                | Số trang PDF tối đa cho một tác vụ nhập                               |
| `JOB_TIMEOUT_SECONDS`          | Không    | `600`                                                | Thời gian chờ tối đa (giây) cho một tác vụ worker nhập liệu           |

## 2. Cài đặt gói phụ thuộc và chạy migration

Chạy từ thư mục gốc dự án trên Windows PowerShell:

```powershell
python -m venv backend/.venv
& backend/.venv/Scripts/python.exe -m pip install -r backend/requirements.lock
& backend/.venv/Scripts/python.exe -m alembic -c backend/alembic.ini upgrade head
cd frontend
npm ci
cd ..
```

Trên macOS hoặc Linux:

```bash
python3 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.lock
backend/.venv/bin/python -m alembic -c backend/alembic.ini upgrade head
cd frontend
npm ci
cd ..
```

Alembic sẽ chạy chuỗi migration `0001` đến `0014` (19 bảng, xem [Cơ sở dữ liệu và ERD](database.md)). Nên sao lưu cơ sở dữ liệu trước khi nâng hoặc hạ cấp khi đã có dữ liệu thật. Lưu ý: downgrade qua `0011` sẽ bị từ chối nếu đã có dữ liệu thuộc chế độ `non_repeating`.

## 3. Khởi động khi phát triển

Để chạy nhanh bản build tĩnh, nhấp đúp `start.bat` (mở API + Worker trên cổng `4306`). Khi cần hot-reload cho frontend, mở 3 cửa sổ terminal tại gốc dự án.

Terminal 1: FastAPI (cổng 8000):

```powershell
# Windows PowerShell
cd backend
.venv/Scripts/python.exe -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000
```

```bash
# macOS / Linux
cd backend
.venv/bin/python -m uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000
```

Terminal 2: Worker nhập tài liệu:

```powershell
# Windows PowerShell
cd backend
.venv/Scripts/python.exe -m app.imports.worker
```

```bash
# macOS / Linux
cd backend
.venv/bin/python -m app.imports.worker
```

Terminal 3: Giao diện Vite (cổng 5173):

```powershell
cd frontend
npm run dev -- --host 127.0.0.1
```

Mở trình duyệt tại `http://127.0.0.1:5173/`. Vite tự proxy các yêu cầu `/api` sang API ở cổng `8000`. Tiến trình worker cần chạy song song để xử lý hàng đợi nhập tài liệu.

### Đổi cổng khi cổng mặc định bị chiếm

Vite đặt `strictPort: true` nên không tự đổi cổng. Bạn có thể đặt `VITE_PORT` và `VITE_API_TARGET` trước khi chạy frontend, đồng thời thêm origin tương ứng vào `ALLOWED_ORIGINS`:

```powershell
# Ví dụ PowerShell trong thư mục frontend/
$env:VITE_PORT = '5190'
$env:VITE_API_TARGET = 'http://127.0.0.1:8002'
npm run dev -- --host 127.0.0.1
```

### Đồng bộ kiểu TypeScript từ OpenAPI

Khi thay đổi schema request hoặc response ở backend (xem [Tài liệu API](api.md)), xuất lại `backend/openapi.json` và sinh lại `frontend/src/api/types.ts`:

```powershell
# Windows PowerShell (từ gốc dự án)
cd backend
.venv/Scripts/python.exe -m app.export_openapi
cd ../frontend
npm run api:types
```

```bash
# macOS / Linux (từ gốc dự án)
cd backend
.venv/bin/python -m app.export_openapi
cd ../frontend
npm run api:types
```

## 4. Kiểm thử

### Backend (`pytest`)

Bộ test đọc `TEST_DATABASE_URL` (SQLite tạm hoặc PostgreSQL có tên kết thúc bằng `_test`; fixture tự migrate và dọn dữ liệu kiểm thử). Không trỏ `TEST_DATABASE_URL` vào cơ sở dữ liệu đang dùng.

```powershell
# Windows PowerShell
cd backend
.venv/Scripts/python.exe -m pytest -m "not sample" -q
```

```bash
# macOS / Linux
cd backend
.venv/bin/python -m pytest -m "not sample" -q
```

### Frontend (Vitest, typecheck và build)

Chạy trong thư mục `frontend/`:

```powershell
npm test -- --run --maxWorkers=2
npm run typecheck
npm run build
```

### Playwright E2E

Cài Chromium một lần rồi chạy từ `frontend/`:

```powershell
npx playwright install chromium
npx playwright test
```

Playwright gọi `frontend/e2e/start-stack.mjs` để kiểm tra `TEST_DATABASE_URL`, chạy migration, dọn bảng rồi bật stack cô lập (mặc định API cổng `8001`, Vite cổng `5174`, control server cổng `8009`) với thư mục dữ liệu tạm riêng. Có thể tùy chỉnh qua các biến `TEST_DATABASE_URL`, `PYTHON_EXE`, `E2E_API_PORT`, `E2E_VITE_PORT`, `E2E_CONTROL_PORT` và `E2E_REUSE_SERVER=1`.

Bộ kiểm thử bố cục giao diện riêng chạy bằng lệnh:

```powershell
npx playwright test -c playwright.ui.config.ts
```

## 5. Vận hành và sao lưu dữ liệu

Không mount `DATA_DIR` thành thư mục static công khai; tệp nguồn và ảnh trong `DATA_DIR/images/` cần được phục vụ qua API có kiểm tra quyền (xem [Kiến trúc hệ thống](architecture.md)).

Bản sao lưu đầy đủ gồm file cơ sở dữ liệu (`data/triem_ngac.db`, hoặc tải bản nhất quán từ `GET /api/v1/system/backup` trong menu Dữ liệu & Cài đặt) và toàn bộ thư mục `DATA_DIR`. Vì DB chỉ lưu đường dẫn tương đối, bạn có thể dời thư mục `DATA_DIR` sang vị trí khác rồi cập nhật biến môi trường tương ứng.

Tiến trình API và worker cần quyền đọc/ghi trên `DATA_DIR`. Việc gỡ ảnh khỏi bản nháp không xóa tệp vật lý đang dùng cho các phiên bản đề hoặc lượt làm cũ; hiện chưa có cơ chế dọn rác tự động cho ảnh bỏ dở, tệp ảnh chỉ được xóa khi xóa cả kho câu hỏi.
