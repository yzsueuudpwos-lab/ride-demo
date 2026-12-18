/*
 * 多車隊即時叫車派單系統 v2.0 — 主程式（Firebase Firestore 跨手機即時同步版）
 */
(function () {
  "use strict";

  const store = SyncStore.create();

  const state = {
    role: "admin",
    fleetId: "paoge",
    dispatchTab: "orders",
    dispatchFilter: "all",
    fleets: [],
    allOrders: [],
    fleetOrders: [],
    fleetDrivers: [],
    myDriverId: null,
    myDriverRecord: null,
    soundOn: true,
    knownPendingIds: new Set(),
    ackedCancelIds: new Set(),
    autoSignLookedUp: new Set(),
    pickupDebounceTimer: null,
    pendingReleaseOrderId: null,
    map: null,
    mapReady: false,
    parsedCoords: { pickupLat: null, pickupLng: null, destLat: null, destLng: null },
    unsubs: { fleets: null, orders: null, drivers: null, myDriver: null }
  };

  const $ = (id) => document.getElementById(id);

  function driverStorageKey(fleetId) {
    return "multifleet_driver_id_v2_" + fleetId;
  }

  function loadStoredDriverId(fleetId) {
    try { return localStorage.getItem(driverStorageKey(fleetId)) || null; } catch (_) { return null; }
  }

  function saveStoredDriverId(fleetId, driverId) {
    try {
      if (!driverId) localStorage.removeItem(driverStorageKey(fleetId));
      else localStorage.setItem(driverStorageKey(fleetId), driverId);
    } catch (_) {}
  }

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
    toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
  }

  function playChime(type) {
    if (!state.soundOn) return;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const freqs = type === "claim" ? [523.25, 659.25, 783.99]
        : type === "cancel" ? [440, 349.23, 293.66]
        : [880, 1174.66];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(f, now + idx * 0.1);
        gain.gain.setValueAtTime(0.001, now + idx * 0.1);
        gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.1 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.1 + 0.2);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.1);
        osc.stop(now + idx * 0.1 + 0.22);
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
    const duration = 240;
    const t0 = performance.now();
    function tick(now) {
      const p = Math.min(1, (now - t0) / duration);
      el.textContent = String(Math.round(start + (target - start) * (1 - Math.pow(1 - p, 3))));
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

  function getCurrentFleet() {
    return state.fleets.find(f => f.id === state.fleetId) || state.fleets[0] || null;
  }

  function clearSub(key) {
    if (state.unsubs[key]) {
      try { state.unsubs[key](); } catch (_) {}
      state.unsubs[key] = null;
    }
  }

  function clearRoleSubs() {
    clearSub("orders");
    clearSub("drivers");
    clearSub("myDriver");
  }

  // ===== 路由與訂閱切換 =====
  function readUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const r = params.get("role");
    const f = params.get("fleet");
    state.role = (r === "admin" || r === "dispatch" || r === "driver") ? r : "admin";
    if (f) state.fleetId = f;
  }

  function setRole(role, fleetId, pushUrl = true) {
    state.role = role;
    if (fleetId) state.fleetId = fleetId;
    if (pushUrl) {
      window.history.replaceState({}, "", buildRoleUrl(state.role, state.fleetId));
    }
    updateVisibleView();
    attachRoleSubscriptions();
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
  }

  async function attachRoleSubscriptions() {
    clearRoleSubs();
    state.fleetOrders = [];
    state.fleetDrivers = [];
    state.knownPendingIds = new Set();

    if (!state.fleets.length) return;
    if (!state.fleets.some(f => f.id === state.fleetId)) {
      state.fleetId = state.fleets[0].id;
    }

    if (state.role === "admin") {
      state.allOrders = await store.getAllOrdersForFleets(state.fleets.map(f => f.id));
      renderAdmin();
      return;
    }

    if (state.role === "dispatch") {
      state.unsubs.orders = store.subscribeFleetOrders(state.fleetId, (orders) => {
        state.fleetOrders = orders;
        renderDispatchOrders();
      });
      state.unsubs.drivers = store.subscribeFleetDrivers(state.fleetId, (drivers) => {
        state.fleetDrivers = drivers;
        renderDispatchDrivers();
      });
      renderDispatchHeader();
      return;
    }

    if (state.role === "driver") {
      state.myDriverId = loadStoredDriverId(state.fleetId);
      state.myDriverRecord = null;
      if (!state.myDriverId) {
        renderDriverGate();
        return;
      }
      state.unsubs.myDriver = store.subscribeDriverRecord(state.fleetId, state.myDriverId, (doc) => {
        const prevStatus = state.myDriverRecord ? state.myDriverRecord.status : null;
        state.myDriverRecord = doc;
        if (!doc) {
          saveStoredDriverId(state.fleetId, null);
          state.myDriverId = null;
          clearSub("orders");
          renderDriverGate();
          return;
        }
        if (doc.status === "approved") {
          if (prevStatus && prevStatus !== "approved") {
            playChime("claim");
            vibrate([20, 60, 20]);
            showToast("🎉 群主已核准！自動進入接單畫面");
          }
          $("driverGateScreen").hidden = true;
          $("driverWorkShell").hidden = false;
          ensureDriverMap();
          if (state.map) state.map.invalidate();
          if (!state.unsubs.orders) {
            state.unsubs.orders = store.subscribeFleetOrders(state.fleetId, (orders) => {
              const firstLoad = state.fleetOrders.length === 0 && state.knownPendingIds.size === 0;
              state.fleetOrders = orders;
              checkDriverNotifications(firstLoad);
              renderDriverWork();
            });
          } else {
            renderDriverWork();
          }
        } else {
          clearSub("orders");
          state.fleetOrders = [];
          if (prevStatus === "approved" && doc.status === "suspended") {
            playChime("cancel");
            showToast("🚫 您的接單權限已被群主停權");
          }
          renderDriverGate();
        }
      });
    }
  }

  function checkDriverNotifications(firstLoad) {
    const myId = state.myDriverRecord ? state.myDriverRecord.id : null;
    if (!myId) return;

    const cancelledForMe = state.fleetOrders.find(o =>
      o.status === "cancelled_by_customer" &&
      o.cancelNoticeForDriverId === myId &&
      !state.ackedCancelIds.has(o.id) &&
      (Date.now() - (o.cancelledAt || 0)) < 1000 * 60 * 15
    );
    if (cancelledForMe) {
      state.ackedCancelIds.add(cancelledForMe.id);
      playChime("cancel");
      vibrate([80, 60, 80]);
      $("cancelNoticeDetail").textContent =
        "訂單「" + (cancelledForMe.storefrontSign || cancelledForMe.pickup) + " → " + cancelledForMe.dest +
        (cancelledForMe.fare ? "（NT$ " + cancelledForMe.fare + "）" : "") +
        "」已由群主標記為客人取消，系統已自動為您解鎖回到待接單畫面。";
      $("modalCustomerCancelled").hidden = false;
    }

    const currentPending = state.fleetOrders.filter(o => o.status === "pending");
    if (!firstLoad) {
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
              <span>🚕 司機邀請與接單連結（只看本群單）</span>
              <div class="link-btns">
                <button type="button" class="btn btn-primary btn-sm" data-open-role="driver" data-fleet="${escapeHtml(f.id)}">開啟</button>
                <button type="button" class="btn btn-sky btn-sm" data-copy-url="${escapeHtml(driverUrl)}" data-copy-label="司機邀請連結">複製</button>
              </div>
            </div>
            <div class="link-url">${escapeHtml(driverUrl)}</div>
          </div>
        </article>
      `;
    }).join("");
  }

  // ===== 渲染 2：車隊群主派單頁 =====
  function renderDispatchHeader() {
    const fleet = getCurrentFleet();
    if (!fleet) return;

    $("dispatchFleetTitle").textContent = fleet.name;
    $("dispatchFleetCode").textContent = "車隊代碼：" + fleet.id;

    $("dispatchFleetSelect").innerHTML = state.fleets.map(f =>
      `<option value="${escapeHtml(f.id)}" ${f.id === fleet.id ? "selected" : ""}>${escapeHtml(f.name)}（${escapeHtml(f.city)}）</option>`
    ).join("");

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

    updateDispatchSubTabs();
  }

  function updateDispatchSubTabs() {
    $("subTabOrders").classList.toggle("active", state.dispatchTab === "orders");
    $("subTabDrivers").classList.toggle("active", state.dispatchTab === "drivers");
    $("dispatchPaneOrders").hidden = state.dispatchTab !== "orders";
    $("dispatchPaneDrivers").hidden = state.dispatchTab !== "drivers";
  }

  function renderDispatchOrders() {
    const orders = state.fleetOrders;

    const reassignedPending = orders.filter(o => o.status === "pending" && (o.reassignedCount || 0) > 0 && o.lastReleasedBy);
    const banner = $("reassignTopBanner");
    if (reassignedPending.length > 0) {
      const latest = reassignedPending[0];
      banner.hidden = false;
      banner.textContent = "⚠️ " + latest.lastReleasedBy + " 已放棄「" + (latest.storefrontSign || latest.pickup) + " → " + latest.dest + "」（原因：" + (latest.lastReleaseReason || "臨時有事") + "），系統已自動重新派單中！";
    } else {
      banner.hidden = true;
    }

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
      const canCustomerCancel = ["pending", "assigned", "arrived", "onboard"].includes(o.status);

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

          ${(o.reassignedCount > 0 && o.status === "pending" && o.lastReleasedBy) ? `
            <div class="reassign-alert">
              ⚠️ ${escapeHtml(o.lastReleasedBy)} 已放棄（${escapeHtml(o.lastReleaseReason || "臨時有事")}），系統自動重新派單中（第 ${o.reassignedCount} 次重派）
            </div>
          ` : ""}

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

          ${(canRelease || canCustomerCancel) ? `
            <div class="order-actions">
              ${canRelease ? `<button type="button" class="btn btn-sky btn-sm" data-release-order="${escapeHtml(o.id)}">↺ 釋出重派</button>` : ""}
              ${canCustomerCancel ? `<button type="button" class="btn btn-danger btn-sm" data-customer-cancel-order="${escapeHtml(o.id)}">✖ 客人取消</button>` : ""}
            </div>
          ` : ""}
        </article>
      `;
    }).join("");
  }

  function renderDispatchDrivers() {
    const drivers = state.fleetDrivers;
    const pendingCount = drivers.filter(d => d.status === "pending_approval").length;
    const badge = $("pendingDriverBadge");
    badge.textContent = String(pendingCount);
    badge.hidden = pendingCount === 0;
    $("driverRosterCount").textContent = drivers.length + " 位司機（待審 " + pendingCount + "）";

    const listEl = $("driverRosterList");
    if (!drivers.length) {
      listEl.innerHTML = '<div class="empty-state">目前還沒有司機申請加入，請複製邀請連結貼到你的 LINE 司機群組！</div>';
      return;
    }

    listEl.innerHTML = drivers.map(d => {
      const meta = SyncStore.DRIVER_STATUS_META[d.status] || SyncStore.DRIVER_STATUS_META.pending_approval;
      return `
        <article class="driver-card ${escapeHtml(d.status)}" data-driver-card="${escapeHtml(d.id)}">
          <div class="driver-card-top">
            <div>
              <div class="driver-card-name">${escapeHtml(d.name)}</div>
              <div class="driver-card-sub">🚘 車牌：<b>${escapeHtml(d.plate)}</b> ・ 📱 手機後四碼：<b>${escapeHtml(d.phoneLast4 || "----")}</b></div>
            </div>
            <span class="status-badge ${meta.color}">${meta.label}</span>
          </div>
          <div class="order-meta">
            <span>🕒 申請時間：${formatTime(d.createdAt)}</span>
            ${d.isDemo ? '<span>✨ 系統示範司機</span>' : ""}
          </div>
          <div class="order-actions">
            ${d.status === "pending_approval" ? `
              <button type="button" class="btn btn-emerald btn-sm" data-approve-driver="${escapeHtml(d.id)}">✅ 通過核准</button>
              <button type="button" class="btn btn-danger btn-sm" data-suspend-driver="${escapeHtml(d.id)}">🚫 停權</button>
            ` : d.status === "approved" ? `
              <button type="button" class="btn btn-danger btn-sm" data-suspend-driver="${escapeHtml(d.id)}">🚫 停權</button>
            ` : `
              <button type="button" class="btn btn-emerald btn-sm" data-approve-driver="${escapeHtml(d.id)}">✅ 恢復接單</button>
            `}
          </div>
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
    statusEl.textContent = "🔍 系統自動查詢門口 45 公尺內顯眼店家招牌…";
    btn.disabled = true;

    const res = await SyncStore.lookupStorefrontSign(
      pickup, state.parsedCoords.pickupLat, state.parsedCoords.pickupLng,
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
      setTimeout(() => $("fSign").classList.remove("parsed-flash"), 1200);
      statusEl.textContent = "✅ 已自動查出門口招牌";
      candEl.innerHTML = (res.candidates || []).map(c =>
        `<button type="button" class="chip" data-pick-sign="${escapeHtml(c)}">🏪 ${escapeHtml(c)}</button>`
      ).join("");
    } else {
      statusEl.textContent = "ℹ️ 附近暫無公開店家資料，可直接留空或手動輸入招牌";
      candEl.innerHTML = "";
    }
  }

  // ===== 渲染 3A：司機門禁畫面 =====
  function renderDriverGate() {
    const fleet = getCurrentFleet();
    $("driverGateScreen").hidden = false;
    $("driverWorkShell").hidden = true;
    $("gateFleetTitle").textContent = (fleet ? fleet.name : "車隊") + "・司機報到";
    $("gateFleetCode").textContent = "ID: " + state.fleetId;

    const rec = state.myDriverRecord;
    if (!rec) {
      $("gateFormBox").hidden = false;
      $("gatePendingBox").hidden = true;
      $("gateSuspendedBox").hidden = true;
      $("btnSwitchDriverAccount").hidden = true;
    } else if (rec.status === "pending_approval") {
      $("gateFormBox").hidden = true;
      $("gatePendingBox").hidden = false;
      $("gateSuspendedBox").hidden = true;
      $("gatePendingInfo").textContent = rec.name + " ・ " + rec.plate + " ・ 手機末四碼 " + rec.phoneLast4;
      $("btnSwitchDriverAccount").hidden = false;
    } else {
      $("gateFormBox").hidden = true;
      $("gatePendingBox").hidden = true;
      $("gateSuspendedBox").hidden = false;
      $("gateSuspendedInfo").textContent = rec.name + " ・ " + rec.plate + "（已停權）";
      $("btnSwitchDriverAccount").hidden = false;
    }
  }

  // ===== 渲染 3B：已核准司機工作台 =====
  function ensureDriverMap() {
    if (state.mapReady) return;
    const fleet = getCurrentFleet();
    const center = fleet ? fleet.driverCenter : { lat: 25.0523, lng: 121.5333 };
    state.map = MapAdapter.create();
    state.map.createMap($("driverMap"), { center: [center.lat, center.lng], zoom: 14 });
    state.mapReady = true;
  }

  function renderDriverWork() {
    const fleet = getCurrentFleet();
    const drv = state.myDriverRecord;
    if (!fleet || !drv || drv.status !== "approved") return;
    ensureDriverMap();

    const driverPos = fleet.driverCenter || { lat: 25.0523, lng: 121.5333, label: fleet.city };
    $("driverFleetBadge").textContent = fleet.name;
    $("driverProfileName").textContent = drv.name + "・" + drv.plate;
    $("driverLocationLabel").textContent = "目前位置：" + driverPos.label + "（已核准）";

    $("driverFleetSelect").innerHTML = state.fleets.map(f =>
      `<option value="${escapeHtml(f.id)}" ${f.id === fleet.id ? "selected" : ""}>${escapeHtml(f.name)}</option>`
    ).join("");

    const orders = state.fleetOrders;

    orders.forEach(o => {
      if (!o.storefrontSign && o.pickup && !state.autoSignLookedUp.has(o.id) && ["pending", "assigned", "arrived", "onboard"].includes(o.status)) {
        state.autoSignLookedUp.add(o.id);
        SyncStore.lookupStorefrontSign(o.pickup, o.pickupLat, o.pickupLng, fleet.city).then(res => {
          if (res && res.sign) store.patchOrderSign(o.id, fleet.id, res.sign, res.lat, res.lng);
        });
      }
    });

    const activeOrder = orders.find(o =>
      o.driverId === drv.id && ["assigned", "arrived", "onboard"].includes(o.status)
    );

    state.map.clearAllMarkers();
    state.map.clearLine();
    state.map.addHtmlMarker("driver-me", [driverPos.lat, driverPos.lng], '<div class="pin-driver">我</div>', { zIndex: 500 });
    const fitPts = [[driverPos.lat, driverPos.lng]];

    if (activeOrder) {
      $("driverStandbySlot").hidden = true;
      $("activeTripSlot").hidden = false;
      $("driverMapStatusText").innerHTML = '<b style="color:#6ee7b7;">🔒 進行中行程（已鎖定）</b>';

      const signText = activeOrder.storefrontSign || activeOrder.pickup;
      state.map.addHtmlMarker(
        "active-pickup", [activeOrder.pickupLat, activeOrder.pickupLng],
        `<div class="pin-order active-pin">🏪 ${escapeHtml(signText.slice(0, 14))}</div>`, { zIndex: 450 }
      );
      state.map.addHtmlMarker(
        "active-dest", [activeOrder.destLat, activeOrder.destLng],
        `<div class="pin-order">🏁 ${escapeHtml(activeOrder.dest.slice(0, 12))}</div>`, { zIndex: 420 }
      );
      state.map.drawLine([
        [driverPos.lat, driverPos.lng],
        [activeOrder.pickupLat, activeOrder.pickupLng],
        [activeOrder.destLat, activeOrder.destLng]
      ]);
      fitPts.push([activeOrder.pickupLat, activeOrder.pickupLng], [activeOrder.destLat, activeOrder.destLng]);
      state.map.fitPoints(fitPts, { top: 80, bottom: 50, left: 50, right: 50 });

      const stepNum = SyncStore.STATUS_META[activeOrder.status].step;
      const nextMap = {
        assigned: { next: "arrived", label: "📍 我已抵達上車點（門口）", cls: "btn-primary" },
        arrived:  { next: "onboard", label: "🚕 乘客已上車・開始載客", cls: "btn-emerald" },
        onboard:  { next: "completed", label: "✅ 抵達目的地・完成行程", cls: "btn-emerald" }
      };
      const action = nextMap[activeOrder.status];
      const navTarget = activeOrder.status === "onboard"
        ? { lat: activeOrder.destLat, lng: activeOrder.destLng, label: activeOrder.dest, title: "導航到目的地" }
        : { lat: activeOrder.pickupLat, lng: activeOrder.pickupLng, label: activeOrder.pickup, title: "Google 導航" };

      $("activeTripSlot").innerHTML = `
        <div class="locked-job-banner">
          <span>🔒 已鎖定進行中行程</span>
          <span style="font-size:12px; color:var(--text-sub);">完成或放棄後才可接新單</span>
        </div>
        <section class="active-trip-card" id="activeTripCard" data-active-order-id="${escapeHtml(activeOrder.id)}" style="margin-top:10px;">
          <div class="order-top">
            <span class="status-badge emerald">${SyncStore.STATUS_META[activeOrder.status].label}</span>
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
            <span class="sign-text">${escapeHtml(signText)}</span>
          </div>

          <div class="route-block">
            <div class="route-row"><span class="route-dot pickup"></span><span>上車：${escapeHtml(activeOrder.pickup)}</span></div>
            <div class="route-row"><span class="route-dot dest"></span><span>目的：${escapeHtml(activeOrder.dest)}</span></div>
          </div>

          <div class="order-meta">
            <span>👤 ${escapeHtml(activeOrder.passengerName)}</span>
            <span>🚘 ${escapeHtml(activeOrder.vehicleType)}</span>
          </div>
          ${activeOrder.note ? `<div class="order-note">📝 ${escapeHtml(activeOrder.note)}</div>` : ""}

          <div class="order-actions">
            <a class="btn btn-sky btn-sm" href="${googleNavUrl(navTarget.lat, navTarget.lng, navTarget.label)}" target="_blank" rel="noopener">🧭 ${navTarget.title}</a>
            <a class="btn btn-ghost btn-sm" href="${streetViewUrl(activeOrder.pickupLat, activeOrder.pickupLng)}" target="_blank" rel="noopener">👀 街景看招牌</a>
            ${activeOrder.passengerPhone ? `<a class="btn btn-emerald btn-sm" href="tel:${escapeHtml(activeOrder.passengerPhone)}">📞 撥打客人</a>` : ""}
          </div>

          ${action ? `
            <button type="button" class="btn ${action.cls} btn-lg" id="btnAdvanceTrip" data-advance-order="${escapeHtml(activeOrder.id)}" data-next-status="${action.next}">
              ${action.label}
            </button>
          ` : ""}

          <button type="button" class="btn btn-danger btn-sm" id="btnOpenReleaseModal" data-open-release="${escapeHtml(activeOrder.id)}" style="width:100%; margin-top:2px;">
            ⚠️ 放棄這單（自動重新派給本群司機）
          </button>
        </section>
      `;
      return;
    }

    $("activeTripSlot").hidden = true;
    $("activeTripSlot").innerHTML = "";
    $("driverStandbySlot").hidden = false;

    const pendingOrders = orders
      .filter(o => o.status === "pending")
      .map(o => {
        const km = haversineKm(driverPos, { lat: o.pickupLat, lng: o.pickupLng }) * 1.25;
        const mins = Math.max(2, Math.round((km / 24) * 60));
        return Object.assign({}, o, { distKm: km, etaMin: mins });
      })
      .sort((a, b) => a.distKm - b.distKm);

    $("driverMapStatusText").innerHTML = '只顯示本群待搶單：<b id="driverPendingBadge" style="color:var(--amber-bright);">' + pendingOrders.length + '</b> 筆';

    pendingOrders.forEach(o => {
      const label = (o.storefrontSign || o.pickup).slice(0, 13);
      state.map.addHtmlMarker(
        "ord-" + o.id, [o.pickupLat, o.pickupLng],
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
    state.map.fitPoints(fitPts, { top: 80, bottom: 50, left: 50, right: 50 });

    const listEl = $("driverOrderList");
    if (!pendingOrders.length) {
      listEl.innerHTML = '<div class="empty-state">目前「' + escapeHtml(fleet.name) + '」暫無待搶新單<br><small>群主一派單，這支手機會即時響鈴跳出</small></div>';
      return;
    }

    listEl.innerHTML = pendingOrders.map(o => `
      <article class="order-card pending" data-driver-order="${escapeHtml(o.id)}">
        <div class="order-top">
          <span class="status-badge amber"><span class="beacon-dot"></span> 距你約 ${o.distKm.toFixed(1)} 公里・${o.etaMin} 分鐘</span>
          <span class="fare-tag">${o.fare ? "NT$ " + o.fare : "跳錶"}</span>
        </div>

        ${o.reassignedCount > 0 ? '<div class="reassign-alert">🔁 重新派單（原司機放棄，請盡速接手）</div>' : ""}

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

        <button type="button" class="btn btn-primary btn-lg" data-claim-order="${escapeHtml(o.id)}">
          ⚡ 搶這單（立即鎖單）
        </button>
      </article>
    `).join("");
  }

  // ===== 事件綁定 =====
  function bindEvents() {
    document.querySelectorAll(".role-tab").forEach(btn => {
      btn.addEventListener("click", () => setRole(btn.dataset.role, state.fleetId));
    });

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
      state.allOrders = await store.getAllOrdersForFleets(state.fleets.map(f => f.id));
      renderAdmin();
      showToast("已還原預設示範車隊與訂單");
    });

    $("btnSyncModal").addEventListener("click", () => { $("modalSync").hidden = false; });
    $("btnPwaHelp").addEventListener("click", () => { $("modalPwa").hidden = false; });

    $("newFleetForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("nfName").value.trim();
      if (!name) { showToast("請輸入車隊名稱"); return; }
      try {
        const fleet = await store.createFleet({
          id: $("nfCode").value.trim(),
          name, city: $("nfCity").value,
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

    $("fleetGrid").addEventListener("click", (e) => {
      const openBtn = e.target.closest("[data-open-role]");
      if (openBtn) { setRole(openBtn.dataset.openRole, openBtn.dataset.fleet); return; }
      const copyBtn = e.target.closest("[data-copy-url]");
      if (copyBtn) copyText(copyBtn.dataset.copyUrl, copyBtn.dataset.copyLabel);
    });

    document.querySelectorAll("[data-dtab]").forEach(btn => {
      btn.addEventListener("click", () => {
        state.dispatchTab = btn.dataset.dtab;
        updateDispatchSubTabs();
      });
    });

    $("dispatchFleetSelect").addEventListener("change", (e) => setRole("dispatch", e.target.value));
    const copyInvite = () => copyText(buildRoleUrl("driver", state.fleetId), "司機邀請連結");
    $("btnCopyDriverLink").addEventListener("click", copyInvite);
    $("btnCopyInviteLink2").addEventListener("click", copyInvite);

    $("driverRosterList").addEventListener("click", async (e) => {
      const appBtn = e.target.closest("[data-approve-driver]");
      if (appBtn) {
        await store.updateDriverStatus(state.fleetId, appBtn.dataset.approveDriver, "approved");
        showToast("✅ 已核准司機，對方手機已即時解鎖接單");
        vibrate([12, 40, 16]);
        return;
      }
      const susBtn = e.target.closest("[data-suspend-driver]");
      if (susBtn) {
        await store.updateDriverStatus(state.fleetId, susBtn.dataset.suspendDriver, "suspended");
        showToast("🚫 已停權該司機，對方手機已即時鎖定");
      }
    });

    $("btnFillSampleLine").addEventListener("click", () => {
      const fleet = getCurrentFleet();
      $("linePasteInput").value = (fleet && fleet.city === "高雄市")
        ? "夢時代購物中心 到 高雄國際機場 現金450 吳先生 0933456789 兩件大行李 休旅車"
        : "忠孝復興3號出口 到 桃園機場二航 現金1200 陳先生 0912345678 兩件大行李";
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
        setTimeout(() => el.classList.remove("parsed-flash"), 1200);
      };
      setVal("fPickup", parsed.pickup);
      setVal("fDest", parsed.dest);
      setVal("fFare", parsed.fare);
      setVal("fName", parsed.passengerName);
      setVal("fPhone", parsed.passengerPhone);
      if (parsed.vehicleType) $("fVehicle").value = parsed.vehicleType;
      setVal("fNote", parsed.note);
      state.parsedCoords = {
        pickupLat: parsed.pickupLat || null, pickupLng: parsed.pickupLng || null,
        destLat: parsed.destLat || null, destLng: parsed.destLng || null
      };
      $("parseHint").textContent = "✅ 已自動拆出 " + parsed.matchedCount + " 個欄位！正在自動查門口招牌…";
      if (parsed.pickup) await runStorefrontLookup(true);
    });

    $("fPickup").addEventListener("input", () => {
      clearTimeout(state.pickupDebounceTimer);
      if ($("fPickup").value.trim().length < 3) return;
      state.pickupDebounceTimer = setTimeout(() => runStorefrontLookup(true), 600);
    });
    $("btnLookupSign").addEventListener("click", () => runStorefrontLookup(false));
    $("signCandidates").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-pick-sign]");
      if (chip) { $("fSign").value = chip.dataset.pickSign; showToast("已選用招牌：" + chip.dataset.pickSign); }
    });
    $("pickupChips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-fill-pickup]");
      if (chip) {
        $("fPickup").value = chip.dataset.fillPickup;
        if (chip.dataset.fillSign) { $("fSign").value = chip.dataset.fillSign; $("signStatus").textContent = "✅ 已自動帶入常用門口招牌"; }
        else runStorefrontLookup(true);
      }
    });
    $("destChips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-fill-dest]");
      if (chip) $("fDest").value = chip.dataset.fillDest;
    });

    $("dispatchForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const pickup = $("fPickup").value.trim();
      const dest = $("fDest").value.trim();
      if (!pickup || !dest) { showToast("請填寫上車地點與目的地"); return; }
      const created = await store.createOrder(state.fleetId, {
        pickup, storefrontSign: $("fSign").value.trim(), dest,
        fare: $("fFare").value, vehicleType: $("fVehicle").value,
        passengerName: $("fName").value.trim(), passengerPhone: $("fPhone").value.trim(),
        note: $("fNote").value.trim(), rawLineText: $("linePasteInput").value.trim(),
        pickupLat: state.parsedCoords.pickupLat, pickupLng: state.parsedCoords.pickupLng,
        destLat: state.parsedCoords.destLat, destLng: state.parsedCoords.destLng
      });
      $("dispatchForm").reset();
      $("linePasteInput").value = "";
      $("signStatus").textContent = "";
      $("signCandidates").innerHTML = "";
      $("parseHint").textContent = "派單成功！已透過雲端即時推播給本群已核准司機";
      state.parsedCoords = { pickupLat: null, pickupLng: null, destLat: null, destLng: null };
      showToast("🚀 已派單給本群司機！");
      vibrate([12, 50, 16]);
      if (created && !created.storefrontSign) {
        const curFleet = getCurrentFleet();
        SyncStore.lookupStorefrontSign(created.pickup, created.pickupLat, created.pickupLng, curFleet ? curFleet.city : "台北市").then(res => {
          if (res && res.sign) store.patchOrderSign(created.id, created.fleetId, res.sign, res.lat, res.lng);
        });
      }
    });

    $("dispatchFilterTabs").addEventListener("click", (e) => {
      const tab = e.target.closest(".filter-tab");
      if (!tab) return;
      state.dispatchFilter = tab.dataset.filter;
      renderDispatchOrders();
    });

    $("dispatchOrderList").addEventListener("click", async (e) => {
      const rel = e.target.closest("[data-release-order]");
      if (rel) {
        await store.updateOrderStatus(rel.dataset.releaseOrder, state.fleetId, "pending");
        showToast("↺ 已釋出重派，本群司機可重新搶單");
        return;
      }
      const cancelBtn = e.target.closest("[data-customer-cancel-order]");
      if (cancelBtn) {
        const res = await store.cancelOrderByCustomer(cancelBtn.dataset.customerCancelOrder, state.fleetId);
        if (res && res.ok) {
          showToast(res.hadDriver
            ? "✖ 已標記客人取消，並即時通知 " + (res.driverName || "司機") + " 解鎖"
            : "✖ 已標記客人取消（終態，不再重派）");
        }
      }
    });

    $("driverRegisterForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("regName").value.trim();
      const plate = $("regPlate").value.trim();
      const phoneLast4 = $("regPhone4").value.trim();
      if (!name || !plate || !/^\d{4}$/.test(phoneLast4)) {
        showToast("請填寫司機暱稱、車牌與 4 位數手機後四碼");
        return;
      }
      const rec = await store.registerDriver(state.fleetId, { name, plate, phoneLast4 });
      saveStoredDriverId(state.fleetId, rec.id);
      showToast("📝 已送出申請，等待群主核准！");
      attachRoleSubscriptions();
    });

    $("btnUseDemoDriver").addEventListener("click", async () => {
      const demo = await store.getDemoDriver(state.fleetId);
      saveStoredDriverId(state.fleetId, demo.id);
      showToast("✨ 已切換為示範司機「" + demo.name + "」");
      attachRoleSubscriptions();
    });

    const resetDriverDevice = () => {
      saveStoredDriverId(state.fleetId, null);
      state.myDriverId = null;
      state.myDriverRecord = null;
      attachRoleSubscriptions();
    };
    $("btnSwitchDriverAccount").addEventListener("click", resetDriverDevice);
    $("btnDriverLogout").addEventListener("click", resetDriverDevice);

    $("driverFleetSelect").addEventListener("change", (e) => setRole("driver", e.target.value));
    $("btnSoundToggle").addEventListener("click", () => {
      state.soundOn = !state.soundOn;
      $("btnSoundToggle").textContent = state.soundOn ? "🔔 提示音開" : "🔇 提示音關";
      if (state.soundOn) playChime("new");
    });

    $("driverOrderList").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-claim-order]");
      if (!btn || btn.disabled || !state.myDriverRecord) return;
      btn.disabled = true;
      const res = await store.claimOrder(btn.dataset.claimOrder, state.fleetId, state.myDriverRecord);
      if (res && res.ok) {
        playChime("claim");
        vibrate([15, 50, 20]);
        showToast("🎉 搶單成功！已鎖定進行中畫面");
      } else {
        vibrate([120]);
        showToast("⚠️ " + ((res && res.reason) || "搶單失敗"));
        btn.disabled = false;
      }
    });

    $("activeTripSlot").addEventListener("click", async (e) => {
      const adv = e.target.closest("[data-advance-order]");
      if (adv) {
        const next = adv.dataset.nextStatus;
        await store.updateOrderStatus(adv.dataset.advanceOrder, state.fleetId, next);
        vibrate([12, 40, 16]);
        const msgMap = {
          arrived: "📍 已回報抵達上車點門口！",
          onboard: "🚕 乘客已上車，祝行車平安！",
          completed: "✅ 行程已完成！已解鎖回到待接單畫面"
        };
        showToast(msgMap[next] || "已更新行程狀態");
        return;
      }
      const rel = e.target.closest("[data-open-release]");
      if (rel) {
        state.pendingReleaseOrderId = rel.dataset.openRelease;
        $("modalReleaseOrder").hidden = false;
      }
    });

    $("modalReleaseOrder").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-confirm-release]");
      if (!btn || !state.pendingReleaseOrderId || !state.myDriverRecord) return;
      const reason = btn.dataset.confirmRelease;
      const oid = state.pendingReleaseOrderId;
      $("modalReleaseOrder").hidden = true;
      state.pendingReleaseOrderId = null;
      const res = await store.releaseOrderByDriver(oid, state.fleetId, state.myDriverRecord, reason);
      if (res && res.ok) {
        showToast("↺ 已放棄這單，系統已自動重新派給本群其他司機");
        vibrate([30, 50, 30]);
      } else {
        showToast("⚠️ " + ((res && res.reason) || "放棄失敗"));
      }
    });

    $("btnAckCustomerCancel").addEventListener("click", () => {
      $("modalCustomerCancelled").hidden = true;
    });
  }

  // ===== 啟動 =====
  async function boot() {
    readUrlParams();
    bindEvents();
    updateVisibleView();
    try {
      const info = await store.init();
      $("syncModeLabel").textContent = "☁️ Firebase 跨手機即時同步";
      $("syncDetailText").textContent = info.modeLabel;
      state.fleets = await store.getFleets();
      state.unsubs.fleets = store.subscribeFleets((list) => {
        state.fleets = list;
        if (state.role === "admin") {
          store.getAllOrdersForFleets(list.map(f => f.id)).then(all => {
            state.allOrders = all;
            renderAdmin();
          });
        } else if (state.role === "dispatch") {
          renderDispatchHeader();
        }
      });
      await attachRoleSubscriptions();
    } catch (err) {
      console.error("Boot error:", err);
      $("syncModeLabel").textContent = "⚠️ 雲端連線失敗";
      showToast("雲端連線失敗：" + err.message);
    }
  }

  boot();
})();
