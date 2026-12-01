"""Build compact OCR templates (all item icons + 0-9 game font digits)
into web/data/ocr_templates.json from web/data/homestead_data.json."""

from __future__ import annotations

import concurrent.futures
import json
import math
import time
import urllib.request
from pathlib import Path
from PIL import Image

BASE_URL = "https://promilia.wiki"
ROOT = Path(__file__).resolve().parent
DATA_PATH = ROOT / "web" / "data" / "homestead_data.json"
OUT_PATH = ROOT / "web" / "data" / "ocr_templates.json"
CACHE_DIR = ROOT / ".icon_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) HomesteadCalc/2.0"}


def download_icon(url: str) -> tuple[str, Path | None]:
    fname = url.split("/")[-1]
    out = CACHE_DIR / fname
    if out.exists() and out.stat().st_size > 100:
        return url, out
    try:
        req = urllib.request.Request(BASE_URL + url, headers=HEADERS)
        out.write_bytes(urllib.request.urlopen(req, timeout=20).read())
        return url, out
    except Exception as e:
        print(f"[WARN] icon download failed {url}: {e}")
        return url, None


def img_to_ncc_and_rgb(im_rgb: Image.Image) -> tuple[list[float], list[float]]:
    raw = []
    for r, g, b in im_rgb.get_flattened_data():
        raw.extend((float(r) / 255.0, float(g) / 255.0, float(b) / 255.0))
    m = sum(raw) / len(raw)
    zm = [v - m for v in raw]
    n = math.sqrt(sum(v * v for v in zm)) or 1.0
    ncc = [v / n for v in zm]
    return ncc, raw


def main() -> None:
    t0 = time.time()
    # Preserve existing verified 0-9 digit templates
    existing = json.loads(OUT_PATH.read_text(encoding="utf-8"))
    digit_templates = existing["digits"]
    digit_size = existing["digitSize"]

    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    items = data["items"]

    # Group all items by unique icon URL
    icon_groups: dict[str, list[dict]] = {}
    for iid, it in items.items():
        url = it.get("image", "")
        if not url:
            continue
        icon_groups.setdefault(url, []).append({
            "id": iid,
            "name": it["name"],
            "grade": int(it.get("grade", 0)),
            "group": it.get("group", "material"),
        })

    print(f"Total items: {len(items)}, unique icon URLs: {len(icon_groups)}")

    with concurrent.futures.ThreadPoolExecutor(max_workers=20) as ex:
        results = list(ex.map(download_icon, icon_groups.keys()))

    icon_templates = []
    for url, path in results:
        if not path:
            continue
        try:
            im = Image.open(path).convert("RGBA")
            bg = Image.new("RGBA", im.size, (234, 238, 242, 255))
            comp = Image.alpha_composite(bg, im).convert("RGB").resize((20, 20), Image.Resampling.LANCZOS)
            ncc, raw = img_to_ncc_and_rgb(comp)
            grp = sorted(icon_groups[url], key=lambda x: (x["grade"], int(x["id"]) if x["id"].isdigit() else 0))
            icon_templates.append({
                "url": url,
                "items": grp,
                "v": [round(x, 4) for x in ncc],
                "r": [round(x, 3) for x in raw],
            })
        except Exception as e:
            print(f"[WARN] failed to process {path}: {e}")

    OUT_PATH.write_text(
        json.dumps(
            {
                "iconSize": 20,
                "digitSize": digit_size,
                "digits": digit_templates,
                "icons": icon_templates,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )
    print(f"Done in {time.time() - t0:.1f}s -> {OUT_PATH} ({OUT_PATH.stat().st_size/1024:.1f} KB, {len(icon_templates)} icon templates)")


if __name__ == "__main__":
    main()
