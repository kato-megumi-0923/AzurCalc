(() => {
  const WIKI_BASE = "https://promilia.wiki";
  const BOOST_CYCLE = [1.0, 1.35, 1.5, 2.0];
  const TIER_NAMES = {
    1: "普通 · 1星",
    2: "优质 · 2星",
    3: "卓越 · 3星",
    4: "完美 · 4星",
    5: "臻品 · 5星",
  };

  let rawData = null;
  let foodsById = new Map();
  let itemsById = new Map();
  let seedsById = new Map();
  let seedItemIdByName = new Map();
  let analyzedFoods = [];
  let analyzedSeeds = [];
  let selectedFoodId = null;
  let plannerQty = 10;
  let deductInventory = true;

  const state = {
    tab: "foods",
    normalPlots: 12,
    fertilePlots: 0,
    farmSpeedPct: 0,
    plantPioneerPct: 0,
    waterPioneerPct: 0,
    waterSpeedPct: 0,
    seedSavePct: 0,
    techTool1: false,
    techTool2: false,
    techSoilLevel: 0,     // 0 | 1 (+0.1) | 2 (+0.2)
    techCookMaster: false, // +10% expected dish output
    techCookTool1: false,  // +10% cook speed
    techCookTool2: false,  // +10% cook speed
    homeLevel: 40,
    craftSpeedPct: 0,
    planHours: 8,
    marketBoosts: {},
    marketDate: "",
    onlineMarketPrices: {}, // exact itemId -> calculatedPrice from promilia.wiki live sync
    todayMarketTags: [],
    tomorrowMarketTags: [],
    usingTomorrowMarket: false,
    favorites: new Set(),
    inventory: {}, // itemId -> qty
    // filters
    tierFilter: "1",
    categoryFilter: "all",
    scopeFilter: "all",
    sortKey: "coinsPerPlotHour",
    foodSearch: "",
    cropStarFilter: "1",
    cropFieldFilter: "all",
    cropSortKey: "bestDishPerPlotHour",
    cropSearch: "",
    invGroupFilter: "all",
    invSearch: "",
    recTierMode: "all",
    recDayMode: "today",
    todayPlanHours: 8,
    todayIncludeDailyShop: true,
    tomorrowPlanHours: 4,
    tomorrowIncludeDailyShop: false,
    todayMarketBoostsSnapshot: null,
    recIncludeDailyShop: true,
    recUseStock: true,
    recLimitAux: true,
    recBoostedOnly: false,
    recRarityLow: true,
    recRarityPurple: true,
    recRarityGold: true,
    inventoryJsonPath: "",
  };

  const $ = id => document.getElementById(id);

  function fmtNum(n, digits = 1) {
    if (!Number.isFinite(n) || n === 0) return "—";
    if (Math.abs(n) >= 1000) return Math.round(n).toLocaleString("zh-CN");
    return Number(n.toFixed(digits)).toLocaleString("zh-CN");
  }

  function fmtDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return "—";
    if (sec < 60) return `${Math.round(sec)}秒`;
    const m = sec / 60;
    if (m < 60) return `${Number(m.toFixed(1))}分`;
    return `${Number((m / 60).toFixed(2))}时`;
  }

  function fmtPlotHours(ph) {
    if (!Number.isFinite(ph) || ph <= 0) return "—";
    if (ph < 1) return `${Number((ph * 60).toFixed(1))} 田·分`;
    return `${Number(ph.toFixed(2))} 田·时`;
  }

  function thumbUrl(path) {
    if (!path) return "./icons/app.png";
    return path.startsWith("http") ? path : WIKI_BASE + path;
  }

  function getTotalPlots() {
    return Math.max(0, (state.normalPlots || 0) + (state.fertilePlots || 0));
  }

  function getEffectivePlotsForFertile() {
    const n = Math.max(0, state.normalPlots || 0);
    const f = Math.max(0, state.fertilePlots || 0);
    return n + f * 1.25;
  }

  function getYieldMultiplier(supportsFertile) {
    if (!supportsFertile) return 1.0;
    const total = (state.normalPlots || 0) + (state.fertilePlots || 0);
    if (total <= 0) return 1.0;
    return ((state.normalPlots || 0) * 1.0 + (state.fertilePlots || 0) * 1.25) / total;
  }

  function getMarketMultiplier(tags) {
    let mult = 1.0;
    let matchedTag = "";
    for (const t of tags || []) {
      const m = state.marketBoosts[t] || 1.0;
      if (m > mult) {
        mult = m;
        matchedTag = t;
      }
    }
    return { mult, matchedTag };
  }

  function getGrowTimeFactor() {
    const pioneerReduce = Math.min(0.6, (Number(state.plantPioneerPct || 0) + Number(state.waterPioneerPct || 0)) / 100);
    const techReduce = (state.techTool1 ? 0.05 : 0) + (state.techTool2 ? 0.05 : 0);
    const speedDiv = 1 + Number(state.waterSpeedPct || 0) / 100;
    return Math.max(0.2, ((1 - pioneerReduce) * (1 - techReduce)) / speedDiv);
  }

  function getEffectiveCraftSpeedFactor() {
    const techBonus = (state.techCookTool1 ? 10 : 0) + (state.techCookTool2 ? 10 : 0);
    return 1 + (Number(state.craftSpeedPct || 0) + techBonus) / 100;
  }

  function getCookOutputMultiplier() {
    return state.techCookMaster ? 1.1 : 1.0;
  }

  function getSeedEffectiveCostFactor() {
    // With p% chance not to consume a seed (up to 80%), each planted plot consumes (1 - p) seeds on average
    return Math.max(0.2, 1 - Number(state.seedSavePct || 0) / 100);
  }

  function effectiveSeedMetrics(seed) {
    const base = (seed.baseHarvest && seed.baseHarvest[0]) || null;
    const baseYield = base ? Number(base.avgQty || 1) : 1;
    const supportsFertile = (seed.fields || []).includes("良田");
    const yieldMult = getYieldMultiplier(supportsFertile);
    const soilBonus = state.techSoilLevel === 2 ? 0.2 : state.techSoilLevel === 1 ? 0.1 : 0;
    const effYield = baseYield * yieldMult + soilBonus;
    const baseGrowMin = Number(seed.growMinutes || 0);
    const effGrowMin = baseGrowMin > 0 ? baseGrowMin * getGrowTimeFactor() : 0;
    const plotHoursPerUnit = effYield > 0 && effGrowMin > 0 ? (effGrowMin / 60) / effYield : 0;
    return {
      cropId: base ? base.itemId : "",
      cropName: base ? base.name : seed.name,
      baseYield,
      effYield,
      baseGrowMin,
      effGrowMin,
      plotHoursPerUnit,
      supportsFertile,
    };
  }

  function pickBestSeedForItem(item) {
    const sources = item.seedSources || [];
    if (!sources.length) return null;
    let best = null;
    for (const s of sources) {
      const fullSeed = seedsById.get(s.seedId);
      if (!fullSeed) continue;
      const m = effectiveSeedMetrics(fullSeed);
      if (!best || (m.plotHoursPerUnit > 0 && m.plotHoursPerUnit < best.metrics.plotHoursPerUnit)) {
        best = { seed: fullSeed, metrics: m };
      }
    }
    return best;
  }

  function expandMaterial(matId, matName, qty, depth = 0) {
    const item = itemsById.get(matId) || foodsById.get(matId);
    const craftSpeedFactor = 1 + state.craftSpeedPct / 100;
    const node = {
      id: matId,
      name: item ? item.name : matName,
      qty,
      kind: "aux",
      directSell: item ? Number(item.sellPrice || 0) * qty : 0,
      processSec: 0,
      plotHours: 0,
      seedInfo: null,
      sources: item ? (item.sources || []) : [],
      children: [],
    };
    if (!item || depth > 4) return node;

    if (item.recipes && item.recipes.length > 0) {
      const rec = item.recipes[0];
      const outQty = Number(rec.quantity || 1);
      const runs = qty / outQty;
      const unitDur = Number(item.processDuration || item.cookDuration || 0);
      node.kind = "semi";
      node.processSec = (runs * unitDur) / craftSpeedFactor;
      for (const req of rec.required || []) {
        const child = expandMaterial(req.id, req.name, Number(req.quantity || 1) * runs, depth + 1);
        node.children.push(child);
        node.plotHours += child.plotHours;
        node.processSec += child.processSec;
      }
      return node;
    }

    const seedPick = pickBestSeedForItem(item);
    if (seedPick) {
      node.kind = "crop";
      node.seedInfo = seedPick;
      node.plotHours = qty * seedPick.metrics.plotHoursPerUnit;
      return node;
    }

    node.kind = "aux";
    return node;
  }

  function collectLeaves(nodes, cropMap, auxMap, semiMap) {
    for (const n of nodes) {
      if (n.kind === "semi") {
        const cur = semiMap.get(n.id) || { id: n.id, name: n.name, qty: 0, processSec: 0 };
        cur.qty += n.qty;
        cur.processSec += n.processSec;
        semiMap.set(n.id, cur);
        collectLeaves(n.children, cropMap, auxMap, semiMap);
      } else if (n.kind === "crop") {
        const cur = cropMap.get(n.id) || {
          id: n.id, name: n.name, qty: 0, plotHours: 0, directSell: 0, seedInfo: n.seedInfo,
        };
        cur.qty += n.qty;
        cur.plotHours += n.plotHours;
        cur.directSell += n.directSell;
        cropMap.set(n.id, cur);
      } else {
        const cur = auxMap.get(n.id) || {
          id: n.id, name: n.name, qty: 0, directSell: 0, sources: n.sources,
        };
        cur.qty += n.qty;
        cur.directSell += n.directSell;
        auxMap.set(n.id, cur);
      }
    }
  }

  // Compute max dishes craftable right now using existing inventory (both existing semi-finished AND raw crops -> semi-finished!)
  function computeInventoryCraftable(dish) {
    if (!dish.recipes || !dish.recipes.length) return 0;
    const invKeys = Object.keys(state.inventory);
    if (invKeys.length === 0) return 0;

    // Clone inventory pool for simulation
    const pool = {};
    for (const k of invKeys) pool[k] = Number(state.inventory[k] || 0);

    function canConsume(itemId, needQty, depth = 0) {
      const have = pool[itemId] || 0;
      if (have >= needQty) {
        pool[itemId] = have - needQty;
        return true;
      }
      const short = needQty - have;
      const item = itemsById.get(itemId);
      if (!item || !item.recipes || !item.recipes.length || depth > 3) return false;
      pool[itemId] = 0;
      const rec = item.recipes[0];
      const runs = Math.ceil(short / Number(rec.quantity || 1));
      for (const req of rec.required || []) {
        if (!canConsume(req.id, Number(req.quantity || 1) * runs, depth + 1)) return false;
      }
      const produced = runs * Number(rec.quantity || 1);
      pool[itemId] = produced - short;
      return true;
    }

    const rec = dish.recipes[0];
    let made = 0;
    const cap = 5000;
    while (made < cap) {
      const snapshot = { ...pool };
      let ok = true;
      for (const req of rec.required || []) {
        if (!canConsume(req.id, Number(req.quantity || 1), 0)) {
          ok = false;
          break;
        }
      }
      if (!ok) {
        Object.assign(pool, snapshot);
        break;
      }
      made += Number(rec.quantity || 1);
    }
    return made;
  }

  function recomputeAll() {
    if (!rawData) return;
    const craftSpeedFactor = 1 + state.craftSpeedPct / 100;
    const totalPlots = getTotalPlots();
    const effPlots = getEffectivePlotsForFertile();
    $("effPlotsBadge").textContent = state.fertilePlots > 0
      ? `共 ${totalPlots} 块 · 等效 ${Number(effPlots.toFixed(2))} 块`
      : `共 ${totalPlots} 块`;

    analyzedFoods = [];
    const bestDishByCropId = new Map();

    for (const f of rawData.foods) {
      if (!f.recipes || f.recipes.length === 0) continue;
      const rec = f.recipes[0];
      const outQty = Number(rec.quantity || 1);
      const tree = [];
      let totalPlotHours = 0;
      let millSec = 0;

      for (const req of rec.required || []) {
        const node = expandMaterial(req.id, req.name, Number(req.quantity || 1) / outQty, 0);
        tree.push(node);
        totalPlotHours += node.plotHours;
        millSec += node.processSec;
      }

      const cropMap = new Map();
      const auxMap = new Map();
      const semiMap = new Map();
      collectLeaves(tree, cropMap, auxMap, semiMap);

      let rawDirectSell = 0;
      for (const c of cropMap.values()) rawDirectSell += c.directSell;
      for (const a of auxMap.values()) rawDirectSell += a.directSell;

      const cookSec = Number(f.cookDuration || 0) / getEffectiveCraftSpeedFactor();
      const totalCraftSec = millSec + cookSec;
      const { mult: marketMult, matchedTag } = getMarketMultiplier(f.marketTags);
      const basePrice = Number(f.sellPrice || 0);
      const onlineExact = !state.usingTomorrowMarket ? state.onlineMarketPrices[f.id] : 0;
      const effectivePrice = onlineExact > 0 ? onlineExact : Math.round(basePrice * marketMult);
      const cookYieldMult = getCookOutputMultiplier();
      const expectedValuePerCraft = effectivePrice * cookYieldMult;

      const coinsPerPlotHour = totalPlotHours > 0 && expectedValuePerCraft > 0 ? expectedValuePerCraft / totalPlotHours : 0;
      const coinsPerCookHour = cookSec > 0 && expectedValuePerCraft > 0 ? expectedValuePerCraft / (cookSec / 3600) : 0;
      const valueMultiplier = rawDirectSell > 0 && expectedValuePerCraft > 0 ? expectedValuePerCraft / rawDirectSell : 0;
      const satietyPerPlotHour = totalPlotHours > 0 && f.satiety > 0 ? f.satiety / totalPlotHours : 0;
      const isPureFarm = auxMap.size === 0 && totalPlotHours > 0;
      const inventoryCraftable = computeInventoryCraftable(f);
      const inventoryValue = Math.round(inventoryCraftable * expectedValuePerCraft);

      const row = {
        ...f,
        tree,
        crops: Array.from(cropMap.values()),
        aux: Array.from(auxMap.values()),
        semis: Array.from(semiMap.values()),
        rawDirectSell,
        totalPlotHours,
        millSec,
        cookSec,
        totalCraftSec,
        marketMult,
        matchedTag,
        basePrice,
        effectivePrice,
        coinsPerPlotHour,
        totalPlotsCoinsPerHour: coinsPerPlotHour * totalPlots,
        coinsPerCookHour,
        valueMultiplier,
        satietyPerPlotHour,
        isPureFarm,
        inventoryCraftable,
        inventoryValue,
      };
      analyzedFoods.push(row);

      for (const c of row.crops) {
        const prev = bestDishByCropId.get(c.id);
        if (!prev || row.coinsPerPlotHour > prev.coinsPerPlotHour) {
          bestDishByCropId.set(c.id, row);
        }
      }
    }

    analyzedSeeds = rawData.seeds.map(seed => {
      const m = effectiveSeedMetrics(seed);
      const cropItem = itemsById.get(m.cropId);
      const basePrice = cropItem ? Number(cropItem.sellPrice || 0) : 0;
      const marketTags = cropItem ? (cropItem.marketTags || []) : [];
      const { mult: marketMult, matchedTag } = getMarketMultiplier(marketTags);
      const directPrice = Math.round(basePrice * marketMult);
      const directPerPlotHour = m.plotHoursPerUnit > 0 && directPrice > 0 ? directPrice / m.plotHoursPerUnit : 0;
      const bestDish = bestDishByCropId.get(m.cropId) || null;
      const bestDishPerPlotHour = bestDish ? bestDish.coinsPerPlotHour : 0;
      const liftRatio = directPerPlotHour > 0 && bestDishPerPlotHour > 0 ? bestDishPerPlotHour / directPerPlotHour : 0;

      return {
        ...seed, ...m, marketTags, marketMult, matchedTag,
        directPrice, directPerPlotHour, bestDish, bestDishPerPlotHour, liftRatio,
      };
    });

    updateGlobalKpi();
    updateInventoryBadge();
    renderCurrentTab();
  }

  function updateGlobalKpi() {
    const candidates = analyzedFoods
      .filter(f => state.tierFilter === "all" || String(f.tierLevel) === state.tierFilter)
      .filter(f => f.coinsPerPlotHour > 0)
      .sort((a, b) => b.coinsPerPlotHour - a.coinsPerPlotHour);
    const top = candidates[0];
    if (top) {
      $("kpiTopPerPlot").textContent = `${fmtNum(top.coinsPerPlotHour, 1)} 币/时`;
      $("kpiTopName").textContent = `${top.name}${top.marketMult > 1 ? ` ×${top.marketMult}` : ""}`;
    } else {
      $("kpiTopPerPlot").textContent = "—";
      $("kpiTopName").textContent = "无匹配";
    }
  }

  function updateInventoryBadge() {
    const count = Object.values(state.inventory).filter(v => v > 0).length;
    const badge = $("invTabBadge");
    badge.hidden = count === 0;
    badge.textContent = String(count);
  }

  function renderCurrentTab() {
    if (state.tab === "foods") renderFoodsTable();
    else if (state.tab === "crops") renderCropsTable();
    else if (state.tab === "market") renderMarketPlan();
    else if (state.tab === "recommend") renderRecommendTab();
    else if (state.tab === "inventory") renderInventoryTab();
  }

  function renderMarketTags() {
    const bar = $("marketTagBar");
    bar.innerHTML = "";
    for (const tag of rawData.marketTags || []) {
      const mult = state.marketBoosts[tag] || 1.0;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mtag-btn" + (mult > 1 ? " boosted" : "");
      btn.innerHTML = mult > 1
        ? `<span>${tag}</span><span class="mult-badge">×${mult}</span>`
        : `<span>${tag}</span>`;
      btn.addEventListener("click", () => {
        const idx = BOOST_CYCLE.indexOf(mult);
        const next = BOOST_CYCLE[(idx + 1) % BOOST_CYCLE.length];
        if (next <= 1.0) delete state.marketBoosts[tag];
        else state.marketBoosts[tag] = next;
        renderMarketTags();
        recomputeAll();
        saveSettings();
      });
      bar.appendChild(btn);
    }
  }

  function renderFoodsTable() {
    const q = state.foodSearch.trim().toLowerCase();
    const list = analyzedFoods.filter(f => {
      if (state.tierFilter !== "all" && String(f.tierLevel) !== state.tierFilter) return false;
      if (state.categoryFilter !== "all" && f.category !== state.categoryFilter) return false;
      if (state.scopeFilter === "craftableNow" && f.inventoryCraftable <= 0) return false;
      if (state.scopeFilter === "pureFarm" && !f.isPureFarm) return false;
      if (state.scopeFilter === "boosted" && f.marketMult <= 1) return false;
      if (state.scopeFilter === "favorites" && !state.favorites.has(f.id)) return false;
      if (q) {
        const hay = [
          f.name, f.groupName, f.category,
          ...(f.marketTags || []),
          ...f.crops.map(c => c.name),
          ...f.aux.map(a => a.name),
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => (b[state.sortKey] || 0) - (a[state.sortKey] || 0));
    const totalPlots = getTotalPlots();
    $("foodCountText").textContent = `共 ${list.length} 道料理（常规田 ${state.normalPlots} + 良田 ${state.fertilePlots} = ${totalPlots} 块）`;

    const tbody = $("foodTableBody");
    tbody.innerHTML = "";
    const frag = document.createDocumentFragment();

    for (const f of list) {
      const tr = document.createElement("tr");
      if (f.id === selectedFoodId) tr.className = "selected";

      const isFav = state.favorites.has(f.id);
      const badges = [];
      badges.push(`<span class="pill">${TIER_NAMES[f.tierLevel] || `${f.tierLevel}档`}</span>`);
      if (f.isPureFarm) badges.push(`<span class="pill pill-green">纯种植</span>`);
      else if (f.aux.length > 0) badges.push(`<span class="pill pill-blue">含辅助料</span>`);
      if (f.marketMult > 1) badges.push(`<span class="pill pill-gold">行情 ×${f.marketMult}</span>`);
      else if (f.marketTags.length) badges.push(`<span class="pill">${f.marketTags[0]}</span>`);

      const invCol = f.inventoryCraftable > 0
        ? `<span class="pill pill-green">${f.inventoryCraftable} 份</span><div class="muted-val">${fmtNum(f.inventoryValue, 0)} 币</div>`
        : `<span class="muted-val">—</span>`;

      tr.innerHTML = `
        <td><button class="fav-btn ${isFav ? "active" : ""}" title="收藏">★</button></td>
        <td>
          <div class="dish-cell">
            <img class="item-thumb" src="${thumbUrl(f.image)}" loading="lazy" alt="" onerror="this.src='./icons/app.png'" />
            <div>
              <div class="dish-name">${f.name}</div>
              <div class="dish-sub">${badges.join("")}</div>
            </div>
          </div>
        </td>
        <td class="num">
          <span class="coin-val">${fmtNum(f.effectivePrice, 0)}</span>
          ${f.marketMult > 1 ? `<div class="muted-val">原 ${f.basePrice}</div>` : ""}
        </td>
        <td class="num">${fmtPlotHours(f.totalPlotHours)}</td>
        <td class="num"><span class="rate-val">${fmtNum(f.coinsPerPlotHour, 1)}</span></td>
        <td class="num"><span class="coin-val">${fmtNum(f.totalPlotsCoinsPerHour, 0)}</span></td>
        <td class="num">${invCol}</td>
        <td class="num">${f.valueMultiplier > 0 ? `${f.valueMultiplier.toFixed(2)}×` : "—"}</td>
      `;

      tr.querySelector(".fav-btn").addEventListener("click", e => {
        e.stopPropagation();
        if (state.favorites.has(f.id)) state.favorites.delete(f.id);
        else state.favorites.add(f.id);
        renderFoodsTable();
        saveSettings();
      });

      tr.addEventListener("click", () => {
        selectedFoodId = f.id;
        renderFoodsTable();
        renderDetailPanel(f);
      });

      frag.appendChild(tr);
    }
    tbody.appendChild(frag);

    if (selectedFoodId) {
      const cur = analyzedFoods.find(x => x.id === selectedFoodId);
      if (cur) renderDetailPanel(cur);
    } else if (list.length > 0) {
      selectedFoodId = list[0].id;
      tbody.firstElementChild?.classList.add("selected");
      renderDetailPanel(list[0]);
    }
  }

  function renderTreeNodeHtml(node) {
    const owned = Number(state.inventory[node.id] || 0);
    const ownedBadge = owned > 0 ? `<span class="pill pill-green">库存 ${owned}</span>` : "";
    let meta = "";
    if (node.kind === "semi") {
      meta = `加工耗时 ${fmtDuration(node.processSec)} · 占用 ${fmtPlotHours(node.plotHours)}`;
    } else if (node.kind === "crop" && node.seedInfo) {
      const m = node.seedInfo.metrics;
      meta = `${node.seedInfo.seed.name} · ${(node.seedInfo.seed.fields || []).join("/")} · 生长 ${fmtDuration(m.effGrowMin * 60)} 均产 ${Number(m.effYield.toFixed(2))}`;
    } else {
      meta = `${(node.sources || []).join(" / ") || "非种植材料"} · 直卖参考 ${node.directSell} 币`;
    }
    const childrenHtml = node.children && node.children.length
      ? `<div class="tree-children">${node.children.map(renderTreeNodeHtml).join("")}</div>`
      : "";
    return `
      <div class="tree-node">
        <div class="tree-node-top">
          <span>${node.name} ${ownedBadge}</span>
          <span>×${Number(node.qty.toFixed(2))}</span>
        </div>
        <div class="tree-node-sub">${meta}</div>
        ${childrenHtml}
      </div>
    `;
  }

  function renderDetailPanel(f) {
    $("detailEmpty").hidden = true;
    const body = $("detailBody");
    body.hidden = false;

    const totalPlots = getTotalPlots();
    const effectiveQtyToFarm = deductInventory ? Math.max(0, plannerQty - f.inventoryCraftable) : plannerQty;
    const totalNeedPlotHours = f.totalPlotHours * effectiveQtyToFarm;
    const wallHoursForPlots = totalPlots > 0 ? totalNeedPlotHours / totalPlots : 0;
    const cookYieldMult = getCookOutputMultiplier();
    const totalCoins = Math.round(f.effectivePrice * cookYieldMult * plannerQty);
    const totalCraft = f.totalCraftSec * plannerQty;
    const seedCostFactor = getSeedEffectiveCostFactor();

    const cropSummaryHtml = f.crops.length
      ? f.crops.map(c => {
          const totalNeed = c.qty * plannerQty;
          const have = Number(state.inventory[c.id] || 0);
          const deficit = deductInventory ? Math.max(0, totalNeed - have) : totalNeed;
          const harvests = c.seedInfo && deficit > 0 ? Math.ceil(deficit / c.seedInfo.metrics.effYield) : 0;
          const seedsNeeded = harvests > 0 ? Math.ceil(harvests * seedCostFactor) : 0;
          const extra = deductInventory && have > 0 ? `（已有 ${have}，还缺 <b>${Number(deficit.toFixed(1))}</b>）` : "";
          let seedNote = "";
          if (harvests > 0 && c.seedInfo) {
            const seedInvId = seedItemIdByName.get(c.seedInfo.seed.name) || "";
            const ownedSeeds = seedInvId ? Number(state.inventory[seedInvId] || 0) : 0;
            const dailyLim = Number(c.seedInfo.seed.dailyBuyLimit || 0);
            const limBtn = `<button type="button" class="info-bang-btn" data-open-seed-modal="1" title="查看所有种子每日限购数量">!</button>`;
            const limTag = dailyLim > 0 ? ` · 日限购 ${dailyLim} 粒 ${limBtn}` : ` ${limBtn}`;
            const saveHint = seedsNeeded < harvests ? `（省种后实耗 ${seedsNeeded} 粒）` : "";
            if (ownedSeeds >= seedsNeeded) {
              seedNote = ` · 种子库存 <b>${ownedSeeds}</b> 粒（够用${saveHint}）${limTag}`;
            } else if (ownedSeeds > 0) {
              seedNote = ` · 种子库存 <b>${ownedSeeds}</b> 粒（还缺 <b style="color:#b94a3e">${seedsNeeded - ownedSeeds}</b> 粒${saveHint}）${limTag}`;
            } else {
              seedNote = ` · 需种子 <b>${seedsNeeded}</b> 粒${saveHint}${limTag}`;
            }
          }
          return `<div class="tree-node-sub">• ${c.name}：共需 <b>${Number(totalNeed.toFixed(1))}</b> ${extra} → 需种 <b>${harvests}</b> 块田次${seedNote}</div>`;
        }).join("")
      : `<div class="tree-node-sub">无农田作物依赖</div>`;

    const auxSummaryHtml = f.aux.length
      ? f.aux.map(a => {
          const totalNeed = a.qty * plannerQty;
          const have = Number(state.inventory[a.id] || 0);
          const deficit = deductInventory ? Math.max(0, totalNeed - have) : totalNeed;
          const extra = deductInventory && have > 0 ? `（已有 ${have}，还缺 <b>${Number(deficit.toFixed(1))}</b>）` : "";
          return `<div class="tree-node-sub">• ${a.name}：共需 <b>${Number(totalNeed.toFixed(1))}</b> ${extra}</div>`;
        }).join("")
      : "";

    body.innerHTML = `
      <div class="detail-header">
        <img src="${thumbUrl(f.image)}" alt="" onerror="this.src='./icons/app.png'" />
        <div>
          <h3 class="detail-title">${f.name}</h3>
          <div class="dish-sub">
            <span class="pill">${f.category}</span>
            <span class="pill">${TIER_NAMES[f.tierLevel] || `${f.tierLevel}档`}</span>
            ${f.satiety ? `<span class="pill">奇波饱腹 +${f.satiety}</span>` : ""}
            ${f.inventoryCraftable > 0 ? `<span class="pill pill-green">现可做 ${f.inventoryCraftable} 份</span>` : ""}
            ${f.marketMult > 1 ? `<span class="pill pill-gold">行情 ×${f.marketMult}</span>` : ""}
          </div>
          <p class="detail-effect">${f.effect || "暂无附加说明"}</p>
        </div>
      </div>

      <div class="stat-grid">
        <div class="stat-box primary">
          <div class="lbl">单块田时薪</div>
          <div class="val">${fmtNum(f.coinsPerPlotHour, 1)} 币/时</div>
        </div>
        <div class="stat-box gold">
          <div class="lbl">单份交易站售价</div>
          <div class="val">${fmtNum(f.effectivePrice, 0)} 币</div>
        </div>
        <div class="stat-box">
          <div class="lbl">${totalPlots} 块田总时薪</div>
          <div class="val">${fmtNum(f.totalPlotsCoinsPerHour, 0)} 币/时</div>
        </div>
        <div class="stat-box">
          <div class="lbl">库存可变现</div>
          <div class="val">${f.inventoryCraftable > 0 ? `${fmtNum(f.inventoryValue, 0)} 币` : "—"}</div>
        </div>
      </div>

      <div class="sec-title">
        <span>完整生产链（单份）</span>
        <span class="muted-val">加工+烹饪 ${fmtDuration(f.totalCraftSec)}</span>
      </div>
      <div class="tree-list">
        ${f.tree.map(renderTreeNodeHtml).join("")}
      </div>

      <div class="planner-box">
        <div class="planner-row">
          <strong style="color:var(--forest)">批量产能算盘</strong>
          <div class="num-stepper">
            <button type="button" id="planDec">−</button>
            <input type="number" id="planQtyInput" min="1" max="9999" value="${plannerQty}" />
            <button type="button" id="planInc">+</button>
            <span class="unit">份</span>
          </div>
        </div>
        <label class="planner-toggle">
          <input type="checkbox" id="chkDeductInv" ${deductInventory ? "checked" : ""} />
          <span>扣除当前库存，只算还需补种的田地耗时</span>
        </label>
        <div class="planner-result">
          <div>预计总售价<strong>${fmtNum(totalCoins, 0)} 硬币</strong></div>
          <div>${totalPlots}块田补种耗时<strong>${wallHoursForPlots > 0 ? fmtDuration(wallHoursForPlots * 3600) : "库存已够"}</strong></div>
          <div>加工/烹饪总耗时<strong>${fmtDuration(totalCraft)}</strong></div>
          <div>原料直卖价值<strong>${fmtNum(f.rawDirectSell * plannerQty, 0)} 硬币</strong></div>
        </div>
        <div style="margin-top:8px">
          ${cropSummaryHtml}
          ${auxSummaryHtml}
        </div>
      </div>

      <div class="detail-footer">
        <span class="muted-val">${(f.techs || []).length ? `前置科技：${f.techs.join(" / ")}` : "基础配方"}</span>
        <button type="button" class="btn-link" id="btnOpenWiki">在星原档案室查看原词条 ↗</button>
      </div>
    `;

    const qtyInput = $("planQtyInput");
    const applyQty = val => {
      plannerQty = Math.max(1, Math.min(9999, Math.round(Number(val) || 1)));
      renderDetailPanel(f);
    };
    $("planDec").addEventListener("click", () => applyQty(plannerQty - 5 > 0 ? plannerQty - 5 : 1));
    $("planInc").addEventListener("click", () => applyQty(plannerQty + 5));
    qtyInput.addEventListener("change", () => applyQty(qtyInput.value));
    $("chkDeductInv").addEventListener("change", e => {
      deductInventory = e.target.checked;
      renderDetailPanel(f);
    });

    $("btnOpenWiki").addEventListener("click", () => {
      const url = WIKI_BASE + (f.href || `/food/${f.id}`);
      if (window.mygo && window.mygo.call) {
        window.mygo.call("SettingsService.OpenExternal", url).catch(() => window.open(url, "_blank"));
      } else {
        window.open(url, "_blank");
      }
    });
  }

  function renderCropsTable() {
    const q = state.cropSearch.trim().toLowerCase();
    const list = analyzedSeeds.filter(s => {
      if (state.cropStarFilter !== "all" && String(s.star) !== state.cropStarFilter) return false;
      if (state.cropFieldFilter !== "all" && !(s.fields || []).includes(state.cropFieldFilter)) return false;
      if (q && !(s.name + " " + s.cropName).toLowerCase().includes(q)) return false;
      return true;
    });

    list.sort((a, b) => {
      if (state.cropSortKey === "growMinutes") return (a.effGrowMin || 9999) - (b.effGrowMin || 9999);
      return (b[state.cropSortKey] || 0) - (a[state.cropSortKey] || 0);
    });

    $("cropCountText").textContent = `共 ${list.length} 种种子（常规田 ${state.normalPlots} + 良田 ${state.fertilePlots} 加权折算）`;

    const tbody = $("cropTableBody");
    tbody.innerHTML = "";
    const frag = document.createDocumentFragment();

    for (const s of list) {
      const tr = document.createElement("tr");
      const bestBtn = s.bestDish
        ? `<button type="button" class="link-btn-dish" data-dish-id="${s.bestDish.id}">${s.bestDish.name}</button>`
        : `<span class="muted-val">暂无配方</span>`;
      const ownedCrop = Number(state.inventory[s.cropId] || 0);
      const seedInvId = seedItemIdByName.get(s.name) || "";
      const ownedSeed = seedInvId ? Number(state.inventory[seedInvId] || 0) : 0;
      const totalPlots = getTotalPlots();
      const dailyLim = Number(s.dailyBuyLimit || 0);
      let limitCellHtml = `<span class="muted-val">非日购（收获返还）</span>`;
      if (dailyLim > 0) {
        const seedsPerHourAllPlots = s.effGrowMin > 0 ? totalPlots * (60 / s.effGrowMin) : 0;
        const sustainHours = seedsPerHourAllPlots > 0 ? dailyLim / seedsPerHourAllPlots : 999;
        const bottleneckText = sustainHours < state.planHours
          ? `<span style="color:#b5472a;font-weight:700">约 ${sustainHours.toFixed(1)}h 断种</span>`
          : `<span class="muted-val">日限 ${dailyLim} 粒</span>`;
        limitCellHtml = `
          <div class="limit-hint-row">
            <span>${dailyLim} 粒/天</span>
            <button type="button" class="info-bang-btn" data-open-seed-modal="1" title="查看所有种子每日限购数量">!</button>
          </div>
          <div class="dish-sub">${bottleneckText}</div>
        `;
      }
      tr.innerHTML = `
        <td>
          <div class="dish-cell">
            <img class="item-thumb" src="${thumbUrl(s.image)}" loading="lazy" alt="" onerror="this.src='./icons/app.png'" />
            <div>
              <div class="dish-name">${s.name}</div>
              <div class="dish-sub">
                ${s.star ? `<span class="pill">${TIER_NAMES[s.star] || s.star + "星"}</span>` : ""}
                <span>收获：${s.cropName}</span>
                ${ownedSeed > 0 ? `<span class="pill pill-blue">种子 ${ownedSeed}</span>` : ""}
                ${ownedCrop > 0 ? `<span class="pill pill-green">作物 ${ownedCrop}</span>` : ""}
                ${s.marketMult > 1 ? `<span class="pill pill-gold">行情 ×${s.marketMult}</span>` : ""}
              </div>
            </div>
          </div>
        </td>
        <td>${(s.fields || []).map(x => `<span class="pill">${x}</span>`).join(" ")}</td>
        <td class="num">${fmtDuration(s.effGrowMin * 60)}</td>
        <td class="num">${Number(s.effYield.toFixed(2))} 个</td>
        <td class="num"><span class="coin-val">${fmtNum(s.directPrice, 0)}</span></td>
        <td class="num">${fmtNum(s.directPerPlotHour, 1)}</td>
        <td>${limitCellHtml}</td>
        <td>${bestBtn}</td>
        <td class="num"><span class="rate-val">${fmtNum(s.bestDishPerPlotHour, 1)}</span></td>
        <td class="num">${s.liftRatio > 0 ? `<span class="pill pill-green">${s.liftRatio.toFixed(2)}×</span>` : "—"}</td>
      `;
      const jump = tr.querySelector(".link-btn-dish");
      if (jump) {
        jump.addEventListener("click", e => {
          e.stopPropagation();
          const target = analyzedFoods.find(x => x.id === jump.dataset.dishId);
          if (target) {
            selectedFoodId = target.id;
            state.tierFilter = String(target.tierLevel);
            $("tierFilter").value = state.tierFilter;
            switchTab("foods");
          }
        });
      }
      frag.appendChild(tr);
    }
    tbody.appendChild(frag);
  }

  function renderMarketPlan() {
    const totalPlots = getTotalPlots();
    const activeTags = Object.entries(state.marketBoosts).filter(([, m]) => m > 1);
    const desc = $("marketPlanDesc");
    if (activeTags.length > 0) {
      desc.textContent = `当前涨价：${activeTags.map(([t, m]) => `${t} ×${m}`).join("、")}。基于 常规田 ${state.normalPlots} + 良田 ${state.fertilePlots}（共 ${totalPlots} 块）、每日 ${state.planHours} 小时测算：`;
    } else {
      desc.textContent = `尚未勾选涨价标签，按常规基础售价（1.0×）基于 常规田 ${state.normalPlots} + 良田 ${state.fertilePlots}（共 ${totalPlots} 块）、每日 ${state.planHours} 小时测算：`;
    }

    const tierNum = state.tierFilter === "all" ? null : Number(state.tierFilter);
    let pool = analyzedFoods.filter(f => f.coinsPerPlotHour > 0 && f.isPureFarm);
    if (tierNum) pool = pool.filter(f => f.tierLevel === tierNum);
    if (activeTags.length > 0) {
      const boosted = pool.filter(f => f.marketMult > 1);
      if (boosted.length >= 3) pool = boosted;
    }
    pool.sort((a, b) => b.coinsPerPlotHour - a.coinsPerPlotHour);
    const topList = pool.slice(0, 6);

    const grid = $("marketPlanGrid");
    grid.innerHTML = "";
    topList.forEach((f, idx) => {
      const hourlyTotal = f.coinsPerPlotHour * totalPlots;
      const dailyTotal = hourlyTotal * state.planHours;
      const dishesPerHour = f.totalPlotHours > 0 ? totalPlots / f.totalPlotHours : 0;
      const theoreticalDishesPerDay = dishesPerHour * state.planHours;
      const cropText = f.crops.map(c => `${c.name}（约 ${Math.round(c.qty * dishesPerHour)}/时）`).join(" + ");

      // Check seed daily purchase limit bottleneck (only counting daily shop purchase limit for steady-state daily output)
      let maxDishesByDailySeeds = Infinity;
      let bottleneckCrop = "";
      let bottleneckLimit = 0;
      const seedCostFactor = getSeedEffectiveCostFactor();
      const cookYieldMult = getCookOutputMultiplier();
      for (const c of f.crops) {
        if (!c.seedInfo) continue;
        const lim = Number(c.seedInfo.seed.dailyBuyLimit || 0);
        if (lim > 0 && c.qty > 0) {
          const maxPlantingsPerDay = Math.floor(lim / seedCostFactor);
          const maxCropPerDay = maxPlantingsPerDay * c.seedInfo.metrics.effYield;
          const capDishes = maxCropPerDay / c.qty;
          if (capDishes < maxDishesByDailySeeds) {
            maxDishesByDailySeeds = capDishes;
            bottleneckCrop = c.seedInfo.seed.name;
            bottleneckLimit = lim;
          }
        }
      }
      const isCapped = Number.isFinite(maxDishesByDailySeeds) && maxDishesByDailySeeds < theoreticalDishesPerDay;
      const cappedCrafts = isCapped ? Math.floor(maxDishesByDailySeeds) : 0;
      const cappedYield = Math.round(cappedCrafts * cookYieldMult * 10) / 10;
      const cappedDailyCoins = isCapped ? Math.round(cappedCrafts * f.effectivePrice * cookYieldMult) : dailyTotal;
      const limitBannerHtml = isCapped
        ? `<div class="limit-warn">
            <span>种子日限购瓶颈：${bottleneckCrop}（${bottleneckLimit}粒/天）最多产 ${cappedYield} 份 / ${fmtNum(cappedDailyCoins, 0)} 币</span>
            <button type="button" class="info-bang-btn" data-open-seed-modal="1" title="查看所有种子每日限购数量">!</button>
          </div>`
        : `<div class="limit-ok">
            <span>${bottleneckLimit > 0 ? `种子日限购充足（${bottleneckCrop} ${bottleneckLimit}粒/天）` : "非商店日购种子（靠高星返还）"}</span>
            <button type="button" class="info-bang-btn" data-open-seed-modal="1" title="查看所有种子每日限购数量">!</button>
          </div>`;

      const card = document.createElement("div");
      card.className = "plan-card";
      card.innerHTML = `
        <div class="plan-rank">
          <span class="rank-badge">TOP ${idx + 1}</span>
          <div>
            ${f.marketMult > 1 ? `<span class="pill pill-gold">${f.matchedTag} ×${f.marketMult}</span>` : `<span class="pill">${(f.marketTags || [])[0] || "常规"}</span>`}
            ${f.inventoryCraftable > 0 ? `<span class="pill pill-green">现可做 ${f.inventoryCraftable} 份</span>` : `<span class="pill pill-green">纯种植</span>`}
          </div>
        </div>
        <div class="dish-cell">
          <img class="item-thumb" src="${thumbUrl(f.image)}" alt="" onerror="this.src='./icons/app.png'" />
          <div>
            <div class="dish-name">${f.name}</div>
            <div class="dish-sub">单份 ${f.effectivePrice} 币 · 相对直卖增值 ${f.valueMultiplier.toFixed(2)}×</div>
          </div>
        </div>
        <div class="plan-metrics">
          <div class="plan-metric"><span>单块田时薪</span><strong>${fmtNum(f.coinsPerPlotHour, 1)}</strong></div>
          <div class="plan-metric"><span>${totalPlots} 块田时薪</span><strong>${fmtNum(hourlyTotal, 0)}</strong></div>
          <div class="plan-metric gold"><span>日产 (${state.planHours}h)</span><strong>${fmtNum(dailyTotal, 0)}</strong></div>
        </div>
        ${limitBannerHtml}
        <div class="tree-node-sub">建议种植：${cropText}（每小时约产 ${fmtNum(dishesPerHour, 1)} 份）</div>
        <div style="display:flex;justify-content:flex-end">
          <button type="button" class="link-btn-dish">查看完整生产链 →</button>
        </div>
      `;
      card.querySelector(".link-btn-dish").addEventListener("click", () => {
        selectedFoodId = f.id;
        switchTab("foods");
      });
      grid.appendChild(card);
    });
  }

  // ===== Tab 4: Marginal-Profit Greedy Planting & Cooking Recommender =====
  function computeRecommendedPlan() {
    const totalPlots = Math.max(0, (state.normalPlots || 0) + (state.fertilePlots || 0));
    const planMinutes = state.planHours * 60;
    const budgetPlotHours = totalPlots * state.planHours;
    const cookYieldMult = getCookOutputMultiplier();

    // Separate initial stock from newly grown/milled surplus so "纯库存直做" only counts initial stock.
    // When recUseStock is false, skip existing crops & semi-finished goods,
    // while keeping auxiliary materials (meat/eggs/milk/condiments) so recLimitAux still sees real aux inventory.
    const remInitInv = {};
    const remGrownInv = {};
    for (const [k, v] of Object.entries(state.inventory)) {
      if (v <= 0) continue;
      const it = itemsById.get(k);
      const kind = it ? classifyItem(it) : "material";
      if (!state.recUseStock && (kind === "crop" || kind === "semi")) continue;
      remInitInv[k] = Number(v);
    }

    const seedById = new Map(analyzedSeeds.map(s => [s.id, s]));
    const ownedSeedById = {};
    const remSeeds = {};
    for (const s of analyzedSeeds) {
      const invId = seedItemIdByName.get(s.name) || "";
      const owned = invId ? Number(state.inventory[invId] || 0) : 0;
      const daily = state.recIncludeDailyShop ? Number(s.dailyBuyLimit || 0) : 0;
      ownedSeedById[s.id] = owned;
      // Factor in seed-save chance (p% chance not to consume seed -> effective plantings = seeds / (1 - p))
      const saveDiv = getSeedEffectiveCostFactor();
      remSeeds[s.id] = Math.floor((owned + daily) / saveDiv);
    }

    // Filter eligible dishes by tier mode, boosted-only & rarity checkboxes
    const candidates = analyzedFoods.filter(f => {
      if (f.effectivePrice <= 0 || !f.recipes || !f.recipes.length) return false;
      if (state.recBoostedOnly && !(f.effectivePrice > Number(f.sellPrice || 0) + 1e-6)) return false;
      const r = Number(f.rarity || 0);
      if (r <= 3 && !state.recRarityLow) return false;
      if (r === 4 && !state.recRarityPurple) return false;
      if (r >= 5 && !state.recRarityGold) return false;
      if (state.recTierMode === "1" && f.tierLevel !== 1) return false;
      if (state.recTierMode === "2" && f.tierLevel !== 2) return false;
      if (state.recTierMode === "3" && f.tierLevel !== 3) return false;
      if (state.recTierMode === "1-2" && f.tierLevel > 2) return false;
      return true;
    });

    // Discrete per-plot remaining time (in minutes) so 2 plots × 3h can fit at most 2 plantings of a 2h crop
    const plotRemMin = new Float64Array(totalPlots);
    plotRemMin.fill(planMinutes);
    let remPlotHours = budgetPlotHours;

    const dishCrafts = new Map();           // dishId -> number of crafts
    const dishStockOnlyCrafts = new Map();  // dishId -> crafts made 100% from initial inventory (no missing aux)
    const dishFarmCrafts = new Map();       // dishId -> crafts that used new planting or newly grown surplus
    const dishMissingAuxCrafts = new Map(); // dishId -> crafts that skipped missing aux (when !recLimitAux)
    const plantedSeeds = new Map();         // seedId -> count of plantings
    const plotHoursBySeed = new Map();      // seedId -> plot-hours allocated

    function allocatePlots(workPlots, count, growMin) {
      for (let i = 0; i < count; i++) {
        let bestIdx = -1;
        let bestRem = -1;
        for (let p = 0; p < workPlots.length; p++) {
          const r = workPlots[p];
          if (r + 1e-6 >= growMin && r > bestRem) {
            bestRem = r;
            bestIdx = p;
          }
        }
        if (bestIdx < 0) return false;
        workPlots[bestIdx] = Math.max(0, workPlots[bestIdx] - growMin);
      }
      return true;
    }

    // Simulate making 1 craft of dish `f` against current pools without mutating them
    function trySimulateOne(f) {
      const rec = f.recipes[0];
      const deltaInit = {};
      const deltaGrown = {};
      const deltaSeeds = {};
      const queriedInit = new Set();
      let workPlots = null;
      let needPlotHours = 0;
      let stockValUsed = 0;
      let usedInitStock = false;
      let usedGrown = false;
      let usedMissingAux = false;
      let missingAuxCount = 0;

      function getInit(id) {
        return (remInitInv[id] || 0) + (deltaInit[id] || 0);
      }
      function getGrown(id) {
        return (remGrownInv[id] || 0) + (deltaGrown[id] || 0);
      }
      function addInit(id, delta) {
        deltaInit[id] = (deltaInit[id] || 0) + delta;
      }
      function addGrown(id, delta) {
        deltaGrown[id] = (deltaGrown[id] || 0) + delta;
      }
      function getSeed(sid) {
        return (remSeeds[sid] || 0) - (deltaSeeds[sid] || 0);
      }

      function consume(itemId, qty, depth = 0) {
        let short = qty;
        const it = itemsById.get(itemId);
        queriedInit.add(itemId);

        // 0a. Consume from initial inventory first
        const haveInit = getInit(itemId);
        if (haveInit > 0) {
          const take = Math.min(haveInit, short);
          addInit(itemId, -take);
          usedInitStock = true;
          if (it) stockValUsed += take * Math.max(1, Number(it.sellPrice || 1));
          short -= take;
          if (short <= 1e-9) return true;
        }

        // 0b. Consume from newly grown/milled surplus
        const haveGrown = getGrown(itemId);
        if (haveGrown > 0) {
          const take = Math.min(haveGrown, short);
          addGrown(itemId, -take);
          usedGrown = true;
          if (it) stockValUsed += take * Math.max(1, Number(it.sellPrice || 1));
          short -= take;
          if (short <= 1e-9) return true;
        }

        if (!it || depth > 4) return false;

        // 1. Craftable semi-finished (e.g. flour, sauce, mash)
        if (it.recipes && it.recipes.length > 0) {
          const r = it.recipes[0];
          const outQ = Number(r.quantity || 1);
          const runs = Math.ceil(short / outQ);
          const prevGrown = usedGrown;
          const prevPH = needPlotHours;
          const prevMissing = missingAuxCount;
          for (const req of r.required || []) {
            if (!consume(req.id, Number(req.quantity || 1) * runs, depth + 1)) return false;
          }
          const leftover = runs * outQ - short;
          if (leftover > 0 && missingAuxCount === prevMissing) {
            if (usedGrown || needPlotHours > prevPH || prevGrown) addGrown(itemId, leftover);
            else addInit(itemId, leftover);
          }
          return true;
        }

        // 2. Farm crop -> plant seeds on discrete plots
        const seedPick = pickBestSeedForItem(it);
        if (seedPick) {
          const sid = seedPick.seed.id;
          const sInfo = seedById.get(sid);
          if (!sInfo || sInfo.effYield <= 0 || sInfo.effGrowMin <= 0) return false;
          if (sInfo.effGrowMin > planMinutes + 1e-6) return false;
          const seedsNeeded = Math.ceil(short / sInfo.effYield);
          if (getSeed(sid) < seedsNeeded) return false;
          const ph = seedsNeeded * (sInfo.effGrowMin / 60);
          if (needPlotHours + ph > remPlotHours + 1e-6) return false;
          if (!workPlots) workPlots = new Float64Array(plotRemMin);
          if (!allocatePlots(workPlots, seedsNeeded, sInfo.effGrowMin)) return false;
          deltaSeeds[sid] = (deltaSeeds[sid] || 0) + seedsNeeded;
          needPlotHours += ph;
          usedGrown = true;
          const harvested = seedsNeeded * sInfo.effYield;
          if (harvested > short) addGrown(itemId, harvested - short);
          return true;
        }

        // 3. Auxiliary material (meat/eggs/milk/salt/sugar/flowers)
        if (!state.recLimitAux) {
          usedMissingAux = true;
          missingAuxCount++;
          return true;
        }
        return false;
      }

      for (const req of rec.required || []) {
        if (!consume(req.id, Number(req.quantity || 1), 0)) return null;
      }

      // Guard against infinite phantom crafts when recLimitAux is disabled and a dish consumes 0 plots & 0 real stock
      if (needPlotHours <= 1e-6 && !usedInitStock && !usedGrown) return null;

      const outQ = Number(rec.quantity || 1);
      const craftValue = f.effectivePrice * outQ * cookYieldMult;
      const usesFarm = needPlotHours > 1e-6 || usedGrown;
      const isStockOnly = !usesFarm && !usedMissingAux;

      let score;
      if (needPlotHours <= 1e-6) {
        // Pure-stock (or already-harvested surplus) profit: prefer highest coin-per-stock-value ratio
        score = 1e9 + (stockValUsed > 0 ? (craftValue / stockValUsed) * 1000 : 0) + craftValue * 0.01;
      } else {
        score = craftValue / needPlotHours;
      }
      return { f, deltaInit, deltaGrown, deltaSeeds, queriedInit, workPlots, needPlotHours, usesFarm, isStockOnly, usedMissingAux, score };
    }

    const commitBatch = (sim, times) => {
      for (const [k, d] of Object.entries(sim.deltaInit)) {
        remInitInv[k] = Math.max(0, (remInitInv[k] || 0) + d * times);
      }
      for (const [k, d] of Object.entries(sim.deltaGrown)) {
        remGrownInv[k] = Math.max(0, (remGrownInv[k] || 0) + d * times);
      }
      for (const [sid, cnt] of Object.entries(sim.deltaSeeds)) {
        const totalCnt = cnt * times;
        remSeeds[sid] = Math.max(0, (remSeeds[sid] || 0) - totalCnt);
        plantedSeeds.set(sid, (plantedSeeds.get(sid) || 0) + totalCnt);
        const sInfo = seedById.get(sid);
        if (sInfo) {
          plotHoursBySeed.set(sid, (plotHoursBySeed.get(sid) || 0) + totalCnt * (sInfo.effGrowMin / 60));
        }
      }
      if (sim.workPlots && times === 1) {
        plotRemMin.set(sim.workPlots);
      }
      remPlotHours = Math.max(0, remPlotHours - sim.needPlotHours * times);
      dishCrafts.set(sim.f.id, (dishCrafts.get(sim.f.id) || 0) + times);
      if (sim.isStockOnly) {
        dishStockOnlyCrafts.set(sim.f.id, (dishStockOnlyCrafts.get(sim.f.id) || 0) + times);
      }
      if (sim.usesFarm) {
        dishFarmCrafts.set(sim.f.id, (dishFarmCrafts.get(sim.f.id) || 0) + times);
      }
      if (sim.usedMissingAux) {
        dishMissingAuxCrafts.set(sim.f.id, (dishMissingAuxCrafts.get(sim.f.id) || 0) + times);
      }
    };

    const MAX_ITERS = 15000;
    let truncated = false;
    for (let iter = 0; iter < MAX_ITERS; iter++) {
      let best = null;
      const viableSims = [];
      for (const f of candidates) {
        const sim = trySimulateOne(f);
        if (sim) {
          viableSims.push(sim);
          if (!best || sim.score > best.score) best = sim;
        }
      }
      if (!best) break;

      // Only O(1) batch non-farm steps with no leftover surplus AND zero overlap between
      // best's consumed initial-inventory keys and ANY other viable candidate's queriedInit set.
      // Because trySimulateOne(other) only depends on keys in other.queriedInit, disjointness guarantees
      // batching produces the exact same sequence as step-by-step greedy.
      let batch = 1;
      const hasLeftover =
        Object.values(best.deltaInit).some(d => d > 1e-9) ||
        Object.values(best.deltaGrown).some(d => d > 1e-9);
      if (!best.usesFarm && !hasLeftover) {
        const consumedKeys = Object.entries(best.deltaInit)
          .filter(([, d]) => d < -1e-9)
          .map(([k]) => k);
        const hasContention = viableSims.some(other => {
          if (other === best) return false;
          for (const k of consumedKeys) {
            if (other.queriedInit.has(k)) return true;
          }
          return false;
        });
        if (!hasContention && consumedKeys.length > 0) {
          let cap = Infinity;
          for (const k of consumedKeys) {
            cap = Math.min(cap, Math.floor((remInitInv[k] || 0) / (-best.deltaInit[k])));
          }
          if (Number.isFinite(cap) && cap > 1) batch = cap;
        }
      }

      commitBatch(best, batch);

      if (iter === MAX_ITERS - 1) {
        truncated = candidates.some(f => Boolean(trySimulateOne(f)));
      }
    }

    // Build output summaries (factoring in 料理达人 +10% expected output)
    let totalCoins = 0;
    let totalDishesRaw = 0;
    const dishList = [];
    for (const [fid, crafts] of dishCrafts.entries()) {
      const f = analyzedFoods.find(x => x.id === fid);
      if (!f) continue;
      const outQ = Number(f.recipes[0].quantity || 1);
      const stockOnlyCrafts = dishStockOnlyCrafts.get(fid) || 0;
      const farmCrafts = dishFarmCrafts.get(fid) || 0;
      const missingAuxCrafts = dishMissingAuxCrafts.get(fid) || 0;
      const qty = Math.round(crafts * outQ * cookYieldMult * 10) / 10;
      const stockOnlyQty = Math.round(stockOnlyCrafts * outQ * cookYieldMult * 10) / 10;
      const farmQty = Math.round(farmCrafts * outQ * cookYieldMult * 10) / 10;
      const missingAuxQty = Math.round(missingAuxCrafts * outQ * cookYieldMult * 10) / 10;
      const revenue = Math.round(crafts * outQ * cookYieldMult * f.effectivePrice);
      totalCoins += revenue;
      totalDishesRaw += crafts * outQ * cookYieldMult;
      dishList.push({
        food: f,
        crafts,
        stockOnlyCrafts,
        farmCrafts,
        missingAuxCrafts,
        qty,
        stockOnlyQty,
        farmQty,
        missingAuxQty,
        revenue,
      });
    }
    dishList.sort((a, b) => b.revenue - a.revenue);
    const totalDishes = Math.round(totalDishesRaw * 10) / 10;

    let totalShopSeeds = 0;
    let totalShopCost = 0;
    const plantList = [];
    const saveFactor = getSeedEffectiveCostFactor();
    for (const [sid, seedsUsed] of plantedSeeds.entries()) {
      const sInfo = seedById.get(sid);
      if (!sInfo) continue;
      const owned = ownedSeedById[sid] || 0;
      const dailyCap = state.recIncludeDailyShop ? Number(sInfo.dailyBuyLimit || 0) : 0;
      const actualConsumed = Math.min(owned + dailyCap, Math.ceil(seedsUsed * saveFactor));
      const fromOwned = Math.min(actualConsumed, owned);
      const fromShop = Math.max(0, actualConsumed - owned);
      const shopPacks = fromShop > 0 ? Math.ceil(fromShop / 10) : 0;
      const shopCost = shopPacks * Number(sInfo.packPrice || 0);
      totalShopSeeds += fromShop;
      totalShopCost += shopCost;
      const ph = plotHoursBySeed.get(sid) || 0;
      plantList.push({
        seed: sInfo,
        seedsUsed,
        actualConsumed,
        dailyCap,
        fromOwned,
        fromShop,
        shopPacks,
        shopCost,
        estHarvest: Math.round(seedsUsed * sInfo.effYield),
        plotHours: ph,
        suggestedPlots: state.planHours > 0 ? ph / state.planHours : 0,
      });
    }
    plantList.sort((a, b) => b.plotHours - a.plotHours);

    return {
      budgetPlotHours,
      usedPlotHours: budgetPlotHours - remPlotHours,
      totalCoins,
      totalDishes,
      totalShopSeeds,
      totalShopCost,
      dishList,
      plantList,
      truncated,
    };
  }

  function renderRecommendTab() {
    const plan = computeRecommendedPlan();
    const totalPlots = Math.max(0, (state.normalPlots || 0) + (state.fertilePlots || 0));
    const pct = plan.budgetPlotHours > 0 ? Math.min(100, (plan.usedPlotHours / plan.budgetPlotHours) * 100) : 0;

    $("recTotalCoins").textContent = `${fmtNum(plan.totalCoins, 0)} 币`;
    const activeTags = Object.entries(state.marketBoosts).filter(([, m]) => m > 1);
    const isTomorrow = state.recDayMode === "tomorrow";
    if (isTomorrow && state.tomorrowMarketTags.length === 0) {
      $("recSubCoins").textContent = `尚未同步明日预告：点上方「🌐 一键同步今日行情」自动获取明日涨价标签`;
    } else {
      $("recSubCoins").textContent = activeTags.length
        ? `${isTomorrow ? "明日预告涨价" : "已计入涨价"}：${activeTags.map(([t, m]) => `${t}×${m}`).join(" ")}`
        : `按基础行情 1.0× 测算（可点击上方行情标签实时重算）`;
    }

    if ($("recPlantTitle")) {
      $("recPlantTitle").textContent = isTomorrow
        ? (state.recIncludeDailyShop
            ? "🌙 明日备料播种清单（含明日限购种子）"
            : "🌙 明日备料播种清单（仅用现有种子 · 0~4点抢跑）")
        : "🌱 今日建议播种清单（放入种子仓库让奇波种）";
    }
    if ($("recCookTitle")) {
      $("recCookTitle").textContent = isTomorrow
        ? "🍳 明日预备烹饪清单（按明日预告测算）"
        : "🍳 今日推荐烹饪清单（照着做）";
    }

    $("recPlotUsage").textContent = `${fmtNum(plan.usedPlotHours, 1)} / ${fmtNum(plan.budgetPlotHours, 0)} 田·时`;
    $("recPlotPct").textContent = `${pct.toFixed(1)}% 利用率（${totalPlots} 块田 × ${state.planHours}h）`;

    $("recDishCount").textContent = `${plan.totalDishes.toLocaleString("zh-CN")} 份`;
    $("recDishTypes").textContent = plan.truncated
      ? `共 ${plan.dishList.length} 道推荐料理（已达计算上限）`
      : `共 ${plan.dishList.length} 道推荐料理`;

    $("recShopBuy").textContent = `${plan.totalShopSeeds.toLocaleString("zh-CN")} 粒`;
    $("recShopCost").textContent = plan.totalShopCost > 0
      ? `至少花 ${plan.totalShopCost.toLocaleString("zh-CN")} 币（日常建议商店全买）`
      : (isTomorrow && !state.recIncludeDailyShop
          ? `0~4点商店未刷新，仅用当前种子库存`
          : `现有种子库存已完全够用`);

    // Render left: Planting Allocation List
    const plantEl = $("recPlantList");
    plantEl.innerHTML = "";
    $("recPlantSummary").textContent = `共需种植 ${plan.plantList.length} 种种子`;

    if (plan.plantList.length === 0) {
      plantEl.innerHTML = `<div class="inv-empty"><div class="empty-icon">🌱</div><p>当前条件下暂无可推荐的新增种植</p><span>可能是种子/辅助料库存不足，尝试勾选「计入商店每日限购种子」或取消「辅助料受库存限制」。</span></div>`;
    } else {
      for (const p of plan.plantList) {
        const sharePct = plan.budgetPlotHours > 0 ? Math.min(100, (p.plotHours / plan.budgetPlotHours) * 100) : 0;
        const shopTag = p.fromShop > 0
          ? (p.dailyCap > 0 && p.fromShop >= p.dailyCap
              ? `<span class="rec-buy-tag">需补 ${p.fromShop} 粒 · 建议商店全买（${p.shopPacks}包 · ${p.shopCost}币）</span>`
              : `<span class="rec-buy-tag">需补 ${p.fromShop} 粒（至少${p.shopPacks}包/${p.shopCost}币，建议商店全买）</span>`)
          : `<span class="pill pill-green">全部用库存</span>`;
        const card = document.createElement("div");
        card.className = "rec-item-card";
        card.innerHTML = `
          <div class="rec-item-top">
            <div class="dish-cell">
              <img class="item-thumb" src="${thumbUrl(p.seed.image)}" alt="" onerror="this.src='./icons/app.png'" />
              <div>
                <div class="dish-name">${p.seed.name}</div>
                <div class="dish-sub">
                  ${p.seed.star ? `<span class="pill pill-blue">${TIER_NAMES[p.seed.star] || p.seed.star + "星"}</span>` : ""}
                  <span class="pill">${(p.seed.fields || []).join("/")}</span>
                  <span>生长 ${fmtDuration(p.seed.effGrowMin * 60)}</span>
                </div>
              </div>
            </div>
            <div style="text-align:right">
              <div class="rate-val">${p.actualConsumed < p.seedsUsed ? `播 ${p.seedsUsed} 次（实耗 ${p.actualConsumed} 粒）` : `播 ${p.seedsUsed} 粒`}</div>
              <div class="muted-val">占今日田力 ${sharePct.toFixed(0)}%</div>
            </div>
          </div>
          <div class="rec-bar-track"><div class="rec-bar-fill" style="width:${sharePct.toFixed(1)}%"></div></div>
          <div class="rec-meta-row">
            <span>用库存 <b>${p.fromOwned}</b> 粒</span>
            ${shopTag}
            <span>预计收 <b>${p.estHarvest}</b> 个${p.seed.cropName}</span>
          </div>
        `;
        plantEl.appendChild(card);
      }
    }

    // Render right: Cooking Plan List
    const cookEl = $("recCookList");
    cookEl.innerHTML = "";
    $("recCookSummary").textContent = `总计 ${plan.totalDishes} 份 · ${fmtNum(plan.totalCoins, 0)} 币`;

    if (plan.dishList.length === 0) {
      cookEl.innerHTML = `<div class="inv-empty"><div class="empty-icon">🍳</div><p>暂无推荐料理</p><span>请检查种子、农田数与辅助料限制选项。</span></div>`;
    } else {
      for (const item of plan.dishList) {
        const f = item.food;
        const sourceBadges = [];
        if (item.stockOnlyCrafts > 0) sourceBadges.push(`<span class="pill pill-green">纯库存直做 ${item.stockOnlyQty} 份</span>`);
        if (item.farmCrafts > 0) sourceBadges.push(`<span class="pill pill-blue">搭配新种 ${item.farmQty} 份</span>`);
        if (item.missingAuxCrafts > 0) sourceBadges.push(`<span class="pill pill-gold">缺辅助料 ${item.missingAuxQty} 份</span>`);
        if (f.marketMult > 1) sourceBadges.push(`<span class="pill pill-gold">${f.matchedTag} ×${f.marketMult}</span>`);
        const craftText = state.techCookMaster
          ? `做 <b>${item.crafts}</b> 次（期望 <b>${item.qty}</b> 份）× ${f.effectivePrice} 币`
          : `做 <b>${item.qty}</b> 份 × ${f.effectivePrice} 币`;

        const card = document.createElement("div");
        card.className = "rec-item-card";
        card.style.cursor = "pointer";
        card.innerHTML = `
          <div class="rec-item-top">
            <div class="dish-cell">
              <img class="item-thumb" src="${thumbUrl(f.image)}" alt="" onerror="this.src='./icons/app.png'" />
              <div>
                <div class="dish-name">${f.name}</div>
                <div class="dish-sub">
                  <span class="pill">${TIER_NAMES[f.tierLevel] || f.tierLevel + "档"}</span>
                  ${sourceBadges.join("")}
                </div>
              </div>
            </div>
            <div style="text-align:right">
              <div class="coin-val" style="font-size:15px">${fmtNum(item.revenue, 0)} 币</div>
              <div class="muted-val">${craftText}</div>
            </div>
          </div>
        `;
        card.addEventListener("click", () => {
          selectedFoodId = f.id;
          state.tierFilter = String(f.tierLevel);
          $("tierFilter").value = state.tierFilter;
          switchTab("foods");
        });
        cookEl.appendChild(card);
      }
    }
  }

  // ===== Tab 5: Inventory & Screenshot OCR =====
  function classifyItem(item) {
    if (item.group === "seed") return "seed";
    if (item.group === "crop" || (item.seedSources && item.seedSources.length > 0)) return "crop";
    if (item.group === "semi") return "semi";
    if (item.group === "aux") return "aux";
    return "material";
  }

  function renderInventoryTab() {
    const entries = Object.entries(state.inventory)
      .filter(([, qty]) => qty > 0)
      .map(([id, qty]) => ({ id, qty, item: itemsById.get(id) }))
      .filter(x => x.item);

    let directVal = 0;
    for (const e of entries) {
      const { mult } = getMarketMultiplier(e.item.marketTags);
      directVal += Math.round((e.item.sellPrice || 0) * mult) * e.qty;
    }
    $("invItemCount").textContent = `${entries.length} 种`;
    $("invDirectValue").textContent = `${fmtNum(directVal, 0)} 币`;

    const q = state.invSearch.trim().toLowerCase();
    const filtered = entries.filter(e => {
      const kind = classifyItem(e.item);
      if (state.invGroupFilter !== "all" && kind !== state.invGroupFilter) return false;
      if (q && !e.item.name.toLowerCase().includes(q)) return false;
      return true;
    });

    filtered.sort((a, b) => {
      const order = { seed: 0, crop: 1, semi: 2, aux: 3, material: 4 };
      const d = order[classifyItem(a.item)] - order[classifyItem(b.item)];
      if (d !== 0) return d;
      // Sort by numeric in-game item ID so the same variety stays grouped in exact 1★->5★ in-game backpack order
      const idA = Number(a.id) || 0;
      const idB = Number(b.id) || 0;
      if (idA !== idB) return idA - idB;
      return a.item.name.localeCompare(b.item.name, "zh-CN");
    });

    $("invEmpty").hidden = entries.length > 0;
    const grid = $("invGrid");
    grid.innerHTML = "";
    const frag = document.createDocumentFragment();

    for (const e of filtered) {
      const kind = classifyItem(e.item);
      const kindLabel = kind === "seed" ? "种子" : kind === "crop" ? "农作物" : kind === "semi" ? "料理半成品" : kind === "aux" ? "肉蛋奶/调料" : (e.item.subType || "工业素材");
      const card = document.createElement("div");
      card.className = "inv-card";
      card.innerHTML = `
        <div class="inv-card-top">
          <img class="item-thumb" src="${thumbUrl(e.item.image)}" alt="" onerror="this.src='./icons/app.png'" />
          <div class="inv-card-info">
            <div class="inv-card-name" title="${e.item.name}">${e.item.name}</div>
            <div class="dish-sub">
              <span class="pill">${kindLabel}</span>
              ${e.item.grade > 0 ? `<span class="pill pill-blue">${TIER_NAMES[e.item.grade] || e.item.grade + "档"}</span>` : ""}
            </div>
          </div>
          <button type="button" class="inv-del" title="移除">✕</button>
        </div>
        <div class="inv-card-bottom">
          <span class="muted-val">单价 ${e.item.sellPrice || 0} 币</span>
          <div class="num-stepper">
            <button type="button" class="inv-dec">−</button>
            <input type="number" class="inv-qty-input" min="0" max="999999" value="${e.qty}" />
            <button type="button" class="inv-inc">+</button>
          </div>
        </div>
      `;

      const updateQty = val => {
        const next = Math.max(0, Math.round(Number(val) || 0));
        if (next <= 0) delete state.inventory[e.id];
        else state.inventory[e.id] = next;
        recomputeAll();
        saveSettings();
      };
      card.querySelector(".inv-dec").addEventListener("click", () => updateQty(e.qty - 1));
      card.querySelector(".inv-inc").addEventListener("click", () => updateQty(e.qty + 1));
      card.querySelector(".inv-qty-input").addEventListener("change", ev => updateQty(ev.target.value));
      card.querySelector(".inv-del").addEventListener("click", () => updateQty(0));
      frag.appendChild(card);
    }
    grid.appendChild(frag);
  }

  function populateManualAddSelect() {
    const sel = $("invAddSelect");
    const order = { seed: 0, crop: 1, semi: 2, aux: 3, material: 4 };
    const list = Array.from(itemsById.values()).sort((a, b) => {
      const d = order[classifyItem(a)] - order[classifyItem(b)];
      if (d !== 0) return d;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
    for (const it of list) {
      const opt = document.createElement("option");
      opt.value = it.id;
      opt.textContent = `${it.name}（${it.subType || "素材"}）`;
      sel.appendChild(opt);
    }
  }

  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
  }

  function importInventoryFromJSONText(rawText, sourceLabel = "JSON 文件") {
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      showInvStatus(`JSON 解析失败（${sourceLabel}）：${err.message || err}`);
      return false;
    }

    const nextInv = {};
    let scanned = 0;
    let matched = 0;
    const record = (rawId, rawQty) => {
      const id = String(rawId ?? "").trim();
      const qty = Math.floor(Number(rawQty || 0));
      if (!id) return;
      scanned++;
      if (qty > 0 && itemsById.has(id)) {
        nextInv[id] = (nextInv[id] || 0) + qty;
        matched++;
      }
    };

    if (Array.isArray(parsed)) {
      for (const it of parsed) {
        if (it && typeof it === "object") record(it.id ?? it.itemId ?? it.item_id, it.count ?? it.qty ?? it.quantity);
      }
    } else if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.items)) {
        for (const it of parsed.items) {
          if (it && typeof it === "object") record(it.id ?? it.itemId ?? it.item_id, it.count ?? it.qty ?? it.quantity);
        }
      } else if (parsed.inventory && typeof parsed.inventory === "object" && !Array.isArray(parsed.inventory)) {
        for (const [k, v] of Object.entries(parsed.inventory)) record(k, v);
      } else {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "number" || typeof v === "string") record(k, v);
        }
      }
    }

    if (matched === 0) {
      showInvStatus(`未在 ${sourceLabel} 中匹配到任何家园食材/种子/素材 ID（共扫描 ${scanned} 条），请确认文件格式。`);
      return false;
    }

    if (state.tab !== "inventory") switchTab("inventory");
    state.inventory = nextInv;
    recomputeAll();
    saveSettings();
    const kindCount = Object.keys(nextInv).length;
    showInvStatus(`已从 ${sourceLabel} 精确同步 ${kindCount} 种家园素材（共扫描 ${scanned} 条，全量覆盖无误差）。`);
    return true;
  }

  async function syncInventoryFromJSONPath() {
    const p = ($("invJsonPathInput").value || "").trim().replace(/^"+|"+$/g, "");
    state.inventoryJsonPath = p;
    $("invJsonPathInput").value = p;
    saveSettings();

    if (!p) {
      showInvStatus("请先在上方输入框粘贴本地 inventory.json 的完整路径，或直接点击「导入 JSON」选择文件。");
      return;
    }
    if (!window.mygo || !window.mygo.call) {
      showInvStatus("当前非桌面端运行环境，请改用「导入 JSON」按钮选择文件。");
      return;
    }

    const btn = $("btnSyncInvJson");
    btn.disabled = true;
    try {
      const raw = await window.mygo.call("InventoryService.ReadInventoryJSON", p);
      importInventoryFromJSONText(raw, p);
    } catch (err) {
      showInvStatus(`读取本地 JSON 失败：${err.message || err}`);
    } finally {
      btn.disabled = false;
    }
  }

  async function processImageFiles(files) {
    const allFiles = Array.from(files || []).filter(Boolean);
    const jsonFile = allFiles.find(f =>
      (f.name && f.name.toLowerCase().endsWith(".json")) ||
      (f.type && f.type.includes("json"))
    );
    if (jsonFile) {
      try {
        const text = await jsonFile.text();
        importInventoryFromJSONText(text, jsonFile.name || "inventory.json");
      } catch (err) {
        showInvStatus(`读取 ${jsonFile.name || "JSON"} 失败：${err.message || err}`);
      }
      return;
    }

    const imgFiles = allFiles.filter(f => f.type && f.type.startsWith("image/"));
    if (!imgFiles.length) return;

    if (!window.mygo || !window.mygo.call) {
      showInvStatus("当前非桌面端运行环境，无法调用本地 Go 识别引擎。");
      return;
    }

    if (state.tab !== "inventory") switchTab("inventory");
    showInvStatus(`正在离线识别 ${imgFiles.length} 张背包截图...`);

    let totalCells = 0;
    let totalMatched = 0;
    const mergedIds = new Set();

    for (const file of imgFiles) {
      try {
        const dataURL = await readFileAsDataURL(file);
        const res = await window.mygo.call("InventoryService.RecognizeImage", dataURL);
        totalCells += res.cellsDetected || 0;
        for (const it of res.items || []) {
          if (!itemsById.has(it.itemId)) continue;
          state.inventory[it.itemId] = it.qty;
          mergedIds.add(it.itemId);
          totalMatched++;
        }
      } catch (err) {
        showInvStatus(`识别出错：${err.message || err}`);
        return;
      }
    }

    recomputeAll();
    saveSettings();
    showInvStatus(`识别完成！共扫描 ${imgFiles.length} 张截图（${totalCells} 个格子），成功导入/更新 ${mergedIds.size} 种食材素材（可直接在下方核对微调，或点击「查看库存可做料理」）。`);
  }

  function localTodayStr() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function renderTomorrowPreview() {
    const el = $("tomorrowPreview");
    if (!state.tomorrowMarketTags || !state.tomorrowMarketTags.length) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const todayStr = localTodayStr();
    const dateNote = state.marketDate
      ? (state.marketDate === todayStr ? `（${state.marketDate}）` : `（${state.marketDate} 旧同步，建议重新同步）`)
      : "";
    $("tomorrowPreviewText").textContent = `明日预告${dateNote}：${state.tomorrowMarketTags.join(" · ")}`;
    $("btnApplyTomorrow").textContent = state.usingTomorrowMarket ? "切回今日行情" : "按明日预告测算";
  }

  async function syncOnlineMarket() {
    if (!window.mygo || !window.mygo.call) {
      $("marketImportHint").textContent = "当前非桌面端运行环境，无法联网同步。";
      return;
    }
    const btn = $("btnSyncMarket");
    btn.disabled = true;
    $("marketImportHint").textContent = "正在从星原档案室同步今日实时行情...";
    try {
      const res = await window.mygo.call("InventoryService.SyncOnlineMarket");
      const today = res.todayTags || [];
      const tomorrow = res.tomorrowTags || [];
      const mult = Number(res.defaultMult) || 1.35;
      state.todayMarketTags = today;
      state.tomorrowMarketTags = tomorrow;
      state.marketDate = res.date || localTodayStr();
      state.onlineMarketPrices = res.itemPrices || {};
      const todayBoosts = {};
      for (const tag of today) todayBoosts[tag] = Number(mult.toFixed(2));
      state.todayMarketBoostsSnapshot = todayBoosts;
      if (state.recDayMode === "tomorrow") {
        state.usingTomorrowMarket = true;
        state.marketBoosts = {};
        for (const tag of tomorrow) state.marketBoosts[tag] = 1.35;
      } else {
        state.usingTomorrowMarket = false;
        state.marketBoosts = { ...todayBoosts };
      }
      renderMarketTags();
      renderTomorrowPreview();
      recomputeAll();
      saveSettings();
      const pctStr = Math.round((mult - 1) * 100);
      $("marketImportHint").textContent = state.usingTomorrowMarket
        ? (tomorrow.length
            ? `已同步 ${res.date || "今日"} 行情，当前按「明日预告」测算：${tomorrow.join("、")}（×1.35）`
            : `已同步 ${res.date || "今日"} 行情，但暂无明日预告，当前明日备料按基础价 1.0× 测算`)
        : `已同步 ${res.date || "今日"} 正式行情：${today.join("、") || "无"}（+${pctStr}%，精确售价已应用）`;
    } catch (err) {
      $("marketImportHint").textContent = `在线同步失败：${err.message || err}（可改用「截图导入行情」）`;
    } finally {
      btn.disabled = false;
    }
  }

  async function processMarketImageFile(file) {
    if (!file || !file.type || !file.type.startsWith("image/")) return;
    if (!window.mygo || !window.mygo.call) {
      $("marketImportHint").textContent = "当前非桌面端运行环境，无法调用本地行情识别。";
      return;
    }
    $("marketImportHint").textContent = "正在识别财报行情截图...";
    try {
      const dataURL = await readFileAsDataURL(file);
      const res = await window.mygo.call("InventoryService.RecognizeMarketImage", dataURL);
      const today = res.todayTags || [];
      const tomorrow = res.tomorrowTags || [];
      if (!today.length && !tomorrow.length) {
        $("marketImportHint").textContent = "未在截图中识别到行商行情标签，请确认截取了完整的「财报 / 今日新闻 / 明日预告」区域。";
        return;
      }
      state.todayMarketTags = today;
      state.tomorrowMarketTags = tomorrow;
      state.marketDate = localTodayStr();
      state.onlineMarketPrices = {};
      const todayBoosts = {};
      for (const tag of today) todayBoosts[tag] = 1.35;
      state.todayMarketBoostsSnapshot = todayBoosts;
      if (state.recDayMode === "tomorrow") {
        state.usingTomorrowMarket = true;
        state.marketBoosts = {};
        for (const tag of tomorrow) state.marketBoosts[tag] = 1.35;
      } else {
        state.usingTomorrowMarket = false;
        state.marketBoosts = { ...todayBoosts };
      }
      renderMarketTags();
      renderTomorrowPreview();
      recomputeAll();
      saveSettings();
      $("marketImportHint").textContent = state.usingTomorrowMarket
        ? (tomorrow.length
            ? `已截图导入行情，当前按「明日预告」测算：${tomorrow.join("、")}（×1.35）`
            : `已截图导入行情，但未识别到明日预告，当前明日备料按基础价 1.0× 测算`)
        : `已截图导入今日行情：${today.join("、") || "无"}（默认 ×1.35，点击标签可调倍率）`;
    } catch (err) {
      $("marketImportHint").textContent = `行情识别失败：${err.message || err}`;
    }
  }

  function showInvStatus(msg) {
    const bar = $("invStatusBar");
    bar.hidden = false;
    bar.textContent = msg;
  }

  const TAB_ORDER = ["foods", "crops", "market", "recommend", "inventory"];

  function getSpringMotion() {
    const m = window.homesteadMotion;
    if (m && m.snappy && Number(m.snappyDuration) > 0) {
      return { easing: m.snappy, duration: Math.min(480, Math.max(220, Number(m.snappyDuration))) };
    }
    return { easing: "cubic-bezier(0.22, 1, 0.36, 1)", duration: 340 };
  }

  function initMotionVars() {
    const m = getSpringMotion();
    document.documentElement.style.setProperty("--spring-ease", m.easing);
    document.documentElement.style.setProperty("--spring-dur", `${m.duration}ms`);
  }

  function updateTabIndicator(instant = false) {
    const nav = $("mainTabs");
    const ind = $("tabIndicator");
    if (!nav || !ind) return;
    const activeBtn = nav.querySelector(".tab.active");
    if (!activeBtn) return;
    if (instant) ind.style.transition = "none";
    ind.style.width = `${activeBtn.offsetWidth}px`;
    ind.style.transform = `translateX(${activeBtn.offsetLeft}px)`;
    nav.classList.add("has-indicator");
    if (instant) {
      void ind.offsetWidth;
      ind.style.transition = "";
    }
  }

  function animateModalOpen(modalEl) {
    if (!modalEl) return;
    modalEl.hidden = false;
    const card = modalEl.firstElementChild;
    const m = getSpringMotion();
    if (modalEl.animate) {
      modalEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    }
    if (card && card.animate) {
      card.animate(
        [
          { opacity: 0, transform: "translateY(10px) scale(0.96)" },
          { opacity: 1, transform: "translateY(0px) scale(1)" },
        ],
        { duration: m.duration, easing: m.easing }
      );
    }
  }

  function switchTab(tabName) {
    const prevTab = state.tab;
    const prevIdx = TAB_ORDER.indexOf(prevTab);
    const nextIdx = TAB_ORDER.indexOf(tabName);
    const dir = prevIdx >= 0 && nextIdx >= 0 && nextIdx !== prevIdx ? (nextIdx > prevIdx ? 1 : -1) : 0;

    state.tab = tabName;
    document.querySelectorAll(".tab").forEach(btn => {
      const on = btn.dataset.tab === tabName;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", String(on));
    });
    updateTabIndicator(false);

    let activePane = null;
    document.querySelectorAll(".view-pane").forEach(pane => {
      const on = pane.id === `view-${tabName}`;
      pane.classList.toggle("active", on);
      if (on) activePane = pane;
    });
    renderCurrentTab();

    if (activePane && dir !== 0 && activePane.animate) {
      const m = getSpringMotion();
      activePane.animate(
        [
          { opacity: 0.25, transform: `translateX(${dir * 18}px)` },
          { opacity: 1, transform: "translateX(0px)" },
        ],
        { duration: m.duration, easing: m.easing }
      );
    }
  }

  function saveSettings() {
    const payload = {
      normalPlots: state.normalPlots,
      fertilePlots: state.fertilePlots,
      plotsSet: true,
      farmSpeedPct: state.farmSpeedPct,
      plantPioneerPct: state.plantPioneerPct,
      waterPioneerPct: state.waterPioneerPct,
      waterSpeedPct: state.waterSpeedPct,
      seedSavePct: state.seedSavePct,
      techTool1: state.techTool1,
      techTool2: state.techTool2,
      techSoilLevel: state.techSoilLevel,
      techCookMaster: state.techCookMaster,
      techCookTool1: state.techCookTool1,
      techCookTool2: state.techCookTool2,
      homeLevel: state.homeLevel,
      craftSpeedPct: state.craftSpeedPct,
      marketBoosts: state.usingTomorrowMarket && state.todayMarketBoostsSnapshot
        ? state.todayMarketBoostsSnapshot
        : state.marketBoosts,
      marketDate: state.marketDate,
      todayMarketTags: state.todayMarketTags,
      tomorrowMarketTags: state.tomorrowMarketTags,
      favorites: Array.from(state.favorites),
      inventory: state.inventory,
      recRarities: [
        ...(state.recRarityLow ? ["low"] : []),
        ...(state.recRarityPurple ? ["purple"] : []),
        ...(state.recRarityGold ? ["gold"] : []),
      ],
      recRaritiesSet: true,
      recBoostedOnly: state.recBoostedOnly,
      inventoryJsonPath: state.inventoryJsonPath,
    };
    try { localStorage.setItem("homestead-calc.settings.v2", JSON.stringify(payload)); } catch {}
    if (window.mygo && window.mygo.call) {
      window.mygo.call("SettingsService.Save", payload).catch(() => {});
    }
  }

  async function loadSettings() {
    let loaded = null;
    if (window.mygo && window.mygo.call) {
      try { loaded = await window.mygo.call("SettingsService.Load"); } catch {}
    }
    if (!loaded) {
      try { loaded = JSON.parse(localStorage.getItem("homestead-calc.settings.v2") || "null"); } catch {}
    }
    if (loaded) {
      if (Number.isFinite(loaded.normalPlots) && loaded.normalPlots >= 0) state.normalPlots = loaded.normalPlots;
      if (Number.isFinite(loaded.fertilePlots) && loaded.fertilePlots >= 0) state.fertilePlots = loaded.fertilePlots;
      if (!loaded.plotsSet && state.normalPlots === 0 && state.fertilePlots === 0) state.normalPlots = 12;
      if (Number.isFinite(loaded.plantPioneerPct)) state.plantPioneerPct = loaded.plantPioneerPct;
      if (Number.isFinite(loaded.waterPioneerPct)) state.waterPioneerPct = loaded.waterPioneerPct;
      if (Number.isFinite(loaded.waterSpeedPct)) state.waterSpeedPct = loaded.waterSpeedPct;
      if (Number.isFinite(loaded.seedSavePct)) state.seedSavePct = loaded.seedSavePct;
      state.techTool1 = Boolean(loaded.techTool1);
      state.techTool2 = Boolean(loaded.techTool2);
      if (Number.isFinite(loaded.techSoilLevel)) state.techSoilLevel = loaded.techSoilLevel;
      state.techCookMaster = Boolean(loaded.techCookMaster);
      state.techCookTool1 = Boolean(loaded.techCookTool1);
      state.techCookTool2 = Boolean(loaded.techCookTool2);
      if (Number.isFinite(loaded.homeLevel) && loaded.homeLevel > 0) state.homeLevel = loaded.homeLevel;
      if (Number.isFinite(loaded.craftSpeedPct)) state.craftSpeedPct = loaded.craftSpeedPct;
      if (loaded.marketBoosts && typeof loaded.marketBoosts === "object") state.marketBoosts = loaded.marketBoosts;
      if (typeof loaded.marketDate === "string") state.marketDate = loaded.marketDate;
      if (Array.isArray(loaded.todayMarketTags)) state.todayMarketTags = loaded.todayMarketTags;
      if (Array.isArray(loaded.tomorrowMarketTags)) state.tomorrowMarketTags = loaded.tomorrowMarketTags;
      if (Array.isArray(loaded.favorites)) state.favorites = new Set(loaded.favorites);
      if (loaded.inventory && typeof loaded.inventory === "object") state.inventory = loaded.inventory;
      if (Array.isArray(loaded.recRarities) && (loaded.recRaritiesSet || loaded.recRarities.length > 0)) {
        const set = new Set(loaded.recRarities);
        state.recRarityLow = set.has("low");
        state.recRarityPurple = set.has("purple");
        state.recRarityGold = set.has("gold");
      }
      if (typeof loaded.recBoostedOnly === "boolean") state.recBoostedOnly = loaded.recBoostedOnly;
      if (typeof loaded.inventoryJsonPath === "string") state.inventoryJsonPath = loaded.inventoryJsonPath;
    }
    syncControlUi();
  }

  function syncControlUi() {
    $("normalPlotsInput").value = state.normalPlots;
    $("fertilePlotsInput").value = state.fertilePlots;
    $("craftSpeedInput").value = Math.min(100, state.craftSpeedPct);
    $("craftSpeedNum").value = state.craftSpeedPct;

    // Sync Kibo & Tech modal controls
    document.querySelectorAll("#plantPioneerSeg button").forEach(b => {
      b.classList.toggle("active", Number(b.dataset.val) === Number(state.plantPioneerPct));
    });
    document.querySelectorAll("#waterPioneerSeg button").forEach(b => {
      b.classList.toggle("active", Number(b.dataset.val) === Number(state.waterPioneerPct));
    });
    document.querySelectorAll("#techSoilSeg button").forEach(b => {
      b.classList.toggle("active", Number(b.dataset.val) === Number(state.techSoilLevel));
    });
    $("waterSpeedInput").value = Math.min(100, state.waterSpeedPct);
    $("waterSpeedNum").value = state.waterSpeedPct;
    $("seedSaveInput").value = Math.min(50, state.seedSavePct);
    $("seedSaveNum").value = state.seedSavePct;
    $("homeLevelInput").value = state.homeLevel;
    $("chkTechTool1").checked = state.techTool1;
    $("chkTechTool2").checked = state.techTool2;
    $("chkTechCookMaster").checked = state.techCookMaster;
    $("chkTechCookTool1").checked = state.techCookTool1;
    $("chkTechCookTool2").checked = state.techCookTool2;
    if ($("chkRecRarityLow")) $("chkRecRarityLow").checked = state.recRarityLow;
    if ($("chkRecRarityPurple")) $("chkRecRarityPurple").checked = state.recRarityPurple;
    if ($("chkRecRarityGold")) $("chkRecRarityGold").checked = state.recRarityGold;
    if ($("chkRecBoostedOnly")) $("chkRecBoostedOnly").checked = state.recBoostedOnly;
    if ($("invJsonPathInput")) $("invJsonPathInput").value = state.inventoryJsonPath || "";

    const soilDesc = state.techSoilLevel === 2
      ? "土壤活性化 II（Lv.50）：收获成熟作物时，10% 概率额外获得 2 个该作物（取代 I 级，期望单次 +0.2 个）。"
      : state.techSoilLevel === 1
        ? "土壤活性化 I（Lv.5）：收获成熟作物时，10% 概率额外获得 1 个该作物（期望单次 +0.1 个）。"
        : "未激活：按基础产量计算。";
    $("soilDescText").textContent = soilDesc;

    const factor = getGrowTimeFactor();
    const speedUpPct = Math.round((1 / factor - 1) * 100);
    const parts = [`提速 +${speedUpPct}%`];
    if (state.seedSavePct > 0) parts.push(`省种 ${state.seedSavePct}%`);
    if (state.techSoilLevel > 0) parts.push(`土壤${state.techSoilLevel === 2 ? "II" : "I"}`);
    if (state.techCookMaster) parts.push(`料理×1.1`);
    $("kiboSummaryText").textContent = parts.join(" · ");

    const paipaiMin = (90 * factor).toFixed(1);
    const wheatMin = (15 * factor).toFixed(1);
    $("kiboEffectivePreview").textContent = `当前成熟耗时系数 ${(factor * 100).toFixed(1)}%（等效提速 +${speedUpPct}%｜派派 ${paipaiMin} 分｜金麦 ${wheatMin} 分）`;
  }

  function applyHomeLevelPreset(lvl) {
    const lv = Math.max(1, Math.min(100, Math.round(Number(lvl) || 1)));
    state.homeLevel = lv;
    state.techSoilLevel = lv >= 50 ? 2 : lv >= 5 ? 1 : 0;
    state.techCookTool1 = lv >= 25;
    state.techTool1 = lv >= 40;
    state.techCookMaster = lv >= 40;
    state.techTool2 = lv >= 60;
    state.techCookTool2 = lv >= 60;
  }

  function bindEvents() {
    document.querySelectorAll(".tab").forEach(btn => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $("btnQuickImport").addEventListener("click", () => {
      switchTab("inventory");
      $("invFileInput").click();
    });

    document.querySelectorAll(".num-stepper button[data-target]").forEach(btn => {
      btn.addEventListener("click", () => {
        const input = $(btn.dataset.target);
        const step = Number(btn.dataset.step || 0);
        const min = Number(input.min ?? 0);
        const max = Number(input.max || 999);
        const next = Math.max(min, Math.min(max, (Number(input.value) || 0) + step));
        input.value = next;
        input.dispatchEvent(new Event("change"));
      });
    });

    $("normalPlotsInput").addEventListener("change", e => {
      state.normalPlots = Math.max(0, Math.min(200, Math.round(Number(e.target.value) || 0)));
      e.target.value = state.normalPlots;
      recomputeAll();
      saveSettings();
    });

    $("fertilePlotsInput").addEventListener("change", e => {
      state.fertilePlots = Math.max(0, Math.min(200, Math.round(Number(e.target.value) || 0)));
      e.target.value = state.fertilePlots;
      recomputeAll();
      saveSettings();
    });

    function switchRecDayMode(mode, { forceMarket = false } = {}) {
      if (mode !== "today" && mode !== "tomorrow") return;
      const modeChanged = state.recDayMode !== mode;
      if (!modeChanged && !forceMarket) return;

      if (modeChanged) {
        if (state.recDayMode === "today") {
          state.todayPlanHours = state.planHours;
          state.todayIncludeDailyShop = state.recIncludeDailyShop;
        } else {
          state.tomorrowPlanHours = state.planHours;
          state.tomorrowIncludeDailyShop = state.recIncludeDailyShop;
        }
        state.recDayMode = mode;
        document.querySelectorAll("#recDayTabs .rec-day-tab").forEach(btn => {
          btn.classList.toggle("active", btn.dataset.day === mode);
        });
      }

      if (mode === "tomorrow") {
        if (modeChanged) {
          state.planHours = state.tomorrowPlanHours;
          state.recIncludeDailyShop = state.tomorrowIncludeDailyShop;
        }
        if (!state.usingTomorrowMarket) {
          if (modeChanged) {
            state.todayMarketBoostsSnapshot = { ...state.marketBoosts };
          }
          state.usingTomorrowMarket = true;
          state.marketBoosts = {};
          for (const tag of state.tomorrowMarketTags || []) state.marketBoosts[tag] = 1.35;
          $("marketImportHint").textContent = state.tomorrowMarketTags.length
            ? `当前按「明日预告」提前测算：${state.tomorrowMarketTags.join("、")}（默认 ×1.35）`
            : `尚未同步明日预告，当前按基础价 1.0× 测算（点击「🌐 一键同步今日行情」获取明日涨价）`;
        }
      } else {
        if (modeChanged) {
          state.planHours = state.todayPlanHours;
          state.recIncludeDailyShop = state.todayIncludeDailyShop;
        }
        if (state.usingTomorrowMarket || forceMarket) {
          state.usingTomorrowMarket = false;
          if (state.todayMarketBoostsSnapshot) {
            state.marketBoosts = { ...state.todayMarketBoostsSnapshot };
          } else {
            state.marketBoosts = {};
            for (const tag of state.todayMarketTags || []) state.marketBoosts[tag] = 1.35;
          }
          $("marketImportHint").textContent = state.todayMarketTags.length
            ? `已切回「今日行情」：${state.todayMarketTags.join("、")}（×1.35）`
            : `已切回「今日行情」`;
        }
      }

      $("recHoursInput").value = state.planHours;
      $("planHoursInput").value = state.planHours;
      $("chkRecDailyShop").checked = state.recIncludeDailyShop;
      renderMarketTags();
      renderTomorrowPreview();
      recomputeAll();
    }

    document.querySelectorAll("#recDayTabs .rec-day-tab").forEach(btn => {
      btn.addEventListener("click", () => switchRecDayMode(btn.dataset.day));
    });

    $("planHoursInput").addEventListener("change", e => {
      state.planHours = Math.max(1, Math.min(24, Math.round(Number(e.target.value) || 8)));
      if (state.recDayMode === "tomorrow") state.tomorrowPlanHours = state.planHours;
      else state.todayPlanHours = state.planHours;
      e.target.value = state.planHours;
      $("recHoursInput").value = state.planHours;
      renderCurrentTab();
    });

    $("recHoursInput").addEventListener("change", e => {
      state.planHours = Math.max(1, Math.min(24, Math.round(Number(e.target.value) || 8)));
      if (state.recDayMode === "tomorrow") state.tomorrowPlanHours = state.planHours;
      else state.todayPlanHours = state.planHours;
      e.target.value = state.planHours;
      $("planHoursInput").value = state.planHours;
      renderCurrentTab();
    });

    $("recTierMode").addEventListener("change", e => {
      state.recTierMode = e.target.value;
      renderRecommendTab();
    });
    $("chkRecDailyShop").addEventListener("change", e => {
      state.recIncludeDailyShop = e.target.checked;
      if (state.recDayMode === "tomorrow") state.tomorrowIncludeDailyShop = state.recIncludeDailyShop;
      else state.todayIncludeDailyShop = state.recIncludeDailyShop;
      renderRecommendTab();
    });
    $("chkRecUseStock").addEventListener("change", e => {
      state.recUseStock = e.target.checked;
      renderRecommendTab();
    });
    $("chkRecLimitAux").addEventListener("change", e => {
      state.recLimitAux = e.target.checked;
      renderRecommendTab();
    });
    $("chkRecBoostedOnly").addEventListener("change", e => {
      state.recBoostedOnly = e.target.checked;
      renderRecommendTab();
      saveSettings();
    });
    $("chkRecRarityLow").addEventListener("change", e => {
      state.recRarityLow = e.target.checked;
      renderRecommendTab();
      saveSettings();
    });
    $("chkRecRarityPurple").addEventListener("change", e => {
      state.recRarityPurple = e.target.checked;
      renderRecommendTab();
      saveSettings();
    });
    $("chkRecRarityGold").addEventListener("change", e => {
      state.recRarityGold = e.target.checked;
      renderRecommendTab();
      saveSettings();
    });

    // Kibo & Tech Modal events
    const applyKiboChange = () => {
      syncControlUi();
      recomputeAll();
      saveSettings();
    };
    $("btnOpenKiboModal").addEventListener("click", () => { animateModalOpen($("kiboModal")); });
    $("btnCloseKiboModal").addEventListener("click", () => { $("kiboModal").hidden = true; });
    $("kiboModal").addEventListener("click", e => {
      if (e.target === $("kiboModal")) $("kiboModal").hidden = true;
    });

    document.querySelectorAll("#plantPioneerSeg button").forEach(btn => {
      btn.addEventListener("click", () => { state.plantPioneerPct = Number(btn.dataset.val) || 0; applyKiboChange(); });
    });
    document.querySelectorAll("#waterPioneerSeg button").forEach(btn => {
      btn.addEventListener("click", () => { state.waterPioneerPct = Number(btn.dataset.val) || 0; applyKiboChange(); });
    });
    document.querySelectorAll("#techSoilSeg button").forEach(btn => {
      btn.addEventListener("click", () => { state.techSoilLevel = Number(btn.dataset.val) || 0; applyKiboChange(); });
    });
    $("waterSpeedInput").addEventListener("input", e => { state.waterSpeedPct = Number(e.target.value) || 0; applyKiboChange(); });
    $("waterSpeedNum").addEventListener("change", e => {
      state.waterSpeedPct = Math.max(0, Math.min(200, Number(e.target.value) || 0));
      applyKiboChange();
    });
    $("seedSaveInput").addEventListener("input", e => { state.seedSavePct = Number(e.target.value) || 0; applyKiboChange(); });
    $("seedSaveNum").addEventListener("change", e => {
      state.seedSavePct = Math.max(0, Math.min(80, Number(e.target.value) || 0));
      applyKiboChange();
    });
    $("homeLevelInput").addEventListener("change", e => {
      applyHomeLevelPreset(e.target.value);
      applyKiboChange();
    });
    $("btnApplyLevelPreset").addEventListener("click", () => {
      applyHomeLevelPreset($("homeLevelInput").value);
      applyKiboChange();
    });
    $("chkTechTool1").addEventListener("change", e => { state.techTool1 = e.target.checked; applyKiboChange(); });
    $("chkTechTool2").addEventListener("change", e => { state.techTool2 = e.target.checked; applyKiboChange(); });
    $("chkTechCookMaster").addEventListener("change", e => { state.techCookMaster = e.target.checked; applyKiboChange(); });
    $("chkTechCookTool1").addEventListener("change", e => { state.techCookTool1 = e.target.checked; applyKiboChange(); });
    $("chkTechCookTool2").addEventListener("change", e => { state.techCookTool2 = e.target.checked; applyKiboChange(); });

    $("btnApplyCalib").addEventListener("click", () => {
      const baseMin = Number($("calibCropSelect").value) || 90;
      const actualMin = Number($("calibActualMin").value);
      if (!Number.isFinite(actualMin) || actualMin <= 0 || actualMin > baseMin) return;
      const pioneerReduce = Math.min(0.6, (state.plantPioneerPct + state.waterPioneerPct) / 100);
      const techReduce = (state.techTool1 ? 0.05 : 0) + (state.techTool2 ? 0.05 : 0);
      const neededSpeed = ((baseMin * (1 - pioneerReduce) * (1 - techReduce)) / actualMin - 1) * 100;
      state.waterSpeedPct = Math.max(0, Math.min(200, Math.round(neededSpeed)));
      applyKiboChange();
    });

    $("craftSpeedInput").addEventListener("input", e => {
      state.craftSpeedPct = Number(e.target.value) || 0;
      $("craftSpeedNum").value = state.craftSpeedPct;
      recomputeAll();
      saveSettings();
    });
    $("craftSpeedNum").addEventListener("change", e => {
      state.craftSpeedPct = Math.max(0, Math.min(200, Number(e.target.value) || 0));
      $("craftSpeedInput").value = Math.min(100, state.craftSpeedPct);
      e.target.value = state.craftSpeedPct;
      recomputeAll();
      saveSettings();
    });

    $("btnClearMarket").addEventListener("click", () => {
      state.marketBoosts = {};
      state.onlineMarketPrices = {};
      state.usingTomorrowMarket = false;
      $("marketImportHint").textContent = "点击标签切换倍率（1.0× → 1.35× → 1.5× → 2.0×）";
      renderMarketTags();
      renderTomorrowPreview();
      recomputeAll();
      saveSettings();
    });

    $("btnSyncMarket").addEventListener("click", syncOnlineMarket);

    // Market screenshot import (click or drag onto market bar)
    const mInput = $("marketFileInput");
    const mDrop = $("marketBarDrop");
    $("btnImportMarket").addEventListener("click", () => mInput.click());
    mInput.addEventListener("change", () => {
      if (mInput.files && mInput.files[0]) processMarketImageFile(mInput.files[0]);
      mInput.value = "";
    });
    ["dragenter", "dragover"].forEach(ev => {
      mDrop.addEventListener(ev, e => { e.preventDefault(); mDrop.classList.add("dragover"); });
    });
    ["dragleave", "drop"].forEach(ev => {
      mDrop.addEventListener(ev, e => { e.preventDefault(); mDrop.classList.remove("dragover"); });
    });
    mDrop.addEventListener("drop", e => {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        processMarketImageFile(e.dataTransfer.files[0]);
      }
    });

    $("btnApplyTomorrow").addEventListener("click", () => {
      switchRecDayMode(state.usingTomorrowMarket ? "today" : "tomorrow", { forceMarket: true });
    });

    $("btnResetParams").addEventListener("click", () => {
      state.normalPlots = 12;
      state.fertilePlots = 0;
      state.plantPioneerPct = 0;
      state.waterPioneerPct = 0;
      state.waterSpeedPct = 0;
      state.seedSavePct = 0;
      state.techTool1 = false;
      state.techTool2 = false;
      state.techSoilLevel = 0;
      state.techCookMaster = false;
      state.techCookTool1 = false;
      state.techCookTool2 = false;
      state.craftSpeedPct = 0;
      state.marketBoosts = {};
      state.marketDate = "";
      state.todayMarketTags = [];
      state.tomorrowMarketTags = [];
      state.todayMarketBoostsSnapshot = null;
      state.usingTomorrowMarket = false;
      state.onlineMarketPrices = {};
      state.recDayMode = "today";
      state.todayPlanHours = 8;
      state.todayIncludeDailyShop = true;
      state.tomorrowPlanHours = 4;
      state.tomorrowIncludeDailyShop = false;
      state.planHours = 8;
      state.recIncludeDailyShop = true;
      document.querySelectorAll("#recDayTabs .rec-day-tab").forEach(btn => {
        btn.classList.toggle("active", btn.dataset.day === "today");
      });
      $("recHoursInput").value = state.planHours;
      $("planHoursInput").value = state.planHours;
      $("chkRecDailyShop").checked = state.recIncludeDailyShop;
      $("marketImportHint").textContent = "点击标签切换倍率（1.0× → 1.35× → 1.5× → 2.0×）";
      syncControlUi();
      renderMarketTags();
      renderTomorrowPreview();
      recomputeAll();
      saveSettings();
    });

    $("tierFilter").addEventListener("change", e => { state.tierFilter = e.target.value; updateGlobalKpi(); renderFoodsTable(); });
    $("categoryFilter").addEventListener("change", e => { state.categoryFilter = e.target.value; renderFoodsTable(); });
    $("scopeFilter").addEventListener("change", e => { state.scopeFilter = e.target.value; renderFoodsTable(); });
    $("sortSelect").addEventListener("change", e => { state.sortKey = e.target.value; renderFoodsTable(); });
    $("foodSearch").addEventListener("input", e => { state.foodSearch = e.target.value; renderFoodsTable(); });

    $("cropStarFilter").addEventListener("change", e => { state.cropStarFilter = e.target.value; renderCropsTable(); });
    $("cropFieldFilter").addEventListener("change", e => { state.cropFieldFilter = e.target.value; renderCropsTable(); });
    $("cropSortSelect").addEventListener("change", e => { state.cropSortKey = e.target.value; renderCropsTable(); });
    $("cropSearch").addEventListener("input", e => { state.cropSearch = e.target.value; renderCropsTable(); });

    // Inventory upload, drag-drop, JSON import & global Ctrl+V paste
    const dropzone = $("dropzone");
    const fileInput = $("invFileInput");
    const jsonFileInput = $("invJsonFileInput");
    $("btnChooseFiles").addEventListener("click", e => { e.stopPropagation(); fileInput.click(); });
    $("btnChooseJsonFile").addEventListener("click", e => { e.stopPropagation(); jsonFileInput.click(); });
    dropzone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files.length) processImageFiles(fileInput.files);
      fileInput.value = "";
    });
    jsonFileInput.addEventListener("change", () => {
      if (jsonFileInput.files && jsonFileInput.files.length) processImageFiles(jsonFileInput.files);
      jsonFileInput.value = "";
    });
    $("invJsonPathInput").addEventListener("change", e => {
      state.inventoryJsonPath = (e.target.value || "").trim().replace(/^"+|"+$/g, "");
      e.target.value = state.inventoryJsonPath;
      saveSettings();
    });
    $("invJsonPathInput").addEventListener("keydown", e => {
      if (e.key === "Enter") syncInventoryFromJSONPath();
    });
    $("btnSyncInvJson").addEventListener("click", syncInventoryFromJSONPath);

    ["dragenter", "dragover"].forEach(ev => {
      dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.add("dragover"); });
    });
    ["dragleave", "drop"].forEach(ev => {
      dropzone.addEventListener(ev, e => { e.preventDefault(); dropzone.classList.remove("dragover"); });
    });
    dropzone.addEventListener("drop", e => {
      if (e.dataTransfer && e.dataTransfer.files) processImageFiles(e.dataTransfer.files);
    });

    window.addEventListener("paste", e => {
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      const files = [];
      for (const it of items) {
        if (it.type && it.type.startsWith("image/")) {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length) processImageFiles(files);
    });

    $("btnJumpCraftable").addEventListener("click", () => {
      state.tierFilter = "all";
      state.scopeFilter = "craftableNow";
      state.sortKey = "inventoryValue";
      $("tierFilter").value = "all";
      $("scopeFilter").value = "craftableNow";
      $("sortSelect").value = "inventoryValue";
      switchTab("foods");
    });

    $("btnClearInventory").addEventListener("click", () => {
      state.inventory = {};
      $("invStatusBar").hidden = true;
      recomputeAll();
      saveSettings();
    });

    $("invGroupFilter").addEventListener("change", e => { state.invGroupFilter = e.target.value; renderInventoryTab(); });
    $("invSearch").addEventListener("input", e => { state.invSearch = e.target.value; renderInventoryTab(); });
    $("invAddSelect").addEventListener("change", e => {
      const iid = e.target.value;
      if (!iid) return;
      state.inventory[iid] = (state.inventory[iid] || 0) + 10;
      e.target.value = "";
      recomputeAll();
      saveSettings();
    });

    // Global delegation for circular "!" seed daily limit modal buttons
    document.addEventListener("click", e => {
      const btn = e.target.closest("[data-open-seed-modal]");
      if (btn) {
        e.stopPropagation();
        openSeedLimitModal();
      }
    });
    $("btnCloseSeedModal").addEventListener("click", closeSeedLimitModal);
    $("seedLimitModal").addEventListener("click", e => {
      if (e.target === $("seedLimitModal")) closeSeedLimitModal();
    });
    window.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        if (!$("seedLimitModal").hidden) closeSeedLimitModal();
        if (!$("kiboModal").hidden) $("kiboModal").hidden = true;
      }
    });
  }

  function openSeedLimitModal() {
    const limits = (rawData && rawData.seedShopLimits) || [];
    const dailyRows = limits.filter(x => !x.isTree);
    const treeRows = limits.filter(x => x.isTree);

    const tbody = $("seedLimitTableBody");
    tbody.innerHTML = "";
    for (const row of dailyRows) {
      const invId = seedItemIdByName.get(row.seedName) || "";
      const owned = invId ? Number(state.inventory[invId] || 0) : 0;
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><strong>${row.seedName}</strong></td>
        <td class="num">${row.packSize} 粒</td>
        <td class="num">${row.packLimit} 包/天</td>
        <td class="num"><span class="rate-val">${row.dailyLimit} 粒/天</span></td>
        <td class="num"><span class="coin-val">${row.packPrice} 币</span></td>
        <td class="num">${owned > 0 ? `<span class="pill pill-blue">${owned} 粒</span>` : `<span class="muted-val">0</span>`}</td>
        <td><span class="muted-val">${row.unlock || "—"}</span></td>
      `;
      tbody.appendChild(tr);
    }

    const treeSummary = treeRows
      .map(t => `${t.seedName}（${t.unlock} · ${t.packPrice.toLocaleString("zh-CN")}币 · 限购${t.permanentLimit}棵）`)
      .join("；");
    $("seedTreeLimitNote").innerHTML = `<strong>果树永久限购：</strong>${treeSummary || "无"}`;
    animateModalOpen($("seedLimitModal"));
  }

  function closeSeedLimitModal() {
    $("seedLimitModal").hidden = true;
  }

  async function init() {
    initMotionVars();
    bindEvents();
    window.addEventListener("resize", () => updateTabIndicator(true));
    requestAnimationFrame(() => updateTabIndicator(true));
    const resp = await fetch("./data/homestead_data.json");
    rawData = await resp.json();
    foodsById = new Map(rawData.foods.map(f => [f.id, f]));
    itemsById = new Map(Object.entries(rawData.items));
    seedsById = new Map(rawData.seeds.map(s => [s.id, s]));
    seedItemIdByName = new Map();
    for (const [iid, it] of itemsById.entries()) {
      if (it.group === "seed") seedItemIdByName.set(it.name, iid);
    }

    populateManualAddSelect();
    $("dataVersion").textContent = `蓝色星原：旅谣 · ${rawData.version} · 共 ${rawData.counts.foods} 料理 / ${rawData.counts.seeds} 种子`;
    await loadSettings();
    renderMarketTags();
    renderTomorrowPreview();
    recomputeAll();
    requestAnimationFrame(() => updateTabIndicator(true));
  }

  init().catch(err => {
    console.error(err);
    $("dataVersion").textContent = `数据加载失败：${err.message}`;
  });
})();
