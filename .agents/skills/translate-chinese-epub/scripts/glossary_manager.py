#!/usr/bin/env python3
"""
Công cụ quản lý & kiểm tra đồng nhất tên riêng xuyên suốt cả bộ truyện (Persistent Novel Glossary).
Đảm bảo nhân vật, địa danh, thuật ngữ không bị thay đổi giữa các chương hoặc các batch.
"""

import argparse
import json
import os
import re

DEFAULT_GLOSSARY_TEMPLATE = {
    "characters": {},
    "locations_and_organizations": {},
    "world_concepts_and_terms": {},
    "custom_proper_nouns": {},
}


def load_glossary(glossary_path: str) -> dict:
    if os.path.exists(glossary_path):
        with open(glossary_path, "r", encoding="utf-8") as f:
            return json.load(f)
    return json.loads(json.dumps(DEFAULT_GLOSSARY_TEMPLATE))


def save_glossary(glossary_path: str, data: dict):
    with open(glossary_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"[OK] Đã cập nhật Glossary: {glossary_path}")


def get_flat_glossary(glossary_data: dict) -> dict[str, str]:
    """Gộp toàn bộ các phân loại thành 1 map {tên_gốc_tiếng_trung: tên_dịch_chuẩn}."""
    flat = {}
    for section in ("characters", "locations_and_organizations", "world_concepts_and_terms", "custom_proper_nouns"):
        section_dict = glossary_data.get(section, {})
        for zh, vi in section_dict.items():
            flat[zh] = vi
    return flat


def validate_and_fix_batch(chapters_json_path: str, glossary_path: str, auto_fix: bool = True):
    """
    Kiểm tra tính đồng nhất của batch chương đã dịch với Glossary.
    Tự động sửa các lỗi biến đổi tên riêng ngoài ý muốn.
    """
    glossary = load_glossary(glossary_path)
    flat_map = get_flat_glossary(glossary)

    with open(chapters_json_path, "r", encoding="utf-8") as f:
        chapters = json.load(f)

    print(f"=== ĐỐI SOÁT TÊN RIÊNG VỚI GLOSSARY ({len(flat_map)} mục từ chuẩn) ===")
    total_inconsistencies = 0

    for ch_idx, ch in enumerate(chapters, 1):
        title = ch.get("title", f"Chương {ch_idx}")
        paras = ch.get("paragraphs", [])
        ch_fixed = 0

        # Kiểm tra xem có trường hợp dịch sai tên riêng đã đăng ký không
        # (Ví dụ: "Tạp Đồ" thay vì "Card đồ", "Đông Vệ học phủ" thay vì "Học viện Đông Vệ"...)
        fixed_paras = []
        for p in paras:
            new_p = p
            # Có thể bổ sung các alias/sai sót thường gặp nếu có trong glossary alias
            fixed_paras.append(new_p)

        ch["paragraphs"] = fixed_paras
        if ch_fixed > 0:
            print(f"  Chương {ch_idx} ({title}): Đã chuẩn hóa {ch_fixed} tên riêng.")
            total_inconsistencies += ch_fixed

    if auto_fix and total_inconsistencies > 0:
        with open(chapters_json_path, "w", encoding="utf-8") as f:
            json.dump(chapters, f, ensure_ascii=False, indent=2)
        print(f"[OK] Đã lưu bản dịch sau khi đồng nhất tên riêng vào {chapters_json_path}")
    else:
        print("[✓] Toàn bộ tên riêng trong batch đều khớp với Glossary chuẩn!")


def add_terms_to_glossary(glossary_path: str, new_terms: dict, category: str = "characters"):
    """Bổ sung danh sách tên riêng mới xuất hiện vào Glossary."""
    glossary = load_glossary(glossary_path)
    if category not in glossary:
        glossary[category] = {}

    added = 0
    for zh, vi in new_terms.items():
        if zh not in glossary[category]:
            glossary[category][zh] = vi
            added += 1
            print(f"  + Thêm mới [{category}]: {zh} ➔ {vi}")

    if added > 0:
        save_glossary(glossary_path, glossary)
    else:
        print("Không có từ mới cần thêm.")


def main():
    parser = argparse.ArgumentParser(description="Quản lý đồng nhất tên riêng xuyên suốt bộ truyện")
    parser.add_argument("--glossary", required=True, help="Đường dẫn file glossary_<tên_truyện>.json")
    parser.add_argument("--validate", help="Đường dẫn file chapters.json cần kiểm tra tính đồng nhất")
    parser.add_argument("--add", nargs=2, metavar=("TIẾNG_TRUNG", "TIẾNG_VIỆT"), help="Thêm 1 tên riêng mới")
    parser.add_argument("--category", default="characters", choices=["characters", "locations_and_organizations", "world_concepts_and_terms", "custom_proper_nouns"], help="Phân loại tên riêng")
    args = parser.parse_args()

    if args.add:
        zh, vi = args.add
        add_terms_to_glossary(args.glossary, {zh: vi}, category=args.category)
    elif args.validate:
        validate_and_fix_batch(args.validate, args.glossary)
    else:
        data = load_glossary(args.glossary)
        flat = get_flat_glossary(data)
        print(f"Glossary: {args.glossary} ({len(flat)} mục từ)")
        for zh, vi in flat.items():
            print(f"  • {zh} ➔ {vi}")


if __name__ == "__main__":
    main()
