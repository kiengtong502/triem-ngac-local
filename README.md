# Triếm Ngặc

**Triếm Ngặc** là ứng dụng web quản lý ngân hàng câu hỏi trắc nghiệm, nhập đề từ tài liệu (`PDF`, `DOCX`, `TXT`), rà soát câu hỏi kèm công thức toán học và hình ảnh, tạo đề thi và luyện tập trực tiếp trên máy tính Windows.

Ứng dụng chạy **cục bộ, ngoại tuyến 100%** trên một cổng duy nhất (`http://127.0.0.1:8100/`): toàn bộ giao diện, bộ chữ **Be Vietnam Pro** và công thức **KaTeX** đã được đóng gói sẵn, không cần Docker Desktop và không phụ thuộc Internet khi sử dụng.

## Yêu cầu hệ thống

- **Windows 10 / 11**
- **Python 3.12+** (đã thêm vào `PATH`)
- **PostgreSQL 16** (đang chạy cục bộ trên máy)
- **Node.js 20+** *(chỉ cần khi build lại giao diện `frontend/dist`)*

## Cài đặt và sử dụng nhanh

### 1. Cài đặt lần đầu (`setup.bat`)

1. Bảo đảm đã tạo cơ sở dữ liệu PostgreSQL cho ứng dụng (mặc định `triem_ngac_app`):
   ```powershell
   psql -U postgres -c "CREATE DATABASE triem_ngac_app;"
   ```
2. Nhấp đúp **`setup.bat`** (hoặc chạy `.\setup.bat` trong PowerShell/Command Prompt).
   - Script tự kiểm tra Python/PostgreSQL, tạo `backend\.venv`, cài thư viện backend, tạo tệp `.env` từ `.env.example` với `SESSION_SECRET` ngẫu nhiên, build `frontend/dist` nếu chưa có và chạy `alembic upgrade head`.
   - Nếu tên đăng nhập/mật khẩu PostgreSQL khác mặc định, hãy chỉnh `DATABASE_URL` trong `.env` rồi chạy lại `setup.bat`.

### 2. Khởi chạy (`start.bat`)

- Nhấp đúp **`start.bat`** để khởi chạy cả **API** và **Worker nhập tài liệu** ở chế độ nền.
- Khi hệ thống sẵn sàng, trình duyệt mặc định sẽ tự mở tại **`http://127.0.0.1:8100/`**.
- Log chạy nền nằm trong `tmp\logs\`.

### 3. Tắt ứng dụng (`stop.bat`)

- Nhấp đúp **`stop.bat`** để dừng đúng hai tiến trình API và Worker đã bật bằng `start.bat`.

## Chạy ngoại tuyến & cấu hình tách API

- **Ngoại tuyến hoàn toàn:** Không tải font hay thư viện từ CDN bên ngoài; **Be Vietnam Pro** (`400/500/600/700`, hỗ trợ đầy đủ tiếng Việt) và **KaTeX** được đóng gói trong `frontend/dist/assets/`.
- **Tách địa chỉ API (sẵn sàng cho bản di động / APK):** Frontend hỗ trợ biến môi trường `VITE_API_BASE` khi build (mặc định rỗng `""` để gọi cùng origin khi chạy local).

## Tài liệu kỹ thuật

- [Tính năng & luồng người dùng](docs/features.md)
- [Kiến trúc hệ thống](docs/architecture.md)
- [Cơ sở dữ liệu](docs/database.md)
- [Tài liệu API](docs/api.md)
- [Định dạng tài liệu nhập](docs/import-format.md)
- [Hướng dẫn phát triển](docs/development.md)
- [Hệ thống thiết kế](docs/design-system.md)
