/*
 * 司機端「即時活單」分頁（上半部即時地圖＋下半部活單清單）
 *  - 導覽「車隊派單｜即時活單」：免密碼、免邀請碼；不改 driver.js 的車隊／登入流程
 *  - 預設「🗺️ 地圖＋活單」分屏；可一鍵切純「📋 清單」
 *  - 司機定位只存在前端記憶體，用來算距離與由近到遠排序，絕不送到任何後端
 *  - 上下雙向連動：點清單卡 → 地圖飛過去畫路線；點地圖標記 → 清單捲到該卡並高亮
 *  - 每 5 秒讀 /dispatch/api/live（可用 ?api= 覆寫）；展開原文時暫停重畫，收合後補更新
 */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const qs = new URLSearchParams(location.search);
  const API = qs.get("api") || "https://mac-mini.taild7e31a.ts.net/dispatch/api/live";
  const FILTERS = ["即時單", "預約單"]; // v4 預覽：只留即時／預約
  const ROAD_FACTOR = 1.28;
  const st = {
    tab: "fleet",
    view: qs.get("view") === "list" ? "list" : "map", // map = 地圖＋活單分屏
    filter: "即時單",
    showGone: true,
    goneCollapsed: true,
    live: null,
    selectedKey: null,
    open: new Set(),
    err: false,
    errDismissed: false,
    loading: true,
    lastOk: null,
    sort: "near", // near | latest
    slots: {}, // 司機在卡片上手動選的喊單時間（key → "5"|"10"|"15"|"準"）
    flowOpen: new Set(), // 展開「接單回報捷徑」的卡
    cardEdit: new Set(), // 展開駕駛名片編輯表單的卡
    dropOpen: new Set(), // 展開「客下」公里／金額輸入列的卡
    drop: {}, // 客下輸入（key → { km, fare }）
  };
  let pending = false, timer = null;
  let inFlight = false; // 同一時間只允許一個 refresh()，避免慢的失敗回呼把剛成功的畫面蓋回錯誤

  // 司機定位（只留在記憶體）
  const loc = { pos: null, watchId: null, status: "idle", denied: false }; // idle | waiting | ok | denied | unavailable

  // ===== Leaflet 地圖狀態 =====
  let map = null;
  let markersLayer = null;
  let routeLayer = null;
  let driverLayer = null;
  let tileLayer = null;
  let hasFittedOnce = false;
  let markerCoords = {};
  let lastMapSize = "";
  let userMovedMap = false;   // 使用者拖曳／縮放過 → 之後輪詢絕不改視野
  // ===== 地圖升級預覽（20261224）：定位後自動放大到周遭＋底圖切換 =====
  let overviewMode = false;   // 使用者按過「全覽」→ 自動視野維持全覽，不拉回周遭
  let nearApplied = false;    // 這次定位是否已經自動放大到周遭過（只做一次，之後不打擾）
  let tileCtl = null;         // 底圖切換控制
  let programmatic = false;   // 程式自己移動地圖時為 true，用來分辨使用者操作

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rawHtml = (s) => esc(s).replace(/[\u2B07\u2935\u21E9]\uFE0F?|[\u21A3\u27A5]|➺\s*➺?\s*➤/g, "↓");
  // ===== 安全字串工具（20261223a）：殘缺表情符號（孤立 UTF-16 surrogate）不會再讓 encodeURIComponent 丟 URI malformed =====
  function safeStr(s) {
    s = String(s ?? "");
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 0xD800 && c <= 0xDBFF) {
        const n = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
        if (n >= 0xDC00 && n <= 0xDFFF) { out += s[i] + s[i + 1]; i++; }
      } else if (!(c >= 0xDC00 && c <= 0xDFFF)) out += s[i];
    }
    return out;
  }
  function safeEncodeURIComponent(s) {
    const t = safeStr(s);
    try { return encodeURIComponent(t); }
    catch (_) { try { return encodeURIComponent(t.replace(/[\uD800-\uDFFF]/g, "")); } catch (__) { return ""; } }
  }
  // 以「字」為單位截斷，不會把表情符號切成一半
  const safeCut = (s, n) => { const a = Array.from(String(s ?? "")); return n < 0 ? a.slice(n).join("") : a.slice(0, n).join(""); };
  const cssEsc = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s).replace(/["\\]/g, "\\$&");

  function agoLabel(sec) {
    if (sec == null) return "";
    if (sec < 15) return "剛刷過";
    if (sec < 60) return sec + "秒前";
    const m = Math.floor(sec / 60);
    if (m < 60) return m + "分前";
    return Math.floor(m / 60) + "小時前";
  }
  function match(o, f) {
    if (f === "全部") return true;
    if (f === "即時單" || f === "預約單") return o.kind === f;
    return (o.areas || []).includes(f);
  }

  // ===== 距離 =====
  function haversineKm(a, b, c, d) {
    const R = 6371, rad = Math.PI / 180;
    const dp = (c - a) * rad, dl = (d - b) * rad;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function driverDistKm(o) {
    if (!loc.pos || !o.pickup_geo) return null;
    return haversineKm(loc.pos.lat, loc.pos.lng, o.pickup_geo.lat, o.pickup_geo.lng) * ROAD_FACTOR;
  }
  function distLabel(km) {
    if (km == null) return "";
    if (km < 1) return "離你約 " + Math.max(10, Math.round(km * 1000 / 10) * 10) + " 公尺";
    return "離你約 " + km.toFixed(1) + " 公里";
  }

  // ===== 分頁切換（車隊派單｜即時活單）=====
  function setTab(tab, push) {
    st.tab = tab === "live" ? "live" : "fleet";
    document.body.classList.toggle("dtab-live", st.tab === "live");
    $("driverTabs").dataset.tab = st.tab;
    document.querySelectorAll("#driverTabs button").forEach(b => {
      const on = b.dataset.dtab === st.tab;
      b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on));
    });
    $("driverLiveShell").hidden = st.tab !== "live";
    if (push) {
      try {
        const u = new URL(location.href);
        u.searchParams.set("tab", st.tab);
        history.replaceState(null, "", u.pathname + u.search + u.hash);
      } catch (_) {}
    }
    updateModeClass();
    if (st.tab === "live") {
      refresh(true);
      startTimer();
      setTimeout(() => { if (st.view === "map") ensureMap(); sizeLayout(); }, 60);
      // iPhone Safari：分頁剛顯示時容器尺寸可能還沒定，稍後再重算一次，避免地圖空白
      [250, 700].forEach(ms => setTimeout(() => { if (st.tab === "live" && map) { sizeLayout(); map.invalidateSize(); } }, ms));
    } else {
      stopTimer();
      setTimeout(() => window.dispatchEvent(new Event("resize")), 60);
    }
  }

  // ===== 檢視模式（地圖＋活單｜清單）與版面尺寸 =====
  function updateModeClass() {
    document.body.classList.toggle("dl-splitmode", st.tab === "live" && st.view === "map");
  }
  function sizeLayout() {
    updateModeClass();
    if (st.tab !== "live") return;
    const shell = $("driverLiveShell");
    if (st.view === "map") {
      const top = shell.getBoundingClientRect().top + window.scrollY;
      const shellH = Math.max(420, Math.round(window.innerHeight - top));
      shell.style.setProperty("--dl-shell-h", shellH + "px");
      const wrap = document.querySelector(".dl-map-wrap");
      const mapH = Math.round(Math.min(300, Math.max(250, window.innerHeight * 0.35)));
      wrap.style.setProperty("--dl-map-h", mapH + "px");
      // 止跳：容器尺寸沒變就不重算地圖（invalidateSize 會讓畫面微移）
      if (map) {
        const sz = map.getContainer().clientWidth + "x" + map.getContainer().clientHeight;
        if (sz !== lastMapSize) { lastMapSize = sz; map.invalidateSize({ pan: false }); }
      }
    } else {
      shell.style.removeProperty("--dl-shell-h");
    }
  }
  function setView(v) {
    st.view = v === "list" ? "list" : "map";
    const seg = $("dlViewSeg");
    if (seg) {
      seg.dataset.view = st.view;
      seg.querySelectorAll("button").forEach(b => {
        const on = b.dataset.view === st.view;
        b.classList.toggle("on", on);
        b.setAttribute("aria-selected", String(on));
      });
    }
    $("dlMapPane").hidden = st.view !== "map";
    sizeLayout();
    render();
    if (st.view === "map") {
      setTimeout(() => {
        ensureMap();
        if (map) {
          sizeLayout();
          if (st.selectedKey) focusSelectedOrder(false);
          else if (!userMovedMap) fitAuto(false);
        }
      }, 60);
    }
    window.scrollTo({ top: 0 });
  }

  function startTimer() { if (!timer) timer = setInterval(() => refresh(false), 5000); }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  // ===== 底圖：台灣電子地圖（國土測繪中心）／原深色底圖（OpenStreetMap 深色），照派單頁 shared.js 的多重備援做法 =====
  const DRIVER_TILES = [
    { key: "dark", label: "深色地圖", short: "深色",
      url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      opts: { maxZoom: 19, maxNativeZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' } },
    { key: "nlsc", label: "台灣電子地圖", short: "台灣",
      // NLSC WMTS 順序是 {z}/{y}/{x}
      url: "https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}",
      opts: { maxZoom: 19, maxNativeZoom: 19, attribution: '&copy; 內政部國土測繪中心' } },
    { key: "osm", label: "OpenStreetMap", short: "OSM", hidden: true,
      url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      opts: { maxZoom: 19, maxNativeZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' } },
  ];
  const DRIVER_TILE_KEY = "rideDriverTileProvider";
  const CHOICES = ["dark", "nlsc"]; // 切換鈕只在這兩種之間切
  function attachDriverTiles(map) {
    let idx = 0;
    try { const i = DRIVER_TILES.findIndex(p => p.key === localStorage.getItem(DRIVER_TILE_KEY)); if (i >= 0 && !DRIVER_TILES[i].hidden) idx = i; } catch (e) {}
    let layer = null, errors = 0, loaded = 0, watchTimer = null;
    const autoFailed = {};
    const wrapBox = document.querySelector(".dl-map-wrap");
    const btn = document.createElement("button");
    btn.type = "button"; btn.id = "dlTileBtn"; btn.className = "dl-map-tilebtn";
    btn.title = "切換底圖";
    if (wrapBox) wrapBox.appendChild(btn);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const cur = DRIVER_TILES[idx].key;
      const next = cur === "nlsc" ? "dark" : "nlsc";
      Object.keys(autoFailed).forEach(k => delete autoFailed[k]);
      setProvider(DRIVER_TILES.findIndex(p => p.key === next), true);
    });
    function updateLabel(auto) {
      const p = DRIVER_TILES[idx];
      btn.textContent = "🗺️ " + p.short;
      btn.setAttribute("aria-label", "目前底圖：" + p.label + "，點一下切換底圖");
      btn.setAttribute("data-provider", p.key);
      map.getContainer().setAttribute("data-tile-provider", p.key);
      if (auto) btn.classList.add("auto"); else btn.classList.remove("auto");
    }
    function setProvider(i, manual) {
      idx = i;
      errors = 0; loaded = 0;
      clearTimeout(watchTimer);
      if (layer) { map.removeLayer(layer); layer = null; }
      const p = DRIVER_TILES[idx];
      layer = L.tileLayer(p.url, Object.assign({ crossOrigin: false }, p.opts));
      const mine = layer;
      layer.on("tileerror", () => {
        if (mine !== layer) return;
        errors++;
        if ((errors >= 3 && loaded === 0) || errors >= 6) autoSwitch();
      });
      layer.on("tileload", () => { if (mine === layer) { loaded++; errors = Math.max(0, errors - 1); } });
      layer.addTo(map);
      // 逾時保護：8 秒內一張都沒載到（例如伺服器卡住不回應、不會觸發 tileerror）→ 自動換備援
      watchTimer = setTimeout(() => { if (mine === layer && loaded === 0) autoSwitch(); }, 8000);
      if (manual) { try { localStorage.setItem(DRIVER_TILE_KEY, p.key); } catch (e) {} }
      updateLabel(!manual && Object.keys(autoFailed).length > 0);
    }
    function autoSwitch() {
      autoFailed[DRIVER_TILES[idx].key] = true;
      // 備援順序：目前失敗 → 另一種可選底圖 → OSM 原色（最後備援）
      const order = DRIVER_TILES.map((p, i) => i).filter(i => i !== idx)
        .sort((a, b) => (DRIVER_TILES[a].hidden ? 1 : 0) - (DRIVER_TILES[b].hidden ? 1 : 0));
      for (const j of order) if (!autoFailed[DRIVER_TILES[j].key]) { setProvider(j, false); return; }
    }
    setProvider(idx, false);
    return { setProvider, current: () => DRIVER_TILES[idx].key };
  }

  // ===== 地圖初始化 =====
  function ensureMap() {
    if (map || typeof L === "undefined") return;
    const el = $("dlMap");
    if (!el) return;
    map = L.map(el, { zoomControl: false, attributionControl: true, tap: true, maxZoom: 19 })
      .setView([25.0478, 121.5170], 12);
    L.control.zoom({ position: "bottomright" }).addTo(map);
    tileCtl = attachDriverTiles(map);
    routeLayer = L.layerGroup().addTo(map);
    markersLayer = L.layerGroup().addTo(map);
    driverLayer = L.layerGroup().addTo(map);
    map.on("click", () => { if (st.selectedKey) clearSelection(true); });
    // 分區數字聚合：只有使用者手動縮放結束才依新 zoom 重新聚合；平移結束不重畫
    map.on("zoomend", () => { if (spider) spider = null; clusterZoom = null; renderMap(false, false); });
    const markUser = () => { if (!programmatic) userMovedMap = true; };
    map.on("dragstart", markUser);
    map.on("zoomstart", markUser);
    const cont = map.getContainer();
    cont.addEventListener("wheel", markUser, { passive: true });
    cont.addEventListener("touchstart", (e) => { if (e.touches && e.touches.length > 1) markUser(); }, { passive: true });
    drawDriver();
  }

  function drawDriver() {
    if (!driverLayer) return;
    driverLayer.clearLayers();
    if (!loc.pos) return;
    const icon = L.divIcon({
      className: "dl-me-icon",
      html: '<div class="dl-me"><span class="pulse"></span><span class="core"></span></div>',
      iconSize: [0, 0], iconAnchor: [0, 0],
    });
    L.marker([loc.pos.lat, loc.pos.lng], { icon, interactive: false, zIndexOffset: 1200 }).addTo(driverLayer);
  }

  // ===== 司機定位 =====
  function startLocate(recenter) {
    if (!navigator.geolocation) {
      loc.status = "unavailable"; loc.denied = true;
      toast("這支手機或瀏覽器不支援定位，目前依最新時間排序");
      renderSortBar();
      return;
    }
    if (loc.pos && recenter) {
      // 已定位再按「定位」：回到藍點周遭（並取消全覽模式）
      overviewMode = false; nearApplied = true;
      if (map && st.view === "map") focusNearby(true);
      return;
    }
    loc.status = "waiting";
    renderLocBtn(); renderSortBar();
    const onOk = (p) => {
      const first = !loc.pos;
      loc.pos = { lat: p.coords.latitude, lng: p.coords.longitude };
      loc.status = "ok"; loc.denied = false;
      drawDriver(); renderLocBtn();
      render(false);
      if (first) { nearApplied = false; maybeFocusNearby(true); }
    };
    const onErr = (err) => {
      if (loc.pos) return;
      loc.status = err && err.code === 1 ? "denied" : "unavailable";
      loc.denied = true;
      renderLocBtn(); renderSortBar();
      toast("未開啟定位，目前依最新時間排序");
    };
    try {
      if (loc.watchId != null) navigator.geolocation.clearWatch(loc.watchId);
      loc.watchId = navigator.geolocation.watchPosition(onOk, onErr, { enableHighAccuracy: true, maximumAge: 15000, timeout: 12000 });
    } catch (_) {
      navigator.geolocation.getCurrentPosition(onOk, onErr, { enableHighAccuracy: true, timeout: 12000 });
    }
  }
  function renderLocBtn() {
    const b = $("dlLocBtn");
    if (!b) return;
    if (loc.pos) { b.textContent = "📍 已定位"; b.classList.add("on"); }
    else if (loc.status === "waiting") { b.textContent = "📍 定位中…"; b.classList.remove("on"); }
    else { b.textContent = "📍 定位"; b.classList.remove("on"); }
  }

  // ===== 定位周遭視野 =====
  // 以藍點為中心：預設 zoom 14（約 2～3 公里）；附近 3 公里內有活單時，依最近幾筆自動抓舒適範圍，限制在 13～15
  const NEAR_ZOOM = 14, NEAR_MIN = 13, NEAR_MAX = 15, NEAR_RADIUS_M = 3000;
  function nearbyZoom() {
    if (!map || !loc.pos) return NEAR_ZOOM;
    const me = L.latLng(loc.pos.lat, loc.pos.lng);
    const ds = Object.values(markerCoords).map(p => me.distanceTo(L.latLng(p[0], p[1]))).filter(d => d <= NEAR_RADIUS_M).sort((a, b) => a - b);
    if (!ds.length) return NEAR_ZOOM;
    const r = Math.max(ds[Math.min(ds.length, 4) - 1] * 1.25, 600); // 至少看得到約 600 公尺
    const size = map.getSize();
    const half = Math.max(60, Math.min(size.x, size.y) / 2 - 36);
    // 每像素公尺數：zoom z 時 156543*cos(lat)/2^z
    const mpp = r / half;
    const z = Math.log2(156543.03 * Math.cos(me.lat * Math.PI / 180) / mpp);
    return Math.max(NEAR_MIN, Math.min(NEAR_MAX, Math.floor(z)));
  }
  function focusNearby(animate) {
    if (!map || !loc.pos) return;
    const z = nearbyZoom();
    asProgram(() => {
      const me = [loc.pos.lat, loc.pos.lng];
      if (animate !== false && Math.abs(map.getZoom() - z) <= 4) map.flyTo(me, z, { duration: 0.7 });
      else map.setView(me, z, { animate: animate !== false });
    }, 1300);
  }
  // 自動放大：有定位、在地圖檢視、沒選單、使用者沒自己動過地圖、沒按全覽
  function maybeFocusNearby(animate) {
    if (!loc.pos || nearApplied || overviewMode || userMovedMap || st.selectedKey) return;
    if (!map || st.view !== "map") return;
    nearApplied = true;
    focusNearby(animate);
  }
  // 自動視野：有定位且沒按全覽 → 周遭；否則全覽
  function fitAuto(animate) {
    if (loc.pos && !overviewMode) { nearApplied = true; focusNearby(animate); }
    else fitAllMarkers(animate);
  }

  // ===== 防重疊微移 =====
  function computeJitteredCoords(orders) {
    const groups = new Map();
    const coords = {};
    orders.forEach(o => {
      if (!o.pickup_geo) return;
      const gk = o.pickup_geo.lat.toFixed(3) + "," + o.pickup_geo.lng.toFixed(3);
      const list = groups.get(gk) || [];
      const idx = list.length;
      list.push(o.key);
      groups.set(gk, list);
      if (idx === 0) coords[o.key] = [o.pickup_geo.lat, o.pickup_geo.lng];
      else {
        const r = 0.0012 * Math.sqrt(idx);
        const angle = idx * 2.39996;
        coords[o.key] = [
          +(o.pickup_geo.lat + r * Math.sin(angle)).toFixed(6),
          +(o.pickup_geo.lng + r * Math.cos(angle)).toFixed(6),
        ];
      }
    });
    return coords;
  }

  function pinLabel(o) {
    if (o.amount) return "$" + o.amount;
    if (o.est_fare) return "約$" + o.est_fare;
    if (o.time) return o.time;
    return "即時";
  }

  function fareBarHtml(o) {
    if (o.amount) {
      return '<div class="dl-farebar fixed">' +
        '<span class="dl-fare-main">原單 $' + esc(o.amount) + '</span>' +
        (o.est_km ? '<span class="dl-fare-sep">·</span><span class="dl-fare-km">約 ' + esc(o.est_km) + ' 公里</span>' : "") +
      '</div>';
    }
    if (o.est_fare && o.est_km) {
      return '<div class="dl-farebar">' +
        '<span class="dl-fare-km">約 ' + esc(o.est_km) + ' 公里</span>' +
        '<span class="dl-fare-sep">·</span>' +
        '<span class="dl-fare-main">預估約 $' + esc(o.est_fare) + '</span>' +
      '</div>';
    }
    return "";
  }

  function timeTag(o) {
    // 2026-12-23：30 分鐘內的近時間單後端歸為即時單；仍保留原本時間給司機看（即時 · 17:10）
    if (o.time && o.kind === "即時單") return '<span class="dl-t live">即時 · ' + esc(o.time) + '</span>';
    if (o.time) return '<span class="dl-t book">預約 ' + esc(o.time) + '</span>';
    if (o.time_word && o.time_word !== "現在") return '<span class="dl-t book">' + esc(o.time_word) + '</span>';
    return '<span class="dl-t">即時</span>';
  }


  // ===== 看招牌・地圖：清理上車地址後開 Google 地圖搜尋 =====
  function gmapsQuery(v) {
    let t = String(v || "").replace(/^(?:上車?地?點?|上車處|起點|上🚘)?\s*[:：]\s*/, "").trim();
    for (let i = 0; i < 4; i++) {
      const b = t;
      t = t.replace(/^[\/／|｜・•·\-—–\s.。]+/, "");
      t = t.replace(/^[A-Za-z]{1,3}[\/／]+\s*/, "");                          // 「W/2230…」代號夾斜線
      t = t.replace(/^\d{1,2}\/\d{1,2}\s*(?=[\u4e00-\u9fff\d⏰])/, "");      // 「12/23…」日期
      t = t.replace(/^[⏰🕒⌚\s]+/u, "");   // 加 u：否則 🕒 會被拆成半個 surrogate，把開頭表情符號的前半切掉 → 殘缺字元
      t = t.replace(/^\d{1,2}[.:：]\d{2}\s*(?=[\u4e00-\u9fff])/, "");       // 「05.30中壢區…」
      t = t.replace(/^\d{3,4}\s*(?=[\u4e00-\u9fff])/, "");                   // 「2230大安區…」「106臺北市…」
      t = t.replace(/^[A-Za-z]{1,3}\s*(?=[\u4e00-\u9fff])/, "");             // 「S 板橋…」「FX 中和…」「C板橋…」
      if (t === b) break;
    }
    t = t.replace(/^(?:臺北市|台北市)?北市/, "台北市");
    return t.trim();
  }
  const GMAPS_PIN = '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/></svg>';
  function gmapsBtnHtml(o) {
    const q = gmapsQuery(o.pickup);
    if (!q || !/[\u4e00-\u9fff]/.test(q)) return "";
    const href = "https://www.google.com/maps/search/?api=1&query=" + safeEncodeURIComponent(q);
    return '<a class="dl-gmaps" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer" aria-label="在 Google 地圖看 ' + esc(q) + ' 的店名招牌與街景">' + GMAPS_PIN + '<span>看招牌・地圖</span></a>';
  }

  // ===== 2026-12-23 預覽：派單車隊、客人名稱、私訊車隊接單格式 =====
  function fleetDisplayName(o) {
    return String((o && (o.fleet_name || o.fleet)) || "").trim();
  }
  function isAnonFleet(name) {
    return !name || /^車隊\s*[#＃]/.test(name) || name === "未知車隊";
  }
  function customerNameOf(o) {
    if (!o) return "";
    const direct = String(o.customer_name || "").trim();
    if (direct) return direct;
    for (const n of (o.notes || [])) {
      const s = String(n || "").trim();
      let m = s.match(/^客人\s*[:：]?\s*(.+)$/) || s.match(/^(?:乘客|Line\s*名[字稱])\s*[:：]\s*(.+)$/i);
      if (m && m[1].trim()) return m[1].trim();
    }
    return "";
  }
  function isCustomerNote(n) {
    const s = String(n || "").trim();
    return /^客人\s/.test(s) || /^(?:客人|乘客|Line\s*名[字稱])\s*[:：]/i.test(s);
  }
  function fleetBadgeHtml(o) {
    const name = fleetDisplayName(o);
    const anon = isAnonFleet(name);
    return '<span class="dl-fleetbadge' + (anon ? " anon" : "") + '" title="派單車隊"><span class="lbl">派單</span>' +
      '<span class="nm">' + esc(name || "未知車隊") + '</span></span>';
  }
  function customerHtml(o) {
    const c = customerNameOf(o);
    return c ? '<div class="dl-cust"><span class="k">客人</span><span class="v">' + esc(c) + '</span></div>' : "";
  }

  // ===== 卡片 =====
  function card(o, compact) {
    const gone = o.status === "已消失";
    const open = st.open.has(o.key);
    const sel = !gone && o.key === st.selectedKey;
    const last = (o.last_seen_at || "").slice(11, 19);
    const dist = gone ? null : driverDistKm(o);
    const rawBox = '<div class="dl-rawbox' + (open ? " open" : "") + '"><div>' +
        '<div class="dl-rawh">原文第 ' + esc(o.latest_raw_id) + ' 則 · ' + esc(last) + ' · 共出現 ' + esc((o.raw_ids || []).length) + ' 次</div>' +
        '<div class="dl-rawtext">' + rawHtml(o.raw_text) + '</div></div></div>';
    const acts = '<div class="dl-acts">' + gmapsBtnHtml(o) + '<button type="button" class="dl-rawbtn" aria-expanded="' + open + '" data-raw="' + esc(o.key) + '">查看原文<span class="cv">▼</span></button>' +
        '</div>';
    const claimBar = !gone ? claimBarHtml(o) : "";

    if (compact) {
      // 分屏下半部：簡潔卡
      const extra = [];
      if (o.pax) extra.push('<span class="dl-t">' + esc(o.pax) + '</span>');
      (o.notes || []).filter(n => !isCustomerNote(n)).forEach(n => extra.push('<span class="dl-t">' + esc(n) + '</span>'));
      return '<article class="dl-card dl-scard' + (gone ? " gone" : "") + (sel ? " sel" : "") + '" data-key="' + esc(o.key) + '"' + (!gone ? ' data-pick="1"' : "") + '>' +
        '<div class="dl-srow1"><span class="dl-dot" aria-hidden="true"></span>' + fleetBadgeHtml(o) +
          (o.rate_label ? '<span class="dl-rate">' + esc(o.rate_label) + '</span>' : "") +
          '<span class="dl-sright">' + (dist != null ? '<span class="dl-dist">' + esc(distLabel(dist)) + '</span>' : "") + timeTag(o) + '</span></div>' +
        customerHtml(o) +
        '<div class="dl-pick">' + esc(o.pickup || "（未寫上車點）") + '</div>' +
        (o.dropoff ? '<div class="dl-drop"><span class="arr">↓</span><span>' + esc(o.dropoff) + '</span></div>' : '<div class="dl-drop nodrop">（未寫下車點）</div>') +
        fareBarHtml(o) +
        (extra.length ? '<div class="dl-tags">' + extra.join("") + '</div>' : "") +
        '<div class="dl-foot"><span class="dl-status">' + (gone ? "已消失" : esc(agoLabel(o.age_sec) + " · 刷" + o.seen_count + "次")) + '</span>' + acts + '</div>' +
        claimBar +
        rawBox +
      '</article>';
    }

    const tags = [timeTag(o)];
    if (o.pax) tags.push('<span class="dl-t">' + esc(o.pax) + '</span>');
    (o.notes || []).filter(n => !isCustomerNote(n)).forEach(n => tags.push('<span class="dl-t">' + esc(n) + '</span>'));
    (o.areas || []).forEach(a => tags.push('<span class="dl-t area">' + esc(a) + '</span>'));
    return '<article class="dl-card' + (gone ? " gone" : "") + (sel ? " sel" : "") + '" data-key="' + esc(o.key) + '">' +
      '<div class="dl-row1"><span class="dl-dot" aria-hidden="true"></span>' + fleetBadgeHtml(o) +
        (dist != null ? '<span class="dl-dist">' + esc(distLabel(dist)) + '</span>' : "") +
        '<span class="dl-ago">' + esc(agoLabel(o.age_sec) + " · 刷" + o.seen_count + "次") + '</span></div>' +
      (o.rate_label ? '<div><span class="dl-rate">' + esc(o.rate_label) + '</span></div>' : "") +
      customerHtml(o) +
      '<div class="dl-pick">' + esc(o.pickup || "（未寫上車點）") + '</div>' +
      (o.dropoff ? '<div class="dl-drop"><span class="arr">↓</span><span>' + esc(o.dropoff) + '</span></div>' : '<div class="dl-drop nodrop">（未寫下車點）</div>') +
      fareBarHtml(o) +
      '<div class="dl-tags">' + tags.join("") + '</div>' +
      '<div class="dl-foot"><span class="dl-status">' + (gone ? "已消失" : "喊單中") + '</span>' + acts + '</div>' +
      claimBar +
      rawBox +
    '</article>';
  }

  function allLiveOrders() {
    if (!st.live) return [];
    return st.live.orders.filter(o => o.status === "喊單中");
  }
  // 合規喊單短語（鳳凰＋普悠瑪規則）
  function compliantPhrase(o) {
    return ClaimRules.buildCompliantClaim(o, allLiveOrders(), driverDistKm(o), st.slots[o.key]);
  }
  const ETA_CHOICES = ["5", "10", "15"];
  const ETA_DEFAULT = "10";
  function etaOf(o) {
    const v = o && st.slots[o.key];
    return ETA_CHOICES.includes(String(v)) ? String(v) : ETA_DEFAULT;
  }
  function claimBarHtml(o) {
    const cur = etaOf(o);
    const slots = ETA_CHOICES.map(v =>
      '<button type="button" class="dl-slot dl-eta' + (v === cur ? " on" : "") + '" data-slot="' + v + '" data-slotkey="' + esc(o.key) + '"' +
        ' aria-pressed="' + (v === cur) + '">' + v + '<small>分</small></button>').join("");
    return '<div class="dl-claimbar dl-dmbar">' +
        '<div class="dl-claimtop"><span class="dl-etalabel">幾分鐘到</span>' +
        '<span class="dl-slots" role="group" aria-label="幾分鐘到">' + slots + '</span></div>' +
        '<button type="button" class="dl-claim dl-claim2" data-claim="' + esc(o.key) + '">複製私訊接單文字・開 LINE</button>' +
        flowHtml(o) +
      '</div>';
  }

  // ===== 接單回報捷徑（李家偉・鳳凰範本）=====
  const CARD_LS = "rideDemoDriverCard_v1";
  const CARD_FIELDS = [
    ["title", "抬頭／車隊", "🕊️鳳凰。駕駛🕊️"],
    ["no", "編號", "例：416"],
    ["driver", "司機", "例：五🌟好評"],
    ["model", "車型", "例：頭又大CC"],
    ["plate", "車牌", "例：8073"],
    ["color", "顏色", "例：白"],
  ];
  function loadCard() {
    try { const v = JSON.parse(localStorage.getItem(CARD_LS) || "null"); return v && typeof v === "object" ? v : {}; } catch (_) { return {}; }
  }
  function saveCard(c) { try { localStorage.setItem(CARD_LS, JSON.stringify(c)); return true; } catch (_) { return false; } }
  function cardFilled(c) { return ["no", "driver", "model", "plate", "color"].some(k => String(c[k] || "").trim()); }
  function defaultCardTitle() {
    return window.DriverCard ? DriverCard.defaultTitle() : "🕊️鳳凰。駕駛🕊️";
  }
  function buildCardText(c) {
    const title = String(c.title || "").trim() || defaultCardTitle();
    const line = "————————————";
    return [title, line,
      "編號：" + String(c.no || "").trim(),
      "司機：" + String(c.driver || "").trim(),
      "車型：" + String(c.model || "").trim(),
      "車牌：" + String(c.plate || "").trim(),
      "顏色：" + String(c.color || "").trim(),
      line, "非常感謝您的搭乘"].join("\n");
  }
  function dropText(key) {
    const d = st.drop[key] || {};
    const km = String(d.km || "").trim(), fare = String(d.fare || "").trim();
    return "客下 " + (km || "公里") + "/" + (fare || "金額");
  }
  function cardFormHtml(o, c) {
    const k = esc(o.key);
    return '<div class="dl-cardform" data-cardform="' + k + '">' +
      CARD_FIELDS.map(([f, label, ph]) =>
        '<label class="dl-cf' + (f === "title" ? " wide" : "") + '"><span>' + label + '</span>' +
        '<input type="text" data-cf="' + f + '" value="' + esc(c[f] || "") + '" placeholder="' + esc(f === "title" ? defaultCardTitle() : ph) + '" autocomplete="off" maxlength="30"></label>').join("") +
      '<div class="dl-cfacts"><button type="button" class="dl-cfbtn" data-cardcancel="' + k + '">取消</button>' +
      '<button type="button" class="dl-cfbtn primary" data-cardsave="' + k + '">儲存名片</button></div>' +
      '<div class="dl-cfprev">' + esc(buildCardText(c)).replace(/\n/g, "<br>") + '</div>' +
      '</div>';
  }
  function flowHtml(o) {
    const k = esc(o.key);
    const open = st.flowOpen.has(o.key);
    let h = '<button type="button" class="dl-flowtog" data-flowtog="' + k + '" aria-expanded="' + open + '">接單回報捷徑 <span class="cv">' + (open ? "▴" : "▾") + '</span></button>';
    if (!open) return '<div class="dl-flow">' + h + '</div>';
    const rp = ClaimRules.reportPlaces(o);
    const c = loadCard();
    const editing = st.cardEdit.has(o.key);
    const dOpen = st.dropOpen.has(o.key);
    const d = st.drop[o.key] || {};
    h += '<div class="dl-flowbody">' +
      '<div class="dl-flowrow">' +
        '<span class="dl-fbcard"><button type="button" class="dl-fb" data-fcard="' + k + '">名片</button>' +
        '<button type="button" class="dl-fbgear" data-fcardedit="' + k + '" aria-label="編輯名片" title="編輯名片">' +
        '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg></button></span>' +
        '<button type="button" class="dl-fb" data-fcopy="' + esc(rp.shortPlace + "到") + '">' + esc(rp.shortPlace + "到") + '</button>' +
        '<button type="button" class="dl-fb" data-fcopy="' + esc(rp.roadFull + "跳等") + '">' + esc(rp.roadFull + "跳等") + '</button>' +
        '<button type="button" class="dl-fb" data-fcopy="上">上</button>' +
        '<button type="button" class="dl-fb' + (dOpen ? " on" : "") + '" data-fdrop="' + k + '" aria-expanded="' + dOpen + '">客下</button>' +
      '</div>';
    if (editing) h += cardFormHtml(o, c);
    else if (!cardFilled(c)) h += '<div class="dl-flowhint2">尚未設定駕駛名片，點「名片」旁的齒輪先填一次，之後一鍵複製</div>';
    if (dOpen) {
      h += '<div class="dl-droprow">' +
        '<input type="text" inputmode="decimal" class="dl-dropin" data-dropin="km" data-dropkey="' + k + '" value="' + esc(d.km || "") + '" placeholder="公里" aria-label="公里" maxlength="6">' +
        '<span class="dl-dropslash">/</span>' +
        '<input type="text" inputmode="numeric" class="dl-dropin" data-dropin="fare" data-dropkey="' + k + '" value="' + esc(d.fare || "") + '" placeholder="金額" aria-label="金額" maxlength="6">' +
        '<button type="button" class="dl-dropcopy" data-dropcopy="' + k + '">複製「<b>' + esc(dropText(o.key)) + '</b>」</button>' +
        '</div>';
    }
    h += '<div class="dl-flowhint">複製後進 LINE 群組先點 <b>@派單員</b> 再貼上</div>' +
      '</div>';
    return '<div class="dl-flow open">' + h + '</div>';
  }
  function rerenderKeepScroll(el) {
    const pane = el && el.closest && el.closest("#dlListPane");
    const top = pane ? pane.scrollTop : null;
    const wy = window.scrollY;
    renderList();
    if (pane && top != null) pane.scrollTop = top;
    window.scrollTo(0, wy);
  }
  function readCardForm(box) {
    const c = {};
    box.querySelectorAll("input[data-cf]").forEach(i => { c[i.dataset.cf] = i.value.trim(); });
    return c;
  }
  async function flowClick(e) {
    const t = e.target;
    const tog = t.closest(".dl-flowtog");
    if (tog) {
      const k = tog.dataset.flowtog;
      if (st.flowOpen.has(k)) { st.flowOpen.delete(k); st.cardEdit.delete(k); } else st.flowOpen.add(k);
      rerenderKeepScroll(tog); return true;
    }
    const cp = t.closest("[data-fcopy]");
    if (cp) {
      const text = cp.dataset.fcopy;
      const ok = copyTextSync(text);
      toast(ok ? "✅ 已複製「" + text + "」，進 LINE 選群組貼上" : "複製失敗，請長按手動複製", 3200);
      wakeLineApp();
      return true;
    }
    const ce = t.closest("[data-fcardedit]");
    const fc = t.closest("[data-fcard]");
    if (ce || fc) {
      const k = (ce || fc).dataset[ce ? "fcardedit" : "fcard"];
      const c = loadCard();
      if (ce || !cardFilled(c)) {
        if (ce && st.cardEdit.has(k)) st.cardEdit.delete(k); else st.cardEdit.add(k);
        rerenderKeepScroll(ce || fc);
      } else {
        const text = buildCardText(c);
        const ok = copyTextSync(text);
        toast(ok ? "✅ 已複製駕駛名片，進 LINE 選群組貼上" : "複製失敗，請長按手動複製", 3200);
        wakeLineApp();
      }
      return true;
    }
    const cs = t.closest("[data-cardsave]");
    if (cs) {
      const box = cs.closest(".dl-cardform");
      const c = readCardForm(box);
      if (window.DriverCard) DriverCard.saveCard(c); else saveCard(c);
      st.cardEdit.delete(cs.dataset.cardsave);
      rerenderKeepScroll(cs);
      if (cardFilled(c)) {
        const ok = copyTextSync(buildCardText(c));
        toast(ok ? "✅ 名片已儲存並複製，進 LINE 選群組貼上" : "名片已儲存", 3200);
        if (ok) wakeLineApp();
      } else toast("名片已儲存");
      return true;
    }
    const cc = t.closest("[data-cardcancel]");
    if (cc) { st.cardEdit.delete(cc.dataset.cardcancel); rerenderKeepScroll(cc); return true; }
    const fd = t.closest("[data-fdrop]");
    if (fd) {
      const k = fd.dataset.fdrop;
      if (st.dropOpen.has(k)) st.dropOpen.delete(k); else st.dropOpen.add(k);
      rerenderKeepScroll(fd);
      if (st.dropOpen.has(k)) {
        const inp = document.querySelector('.dl-dropin[data-dropkey="' + cssEsc(k) + '"][data-dropin="km"]');
        if (inp && !(st.drop[k] && st.drop[k].km)) inp.focus({ preventScroll: true });
      }
      return true;
    }
    const dc = t.closest("[data-dropcopy]");
    if (dc) {
      const k = dc.dataset.dropcopy;
      const d = st.drop[k] || {};
      if (!String(d.km || "").trim() || !String(d.fare || "").trim()) { toast("請先填公里和金額"); return true; }
      const text = dropText(k);
      const ok = copyTextSync(text);
      toast(ok ? "✅ 已複製「" + text + "」，進 LINE 選群組貼上" : "複製失敗，請長按手動複製", 3200);
      wakeLineApp();
      return true;
    }
    if (t.closest(".dl-flow")) return true; // 點展開區空白不觸發選卡
    return false;
  }

  function getFilteredLive() {
    if (!st.live) return [];
    return st.live.orders.filter(o => o.status === "喊單中" && match(o, st.filter));
  }

  function sortedLive(live) {
    if (loc.pos && st.sort === "near") {
      return live.map((o, i) => ({ o, i, d: driverDistKm(o) }))
        .sort((a, b) => {
          if (a.d == null && b.d == null) return a.i - b.i;
          if (a.d == null) return 1;
          if (b.d == null) return -1;
          return a.d - b.d || a.i - b.i;
        }).map(x => x.o);
    }
    return live; // 後端已依最新刷單時間排序
  }

  // ===== 路線與視野 =====
  function drawRouteFor(o) {
    if (!routeLayer) return;
    routeLayer.clearLayers();
    if (!o || !o.pickup_geo || !o.dropoff_geo) return;
    const p = displayPos(o);
    const d = [o.dropoff_geo.lat, o.dropoff_geo.lng];
    L.polyline([p, d], { color: "#38bdf8", weight: 4, opacity: 0.92, dashArray: "7 8", lineCap: "round" }).addTo(routeLayer);
    const dLabel = safeCut(o.dropoff || "下車點", 8);
    const dropIcon = L.divIcon({
      className: "dl-drop-icon",
      html: '<div class="dl-drop-pin"><span class="ddot"></span>下車・' + esc(dLabel) + '</div>',
      iconSize: [0, 0], iconAnchor: [0, 0],
    });
    L.marker(d, { icon: dropIcon, zIndexOffset: 900, interactive: false }).addTo(routeLayer);
  }

  function focusSelectedOrder(animate) {
    asProgram(() => focusSelectedOrderInner(animate), 1200);
  }
  function focusSelectedOrderInner(animate) {
    if (!map || !st.selectedKey) return;
    const o = getFilteredLive().find(x => x.key === st.selectedKey);
    if (!o || !o.pickup_geo) return;
    const p = markerCoords[o.key] || [o.pickup_geo.lat, o.pickup_geo.lng];
    if (o.dropoff_geo) {
      map.fitBounds(L.latLngBounds([p, [o.dropoff_geo.lat, o.dropoff_geo.lng]]), {
        paddingTopLeft: [50, 40], paddingBottomRight: [50, 44], maxZoom: 14, animate: animate !== false,
      });
    } else {
      map.flyTo(p, Math.max(map.getZoom(), 14), { animate: animate !== false, duration: 0.6 });
    }
  }

  function asProgram(fn, ms) {
    programmatic = true;
    try { fn(); } finally { setTimeout(() => { programmatic = false; }, ms || 900); }
  }
  function fitAllMarkers(animate) {
    if (!map) return;
    asProgram(() => fitAllMarkersInner(animate));
  }
  function fitAllMarkersInner(animate) {
    const pts = Object.values(markerCoords);
    if (loc.pos) pts.push([loc.pos.lat, loc.pos.lng]);
    if (!pts.length) return;
    if (pts.length === 1) map.setView(pts[0], 14, { animate: animate !== false });
    else {
      map.fitBounds(L.latLngBounds(pts), {
        paddingTopLeft: [46, 40], paddingBottomRight: [46, 40], maxZoom: 14, animate: animate !== false,
      });
    }
    // 聚合版不再做招牌位移去重疊
  }

  let declutterTimer = null;
  function scheduleDeclutter() {
    declutterPins();
    requestAnimationFrame(() => declutterPins());
    clearTimeout(declutterTimer);
    declutterTimer = setTimeout(declutterPins, 350);
  }

  function declutterPins() {
    if (!map || !markersLayer) return;
    const size = map.getSize();
    const mapRect = map.getContainer().getBoundingClientRect();
    const items = [];
    markersLayer.eachLayer(m => {
      const el = m.getElement();
      const pin = el && el.querySelector(".dl-pin");
      if (!pin) return;
      el.style.marginLeft = "0px"; el.style.marginTop = "0px";
      pin.style.marginLeft = "0px"; pin.style.marginTop = "0px";
      pin.classList.remove("dot");
      if (pin.classList.contains("sel")) el.style.zIndex = "9000";
      const r = pin.getBoundingClientRect();
      items.push({ el, pin, sel: pin.classList.contains("sel"), w: r.width || 64, h: r.height || 26,
        base: { x: r.left + r.width / 2 - mapRect.left, top: r.top - mapRect.top }, dx: 0, dy: 0 });
    });
    const obs = [];
    document.querySelectorAll(".dl-map-btns > button, .dl-me .core, .dl-drop-pin").forEach(b => {
      const r = b.getBoundingClientRect();
      if (r.width) obs.push({ l: r.left - mapRect.left - 3, t: r.top - mapRect.top - 3, r: r.right - mapRect.left + 3, b: r.bottom - mapRect.top + 5 });
    });
    const box = (it, dx, dy) => ({ l: it.base.x + dx - it.w / 2, r: it.base.x + dx + it.w / 2, t: it.base.top + dy, b: it.base.top + dy + it.h + 6 });
    const overlap = (a, b) => a.l < b.r + 3 && a.r + 3 > b.l && a.t < b.b + 3 && a.b + 3 > b.t;
    const inside = (q) => q.l >= 4 && q.r <= size.x - 4 && q.t >= 4 && q.b <= size.y - 2;
    // 選中的招牌先放，保持原位
    const order = items.slice().sort((a, b) => (b.sel ? 1 : 0) - (a.sel ? 1 : 0));
    const placed = [];
    order.forEach((it, idx) => {
      const bad = (dx, dy) => { const q = box(it, dx, dy); return placed.some(p => overlap(q, p)) || obs.some(p => overlap(q, p)); };
      let dx = 0, dy = 0;
      const crowded = bad(0, 0) || !inside(box(it, 0, 0));
      let found = !crowded;
      if (crowded) {
        for (let k = 1; k < 3000 && !found; k++) {
          const rr = 4 * Math.sqrt(k);
          if (rr > 220) break;
          for (let t = 0; t < 16 && !found; t++) {
            const a = t * Math.PI / 8 + idx * 0.4;
            const cx = rr * Math.cos(a), cy = rr * Math.sin(a);
            if (!inside(box(it, cx, cy))) continue;
            if (!bad(cx, cy)) { dx = cx; dy = cy; found = true; }
          }
        }
      }
      // 活單太多、附近找不到空位：縮成小圓點，不要讓文字疊在別的招牌上
      if (!found && !it.sel) {
        it.pin.classList.add("dot");
        const r2 = it.pin.getBoundingClientRect();
        it.w = r2.width || 14; it.h = r2.height || 14;
        it.base = { x: r2.left + r2.width / 2 - mapRect.left, top: r2.top - mapRect.top };
        if (!bad(0, 0) && inside(box(it, 0, 0))) found = true;
        for (let k = 1; k < 1200 && !found; k++) {
          const rr = 3 * Math.sqrt(k);
          if (rr > 120) break;
          for (let t = 0; t < 16 && !found; t++) {
            const a = t * Math.PI / 8 + idx * 0.4;
            const cx = rr * Math.cos(a), cy = rr * Math.sin(a);
            if (!inside(box(it, cx, cy))) continue;
            if (!bad(cx, cy)) { dx = cx; dy = cy; found = true; }
          }
        }
      }
      it.dx = dx; it.dy = dy;
      placed.push(box(it, dx, dy));
      it.el.style.marginLeft = dx.toFixed(1) + "px";
      it.el.style.marginTop = dy.toFixed(1) + "px";
    });
    fixOverlapsByRects();
  }

  // 最後用實際畫面方框再校正一次：還有疊到的招牌就挪到最近的空位
  // 效能：每個招牌只讀一次實際方框，之後用「位移量」推算候選位置（margin 改變量＝畫面位移量），
  // 不再每個候選位置都讀 getBoundingClientRect 強制重排；候選點上限 160×16，且搬移超過 110px 就放棄、回到原位。
  function fixOverlapsByRects() {
    const mapRect = map.getContainer().getBoundingClientRect();
    const size = map.getSize();
    const list = [];
    markersLayer.eachLayer(m => {
      const el = m.getElement();
      const pin = el && el.querySelector(".dl-pin");
      if (pin) list.push({ el, pin, sel: pin.classList.contains("sel") });
    });
    const obsEls = [...document.querySelectorAll(".dl-map-btns > button, .dl-me .core, .dl-drop-pin")];
    const rect = (e) => { const r = e.getBoundingClientRect(); return { l: r.left - mapRect.left, t: r.top - mapRect.top, r: r.right - mapRect.left, b: r.bottom - mapRect.top + (e.classList.contains("dl-sign") ? 6 : 0) }; };
    const overlap = (a, b) => a.l < b.r + 3 && a.r + 3 > b.l && a.t < b.b + 3 && a.b + 3 > b.t;
    const inside = (q) => q.l >= 4 && q.r <= size.x - 4 && q.t >= 4 && q.b <= size.y - 2;
    list.sort((a, b) => (b.sel ? 1 : 0) - (a.sel ? 1 : 0));
    const placed = [];
    const obs = obsEls.map(rect);
    const MAXR = 220;
    list.forEach(it => {
      const ml0 = parseFloat(it.el.style.marginLeft) || 0, mt0 = parseFloat(it.el.style.marginTop) || 0;
      const q0 = rect(it.pin); // 目前實際位置，只讀這一次
      const at = (dx, dy) => ({ l: q0.l + dx, r: q0.r + dx, t: q0.t + dy, b: q0.b + dy });
      const bad = (q) => placed.some(p => overlap(q, p)) || obs.some(p => overlap(q, p));
      let fx = 0, fy = 0;
      if (bad(q0) || !inside(q0)) {
        let done = false;
        for (let k = 1; k <= 3100 && !done; k++) {
          const rr = 4 * Math.sqrt(k);
          if (rr > MAXR) break;
          for (let t = 0; t < 16 && !done; t++) {
            const a = t * Math.PI / 8;
            const dx = rr * Math.cos(a), dy = rr * Math.sin(a);
            const q = at(dx, dy);
            if (inside(q) && !bad(q)) { fx = dx; fy = dy; done = true; }
          }
        }
        if (done) {
          it.el.style.marginLeft = (ml0 + fx).toFixed(1) + "px";
          it.el.style.marginTop = (mt0 + fy).toFixed(1) + "px";
        }
      }
      placed.push(at(fx, fy));
    });
  }

  // ===== 選取連動 =====
  function selectOrder(key, source) {
    st.selectedKey = key;
    if (source === "list") revealKey(key);
    renderMap(false, st.view === "map");
    renderList();
    if (source === "map" || source === "list") scrollCardIntoView(key);
    else if (st.view === "map") scrollCardIntoView(key, "nearest");
  }
  function clearSelection(refit) {
    if (st.selectedKey) st.open.delete(st.selectedKey);
    st.selectedKey = null;
    if (routeLayer) routeLayer.clearLayers();
    renderMap(false, false);
    renderList();
    if (refit && st.view === "map") { if (overviewMode || !loc.pos) fitAllMarkers(true); else focusNearby(true); }
  }
  function scrollCardIntoView(key, block) {
    const pane = $("dlListPane");
    const el = pane && pane.querySelector('.dl-card[data-key="' + cssEsc(key) + '"]');
    if (!el) return;
    if (st.view === "map") {
      const pr = pane.getBoundingClientRect(), er = el.getBoundingClientRect();
      const bar = $("dlSortBar");
      const barH = bar ? bar.offsetHeight + 8 : 0;
      if (block === "nearest" && er.top >= pr.top + barH && er.bottom <= pr.bottom) return;
      const delta = (er.top - pr.top) - barH - 4;
      pane.scrollTo({ top: pane.scrollTop + delta, behavior: "smooth" });
    } else {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  // ===== 地圖繪製：差量更新＋分區數字聚合（20261223 預覽）=====
  //  - 每 5 秒輪詢只比對「這批地圖資料的簽章」：沒變、縮放沒變 → 完全不動任何圖釘
  //  - 有變也只新增／移除／更新有變化的節點，其餘已畫好的原封不動
  //  - 像素網格聚合：同一縮放下，螢幕距離 < CLUSTER_PX 的單合併成一顆數字泡泡；不需外部套件
  const CLUSTER_PX = 64;
  const nodes = new Map();      // nodeId → { marker, sig, kind, keys }
  let nodeOfKey = {};           // 訂單 key → nodeId
  let lastMapSig = null;
  let clusterZoom = null;
  let spider = null;            // { keys:[...] } 同座標多筆被點開時的扇形展開
  let lastRouteSig = "";
  let lastDriverSig = "";
  window.__dlMap = () => map;
  window.__dlMapStats = { renders: 0, skips: 0, adds: 0, removes: 0, updates: 0, fullClears: 0 };

  function checkSelectionGone() {
    if (!st.selectedKey || !st.live) return;
    const stillLive = st.live.orders.find(o => o.key === st.selectedKey && o.status === "喊單中");
    if (!stillLive) {
      st.open.delete(st.selectedKey);
      st.selectedKey = null;
      toast("該筆單已被接走／已消失");
      return;
    }
    if (!match(stillLive, st.filter)) { st.open.delete(st.selectedKey); st.selectedKey = null; }
  }

  function isBookedOrder(o) { return o.kind ? o.kind === "預約單" : !!o.time; }

  function pinSig(o) {
    let sb; try { sb = ClaimRules.signboardLabel(o); } catch (_) { sb = { main: "上車點" }; }
    const sub = o.time ? String(o.time) : (o.kind === "預約單" ? "預約" : "");
    return [sb.main, sub, isBookedOrder(o) ? 1 : 0, o.key === st.selectedKey ? 1 : 0].join("|");
  }
  function pinIcon(o) {
    let sb; try { sb = ClaimRules.signboardLabel(o); } catch (_) { sb = { main: "上車點" }; }
    const isSel = o.key === st.selectedKey;
    const sub = o.time ? esc(o.time) : (o.kind === "預約單" ? "預約" : "");
    const cls = "dl-pin dl-sign" + (isBookedOrder(o) ? " book" : "") + (isSel ? " sel" : "");
    return L.divIcon({
      className: "dl-pin-icon",
      html: '<div class="' + cls + '" data-pin="' + esc(o.key) + '"><span class="sb-dot"></span><span class="sb-main">' + esc(sb.main) + '</span>' +
        (sub ? '<span class="sb-sub">' + sub + '</span>' : "") + '<span class="sb-tip" aria-hidden="true"></span></div>',
      iconSize: [0, 0], iconAnchor: [0, 0],
    });
  }
  function clusterIcon(members, selInside) {
    const n = members.length;
    const book = members.some(isBookedOrder);
    const size = n >= 20 ? 50 : n >= 10 ? 46 : 42;
    const cls = "dl-cluster" + (book ? " book" : "") + (selInside ? " sel" : "");
    return L.divIcon({
      className: "dl-cluster-icon",
      html: '<div class="' + cls + '" data-cluster="' + n + '" style="width:' + size + 'px;height:' + size + 'px" role="button" aria-label="' + n + ' 筆活單，點一下放大展開"><span>' + n + '</span>' +
        (book ? '<i class="cl-book" aria-hidden="true"></i>' : "") + '</div>',
      iconSize: [0, 0], iconAnchor: [0, 0],
    });
  }

  // 依目前縮放做像素距離聚合（以成員平均點為中心，半徑 CLUSTER_PX/2 內併入）
  function computeClusters(located, zoom) {
    const pts = located.map(o => {
      const ll = L.latLng(o.pickup_geo.lat, o.pickup_geo.lng);
      return { o, ll, p: map.project(ll, zoom) };
    });
    pts.sort((a, b) => (a.o.key < b.o.key ? -1 : a.o.key > b.o.key ? 1 : 0));
    const clusters = [];
    const R = CLUSTER_PX / 2;
    pts.forEach(pt => {
      let best = null, bestD = Infinity;
      clusters.forEach(c => {
        const d = c.center.distanceTo(pt.p);
        if (d < R && d < bestD) { best = c; bestD = d; }
      });
      if (best) {
        best.items.push(pt);
        const n = best.items.length;
        best.center = L.point(best.items.reduce((s, x) => s + x.p.x, 0) / n, best.items.reduce((s, x) => s + x.p.y, 0) / n);
      } else clusters.push({ items: [pt], center: pt.p });
    });
    // 第二輪：兩顆群中心太近（< CLUSTER_PX）就合併，避免泡泡互相疊
    let merged = true;
    while (merged) {
      merged = false;
      outer:
      for (let i = 0; i < clusters.length; i++) for (let j = i + 1; j < clusters.length; j++) {
        if (clusters[i].center.distanceTo(clusters[j].center) < CLUSTER_PX) {
          clusters[i].items = clusters[i].items.concat(clusters[j].items);
          const n = clusters[i].items.length;
          clusters[i].center = L.point(clusters[i].items.reduce((s, x) => s + x.p.x, 0) / n, clusters[i].items.reduce((s, x) => s + x.p.y, 0) / n);
          clusters.splice(j, 1); merged = true; break outer;
        }
      }
    }
    return clusters;
  }

  function spiderPositions(keys, byKey) {
    const out = {};
    const first = byKey[keys[0]];
    const c = L.latLng(first.pickup_geo.lat, first.pickup_geo.lng);
    const zoom = map.getZoom();
    const cp = map.project(c, zoom);
    const n = keys.length;
    const r = Math.max(46, 16 + n * 11);
    keys.forEach((k, i) => {
      const a = -Math.PI / 2 + i * 2 * Math.PI / n;
      const ll = map.unproject(L.point(cp.x + r * Math.cos(a), cp.y + r * Math.sin(a) + 14), zoom);
      out[k] = [ll.lat, ll.lng];
    });
    return out;
  }

  function buildDesired(located) {
    const zoom = map.getZoom();
    const byKey = {}; located.forEach(o => { byKey[o.key] = o; });
    const desired = new Map();
    markerCoords = {};
    located.forEach(o => { markerCoords[o.key] = [o.pickup_geo.lat, o.pickup_geo.lng]; });
    let pool = located;
    if (spider) {
      const alive = spider.keys.filter(k => byKey[k]);
      if (alive.length < 2) spider = null;
      else {
        spider.keys = alive;
        const pos = spiderPositions(alive, byKey);
        alive.forEach(k => {
          const o = byKey[k];
          desired.set("p:" + k, { kind: "pin", o, pos: pos[k], sig: "sp|" + pinSig(o), spider: true });
          markerCoords[k] = pos[k];
        });
        pool = located.filter(o => !alive.includes(o.key));
      }
    }
    computeClusters(pool, zoom).forEach(c => {
      const members = c.items.map(x => x.o);
      if (members.length === 1) {
        const o = members[0];
        desired.set("p:" + o.key, { kind: "pin", o, pos: [o.pickup_geo.lat, o.pickup_geo.lng], sig: pinSig(o) });
      } else {
        const keys = members.map(o => o.key).sort();
        const ll = map.unproject(c.center, zoom);
        const selInside = !!st.selectedKey && keys.includes(st.selectedKey);
        const book = members.some(isBookedOrder);
        desired.set("c:" + keys.join(","), {
          kind: "cluster", members, keys, pos: [ll.lat, ll.lng],
          sig: keys.length + "|" + (book ? 1 : 0) + "|" + (selInside ? 1 : 0),
        });
      }
    });
    nodeOfKey = {};
    desired.forEach((d, id) => { (d.kind === "pin" ? [d.o.key] : d.keys).forEach(k => { nodeOfKey[k] = id; }); });
    clusterZoom = zoom;
    return desired;
  }

  function displayPos(o) {
    const id = nodeOfKey[o.key];
    const n = id && nodes.get(id);
    if (n && n.kind === "cluster") { const ll = n.marker.getLatLng(); return [ll.lat, ll.lng]; }
    if (n && n.spider) { const ll = n.marker.getLatLng(); return [ll.lat, ll.lng]; }
    return markerCoords[o.key] || [o.pickup_geo.lat, o.pickup_geo.lng];
  }

  function makeNode(id, d) {
    let m;
    if (d.kind === "pin") {
      const o = d.o;
      m = L.marker(d.pos, { icon: pinIcon(o), zIndexOffset: o.key === st.selectedKey ? 3000 : (isBookedOrder(o) ? 100 : 0), bubblingMouseEvents: false });
      m.on("click", (ev) => { if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent); selectOrder(o.key, "map"); });
    } else {
      const selInside = d.sig.endsWith("|1");
      m = L.marker(d.pos, { icon: clusterIcon(d.members, selInside), zIndexOffset: 600, bubblingMouseEvents: false, keyboard: true, title: d.members.length + " 筆活單" });
      m.on("click", (ev) => { if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent); expandCluster(id); });
    }
    m.addTo(markersLayer);
    const el = m.getElement();
    if (el) { el.classList.add("dl-node-in"); setTimeout(() => el.classList.remove("dl-node-in"), 400); }
    return { marker: m, sig: d.sig, kind: d.kind, keys: d.kind === "pin" ? [d.o.key] : d.keys, spider: !!d.spider, o: d.o, members: d.members };
  }

  function syncNodes(desired) {
    const S = window.__dlMapStats;
    // 移除消失的
    [...nodes.keys()].forEach(id => {
      if (!desired.has(id)) { markersLayer.removeLayer(nodes.get(id).marker); nodes.delete(id); S.removes++; }
    });
    // 新增或更新
    desired.forEach((d, id) => {
      const cur = nodes.get(id);
      if (!cur) { nodes.set(id, makeNode(id, d)); S.adds++; return; }
      const ll = cur.marker.getLatLng();
      if (Math.abs(ll.lat - d.pos[0]) > 1e-7 || Math.abs(ll.lng - d.pos[1]) > 1e-7) cur.marker.setLatLng(d.pos);
      if (cur.sig !== d.sig) {
        cur.marker.setIcon(d.kind === "pin" ? pinIcon(d.o) : clusterIcon(d.members, d.sig.endsWith("|1")));
        if (d.kind === "pin") cur.marker.setZIndexOffset(d.o.key === st.selectedKey ? 3000 : (isBookedOrder(d.o) ? 100 : 0));
        cur.sig = d.sig; S.updates++;
      }
      cur.o = d.o; cur.members = d.members; cur.spider = !!d.spider;
    });
  }

  function expandCluster(id) {
    const n = nodes.get(id);
    if (!n || n.kind !== "cluster" || !map) return;
    const members = n.members;
    const lls = members.map(o => L.latLng(o.pickup_geo.lat, o.pickup_geo.lng));
    const b = L.latLngBounds(lls);
    const zoom = map.getZoom();
    const ne = map.project(b.getNorthEast(), zoom), sw = map.project(b.getSouthWest(), zoom);
    const spread = Math.hypot(ne.x - sw.x, ne.y - sw.y);
    if (spread < 28 || zoom >= 17) {
      // 座標幾乎相同：扇形展開成小招牌
      spider = { keys: members.map(o => o.key) };
      clusterZoom = null;
      renderMap(false, false);
      return;
    }
    // 地圖只有約 260px 高，padding 太大會讓 fitBounds 算不出更大的 zoom；至少放大 1 級並置中該區
    const target = Math.min(16, map.getBoundsZoom(b, false, L.point(56, 64)));
    const next = Math.max(target, Math.min(16, zoom + 2));
    asProgram(() => map.setView(b.getCenter(), next, { animate: true }), 1400);
  }

  // 從清單點到還被收在聚合泡泡裡的單：放大到該區，讓它展開
  function revealKey(key) {
    if (!map || st.view !== "map") return;
    const id = nodeOfKey[key];
    const n = id && nodes.get(id);
    if (n && n.kind === "cluster") expandCluster(id);
  }

  function drawDriverIfChanged() {
    const sig = loc.pos ? loc.pos.lat.toFixed(6) + "," + loc.pos.lng.toFixed(6) : "";
    if (sig === lastDriverSig) return;
    lastDriverSig = sig;
    drawDriver();
  }

  function renderMap(refitFilter, focusSel) {
    if (st.view !== "map") return;
    ensureMap();
    sizeLayout();
    if (!map || !markersLayer) return;
    const live = getFilteredLive();
    const located = live.filter(o => o.pickup_geo);
    const unlocatedCount = live.length - located.length;

    const ubar = $("dlUnlocBar");
    if (ubar) {
      const txt = unlocatedCount > 0 ? '<span>地圖已標 ' + located.length + ' 筆 · 另有 ' + unlocatedCount + ' 筆未定位（見下方清單）</span>' : "";
      if (unlocatedCount > 0) { if (ubar.innerHTML !== txt) ubar.innerHTML = txt; ubar.hidden = false; }
      else ubar.hidden = true;
    }

    const sel = st.selectedKey ? (located.find(o => o.key === st.selectedKey) || null) : null;

    // 簽章：篩選＋每筆 key／座標／招牌內容／選取狀態＋縮放＋扇形展開狀態
    const sig = st.filter + "#" + (st.selectedKey || "") + "#" + map.getZoom() + "#" + (spider ? spider.keys.join(",") : "") + "#" +
      located.map(o => o.key + "@" + o.pickup_geo.lat.toFixed(6) + "," + o.pickup_geo.lng.toFixed(6) + "@" + pinSig(o)).sort().join(";");
    const S = window.__dlMapStats;
    if (sig !== lastMapSig || clusterZoom !== map.getZoom()) {
      lastMapSig = sig;
      S.renders++;
      try { syncNodes(buildDesired(located)); }
      catch (e) { console.warn("即時活單：地圖標記更新異常", e); }
    } else {
      S.skips++;
    }
    drawDriverIfChanged();

    const routeSig = sel ? sel.key + "|" + (sel.dropoff_geo ? sel.dropoff_geo.lat + "," + sel.dropoff_geo.lng : "") + "|" + displayPos(sel).join(",") : "";
    if (routeSig !== lastRouteSig) { lastRouteSig = routeSig; drawRouteFor(sel); }

    // 視野：只在首次載入、切換篩選、或使用者主動操作時調整；使用者拖曳／縮放過後，輪詢絕不改視野
    if (focusSel && sel) focusSelectedOrder(true);
    else if (refitFilter && located.length) {
      // 使用者主動切換篩選：允許重新框；有定位時框周遭，否則全覽
      if (!userMovedMap || !hasFittedOnce) fitAuto(hasFittedOnce);
      hasFittedOnce = true;
      maybeFocusNearby(true);
    } else if (!hasFittedOnce && located.length) {
      fitAuto(false);
      hasFittedOnce = true;
      maybeFocusNearby(false);
    } else if (loc.pos && !nearApplied) {
      maybeFocusNearby(true);
    }
  }

  // ===== 清單 =====
  function renderSortBar() {
    const bar = $("dlSortBar");
    if (!bar) return;
    if (loc.pos) {
      bar.innerHTML = '<span class="dl-sortlbl">📍 ' + (st.sort === "near" ? "依距離由近到遠" : "依最新時間排序") + '</span>' +
        '<span class="dl-sortseg" data-sort="' + st.sort + '">' +
          '<button type="button" data-sort="near" class="' + (st.sort === "near" ? "on" : "") + '">距離近優先</button>' +
          '<button type="button" data-sort="latest" class="' + (st.sort === "latest" ? "on" : "") + '">最新優先</button>' +
        '</span>';
    } else if (loc.denied) {
      bar.innerHTML = '<span class="dl-sortlbl muted">未開啟定位，目前依最新時間排序</span>' +
        '<button type="button" class="dl-locagain" id="dlLocStart">📍 重試定位</button>';
    } else {
      bar.innerHTML = '<button type="button" class="dl-locstart" id="dlLocStart">📍 ' + (loc.status === "waiting" ? "定位中…" : "開啟定位，把最近的單排最前面") + '</button>';
    }
  }

  // 單張卡片出錯只降級成簡易卡，不會讓整份清單空白
  function safeCard(o, compact) {
    try { return card(o, compact); }
    catch (e) {
      console.warn("即時活單：單張卡片顯示異常，改用簡易卡", e);
      const k = safeStr(o && o.key);
      return '<article class="dl-card' + (o && o.status === "已消失" ? " gone" : "") + '" data-pick="' + esc(k) + '"><div class="dl-route"><div class="dl-pick">' +
        esc(safeStr((o && (o.pickup || o.claim_text)) || "（這筆單顯示異常）")) + '</div>' +
        (o && o.dropoff ? '<div class="dl-drop">→ ' + esc(safeStr(o.dropoff)) + '</div>' : "") + '</div>' +
        '<div class="dl-acts"><button type="button" class="dl-rawbtn" aria-expanded="false" data-raw="' + esc(k) + '">查看原文<span class="cv">▼</span></button></div></article>';
    }
  }

  function renderList() {
    renderSortBar();
    const d = st.live;
    const compact = st.view === "map";
    $("dlListToggle").hidden = compact;
    if (!d) {
      $("dlList").innerHTML = st.loading && !st.err ? '<div class="dl-skel"></div><div class="dl-skel"></div><div class="dl-skel"></div>' : "";
      return;
    }
    const live = sortedLive(d.orders.filter(o => o.status === "喊單中" && match(o, st.filter)));
    const gone = d.orders.filter(o => o.status === "已消失" && match(o, st.filter));
    $("dlFilterInfo").textContent = st.filter === "全部" ? "" : st.filter + "：喊單中 " + live.length + " 筆";
    let h = "";
    if (!compact) h += '<div class="dl-sec"><span>喊單中 ' + live.length + ' 筆</span></div>';
    h += live.length ? live.map(o => safeCard(o, compact)).join("") : '<div class="dl-empty">目前沒有符合的喊單</div>';
    if (!compact && st.showGone) {
      h += '<div class="dl-sec"><span>已消失 ' + gone.length + ' 筆</span><button type="button" id="dlCollapseGone">' + (st.goneCollapsed ? "展開" : "收合") + '</button></div>';
      if (!st.goneCollapsed) h += gone.map(o => safeCard(o, false)).join("");
    }
    $("dlList").innerHTML = h;
  }

  function render(refitFilter) {
    try { renderAll(refitFilter); }
    catch (e) { console.warn("即時活單：畫面重畫異常（資料已收到，非連線問題）", e); st.renderErr = true; }
  }
  function renderAll(refitFilter) {
    const d = st.live;
    updateErrBar();
    sizeLayout();
    if (!d) {
      renderList();
      if (st.view === "map") { ensureMap(); }
      return;
    }
    checkSelectionGone();
    $("dlLiveN").textContent = d.live_count;
    $("dlGoneN").textContent = d.gone_count;
    $("dtabLiveN").textContent = d.live_count;
    $("dtabLiveN").hidden = false;
    $("dlChips").innerHTML = FILTERS.map(f => {
      const n = d.orders.filter(o => o.status === "喊單中" && match(o, f)).length;
      return '<button type="button" class="dl-chip' + (st.filter === f ? " on" : "") + '" data-f="' + f + '">' + (f === "即時單" ? "即時" : f === "預約單" ? "預約" : f) + '<span class="n">' + n + '</span></button>';
    }).join("");
    renderMap(!!refitFilter, false);
    renderList();
  }

  function updateErrBar() {
    const box = $("dlError");
    const txt = $("dlErrTxt");
    if (txt) txt.textContent = st.live ? "⚠️ 連線中斷，顯示上一筆資料" : "⚠️ 暫時連不上即時活單，自動重試中";
    box.hidden = !(st.err && !st.errDismissed);
  }
  function markOk(d) {
    st.live = d; st.err = false; st.errDismissed = false; st.loading = false;
    st.lastOk = new Date().toLocaleTimeString("zh-TW", { hour12: false });
    $("dlError").hidden = true;
  }

  async function refresh(force) {
    if (st.tab !== "live" && !force) return;
    if (inFlight) return;
    if (!force && (st.open.size > 0 || st.flowFocus)) { pending = true; return; }
    inFlight = true;
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 10000);
      const r = await fetch(API, { cache: "no-store", signal: ctl.signal });
      clearTimeout(to);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      if (!d || !Array.isArray(d.orders)) throw new Error("bad json");
      markOk(d);
      pending = false;
      try { render(false); }
      catch (e) { console.warn("即時活單：畫面重畫異常（資料已收到，非連線問題）", e); }
    } catch (e) {
      st.err = true; st.loading = false;
      try { render(false); } catch (_) {}
    } finally {
      inFlight = false;
    }
  }

  // ===== 複製並開 LINE =====
  let toastTimer = null;
  function toast(msg, ms) {
    const t = $("toast"); if (!t) return;
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), ms || 2000);
  }
  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px";
    document.body.appendChild(ta);
    const sel = window.getSelection();
    const saved = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    document.body.removeChild(ta);
    if (saved && sel) { sel.removeAllRanges(); sel.addRange(saved); }
    return ok;
  }
  // 同步複製：一定要在點擊當下（user gesture）完成，後面才能立刻喚醒 LINE
  function copyTextSync(text) {
    let ok = fallbackCopy(text);
    if (navigator.clipboard && window.isSecureContext) {
      try { navigator.clipboard.writeText(text).catch(() => {}); if (!ok) ok = true; } catch (_) {}
    }
    return ok;
  }
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
    }
    return fallbackCopy(text);
  }
  // 直接喚醒 LINE App 主畫面（不走 /R/share 強制分享頁、不把司機頁導向 line.me）
  // 用隱藏 <a href="line://"> 觸發：iPhone Safari／主畫面 App 會由系統切到 LINE；
  // 電腦或沒裝 LINE 的瀏覽器不會跳轉，司機頁網址與畫面完全不變。
  const LINE_WAKE_URL = "line://";
  window.__dlLineWakeUrl = LINE_WAKE_URL;
  window.__dlLineWakeLog = [];
  function buildLineShareUrl(text) { return LINE_WAKE_URL; } // 舊測試相容：已不再產生 line.me/R/share
  window.__dlLineShareUrl = buildLineShareUrl;
  function wakeLineApp() {
    window.__dlLineWakeLog.push({ url: LINE_WAKE_URL, at: Date.now() });
    if (qs.get("noline") === "1") return;
    try {
      const a = document.createElement("a");
      a.href = LINE_WAKE_URL;
      a.setAttribute("aria-hidden", "true");
      a.tabIndex = -1;
      a.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { try { a.remove(); } catch (_) {} }, 800);
    } catch (_) {}
  }
  function openLine(text) { wakeLineApp(); }
  // 接單文案（2026-12-23 預覽）：私訊派單車隊用
  //   「MW 您好，在北區自由聯盟看到這張單，我要接單（約 10 分鐘到）：」＋客人／時間／上車／下車
  function cleanPlace(v) {
    return String(v || "").replace(/^(?:上車?|下車?|上🚘|下🚘|起點|終點)?\s*[:：]\s*/, "").replace(/^[\/／\s]+/, "").trim();
  }
  function claimFleetName(o) {
    const name = fleetDisplayName(o);
    if (isAnonFleet(name)) return "";  // 匿名代碼不放
    return name;
  }
  function claimTime(o) {
    if (o.time) return String(o.time).trim();
    if (o.time_word && o.time_word !== "現在") return String(o.time_word).trim();
    return "即時";
  }
  const DEFAULT_GROUP = "北區自由聯盟";
  function sourceGroupOf(o) {
    const g = String((o && o.source_group) || "").trim();
    if (g) return g;
    if (o && /北區自由聯盟/.test(String(o.raw_text || ""))) return "北區自由聯盟";
    return DEFAULT_GROUP;
  }
  function buildLineClaimText(order, eta) {
    const o = order || {};
    const e = ETA_CHOICES.includes(String(eta)) ? String(eta) : etaOf(o);
    const fleet = claimFleetName(o);
    const head = (fleet ? fleet + " " : "") + "您好，在" + sourceGroupOf(o) + "看到這張單，我要接單（約 " + e + " 分鐘到）：";
    const lines = [head];
    const cust = customerNameOf(o);
    if (cust) lines.push("客人：" + cust);
    lines.push("時間：" + claimTime(o));
    const pick = cleanPlace(o.pickup), drop = cleanPlace(o.dropoff);
    if (pick) lines.push("上車：" + pick);
    if (drop) lines.push("下車：" + drop);
    return lines.join("\n");
  }
  // 私訊用名片：照鳳凰範本，不加分隔線
  function buildDmCardText(c) {
    const title = String(c.title || "").trim() || defaultCardTitle();
    const rows = [title];
    [["no", "編號"], ["driver", "司機"], ["model", "車型"], ["plate", "車牌"], ["color", "顏色"]].forEach(([k, label]) => {
      const v = String(c[k] || "").trim();
      if (v) rows.push(label + "：" + v);
    });
    rows.push("非常感謝您的搭乘");
    return rows.join("\n");
  }
  function shortForToast(text, max) {
    const chars = Array.from(text);
    return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : text;
  }
  // 名片是否填妥：司機稱呼、車型、車牌、顏色都要有
  function cardComplete(c) { return ["driver", "model", "plate", "color"].every(k => String(c[k] || "").trim()); }
  // 晋偉選擇：喊單跟司機名片合在一起，一鍵一次貼出
  function combineClaimAndCard(phrase, c) { return phrase + "\n\n" + buildDmCardText(c); }
  window.__dlCombinedClaimText = (key) => {
    const o = st.live && st.live.orders.find(x => x.key === key);
    if (!o) return null;
    const phrase = buildLineClaimText(o);
    const c = loadCard();
    return cardComplete(c) ? combineClaimAndCard(phrase, c) : phrase;
  };
  function claim(btn) {
    const o = st.live && st.live.orders.find(x => x.key === btn.dataset.claim);
    if (!o) return;
    const phrase = buildLineClaimText(o);
    if (!phrase) return;
    const c = loadCard();
    const withCard = cardComplete(c);
    const text = withCard ? combineClaimAndCard(phrase, c) : phrase;
    const ok = copyTextSync(text);
    if (withCard) {
      if (window.DriverCard) DriverCard.hideNudge();
      btn.classList.add("dl-claimed");
      const old = btn.innerHTML;
      btn.innerHTML = '✅ 已複製，開 LINE 貼給派單車隊';
      setTimeout(() => { btn.innerHTML = old; btn.classList.remove("dl-claimed"); }, 4000);
      toast(ok ? "✅ 已複製私訊接單文字＋名片，到 LINE 貼給派單車隊" : "已開 LINE；若沒複製成功，請長按手動複製", 3600);
    } else {
      toast(ok ? "✅ 已複製「" + shortForToast(phrase.split("\n")[0], 30) + "」，到 LINE 貼給派單車隊" : "已開 LINE；若沒複製成功，請長按手動複製", 3600);
      if (window.DriverCard) DriverCard.showNudge();
    }
    wakeLineApp();
  }

  document.addEventListener("input", (e) => {
    const di = e.target.closest && e.target.closest(".dl-dropin");
    if (di) {
      const k = di.dataset.dropkey;
      st.drop[k] = st.drop[k] || {};
      st.drop[k][di.dataset.dropin] = di.value.replace(/[^\d.]/g, "");
      if (st.drop[k][di.dataset.dropin] !== di.value) di.value = st.drop[k][di.dataset.dropin];
      const btn = di.closest(".dl-droprow").querySelector("[data-dropcopy] b");
      if (btn) btn.textContent = dropText(k);
      return;
    }
    const cf = e.target.closest && e.target.closest(".dl-cardform input[data-cf]");
    if (cf) {
      const box = cf.closest(".dl-cardform");
      const prev = box.querySelector(".dl-cfprev");
      if (prev) prev.innerHTML = esc(buildCardText(readCardForm(box))).replace(/\n/g, "<br>");
    }
  });
  document.addEventListener("focusin", (e) => {
    if (e.target.closest && e.target.closest(".dl-flow")) st.flowFocus = true;
  });
  document.addEventListener("focusout", (e) => {
    if (e.target.closest && e.target.closest(".dl-flow")) {
      st.flowFocus = false;
      if (pending) setTimeout(() => { if (!st.flowFocus && pending) refresh(true); }, 300);
    }
  });
  document.addEventListener("click", async (e) => {
    if (e.target.closest && e.target.closest(".dl-flow")) { e.stopPropagation(); await flowClick(e); return; }
    const tb = e.target.closest("#driverTabs button[data-dtab]");
    if (tb) { setTab(tb.dataset.dtab, true); window.scrollTo({ top: 0 }); return; }
    const vb = e.target.closest("#dlViewSeg button[data-view]");
    if (vb) { setView(vb.dataset.view); return; }
    if (e.target.closest("#dlMapFitBtn")) { overviewMode = true; if (st.selectedKey) clearSelection(true); else fitAllMarkers(true); return; }
    if (e.target.closest("#dlLocBtn")) { startLocate(true); return; }
    if (e.target.closest("#dlLocStart")) { startLocate(false); return; }
    const sb = e.target.closest(".dl-sortseg button[data-sort]");
    if (sb) { st.sort = sb.dataset.sort === "latest" ? "latest" : "near"; renderList(); $("dlListPane").scrollTo({ top: 0 }); return; }
    const sl = e.target.closest(".dl-slot[data-slot]");
    if (sl) {
      if (sl.disabled) return;
      st.slots[sl.dataset.slotkey] = sl.dataset.slot;
      renderList();
      return;
    }
    const cb = e.target.closest(".dl-claim");
    if (cb) { claim(cb); return; }
    const chip = e.target.closest(".dl-chip[data-f]");
    if (chip) { st.filter = chip.dataset.f; render(true); return; }
    if (e.target.closest(".dl-gmaps")) { e.stopPropagation(); return; }
    const rb = e.target.closest(".dl-rawbtn");
    if (rb) {
      const k = rb.dataset.raw, box = rb.closest(".dl-card").querySelector(".dl-rawbox");
      const open = !st.open.has(k);
      if (open) st.open.add(k); else st.open.delete(k);
      box.classList.toggle("open", open); rb.setAttribute("aria-expanded", String(open));
      if (!open && pending) refresh(true);
      return;
    }
    const lc = e.target.closest(".dl-card[data-pick]");
    if (lc && st.view === "map") {
      const k = lc.dataset.key;
      if (st.selectedKey === k) clearSelection(true);
      else selectOrder(k, "list");
      return;
    }
    if (e.target.closest("#dlCollapseGone")) { st.goneCollapsed = !st.goneCollapsed; renderList(); return; }
    if (e.target.closest("#dlRetry")) { st.errDismissed = false; st.loading = true; render(false); refresh(true); return; }
    if (e.target.closest("#dlErrClose")) { st.errDismissed = true; $("dlError").hidden = true; sizeLayout(); if (map) map.invalidateSize(); return; }
  });
  $("dlShowGone").addEventListener("change", (e) => { st.showGone = e.target.checked; renderList(); });
  window.addEventListener("resize", () => { if (st.tab === "live") { sizeLayout(); if (map) map.invalidateSize(); } });
  window.addEventListener("pageshow", () => { if (st.tab === "live" && map) setTimeout(() => map && map.invalidateSize(), 100); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopTimer();
    else if (st.tab === "live") { refresh(true); startTimer(); if (map) setTimeout(() => map && map.invalidateSize(), 100); }
  });

  // 啟動初始化
  const wantTab = qs.get("tab");
  const hasFleet = !!(qs.get("fleet") || "").trim();
  const initial = wantTab === "live" || wantTab === "fleet" ? wantTab : (hasFleet ? "fleet" : "live");
  setView(st.view);
  fetch(API, { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(d => {
    if (d && Array.isArray(d.orders) && !st.live) {
      markOk(d);
      $("dtabLiveN").textContent = d.live_count; $("dtabLiveN").hidden = false;
      if (st.tab === "live") render(true);
    }
  }).catch(() => {});
  setTab(initial, false);
  if (initial !== "live") render(false);
  // 之前已允許定位：開頁就自動取得定位並放大到周遭（不會跳出詢問）；尚未決定或拒絕則維持原本要按「定位」
  try {
    if (navigator.permissions && navigator.permissions.query) {
      navigator.permissions.query({ name: "geolocation" }).then(ps => {
        if (ps.state === "granted" && !loc.pos && loc.status === "idle") startLocate(false);
      }).catch(() => {});
    }
  } catch (e) {}

  // 測試用：讀取目前排序（不含司機座標）
  window.__dlMapDebug = () => ({ zoom: map && map.getZoom(), center: map && map.getCenter(), provider: tileCtl && tileCtl.current(), located: !!loc.pos, overviewMode, nearApplied, userMovedMap, nearZoom: loc.pos ? nearbyZoom() : null });
  window.__dlClaimText = buildLineClaimText;  // 測試用
  window.__dlEtaOf = (key) => { const o = st.live && st.live.orders.find(x => x.key === key); return o ? etaOf(o) : null; };
  window.__dlCompliantPhrase = (key) => { const o = st.live && st.live.orders.find(x => x.key === key); return o ? compliantPhrase(o) : null; };
  window.__dlSplitDebug = () => ({
    located: !!loc.pos, status: loc.status, sort: st.sort, selectedKey: st.selectedKey,
    cards: [...document.querySelectorAll("#dlList .dl-card[data-pick]")].map(c => ({
      key: c.dataset.key, sel: c.classList.contains("sel"),
      dist: (c.querySelector(".dl-dist") || {}).textContent || "",
      pick: (c.querySelector(".dl-pick") || {}).textContent || "",
    })),
  });
})();
