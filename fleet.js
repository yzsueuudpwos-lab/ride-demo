/*
 * v2.1 車隊群主專屬頁（fleet.html?fleet=<車隊代碼>）
 *  只顯示指定車隊：目前上線司機、未接單即時派單地圖、快速派單、訂單看板、司機名單與審核
 */
(function () {
  "use strict";
  const S = RideShared;
  const $ = S.$;
  const esc = S.escapeHtml;
  const store = SyncStore.create();

  const state = {
    fleetId: S.getFleetParam(),
    fleet: null,
    tab: "orders",
    orders: [],
    drivers: [],
    map: null,
    pickupDebounceTimer: null,
    lookupPromise: null,
    lookupFor: "",
    parsedCoords: { pickupLat: null, pickupLng: null, destLat: null, destLng: null },
    parsedGeoSource: null
  };

  function showNoFleet() {
    $("fleetNoFleet").hidden = false;
    $("fleetMain").hidden = true;
  }

  // ===== 上線司機 =====
  function renderOnlineDrivers() {
    const online = state.drivers.filter(S.isDriverOnline);
    const idle = online.filter(d => d.dutyState !== "running").length;
    const running = online.length - idle;
    $("onlineDriverCount").textContent = online.length + " 位上線";
    $("onlineSummary").innerHTML =
      '<span class="sum-chip idle">🟢 空車待命 ' + idle + '</span>' +
      '<span class="sum-chip running">🟡 跑單中 ' + running + '</span>' +
      '<span class="sum-chip">👥 總上線 ' + online.length + '</span>';
    $("onlineEmpty").hidden = online.length > 0;
    $("onlineDriverList").innerHTML = online.map(d => {
      const run = d.dutyState === "running";
      const ord = run && d.activeOrderId ? state.orders.find(o => o.id === d.activeOrderId) : null;
      return '<div class="online-driver ' + (run ? "running" : "idle") + '" data-online-driver="' + esc(d.id) + '">' +
        '<div><b>' + esc(d.name) + '</b><small>🚘 ' + esc(d.plate) + (ord ? ' ・ 📍 ' + esc(ord.storefrontSign || ord.pickup) : "") + '</small></div>' +
        '<span class="duty-badge ' + (run ? "running" : "idle") + '">' + (run ? "🟡 跑單中" : "🟢 空車待命") + '</span>' +
      '</div>';
    }).join("");
  }

  // ===== 地圖 =====
  function unclaimedOrders() {
    return state.orders.filter(S.isUnclaimed);
  }

  function renderMap() {
    if (!state.map) return;
    const list = unclaimedOrders();
    $("unclaimedMapCount").textContent = list.length + " 筆未接單";
    const c = (state.fleet && state.fleet.driverCenter) || { lat: 25.0523, lng: 121.5333 };
    state.map.render(list, { allowCancel: true, fallbackCenter: [c.lat, c.lng] });
  }

  // ===== 看板 =====
  function orderCard(o) {
    const meta = SyncStore.STATUS_META[o.status] || SyncStore.STATUS_META.pending;
    const canRelease = o.status === "assigned" || o.status === "arrived";
    const canCustomerCancel = ["pending", "assigned", "arrived", "onboard"].includes(o.status);
    return '<article class="order-card ' + esc(o.status) + '" data-order-id="' + esc(o.id) + '">' +
      '<div class="order-top">' +
        '<div style="display:flex; align-items:center; gap:8px;">' +
          '<span class="status-badge ' + meta.color + '">' + (o.status === "pending" ? '<span class="beacon-dot"></span>' : "") + meta.label + '</span>' +
          '<span style="font-size:12px; color:var(--text-muted);">' + S.formatTime(o.createdAt) + (o.status === "pending" ? "・已等 " + S.waitMinutes(o.createdAt) + " 分" : "") + '</span>' +
        '</div>' +
        '<span class="fare-tag">' + (o.fare ? "NT$ " + o.fare : "跳錶／面議") + '</span>' +
      '</div>' +
      ((o.reassignedCount > 0 && o.status === "pending" && o.lastReleasedBy) ?
        '<div class="reassign-alert">⚠️ ' + esc(o.lastReleasedBy) + ' 已放棄（' + esc(o.lastReleaseReason || "臨時有事") + '），系統自動重新派單中（第 ' + o.reassignedCount + ' 次重派）</div>' : "") +
      (o.storefrontSign ? '<div class="sign-callout sign-callout-sm"><span class="sign-label">🏪 看招牌停車</span><span class="sign-text">' + esc(o.storefrontSign) + '</span></div>' : "") +
      '<div class="route-block">' +
        '<div class="route-row"><span class="route-dot pickup"></span><span>' + esc(o.pickup) + '</span></div>' +
        '<div class="route-row"><span class="route-dot dest"></span><span>' + esc(o.dest) + '</span></div>' +
      '</div>' +
      '<div class="order-meta">' +
        '<span>👤 ' + esc(o.passengerName) + (o.passengerPhone ? " ・ " + esc(o.passengerPhone) : "") + '</span>' +
        '<span>🚘 ' + esc(o.vehicleType) + '</span>' +
        (o.driverName ? '<span style="color:#6ee7b7; font-weight:700;">🚕 接單司機：' + esc(o.driverName) + '（' + esc(o.driverPlate || "") + '）</span>' : "") +
      '</div>' +
      (o.note ? '<div class="order-note">📝 ' + esc(o.note) + '</div>' : "") +
      ((canRelease || canCustomerCancel) ?
        '<div class="order-actions">' +
          (canRelease ? '<button type="button" class="btn btn-sky btn-sm" data-release-order="' + esc(o.id) + '">↺ 釋出重派</button>' : "") +
          (canCustomerCancel ? '<button type="button" class="btn btn-danger btn-sm" data-customer-cancel-order="' + esc(o.id) + '" data-fleet="' + esc(state.fleetId) + '">✖ 客人取消</button>' : "") +
        '</div>' : "") +
    '</article>';
  }

  function fillList(id, list, emptyText) {
    $(id).innerHTML = list.length ? list.map(orderCard).join("") : '<div class="empty-state">' + emptyText + '</div>';
  }

  function renderBoard() {
    const orders = state.orders;
    const reassignedPending = orders.filter(o => o.status === "pending" && (o.reassignedCount || 0) > 0 && o.lastReleasedBy);
    const banner = $("reassignTopBanner");
    if (reassignedPending.length > 0) {
      const latest = reassignedPending[0];
      banner.hidden = false;
      banner.textContent = "⚠️ " + latest.lastReleasedBy + " 已放棄「" + (latest.storefrontSign || latest.pickup) + " → " + latest.dest + "」（原因：" + (latest.lastReleaseReason || "臨時有事") + "），系統已自動重新派單中！";
    } else {
      banner.hidden = true;
    }
    const pending = orders.filter(o => o.status === "pending");
    const active = orders.filter(o => S.isActiveStatus(o.status));
    const closed = orders.filter(o => ["completed", "canceled", "cancelled_by_customer"].includes(o.status))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 20);
    $("dispatchOrderCount").textContent = orders.length + " 筆";
    $("boardPendingCount").textContent = pending.length;
    $("boardActiveCount").textContent = active.length;
    $("boardClosedCount").textContent = closed.length;
    fillList("boardPendingList", pending, "目前沒有等待接單的訂單");
    fillList("boardActiveList", active, "目前沒有進行中的行程");
    fillList("boardClosedList", closed, "尚無已結案訂單");
  }

  // ===== 司機名單 =====
  function renderRoster() {
    const drivers = state.drivers;
    const pendingCount = drivers.filter(d => d.status === "pending_approval").length;
    const badge = $("pendingDriverBadge");
    badge.textContent = String(pendingCount);
    badge.hidden = pendingCount === 0;
    $("driverRosterCount").textContent = drivers.length + " 位司機（待審 " + pendingCount + "）";
    const listEl = $("driverRosterList");
    if (!drivers.length) {
      listEl.innerHTML = '<div class="empty-state">目前還沒有司機申請加入，請複製司機專屬申請連結貼到你的 LINE 司機群組！</div>';
      return;
    }
    listEl.innerHTML = drivers.map(d => {
      const meta = SyncStore.DRIVER_STATUS_META[d.status] || SyncStore.DRIVER_STATUS_META.pending_approval;
      const online = S.isDriverOnline(d);
      return '<article class="driver-card ' + esc(d.status) + '" data-driver-card="' + esc(d.id) + '">' +
        '<div class="driver-card-top">' +
          '<div>' +
            '<div class="driver-card-name">' + esc(d.name) + '</div>' +
            '<div class="driver-card-sub">🚘 車牌：<b>' + esc(d.plate) + '</b> ・ 📱 手機後四碼：<b>' + esc(d.phoneLast4 || "----") + '</b></div>' +
          '</div>' +
          '<span class="status-badge ' + meta.color + '">' + meta.label + '</span>' +
        '</div>' +
        '<div class="order-meta">' +
          '<span>🕒 申請時間：' + S.formatTime(d.createdAt) + '</span>' +
          (d.status === "approved" ? '<span>' + (online ? (d.dutyState === "running" ? "🟡 目前上線・跑單中" : "🟢 目前上線・空車待命") : "⚫ 目前離線" + (d.lastSeenAt ? "（最後上線 " + S.agoText(d.lastSeenAt) + "）" : "")) + '</span>' : "") +
          (d.isDemo ? '<span>✨ 系統示範司機</span>' : "") +
        '</div>' +
        '<div class="order-actions">' +
          (d.status === "pending_approval" ?
            '<button type="button" class="btn btn-emerald btn-sm" data-approve-driver="' + esc(d.id) + '">✅ 通過</button>' +
            '<button type="button" class="btn btn-danger btn-sm" data-suspend-driver="' + esc(d.id) + '">🚫 停權</button>'
          : d.status === "approved" ?
            '<button type="button" class="btn btn-danger btn-sm" data-suspend-driver="' + esc(d.id) + '">🚫 停權</button>'
          :
            '<button type="button" class="btn btn-emerald btn-sm" data-approve-driver="' + esc(d.id) + '">✅ 恢復</button>') +
        '</div>' +
      '</article>';
    }).join("");
  }

  function renderHeader() {
    const fleet = state.fleet;
    $("dispatchFleetTitle").textContent = fleet.name;
    $("dispatchFleetCode").textContent = "車隊代碼：" + fleet.id;
    $("navFleetName").textContent = fleet.name + "・群主派單";
    document.title = fleet.name + "｜群主派單";
    const cityLandmarks = SyncStore.LANDMARKS.filter(l => l.city === fleet.city).slice(0, 5);
    const fallbackLandmarks = cityLandmarks.length ? cityLandmarks : SyncStore.LANDMARKS.slice(0, 5);
    $("pickupChips").innerHTML = fallbackLandmarks.map(l =>
      '<button type="button" class="chip" data-fill-pickup="' + esc(l.name) + '" data-fill-sign="' + esc(l.defaultSign || "") + '">' + esc(l.name) + '</button>'
    ).join("");
    const destChoices = fleet.city === "高雄市"
      ? ["高雄國際機場", "高鐵左營站", "義享天地", "夢時代購物中心"]
      : ["桃園機場 第二航廈", "松山機場 第一航廈", "台北車站", "台北 101"];
    $("destChips").innerHTML = destChoices.map(n => '<button type="button" class="chip" data-fill-dest="' + esc(n) + '">' + esc(n) + '</button>').join("");
  }

  function updateTabs() {
    $("subTabOrders").classList.toggle("active", state.tab === "orders");
    $("subTabDrivers").classList.toggle("active", state.tab === "drivers");
    $("dispatchPaneOrders").hidden = state.tab !== "orders";
    $("dispatchPaneDrivers").hidden = state.tab !== "drivers";
    if (state.tab === "orders" && state.map) state.map.invalidate();
  }

  // ===== 招牌＋經緯度查詢 =====
  async function runStorefrontLookup(silent) {
    const pickup = $("fPickup").value.trim();
    if (!pickup) {
      if (!silent) S.showToast("請先輸入上車地點再查門口招牌");
      return;
    }
    const statusEl = $("signStatus");
    const candEl = $("signCandidates");
    const btn = $("btnLookupSign");
    statusEl.textContent = "🔍 系統自動查詢門口 45 公尺內顯眼店家招牌與位置…";
    btn.disabled = true;
    state.lookupFor = pickup;
    const p = SyncStore.lookupStorefrontSign(pickup, state.parsedCoords.pickupLat, state.parsedCoords.pickupLng, state.fleet ? state.fleet.city : "台北市");
    state.lookupPromise = p;
    let res;
    try { res = await p; } finally { btn.disabled = false; }
    if ($("fPickup").value.trim() !== pickup) return;
    if (res && typeof res.lat === "number" && typeof res.lng === "number") {
      state.parsedCoords.pickupLat = res.lat;
      state.parsedCoords.pickupLng = res.lng;
      state.parsedGeoSource = "lookup";
    }
    if (res && res.sign) {
      $("fSign").value = res.sign;
      $("fSign").classList.add("parsed-flash");
      setTimeout(() => $("fSign").classList.remove("parsed-flash"), 1200);
      statusEl.textContent = "✅ 已自動查出門口招牌與地圖位置";
      candEl.innerHTML = (res.candidates || []).map(c => '<button type="button" class="chip" data-pick-sign="' + esc(c) + '">🏪 ' + esc(c) + '</button>').join("");
    } else {
      statusEl.textContent = "ℹ️ 附近暫無公開店家資料，可直接留空或手動輸入招牌（地圖位置已先定位）";
      candEl.innerHTML = "";
    }
  }

  async function cancelOrder(orderId) {
    const res = await store.cancelOrderByCustomer(orderId, state.fleetId);
    if (res && res.ok) {
      S.showToast(res.hadDriver ? "✖ 已標記客人取消，並即時通知 " + (res.driverName || "司機") + " 解鎖" : "✖ 已標記客人取消（終態，不再重派）");
    } else if (res) {
      S.showToast("⚠️ " + res.reason);
    }
  }

  function bindEvents() {
    document.querySelectorAll("[data-dtab]").forEach(btn => {
      btn.addEventListener("click", () => { state.tab = btn.dataset.dtab; updateTabs(); });
    });
    const copyInvite = () => S.copyText(S.driverUrl(state.fleetId), "司機專屬申請連結");
    ["btnCopyDriverLink", "btnCopyInviteLink2", "btnCopyDriverLink3"].forEach(id => $(id).addEventListener("click", copyInvite));

    $("driverRosterList").addEventListener("click", async (e) => {
      const appBtn = e.target.closest("[data-approve-driver]");
      if (appBtn) {
        await store.updateDriverStatus(state.fleetId, appBtn.dataset.approveDriver, "approved");
        S.showToast("✅ 已核准司機，對方手機已即時解鎖接單");
        S.vibrate([12, 40, 16]);
        return;
      }
      const susBtn = e.target.closest("[data-suspend-driver]");
      if (susBtn) {
        await store.updateDriverStatus(state.fleetId, susBtn.dataset.suspendDriver, "suspended");
        S.showToast("🚫 已停權該司機，對方手機已即時鎖定");
      }
    });

    $("btnFillSampleLine").addEventListener("click", () => {
      $("linePasteInput").value = (state.fleet && state.fleet.city === "高雄市")
        ? "夢時代購物中心 到 高雄國際機場 現金450 吳先生 0933456789 兩件大行李 休旅車"
        : "忠孝復興3號出口 到 桃園機場二航 現金1200 陳先生 0912345678 兩件大行李";
      $("parseHint").textContent = "已帶入範例，按「AI 拆欄位」即可自動填表並查門口招牌！";
    });

    $("btnParseLine").addEventListener("click", async () => {
      const raw = $("linePasteInput").value.trim();
      if (!raw) { S.showToast("請先貼上客人的 LINE 叫車文字"); return; }
      const parsed = SyncStore.parseLineRideText(raw, state.fleet ? state.fleet.city : "台北市");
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
      state.parsedCoords = { pickupLat: null, pickupLng: null, destLat: parsed.destLat || null, destLng: parsed.destLng || null };
      $("parseHint").textContent = "✅ 已自動拆出 " + parsed.matchedCount + " 個欄位！正在自動查門口招牌…";
      if (parsed.pickup) await runStorefrontLookup(true);
    });

    $("fPickup").addEventListener("input", () => {
      clearTimeout(state.pickupDebounceTimer);
      state.parsedCoords.pickupLat = null;
      state.parsedCoords.pickupLng = null;
      if ($("fPickup").value.trim().length < 3) return;
      state.pickupDebounceTimer = setTimeout(() => runStorefrontLookup(true), 700);
    });
    $("btnLookupSign").addEventListener("click", () => runStorefrontLookup(false));
    $("signCandidates").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-pick-sign]");
      if (chip) { $("fSign").value = chip.dataset.pickSign; S.showToast("已選用招牌：" + chip.dataset.pickSign); }
    });
    $("pickupChips").addEventListener("click", (e) => {
      const chip = e.target.closest("[data-fill-pickup]");
      if (chip) {
        $("fPickup").value = chip.dataset.fillPickup;
        state.parsedCoords.pickupLat = null;
        state.parsedCoords.pickupLng = null;
        if (chip.dataset.fillSign) { $("fSign").value = chip.dataset.fillSign; $("signStatus").textContent = "✅ 已自動帶入常用門口招牌"; }
        runStorefrontLookup(true);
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
      if (!pickup || !dest) { S.showToast("請填寫上車地點與目的地"); return; }
      const btn = $("btnSubmitOrder");
      btn.disabled = true;
      try {
        clearTimeout(state.pickupDebounceTimer);
        // 確保經緯度已查好：若查詢還在跑或還沒查，就先等查詢完成
        if (state.lookupPromise && state.lookupFor === pickup) {
          $("signStatus").textContent = "⏳ 正在定位上車點，完成後立即派單…";
          try { await state.lookupPromise; } catch (_) {}
        } else if (typeof state.parsedCoords.pickupLat !== "number") {
          $("signStatus").textContent = "⏳ 正在定位上車點，完成後立即派單…";
          await runStorefrontLookup(true);
        }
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
        state.lookupPromise = null;
        state.lookupFor = "";
        S.showToast("🚀 已派單給本群司機！未接單地圖已加上圖釘");
        S.vibrate([12, 50, 16]);
        if (created && !created.storefrontSign) {
          SyncStore.lookupStorefrontSign(created.pickup, created.pickupLat, created.pickupLng, state.fleet ? state.fleet.city : "台北市").then(res => {
            if (res && res.sign) store.patchOrderSign(created.id, created.fleetId, res.sign, res.lat, res.lng).catch(() => {});
          });
        }
      } catch (err) {
        S.showToast("派單失敗：" + err.message);
      } finally {
        btn.disabled = false;
      }
    });

    const onOrderAction = async (e) => {
      const rel = e.target.closest("[data-release-order]");
      if (rel) {
        await store.updateOrderStatus(rel.dataset.releaseOrder, state.fleetId, "pending");
        S.showToast("↺ 已釋出重派，本群司機可重新搶單");
        return;
      }
      const cancelBtn = e.target.closest("[data-customer-cancel-order]");
      if (cancelBtn) {
        if (state.map) state.map.map.closePopup();
        await cancelOrder(cancelBtn.dataset.customerCancelOrder);
      }
    };
    $("dispatchPaneOrders").addEventListener("click", onOrderAction);
  }

  async function boot() {
    bindEvents();
    if (!state.fleetId) { showNoFleet(); $("syncModeLabel").textContent = "未指定車隊"; return; }
    try {
      await store.init();
      const fleets = await store.getFleets();
      state.fleet = fleets.find(f => f.id === state.fleetId) || null;
      if (!state.fleet) { showNoFleet(); $("syncModeLabel").textContent = "找不到車隊"; return; }
      $("fleetMain").hidden = false;
      $("siteFooter").hidden = false;
      $("syncModeLabel").textContent = "☁️ 即時同步";
      renderHeader();
      const c = state.fleet.driverCenter || { lat: 25.0523, lng: 121.5333 };
      state.map = S.createUnclaimedMap($("fleetUnclaimedMap"), [c.lat, c.lng], 13);
      store.subscribeFleetOrders(state.fleetId, (orders) => {
        state.orders = orders;
        renderBoard();
        renderMap();
        renderOnlineDrivers();
      });
      store.subscribeFleetDrivers(state.fleetId, (drivers) => {
        state.drivers = drivers;
        renderRoster();
        renderOnlineDrivers();
      });
      // 司機停止心跳後不會觸發快照，定時重算「目前上線」
      setInterval(() => { renderOnlineDrivers(); renderRoster(); renderMap(); }, 10000);
    } catch (err) {
      console.error("Boot error:", err);
      $("syncModeLabel").textContent = "⚠️ 雲端連線失敗";
      S.showToast("雲端連線失敗：" + err.message);
    }
  }

  boot();
})();
