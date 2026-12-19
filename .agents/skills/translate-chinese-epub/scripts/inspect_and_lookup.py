#!/usr/bin/env python3
"""
Công cụ kiểm tra cấu trúc EPUB tiếng Hoa, phát hiện và phân loại các chương bị lỗi
chống cào (hetushu: câu lặp rác, đảo câu, watermark), đồng thời tra cứu từ vựng
tiếng Việt hiện đại từ dự án chinese-study (cedict.json).
"""

import argparse
import json
import os
import re
import zipfile
from collections import Counter

DEFAULT_CEDICT_PATH = "/Users/sakutara/Work/chinese-study/public/cedict.json"


def load_dictionary(dict_path: str) -> dict[str, tuple[str, str]]:
    """Tải cedict.json từ project chinese-study: trả về map {simplified: (pinyin, meaning)}."""
    if not os.path.exists(dict_path):
        print(f"[Cảnh báo] Không tìm thấy từ điển tại: {dict_path}")
        return {}
    with open(dict_path, "r", encoding="utf-8") as f:
        rows = json.load(f)
    vocab = {}
    for row in rows:
        if len(row) >= 4:
            simp, _trad, pinyin, meaning = row[0], row[1], row[2], row[3]
            if simp not in vocab:
                vocab[simp] = (pinyin, meaning)
    return vocab


def extract_chapters(z: zipfile.ZipFile) -> list[str]:
    """Lấy danh sách các file chương XHTML theo thứ tự."""
    html_files = [
        n for n in z.namelist()
        if n.endswith((".xhtml", ".html", ".htm"))
        and not os.path.basename(n).startswith(("cover", "nav", "toc"))
    ]
    return sorted(html_files)


def inspect_single_chapter(z: zipfile.ZipFile, ch_file: str) -> dict:
    """Kiểm tra 1 chương xem có bị lỗi chống cào hay không."""
    html = z.read(ch_file).decode("utf-8", errors="replace")
    paras = re.findall(r"<p[^>]*>(.*?)</p>", html, re.DOTALL)
    counts = Counter(paras)
    # Các câu bị lặp từ 3 lần trở lên thường là dummy padding nodes của hetushu
    suspicious_reps = {p.strip(): c for p, c in counts.items() if c >= 3 and len(p.strip()) <= 30}
    rep_count = sum(c - 1 for c in counts.values() if c > 1)
    wm_count = len(re.findall(r"和[*\-|]图[*\-|]书", html))

    title_m = re.search(r"<title>(.*?)</title>", html)
    h1_m = re.search(r"<h1>(.*?)</h1>", html)
    title = (title_m.group(1) if title_m else (h1_m.group(1) if h1_m else ch_file)).strip()

    is_corrupted = bool(suspicious_reps or wm_count > 0)
    reasons = []
    if suspicious_reps:
        for p, c in suspicious_reps.items():
            reasons.append(f"Lặp câu rác {c} lần ('{p}')")
    if wm_count > 0:
        reasons.append(f"Chứa {wm_count} watermark chống bot")

    return {
        "file": ch_file,
        "title": title,
        "total_paras": len(paras),
        "is_corrupted": is_corrupted,
        "reasons": reasons,
        "raw_paras": [re.sub(r"<[^>]+>", "", p).strip() for p in paras],
    }


def scan_epub(epub_path: str, max_chapters: int = 0) -> tuple[list[dict], list[dict]]:
    """Quét toàn bộ EPUB và phân loại thành: clean_chapters và corrupted_chapters."""
    clean = []
    corrupted = []
    with zipfile.ZipFile(epub_path, "r") as z:
        chapters = extract_chapters(z)
        if max_chapters > 0:
            chapters = chapters[:max_chapters]

        print(f"=== QUÉT KIỂM TRA CHỐNG CÀO: {os.path.basename(epub_path)} ===")
        print(f"Tổng số chương kiểm tra: {len(chapters)}\n")

        for idx, ch in enumerate(chapters, 1):
            res = inspect_single_chapter(z, ch)
            res["index"] = idx
            if res["is_corrupted"]:
                corrupted.append(res)
                print(f"  [X] BỎ QUA - Chương {idx:02d} ({res['title']}): {', '.join(res['reasons'])}")
            else:
                clean.append(res)
                print(f"  [✓] HỢP LỆ  - Chương {idx:02d} ({res['title']}): {res['total_paras']} đoạn")

    print("\n------------------------------------------------------------")
    print(f"TỔNG KẾT: {len(clean)} chương hợp lệ, {len(corrupted)} chương bị lỗi chống cào (bỏ qua).")
    if corrupted:
        print("[!] Lưu ý: Các chương bị bỏ qua sẽ được lưu lại trong danh sách để báo cáo sau khi hoàn thành.")
    print("------------------------------------------------------------\n")
    return clean, corrupted


def lookup_chapter_terms(epub_path: str, chapter_idx: int, dict_path: str):
    """Đọc nội dung 1 chương và đối chiếu các từ vựng đáng chú ý từ chinese-study."""
    vocab = load_dictionary(dict_path)
    with zipfile.ZipFile(epub_path, "r") as z:
        chapters = extract_chapters(z)
        if chapter_idx < 1 or chapter_idx > len(chapters):
            raise ValueError(f"Chương {chapter_idx} nằm ngoài phạm vi (1..{len(chapters)})")

        ch_file = chapters[chapter_idx - 1]
        res = inspect_single_chapter(z, ch_file)

        print(f"=== CHƯƠNG {chapter_idx}: {res['title']} ({ch_file}) ===")
        print(f"Trạng thái: {'[!] BỊ LỖI CHỐNG CÀO' if res['is_corrupted'] else '[OK] SẠCH'}")
        if res["reasons"]:
            print(f"Chi tiết lỗi: {', '.join(res['reasons'])}")
        print(f"Số đoạn văn: {len(res['raw_paras'])}\n")

        for i, p in enumerate(res["raw_paras"], 1):
            print(f"[{i}] {p}")

        if vocab:
            full_text = "\n".join(res["raw_paras"])
            matched = {}
            for length in (4, 3, 2):
                for idx in range(len(full_text) - length + 1):
                    sub = full_text[idx : idx + length]
                    if sub in vocab and sub not in matched:
                        matched[sub] = vocab[sub]
            print(f"\n=== GỢI Ý TỪ ĐIỂN CHINESE-STUDY ({len(matched)} từ ghép khớp) ===")
            for word, (pinyin, meaning) in list(matched.items())[:60]:
                print(f"  • {word} [{pinyin}]: {meaning}")


def main():
    parser = argparse.ArgumentParser(description="Kiểm tra EPUB chống cào & tra từ điển chinese-study")
    parser.add_argument("epub", help="Đường dẫn tới file .epub tiếng Hoa")
    parser.add_argument("--check", action="store_true", help="Kiểm tra 10 chương đầu")
    parser.add_argument("--scan-all", action="store_true", help="Quét toàn bộ các chương và phân loại sạch / lỗi")
    parser.add_argument("--chapter", type=int, help="Trích xuất văn bản và tra từ điển cho chương thứ N (bắt đầu từ 1)")
    parser.add_argument("--dict", default=DEFAULT_CEDICT_PATH, help="Đường dẫn tới cedict.json")
    args = parser.parse_args()

    if args.scan_all:
        scan_epub(args.epub)
    elif args.chapter:
        lookup_chapter_terms(args.epub, args.chapter, args.dict)
    elif args.check or True:
        scan_epub(args.epub, max_chapters=10)


if __name__ == "__main__":
    main()
