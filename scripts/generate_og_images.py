#!/usr/bin/env python3
"""
scripts/generate_og_images.py - Generates 1200x630 PNG hero/OpenGraph images
for every published article that does not yet have a custom raster image.
"""

import json
import os
import textwrap
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT_DIR = Path(__file__).resolve().parent.parent
ARTICLES_JSON = ROOT_DIR / "src" / "data" / "articles.json"
OUT_BASE = ROOT_DIR / "public" / "images" / "articles"

WIDTH, HEIGHT = 1200, 630

CATEGORY_PALETTES = {
    "artificial-intelligence": ("#0F172A", "#38BDF8", "#818CF8"),
    "programming-and-technology": ("#0B1120", "#22D3EE", "#3B82F6"),
    "engineering": ("#111827", "#F59E0B", "#EF4444"),
    "mathematics": ("#0F172A", "#A78BFA", "#EC4899"),
    "science": ("#071A1A", "#2DD4BF", "#0EA5E9"),
    "physics": ("#0D1117", "#60A5FA", "#C084FC"),
    "finance": ("#0B1914", "#34D399", "#10B981"),
    "health-and-nutrition": ("#141B14", "#84CC16", "#22C55E"),
    "automobile": ("#18181B", "#FB923C", "#F43F5E"),
}


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    candidates = (
        [r"C:\Windows\Fonts\segoeuib.ttf", r"C:\Windows\Fonts\arialbd.ttf", r"C:\Windows\Fonts\calibrib.ttf"]
        if bold
        else [r"C:\Windows\Fonts\segoeui.ttf", r"C:\Windows\Fonts\arial.ttf", r"C:\Windows\Fonts\calibri.ttf"]
    )
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def hex_to_rgb(h: str) -> tuple[int, int, int]:
    h = h.lstrip("#")
    return tuple(int(h[i : i + 2], 16) for i in (0, 2, 4))


def render_og(article: dict, out_path: Path) -> None:
    cat = (article.get("categories") or [{}])[0]
    cat_slug = cat.get("slug", "artificial-intelligence")
    cat_name = cat.get("name", "Technical Guide").upper()
    bg_hex, accent1_hex, accent2_hex = CATEGORY_PALETTES.get(
        cat_slug, ("#0F172A", "#38BDF8", "#818CF8")
    )
    bg = hex_to_rgb(bg_hex)
    a1 = hex_to_rgb(accent1_hex)
    a2 = hex_to_rgb(accent2_hex)

    img = Image.new("RGB", (WIDTH, HEIGHT), bg)
    draw = ImageDraw.Draw(img, "RGBA")

    # Subtle background grid
    for x in range(0, WIDTH, 60):
        draw.line([(x, 0), (x, HEIGHT)], fill=(255, 255, 255, 10), width=1)
    for y in range(0, HEIGHT, 60):
        draw.line([(0, y), (WIDTH, y)], fill=(255, 255, 255, 10), width=1)

    # Decorative glow circles
    draw.ellipse((860, -140, 1340, 340), fill=(*a1, 35))
    draw.ellipse((740, 280, 1260, 800), fill=(*a2, 28))

    # Top accent bar
    draw.rectangle((0, 0, WIDTH, 8), fill=a1)

    font_brand = load_font(26, bold=True)
    font_pill = load_font(20, bold=True)
    font_title = load_font(54, bold=True)
    font_meta = load_font(24, bold=False)

    # Category pill
    pill_text = f"  {cat_name}  "
    bbox = draw.textbbox((0, 0), pill_text, font=font_pill)
    pw, ph = bbox[2] - bbox[0] + 24, bbox[3] - bbox[1] + 20
    draw.rounded_rectangle((72, 68, 72 + pw, 68 + ph), radius=8, fill=(*a1, 36), outline=(*a1, 180), width=2)
    draw.text((84, 76), pill_text, font=font_pill, fill=a1)

    # Wrapped article title (max 4 lines)
    title = article.get("title", "BlogAI Technical Guide")
    lines = textwrap.wrap(title, width=34)[:4]
    if len(textwrap.wrap(title, width=34)) > 4:
        lines[-1] = lines[-1][:31].rstrip() + "..."

    y = 165
    for line in lines:
        draw.text((72, y), line, font=font_title, fill=(248, 250, 252))
        y += 72

    # Footer separator & metadata
    draw.line([(72, 515), (WIDTH - 72, 515)], fill=(255, 255, 255, 30), width=2)
    reading_min = article.get("readingTimeMinutes", 5)
    word_count = article.get("wordCount", 0)
    meta_text = f"{reading_min} min read  |  {word_count:,} words  |  blogai.space"
    draw.text((72, 542), meta_text, font=font_meta, fill=(148, 163, 184))
    draw.text((WIDTH - 200, 540), "BlogAI", font=font_brand, fill=a1)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_path, format="PNG", optimize=True)


def main() -> None:
    articles = json.loads(ARTICLES_JSON.read_text(encoding="utf-8"))
    generated = 0
    for article in articles:
        out_path = OUT_BASE / article["slug"] / "og.png"
        render_og(article, out_path)
        generated += 1
    print(f"[OG] Generated {generated} 1200x630 PNG images under {OUT_BASE}")


if __name__ == "__main__":
    main()
