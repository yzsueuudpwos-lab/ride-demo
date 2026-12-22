/*
 * 司機端「即時活單」分頁（上半部即時地圖＋下半部活單清單・預覽版）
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
  const FILTERS = ["全部", "雙北", "桃園", "機場", "即時單", "預約單"];
  const ROAD_FACTOR = 1.28;
  const st = {
    tab: "fleet",
    view: qs.get("view") === "list" ? "list" : "map", // map = 地圖＋活單分屏
    filter: "全部",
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

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rawHtml = (s) => esc(s).replace(/[\u2B07\u2935\u21E9]\uFE0F?|[\u21A3\u27A5]|➺\s*➺?\s*➤/g, "↓");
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
      if (map) map.invalidateSize();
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
          else fitAllMarkers(false);
        }
      }, 60);
    }
    window.scrollTo({ top: 0 });
  }

  function startTimer() { if (!timer) timer = setInterval(() => refresh(false), 5000); }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  // ===== 地圖初始化 =====
  function ensureMap() {
    if (map || typeof L === "undefined") return;
    const el = $("dlMap");
    if (!el) return;
    map = L.map(el, { zoomControl: false, attributionControl: true, tap: true })
      .setView([25.0478, 121.5170], 12);
    L.control.zoom({ position: "bottomright" }).addTo(map);
    tileLayer = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    }).addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    markersLayer = L.layerGroup().addTo(map);
    driverLayer = L.layerGroup().addTo(map);
    map.on("click", () => { if (st.selectedKey) clearSelection(true); });
    map.on("zoomend moveend", declutterPins);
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
      if (map) map.setView([loc.pos.lat, loc.pos.lng], Math.max(map.getZoom(), 13), { animate: true });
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
      if (first && map && st.view === "map" && !st.selectedKey) fitAllMarkers(true);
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
    if (o.time) return '<span class="dl-t book">預約 ' + esc(o.time) + '</span>';
    if (o.time_word && o.time_word !== "現在") return '<span class="dl-t book">' + esc(o.time_word) + '</span>';
    return '<span class="dl-t">即時</span>';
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
    const acts = '<div class="dl-acts"><button type="button" class="dl-rawbtn" aria-expanded="' + open + '" data-raw="' + esc(o.key) + '">查看原文<span class="cv">▼</span></button>' +
        (!gone && o.claim_text ? '<button type="button" class="dl-claim" data-claim="' + esc(o.key) + '">複製並開 LINE</button>' : "") +
        '</div>';

    if (compact) {
      // 分屏下半部：簡潔卡
      const extra = [];
      if (o.pax) extra.push('<span class="dl-t">' + esc(o.pax) + '</span>');
      (o.notes || []).forEach(n => extra.push('<span class="dl-t">' + esc(n) + '</span>'));
      return '<article class="dl-card dl-scard' + (gone ? " gone" : "") + (sel ? " sel" : "") + '" data-key="' + esc(o.key) + '"' + (!gone ? ' data-pick="1"' : "") + '>' +
        '<div class="dl-srow1"><span class="dl-dot" aria-hidden="true"></span><span class="dl-fleet">' + esc(o.fleet) + '</span>' +
          (o.rate_label ? '<span class="dl-rate">' + esc(o.rate_label) + '</span>' : "") +
          '<span class="dl-sright">' + (dist != null ? '<span class="dl-dist">' + esc(distLabel(dist)) + '</span>' : "") + timeTag(o) + '</span></div>' +
        '<div class="dl-pick">' + esc(o.pickup || "（未寫上車點）") + '</div>' +
        (o.dropoff ? '<div class="dl-drop"><span class="arr">↓</span><span>' + esc(o.dropoff) + '</span></div>' : '<div class="dl-drop nodrop">（未寫下車點）</div>') +
        fareBarHtml(o) +
        (extra.length ? '<div class="dl-tags">' + extra.join("") + '</div>' : "") +
        '<div class="dl-foot"><span class="dl-status">' + (gone ? "已消失" : esc(agoLabel(o.age_sec) + " · 刷" + o.seen_count + "次")) + '</span>' + acts + '</div>' +
        rawBox +
      '</article>';
    }

    const tags = [timeTag(o)];
    if (o.pax) tags.push('<span class="dl-t">' + esc(o.pax) + '</span>');
    (o.notes || []).forEach(n => tags.push('<span class="dl-t">' + esc(n) + '</span>'));
    (o.areas || []).forEach(a => tags.push('<span class="dl-t area">' + esc(a) + '</span>'));
    return '<article class="dl-card' + (gone ? " gone" : "") + (sel ? " sel" : "") + '" data-key="' + esc(o.key) + '">' +
      '<div class="dl-row1"><span class="dl-dot" aria-hidden="true"></span><span class="dl-fleet">' + esc(o.fleet) + '</span>' +
        (dist != null ? '<span class="dl-dist">' + esc(distLabel(dist)) + '</span>' : "") +
        '<span class="dl-ago">' + esc(agoLabel(o.age_sec) + " · 刷" + o.seen_count + "次") + '</span></div>' +
      (o.rate_label ? '<div><span class="dl-rate">' + esc(o.rate_label) + '</span></div>' : "") +
      '<div class="dl-pick">' + esc(o.pickup || "（未寫上車點）") + '</div>' +
      (o.dropoff ? '<div class="dl-drop"><span class="arr">↓</span><span>' + esc(o.dropoff) + '</span></div>' : '<div class="dl-drop nodrop">（未寫下車點）</div>') +
      fareBarHtml(o) +
      '<div class="dl-tags">' + tags.join("") + '</div>' +
      '<div class="dl-foot"><span class="dl-status">' + (gone ? "已消失" : "喊單中") + '</span>' + acts + '</div>' +
      rawBox +
    '</article>';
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
    const p = markerCoords[o.key] || [o.pickup_geo.lat, o.pickup_geo.lng];
    const d = [o.dropoff_geo.lat, o.dropoff_geo.lng];
    L.polyline([p, d], { color: "#38bdf8", weight: 4, opacity: 0.92, dashArray: "7 8", lineCap: "round" }).addTo(routeLayer);
    const dLabel = (o.dropoff || "下車點").slice(0, 8);
    const dropIcon = L.divIcon({
      className: "dl-drop-icon",
      html: '<div class="dl-drop-pin"><span class="ddot"></span>下車・' + esc(dLabel) + '</div>',
      iconSize: [0, 0], iconAnchor: [0, 0],
    });
    L.marker(d, { icon: dropIcon, zIndexOffset: 900, interactive: false }).addTo(routeLayer);
  }

  function focusSelectedOrder(animate) {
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

  function fitAllMarkers(animate) {
    if (!map) return;
    const pts = Object.values(markerCoords);
    if (loc.pos) pts.push([loc.pos.lat, loc.pos.lng]);
    if (!pts.length) return;
    if (pts.length === 1) map.setView(pts[0], 14, { animate: animate !== false });
    else {
      map.fitBounds(L.latLngBounds(pts), {
        paddingTopLeft: [46, 40], paddingBottomRight: [46, 40], maxZoom: 14, animate: animate !== false,
      });
    }
    setTimeout(declutterPins, 450);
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
    const items = [];
    markersLayer.eachLayer(m => {
      const el = m.getElement();
      const pin = el && el.querySelector(".dl-pin");
      if (!pin || !m._dlBase) return;
      pin.style.marginLeft = "0px"; pin.style.marginTop = "0px";
      const r = pin.getBoundingClientRect();
      items.push({ pin, w: r.width || 64, h: r.height || 26, base: map.latLngToLayerPoint(m._dlBase), dx: 0, dy: 0 });
    });
    const hits = (a, ax, ay, b, bx, by) => Math.abs(ax - bx) < (a.w + b.w) / 2 + 4 && Math.abs(ay - by) < (a.h + b.h) / 2 + 4;
    const placed = [];
    items.forEach((it, idx) => {
      const free = (x, y) => !placed.some(q => hits(it, x, y, q, q.base.x + q.dx, q.base.y + q.dy));
      let dx = 0, dy = 0;
      if (!free(it.base.x, it.base.y)) {
        let found = false;
        for (let k = 1; k < 400 && !found; k++) {
          const rr = 5 * Math.sqrt(k);
          for (let t = 0; t < 12 && !found; t++) {
            const a = t * Math.PI / 6 + idx * 0.7;
            const cx = it.base.x + rr * Math.cos(a), cy = it.base.y + rr * Math.sin(a);
            if (cx - it.w / 2 < 4 || cx + it.w / 2 > size.x - 4 || cy - it.h / 2 < 4 || cy + it.h / 2 > size.y - 4) continue;
            if (free(cx, cy)) { dx = cx - it.base.x; dy = cy - it.base.y; found = true; }
          }
        }
      }
      it.dx = dx; it.dy = dy;
      placed.push(it);
    });
    items.forEach(it => {
      const cx = Math.min(Math.max(it.base.x + it.dx, it.w / 2 + 4), size.x - it.w / 2 - 4);
      const cy = Math.min(Math.max(it.base.y + it.dy, it.h / 2 + 4), size.y - it.h / 2 - 4);
      it.pin.style.marginLeft = (cx - it.base.x).toFixed(1) + "px";
      it.pin.style.marginTop = (cy - it.base.y).toFixed(1) + "px";
    });
  }

  // ===== 選取連動 =====
  function selectOrder(key, source) {
    st.selectedKey = key;
    renderMap(false, st.view === "map");
    renderList();
    if (source === "map") scrollCardIntoView(key);
    else if (st.view === "map") scrollCardIntoView(key, "nearest");
  }
  function clearSelection(refit) {
    if (st.selectedKey) st.open.delete(st.selectedKey);
    st.selectedKey = null;
    if (routeLayer) routeLayer.clearLayers();
    renderMap(false, false);
    renderList();
    if (refit && st.view === "map") fitAllMarkers(true);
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

  // ===== 地圖繪製 =====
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

  function renderMap(refitFilter, focusSel) {
    if (st.view !== "map") return;
    ensureMap();
    sizeLayout();
    const live = getFilteredLive();
    const located = live.filter(o => o.pickup_geo);
    const unlocatedCount = live.length - located.length;

    const ubar = $("dlUnlocBar");
    if (ubar) {
      if (unlocatedCount > 0) {
        ubar.hidden = false;
        ubar.innerHTML = '<span>地圖已標 ' + located.length + ' 筆 · 另有 ' + unlocatedCount + ' 筆未定位（見下方清單）</span>';
      } else ubar.hidden = true;
    }

    const sel = st.selectedKey ? (located.find(o => o.key === st.selectedKey) || null) : null;
    markerCoords = computeJitteredCoords(located);

    if (markersLayer) {
      markersLayer.clearLayers();
      located.forEach(o => {
        const pt = markerCoords[o.key];
        const isSel = o.key === st.selectedKey;
        const cls = "dl-pin" + (o.amount ? " has-fixed" : (o.est_fare ? " has-fare" : "")) + (isSel ? " sel" : "");
        const icon = L.divIcon({
          className: "dl-pin-icon",
          html: '<div class="' + cls + '" data-pin="' + esc(o.key) + '"><span class="pdot"></span>' + esc(pinLabel(o)) + '</div>',
          iconSize: [0, 0], iconAnchor: [0, 0],
        });
        const m = L.marker(pt, { icon, zIndexOffset: isSel ? 1000 : (o.amount || o.est_fare ? 200 : 0), bubblingMouseEvents: false });
        m._dlBase = L.latLng(pt);
        m.on("click", (ev) => { if (ev && ev.originalEvent) L.DomEvent.stopPropagation(ev.originalEvent); selectOrder(o.key, "map"); });
        m.addTo(markersLayer);
      });
      scheduleDeclutter();
    }
    drawDriver();
    drawRouteFor(sel);

    if (map) {
      if (focusSel && sel) focusSelectedOrder(true);
      else if (refitFilter || (!hasFittedOnce && located.length)) {
        fitAllMarkers(hasFittedOnce);
        hasFittedOnce = true;
      }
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
    h += live.length ? live.map(o => card(o, compact)).join("") : '<div class="dl-empty">目前沒有符合的喊單</div>';
    if (!compact && st.showGone) {
      h += '<div class="dl-sec"><span>已消失 ' + gone.length + ' 筆</span><button type="button" id="dlCollapseGone">' + (st.goneCollapsed ? "展開" : "收合") + '</button></div>';
      if (!st.goneCollapsed) h += gone.map(o => card(o, false)).join("");
    }
    $("dlList").innerHTML = h;
  }

  function render(refitFilter) {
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
      return '<button type="button" class="dl-chip' + (st.filter === f ? " on" : "") + '" data-f="' + f + '">' + f + '<span class="n">' + n + '</span></button>';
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
    if (!force && st.open.size > 0) { pending = true; return; }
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
      render(false);
      sizeLayout();
    } catch (e) {
      st.err = true; st.loading = false;
      render(false);
    } finally {
      inFlight = false;
    }
  }

  // ===== 複製並開 LINE =====
  let toastTimer = null;
  function toast(msg) {
    const t = $("toast"); if (!t) return;
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2000);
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
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
    }
    return fallbackCopy(text);
  }
  // LINE 官方分享網址：開啟 LINE 並跳出選聊天室／群組畫面，帶入接單文字（line:// 在 iPhone 會顯示「無法連線」）
  function buildLineShareUrl(text) {
    return "https://line.me/R/share?text=" + encodeURIComponent(String(text || ""));
  }
  window.__dlLineShareUrl = buildLineShareUrl;
  function openLine(text) {
    if (qs.get("noline") === "1") return;
    try { window.location.href = buildLineShareUrl(text); } catch (_) {}
  }
  // 接單文案：「@車隊名 時間 上車 → 下車 我接」，讓原 PO 車隊一眼看懂是在接哪張單
  function cleanPlace(v) {
    return String(v || "").replace(/^(?:上車?|下車?|上🚘|下🚘|起點|終點)?\s*[:：]\s*/, "").replace(/^[\/／\s]+/, "").trim();
  }
  function claimFleetName(o) {
    const name = String(o.fleet_name || o.fleet || "").trim();
    if (!name || /^車隊\s*[#＃]/.test(name)) return "";  // 匿名代碼不放
    return "@" + name;
  }
  function claimTime(o) {
    const booked = o.kind === "預約單" || !!o.time;
    if (booked && o.time) return String(o.time).trim();
    if (booked && o.time_word && o.time_word !== "現在") return String(o.time_word).trim();
    return "即時";
  }
  function buildLineClaimText(order) {
    const o = order || {};
    const pick = cleanPlace(o.pickup), drop = cleanPlace(o.dropoff);
    let route;
    if (pick && drop) route = pick + " → " + drop;
    else if (pick) route = pick;
    else if (drop) route = "→ " + drop;
    else route = String(o.claim_text || o.raw_text || "").replace(/\s+/g, " ").trim();
    const parts = [claimFleetName(o), claimTime(o), route, "我接"].filter(Boolean);
    return parts.join(" ");
  }
  function shortForToast(text, max) {
    const chars = Array.from(text);
    return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : text;
  }
  async function claim(btn) {
    const o = st.live && st.live.orders.find(x => x.key === btn.dataset.claim);
    if (!o) return;
    const text = buildLineClaimText(o);
    if (!text || text === "即時 我接") return;
    const ok = await copyText(text);
    if (ok) toast("已複製「" + shortForToast(text, 30) + "」，開啟 LINE 選群組中...");
    else toast("開啟 LINE 選群組中...");
    setTimeout(() => openLine(text), 180);
  }

  document.addEventListener("click", (e) => {
    const tb = e.target.closest("#driverTabs button[data-dtab]");
    if (tb) { setTab(tb.dataset.dtab, true); window.scrollTo({ top: 0 }); return; }
    const vb = e.target.closest("#dlViewSeg button[data-view]");
    if (vb) { setView(vb.dataset.view); return; }
    if (e.target.closest("#dlMapFitBtn")) { if (st.selectedKey) clearSelection(true); else fitAllMarkers(true); return; }
    if (e.target.closest("#dlLocBtn")) { startLocate(true); return; }
    if (e.target.closest("#dlLocStart")) { startLocate(false); return; }
    const sb = e.target.closest(".dl-sortseg button[data-sort]");
    if (sb) { st.sort = sb.dataset.sort === "latest" ? "latest" : "near"; renderList(); $("dlListPane").scrollTo({ top: 0 }); return; }
    const cb = e.target.closest(".dl-claim");
    if (cb) { claim(cb); return; }
    const chip = e.target.closest(".dl-chip[data-f]");
    if (chip) { st.filter = chip.dataset.f; render(true); return; }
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

  // 預覽測試用：讀取目前排序（不含司機座標）
  window.__dlClaimText = buildLineClaimText;  // 測試用
  window.__dlSplitDebug = () => ({
    located: !!loc.pos, status: loc.status, sort: st.sort, selectedKey: st.selectedKey,
    cards: [...document.querySelectorAll("#dlList .dl-card[data-pick]")].map(c => ({
      key: c.dataset.key, sel: c.classList.contains("sel"),
      dist: (c.querySelector(".dl-dist") || {}).textContent || "",
      pick: (c.querySelector(".dl-pick") || {}).textContent || "",
    })),
  });
})();
