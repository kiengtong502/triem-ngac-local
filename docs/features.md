# Chức năng sản phẩm và Luồng nghiệp vụ

Tài liệu này mô tả đầy đủ các tính năng hiện hành của **Triếm Ngặc** theo góc nhìn người dùng và quy tắc nghiệp vụ. Phần kiến trúc kỹ thuật xem tại [Kiến trúc hệ thống](architecture.md); quy ước soạn tệp đầu vào xem tại [Quy ước định dạng tệp nhập liệu](import-format.md).

## 1. Trang chủ, Tài khoản và Bản đồ màn hình

- **Trang chủ công khai (`/`):** Giới thiệu quy trình 4 bước sử dụng, hướng dẫn chuẩn bị tài liệu để rà soát nhanh, giải thích sự khác nhau giữa _Bộ câu hỏi_ và _Đề thi_ cùng mục câu hỏi thường gặp. Trang chủ luôn xem được khi chưa đăng nhập và không bị chặn bởi kiểm tra kết nối API.

- **Tài khoản (`/login`, `/register`):** Đăng ký và đăng nhập bằng email, tên hiển thị và mật khẩu. Nếu người dùng mở trực tiếp trang quản lý khi chưa đăng nhập, hệ thống chuyển sang `/login?returnTo=...` và đưa quay lại đúng trang sau khi đăng nhập thành công (mặc định vào `/banks`).

| Đường dẫn                     | Màn hình / Chức năng                                         | Quyền truy cập                    |
| ----------------------------- | ------------------------------------------------------------ | --------------------------------- |
| `/`                           | Trang chủ công khai                                          | Mọi người                         |
| `/login`, `/register`         | Đăng nhập và đăng ký tài khoản                               | Mọi người                         |
| `/banks`                      | Danh sách kho câu hỏi của tôi                                | Yêu cầu đăng nhập                 |
| `/import`                     | Tải tệp câu hỏi hoặc khóa đáp án                             | Yêu cầu đăng nhập                 |
| `/imports/:jobId`             | Tiến độ nhập liệu, kết quả phân tích và khay ảnh từ tài liệu | Yêu cầu đăng nhập                 |
| `/banks/:bankId`              | Không gian rà soát & biên tập kho câu hỏi                    | Yêu cầu đăng nhập                 |
| `/banks/:bankId/exams`        | Danh sách đề thi thuộc kho                                   | Yêu cầu đăng nhập                 |
| `/exams/:examId`              | Cấu hình, kiểm tra, công bố và chia sẻ đề thi                | Yêu cầu đăng nhập                 |
| `/exams/:examId/analytics`    | Thống kê kết quả theo lượt, chương và từng câu hỏi           | Yêu cầu đăng nhập                 |
| `/my-attempts`                | Lịch sử các lượt làm bài cá nhân                             | Yêu cầu đăng nhập                 |
| `/s/:token`                   | Cổng vào đề thi chia sẻ                                      | Theo chế độ truy cập của liên kết |
| `/attempts/:attemptId`        | Màn làm bài (Focus Mode)                                     | Người sở hữu lượt làm             |
| `/attempts/:attemptId/result` | Trang kết quả, xem đáp án/lời giải và làm lại câu sai        | Người sở hữu lượt làm hoặc chủ đề |

## 2. Nhập tài liệu, Công thức toán học và Ghép đáp án

- **Nhập đa định dạng:** Hỗ trợ tải lên tệp PDF có lớp văn bản, DOCX, Markdown và TXT (UTF-8) với hai vai trò: _Tài liệu câu hỏi_ hoặc _Khóa đáp án_. Tác vụ chạy nền qua worker có lưu tiến độ và hỗ trợ bấm **Thử lại** nếu gặp gián đoạn.

- **Công thức toán học:** Công thức Word Equation (OMML) trong tệp DOCX được tự động chuyển sang LaTeX khi nhập liệu; mọi công thức LaTeX (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`) được kết xuất trực tiếp bằng **KaTeX** xuyên suốt quá trình biên tập, xem trước và làm bài.

- **Tự động ghép đáp án cuối DOCX:** Khi tải tệp câu hỏi DOCX có kèm bảng đáp án ở cuối tài liệu, hệ thống tự động đối chiếu và điền đáp án ngay trong lượt nhập.

- **Đối chiếu nguồn và khối chưa phân loại:** Trong màn biên tập, người tạo có thể mở bảng nguồn để xem khối văn bản gốc hoặc ảnh trang PDF tương ứng với từng câu hỏi, đồng thời kiểm tra danh sách các khối chưa phân loại (`UnclassifiedPanel`) để không bỏ sót nội dung.

- **Ghép khóa đáp án riêng và hoàn tác:** Tệp khóa đáp án tải lên riêng đi qua màn xem trước (`MergeReview`) phân loại rõ từng câu: _khớp_, _chưa rõ_ hoặc _xung đột_. Sau khi chọn cách xử lý và áp dụng, thao tác được lưu lịch sử để xem trước và hoàn tác (`UndoReview`) có kiểm tra xung đột nếu câu đã bị sửa sau đó.

## 3. Quản lý và Biên tập kho câu hỏi

- **Tổ chức theo chương:** Mỗi bộ câu hỏi (`Bank`) chứa danh sách chương (`Chapter`) và câu hỏi (`Question`). Mỗi câu tách biệt hai chỉ số: **vị trí hiện hành trong kho (`bank_position`)** đánh số liên tục theo thứ tự hiện tại và **số câu gốc (`source_number`)** giữ nguyên theo tài liệu nguồn để đối chiếu.

- **Biên tập và tạo thủ công:** Tạo câu hỏi mới từ đầu, sửa đề bài, lựa chọn, đáp án đúng, lời giải và xử lý các cảnh báo (`missing_answer`, `answer_conflict`, ...).

- **Sắp xếp và xóa an toàn:**
  - Hỗ trợ chèn câu/chương trước hoặc sau vị trí chỉ định, di chuyển lên/xuống trong toàn chương (xuyên qua ranh giới phân trang) và xóa có hộp thoại xác nhận.

  - Khi xóa chương đang có câu hỏi, hệ thống yêu cầu chọn rõ **chuyển toàn bộ câu sang cuối một chương khác cùng kho** hoặc **xóa kèm câu** (không mặc định chọn xóa câu). Cho phép xóa cả chương cuối để kho rỗng.

  - Xóa câu hoặc chương chỉ tác động bản nháp hiện hành; tài liệu nguồn, ảnh tài sản và toàn bộ phiên bản đề/lượt làm đã công bố trước đó vẫn được bảo toàn.

- **Gộp/tách câu và Bản xem sạch:** Cho phép gộp hoặc tách câu hỏi thuần văn bản (chủ động chặn nếu câu được chọn đang gắn ảnh để tránh mất liên kết). Chế độ **Bản xem sạch** hiển thị câu hỏi giống góc nhìn thí sinh, đã loại bỏ bằng chứng đáp án ở tầng chữ và định dạng.

## 4. Ảnh câu hỏi thủ công và Khay ảnh từ tài liệu

- **Gắn ảnh thủ công:** Người tạo có thể tải nhiều ảnh (PNG, JPEG, WebP tĩnh) vào sau phần chữ của đề bài hoặc từng lựa chọn, đổi thứ tự, sửa mô tả thay thế (`alt`, bắt buộc 1–500 ký tự) và gỡ ảnh. Câu hỏi hoặc lựa chọn chỉ gồm hình ảnh vẫn hợp lệ.

- **Tự động gắn ảnh từ DOCX/PDF:** Khi nhập tài liệu có hình ảnh, các ảnh có liên kết vị trí rõ ràng (ảnh nội tuyến trong đề, gắn liền nhãn lựa chọn, nằm trong ô bảng, ảnh dùng chung nhiều câu hoặc ảnh tiếp nối trang) được tự động gắn vào đúng câu/lựa chọn.

- **Khay rà soát và Cắt vùng PDF:** Những hình ảnh còn lại (ảnh nổi, textbox DOCX, vùng hình chưa rõ ranh giới) nằm trong khay **Ảnh từ tài liệu** để người tạo chọn đích (một ảnh có thể gắn cho nhiều câu/lựa chọn), nhập mô tả rồi xác nhận hoặc bỏ qua. Với tệp PDF, người tạo có thể kéo chọn trực tiếp một vùng hình trên trang PDF (`PdfRegionPicker`) để cắt thành ảnh mới.

- **Hiển thị ổn định khi làm bài:** Ảnh đi theo UUID lựa chọn nên giữ đúng vị trí khi đảo đáp án, không bị đảo màu ở chế độ tối, hỗ trợ bấm phóng to xem chi tiết và thử tải lại nếu mất mạng.

## 5. Tạo đề, Công bố và Các chế độ ôn tập

- **Phạm vi đề thi:** Chọn **toàn bộ kho**, **một chương** hoặc **đề trộn nhiều chương** (phân bổ theo số lượng hoặc tỷ lệ từng chương, tự chuẩn hóa khi lưu).

- **Ba chế độ chọn câu (`draw_mode`):**
  1. **Cố định (`fixed`):** Mọi lượt làm sử dụng cùng một tập câu hỏi đã chốt.

  2. **Bốc mới mỗi lượt (`per_attempt`):** Mỗi lượt mới rút ngẫu nhiên lại từ nhóm câu đã công bố.

  3. **Không lặp câu giữa các lượt (`non_repeating`):** Chỉ rút các câu chưa gặp trong vòng ôn hiện tại của từng người làm trên cùng phiên bản đề. Ví dụ kho 48 câu, mỗi lượt 20 câu sẽ chia thành các lượt 20 / 20 / 8 câu và tính điểm theo số câu thực tế của từng lượt. Với đề trộn, hệ thống ưu tiên đúng phân bổ chương rồi lấy bù từ các chương có phân bổ dương còn câu chưa gặp.

- **Lặp lại câu sai trong vòng ôn (`repeat_wrong_in_round`):** Tùy chọn đi kèm chế độ `non_repeating`. Khi bật, chỉ các câu đã trả lời **đúng** mới được tính là hoàn thành trong vòng ôn; các câu làm sai hoặc bỏ trống tiếp tục quay lại ở lượt sau cho tới khi người học làm đúng.

- **Chủ động mở vòng ôn mới:** Khi đã làm hết toàn bộ câu trong vòng ôn hiện tại và không còn lượt nào đang làm dở, người học có thể bấm **Bắt đầu vòng ôn mới** để ôn lại từ đầu mà vẫn giữ nguyên lịch sử, điểm số và giới hạn lượt của các vòng trước.

- **Khóa đảo thứ tự và Công bố bất biến:** Hỗ trợ đảo câu hỏi/lựa chọn có kiểm soát (khóa các câu hoặc lựa chọn mà thứ tự A/B/C/D mang ý nghĩa cố định). Khi bấm **Công bố**, hệ thống kiểm tra tính hợp lệ và tạo phiên bản bất biến; mọi chỉnh sửa sau đó trong kho không làm ảnh hưởng phiên bản đã phát hành.

## 6. Làm bài (Focus Mode), Kết quả và Làm lại câu sai

- **Hai chế độ làm bài:**
  - **Luyện tập:** Cho phép bấm kiểm tra đúng/sai ngay ở từng câu trong lúc làm bài.

  - **Kiểm tra:** Chấm điểm toàn bài sau khi nộp.

- **Thời gian và quản lý phiên:** Hỗ trợ đặt thời lượng (máy chủ giữ mốc hết hạn và tự động nộp/chấm khi hết giờ) và giới hạn số lượt làm. Tải lại trang sẽ tiếp tục đúng lượt đang làm còn hiệu lực.

- **Trải nghiệm làm bài tập trung:** Màn làm bài dùng Focus Mode không có menu điều hướng website; câu trả lời lưu ngay theo UUID lựa chọn, kèm bảng điều hướng số câu và công thức KaTeX/hình ảnh rõ nét.

- **Trang kết quả và Làm lại câu sai:** Hiển thị điểm, đáp án đúng và lời giải theo cấu hình của chủ đề. Nếu đề cho phép xem đáp án đúng, người làm còn lượt hợp lệ và có ít nhất một câu sai hoặc bỏ trống, nút **Làm lại các câu sai** cho phép mở ngay một lượt làm mới chỉ tập trung vào những câu vừa làm sai/bỏ trống đó.

## 7. Chia sẻ đề và Thống kê

- **Liên kết chia sẻ (`/s/:token`):** Chỉ tạo cho đề đã công bố hợp lệ. Chủ đề có thể bật/tắt liên kết hoặc thu hồi và xoay sang token mới bất kỳ lúc nào (liên kết cũ bị vô hiệu hóa ngay đối với lượt mới).

- **Ba chế độ truy cập:**
  1. **Cần đăng nhập:** Yêu cầu tài khoản; giới hạn lượt và tiến độ vòng ôn gắn theo tài khoản.

  2. **Bắt buộc nhập tên:** Không cần tài khoản; nhập tên hiển thị trước khi vào bài; lượt làm và tiến độ gắn theo cookie trình duyệt đã ký.

  3. **Ẩn danh:** Vào làm bài ngay; lượt làm và tiến độ gắn theo cookie trình duyệt đã ký.
     _(Lưu ý: ở hai chế độ không đăng nhập, xóa cookie hoặc đổi trình duyệt/thiết bị sẽ tạo danh tính khách mới.)_

- **Lịch sử cá nhân (`/my-attempts`):** Tài khoản đã đăng nhập xem lại toàn bộ các lượt đã làm và đang làm của mình.

- **Phân tích kết quả (`/exams/:examId/analytics`):** Dành cho chủ đề, tổng hợp số lượt làm, trạng thái, thời gian, điểm số; thống kê chi tiết theo từng chương và từng câu hỏi (số lần xuất hiện, số lượt đúng/sai/bỏ trống, tỷ lệ đúng và phân bố lựa chọn). Hỗ trợ bật/tắt bộ lọc bao gồm lượt tự làm của chủ đề.
