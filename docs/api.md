# Tài liệu API (REST `/api/v1`)

API của Triếm Ngặc xây dựng trên FastAPI dưới tiền tố `/api/v1`, giao tiếp bằng JSON (ngoại trừ các endpoint tải tệp `multipart/form-data` và trả ảnh nhị phân `image/png`). Khi chạy cục bộ ở cổng `4306` (`start.bat`), bạn có thể mở Swagger UI tại `http://127.0.0.1:4306/docs` hoặc xem schema gốc tại `/openapi.json`.

Kiểu TypeScript trên frontend (`frontend/src/api/types.ts`) sinh tự động từ OpenAPI:

```
cd backend && .venv/bin/python -m app.export_openapi
cd ../frontend && npm run api:types

```

## 1. Xác thực, cookie và bảo vệ yêu cầu

| Cơ chế                 | Chi tiết                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cookie phiên tài khoản | Tên `triem_ngac_session` (`HttpOnly`, `Secure` theo `COOKIE_SECURE`). Cơ sở dữ liệu chỉ lưu hash SHA-256 của token cùng hạn `SESSION_TTL_DAYS` (mặc định 14 ngày). |
| Cookie khách làm bài   | Tên `triem_ngac_taker`, định dạng `<uuid>.<hmac-sha256>` ký bằng `SESSION_SECRET`, dùng để nhận diện người làm ở chế độ chia sẻ Nhập tên hoặc Ẩn danh.             |
| Kiểm tra Origin        | Mọi yêu cầu ghi có header `Origin` đều đối chiếu với `ALLOWED_ORIGINS`; sai nguồn trả về `403` (`code: "invalid_origin"`).                                         |
| Kiểm tra Host          | `TrustedHostMiddleware` chỉ cho phép `localhost`, `127.0.0.1` (và `testserver` khi chạy test).                                                                     |

Ở chế độ mặc định `AUTH_MODE=local` (một người dùng offline), backend tự gắn tài khoản cục bộ nên các route đánh dấu "Đăng nhập" không đòi người dùng phải qua `/login`. Khi chuyển sang `AUTH_MODE=multi_user`, cơ chế cookie phiên ở bảng trên được áp dụng.

Quy ước cột Quyền trong các bảng endpoint:

- Công khai: không cần đăng nhập.
- Đăng nhập: cần phiên `triem_ngac_session` hợp lệ (ở `multi_user`), và các endpoint quản lý kiểm tra thêm `owner_id`.
- Người dùng / Khách: chấp nhận phiên tài khoản hoặc cookie khách `triem_ngac_taker` tùy chế độ truy cập của đề.

## 2. Cấu trúc phản hồi lỗi chuẩn

Mọi lỗi nghiệp vụ, xác thực và hệ thống đều trả theo `ErrorResponse`:

```
{
  "code": "validation_error",
  "message": "Invalid request",
  "details": []
}

```

| Mã HTTP | Ý nghĩa thường gặp                                                                                                             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `401`   | Chưa đăng nhập hoặc phiên đã hết hạn/thu hồi                                                                                   |
| `403`   | Không có quyền truy cập tài nguyên hoặc `invalid_origin`                                                                       |
| `404`   | Không tìm thấy tài nguyên (`not_found`)                                                                                        |
| `409`   | Xung đột `revision` (dữ liệu đã thay đổi ở nơi khác) hoặc xung đột trạng thái nghiệp vụ                                        |
| `413`   | Tệp hoặc ảnh vượt giới hạn dung lượng (`upload_too_large`)                                                                     |
| `422`   | Lỗi dữ liệu đầu vào (`validation_error`); riêng `/api/v1/auth/*` tự loại bỏ trường `input` khỏi `details` để tránh lộ mật khẩu |
| `503`   | Không kết nối được cơ sở dữ liệu (`database_unavailable`)                                                                      |

## 3. Danh mục endpoints

### 3.1. Sức khỏe và hệ thống cục bộ (3 endpoints)

| Phương thức | Đường dẫn                | Mã    | Quyền     | Mô tả                                                                            |
| ----------- | ------------------------ | ----- | --------- | -------------------------------------------------------------------------------- |
| `GET`       | `/api/v1/health`         | `200` | Công khai | Kiểm tra trạng thái API và kết nối cơ sở dữ liệu (`SELECT 1`)                    |
| `GET`       | `/api/v1/system/storage` | `200` | Công khai | Trả `auth_mode`, loại/tên/dung lượng file SQLite và số lượng kho, câu hỏi, đề    |
| `GET`       | `/api/v1/system/backup`  | `200` | Đăng nhập | Tải bản sao lưu nhất quán của SQLite (`sqlite3.backup()`, trả `501` nếu không phải SQLite) |

### 3.2. Xác thực và tài khoản (`auth`, 4 endpoints)

| Phương thức | Đường dẫn               | Mã    | Quyền     | Mô tả                                                                     |
| ----------- | ----------------------- | ----- | --------- | ------------------------------------------------------------------------- |
| `POST`      | `/api/v1/auth/register` | `201` | Công khai | Đăng ký tài khoản mới (email, tên hiển thị, mật khẩu) và cấp cookie phiên |
| `POST`      | `/api/v1/auth/login`    | `200` | Công khai | Đăng nhập bằng email/mật khẩu và cấp cookie phiên                         |
| `POST`      | `/api/v1/auth/logout`   | `204` | Công khai | Thu hồi phiên hiện tại và xóa cookie phiên                                |
| `GET`       | `/api/v1/auth/me`       | `200` | Đăng nhập | Lấy thông tin tài khoản đang đăng nhập                                    |

### 3.3. Kho câu hỏi, chương và câu hỏi (`library`, 18 endpoints)

| Phương thức | Đường dẫn                         | Mã    | Quyền     | Mô tả                                                                       |
| ----------- | --------------------------------- | ----- | --------- | --------------------------------------------------------------------------- |
| `GET`       | `/api/v1/banks`                   | `200` | Đăng nhập | Liệt kê danh sách kho câu hỏi của người dùng                                |
| `POST`      | `/api/v1/banks`                   | `200` | Đăng nhập | Tạo kho câu hỏi mới                                                         |
| `GET`       | `/api/v1/banks/{id}`              | `200` | Đăng nhập | Xem chi tiết kho cùng danh sách chương và số lượng câu                      |
| `PATCH`     | `/api/v1/banks/{id}`              | `200` | Đăng nhập | Đổi tên/cập nhật thông tin kho (kiểm tra `revision`)                        |
| `DELETE`    | `/api/v1/banks/{id}`              | `204` | Đăng nhập | Xóa kho và dọn các tệp nguồn/ảnh đã xác minh sau khi commit DB              |
| `POST`      | `/api/v1/banks/{id}/chapters`     | `200` | Đăng nhập | Tạo chương mới trong kho (hỗ trợ chèn theo vị trí/UUID)                     |
| `PATCH`     | `/api/v1/chapters/{id}`           | `200` | Đăng nhập | Đổi tên chương                                                              |
| `POST`      | `/api/v1/chapters/{id}/move`      | `200` | Đăng nhập | Di chuyển thứ tự chương trong kho                                           |
| `DELETE`    | `/api/v1/chapters/{id}`           | `200` | Đăng nhập | Xóa chương (chọn chuyển câu sang chương khác hoặc xóa kèm câu)              |
| `GET`       | `/api/v1/banks/{id}/questions`    | `200` | Đăng nhập | Lấy danh sách câu hỏi trong kho (lọc theo chương/trạng thái, phân trang)    |
| `POST`      | `/api/v1/banks/{id}/questions`    | `200` | Đăng nhập | Tạo câu hỏi thủ công (hỗ trợ chèn trước/sau câu khác)                       |
| `GET`       | `/api/v1/questions/{id}`          | `200` | Đăng nhập | Xem chi tiết câu hỏi, lựa chọn, ảnh, nguồn và cảnh báo                      |
| `PUT`       | `/api/v1/questions/{id}`          | `200` | Đăng nhập | Cập nhật nội dung, lựa chọn, đáp án, ảnh và lời giải (kiểm tra `revision`)  |
| `DELETE`    | `/api/v1/questions/{id}`          | `200` | Đăng nhập | Xóa câu hỏi khỏi bản nháp hiện hành                                         |
| `POST`      | `/api/v1/questions/{id}/move`     | `200` | Đăng nhập | Di chuyển câu hỏi lên/xuống hoặc sang chương khác                           |
| `GET`       | `/api/v1/questions/{id}/position` | `200` | Đăng nhập | Đọc vị trí hiện hành của câu trên toàn chương để điều hướng qua phân trang  |
| `GET`       | `/api/v1/questions/{id}/preview`  | `200` | Đăng nhập | Lấy bản xem sạch của câu hỏi (đã loại dấu hiệu đáp án ở tầng chữ/định dạng) |
| `POST`      | `/api/v1/banks/{id}/restructure`  | `200` | Đăng nhập | Gộp hoặc tách câu hỏi thuần văn bản (chặn nếu câu đang gắn ảnh)             |

### 3.4. Ảnh câu hỏi thủ công (`library/image_routes`, 2 endpoints)

| Phương thức | Đường dẫn                   | Mã    | Quyền     | Mô tả                                                           |
| ----------- | --------------------------- | ----- | --------- | --------------------------------------------------------------- |
| `POST`      | `/api/v1/banks/{id}/images` | `201` | Đăng nhập | Tải lên ảnh PNG/JPEG/WebP tĩnh vào kho, chuẩn hóa thành PNG     |
| `GET`       | `/api/v1/images/{id}`       | `200` | Đăng nhập | Đọc tệp ảnh của chủ kho (`image/png`, có kiểm tra quyền sở hữu) |

### 3.5. Nhập tài liệu, nguồn và ghép đáp án (`imports`, 11 endpoints)

| Phương thức | Đường dẫn                                    | Mã    | Quyền     | Mô tả                                                                     |
| ----------- | -------------------------------------------- | ----- | --------- | ------------------------------------------------------------------------- |
| `POST`      | `/api/v1/imports`                            | `202` | Đăng nhập | Tải tệp (`questions` hoặc `answer_key`) và đẩy tác vụ vào hàng đợi worker |
| `GET`       | `/api/v1/imports/{id}`                       | `200` | Đăng nhập | Xem trạng thái, tiến độ, lỗi và tổng hợp kết quả tác vụ nhập              |
| `GET`       | `/api/v1/banks/{id}/imports`                 | `200` | Đăng nhập | Liệt kê lịch sử các tác vụ nhập của kho                                   |
| `POST`      | `/api/v1/imports/{id}/retry`                 | `202` | Đăng nhập | Chạy lại tác vụ nhập bị lỗi hoặc gián đoạn                                |
| `GET`       | `/api/v1/banks/{id}/unclassified`            | `200` | Đăng nhập | Lấy các khối văn bản chưa phân loại được trong kho                        |
| `GET`       | `/api/v1/sources/{id}/blocks`                | `200` | Đăng nhập | Xem các khối nguồn trích xuất từ tài liệu để đối chiếu                    |
| `GET`       | `/api/v1/sources/{id}/pages/{page}.png`      | `200` | Đăng nhập | Kết xuất ảnh trang PDF nguồn phục vụ đối chiếu và chọn vùng cắt           |
| `POST`      | `/api/v1/banks/{id}/merge-preview`           | `200` | Đăng nhập | Xem trước kết quả đối chiếu khóa đáp án với câu hỏi trong kho             |
| `POST`      | `/api/v1/banks/{id}/merge`                   | `200` | Đăng nhập | Áp dụng ghép khóa đáp án theo lựa chọn xử lý của người dùng               |
| `POST`      | `/api/v1/merge-operations/{id}/undo-preview` | `200` | Đăng nhập | Xem trước hoàn tác một lần ghép đáp án và kiểm tra xung đột chỉnh sửa     |
| `POST`      | `/api/v1/merge-operations/{id}/undo`         | `200` | Đăng nhập | Thực thi hoàn tác một lần ghép đáp án                                     |

### 3.6. Ảnh trích xuất từ tài liệu (`imports/image_routes`, 3 endpoints)

| Phương thức | Đường dẫn                                | Mã    | Quyền     | Mô tả                                                                                 |
| ----------- | ---------------------------------------- | ----- | --------- | ------------------------------------------------------------------------------------- |
| `GET`       | `/api/v1/imports/{id}/images`            | `200` | Đăng nhập | Lấy danh sách ứng viên ảnh trong khay rà soát và trạng thái quét                      |
| `POST`      | `/api/v1/imports/{id}/image-resolutions` | `200` | Đăng nhập | Xác nhận gắn đích hoặc bỏ qua ứng viên ảnh theo lô (có idempotency & khóa `revision`) |
| `POST`      | `/api/v1/imports/{id}/image-crops`       | `200` | Đăng nhập | Cắt vùng ảnh thủ công từ trang PDF nguồn (150 DPI) và đưa vào khay/gắn đích           |

### 3.7. Đề thi (`exams`, 7 endpoints)

| Phương thức | Đường dẫn                       | Mã    | Quyền     | Mô tả                                                                                        |
| ----------- | ------------------------------- | ----- | --------- | -------------------------------------------------------------------------------------------- |
| `GET`       | `/api/v1/banks/{bank_id}/exams` | `200` | Đăng nhập | Liệt kê danh sách đề thi thuộc kho                                                           |
| `POST`      | `/api/v1/banks/{bank_id}/exams` | `201` | Đăng nhập | Tạo đề thi nháp mới                                                                          |
| `GET`       | `/api/v1/exams/{id}`            | `200` | Đăng nhập | Xem cấu hình chi tiết đề thi và phiên bản đã công bố                                         |
| `PATCH`     | `/api/v1/exams/{id}`            | `200` | Đăng nhập | Cập nhật phạm vi, phân bổ chương, chế độ chọn câu, `repeat_wrong_in_round`, cài đặt hiển thị |
| `DELETE`    | `/api/v1/exams/{id}`            | `204` | Đăng nhập | Xóa đề thi cùng các phiên bản và lượt làm liên quan                                          |
| `POST`      | `/api/v1/exams/{id}/validate`   | `200` | Đăng nhập | Kiểm tra tính hợp lệ của cấu hình đề trước khi công bố                                       |
| `POST`      | `/api/v1/exams/{id}/publish`    | `200` | Đăng nhập | Công bố phiên bản đề bất biến (`exam_versions`)                                              |

### 3.8. Chia sẻ và lịch sử cá nhân (`sharing`, 6 endpoints)

| Phương thức | Đường dẫn                         | Mã    | Quyền              | Mô tả                                                                          |
| ----------- | --------------------------------- | ----- | ------------------ | ------------------------------------------------------------------------------ |
| `GET`       | `/api/v1/exams/{id}/share-link`   | `200` | Đăng nhập          | Lấy thông tin liên kết chia sẻ hiện hành của đề                                |
| `POST`      | `/api/v1/exams/{id}/share-link`   | `200` | Đăng nhập          | Tạo mới hoặc xoay (thu hồi token cũ và cấp token mới) liên kết chia sẻ         |
| `PATCH`     | `/api/v1/exams/{id}/share-link`   | `200` | Đăng nhập          | Bật hoặc tắt liên kết chia sẻ hiện tại                                         |
| `GET`       | `/api/v1/shared/{token}`          | `200` | Người dùng / Khách | Lấy thông tin đề công khai, chế độ truy cập và tiến độ lượt làm theo danh tính |
| `POST`      | `/api/v1/shared/{token}/attempts` | `200` | Người dùng / Khách | Bắt đầu hoặc tiếp tục lượt làm từ liên kết chia sẻ                             |
| `GET`       | `/api/v1/my/attempts`             | `200` | Đăng nhập          | Xem lịch sử các lượt làm bài cá nhân của tài khoản đang đăng nhập              |

### 3.9. Lượt làm bài và làm lại câu sai (`attempts`, 11 endpoints)

| Phương thức | Đường dẫn                                                 | Mã    | Quyền              | Mô tả                                                                                      |
| ----------- | --------------------------------------------------------- | ----- | ------------------ | ------------------------------------------------------------------------------------------ |
| `POST`      | `/api/v1/exams/{id}/attempts`                             | `200` | Đăng nhập          | Chủ đề bắt đầu lượt tự ôn/làm thử hoặc mở vòng ôn mới (`non_repeating`)                    |
| `GET`       | `/api/v1/exams/{id}/draw-progress`                        | `200` | Đăng nhập          | Xem tiến độ tổng hợp vòng ôn không lặp của chủ đề                                          |
| `GET`       | `/api/v1/exams/{id}/attempts`                             | `200` | Đăng nhập          | Liệt kê danh sách lượt làm của một đề thi                                                  |
| `GET`       | `/api/v1/attempts/{id}`                                   | `200` | Người dùng / Khách | Lấy đề bài snapshot, lựa chọn hiện tại và thời gian còn lại của lượt làm                   |
| `PUT`       | `/api/v1/attempts/{id}/answers/{item_id}`                 | `200` | Người dùng / Khách | Lưu hoặc xóa lựa chọn đã chọn (theo `selected_choice_id` UUID)                             |
| `POST`      | `/api/v1/attempts/{id}/items/{item_id}/check`             | `200` | Người dùng / Khách | Kiểm tra ngay đúng/sai một câu (chỉ khả dụng ở chế độ luyện tập)                           |
| `POST`      | `/api/v1/attempts/{id}/submit`                            | `200` | Người dùng / Khách | Nộp bài và chấm điểm lượt làm                                                              |
| `GET`       | `/api/v1/attempts/{id}/result`                            | `200` | Người dùng / Khách | Xem kết quả lượt làm theo cấu hình hiển thị (kèm `can_retry_wrong` và `retry_wrong_count`) |
| `GET`       | `/api/v1/attempts/{id}/creator-result`                    | `200` | Người dùng / Khách | Chủ sở hữu đề xem đầy đủ chi tiết bài làm của thí sinh                                     |
| `POST`      | `/api/v1/attempts/{id}/retry-wrong`                       | `200` | Người dùng / Khách | Tạo lượt làm mới chỉ gồm các câu sai hoặc bỏ trống từ lượt đã nộp                          |
| `GET`       | `/api/v1/attempts/{id}/items/{item_id}/images/{asset_id}` | `200` | Người dùng / Khách | Đọc ảnh thuộc đúng câu hỏi đã cấp trong snapshot lượt làm                                  |

### 3.10. Thống kê (`analytics`, 1 endpoint)

| Phương thức | Đường dẫn                           | Mã    | Quyền     | Mô tả                                                                                                 |
| ----------- | ----------------------------------- | ----- | --------- | ----------------------------------------------------------------------------------------------------- |
| `GET`       | `/api/v1/exams/{exam_id}/analytics` | `200` | Đăng nhập | Tổng hợp số lượt, điểm, thời gian, phân tích theo chương và từng câu hỏi (hỗ trợ lọc lượt của chủ đề) |
