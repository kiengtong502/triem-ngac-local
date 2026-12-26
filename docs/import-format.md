# Quy ước định dạng tệp nhập liệu

Bộ nhập liệu (`backend/app/imports/`) hỗ trợ các định dạng tệp, cấu trúc văn bản, dấu hiệu đáp án, công thức toán học và hình ảnh dưới đây. Bạn có thể dựa vào các quy ước này khi soạn đề hoặc viết test cho parser.

## 1. Định dạng tệp, vai trò và giới hạn

Mỗi tệp tải lên qua `/import` mang vai trò Tài liệu câu hỏi (`questions`: chứa chương, câu hỏi, lựa chọn, lời giải, hình ảnh và tùy chọn bảng đáp án cuối tệp) hoặc Khóa đáp án (`answer_key`: chỉ trích xuất đáp án và ảnh chờ rà để ghép vào kho sẵn có, không tạo câu hỏi mới).

| Hạng mục                              | Quy định hiện hành                                                                                                                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Định dạng tệp được chấp nhận          | `.pdf` (PDF có lớp văn bản), `.docx` (Word), `.md` (Markdown), `.txt` (văn bản thuần UTF-8 / UTF-8 BOM)                           |
| Kiểm tra tính hợp lệ tệp              | Kiểm tra chữ ký đầu tệp (`%PDF-`, `PK\x03\x04`), từ chối tệp rỗng, tệp nhị phân giả mạo `.txt`/`.md` hoặc chứa byte null (`\x00`) |
| Dung lượng tối đa mỗi tệp tài liệu    | `50 MiB` (`MAX_UPLOAD_BYTES`)                                                                                                     |
| Số trang PDF tối đa                   | `500` trang (`MAX_PDF_PAGES`)                                                                                                     |
| Định dạng ảnh hỗ trợ                  | PNG, JPEG, WebP tĩnh (tối đa `5 MiB` và `20 megapixel` cả trước và sau khi chuẩn hóa thành PNG)                                   |
| Giới hạn trích ảnh mỗi tài liệu nguồn | Tối đa `500` lần xuất hiện ảnh (`MAX_IMPORT_IMAGE_OCCURRENCES`) và `100 MiB` tổng ảnh chuẩn hóa (`MAX_IMPORT_IMAGE_BYTES`)        |
| Chưa hỗ trợ                           | PDF dạng ảnh scan không có lớp chữ (chưa có OCR), `.doc` cũ, GIF/SVG/ảnh động, tải ảnh từ URL, trích ảnh từ `.md`/`.txt`          |

## 2. Quy ước cấu trúc văn bản

Bộ phân tích (`backend/app/imports/parser.py`) chạy theo máy trạng thái dựa trên cấu trúc dòng và khối văn bản, không suy đoán nội dung chuyên môn.

| Thành phần            | Mẫu nhận diện chuẩn                                                                              | Ví dụ hợp lệ                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Tiêu đề chương / phần | `Chương` hoặc `Phần` + số Ả Rập, số La Mã, `nhập môn` hoặc `mở đầu` (không phân biệt hoa/thường) | `Chương 1: Tổng quan`, `Phần II. Mạng máy tính`, `Chương mở đầu`    |
| Mở đầu câu hỏi        | `Câu` / `Bài` (tùy chọn) + số nguyên + `.`, `:` hoặc `)`                                         | `Câu 1. Nội dung...`, `Câu 12: ...`, `Bài 3) ...`, `4. Nội dung...` |
| Nhãn lựa chọn         | `A.`, `A)` hoặc `(A)` theo sau bởi khoảng trắng (hoặc cuối dòng nếu lựa chọn chỉ có ảnh)         | `A. Lựa chọn 1`, `B) Lựa chọn 2`, `(C) Lựa chọn 3`                  |
| Lời giải / giải thích | `Giải thích`, `Lời giải`, `Hướng dẫn`, `Hướng dẫn giải` ở đầu dòng (tùy chọn `:` hoặc `.`)       | `Giải thích: Vì...`, `Lời giải. Áp dụng công thức...`               |
| Đáp án ngay trong câu | `Đáp án` hoặc `Đáp án đúng` + `:` / `：` / `là` + chữ cái đáp án                                 | `Đáp án: B`, `Đáp án đúng là (C).`                                  |
| Tiêu đề bảng đáp án   | `Đáp án`, `Bảng đáp án`, `Đáp án đúng` (có thể kèm tên `Chương`/`Phần`)                          | `Bảng đáp án`, `Đáp án Chương 2:`                                   |
| Cặp đáp án trong bảng | `(Câu)? <số> [.:)-]? <chữ cái>`                                                                  | `1. A`, `Câu 2: B`, `3-C`, `4) D`                                   |

Để parser tách chính xác, nên giữ thống nhất một kiểu đánh số câu (như `Câu 1.`, `Câu 2.`) và một kiểu nhãn lựa chọn (`A.`, `B.`, `C.`, `D.`) trong cùng tài liệu. Lựa chọn có thể đặt mỗi lựa chọn một dòng hoặc nhiều lựa chọn trên cùng dòng. Với tệp DOCX câu hỏi có Bảng đáp án ở cuối, worker tự đối chiếu và điền đáp án ngay trong lượt nhập. Số câu gốc trong tài liệu lưu vào `source_number` để đối chiếu khi ghép đáp án, tách riêng khỏi thứ tự hiện hành trong kho (`bank_position`).

## 3. Nhận diện đáp án đúng

Với mỗi câu hỏi, `backend/app/imports/answers.py` gom bằng chứng theo hai nguồn:

1. Bằng chứng tường minh (`explicit_answer`): xuất hiện cụm `Đáp án: X`, `Đáp án đúng: X` hoặc `Đáp án là (X)` trong đề bài, lựa chọn hoặc lời giải. Đoạn chữ này bị loại khỏi nội dung hiển thị sạch và lưu vào `answer_evidence`.
2. Bằng chứng định dạng trực quan (với DOCX và PDF): lựa chọn có ký tự chữ/số vừa in đậm vừa gạch chân (`bold_underline_answer`), màu chữ khác biệt ngoài nhóm đen/xám trung tính (`color_answer`), hoặc màu nền tô sáng khác với các lựa chọn còn lại (`highlight_answer`).

Nguyên tắc chống nhận nhầm:

- Nếu cả 4 lựa chọn đều dùng chung một định dạng (ví dụ tất cả đều in đậm hoặc cùng màu xanh), tín hiệu đó bị bỏ qua.
- Nếu chỉ có đúng 1 ứng viên duy nhất, hệ thống tự gán làm `correct_choice_id`.
- Nếu không có bằng chứng, câu hỏi mang cảnh báo `missing_answer`.
- Nếu có từ 2 ứng viên mâu thuẫn hoặc trỏ tới nhãn không tồn tại, hệ thống gắn cảnh báo `answer_conflict` và để trống đáp án chờ người dùng chọn.

## 4. Công thức toán học (Word OMML và LaTeX)

Trong tệp `.docx`, công thức Word Equation (OMML) được `backend/app/imports/readers/omml.py` chuyển sang chuỗi LaTeX tương thích KaTeX, kể cả khi công thức đứng sát ngay sau nhãn lựa chọn như `A.`.

Trong `.md`, `.txt` hoặc PDF, có thể viết trực tiếp LaTeX để `frontend/src/features/library/mathParser.ts` kết xuất bằng KaTeX:

- Công thức cùng dòng: `$x^2 + y^2 = r^2$` hoặc `\(x^2 + y^2 = r^2\)`
- Công thức khối riêng: `$$\int_0^1 x^2\,dx = \frac{1}{3}$$` hoặc `\[\int_0^1 x^2\,dx = \frac{1}{3}\]`

Parser bảo vệ các vùng `$...$` và `$$...$$` khi tách lựa chọn để không cắt nhầm các ký tự `A.` hay `B.` nằm bên trong công thức.

## 5. Hình ảnh trong tài liệu (DOCX và PDF)

Khi nhập DOCX hoặc PDF có lớp văn bản, hệ thống trích ảnh raster và (với PDF) các vùng đồ họa vector tách được ở độ phân giải `150 DPI`, xoay theo EXIF, bỏ metadata và lưu thành PNG.

Các ảnh có vị trí rõ ràng được tự gắn trực tiếp vào câu hỏi hoặc lựa chọn:

- `inline_stem`: ảnh nội tuyến trong phần đề bài.
- `choice_anchor` và `table_cell`: ảnh đứng ngay sau nhãn lựa chọn hoặc nằm trong ô bảng của lựa chọn.
- `shared_context`: ảnh dùng chung khi đề có cụm kiểu "dùng chung ... Câu X, Câu Y".
- `page_continuation`: ảnh tiếp nối trang thuộc đúng câu hỏi trên PDF.

Bộ liên kết ảnh nhận diện tổng quát các nhãn chú thích gần hình (`Hình 1`, `Biển M`, `Mạch A`, `Mẫu 2`, `Thí nghiệm I`, ...) để gắn xuống `<figcaption>` và tách chữ chú thích khỏi thân câu hỏi. Các vùng công thức toán trong khối lời giải (`explanation_math`) được giữ riêng để không gán nhầm vào đề bài hay lựa chọn.

Ảnh nổi (floating), ảnh trong textbox DOCX, ảnh đầu/chân trang hoặc vùng hình PDF chưa đủ căn cứ sẽ vào khay Ảnh từ tài liệu để người dùng tự gán đích (một ảnh gắn được cho nhiều câu/lựa chọn) hoặc kéo cắt vùng trực tiếp trên trang PDF. Bản xem sạch chỉ lọc dấu hiệu đáp án ở tầng chữ và định dạng; nếu bản thân pixel ảnh gốc đã có dấu khoanh tròn đáp án thì cần kiểm tra và thay ảnh thủ công.

## 6. Ví dụ mẫu (Markdown / TXT)

Lưu đoạn dưới đây thành tệp `.md` hoặc `.txt` (UTF-8) để thử nhanh luồng nhập liệu:

```
Chương 1: Kiến thức nền tảng

Câu 1. Nghiệm dương của phương trình $x^2 - 4 = 0$ là bao nhiêu?
A. $x = 1$
B. $x = 2$
C. $x = 3$
D. $x = 4$
Đáp án: B
Giải thích: Ta có $x^2 = 4 \Rightarrow x = \pm 2$, nên nghiệm dương là $x = 2$.

Câu 2. Giao thức nào hoạt động ở tầng Giao vận (Transport) trong mô hình OSI?
A. IP
B. ICMP
C. TCP
D. ARP

Bảng đáp án Chương 1
1. B
2. C
```
