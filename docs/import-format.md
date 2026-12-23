# Quy ước định dạng tệp nhập liệu

Tài liệu này mô tả chính xác các định dạng tệp, cấu trúc văn bản, dấu hiệu đáp án, công thức toán học và hình ảnh mà bộ nhập liệu của **Triếm Ngặc** (`backend/app/imports/`) hỗ trợ. Bạn có thể dùng tài liệu này làm chuẩn khi soạn đề trước khi tải lên hoặc khi viết test cho bộ phân tích (parser).

## 1. Định dạng tệp, vai trò và giới hạn

Mỗi tệp tải lên qua `/import` mang một trong hai vai trò:

- **Tài liệu câu hỏi (`questions`):** Chứa chương, câu hỏi, lựa chọn, lời giải, hình ảnh và (tùy chọn) bảng đáp án ở cuối tài liệu.

- **Khóa đáp án (`answer_key`):** Chỉ trích xuất danh sách đáp án và hình ảnh chờ rà (nếu có) để đối chiếu và ghép vào kho câu hỏi sẵn có; không tạo câu hỏi mới.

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

Bộ phân tích (`backend/app/imports/parser.py`) hoạt động theo máy trạng thái dựa trên cấu trúc dòng/khối văn bản, không suy đoán kiến thức môn học.

| Thành phần            | Mẫu nhận diện chuẩn                                                                              | Ví dụ hợp lệ                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| Tiêu đề chương / phần | `Chương` hoặc `Phần` + số Ả Rập, số La Mã, `nhập môn` hoặc `mở đầu` (không phân biệt hoa/thường) | `Chương 1: Tổng quan`, `Phần II. Mạng máy tính`, `Chương mở đầu`    |
| Mở đầu câu hỏi        | `Câu` / `Bài` (tùy chọn) + số nguyên + `.`, `:` hoặc `)`                                         | `Câu 1. Nội dung...`, `Câu 12: ...`, `Bài 3) ...`, `4. Nội dung...` |
| Nhãn lựa chọn         | `A.`, `A)` hoặc `(A)` theo sau bởi khoảng trắng (hoặc cuối dòng nếu lựa chọn chỉ có ảnh)         | `A. Lựa chọn 1`, `B) Lựa chọn 2`, `(C) Lựa chọn 3`                  |
| Lời giải / giải thích | `Giải thích`, `Lời giải`, `Hướng dẫn`, `Hướng dẫn giải` ở đầu dòng (tùy chọn `:` hoặc `.`)       | `Giải thích: Vì...`, `Lời giải. Áp dụng công thức...`               |
| Đáp án ngay trong câu | `Đáp án` hoặc `Đáp án đúng` + `:` / `：` / `là` + chữ cái đáp án                                 | `Đáp án: B`, `Đáp án đúng là (C).`                                  |
| Tiêu đề bảng đáp án   | `Đáp án`, `Bảng đáp án`, `Đáp án đúng` (có thể kèm tên `Chương`/`Phần`)                          | `Bảng đáp án`, `Đáp án Chương 2:`                                   |
| Cặp đáp án trong bảng | `(Câu)? <số> [.:)-]? <chữ cái>`                                                                  | `1. A`, `Câu 2: B`, `3-C`, `4) D`                                   |

### Lưu ý khi soạn câu hỏi để parser tách sạch nhất

- Nên giữ thống nhất một kiểu đánh số câu (ví dụ `Câu 1.`, `Câu 2.`) và một kiểu nhãn lựa chọn (`A.`, `B.`, `C.`, `D.`) trong cùng một tài liệu.

- Các lựa chọn có thể nằm mỗi lựa chọn một dòng hoặc nhiều lựa chọn trên cùng một dòng; bộ phân tích tự động nhận diện cả hai cách trình bày.

- Với tệp **DOCX** tải lên theo vai trò `questions`, nếu cuối tài liệu có phần **Bảng đáp án**, worker sẽ tự động đối chiếu và ghép đáp án vào các câu hỏi ngay trong lượt nhập mà không cần tải thêm tệp đáp án riêng.

- Số câu gốc trong tài liệu được lưu vào `source_number` để đối chiếu khi ghép khóa đáp án, tách biệt với thứ tự hiện hành trong kho (`bank_position`).

## 3. Cách hệ thống nhận diện đáp án đúng

Với mỗi câu hỏi, bộ phân tích (`backend/app/imports/answers.py`) tổng hợp bằng chứng theo hai nhóm:

1. **Bằng chứng tường minh (`explicit_answer`):**
   - Xuất hiện cụm `Đáp án: X`, `Đáp án đúng: X` hoặc `Đáp án là (X)` trong đề bài, lựa chọn hoặc lời giải.

   - Hệ thống tự động loại bỏ đoạn chữ chỉ đáp án này khỏi nội dung hiển thị sạch và lưu bằng chứng vào `answer_evidence`.

2. **Bằng chứng định dạng trực quan (áp dụng với DOCX và PDF):**
   - **Đậm kết hợp gạch chân (`bold_underline_answer`):** Lựa chọn có ký tự chữ/số vừa in đậm vừa gạch chân.

   - **Màu chữ nổi bật (`color_answer`):** Lựa chọn có màu chữ khác biệt (không tính các tông đen/xám tối trung tính) so với mặt bằng chung của các lựa chọn còn lại.

   - **Tô nền / highlight (`highlight_answer`):** Lựa chọn có màu nền đánh dấu khác biệt so với các lựa chọn còn lại.

**Nguyên tắc chống nhận nhầm:**

- Nếu **tất cả** các lựa chọn trong câu đều cùng một định dạng (ví dụ cả 4 lựa chọn đều in đậm hoặc cùng màu xanh), tín hiệu đó bị bỏ qua.

- Nếu chỉ có **đúng 1 ứng viên** duy nhất → tự động chọn làm `correct_choice_id`.

- Nếu **không có bằng chứng** → gắn cảnh báo `missing_answer` để người tạo rà soát.

- Nếu có **từ 2 ứng viên mâu thuẫn** hoặc đáp án trỏ tới nhãn không tồn tại → gắn cảnh báo `answer_conflict` và để trống đáp án chờ người dùng quyết định.

## 4. Công thức toán học (Word OMML và LaTeX)

- **Từ tệp Word (`.docx`):** Các công thức soạn bằng **Word Equation (OMML)** được bộ đọc (`backend/app/imports/readers/omml.py`) tự động chuyển đổi sang chuỗi LaTeX tương thích KaTeX, bao gồm cả trường hợp công thức dính sát nhãn lựa chọn (ví dụ `A.` đứng liền ngay trước biểu thức OMML).

- **Trong Markdown (`.md`), TXT (`.txt`) hoặc PDF:** Có thể viết trực tiếp cú pháp LaTeX để giao diện kết xuất bằng **KaTeX** (`frontend/src/features/library/mathParser.ts`):
  - Công thức cùng dòng (inline): `$x^2 + y^2 = r^2$` hoặc `\(x^2 + y^2 = r^2\)`

  - Công thức khối riêng (display): `$$\int_0^1 x^2\,dx = \frac{1}{3}$$` hoặc `\[\int_0^1 x^2\,dx = \frac{1}{3}\]`

- Bộ phân tích bảo vệ các vùng `$...$` và `$$...$$` khi tách lựa chọn để không cắt nhầm các ký tự `A.`/`B.` xuất hiện bên trong công thức toán học.

## 5. Hình ảnh trong tài liệu (DOCX và PDF)

Khi nhập tệp DOCX hoặc PDF có lớp văn bản, hệ thống trích xuất ảnh raster và (với PDF) các vùng đồ họa vector tách được ở độ phân giải `150 DPI`, chuẩn hóa xoay theo EXIF, loại bỏ metadata và lưu dưới dạng PNG.

- **Tự động gắn ảnh có độ tin cậy cao:** Các ảnh có liên kết rõ ràng theo vị trí được gắn trực tiếp vào câu hỏi hoặc lựa chọn tương ứng:
  - `inline_stem`: Ảnh nội tuyến nằm trong phần đề bài của câu.

  - `choice_anchor` / `table_cell`: Ảnh gắn ngay sau nhãn lựa chọn hoặc nằm trong ô bảng tương ứng với lựa chọn.

  - `shared_context`: Ảnh dùng chung khi đề bài có cụm kiểu _"dùng chung ... Câu X, Câu Y"_.

  - `page_continuation`: Ảnh tiếp nối trang thuộc đúng câu hỏi trên PDF.

- **Đưa vào khay rà soát (`Ảnh từ tài liệu`):** Ảnh nổi (floating), ảnh trong textbox DOCX, ảnh trang trí đầu/chân trang (`header`/`footer`) hoặc vùng hình PDF chưa đủ căn cứ chắc chắn sẽ nằm trong khay chờ để người dùng chọn đích thủ công (có thể gắn một ảnh cho nhiều câu/lựa chọn) hoặc kéo cắt vùng trực tiếp trên trang PDF.

- **Lưu ý về bản xem sạch:** Bản xem sạch chỉ loại bỏ dấu hiệu đáp án ở tầng văn bản/định dạng; nếu hình ảnh gốc có sẵn dấu khoanh tròn hoặc gạch chân đáp án ngay trên pixel, người tạo cần tự kiểm tra và thay ảnh nếu cần.

## 6. Ví dụ mẫu chuẩn (Markdown / TXT)

Bạn có thể lưu đoạn sau thành tệp `.md` hoặc `.txt` (UTF-8) để kiểm thử nhanh luồng nhập liệu:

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
