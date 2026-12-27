# Triếm Ngặc

Triếm Ngặc là ứng dụng web chạy cục bộ trên Windows để quản lý ngân hàng câu hỏi trắc nghiệm, nhập đề từ PDF, DOCX, Markdown và TXT, rà soát câu hỏi có công thức toán học và hình ảnh, tạo đề thi rồi tự luyện tập.

Mặc định ứng dụng chạy ngoại tuyến tại `http://127.0.0.1:8100/`, lưu dữ liệu bằng SQLite (`data/triem_ngac.db`) ở chế độ một người dùng (`AUTH_MODE=local`). Font Be Vietnam Pro và thư viện công thức KaTeX đều đóng gói sẵn trong bản build. Khi cần dùng nhiều người dùng hoặc kết nối PostgreSQL 16, bạn đổi cấu hình trong `.env`.

## Tính năng chính

- Nhập đề từ PDF, DOCX, MD và TXT qua worker chạy nền (`app.imports.worker`), có lưu checkpoint để thử lại khi bị ngắt. Công thức Word Equation (OMML) trong file DOCX được chuyển sang LaTeX.
- Tự trích hình ảnh từ DOCX và PDF (gồm cả vùng đồ họa vector), gắn chú thích (`Hình 1`, `Biển M`, `Mạch A`, ...) xuống thẻ `<figcaption>`, giữ nguyên vùng công thức trong lời giải (`explanation_math`), và cho phép kéo chọn vùng cắt trực tiếp trên trang PDF (`PdfRegionPicker`, zoom từ 100% đến 300%).
- Rà soát và biên tập câu hỏi: tìm nhanh theo số câu (`12`, `Câu 113`) để nhảy đúng trang, đối chiếu với văn bản hoặc ảnh trang nguồn, gộp tệp đáp án riêng có hoàn tác, cho phép để trống chú thích ảnh (`alt`), và xem ảnh trên hộp thoại phóng to nền tối (`ImageLightboxModal`, zoom 50% đến 400%).
- Tạo đề theo chương, toàn kho hoặc trộn nhiều chương với 3 chế độ rút câu (`fixed`, `per_attempt`, `non_repeating`), làm bài ở chế độ tập trung (`AttemptRunner`), tự nộp khi hết giờ, làm lại các câu sai và xem thống kê theo đề, chương, câu hỏi.
- Xem dung lượng cơ sở dữ liệu và tải bản sao lưu SQLite an toàn qua `/api/v1/system/backup` ngay trong menu Dữ liệu & Cài đặt.

## Cài đặt và chạy nhanh

### Cách 1: Bộ cài đặt Windows `.exe` (Khuyên dùng — không cần cài Python hay Node.js)

Tải tệp **`TriemNgac-Setup-0.1.0.exe`** mới nhất tại trang [GitHub Releases](https://github.com/kiengtong502/triem-ngac-web-app/releases/latest):

1. Nhấp đúp `TriemNgac-Setup-0.1.0.exe` và bấm cài đặt như ứng dụng Windows bình thường (cài per-user vào `%LOCALAPPDATA%\Programs\TriemNgac`, không đòi quyền Admin).
2. Mở **Triếm Ngặc** từ biểu tượng trên **Desktop** hoặc tìm `"Triếm Ngặc"` trong **Start Menu / Windows Search** — ứng dụng chạy nền không cửa sổ dòng lệnh và tự mở trên trình duyệt mặc định.
3. Khi đóng hết các tab Triếm Ngặc trên trình duyệt (và không còn tiến trình nhập tài liệu nào đang chạy), ứng dụng tự tắt sạch cả API lẫn Worker sau ~12 giây.
4. Toàn bộ dữ liệu ngân hàng câu hỏi (`triem_ngac.db`), ảnh và cấu hình lưu riêng tại `%LOCALAPPDATA%\TriemNgac\`, nên cài đè bản cập nhật mới không làm mất dữ liệu.

> **Tự build lại bộ cài `.exe` từ mã nguồn:** cần cài sẵn [Inno Setup 6](https://jrsoftware.org/isinfo.php) (`winget install JRSoftware.InnoSetup`), sau đó chạy:
> ```powershell
> powershell -ExecutionPolicy Bypass -File packaging\windows\build-installer.ps1
> ```
> Tệp cài đặt xuất ra tại `dist\TriemNgac-Setup-0.1.0.exe`.

### Cách 2: Chạy trực tiếp từ mã nguồn (`setup.bat` / `start.bat` / `stop.bat`)

Yêu cầu: Windows 10/11, Python 3.12+ (trong `PATH`) và Node.js 20+ (khi cần build lại `frontend/dist`).

1. **Cài đặt lần đầu (`setup.bat`):** nhấp đúp `setup.bat` (hoặc chạy `.\setup.bat` trong PowerShell) để tạo `backend\.venv`, cài thư viện backend, sinh tệp `.env` từ [`.env.example`](.env.example) với `SESSION_SECRET` ngẫu nhiên (`DATABASE_URL=sqlite:///data/triem_ngac.db`, `AUTH_MODE=local`), build `frontend/dist` và chạy `alembic upgrade head`.
2. **Khởi chạy (`start.bat`):** nhấp đúp `start.bat` để bật nền FastAPI và Import Worker, tự mở `http://127.0.0.1:8100/`. Nhật ký lưu ở `tmp\logs\`.
3. **Tắt ứng dụng (`stop.bat`):** nhấp đúp `stop.bat` để dừng đúng hai tiến trình API và Worker đã bật từ `start.bat`.

## Cấu trúc thư mục

![Kiến trúc tổng thể Triếm Ngặc](docs/diagrams/overview.svg)

*Kiến trúc chạy cục bộ trên cổng `127.0.0.1:8100`: FastAPI phục vụ đồng thời React SPA và API `/api/v1`, còn Import Worker chạy nền đọc hàng đợi trên SQLite (`data/triem_ngac.db`) và lưu tệp nguồn, ảnh vào `DATA_DIR`.*

```text
triem-ngac-web-app/
├── backend/
│   ├── app/
│   │   ├── analytics/    # Thống kê theo đề, chương, câu hỏi
│   │   ├── attempts/     # Snapshot lượt làm, chấm điểm, retry-wrong
│   │   ├── auth/         # Local mode & multi-user session (scrypt)
│   │   ├── exams/        # Tạo đề, kiểm tra hợp lệ, publish bất biến
│   │   ├── imports/      # Parser PDF/DOCX/OMML, trích/gắn chú thích ảnh, worker
│   │   ├── library/      # Banks, chapters, questions, choices, image_assets
│   │   ├── sharing/      # Share link & lịch sử lượt làm
│   │   └── system/       # Trạng thái lưu trữ & sao lưu SQLite
│   ├── migrations/       # Alembic 0001..0014 (19 bảng)
│   └── tests/            # Bộ kiểm thử pytest
├── frontend/
│   └── src/
│       ├── api/          # HTTP client & kiểu TypeScript sinh từ OpenAPI
│       ├── components/   # AppShell, Lightbox, ImportSteps, ThemeToggle, ...
│       ├── features/     # 8 module: home, auth, library, imports, exams, attempts, sharing, analytics
│       └── test/         # Bộ kiểm thử Vitest
├── docs/                 # Tài liệu kỹ thuật chi tiết
├── packaging/windows/    # Launcher, cấu hình Inno Setup và script build .exe
├── scripts/              # setup.ps1, start.ps1, stop.ps1
├── .env.example          # Mẫu biến môi trường (SQLite + local mode)
├── setup.bat             # Cài đặt lần đầu
├── start.bat             # Khởi chạy API + Worker
└── stop.bat              # Dừng API + Worker
```

## Chạy ngoại tuyến và cấu hình mở rộng

Be Vietnam Pro (`400/500/600/700`) và KaTeX được đóng gói sẵn trong `frontend/dist/assets/`. Khi cần tách địa chỉ API cho bản di động hoặc triển khai riêng, đặt biến môi trường `VITE_API_BASE` lúc build frontend (mặc định là chuỗi rỗng `""` để gọi cùng origin).

Cách chuyển sang PostgreSQL 16 hoặc chế độ `AUTH_MODE=multi_user` được ghi trong [Hướng dẫn phát triển](docs/development.md).

## Tài liệu

- [Tính năng và luồng người dùng](docs/features.md)
- [Kiến trúc hệ thống](docs/architecture.md)
- [Cơ sở dữ liệu và ERD](docs/database.md)
- [Tài liệu API (`/api/v1`)](docs/api.md)
- [Quy ước định dạng tệp nhập](docs/import-format.md)
- [Hướng dẫn phát triển và chạy cục bộ](docs/development.md)
- [Hệ thống giao diện](docs/design-system.md)

## Giấy phép

Phát hành theo giấy phép [MIT](LICENSE).
