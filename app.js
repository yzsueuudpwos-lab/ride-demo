/* 司機端示範：全部是假資料，沒有後端。距離用 haversine 在手機上直接算。 */
(function () {
  "use strict";

  // 司機位置：台北市中山區 長春路 × 松江路 附近
  const DRIVER = { lat: 25.05230, lng: 121.53330, label: "長春路・松江路口" };

  // 4 位假乘客（座標為大約位置）
  const RIDERS = [
    { id: "r1", name: "乘客 A・林小姐", short: "林", color: "#ffb084",
      pickup: "行天宮站 2 號出口（松江路）", dest: "台北車站（忠孝西路）",
      lat: 25.05990, lng: 121.53320, destLat: 25.04780, destLng: 121.51700, dx: 22, dy: 0 },
    { id: "r2", name: "乘客 B・陳先生", short: "陳", color: "#b8a4ed",
      pickup: "松江南京站 5 號出口（南京東路二段）", dest: "台北 101（市府路）",
      lat: 25.04780, lng: 121.53310, destLat: 25.03390, destLng: 121.56450, dx: 0, dy: 0, below: true },
    { id: "r3", name: "乘客 C・張小姐", short: "張", color: "#e8b94a",
      pickup: "雙連站 1 號出口（民生西路）", dest: "松山機場 第一航廈",
      lat: 25.05760, lng: 121.52070, destLat: 25.06360, destLng: 121.55190, dx: -34, dy: 0 },
    { id: "r4", name: "乘客 D・黃先生", short: "黃", color: "#a4d4c5",
      pickup: "南京復興站 3 號出口（復興北路）", dest: "西門町（成都路）",
      lat: 25.04740, lng: 121.54400, destLat: 25.04210, destLng: 121.50740, dx: 58, dy: 0 }
  ];

  const SPEED_KMH = 25;          // 市區平均速度，用來估「約 X 分鐘」
  const ROAD_FACTOR = 1.3;       // 直線距離換算成道路距離的粗略倍數
  const COLORS = {};

  function haversineKm(a, b) {
    const R = 6371, toRad = d => d * Math.PI / 180;
    const dLat = toRad(b.lat - a.lat), dLng = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }
  // 台北小黃參考：起跳 85 元（1.25 公里），之後每 200 公尺 5 元；只是示範估算
  function fareEstimate(tripKm) {
    const road = tripKm * ROAD_FACTOR;
    const extra = Math.max(0, road - 1.25);
    return Math.round((85 + extra / 0.2 * 5) / 5) * 5;
  }
  const fmtKm = km => km.toFixed(1) + " 公里";
  const etaMin = km => Math.max(1, Math.round(km * ROAD_FACTOR / SPEED_KMH * 60));

  RIDERS.forEach(r => {
    r.km = haversineKm(DRIVER, r);
    r.eta = etaMin(r.km);
    r.tripKm = haversineKm(r, { lat: r.destLat, lng: r.destLng });
    r.fare = fareEstimate(r.tripKm);
  });
  const SORTED = [...RIDERS].sort((a, b) => a.km - b.km);
  SORTED.forEach((r, i) => { r.rank = i + 1; });

  const $ = id => document.getElementById(id);
  const map = MapAdapter.create();
  map.createMap("map", { center: [DRIVER.lat, DRIVER.lng], zoom: 15 });

  let selectedId = null;
  let acceptedId = null;

  const carSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 11l1.6-4.2A2 2 0 0 1 8.5 5.5h7a2 2 0 0 1 1.9 1.3L19 11h.5a1.5 1.5 0 0 1 1.5 1.5V17a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-.5H6V17a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4.5A1.5 1.5 0 0 1 4.5 11H5zm2.2 0h9.6l-1.1-3H8.3l-1.1 3zM6.5 15a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4zm11 0a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4z"/></svg>';

  function pinHtml(r, state) {
    const cls = ["pin"];
    if (state !== "gone") cls.push("enter");
    if (r.below) cls.push("below");
    if (r.rank === 1) cls.push("nearest");
    if (state === "selected") cls.push("selected");
    if (state === "claimed") cls.push("claimed");
    if (state === "gone") cls.push("gone");
    const label = state === "claimed"
      ? '<span class="bubble"><span class="rank" style="background:#fff">✓</span>已接單</span>'
      : '<span class="bubble"><span class="rank" style="background:' + r.color + '">' + r.rank + '</span>' + fmtKm(r.km) + '<small>約 ' + r.eta + ' 分鐘</small></span>';
    return '<div class="' + cls.join(" ") + '" data-id="' + r.id + '" style="--dx:' + (r.dx||0) + 'px;--dy:' + (r.dy||0) + 'px">' + label + '<span class="stem"></span><span class="head"></span></div>';
  }

  function drawAll() {
    RIDERS.forEach(r => map.removeMarker(r.id));
    map.removeMarker("driver");
    map.addHtmlMarker("driver", [DRIVER.lat, DRIVER.lng],
      '<div class="driver"><span class="pulse"></span><span class="car">' + carSvg + '</span><span class="me">你在這裡</span></div>',
      { size: [48, 48], anchor: [24, 24], zIndex: 1000 });
    RIDERS.forEach(r => {
      map.addHtmlMarker(r.id, [r.lat, r.lng], pinHtml(r), {
        size: [130, 52], anchor: [65, r.below ? 18 : 52], onClick: () => select(r.id)
      });
    });
  }

  function setPinState(r, state) {
    const el = map.getMarkerEl(r.id);
    if (el) el.innerHTML = pinHtml(r, state);
  }

  function renderList() {
    const ul = $("riderList");
    ul.innerHTML = "";
    SORTED.forEach((r, i) => {
      const li = document.createElement("li");
      li.style.setProperty("--i", i);
      li.innerHTML = '<button class="row" type="button" data-id="' + r.id + '">' +
        '<span class="avatar" style="background:' + r.color + '">' + r.rank + '</span>' +
        '<span class="row-main"><b>' + r.name + (r.rank === 1 ? '<span class="nearest-chip">最近</span>' : "") + '</b><small>上車：' + r.pickup + '</small></span>' +
        '<span class="row-dist"><b>' + fmtKm(r.km) + '</b><small>約 ' + r.eta + ' 分鐘</small></span></button>';
      li.querySelector("button").addEventListener("click", () => select(r.id));
      ul.appendChild(li);
    });
  }

  function showView(name) {
    ["viewList", "viewDetail", "viewAccepted"].forEach(v => { $(v).hidden = v !== name; });
    requestAnimationFrame(() => positionChrome());
  }

  function positionChrome() {
    const h = $("sheet").offsetHeight;
    const t = $("toast");
    t.style.top = "calc(64px + var(--safe-t))";
    const attr = document.querySelector(".leaflet-control-attribution");
    if (attr) attr.parentElement.style.bottom = h + "px";
  }

  function sheetPadding() {
    return { top: 110, bottom: $("sheet").offsetHeight + 70, left: 70, right: 70 };
  }

  function fitAll() {
    map.fitPoints([[DRIVER.lat, DRIVER.lng], ...RIDERS.map(r => [r.lat, r.lng])], sheetPadding());
  }

  function byId(id) { return RIDERS.find(r => r.id === id); }

  function select(id) {
    if (acceptedId) return;
    selectedId = id;
    const r = byId(id);
    RIDERS.forEach(x => setPinState(x, x.id === id ? "selected" : "normal"));
    document.querySelectorAll(".row").forEach(b => b.classList.toggle("selected", b.dataset.id === id));
    $("detailAvatar").textContent = r.rank;
    $("detailAvatar").style.background = r.color;
    $("detailName").innerHTML = r.name + (r.rank === 1 ? '<span class="nearest-chip">最近</span>' : "");
    $("detailMeta").textContent = "離你 " + fmtKm(r.km) + "・約 " + r.eta + " 分鐘到";
    $("detailFare").textContent = "NT$ " + r.fare;
    $("detailPickup").textContent = r.pickup;
    $("detailDest").textContent = r.dest;
    $("detailTrip").textContent = "行程約 " + fmtKm(r.tripKm * ROAD_FACTOR) + "・預估車資以台北小黃計費方式粗估";
    showView("viewDetail");
    map.fitPoints([[DRIVER.lat, DRIVER.lng], [r.lat, r.lng]], sheetPadding());
  }

  function backToList() {
    if (acceptedId) return;
    selectedId = null;
    RIDERS.forEach(x => setPinState(x, "normal"));
    document.querySelectorAll(".row").forEach(b => b.classList.remove("selected"));
    showView("viewList");
    fitAll();
  }

  function accept() {
    if (!selectedId) return;
    acceptedId = selectedId;
    const r = byId(acceptedId);
    RIDERS.forEach(x => { if (x.id === acceptedId) setPinState(x, "claimed"); else map.removeMarker(x.id); });
    map.drawLine([[DRIVER.lat, DRIVER.lng], [r.lat, r.lng]]);
    $("accAvatar").textContent = r.short;
    $("accAvatar").style.background = r.color;
    $("accName").textContent = r.name;
    $("accMeta").textContent = "離你 " + fmtKm(r.km) + "・約 " + r.eta + " 分鐘到・預估車資 NT$ " + r.fare;
    $("accPickup").textContent = r.pickup;
    $("accDest").textContent = r.dest;
    $("navBtn").href = "https://www.google.com/maps/dir/?api=1&destination=" + r.lat + "," + r.lng + "&travelmode=driving";
    $("statusPill").hidden = true;
    $("resetTop").hidden = false;
    $("nearbyCount").textContent = "4";
    showView("viewAccepted");
    map.fitPoints([[DRIVER.lat, DRIVER.lng], [r.lat, r.lng]], sheetPadding());
    toast("已接下 " + r.short + " 的單");
    if (navigator.vibrate) { try { navigator.vibrate([10, 60, 16]); } catch (e) {} }
  }

  function reset() {
    acceptedId = null;
    selectedId = null;
    map.clearLine();
    drawAll();
    $("statusPill").hidden = false;
    $("resetTop").hidden = true;
    renderList();
    showView("viewList");
    fitAll();
  }

  let toastTimer = null;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2000);
  }

  // 跟手波紋
  document.addEventListener("pointerdown", e => {
    const btn = e.target.closest(".cta, .secondary, .row");
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const s = document.createElement("span");
    const size = Math.max(rect.width, rect.height);
    s.className = "ripple";
    s.style.width = s.style.height = size + "px";
    s.style.left = (e.clientX - rect.left - size / 2) + "px";
    s.style.top = (e.clientY - rect.top - size / 2) + "px";
    if (btn.classList.contains("row") || btn.classList.contains("secondary")) s.style.background = "rgba(10,10,10,.08)";
    if (getComputedStyle(btn).position === "static") btn.style.position = "relative";
    btn.style.overflow = "hidden";
    btn.appendChild(s);
    setTimeout(() => s.remove(), 520);
  });

  $("backBtn").addEventListener("click", backToList);
  $("acceptBtn").addEventListener("click", accept);
  $("resetBtn").addEventListener("click", reset);
  $("resetTop").addEventListener("click", reset);
  window.addEventListener("resize", () => { map.invalidate(); positionChrome(); });

  // 點地圖空白處回到列表
  map.createMap; // noop
  document.getElementById("map").addEventListener("click", e => {
    if (e.target.closest(".pin") || e.target.closest(".driver")) return;
    if (selectedId && !acceptedId) backToList();
  });

  drawAll();
  renderList();
  showView("viewList");
  setTimeout(fitAll, 50);

  // 方便測試
  window.__rideDemo = { select, accept, reset, riders: SORTED.map(r => ({ id: r.id, km: +r.km.toFixed(2), eta: r.eta, fare: r.fare })) };
})();
