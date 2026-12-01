"""抓取 promilia.wiki（星原档案室）全量家园种田、料理与科技/工业产品底层数据。

输出：web/data/homestead_data.json
数据源：https://promilia.wiki/content/v2/
"""

from __future__ import annotations

import concurrent.futures
import gzip
import json
import re
import time
import urllib.error
import urllib.request
from pathlib import Path

BASE_URL = "https://promilia.wiki"
OUT_PATH = Path(__file__).resolve().parent / "web" / "data" / "homestead_data.json"
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) HomesteadCalc/2.0"}


def fetch_json(path: str, retries: int = 3) -> dict | list | None:
    url = path if path.startswith("http") else BASE_URL + path
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=25) as resp:
                raw = resp.read()
            try:
                raw = gzip.decompress(raw)
            except Exception:
                pass
            return json.loads(raw.decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            last_err = e
        except Exception as e:
            last_err = e
        time.sleep(0.4 * (attempt + 1))
    print(f"[WARN] Failed to fetch {url}: {last_err}")
    return None


def attr_map(detail: dict) -> dict[str, str]:
    out = {}
    for item in detail.get("attributes") or []:
        label = item.get("label")
        val = item.get("value")
        if label and val is not None:
            out[str(label)] = str(val)
    return out


def prop_map(detail: dict) -> dict[str, str]:
    out = {}
    props = detail.get("itemProperties") or {}
    for field in props.get("fields") or []:
        k = field.get("key") or field.get("label")
        v = field.get("value")
        if k and v is not None:
            out[str(k)] = str(v)
    return out


def parse_minutes(text: str) -> float:
    if not text:
        return 0.0
    total = 0.0
    m_h = re.search(r"(\d+(?:\.\d+)?)\s*小时", text)
    m_m = re.search(r"(\d+(?:\.\d+)?)\s*分钟", text)
    m_s = re.search(r"(\d+(?:\.\d+)?)\s*秒", text)
    if m_h:
        total += float(m_h.group(1)) * 60.0
    if m_m:
        total += float(m_m.group(1))
    if m_s:
        total += float(m_s.group(1)) / 60.0
    if total == 0.0:
        m_num = re.search(r"(\d+(?:\.\d+)?)", text)
        if m_num:
            total = float(m_num.group(1))
    return round(total, 4)


def parse_stars(text: str) -> int:
    m = re.search(r"(\d+)\s*星", text or "")
    if m:
        return int(m.group(1))
    m2 = re.search(r"(\d+)", text or "")
    return int(m2.group(1)) if m2 else 1


def extract_item_id(href: str) -> str:
    if not href:
        return ""
    href = href.split("#")[0].split("?")[0].rstrip("/")
    parts = href.split("/")
    return parts[-1] if parts else ""


def extract_sell(detail: dict) -> tuple[int, list[str]]:
    ex = detail.get("exchangeUsage") or {}
    sell = ex.get("sellEntry") or {}
    price = sell.get("price")
    tags = sell.get("tags") or []
    return (int(price) if isinstance(price, (int, float)) else 0), [str(t) for t in tags]


def extract_recipes(detail: dict) -> list[dict]:
    recipes = []
    for rec in detail.get("productRecipes") or []:
        req_list = []
        for mat in rec.get("required") or []:
            req_list.append({
                "id": extract_item_id(mat.get("href", "")),
                "name": mat.get("name", ""),
                "href": mat.get("href", ""),
                "quantity": mat.get("quantity", 1),
                "quality": mat.get("quality", ""),
            })
        recipes.append({
            "tier": rec.get("tier", 1),
            "quantity": rec.get("quantity", 1),
            "required": req_list,
        })
    return recipes


def extract_relations(detail: dict) -> tuple[list[str], list[str]]:
    sources = []
    techs = []
    for rel in detail.get("relations") or []:
        r = rel.get("relation", "")
        t = rel.get("target", "")
        if not t:
            continue
        if "获取" in r and t not in sources:
            sources.append(t)
        elif "科技" in r and t not in techs:
            techs.append(t)
    return sources, techs


def fetch_many(paths: list[str], workers: int = 20) -> dict[str, dict]:
    unique = sorted(set(p for p in paths if p))
    results: dict[str, dict] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as ex:
        fut_map = {ex.submit(fetch_json, p): p for p in unique}
        done = 0
        for fut in concurrent.futures.as_completed(fut_map):
            p = fut_map[fut]
            data = fut.result()
            if isinstance(data, dict):
                results[p] = data
            done += 1
            if done % 150 == 0 or done == len(unique):
                print(f"  fetched {done}/{len(unique)}")
    return results


def main() -> None:
    t0 = time.time()
    print("1. Fetching catalogs...")
    food_cat = fetch_json("/content/v2/catalogs/food.json.gz")
    home_cat = fetch_json("/content/v2/catalogs/home.json.gz")
    items_cat = fetch_json("/content/v2/catalogs/items.json.gz")
    quality_ref = fetch_json("/content/v2/food-quality-reference.json")

    assert isinstance(food_cat, dict) and isinstance(home_cat, dict) and isinstance(items_cat, dict)
    food_entries = food_cat.get("items") or []
    home_entries = home_cat.get("items") or []
    items_entries = items_cat.get("items") or []
    print(f"   food={len(food_entries)}, home={len(home_entries)}, items={len(items_entries)}")

    seed_entries = [x for x in home_entries if x.get("category") == "种子"]
    product_entries = [x for x in home_entries if x.get("category") == "家园产品"]
    shop_seed_entries = [
        x for x in home_entries
        if x.get("category") == "家园商店" and "种子" in (x.get("subtitle", "") + x.get("title", ""))
    ]
    print(f"   seeds={len(seed_entries)}, home_products={len(product_entries)}, shop_seeds={len(shop_seed_entries)}")

    print("2. Fetching food, seed, shop, and home product details...")
    detail_paths = (
        [x.get("detailUrl") for x in food_entries if x.get("detailUrl")]
        + [x.get("detailUrl") for x in seed_entries if x.get("detailUrl")]
        + [x.get("detailUrl") for x in product_entries if x.get("detailUrl")]
        + [x.get("detailUrl") for x in shop_seed_entries if x.get("detailUrl")]
    )
    details = fetch_many(detail_paths, workers=24)

    # Parse seed shop daily purchase limits (栗栗花商店-种子商店)
    seed_shop_by_name: dict[str, dict] = {}
    seed_shop_limits_out: list[dict] = []
    for sse in shop_seed_entries:
        d = details.get(sse.get("detailUrl", ""))
        if not d:
            continue
        attrs = attr_map(d)
        rws = d.get("rewards") or []
        if not rws:
            continue
        seed_name = str(rws[0].get("name", ""))
        pack_size = int(rws[0].get("quantity", 1) or 1)
        stock_str = attrs.get("库存配置", "0")
        pack_limit = int(stock_str) if stock_str.isdigit() else 0
        price_str = attrs.get("标价", "")
        m_price = re.search(r"×\s*(\d+)", price_str)
        pack_price = int(m_price.group(1)) if m_price else 0
        unlock_text = attrs.get("解锁条件", "")
        # Skip the 1-time newbie free 4 wheat seeds (pack_price == 0) in favor of the daily 10-pack
        if pack_price == 0 and pack_size == 1:
            continue
        is_tree = "果树" in seed_name
        daily_total = pack_size * pack_limit
        entry = {
            "seedName": seed_name,
            "packSize": pack_size,
            "packLimit": pack_limit,
            "dailyLimit": 0 if is_tree else daily_total,
            "permanentLimit": daily_total if is_tree else 0,
            "packPrice": pack_price,
            "unlock": unlock_text,
            "isTree": is_tree,
        }
        seed_shop_limits_out.append(entry)
        if not is_tree:
            seed_shop_by_name[seed_name] = entry

    # Extract processing duration & recipes from all 445 home products (including tech/industrial!)
    duration_by_id: dict[str, int] = {}
    home_products_out: list[dict] = []
    needed_item_ids: set[str] = set()

    for pe in product_entries:
        d = details.get(pe.get("detailUrl", ""))
        if not d:
            continue
        attrs = attr_map(d)
        dur_str = attrs.get("耗时配置值", "")
        dur_val = int(dur_str) if dur_str.isdigit() else 0
        rewards = d.get("rewards") or []
        out_id = ""
        out_qty = 1
        out_href = ""
        for rw in rewards:
            rid = extract_item_id(rw.get("href", ""))
            if rid:
                out_id = rid
                out_qty = int(rw.get("quantity", 1) or 1)
                out_href = rw.get("href", "")
                if dur_val > 0 and (rid not in duration_by_id or dur_val < duration_by_id[rid]):
                    duration_by_id[rid] = dur_val
                if "/items/" in out_href:
                    needed_item_ids.add(rid)
                break
        if not out_id:
            for rel in d.get("relations") or []:
                if rel.get("relation") == "产出对应条目":
                    rid = extract_item_id(rel.get("to", ""))
                    if rid:
                        out_id = rid
                        out_href = rel.get("to", "")
                        if dur_val > 0 and rid not in duration_by_id:
                            duration_by_id[rid] = dur_val
                        if "/items/" in out_href:
                            needed_item_ids.add(rid)
                        break

        # Collect materials listed in product detail (materials / productRecipes)
        mats = []
        for mat in d.get("materials") or d.get("costs") or []:
            mid = extract_item_id(mat.get("href", ""))
            if mid:
                mats.append({
                    "id": mid,
                    "name": mat.get("name", ""),
                    "quantity": mat.get("quantity", 1),
                })
                if "/items/" in (mat.get("href") or ""):
                    needed_item_ids.add(mid)

        home_products_out.append({
            "id": str(d.get("id", "")),
            "name": d.get("title", ""),
            "outputId": out_id,
            "outputHref": out_href,
            "outputQty": out_qty,
            "outputType": attrs.get("产出类型", ""),
            "duration": dur_val,
            "materials": mats,
            "image": (pe.get("image") or {}).get("url", ""),
        })

    item_cat_by_id = {str(x.get("id")): x for x in items_entries}

    quality_group_by_food_id: dict[str, dict] = {}
    if isinstance(quality_ref, dict):
        for grp in quality_ref.get("items") or []:
            gname = grp.get("name", "")
            gid = str(grp.get("id", ""))
            for tier in grp.get("tiers") or []:
                tid = str(tier.get("id", ""))
                if tid:
                    quality_group_by_food_id[tid] = {
                        "groupId": gid,
                        "groupName": gname,
                        "tierLevel": int(tier.get("level", 1)),
                    }

    # Collect items from food recipes & seed harvests
    for fe in food_entries:
        d = details.get(fe.get("detailUrl", ""))
        if not d:
            continue
        for rec in d.get("productRecipes") or []:
            for mat in rec.get("required") or []:
                mid = extract_item_id(mat.get("href", ""))
                if mid:
                    needed_item_ids.add(mid)

    for se in seed_entries:
        d = details.get(se.get("detailUrl", ""))
        if not d:
            continue
        sh = d.get("seedHarvest") or {}
        for branch in ("base", "upgrade", "surprise"):
            for drop in sh.get(branch) or []:
                res = drop.get("resource") or {}
                rid = extract_item_id(res.get("href", ""))
                if rid:
                    needed_item_ids.add(rid)

    # Also include ALL backpack-relevant materials AND seeds
    KEEP_TAGS = {
        "食用作物", "食材", "料理半成品", "料理材料", "野果", "渔获", "牧场产物",
        "材料", "建材", "矿物", "木材", "加工材料", "纺织", "皮革", "花卉", "药材",
        "肉蛋奶", "家园材料", "工业材料", "矿石", "种子",
    }
    for ie in items_entries:
        tags = set(ie.get("tags") or [])
        cat = ie.get("category", "")
        if cat in ("采集工具", "任务道具", "外观", "图纸", "家具"):
            continue
        if tags & KEEP_TAGS:
            needed_item_ids.add(str(ie.get("id")))

    # Recursively fetch item details (up to 4 hops for deep tech crafting chains!)
    fetched_item_details: dict[str, dict] = {}
    frontier = set(needed_item_ids)
    for hop in range(4):
        to_fetch = [
            f"/content/v2/details/items/{iid}.json.gz"
            for iid in frontier
            if iid not in fetched_item_details and iid in item_cat_by_id
        ]
        if not to_fetch:
            break
        print(f"3.{hop+1}. Fetching {len(to_fetch)} item details (crops + food + tech/industrial)...")
        batch = fetch_many(to_fetch, workers=24)
        next_frontier: set[str] = set()
        for p, d in batch.items():
            iid = str(d.get("id", ""))
            if not iid:
                continue
            fetched_item_details[iid] = d
            for rec in d.get("productRecipes") or []:
                for mat in rec.get("required") or []:
                    mid = extract_item_id(mat.get("href", ""))
                    if mid and mid not in fetched_item_details:
                        next_frontier.add(mid)
        frontier = next_frontier

    # 4. Assemble seeds
    seeds_out = []
    crop_to_seed: dict[str, list[dict]] = {}
    for se in seed_entries:
        d = details.get(se.get("detailUrl", ""))
        if not d:
            continue
        attrs = attr_map(d)
        facets = se.get("facets") or {}
        fields = facets.get("适用田地") or [s.strip() for s in attrs.get("适用田地", "").split("、") if s.strip()]
        grow_min = parse_minutes(attrs.get("种植时长", "") or (facets.get("种植时长") or [""])[0])
        crop_star = parse_stars(attrs.get("作物星级", "") or (facets.get("作物星级") or ["1"])[0])
        needs_water = attrs.get("浇水", "") == "需要"
        sh = d.get("seedHarvest") or {}

        def parse_drops(branch_name: str) -> list[dict]:
            out = []
            for drop in sh.get(branch_name) or []:
                res = drop.get("resource") or {}
                rid = extract_item_id(res.get("href", ""))
                min_v = drop.get("minValue", res.get("quantity", 1))
                max_v = drop.get("maxValue", min_v)
                out.append({
                    "itemId": rid,
                    "name": res.get("name", ""),
                    "minQty": min_v,
                    "maxQty": max_v,
                    "avgQty": round((min_v + max_v) / 2.0, 2),
                    "rate": drop.get("rate", 10000),
                })
            return out

        base_drops = parse_drops("base")
        sname = d.get("title", "")
        shop_info = seed_shop_by_name.get(sname)
        seed_rec = {
            "id": str(d.get("id", "")),
            "name": sname,
            "star": crop_star,
            "fields": fields,
            "growMinutes": grow_min,
            "needsWater": needs_water,
            "dailyBuyLimit": shop_info["dailyLimit"] if shop_info else 0,
            "packPrice": shop_info["packPrice"] if shop_info else 0,
            "image": (se.get("image") or {}).get("url", ""),
            "baseHarvest": base_drops,
            "upgradeHarvest": parse_drops("upgrade"),
            "surpriseHarvest": parse_drops("surprise"),
        }
        seeds_out.append(seed_rec)

        for bd in base_drops:
            if bd["itemId"]:
                crop_to_seed.setdefault(bd["itemId"], []).append({
                    "seedId": seed_rec["id"],
                    "seedName": seed_rec["name"],
                    "growMinutes": grow_min,
                    "yield": bd["avgQty"],
                    "fields": fields,
                    "star": crop_star,
                })

    # 5. Assemble items with semantic group classification
    items_out: dict[str, dict] = {}
    for iid, d in fetched_item_details.items():
        attrs = attr_map(d)
        props = prop_map(d)
        price, market_tags = extract_sell(d)
        sources, techs = extract_relations(d)
        recipes = extract_recipes(d)
        cat_entry = item_cat_by_id.get(iid) or {}
        sub_type = props.get("type", attrs.get("标签", ""))
        tags = d.get("tags") or []
        seed_srcs = crop_to_seed.get(iid, [])

        # Classify group: seed / crop / semi / aux / tech / material
        if "种子" in tags or sub_type == "种子":
            group = "seed"
        elif seed_srcs:
            group = "crop"
        elif sub_type == "料理半成品" or ("料理半成品" in tags):
            group = "semi"
        elif sub_type in ("肉蛋奶", "料理材料", "奇波潜能果", "花卉") or any(t in tags for t in ("肉蛋奶", "料理材料", "野果", "渔获", "牧场产物")):
            group = "aux"
        elif recipes:
            group = "tech"  # craftable industrial/tech product (ingots, planks, bricks, cloth, leather, etc.)
        else:
            group = "material"  # raw non-crop material (wood, stone, ore, crystal, fiber, hide)

        # For seeds, infer grade from name prefix if itemProperties.grade is missing
        grade_val = int(props["grade"]) if props.get("grade", "").isdigit() else 0
        if group == "seed" and grade_val == 0:
            name_str = d.get("title", "")
            for idx_g, pref in enumerate(("普通", "优质", "卓越", "完美", "臻品"), 1):
                if name_str.startswith(pref):
                    grade_val = idx_g
                    break

        items_out[iid] = {
            "id": iid,
            "name": d.get("title", ""),
            "rarity": parse_stars(attrs.get("稀有度", d.get("subtitle", ""))),
            "grade": grade_val,
            "subType": sub_type,
            "group": group,
            "tags": tags,
            "sellPrice": price,
            "marketTags": market_tags,
            "sources": sources,
            "techs": techs,
            "processDuration": duration_by_id.get(iid, 0),
            "recipes": recipes,
            "seedSources": seed_srcs,
            "image": (cat_entry.get("image") or {}).get("url", ""),
        }

    # 6. Assemble foods
    foods_out = []
    all_market_tags: set[str] = set()
    for fe in food_entries:
        d = details.get(fe.get("detailUrl", ""))
        if not d:
            continue
        fid = str(d.get("id", ""))
        attrs = attr_map(d)
        price, market_tags = extract_sell(d)
        for t in market_tags:
            all_market_tags.add(t)
        sources, techs = extract_relations(d)
        recipes = extract_recipes(d)
        qinfo = quality_group_by_food_id.get(fid) or {}
        satiety_str = attrs.get("奇波饱腹值", "0")
        foods_out.append({
            "id": fid,
            "name": d.get("title", ""),
            "groupId": qinfo.get("groupId", fid),
            "groupName": qinfo.get("groupName", d.get("title", "")),
            "tierLevel": qinfo.get("tierLevel", 1),
            "category": d.get("category", ""),
            "rarity": parse_stars(attrs.get("稀有度", d.get("subtitle", ""))),
            "satiety": int(satiety_str) if satiety_str.isdigit() else 0,
            "effect": d.get("summary", ""),
            "sellPrice": price,
            "marketTags": market_tags,
            "sources": sources,
            "techs": techs,
            "cookDuration": duration_by_id.get(fid, 0),
            "recipes": recipes,
            "image": (fe.get("image") or {}).get("url", ""),
            "href": fe.get("href", ""),
        })

    for item in items_out.values():
        for t in item.get("marketTags") or []:
            all_market_tags.add(t)

    # Count groups
    group_counts: dict[str, int] = {}
    for it in items_out.values():
        group_counts[it["group"]] = group_counts.get(it["group"], 0) + 1

    payload = {
        "source": "promilia.wiki",
        "version": "国服公测 1.0.0.30（资源 3217420）",
        "updatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "counts": {
            "foods": len(foods_out),
            "seeds": len(seeds_out),
            "items": len(items_out),
            "products": len(home_products_out),
            "marketTags": len(all_market_tags),
        },
        "itemGroupCounts": group_counts,
        "marketTags": sorted(all_market_tags),
        "seedShopLimits": seed_shop_limits_out,
        "foods": foods_out,
        "seeds": seeds_out,
        "items": items_out,
        "products": home_products_out,
    }

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = OUT_PATH.stat().st_size / 1024.0
    print(f"Done in {time.time() - t0:.1f}s -> {OUT_PATH} ({size_kb:.1f} KB)")
    print("Counts:", payload["counts"])
    print("Item groups:", group_counts)


if __name__ == "__main__":
    main()
