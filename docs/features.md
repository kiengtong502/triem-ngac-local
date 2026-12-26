# Chức năng sản phẩm và luồng nghiệp vụ

Kiến trúc kỹ thuật xem tại [Kiến trúc hệ thống](architecture.md), quy ước tệp đầu vào xem tại [Quy ước định dạng tệp nhập liệu](import-format.md).

## 1. Trang chủ, tài khoản và bản đồ màn hình

Trang chủ (`/`) giới thiệu quy trình 4 bước, hướng dẫn chuẩn bị tệp nhập, phân biệt Bộ câu hỏi với Đề thi và phần câu hỏi thường gặp. Trang này luôn mở được mà không phụ thuộc trạng thái API.

Ở chế độ mặc định `AUTH_MODE=local` (1 người dùng cục bộ), ứng dụng mở thẳng khu vực quản lý; menu góc dưới trái là Dữ liệu & Cài đặt (xem dung lượng DB, tải bản sao lưu SQLite, đổi chủ đề sáng/tối). Khi bật `AUTH_MODE=multi_user`, `/login` và `/register` dùng email, tên hiển thị và mật khẩu, tự chuyển lại đúng trang qua `returnTo` sau khi đăng nhập.

| Đường dẫn                     | Màn hình / Chức năng                                         | Quyền truy cập                    |
| ----------------------------- | ------------------------------------------------------------ | --------------------------------- |
| `/`                           | Trang chủ công khai                                          | Mọi người                         |
| `/login`, `/register`         | Đăng nhập và đăng ký tài khoản                               | Mọi người                         |
| `/banks`                      | Danh sách kho câu hỏi của tôi                                | Yêu cầu đăng nhập                 |
| `/import`                     | Tải tệp câu hỏi hoặc khóa đáp án                             | Yêu cầu đăng nhập                 |
| `/imports/:jobId`             | Tiến độ nhập liệu, kết quả phân tích và khay ảnh từ tài liệu | Yêu cầu đăng nhập                 |
| `/banks/:bankId`              | Không gian rà soát và biên tập kho câu hỏi                   | Yêu cầu đăng nhập                 |
| `/banks/:bankId/exams`        | Danh sách đề thi thuộc kho                                   | Yêu cầu đăng nhập                 |
| `/exams/:examId`              | Cấu hình, kiểm tra, công bố và chia sẻ đề thi                | Yêu cầu đăng nhập                 |
| `/exams/:examId/analytics`    | Thống kê kết quả theo lượt, chương và từng câu hỏi           | Yêu cầu đăng nhập                 |
| `/my-attempts`                | Lịch sử các lượt làm bài cá nhân                             | Yêu cầu đăng nhập                 |
| `/s/:token`                   | Cổng vào đề thi chia sẻ                                      | Theo chế độ truy cập của liên kết |
| `/attempts/:attemptId`        | Màn làm bài (Focus Mode)                                     | Người sở hữu lượt làm             |
| `/attempts/:attemptId/result` | Trang kết quả, xem đáp án/lời giải và làm lại câu sai        | Người sở hữu lượt làm hoặc chủ đề |

## 2. Nhập tài liệu, công thức toán học và ghép đáp án

Người dùng có thể tải tệp PDF có lớp văn bản, DOCX, Markdown và TXT (UTF-8) theo một trong hai vai trò: Tài liệu câu hỏi hoặc Khóa đáp án. Tác vụ chạy nền qua worker có lưu tiến độ và cho phép bấm Thử lại nếu bị gián đoạn.

Công thức Word Equation (OMML) trong file DOCX được chuyển sang LaTeX lúc nhập liệu; mọi biểu thức LaTeX (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`) hiển thị bằng KaTeX trong lúc biên tập, xem trước và làm bài. Nếu tệp DOCX câu hỏi có bảng đáp án ở cuối, hệ thống tự đối chiếu và điền đáp án trong cùng lượt nhập.

Trong màn biên tập, bảng nguồn cho phép đối chiếu từng câu với khối văn bản gốc hoặc ảnh trang PDF tương ứng, kèm danh sách các khối chưa phân loại (`UnclassifiedPanel`) để tránh sót nội dung. Với khóa đáp án tải lên riêng, màn `MergeReview` phân loại từng câu thành khớp, chưa rõ hoặc xung đột; sau khi áp dụng, bạn có thể xem trước và hoàn tác qua `UndoReview` (có kiểm tra nếu câu hỏi đã bị sửa sau đó).

## 3. Quản lý và biên tập kho câu hỏi

Mỗi bộ câu hỏi (`Bank`) chứa các chương (`Chapter`) và câu hỏi (`Question`). Mỗi câu giữ riêng hai chỉ số: vị trí hiện hành trong kho (`bank_position`) đánh số liên tục và số câu gốc (`source_number`) theo tài liệu nguồn để tiện đối chiếu.

Bạn có thể tạo câu mới thủ công, sửa đề bài, lựa chọn, đáp án đúng, lời giải và xử lý các cảnh báo như `missing_answer` hay `answer_conflict`. Thao tác sắp xếp hỗ trợ chèn câu hoặc chương trước/sau một vị trí, di chuyển lên/xuống xuyên qua ranh giới phân trang và xóa có hộp thoại xác nhận. Khi xóa chương đang có câu hỏi, hệ thống buộc chọn rõ giữa chuyển toàn bộ câu sang cuối chương khác cùng kho hoặc xóa kèm câu (không chọn sẵn xóa câu). Việc xóa câu hay chương chỉ ảnh hưởng bản nháp hiện tại, không tác động tới tài liệu nguồn, ảnh tài sản hay các đề và lượt làm đã công bố.

Ô tìm kiếm `#question-search` hỗ trợ gõ số câu (`12`, `Câu 113`) hoặc từ khóa, tự tải lười các trang, hiển thị danh sách gợi ý `Câu X · Trang Y`, bấm vào sẽ chuyển tới đúng trang, cuộn tới câu đích và tô sáng tạm thời. Breadcrumb trên `/banks/:bankId` hiển thị trực tiếp tên bộ câu hỏi (`bank.title`, rút gọn bằng dấu chấm lửng khi dài). Chế độ Bản xem sạch hiển thị câu hỏi giống góc nhìn người làm bài, đã bỏ dấu hiệu đáp án ở tầng chữ và định dạng. Hai nút mở hộp thoại Gộp/tách câu hỏi đã được gỡ khỏi `ReviewWorkspace`.

## 4. Ảnh câu hỏi và khay ảnh từ tài liệu

Khi thêm ảnh thủ công (PNG, JPEG, WebP tĩnh), bạn có thể gắn nhiều ảnh vào đề bài hoặc từng lựa chọn, đổi thứ tự và gỡ ảnh. Mô tả thay thế (`alt`) có thể để trống; khi lưu, hệ thống tự điền nhãn mặc định và ẩn khỏi `<figcaption>` để dưới ảnh không bị thừa chữ. Câu hỏi hoặc lựa chọn chỉ có ảnh vẫn hợp lệ.

Lúc nhập DOCX và PDF, các ảnh có vị trí rõ ràng được tự gắn vào đúng câu hoặc lựa chọn kèm chú thích nhận diện tự động (`Hình 1`, `Biển M`, `Mạch A`, `Mẫu 2`, ...) hiển thị trong `<figcaption>` xếp ngang. Các vùng công thức toán trong lời giải (`explanation_math`) được giữ riêng để không gán nhầm vào đề bài hay đáp án.

Những ảnh chưa rõ đích nằm trong khay Ảnh từ tài liệu để bạn gán thủ công hoặc bỏ qua. Với PDF, `PdfRegionPicker` cho phép kéo chọn vùng trực tiếp trên trang với khung vẽ theo con trỏ (`onPointerMove`), nền bán trong suốt (`cursor: crosshair`), phóng to từ 100% đến 300% bằng `Ctrl/Cmd+wheel` và căn giữa trang.

Toàn bộ ảnh trong ứng dụng dùng chung hộp thoại xem ảnh nền tối `ImageLightboxModal`: mô tả ở góc trên trái, nút Vừa khung và đóng ở góc trên phải, cụm điều khiển `− % +` ở đáy với mức zoom 50% đến 400%, nhấp đúp để đổi mức thu phóng, `Ctrl/Cmd+wheel` và phím `+`, `-`, `0`. Ảnh đi theo UUID lựa chọn nên giữ đúng vị trí khi đảo đáp án và không bị đảo màu ở chủ đề tối.

## 5. Tạo đề, công bố và chế độ ôn tập

Đề thi có thể lấy câu từ toàn bộ kho, một chương, hoặc trộn nhiều chương theo số lượng hay tỷ lệ (tự chuẩn hóa khi lưu). Hệ thống hỗ trợ 3 chế độ rút câu (`draw_mode`):

1. Cố định (`fixed`): mọi lượt làm dùng chung một tập câu hỏi đã chốt.
2. Bốc mới mỗi lượt (`per_attempt`): mỗi lượt rút ngẫu nhiên lại từ tập câu đã công bố.
3. Không lặp câu giữa các lượt (`non_repeating`): chỉ rút các câu chưa gặp trong vòng ôn hiện tại của từng người làm trên cùng phiên bản đề. Chẳng hạn kho 48 câu, mỗi lượt 20 câu sẽ chia thành 20, 20 và 8 câu, tính điểm theo số câu thực tế. Với đề trộn, hệ thống ưu tiên đúng phân bổ chương rồi bù từ các chương có phân bổ dương còn câu chưa gặp.

Tùy chọn `repeat_wrong_in_round` đi kèm `non_repeating`: khi bật, chỉ những câu trả lời đúng mới tính là hoàn thành trong vòng ôn, còn câu sai hoặc bỏ trống sẽ xuất hiện lại ở các lượt sau cho tới khi làm đúng. Khi làm hết vòng hiện tại và không còn lượt dở dang, người học có thể bấm Bắt đầu vòng ôn mới mà vẫn giữ lịch sử và điểm số cũ.

Đề thi cho phép khóa đảo thứ tự với các câu hoặc lựa chọn mà thứ tự A/B/C/D mang ý nghĩa cố định. Khi bấm Công bố, hệ thống kiểm tra hợp lệ và tạo phiên bản bất biến (`exam_versions`), tách biệt hẳn với các chỉnh sửa sau này trong kho.

## 6. Làm bài (Focus Mode), kết quả và làm lại câu sai

![Sequence tạo đề, làm bài và thống kê](diagrams/exam-attempt-sequence.svg)

*Trình tự tương tác từ lúc tạo và xuất bản đề (`exam_versions`), làm bài trên `AttemptRunner` (`attempt_items`), nộp bài chấm điểm cho tới tổng hợp thống kê theo đề (`GET /exams/{id}/analytics`).*

Đề có hai chế độ làm bài: Luyện tập (cho bấm kiểm tra đúng/sai ngay từng câu) và Kiểm tra (chấm toàn bài khi nộp). Máy chủ giữ mốc hết giờ và tự nộp khi hết thời lượng; tải lại trang sẽ tiếp tục đúng lượt đang làm còn hiệu lực.

Màn làm bài (`AttemptRunner`) chạy ở Focus Mode, ẩn menu điều hướng chung, lưu đáp án ngay theo UUID lựa chọn và hiển thị bảng danh sách câu bên cạnh. Trang kết quả trình bày điểm, đáp án đúng và lời giải theo cấu hình đề. Nếu đề cho xem đáp án đúng, người làm còn lượt hợp lệ và có ít nhất một câu sai hoặc bỏ trống, nút Làm lại các câu sai sẽ tạo ngay một lượt mới chỉ chứa các câu đó.

## 7. Chia sẻ đề và thống kê

Liên kết chia sẻ (`/s/:token`) tạo cho đề đã công bố, có thể bật/tắt hoặc thu hồi để cấp token mới (liên kết cũ ngừng nhận lượt mới ngay). Có 3 chế độ truy cập:

1. Cần đăng nhập: giới hạn lượt và tiến độ vòng ôn gắn theo tài khoản.
2. Bắt buộc nhập tên: không cần tài khoản, nhập tên hiển thị trước khi vào bài; lượt làm và tiến độ gắn theo cookie trình duyệt đã ký.
3. Ẩn danh: vào làm bài trực tiếp, gắn theo cookie trình duyệt đã ký (xóa cookie hoặc đổi trình duyệt sẽ tạo danh tính khách mới).

Lịch sử cá nhân nằm tại `/my-attempts`. Trang thống kê (`/exams/:examId/analytics`) tổng hợp số lượt làm, trạng thái, thời gian, điểm số (dải `.metric-strip` căn giữa) cùng tỷ lệ đúng và phân bố lựa chọn theo từng chương, từng câu. Bộ lọc gộp lượt tự làm của chủ đề hiển thị ở `AUTH_MODE=multi_user` và ẩn đi khi chạy `AUTH_MODE=local`.
