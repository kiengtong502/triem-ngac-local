# Hệ thống giao diện

Giao diện Triếm Ngặc đi theo phong cách phẳng, độ tương phản rõ và không dùng bóng đổ trang trí (`--shadow: none`). Chủ đề sáng (Đá phiến & Cobalt) dùng nền xám dịu (`#F8FAFC`), bề mặt trắng (`#FFFFFF`), chữ `#0F172A` và màu nhấn xanh Cobalt (`#1D4ED8`). Chủ đề tối (Đen trung tính) dùng nền `#0B0B0C`, bề mặt than `#141415` và `#1D1D1F` không pha ánh xanh, chữ `#F5F5F5` cùng màu nhấn `#2563EB`.

Design tokens đặt trong `frontend/src/styles/tokens.css`, quy tắc bố cục và thành phần nằm trong `frontend/src/styles.css`. Cách phân khung layout theo route xem tại [Kiến trúc hệ thống](architecture.md).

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

Token `--paper` giữ `#FFFFFF` ở cả hai chủ đề để vùng giấy và trang PDF gốc không bị lệch màu. Các alias tương thích trong `tokens.css` (`--bg-canvas`, `--bg-surface`, `--accent`, `--ok-fg`, `--err`, `--radius-sm`, ...) ánh xạ trực tiếp về bộ token chính trên.

## 2. Kiểu chữ, biểu tượng, bo góc và chuyển động

Giao diện dùng Be Vietnam Pro đóng gói ngoại tuyến qua `@fontsource/be-vietnam-pro` (trọng lượng `400`, `500`, `600`, `700`), dự phòng `system-ui, -apple-system, sans-serif`. `--font-mono` kế thừa `--font-sans`. Chữ phụ và meta dùng cỡ `13px`, tiêu đề câu `.q-num` giữ `15px`. Công thức toán học hiển thị bằng KaTeX theo màu chữ hiện hành ở cả hai chủ đề.

Biểu tượng lấy từ Lucide React (thường `18px` đến `21px`, `strokeWidth` từ `1.6` đến `1.75`); nút chỉ có icon đều đi kèm `aria-label`. Logo (`BrandMark` và `frontend/public/favicon.svg`) là biểu tượng trang đề kèm dấu chọn trắng trên nền xanh Cobalt `#1D4ED8`, ghép cùng chữ TRIẾM NGẶC trong `Brand`.

Bo góc dùng bốn mức: `--r-sm` (`8px` cho nút gọn, thẻ nhỏ), `--r-md` (`14px` cho thẻ nội dung, popover, hộp thông báo), `--r-lg` (`18px` cho rail, panel lớn, hộp thoại) và `--r-pill` (`999px` cho badge, pill).

Các thành phần chính được chuẩn hóa kích thước:

- Control chính (`.btn`, `.input`, `.select`, `.search-box`) cao `44px`, bo góc `14px`.
- Thanh tab `.bank-tabs` và `.step-tabs` dùng kiểu segmented control (`15px`, bo góc đồng tâm `10px`).
- Luồng nhập tài liệu dùng stepper vòng tròn 1, 2, 3 có nối bước và dấu tick (`ImportSteps.tsx`).
- Dải `.metric-strip` ở `MyAttempts`, `AttemptResult` và `ExamAnalytics` căn giữa 2 dòng, chiều cao đều khoảng `98px`.

Chuyển động dùng `--ease: cubic-bezier(0.22, 1, 0.36, 1)` và `--ux-ease: cubic-bezier(0.2, 0.8, 0.2, 1)` với thời lượng ngắn (`--control-time: 160ms`, `--menu-time: 180ms`, `--shell-time: 240ms`), tôn trọng `prefers-reduced-motion: reduce`.

## 3. Khung điều hướng và bố cục đáp ứng

Khung ứng dụng trong `frontend/src/components/AppShell.tsx` hỗ trợ 3 chế độ (`app`, `compact`, `focus`) trên 3 dải màn hình (`< 768px`, `768px` đến `1040px`, và `> 1040px`).

### Thanh điều hướng trái (từ `768px` trở lên)

Thanh cố định bên trái rộng `--rail: 248px`, thu gọn được xuống `--rail: 100px` và lưu trạng thái vào `localStorage` (`triem-ngac-rail-collapsed`). Gồm 5 mục chính (Trang chủ, Kho câu hỏi, Tạo đề, Nhập tài liệu, Lịch sử) cùng nút Tài khoản hoặc Dữ liệu & Cài đặt ở chân thanh. Phần nhấn mục đang chọn (`.rail-highlight`) trượt theo vị trí mục hiện hành.

### Thanh điều hướng đáy (di động `< 768px`)

Thay thế thanh trái trên màn hình nhỏ (`--rail: 0px`), cố định ở đáy có tính `env(safe-area-inset-bottom)`, gồm 5 mục (Trang chủ, Kho câu hỏi, Tạo đề, Lịch sử, Tài khoản) với bong bóng `.bottom-bubble` trượt theo mục đang chọn.

### Thanh ngữ cảnh và breadcrumbs

`#context-header` (`position: sticky; top: 0`) trong `AppShell` và `CompactShell` tự ẩn khi cuộn xuống quá `24px`, hiện lại khi cuộn lên quá `6px`, khi đổi route, mở popover hoặc có tiêu điểm bàn phím bên trong. Breadcrumbs tự gộp các bước trung gian thành nút `…` khi màn hình nhỏ hơn `768px` hoặc có từ `4` bước trở lên; bấm `…` sẽ mở rộng và chuyển tiêu điểm vào liên kết trung gian đầu tiên. Bên phải là `ThemeToggle` và nút mở menu tài khoản nhanh.

### Popover menu, chế độ tập trung và footer

Menu Tạo đề và Tài khoản (hoặc Dữ liệu & Cài đặt) hiển thị dạng popover nổi định vị theo nút kích hoạt, hỗ trợ di chuyển bằng phím `ArrowUp`, `ArrowDown`, `Home`, `End`, `Escape`, `Tab`.

`CompactShell` / `StandaloneLayout` dùng cho `/login`, `/register`, `/s/:token` và `/attempts/:attemptId/result` (ẩn thanh điều hướng, đặt thương hiệu trong header). `FocusShell` / `FocusLayout` dùng cho `/attempts/:attemptId` (chỉ giữ `#header-task`, `#focus-actions` và `ThemeToggle`). Chiều rộng khung chung giới hạn ở `--shell-max: min(1600px, 100%)`, trang biểu mẫu gọn dùng `.page-narrow` (`max-width: 760px`), và footer chỉ xuất hiện ở trang chủ `/`.

## 4. Phản hồi trạng thái và trải nghiệm ảnh

Trình biên tập ảnh dùng bố cục 2 cột ngang; `alt` có thể để trống vì nhãn mặc định sẽ được điền lúc lưu và ẩn khỏi `<figcaption>`. Hộp thoại phóng to ảnh `ImageLightboxModal` dùng nền tối phủ toàn màn hình, đặt mô tả ở góc trên trái, nút Vừa khung và đóng ở góc trên phải, cụm `− % +` ở đáy (zoom 50% đến 400%, nhấp đúp, `Ctrl/Cmd+wheel`, phím `+`, `-`, `0`). Ảnh không bị đảo màu ở chủ đề tối.

Ứng dụng không treo banner báo kết nối thành công thường trực. `HealthGate` chỉ bọc các route gọi API (trang chủ `/` không bị chặn) và hiện nút Thử lại khi mất kết nối.

## 5. Chuyển chủ đề và khả năng tiếp cận

Chủ đề Sáng/Tối lưu trong `localStorage` tại `triem-ngac-theme`; nếu chưa có thì lấy theo `prefers-color-scheme`. Script khởi tạo trong `frontend/index.html` gán `data-theme` cho `<html>` trước khi React render để hạn chế chớp màn hình lúc tải trang, và vẫn chạy bình thường khi trình duyệt chặn `localStorage`. `ThemeToggle` đồng bộ qua sự kiện `triem-ngac-theme-changed`.

Các màn hình đều có liên kết bỏ qua điều hướng (`Đến nội dung chính` trỏ tới `#noi-dung`), thuộc tính `aria-current="page"`, `aria-expanded`, `aria-haspopup`, bẫy tiêu điểm cho hộp thoại (`useModalFocus.ts`) và viền `:focus-visible`.
