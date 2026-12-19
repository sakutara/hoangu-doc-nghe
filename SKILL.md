---
name: translate-chinese-epub
description: >-
  Use this skill when the user wants to translate a Chinese EPUB book (.epub) into a
  Vietnamese EPUB book. Follows the pipeline: Chinese EPUB -> Anti-Scraping Check &
  Skip Corrupted Chapters -> Persistent Novel Glossary (Strict Proper Name Consistency
  Across All Chapters & Batches) -> chinese-study Dictionary Lookup -> AI Chapter-by-Chapter
  Translation -> Post-batch Consistency Check -> Vietnamese EPUB Packaging.
---

# Dịch Ebook Tiếng Hoa sang Tiếng Việt (`translate-chinese-epub`)

Quy trình dịch tiểu thuyết / sách điện tử tiếng Hoa (`.epub`) sang tiếng Việt (`.epub`) chất lượng cao, kết hợp kho từ điển hiện đại từ dự án `chinese-study`, **duy trì nhất quán 100% tên riêng xuyên suốt toàn bộ tác phẩm qua các batch**, và tự động bỏ qua các chương bị lỗi chống cào để báo cáo tổng kết.

```text
Ebook tiếng Hoa (.epub)
  ├──► Kiểm tra lỗi chống cào từng chương
  │     ├── Chương lỗi chống cào  ──► BỎ QUA & LƯU THÔNG TIN ──► Báo cáo sau khi hoàn tất (Người dùng bổ sung sau)
  │     └── Chương sạch           ──► Đối chiếu Glossary bộ truyện (glossary_<truyện>.json)
  │                                    ├── Tên đã có  ──► BẮT BUỘC dùng bản dịch cố định
  │                                    └── Tên mới    ──► Tra chinese-study + Định danh ──► Cập nhật Glossary
  ├──► AI dịch từng chương (Tuân thủ nghiêm ngặt Glossary)
  ├──► Hậu kiểm đối soát tính đồng nhất tên riêng trong batch
  └──► Đóng gói xuất Ebook tiếng Việt (.epub)
```

---

## 🔒 Quy tắc Giữ nguyên Tên riêng xuyên suốt Toàn bộ Truyện (Proper Name Consistency)

Để tránh hiện tượng **tên nhân vật, địa danh, môn phái, thuật ngữ bị dịch khác nhau giữa các chương hoặc giữa các đợt dịch (batch)**, Agent bắt buộc phải tuân thủ cơ chế **Persistent Novel Glossary**:

### 1. File Quản lý Thuật ngữ & Tên riêng Cố định (`glossary_<tên_truyện>.json`)
Mỗi bộ truyện phải có một file Glossary riêng biệt lưu tại thư mục làm việc (ví dụ `glossary_card_do.json`). File này được cấu trúc thành 4 danh mục:
* `characters`: Tên nhân vật chính, phụ, biệt danh, cách xưng hô (ví dụ: `陈暮` ➔ `Trần Mộ`, `左亭衣` ➔ `Tả Đình Y`, `华叔` ➔ `chú Hoa`).
* `locations_and_organizations`: Tên thành thị, học viện, bang phái, thế lực, cương vực (ví dụ: `东卫学府` ➔ `Học viện Đông Vệ`, `天冬联邦` ➔ `Liên bang Thiên Đông`).
* `world_concepts_and_terms`: Cấp bậc, hệ thống tu luyện, loại card, thiết bị, đơn vị tiền tệ (ví dụ: `卡徒` ➔ `Card đồ`, `制卡师` ➔ `Card sư`, `度仪` ➔ `Độ nghi`, `欧迪` ➔ `Oudi`).
* `custom_proper_nouns`: Chiêu thức, linh thú, dị thú, danh xưng đặc biệt (ví dụ: `蓝皮兔` ➔ `Thỏ Da Xanh`).

### 2. Quy trình Thực thi 3 Bước Bắt buộc cho Mọi Batch Dịch

1. **Trước khi dịch (Pre-batch Injection):**
   * Đọc file `glossary_<tên_truyện>.json` vào context làm **Ràng buộc cứng (Hard Constraints)**.
   * Tất cả các từ đã có trong Glossary **bắt buộc phải dịch đúng 100% theo từ khóa đã đăng ký**, tuyệt đối không tự ý thay đổi theo cảm tính hay dùng từ đồng nghĩa/âm Hán-Việt lệch chuẩn.

2. **Khi phát hiện Tên riêng mới xuất hiện (Progressive Discovery):**
   * Khi gặp nhân vật, địa danh hoặc thuật ngữ mới lần đầu xuất hiện trong chương:
     - Phân tích ngữ cảnh, đối chiếu từ điển `chinese-study`.
     - Quyết định một phương án dịch chuẩn hóa duy nhất phù hợp với phong cách chung của tác phẩm.
     - **Cập nhật ngay vào Glossary** bằng script:
       ```bash
       python3 ~/.gemini/config/skills/translate-chinese-epub/scripts/glossary_manager.py \
         --glossary "glossary_<tên_truyện>.json" \
         --add "<Tên_Tiếng_Trung>" "<Tên_Tiếng_Việt>" \
         --category characters
       ```

3. **Sau khi dịch xong Batch (Post-batch Validation):**
   * Chạy script đối soát tính đồng nhất của batch văn bản vừa dịch trước khi đóng gói:
     ```bash
     python3 ~/.gemini/config/skills/translate-chinese-epub/scripts/glossary_manager.py \
       --glossary "glossary_<tên_truyện>.json" \
       --validate "<file_chapters_batch.json>"
     ```
   * Đảm bảo không có bất kỳ đoạn văn nào bị "lọt lưới" cách dịch cũ hay dị bản.

---

## Quy trình 4 bước Tổng thể (Pipeline)

### Bước 1: Kiểm tra chống cào & Phân loại chương
1. Chạy script quét toàn bộ hoặc từng chương của file EPUB nguồn:
   [inspect_and_lookup.py](./scripts/inspect_and_lookup.py)
   ```bash
   python3 ~/.gemini/config/skills/translate-chinese-epub/scripts/inspect_and_lookup.py "<đường_dẫn_file.epub>" --scan-all
   ```
2. **Quy tắc khi phát hiện lỗi chống cào (câu lặp mồi nhử, đảo câu, watermark):**
   - **BỎ QUA CHƯƠNG ĐÓ (SKIP):** Không cố dịch văn bản bị xáo trộn.
   - **LƯU THÔNG TIN CHƯƠNG LỖI:** Ghi nhận số chương, tên file, tiêu đề, loại lỗi vào danh sách `skipped_chapters`.
   - **TIẾP TỤC DỊCH:** Tiến hành dịch các chương sạch còn lại bình thường.

### Bước 2: Nạp Glossary & Tra cứu từ điển `chinese-study`
1. Nạp file Glossary của truyện (`glossary_<tên_truyện>.json`).
2. Tra cứu bổ trợ từ `/Users/sakutara/Work/chinese-study/public/cedict.json` (117.000+ từ hiện đại) và `coreLexicon.ts`.
3. **Dịch thử Chương 1 (nếu là truyện mới bắt đầu):** Dịch trước 1 chương kèm Bảng Glossary gửi người dùng chốt phong cách.

### Bước 3: AI Dịch từng chương sạch (Tuân thủ nghiêm ngặt Glossary)
1. Đọc từng file chương sạch (`OEBPS/chXXXX.xhtml`), giữ nguyên cấu trúc phân đoạn `<p>`.
2. Dịch sang tiếng Việt tự nhiên, gãy gọn, đúng thể loại nhưng **tên riêng phải khớp chính xác 100% với Glossary**.
3. Lưu kết quả vào file JSON của batch (ví dụ `card_do_ch431_440.json`).
4. Chạy `glossary_manager.py --validate` để kiểm tra độ đồng nhất.

### Bước 4: Đóng gói Ebook Tiếng Việt & Báo cáo tổng kết
1. Sử dụng script đóng gói chuẩn EPUB 3.0:
   [package_epub.py](./scripts/package_epub.py)
   ```bash
   python3 ~/.gemini/config/skills/translate-chinese-epub/scripts/package_epub.py \
     --source "<file_epub_goc.epub>" \
     --chapters-json "<file_chua_ban_dich.json>" \
     --title "<Tên Truyện Tiếng Việt>" \
     --author "<Tên Tác Giả>" \
     --output "<Tên Truyện Tiếng Việt.epub>"
   ```
2. **Báo cáo tổng kết sau phiên dịch:**
   - Thông báo số chương hoàn thành và đường dẫn file EPUB xuất ra.
   - Cung cấp danh sách các chương bị bỏ qua do lỗi chống cào (nếu có).
   - Khi người dùng gửi bản sạch bổ sung, Agent sẽ dịch theo đúng Glossary hiện tại và chèn lại vào sách.
