/*
 * 多車隊即時叫車派單系統 v1.0 — 主程式
 * 三合一單頁 PWA：平台總管後台 / 車隊群主派單頁 / 司機地圖接單頁
 * 含「看招牌停車」自動查門口商家招牌、LINE 訊息一鍵拆欄位、原子防重複搶單鎖單
 */
(function () {
  "use strict";

  const store = SyncStore.create();
  const DRIVER_STORAGE_KEY = "multifleet_driver_profile_v1";

  const state = {
    role: "admin",           // "admin" | "dispatch" | "driver"
    fleetId: "paoge",
    dispatchFilter: "all",
    fleets: [],
    allOrders: [],
    fleetOrders: [],
    driver: loadDriverProfile(),
    soundOn: true,
    knownPendingIds: new Set(),
    autoSignLookedUp: new Set(),
    pickupDebounceTimer: null,
    map: null,
    mapReady: false,
    parsedCoords: { pickupLat: null, pickupLng: null, destLat: null, destLng: null }
  };

  function loadDriverProfile() {
    try {
      const raw = localStorage.getItem(DRIVER_STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return { id: "drv-wang", name: "王大哥", plate: "TDA-8866" };
  }

  function saveDriverProfile(p) {
    state.driver = p;
    try { localStorage.setItem(DRIVER_STORAGE_KEY, JSON.stringify(p)); } catch (_) {}
  }

  // ===== 輔助工具 =====
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function vibrate(pattern) {
    try {
      if (navigator && typeof navigator.vibrate === "function") navigator.vibrate(pattern);
    } catch (_) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function playChime(type) {
    if (!state.soundOn) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const freqs = type === "claim" ? [523.25, 659.25, 783.99] : [880, 1174.66];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, now + idx * 0.09);
        gain.gain.setValueAtTime(0.001, now + idx * 0.09);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.09 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.09 + 0.18);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.09);
        osc.stop(now + idx * 0.09 + 0.2);
      });
    } catch (_) {}
  }

  function haversineKm(a, b) {
    const R = 6371;
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(s));
  }

  function formatTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }

  function buildRoleUrl(role, fleetId) {
    const url = new URL(window.location.href);
    url.searchParams.set("role", role);
    if (fleetId && role !== "admin") url.searchParams.set("fleet", fleetId);
    else url.searchParams.delete("fleet");
    return url.toString();
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast("已複製" + (label || "連結"));
      vibrate([10, 40, 14]);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      showToast("已複製" + (label || "連結"));
    }
  }

  function animateCount(el, target) {
    const start = parseInt(el.textContent, 10) || 0;
    if (start === target) { el.textContent = String(target); return; }
    const duration = 260;
    const t0 = performance.now();
    function tick(now) {
      const p = Math.min(1, (now - t0) / duration);
      const val = Math.round(start + (target - start) * (1 - Math.pow(1 - p, 3)));
      el.textContent = String(val);
      if (p < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function googleNavUrl(lat, lng, label) {
    if (typeof lat === "number" && typeof lng === "number") {
      return "https://www.google.com/maps/dir/?api=1&destination=" + lat.toFixed(6) + "," + lng.toFixed(6);
    }
    return "https://www.google.com/maps/dir/?api=1&destination=" + encodeURIComponent(label || "");
  }

  function streetViewUrl(lat, lng) {
    return "https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=" + lat.toFixed(6) + "," + lng.toFixed(6);
  }

  // ===== 路由與狀態切換 =====
  function readUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const r = params.get("role");
    const f = params.get("fleet");
    if (r === "admin" || r === "dispatch" || r === "driver") state.role = r;
    else state.role = "admin";
    if (f) state.fleetId = f;
  }

  function setRole(role, fleetId, pushUrl = true) {
    state.role = role;
    if (fleetId) state.fleetId = fleetId;
    if (pushUrl) {
      const nextUrl = buildRoleUrl(state.role, state.fleetId);
      window.history.replaceState({}, "", nextUrl);
    }
    updateVisibleView();
    refreshData("route");
  }

  function updateVisibleView() {
    ["admin", "dispatch", "driver"].forEach(r => {
      const cap = r.charAt(0).toUpperCase() + r.slice(1);
      const tab = $("tab" + cap);
      const view = $("view" + cap);
      if (tab) tab.classList.toggle("active", state.role === r);
      if (view) view.hidden = state.role !== r;
    });
    $("siteFooter").hidden = state.role === "driver";
    if (state.role === "driver") {
      ensureDriverMap();
      if (state.map) state.map.invalidate();
    }
  }

  function getCurrentFleet() {
    return state.fleets.find(f => f.id === state.fleetId) || state.fleets[0] || null;
  }

  // ===== 資料刷新 =====
  async function refreshData(reason) {
    state.fleets = await store.getFleets();
    if (!state.fleets.some(f => f.id === state.fleetId) && state.fleets.length) {
      state.fleetId = state.fleets[0].id;
    }

    if (state.role === "admin") {
      state.allOrders = await store.getAllOrders();
      renderAdmin();
    } else if (state.role === "dispatch") {
      // 嚴格只讀本車隊訂單
      state.fleetOrders = await store.getOrdersByFleet(state.fleetId);
      renderDispatch();
    } else if (state.role === "driver") {
      // 嚴格只讀本車隊訂單
      state.fleetOrders = await store.getOrdersByFleet(state.fleetId);
      checkNewPendingNotification(reason);
      renderDriver();
    }
  }

  function checkNewPendingNotification(reason) {
    const currentPending = state.fleetOrders.filter(o => o.status === "pending");
    if (reason && reason.startsWith("order:created:")) {
      const newlyArrived = currentPending.filter(o => !state.knownPendingIds.has(o.id));
      if (newlyArrived.length > 0) {
        playChime("new");
        vibrate([30, 60, 30]);
        const top = newlyArrived[0];
        showToast("🔔 本群新單：" + (top.storefrontSign || top.pickup) + " → " + top.dest);
      }
    }
    state.knownPendingIds = new Set(currentPending.map(o => o.id));
  }

  // ===== 渲染 1：平台總管後台 =====
  function renderAdmin() {
    const orders = state.allOrders;
    const pendingCount = orders.filter(o => o.status === "pending").length;
    const activeCount = orders.filter(o => ["assigned", "arrived", "onboard"].includes(o.status)).length;

    animateCount($("kpiFleets"), state.fleets.length);
    animateCount($("kpiTotalOrders"), orders.length);
    animateCount($("kpiPendingOrders"), pendingCount);
    animateCount($("kpiActiveOrders"), activeCount);

    const grid = $("fleetGrid");
    if (!state.fleets.length) {
      grid.innerHTML = '<div class="empty-state">尚未建立任何車隊，請點右上角「＋ 新增車隊房間」</div>';
      return;
    }

    grid.innerHTML = state.fleets.map(f => {
      const fo = orders.filter(o => o.fleetId === f.id);
      const fPending = fo.filter(o => o.status === "pending").length;
      const fActive = fo.filter(o => ["assigned", "arrived", "onboard"].includes(o.status)).length;
      const dispatchUrl = buildRoleUrl("dispatch", f.id);
      const driverUrl = buildRoleUrl("driver", f.id);

      return `
        <article class="fleet-card" data-fleet-card="${escapeHtml(f.id)}">
          <div class="fleet-card-head">
            <div>
              <h2 class="fleet-title">${escapeHtml(f.name)}</h2>
              <div class="fleet-meta">📍 ${escapeHtml(f.city)} ・ 群主：${escapeHtml(f.contact)}${f.phone ? "（" + escapeHtml(f.phone) + "）" : ""}</div>
            </div>
            <span class="code-badge">ID: ${escapeHtml(f.id)}</span>
          </div>

          <div class="fleet-stats">
            <div class="fleet-stat-box"><small>今日總單</small><b>${fo.length}</b></div>
            <div class="fleet-stat-box"><small>待搶單</small><b style="color:var(--amber-bright);">${fPending}</b></div>
            <div class="fleet-stat-box"><small>進行中</small><b style="color:#34d399;">${fActive}</b></div>
          </div>

          <div class="link-box">
            <div class="link-box-top">
              <span>📋 群主派單專屬連結</span>
              <div class="link-btns">
                <button type="button" class="btn btn-ghost btn-sm" data-open-role="dispatch" data-fleet="${escapeHtml(f.id)}">開啟</button>
                <button type="button" class="btn btn-sky btn-sm" data-copy-url="${escapeHtml(dispatchUrl)}" data-copy-label="群主派單連結">複製</button>
              </div>
            </div>
            <div class="link-url">${escapeHtml(dispatchUrl)}</div>
          </div>

          <div class="link-box">
            <div class="link-box-top">
              <span>🚕 司機接單專屬連結（只看本群單）</span>
              <div class="link-btns">
                <button type="button" class="btn btn-primary btn-sm" data-open-role="driver" data-fleet="${escapeHtml(f.id)}">開啟</button>
                <button type="button" class="btn btn-sky btn-sm" data-copy-url="${escapeHtml(driverUrl)}" data-copy-label="司機接單連結">複製</button>
              </div>
            </div>
            <div class="link-url">${escapeHtml(driverUrl)}</div>
          </div>
        </article>
      `;
    }).join("");
  }

  // ===== 渲染 2：車隊群主派單頁 =====
  function renderDispatch() {
    const fleet = getCurrentFleet();
    if (!fleet) return;

    $("dispatchFleetTitle").textContent = fleet.name;
    $("dispatchFleetCode").textContent = "車隊代碼：" + fleet.id;

    // 車隊切換下拉選單
    const sel = $("dispatchFleetSelect");
    sel.innerHTML = state.fleets.map(f =>
      `<option value="${escapeHtml(f.id)}" ${f.id === fleet.id ? "selected" : ""}>${escapeHtml(f.name)}（${escapeHtml(f.city)}）</option>`
    ).join("");

    // 依城市動態顯示台灣常用地標快捷鈕
    const cityLandmarks = SyncStore.LANDMARKS.filter(l => l.city === fleet.city).slice(0, 5);
    const fallbackLandmarks = cityLandmarks.length ? cityLandmarks : SyncStore.LANDMARKS.slice(0, 5);
    $("pickupChips").innerHTML = fallbackLandmarks.map(l =>
      `<button type="button" class="chip" data-fill-pickup="${escapeHtml(l.name)}" data-fill-sign="${escapeHtml(l.defaultSign || "")}">${escapeHtml(l.name)}</button>`
    ).join("");
    const destChoices = fleet.city === "高雄市"
      ? ["高雄國際機場", "高鐵左營站", "義享天地", "夢時代購物中心"]
      : ["桃園機場 第二航廈", "松山機場 第一航廈", "台北車站", "台北 101"];
    $("destChips").innerHTML = destChoices.map(n =>
      `<button type="button" class="chip" data-fill-dest="${escapeHtml(n)}">${escapeHtml(n)}</button>`
    ).join("");

    // 狀態篩選統計
    const orders = state.fleetOrders;
    // 司機端拿到沒有招牌的單，全自動背景補查並即時顯示
    orders.forEach(o => {
      if (!o.storefrontSign && o.pickup && !state.autoSignLookedUp.has(o.id) && ["pending", "assigned", "arrived", "onboard"].includes(o.status)) {
        state.autoSignLookedUp.add(o.id);
        SyncStore.lookupStorefrontSign(o.pickup, o.pickupLat, o.pickupLng, fleet.city).then(res => {
          if (res && res.sign) {
            store.patchOrderSign(o.id, fleet.id, res.sign, res.lat, res.lng);
          }
        });
      }
    });
    const counts = {
      all: orders.length,
      pending: orders.filter(o => o.status === "pending").length,
      assigned: orders.filter(o => o.status === "assigned" || o.status === "arrived").length,
      onboard: orders.filter(o => o.status === "onboard").length,
      completed: orders.filter(o => o.status === "completed").length
    };
    $("dispatchOrderCount").textContent = orders.length + " 筆";

    document.querySelectorAll("#dispatchFilterTabs .filter-tab").forEach(btn => {
      const k = btn.dataset.filter;
      const base = { all: "全部", pending: "待搶單", assigned: "已接單", onboard: "載客中", completed: "已完成" }[k];
      btn.textContent = base + " (" + (counts[k] || 0) + ")";
      btn.classList.toggle("active", state.dispatchFilter === k);
    });

    const filtered = orders.filter(o => {
      if (state.dispatchFilter === "all") return true;
      if (state.dispatchFilter === "assigned") return o.status === "assigned" || o.status === "arrived";
      return o.status === state.dispatchFilter;
    });

    const listEl = $("dispatchOrderList");
    if (!filtered.length) {
      listEl.innerHTML = '<div class="empty-state">目前這個分類沒有訂單</div>';
      return;
    }

    listEl.innerHTML = filtered.map(o => {
      const meta = SyncStore.STATUS_META[o.status] || SyncStore.STATUS_META.pending;
      const canRelease = o.status === "assigned" || o.status === "arrived";
      const canCancel = o.status === "pending" || o.status === "assigned";
      return `
        <article class="order-card ${escapeHtml(o.status)}" data-order-id="${escapeHtml(o.id)}">
          <div class="order-top">
            <div style="display:flex; align-items:center; gap:8px;">
              <span class="status-badge ${meta.color}">
                ${o.status === "pending" ? '<span class="beacon-dot"></span>' : ""}
                ${meta.label}
              </span>
              <span style="font-size:12px; color:var(--text-muted);">${formatTime(o.createdAt)}</span>
            </div>
            <span class="fare-tag">${o.fare ? "NT$ " + o.fare : "跳錶／面議"}</span>
          </div>

          ${o.storefrontSign ? `
            <div class="sign-callout sign-callout-sm">
              <span class="sign-label">🏪 看招牌停車</span>
              <span class="sign-text">${escapeHtml(o.storefrontSign)}</span>
            </div>
          ` : ""}

          <div class="route-block">
            <div class="route-row"><span class="route-dot pickup"></span><span>${escapeHtml(o.pickup)}</span></div>
            <div class="route-row"><span class="route-dot dest"></span><span>${escapeHtml(o.dest)}</span></div>
          </div>

          <div class="order-meta">
            <span>👤 ${escapeHtml(o.passengerName)}${o.passengerPhone ? " ・ " + escapeHtml(o.passengerPhone) : ""}</span>
            <span>🚘 ${escapeHtml(o.vehicleType)}</span>
            ${o.driverName ? `<span style="color:#6ee7b7; font-weight:700;">🚕 接單司機：${escapeHtml(o.driverName)}（${escapeHtml(o.driverPlate || "")}）</span>` : ""}
          </div>

          ${o.note ? `<div class="order-note">📝 ${escapeHtml(o.note)}</div>` : ""}

          ${(canRelease || canCancel) ? `
            <div class="order-actions">
              ${canRelease ? `<button type="button" class="btn btn-sky btn-sm" data-release-order="${escapeHtml(o.id)}">↺ 釋出重派</button>` : ""}
              ${canCancel ? `<button type="button" class="btn btn-danger btn-sm" data-cancel-order="${escapeHtml(o.id)}">取消訂單</button>` : ""}
            </div>
          ` : ""}
        </article>
      `;
    }).join("");
  }

  // ===== 門口招牌自動查詢 =====
  async function runStorefrontLookup(silent) {
    const pickup = $("fPickup").value.trim();
    const fleet = getCurrentFleet();
    if (!pickup) {
      if (!silent) showToast("請先輸入上車地點再查門口招牌");
      return;
    }
    const statusEl = $("signStatus");
    const candEl = $("signCandidates");
    const btn = $("btnLookupSign");
    statusEl.textContent = "🔍 正在查詢該地址門口 45 公尺內顯眼店家招牌…";
    btn.disabled = true;

    const res = await SyncStore.lookupStorefrontSign(
      pickup,
      state.parsedCoords.pickupLat,
      state.parsedCoords.pickupLng,
      fleet ? fleet.city : "台北市"
    );

    btn.disabled = false;
    if (typeof res.lat === "number" && typeof res.lng === "number") {
      state.parsedCoords.pickupLat = res.lat;
      state.parsedCoords.pickupLng = res.lng;
    }

    if (res.sign) {
      $("fSign").value = res.sign;
      $("fSign").classList.add("parsed-flash");
      setTimeout(() => $("fSign").classList.remove("parsed-flash"), 1400);
      statusEl.textContent = "✅ 已找到門口招牌（可點下方候選或手動微調）";
      candEl.innerHTML = (res.candidates || []).map(c =>
        `<button type="button" class="chip" data-pick-sign="${escapeHtml(c)}">🏪 ${escapeHtml(c)}</button>`
      ).join("");
    } else {
      statusEl.textContent = "ℹ️ 附近暫無公開店家資料，可直接手動輸入顯眼招牌（如 7-11、全家）";
      candEl.innerHTML = "";
    }
  }

  // ===== 渲染 3：司機地圖接單頁 =====
  function ensureDriverMap() {
    if (state.mapReady) return;
    const fleet = getCurrentFleet();
    const center = fleet ? fleet.driverCenter : { lat: 25.0523, lng: 121.5333 };
    state.map = MapAdapter.create();
    state.map.createMap($("driverMap"), { center: [center.lat, center.lng], zoom: 14 });
    state.mapReady = true;
  }

  function renderDriver() {
    const fleet = getCurrentFleet();
    if (!fleet) return;
    ensureDriverMap();

    const driverPos = fleet.driverCenter || { lat: 25.0523, lng: 121.5333, label: fleet.city };
    $("driverFleetBadge").textContent = fleet.name;
    $("driverProfileName").textContent = state.driver.name + "・" + state.driver.plate;
    $("driverLocationLabel").textContent = "目前位置：" + driverPos.label + "（" + fleet.id + "）";

    const dSel = $("driverFleetSelect");
    dSel.innerHTML = state.fleets.map(f =>
      `<option value="${escapeHtml(f.id)}" ${f.id === fleet.id ? "selected" : ""}>${escapeHtml(f.name)}</option>`
    ).join("");

    const orders = state.fleetOrders;
    const activeOrder = orders.find(o =>
      o.driverId === state.driver.id && ["assigned", "arrived", "onboard"].includes(o.status)
    );
    const pendingOrders = orders
      .filter(o => o.status === "pending")
      .map(o => {
        const km = haversineKm(driverPos, { lat: o.pickupLat, lng: o.pickupLng }) * 1.25;
        const mins = Math.max(2, Math.round((km / 24) * 60));
        return Object.assign({}, o, { distKm: km, etaMin: mins });
      })
      .sort((a, b) => a.distKm - b.distKm);

    $("driverPendingBadge").textContent = String(pendingOrders.length);

    // 繪製地圖標記（嚴格只畫本車隊）
    state.map.clearAllMarkers();
    state.map.clearLine();
    state.map.addHtmlMarker("driver-me", [driverPos.lat, driverPos.lng], '<div class="pin-driver">我</div>', { zIndex: 500 });

    const fitPts = [[driverPos.lat, driverPos.lng]];

    if (activeOrder) {
      const signText = activeOrder.storefrontSign || activeOrder.pickup;
      state.map.addHtmlMarker(
        "active-pickup",
        [activeOrder.pickupLat, activeOrder.pickupLng],
        `<div class="pin-order active-pin">🏪 ${escapeHtml(signText.slice(0, 14))}</div>`,
        { zIndex: 450 }
      );
      state.map.addHtmlMarker(
        "active-dest",
        [activeOrder.destLat, activeOrder.destLng],
        `<div class="pin-order">🏁 ${escapeHtml(activeOrder.dest.slice(0, 12))}</div>`,
        { zIndex: 420 }
      );
      state.map.drawLine([
        [driverPos.lat, driverPos.lng],
        [activeOrder.pickupLat, activeOrder.pickupLng],
        [activeOrder.destLat, activeOrder.destLng]
      ]);
      fitPts.push([activeOrder.pickupLat, activeOrder.pickupLng], [activeOrder.destLat, activeOrder.destLng]);
    } else {
      pendingOrders.forEach(o => {
        const label = (o.storefrontSign || o.pickup).slice(0, 13);
        state.map.addHtmlMarker(
          "ord-" + o.id,
          [o.pickupLat, o.pickupLng],
          `<div class="pin-order">🏪 ${escapeHtml(label)} ${o.fare ? "$" + o.fare : ""}</div>`,
          {
            zIndex: 300,
            onClick: () => {
              const card = document.querySelector(`[data-driver-order="${o.id}"]`);
              if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
            }
          }
        );
        fitPts.push([o.pickupLat, o.pickupLng]);
      });
    }
    state.map.fitPoints(fitPts, { top: 80, bottom: 50, left: 50, right: 50 });

    // 渲染進行中行程卡
    const activeSlot = $("activeTripSlot");
    if (activeOrder) {
      const stepNum = SyncStore.STATUS_META[activeOrder.status].step;
      const nextMap = {
        assigned: { next: "arrived", label: "📍 我已抵達上車點（門口）", cls: "btn-primary" },
        arrived:  { next: "onboard", label: "🚕 乘客已上車・開始載客", cls: "btn-emerald" },
        onboard:  { next: "completed", label: "✅ 抵達目的地・完成行程", cls: "btn-emerald" }
      };
      const action = nextMap[activeOrder.status];
      const navTarget = activeOrder.status === "onboard"
        ? { lat: activeOrder.destLat, lng: activeOrder.destLng, label: activeOrder.dest, title: "導航到目的地" }
        : { lat: activeOrder.pickupLat, lng: activeOrder.pickupLng, label: activeOrder.pickup, title: "導航到上車點" };

      activeSlot.innerHTML = `
        <section class="active-trip-card" id="activeTripCard" data-active-order-id="${escapeHtml(activeOrder.id)}">
          <div class="order-top">
            <span class="status-badge emerald">🔒 已鎖定本單・進行中</span>
            <span class="fare-tag">${activeOrder.fare ? "NT$ " + activeOrder.fare : "跳錶"}</span>
          </div>

          <div class="stepper">
            <div class="step-item ${stepNum === 1 ? "current" : stepNum > 1 ? "done" : ""}">1.前往上車</div>
            <div class="step-item ${stepNum === 2 ? "current" : stepNum > 2 ? "done" : ""}">2.已抵達</div>
            <div class="step-item ${stepNum === 3 ? "current" : stepNum > 3 ? "done" : ""}">3.載客中</div>
            <div class="step-item ${stepNum >= 4 ? "done" : ""}">4.完成</div>
          </div>

          <div class="sign-callout">
            <span class="sign-label">🏪 看招牌停車</span>
            <span class="sign-text">${escapeHtml(activeOrder.storefrontSign || activeOrder.pickup)}</span>
          </div>

          <div class="route-block">
            <div class="route-row"><span class="route-dot pickup"></span><span>上車：${escapeHtml(activeOrder.pickup)}</span></div>
            <div class="route-row"><span class="route-dot dest"></span><span>目的：${escapeHtml(activeOrder.dest)}</span></div>
          </div>

          <div class="order-meta">
            <span>👤 ${escapeHtml(activeOrder.passengerName)}</span>
            ${activeOrder.passengerPhone ? `<a href="tel:${escapeHtml(activeOrder.passengerPhone)}" style="color:#6ee7b7; font-weight:700;">📞 ${escapeHtml(activeOrder.passengerPhone)}</a>` : ""}
            <span>🚘 ${escapeHtml(activeOrder.vehicleType)}</span>
          </div>
          ${activeOrder.note ? `<div class="order-note">📝 ${escapeHtml(activeOrder.note)}</div>` : ""}

          <div class="order-actions">
            <a class="btn btn-sky btn-sm" href="${googleNavUrl(navTarget.lat, navTarget.lng, navTarget.label)}" target="_blank" rel="noopener">🧭 ${navTarget.title}</a>
            <a class="btn btn-ghost btn-sm" href="${streetViewUrl(activeOrder.pickupLat, activeOrder.pickupLng)}" target="_blank" rel="noopener">👀 街景看招牌</a>
          </div>

          ${action ? `
            <button type="button" class="btn ${action.cls} btn-lg" id="btnAdvanceTrip" data-advance-order="${escapeHtml(activeOrder.id)}" data-next-status="${action.next}">
              ${action.label}
            </button>
          ` : ""}
        </section>
      `;
    } else {
      activeSlot.innerHTML = "";
    }

    // 渲染本群待搶單列表
    const listEl = $("driverOrderList");
    if (!pendingOrders.length) {
      listEl.innerHTML = '<div class="empty-state">目前「' + escapeHtml(fleet.name) + '」暫無待搶新單<br><small>群主一派單，這裡會立刻跳出並響起提示音</small></div>';
      return;
    }

    listEl.innerHTML = pendingOrders.map(o => `
      <article class="order-card pending" data-driver-order="${escapeHtml(o.id)}">
        <div class="order-top">
          <span class="status-badge amber"><span class="beacon-dot"></span> 距你約 ${o.distKm.toFixed(1)} 公里・${o.etaMin} 分鐘</span>
          <span class="fare-tag">${o.fare ? "NT$ " + o.fare : "跳錶"}</span>
        </div>

        <div class="sign-callout">
          <span class="sign-label">🏪 看招牌停車</span>
          <span class="sign-text">${escapeHtml(o.storefrontSign || o.pickup)}</span>
        </div>

        <div class="route-block">
          <div class="route-row"><span class="route-dot pickup"></span><span>${escapeHtml(o.pickup)}</span></div>
          <div class="route-row"><span class="route-dot dest"></span><span>${escapeHtml(o.dest)}</span></div>
        </div>

        <div class="order-meta">
          <span>👤 ${escapeHtml(o.passengerName)}</span>
          <span>🚘 ${escapeHtml(o.vehicleType)}</span>
          <span>🕒 ${formatTime(o.createdAt)}</span>
        </div>
        ${o.note ? `<div class="order-note">📝 ${escapeHtml(o.note)}</div>` : ""}

        <div class="order-actions" style="margin-bottom:4px;">
          <a class="btn btn-sky btn-sm" href="${googleNavUrl(o.pickupLat, o.pickupLng, o.pickup)}" target="_blank" rel="noopener">🧭 Google 導航</a>
          <a class="btn btn-ghost btn-sm" href="${streetViewUrl(o.pickupLat, o.pickupLng)}" target="_blank" rel="noopener">👀 街景看招牌</a>
        </div>

        <button type="button" class="btn btn-primary btn-lg" data-claim-order="${escapeHtml(o.id)}" ${activeOrder ? "disabled" : ""}>
          ${activeOrder ? "請先完成目前行程再搶新單" : "⚡ 搶這單（立即鎖單）"}
        </button>
      </article>
    `).join("");
  }

  // ===== 事件綁定 =====
  function bindEvents() {
    // 頂部角色切換
    document.querySelectorAll(".role-tab").forEach(btn => {
      btn.addEventListener("click", () => setRole(btn.dataset.role, state.fleetId));
    });

    // Modal 開關
    document.querySelectorAll("[data-close-modal]").forEach(btn => {
      btn.addEventListener("click", () => { $(btn.dataset.closeModal).hidden = true; });
    });

    $("btnOpenNewFleet").addEventListener("click", () => {
      $("newFleetForm").reset();
      $("modalNewFleet").hidden = false;
      $("nfName").focus();
    });

    $("btnResetDemo").addEventListener("click", async () => {
      await store.resetDemoData();
      showToast("已重設為預設示範車隊與訂單");
    });

    $("btnSyncModal").addEventListener("click", () => {
      const cfg = store.getFirebaseConfig();
      $("fbConfigInput").value = cfg ? JSON.stringify(cfg, null, 2) : "";
      $("modalSync").hidden = false;
    });

    $("btnSaveFbConfig").addEventListener("click", () => {
      const raw = $("fbConfigInput").value.trim();
      if (!raw) {
        store.saveFirebaseConfig(null);
        $("modalSync").hidden = true;
        showToast("已切回本機多分頁即時同步模式");
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed.projectId) throw new Error("缺少 projectId");
        store.saveFirebaseConfig(parsed);
        $("modalSync").hidden = true;
        showToast("已儲存 Firebase 設定（專案：" + parsed.projectId + "）");
      } catch (e) {
        showToast("JSON 格式不正確：" + e.message);
      }
    });

    $("btnPwaHelp").addEventListener("click", () => { $("modalPwa").hidden = false; });

    // 建立新車隊
    $("newFleetForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("nfName").value.trim();
      if (!name) { showToast("請輸入車隊名稱"); return; }
      try {
        const fleet = await store.createFleet({
          id: $("nfCode").value.trim(),
          name,
          city: $("nfCity").value,
          contact: $("nfContact").value.trim(),
          phone: $("nfPhone").value.trim()
        });
        $("modalNewFleet").hidden = true;
        showToast("✅ 已建立車隊「" + fleet.name + "」（代碼：" + fleet.id + "）");
        vibrate([12, 50, 16]);
      } catch (err) {
        showToast("⚠️ " + err.message);
      }
    });

    // 總管車隊卡片按鈕代理
    $("fleetGrid").addEventListener("click", (e) => {
      const openBtn = e.target.closest("[data-open-role]");
      if (openBtn) {
        setRole(openBtn.dataset.openRole, openBtn.dataset.fleet);
        return;
      }
      const copyBtn = e.target.closest("[data-copy-url]");
      if (copyBtn) {
        copyText(copyBtn.dataset.copyUrl, copyBtn.dataset.copyLabel);
      }
    });

    // 群主頁：切換車隊、複製司機連結
    $("dispatchFleetSelect").addEventListener("change", (e) => {
      setRole("dispatch", e.target.value);
    });
    $("btnCopyDriverLink").addEventListener("click", () => {
      copyText(buildRoleUrl("driver", state.fleetId), "本群司機接單連結");
    });

    // 群主頁：LINE 一鍵帶入範例 & AI 拆欄位
    $("btnFillSampleLine").addEventListener("click", () => {
      const fleet = getCurrentFleet();
      if (fleet && fleet.city === "高雄市") {
        $("linePasteInput").value = "夢時代購物中心 到 高雄國際機場 現金450 吳先生 0933456789 兩件大行李 休旅車";
      } else {
        $("linePasteInput").value = "忠孝復興3號出口 到 桃園機場二航 現金1200 陳先生 0912345678 兩件大行李";
      }
      $("parseHint").textContent = "已帶入範例，按「AI 拆欄位」即可自動填表並查門口招牌！";
    });

    $("btnParseLine").addEventListener("click", async () => {
      const raw = $("linePasteInput").value.trim();
      if (!raw) { showToast("請先貼上客人的 LINE 叫車文字"); return; }
      const fleet = getCurrentFleet();
      const parsed = SyncStore.parseLineRideText(raw, fleet ? fleet.city : "台北市");
      if (!parsed) return;

      const setVal = (id, val) => {
        if (!val) return;
        const el = $(id);
        el.value = val;
        el.classList.add("parsed-flash");
        setTimeout(() => el.classList.remove("parsed-flash"), 1400);
      };
      setVal("fPickup", parsed.pickup);
      setVal("fDest", parsed.dest);
      setVal("fFare", parsed.fare);
      setVal("fName", parsed.passengerName);
      setVal("fPhone", parsed.passengerPhone);
      if (parsed.vehicleType) $("fVehicle").value = parsed.vehicleType;
      setVal("fNote", parsed.note);

      state.parsedCoords = {
        pickupLat: parsed.pickupLat || null,
        pickupLng: parsed.pickupLng || null,
        destLat: parsed.destLat || null,
        destLng: parsed.destLng || null
      };

      $("parseHint").textContent = "✅ 已自動拆出 " + parsed.matchedCount + " 個欄位！正在順便查門口招牌…";
      vibrate([10, 40, 14]);
      if (parsed.pickup) {
        await runStorefrontLookup(true);
      }
    });

    // 上車地點輸入停頓 600ms 自動在背景查門口招牌（零手動）
    $("fPickup").addEventListener("input", () => {
      clearTimeout(state.pickupDebounceTimer);
      const val = $("fPickup").value.trim();
      if (val.length < 3) return;
      state.pickupDebounceTimer = setTimeout(() => {
        runStorefrontLookup(true);
      }, 600);
    });

    // 查門口招牌按鈕（可選重查）& 候選點擊
    $("btnLookupSign").addEventListener("click", () => runStorefrontLookup(false));
    $("signCandidates").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-pick-sign]");
      if (chip) {
        $("fSign").value = chip.dataset.pickSign;
        showToast("已選用招牌：" + chip.dataset.pickSign);
      }
    });

    // 上車地標快捷鍵
    $("pickupChips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-fill-pickup]");
      if (chip) {
        $("fPickup").value = chip.dataset.fillPickup;
        if (chip.dataset.fillSign) {
          $("fSign").value = chip.dataset.fillSign;
          $("signStatus").textContent = "✅ 已自動帶入常用門口招牌";
        } else {
          runStorefrontLookup(true);
        }
      }
    });
    $("destChips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-fill-dest]");
      if (chip) $("fDest").value = chip.dataset.fillDest;
    });

    // 派單表單送出
    $("dispatchForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pickup = $("fPickup").value.trim();
      const dest = $("fDest").value.trim();
      if (!pickup || !dest) {
        showToast("請填寫上車地點與目的地");
        return;
      }
      const created = await store.createOrder(state.fleetId, {
        pickup,
        storefrontSign: $("fSign").value.trim(),
        dest,
        fare: $("fFare").value,
        vehicleType: $("fVehicle").value,
        passengerName: $("fName").value.trim(),
        passengerPhone: $("fPhone").value.trim(),
        note: $("fNote").value.trim(),
        rawLineText: $("linePasteInput").value.trim(),
        pickupLat: state.parsedCoords.pickupLat,
        pickupLng: state.parsedCoords.pickupLng,
        destLat: state.parsedCoords.destLat,
        destLng: state.parsedCoords.destLng
      });
      $("dispatchForm").reset();
      $("linePasteInput").value = "";
      $("signStatus").textContent = "";
      $("signCandidates").innerHTML = "";
      $("parseHint").textContent = "派單成功！本群司機端已即時同步跳單";
      state.parsedCoords = { pickupLat: null, pickupLng: null, destLat: null, destLng: null };
      showToast("🚀 已派單給本群司機！");
      if (created && !created.storefrontSign) {
        const curFleet = getCurrentFleet();
        SyncStore.lookupStorefrontSign(created.pickup, created.pickupLat, created.pickupLng, curFleet ? curFleet.city : "台北市").then(res => {
          if (res && res.sign) store.patchOrderSign(created.id, created.fleetId, res.sign, res.lat, res.lng);
        });
      }
      vibrate([12, 50, 16]);
    });

    // 群主看板篩選與訂單操作
    $("dispatchFilterTabs").addEventListener("click", (e) => {
      const tab = e.target.closest(".filter-tab");
      if (!tab) return;
      state.dispatchFilter = tab.dataset.filter;
      renderDispatch();
    });

    $("dispatchOrderList").addEventListener("click", async (e) => {
      const rel = e.target.closest("[data-release-order]");
      if (rel) {
        await store.updateOrderStatus(rel.dataset.releaseOrder, state.fleetId, "pending");
        showToast("↺ 已釋出重派，本群司機可重新搶單");
        return;
      }
      const can = e.target.closest("[data-cancel-order]");
      if (can) {
        await store.updateOrderStatus(can.dataset.cancelOrder, state.fleetId, "canceled");
        showToast("已取消該筆訂單");
      }
    });

    // 司機頁：車隊切換、音效開關、資料修改
    $("driverFleetSelect").addEventListener("change", (e) => {
      setRole("driver", e.target.value);
    });

    $("btnSoundToggle").addEventListener("click", () => {
      state.soundOn = !state.soundOn;
      $("btnSoundToggle").textContent = state.soundOn ? "🔔 提示音開" : "🔇 提示音關";
      if (state.soundOn) playChime("new");
    });

    $("btnEditDriver").addEventListener("click", () => {
      $("dpFleetId").value = state.fleetId;
      $("dpName").value = state.driver.name;
      $("dpPlate").value = state.driver.plate;
      $("modalDriverProfile").hidden = false;
    });

    $("driverProfileForm").addEventListener("submit", (e) => {
      e.preventDefault();
      const fId = $("dpFleetId").value.trim().toLowerCase();
      const name = $("dpName").value.trim();
      const plate = $("dpPlate").value.trim().toUpperCase();
      if (!fId || !name || !plate) { showToast("請填寫完整司機資料"); return; }
      if (!state.fleets.some(f => f.id === fId)) {
        showToast("找不到車隊代碼「" + fId + "」，請確認群主給的代碼");
        return;
      }
      saveDriverProfile({ id: "drv-" + plate.replace(/[^A-Z0-9]/g, ""), name, plate });
      $("modalDriverProfile").hidden = true;
      setRole("driver", fId);
      showToast("已切換為 " + name + "（" + plate + "）");
    });

    // 司機頁：搶單與推進行程狀態
    $("driverOrderList").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-claim-order]");
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      const res = await store.claimOrder(btn.dataset.claimOrder, state.fleetId, state.driver);
      if (res && res.ok) {
        playChime("claim");
        vibrate([15, 50, 20]);
        showToast("🎉 搶單成功！已為您鎖定本單");
      } else {
        vibrate([120]);
        showToast("⚠️ " + ((res && res.reason) || "搶單失敗"));
        btn.disabled = false;
      }
    });

    $("activeTripSlot").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-advance-order]");
      if (!btn) return;
      const next = btn.dataset.nextStatus;
      const res = await store.updateOrderStatus(btn.dataset.advanceOrder, state.fleetId, next);
      if (res && res.ok) {
        vibrate([12, 40, 16]);
        const msgMap = {
          arrived: "📍 已回報抵達上車點門口！",
          onboard: "🚕 乘客已上車，祝行車平安！",
          completed: "✅ 行程已完成！可以繼續搶本群新單"
        };
        showToast(msgMap[next] || "已更新行程狀態");
      }
    });
  }

  // ===== 啟動 =====
  async function boot() {
    readUrlParams();
    const info = await store.init();
    $("syncModeLabel").textContent = info.mode === "local" ? "即時同步中（本機多分頁）" : "雲端即時同步中";
    bindEvents();
    updateVisibleView();
    store.subscribe((ev) => refreshData(ev.reason));
    await refreshData("init");
  }

  boot();
})();
