# Hệ thống giao diện

Giao diện **Triếm Ngặc** áp dụng ngôn ngữ thiết kế phẳng, rõ tương phản và không dùng bóng đổ trang trí (`--shadow: none`):

- **Chủ đề Sáng (Light Mode) — Đá phiến & Cobalt:** Nền xám đá dịu (`#F8FAFC`), bề mặt trắng (`#FFFFFF`), chữ mực đậm (`#0F172A`) và xanh Cobalt (`#1D4ED8`) làm màu nhấn chính.
- **Chủ đề Tối (Dark Mode) — Đen trung tính:** Nền đen trung tính (`#0B0B0C`), bề mặt than (`#141415`, `#1D1D1F`) không pha ánh xanh, chữ sáng (`#F5F5F5`) và điểm nhấn Cobalt sáng (`#2563EB`).

Toàn bộ design tokens nằm tại `frontend/src/styles/tokens.css`, quy tắc bố cục và thành phần nằm tại `frontend/src/styles.css`. Xem thêm cách tổ chức khung layout theo route tại [Kiến trúc hệ thống](architecture.md).

## 1. Bảng màu hiện hành

| Vai trò                     | Token chính                  | Sáng (`light`)           | Tối (`dark`)                            |
| --------------------------- | ---------------------------- | ------------------------ | --------------------------------------- |
| Nền trang                   | `--bg`                       | `#F8FAFC`                | `#0B0B0C`                               |
| Bề mặt chính                | `--surface`                  | `#FFFFFF`                | `#141415`                               |
| Bề mặt phụ                  | `--surface-2`                | `#F1F5F9`                | `#1D1D1F`                               |
| Viền thường                 | `--border`                   | `#CBD5E1`                | `rgba(255, 255, 255, 0.10)`             |
| Viền nhấn mạnh              | `--border-strong`            | `#94A3B8`                | `rgba(255, 255, 255, 0.20)`             |
| Chữ chính                   | `--text`                     | `#0F172A`                | `#F5F5F5`                               |
| Chữ phụ                     | `--text-2`                   | `#475569`                | `#A1A1A1`                               |
| Chữ dịu / gợi ý             | `--text-muted`               | `#64748B`                | `#737373`                               |
| Màu nhấn chính              | `--primary`                  | `#1D4ED8`                | `#2563EB`                               |
| Màu nhấn khi rê             | `--primary-hover`            | `#1E40AF`                | `#3B82F6`                               |
| Chữ trên màu nhấn           | `--on-primary`               | `#FFFFFF`                | `#FFFFFF`                               |
| Nền nhấn dịu                | `--primary-soft`             | `#DBEAFE`                | `rgba(37, 99, 235, 0.18)`               |
| Thành công (chữ / nền)      | `--ok` / `--ok-soft`         | `#15803D` / `#DCFCE7`    | `#4ADE80` / `rgba(74, 222, 128, 0.14)`  |
| Cảnh báo (chữ / nền)        | `--warn` / `--warn-soft`     | `#B45309` / `#FEF3C7`    | `#FBBF24` / `rgba(251, 191, 36, 0.14)`  |
| Lỗi / Nguy hiểm (chữ / nền) | `--danger` / `--danger-soft` | `#DC2626` / `#FEE2E2`    | `#F87171` / `rgba(248, 113, 113, 0.14)` |
| Lớp phủ hộp thoại           | `--backdrop`                 | `rgba(15, 23, 42, 0.45)` | `rgba(0, 0, 0, 0.65)`                   |

- `--paper` giữ giá trị `#FFFFFF` ở cả hai chủ đề để hiển thị vùng giấy và trang PDF gốc trung thực.
- Các token alias tương thích trong `tokens.css` (`--bg-canvas`, `--bg-surface`, `--accent`, `--ok-fg`, `--err`, `--radius-sm`, v.v.) ánh xạ trực tiếp về bộ token chính ở trên.

## 2. Kiểu chữ, biểu tượng, bo góc và chuyển động

- **Kiểu chữ:** Toàn bộ giao diện dùng **Be Vietnam Pro** (trọng lượng `400`, `500`, `600`, `700` tải từ Google Fonts trong `frontend/index.html`), dự phòng `system-ui, -apple-system, sans-serif`. `--font-mono` kế thừa `--font-sans` để giữ đồng nhất thị giác.
- **Công thức toán học:** Kết xuất bằng **KaTeX**, hiển thị nhất quán theo màu chữ hiện hành ở cả Light và Dark Mode.
- **Biểu tượng và thương hiệu:**
  - Dùng bộ **Lucide React** (kích thước thường `18px`–`21px`, `strokeWidth` từ `1.6` đến `1.75`). Mọi nút chỉ có biểu tượng đều bắt buộc có nhãn truy cập (`aria-label`).
  - Logo (`BrandMark` và `frontend/public/favicon.svg`) là biểu tượng trang đề kết hợp dấu chọn màu trắng trên nền bo góc xanh Cobalt `#1D4ED8`; `Brand` ghép biểu tượng cùng chữ **TRIẾM NGẶC**.
- **Bo góc (Border Radius):**
  - `--r-sm`: `8px` (nút gọn, trường nhập, thẻ nhỏ).
  - `--r-md`: `14px` (thẻ nội dung, popover, hộp thông báo).
  - `--r-lg`: `18px` (khung rail, panel lớn, hộp thoại).
  - `--r-pill`: `999px` (badge, pill, bong bóng điều hướng).
- **Nhịp khoảng cách và kích thước chạm:** Thang cơ bản `--space-1` đến `--space-8` tương ứng `4, 8, 12, 16, 20, 24, 32px`; vùng chạm tối thiểu `--touch: 44px`; chiều cao topbar tham chiếu `--topbar-height: 56px`.
- **Chuyển động:** Sử dụng `--ease: cubic-bezier(0.22, 1, 0.36, 1)` và `--ux-ease: cubic-bezier(0.2, 0.8, 0.2, 1)` với thời lượng ngắn (`--control-time: 160ms`, `--menu-time: 180ms`, `--shell-time: 240ms`). Toàn bộ hiệu ứng tôn trọng `prefers-reduced-motion: reduce`.

## 3. Khung điều hướng và bố cục đáp ứng

Khung ứng dụng trong `frontend/src/components/AppShell.tsx` đáp ứng theo 3 chế độ khung (`app`, `compact`, `focus`) và 3 dải kích thước màn hình (`< 768px`, `768px–1040px`, `> 1040px`):

### Thanh điều hướng trái (Left Rail — từ `768px` trở lên)

- Cố định bên trái với chiều rộng mở rộng `--rail: 248px`, có nút thu gọn xuống `--rail: 100px`. Trạng thái thu gọn được lưu trong `localStorage` tại khóa `triem-ngac-rail-collapsed`.
- Gồm 5 mục chính: **Trang chủ**, **Kho câu hỏi**, **Tạo đề** (mở popover tạo/nhập nhanh), **Nhập tài liệu**, **Lịch sử**, cùng nút **Tài khoản** ở chân rail.
- Thanh nhấn mục đang chọn (`.rail-highlight`) trượt mượt theo vị trí mục hiện tại hoặc mục mở menu.

### Thanh điều hướng đáy (Bottom Bar — di động `< 768px`)

- Thay thế Left Rail trên màn hình nhỏ (`--rail: 0px`), cố định ở đáy màn hình có tính `env(safe-area-inset-bottom)`.
- Gồm 5 mục: **Trang chủ**, **Kho câu hỏi**, **Tạo đề**, **Lịch sử**, **Tài khoản** kèm bong bóng nổi (`.bottom-bubble`) trượt theo tâm mục đang chọn.

### Context Header thông minh và Breadcrumbs

- `#context-header` (`position: sticky; top: 0`) trong `AppShell` và `CompactShell`: tự động ẩn khi cuộn xuống vượt `24px`, hiện lại ngay khi cuộn lên vượt `6px`, khi đổi route, khi mở popover hoặc khi có tiêu điểm bàn phím bên trong.
- Chứa **Breadcrumbs** tự động rút gọn các bước trung gian thành nút `…` khi màn hình nhỏ hơn `768px` hoặc đường dẫn có từ `4` bước trở lên; bấm `…` sẽ mở rộng và chuyển tiêu điểm vào liên kết trung gian đầu tiên.
- Bên phải đặt nút chuyển chủ đề (`ThemeToggle`) và nút mở menu tài khoản nhanh.

### Popover menu, Chế độ tập trung và Footer

- Menu **Tạo đề** và **Tài khoản** hiển thị dạng popover nổi định vị theo nút kích hoạt (rail, header hoặc bottom bar), có thanh highlight di chuyển theo con trỏ/focus và hỗ trợ đầy đủ phím `ArrowUp`, `ArrowDown`, `Home`, `End`, `Escape`, `Tab`.
- **CompactShell / StandaloneLayout:** Dùng cho `/login`, `/register`, `/s/:token`, `/attempts/:attemptId/result`; ẩn Left Rail và Bottom Bar, hiển thị thương hiệu ngay trong Context Header.
- **FocusShell / FocusLayout:** Dùng cho màn làm bài `/attempts/:attemptId`; ẩn toàn bộ điều hướng website, chỉ giữ thanh nhiệm vụ `#header-task`, dải thao tác `#focus-actions` và nút chuyển chủ đề.
- **Chiều rộng nội dung:** Giới hạn khung chung `--shell-max: min(1600px, 100%)`; trang biểu mẫu gọn dùng `.page-narrow` (`max-width: 760px`). Footer chỉ xuất hiện ở trang chủ `/`.

## 4. Phản hồi trạng thái và trải nghiệm ảnh

- **Trình biên tập ảnh:** Nút thêm ảnh hiển thị theo từng vùng (đề bài hoặc từng lựa chọn); ảnh đã lưu hiện thumbnail giữ đúng tỷ lệ kèm số lượng và vùng mở rộng chỉnh sửa. Khi tải ảnh mới hoặc thiếu mô tả thay thế (`alt`), vùng nhập mô tả/báo lỗi tự mở để xử lý trước khi lưu.
- **Ảnh trong bài làm và Dark Mode:** Ảnh không bị đảo màu trong chủ đề tối, hỗ trợ bấm phóng to xem chi tiết và nút thử tải lại khi lỗi mạng.
- **Kết nối và lỗi:** Không hiển thị banner trạng thái kết nối thành công thường trực. `HealthGate` chỉ áp dụng cho các route cần API (trang chủ `/` không bị chặn) và hiển thị thông báo kèm nút **Thử lại** khi mất kết nối.

## 5. Chuyển chủ đề và Khả năng tiếp cận

- Lựa chọn Sáng/Tối lưu trong `localStorage` tại khóa `triem-ngac-theme`; nếu chưa có lựa chọn, hệ thống lấy theo `prefers-color-scheme`.
- Đoạn script khởi tạo trong `frontend/index.html` gán `data-theme` cho `<html>` trước khi React render để hạn chế chớp sáng/tối lúc tải trang. Khi trình duyệt chặn `localStorage`, ứng dụng tự dùng chủ đề mặc định mà không lỗi.
- `ThemeToggle` đồng bộ trạng thái giữa các nút chuyển chủ đề qua sự kiện tùy biến `triem-ngac-theme-changed` và tôn trọng `prefers-reduced-motion`.
- Mọi màn hình có liên kết bỏ qua điều hướng (`Đến nội dung chính` trỏ tới `#noi-dung`), trạng thái `aria-current="page"`, `aria-expanded`, `aria-haspopup`, quản lý tiêu điểm trong hộp thoại (`useModalFocus.ts`) và viền tiêu điểm bàn phím rõ ràng qua `:focus-visible`.
