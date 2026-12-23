/*
 * v2.1 司機專屬頁（driver.html?fleet=<車隊代碼>）
 *  - 只能申請／等待審核；沒有示範司機捷徑、沒有角色切換、看不到其他車隊
 *  - 已核准司機會記在這支手機；換手機用相同車牌＋手機後四碼申請，會直接認出原本的核准狀態
 *  - 上線心跳：每 25 秒更新 lastSeenAt / isOnline / dutyState（idle 空車｜running 跑單中）
 */
(function () {
  "use strict";
  const S = RideShared;
  const $ = S.$;
  const store = SyncStore.create();

  const state = {
    fleetId: S.getFleetParam(),
    fleet: null,
    myDriverId: null,
    myDriverRecord: null,
    fleetOrders: [],
    knownPendingIds: new Set(),
    ackedCancelIds: new Set(),
    autoSignLookedUp: new Set(),
    pendingReleaseOrderId: null,
    map: null,
    mapReady: false,
    unsubs: { myDriver: null, orders: null },
    heartbeatTimer: null,
    lastDuty: null,
    ordersLoaded: false
  };

  function clearSub(key) {
    if (state.unsubs[key]) { try { state.unsubs[key](); } catch (_) {} state.unsubs[key] = null; }
  }

  // ===== 心跳 =====
  function currentDuty() {
    const drv = state.myDriverRecord;
    if (!drv) return { dutyState: "idle", activeOrderId: null };
    const active = state.fleetOrders.find(o => o.driverId === drv.id && S.isActiveStatus(o.status));
    return { dutyState: active ? "running" : "idle", activeOrderId: active ? active.id : null };
  }

  function sendHeartbeat(online) {
    const drv = state.myDriverRecord;
    if (!drv || drv.status !== "approved" || !store.updateDriverPresence) return;
    const duty = currentDuty();
    state.lastDuty = duty.dutyState + "|" + duty.activeOrderId;
    store.updateDriverPresence(state.fleetId, drv.id, {
      isOnline: online !== false,
      dutyState: duty.dutyState,
      activeOrderId: duty.activeOrderId
    }).catch(err => console.warn("heartbeat failed:", err && err.code));
  }

  function startHeartbeat() {
    if (state.heartbeatTimer) return;
    sendHeartbeat(true);
    state.heartbeatTimer = setInterval(() => {
      if (document.visibilityState !== "hidden") sendHeartbeat(true);
    }, S.HEARTBEAT_MS);
  }

  function stopHeartbeat(markOffline) {
    if (state.heartbeatTimer) { clearInterval(state.heartbeatTimer); state.heartbeatTimer = null; }
    if (markOffline) sendHeartbeat(false);
  }

  function syncDutyHeartbeat() {
    if (!state.heartbeatTimer) return;
    const d = currentDuty();
    if (state.lastDuty !== d.dutyState + "|" + d.activeOrderId) sendHeartbeat(true);
  }

  document.addEventListener("visibilitychange", () => {
    if (!state.heartbeatTimer && !(state.myDriverRecord && state.myDriverRecord.status === "approved")) return;
    if (document.visibilityState === "visible") {
      if (state.myDriverRecord && state.myDriverRecord.status === "approved") { sendHeartbeat(true); }
    }
  });
  window.addEventListener("pagehide", () => {
    if (state.myDriverRecord && state.myDriverRecord.status === "approved") sendHeartbeat(false);
  });

  // ===== 畫面切換 =====
  function showOnly(id) {
    ["driverNoFleet", "driverGateScreen", "driverWorkShell"].forEach(x => { $(x).hidden = x !== id; });
  }

  function renderDriverGate() {
    showOnly("driverGateScreen");
    stopHeartbeat(false);
    const fleet = state.fleet;
    $("gateFleetTitle").textContent = "司機申請加入車隊";
    $("gateFleetCode").textContent = fleet ? fleet.name : state.fleetId;
    const rec = state.myDriverRecord;
    const isPending = rec && rec.status === "pending_approval";
    const isSusp = rec && rec.status !== "pending_approval" && rec.status !== "approved";
    $("gateFormBox").hidden = !!rec;
    $("gatePendingBox").hidden = !isPending;
    $("gateSuspendedBox").hidden = !isSusp;
    if (isPending) $("gatePendingInfo").textContent = rec.name + " ・ " + rec.plate + " ・ 手機末四碼 " + rec.phoneLast4;
    if (isSusp) $("gateSuspendedInfo").textContent = rec.name + " ・ " + rec.plate + "（已停權）";
  }

  function attachDriverRecord() {
    clearSub("myDriver");
    clearSub("orders");
    state.myDriverId = S.loadStoredDriverId(state.fleetId);
    state.myDriverRecord = null;
    if (!state.myDriverId) { renderDriverGate(); return; }
    state.unsubs.myDriver = store.subscribeDriverRecord(state.fleetId, state.myDriverId, (doc) => {
      const prevStatus = state.myDriverRecord ? state.myDriverRecord.status : null;
      state.myDriverRecord = doc;
      if (!doc) {
        S.saveStoredDriverId(state.fleetId, null);
        state.myDriverId = null;
        clearSub("orders");
        renderDriverGate();
        return;
      }
      if (doc.status === "approved") {
        if (prevStatus && prevStatus !== "approved") {
          S.playChime("claim");
          S.vibrate([20, 60, 20]);
          S.showToast("🎉 群主已核准！自動進入接單畫面");
        }
        showOnly("driverWorkShell");
        ensureDriverMap();
        if (state.map) state.map.invalidate();
        startHeartbeat();
        if (!state.unsubs.orders) {
          state.ordersLoaded = false;
          state.unsubs.orders = store.subscribeFleetOrders(state.fleetId, (orders) => {
            const firstLoad = !state.ordersLoaded;
            state.ordersLoaded = true;
            state.fleetOrders = orders.filter(o => o.fleetId === state.fleetId);
            checkDriverNotifications(firstLoad);
            renderDriverWork();
            syncDutyHeartbeat();
          });
        } else {
          renderDriverWork();
        }
      } else {
        clearSub("orders");
        state.fleetOrders = [];
        if (prevStatus === "approved") {
          stopHeartbeat(true);
          S.playChime("cancel");
          S.showToast("🚫 您的接單權限已被群主停權");
        }
        renderDriverGate();
      }
    });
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
      S.playChime("cancel");
      S.vibrate([80, 60, 80]);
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
        S.playChime("new");
        S.vibrate([30, 60, 30]);
        const top = newlyArrived[0];
        S.showToast("🔔 本群新單：" + (top.storefrontSign || top.pickup) + " → " + top.dest);
      }
    }
    state.knownPendingIds = new Set(currentPending.map(o => o.id));
  }

  function ensureDriverMap() {
    if (state.mapReady) return;
    const fleet = state.fleet;
    const center = (fleet && fleet.driverCenter) || { lat: 25.0523, lng: 121.5333 };
    state.map = MapAdapter.create();
    state.map.createMap($("driverMap"), { center: [center.lat, center.lng], zoom: 14 });
    state.mapReady = true;
  }

  function renderDriverWork() {
    const fleet = state.fleet;
    const drv = state.myDriverRecord;
    if (!fleet || !drv || drv.status !== "approved") return;
    ensureDriverMap();
    const esc = S.escapeHtml;
    const driverPos = fleet.driverCenter || { lat: 25.0523, lng: 121.5333, label: fleet.city };
    $("driverFleetBadge").textContent = fleet.name;
    $("driverProfileName").textContent = drv.name + "・" + drv.plate;
    $("driverLocationLabel").textContent = "目前位置：" + driverPos.label + "（已核准）";

    const orders = state.fleetOrders;
    orders.forEach(o => {
      if (!o.storefrontSign && o.pickup && !state.autoSignLookedUp.has(o.id) && ["pending", "assigned", "arrived", "onboard"].includes(o.status)) {
        state.autoSignLookedUp.add(o.id);
        SyncStore.lookupStorefrontSign(o.pickup, o.pickupLat, o.pickupLng, fleet.city).then(res => {
          if (res && res.sign) store.patchOrderSign(o.id, fleet.id, res.sign, res.lat, res.lng).catch(() => {});
        });
      }
    });

    const activeOrder = orders.find(o => o.driverId === drv.id && S.isActiveStatus(o.status));

    state.map.clearAllMarkers();
    state.map.clearLine();
    state.map.addHtmlMarker("driver-me", [driverPos.lat, driverPos.lng], '<div class="pin-driver">我</div>', { zIndex: 500 });
    const fitPts = [[driverPos.lat, driverPos.lng]];

    if (activeOrder) {
      $("driverStandbySlot").hidden = true;
      $("activeTripSlot").hidden = false;
      $("driverMapStatusText").innerHTML = '<b style="color:#6ee7b7;">🔒 進行中行程（已鎖定）</b>';
      const signText = activeOrder.storefrontSign || activeOrder.pickup;
      state.map.addHtmlMarker("active-pickup", [activeOrder.pickupLat, activeOrder.pickupLng],
        '<div class="pin-order active-pin">🏪 ' + esc(signText.slice(0, 14)) + '</div>', { zIndex: 450 });
      state.map.addHtmlMarker("active-dest", [activeOrder.destLat, activeOrder.destLng],
        '<div class="pin-order">🏁 ' + esc(activeOrder.dest.slice(0, 12)) + '</div>', { zIndex: 420 });
      state.map.drawLine([[driverPos.lat, driverPos.lng], [activeOrder.pickupLat, activeOrder.pickupLng], [activeOrder.destLat, activeOrder.destLng]]);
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

      $("activeTripSlot").innerHTML =
        '<div class="locked-job-banner"><span>🔒 已鎖定進行中行程</span><span style="font-size:12px; color:var(--text-sub);">完成或放棄後才可接新單</span></div>' +
        '<section class="active-trip-card" id="activeTripCard" data-active-order-id="' + esc(activeOrder.id) + '" style="margin-top:10px;">' +
          '<div class="order-top"><span class="status-badge emerald">' + SyncStore.STATUS_META[activeOrder.status].label + '</span>' +
          '<span class="fare-tag">' + (activeOrder.fare ? "NT$ " + activeOrder.fare : "跳錶") + '</span></div>' +
          '<div class="stepper">' +
            '<div class="step-item ' + (stepNum === 1 ? "current" : stepNum > 1 ? "done" : "") + '">1.前往上車</div>' +
            '<div class="step-item ' + (stepNum === 2 ? "current" : stepNum > 2 ? "done" : "") + '">2.已抵達</div>' +
            '<div class="step-item ' + (stepNum === 3 ? "current" : stepNum > 3 ? "done" : "") + '">3.載客中</div>' +
            '<div class="step-item ' + (stepNum >= 4 ? "done" : "") + '">4.完成</div>' +
          '</div>' +
          '<div class="sign-callout"><span class="sign-label">🏪 看招牌停車</span><span class="sign-text">' + esc(signText) + '</span></div>' +
          '<div class="route-block">' +
            '<div class="route-row"><span class="route-dot pickup"></span><span>上車：' + esc(activeOrder.pickup) + '</span></div>' +
            '<div class="route-row"><span class="route-dot dest"></span><span>目的：' + esc(activeOrder.dest) + '</span></div>' +
          '</div>' +
          '<div class="order-meta"><span>👤 ' + esc(activeOrder.passengerName) + '</span><span>🚘 ' + esc(activeOrder.vehicleType) + '</span></div>' +
          (activeOrder.note ? '<div class="order-note">📝 ' + esc(activeOrder.note) + '</div>' : "") +
          '<div class="order-actions">' +
            '<a class="btn btn-sky btn-sm" href="' + S.googleNavUrl(navTarget.lat, navTarget.lng, navTarget.label) + '" target="_blank" rel="noopener">🧭 ' + navTarget.title + '</a>' +
            '<a class="btn btn-ghost btn-sm" href="' + S.streetViewUrl(activeOrder.pickupLat, activeOrder.pickupLng) + '" target="_blank" rel="noopener">👀 街景看招牌</a>' +
            (activeOrder.passengerPhone ? '<a class="btn btn-emerald btn-sm" href="tel:' + esc(activeOrder.passengerPhone) + '">📞 撥打客人</a>' : "") +
          '</div>' +
          (action ? '<button type="button" class="btn ' + action.cls + ' btn-lg" id="btnAdvanceTrip" data-advance-order="' + esc(activeOrder.id) + '" data-next-status="' + action.next + '">' + action.label + '</button>' : "") +
          '<button type="button" class="btn btn-danger btn-sm" id="btnOpenReleaseModal" data-open-release="' + esc(activeOrder.id) + '" style="width:100%; margin-top:2px;">⚠️ 放棄這單（自動重新派給本群司機）</button>' +
        '</section>';
      return;
    }

    $("activeTripSlot").hidden = true;
    $("activeTripSlot").innerHTML = "";
    $("driverStandbySlot").hidden = false;

    const pendingOrders = orders
      .filter(o => o.status === "pending")
      .map(o => {
        const km = S.haversineKm(driverPos, { lat: o.pickupLat, lng: o.pickupLng }) * 1.25;
        const mins = Math.max(2, Math.round((km / 24) * 60));
        return Object.assign({}, o, { distKm: km, etaMin: mins });
      })
      .sort((a, b) => a.distKm - b.distKm);

    $("driverMapStatusText").innerHTML = '只顯示本群待搶單：<b id="driverPendingBadge" style="color:var(--amber-bright);">' + pendingOrders.length + '</b> 筆';

    pendingOrders.forEach(o => {
      const label = (o.storefrontSign || o.pickup).slice(0, 13);
      state.map.addHtmlMarker("ord-" + o.id, [o.pickupLat, o.pickupLng],
        '<div class="pin-order">🏪 ' + esc(label) + (o.fare ? " $" + o.fare : "") + '</div>',
        { zIndex: 300, onClick: () => {
          const card = document.querySelector('[data-driver-order="' + o.id + '"]');
          if (card) card.scrollIntoView({ behavior: "smooth", block: "center" });
        } });
      fitPts.push([o.pickupLat, o.pickupLng]);
    });
    state.map.fitPoints(fitPts, { top: 80, bottom: 50, left: 50, right: 50 });

    const listEl = $("driverOrderList");
    if (!pendingOrders.length) {
      listEl.innerHTML = '<div class="empty-state">目前「' + esc(fleet.name) + '」暫無待搶新單<br><small>群主一派單，這支手機會即時響鈴跳出</small></div>';
      return;
    }
    listEl.innerHTML = pendingOrders.map(o =>
      '<article class="order-card pending" data-driver-order="' + esc(o.id) + '">' +
        '<div class="order-top">' +
          '<span class="status-badge amber"><span class="beacon-dot"></span> 距你約 ' + o.distKm.toFixed(1) + ' 公里・' + o.etaMin + ' 分鐘</span>' +
          '<span class="fare-tag">' + (o.fare ? "NT$ " + o.fare : "跳錶") + '</span>' +
        '</div>' +
        (o.reassignedCount > 0 ? '<div class="reassign-alert">🔁 重新派單（原司機放棄，請盡速接手）</div>' : "") +
        '<div class="sign-callout"><span class="sign-label">🏪 看招牌停車</span><span class="sign-text">' + esc(o.storefrontSign || o.pickup) + '</span></div>' +
        '<div class="route-block">' +
          '<div class="route-row"><span class="route-dot pickup"></span><span>' + esc(o.pickup) + '</span></div>' +
          '<div class="route-row"><span class="route-dot dest"></span><span>' + esc(o.dest) + '</span></div>' +
        '</div>' +
        '<div class="order-meta"><span>👤 ' + esc(o.passengerName) + '</span><span>🚘 ' + esc(o.vehicleType) + '</span><span>🕒 ' + S.formatTime(o.createdAt) + '</span></div>' +
        (o.note ? '<div class="order-note">📝 ' + esc(o.note) + '</div>' : "") +
        '<div class="order-actions" style="margin-bottom:4px;">' +
          '<a class="btn btn-sky btn-sm" href="' + S.googleNavUrl(o.pickupLat, o.pickupLng, o.pickup) + '" target="_blank" rel="noopener">🧭 Google 導航</a>' +
          '<a class="btn btn-ghost btn-sm" href="' + S.streetViewUrl(o.pickupLat, o.pickupLng) + '" target="_blank" rel="noopener">👀 街景看招牌</a>' +
        '</div>' +
        '<button type="button" class="btn btn-primary btn-lg" data-claim-order="' + esc(o.id) + '">⚡ 搶這單（立即鎖單）</button>' +
      '</article>'
    ).join("");
  }

  // ===== 事件 =====
  function bindEvents() {
    document.querySelectorAll("[data-close-modal]").forEach(btn => {
      btn.addEventListener("click", () => { $(btn.dataset.closeModal).hidden = true; });
    });

    $("driverRegisterForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("regName").value.trim();
      const plate = $("regPlate").value.trim();
      // 首次加入改填完整手機號碼，後四碼由手機號碼取得（原本申請／審核流程不變）
      const phoneFull = ($("regPhone") ? $("regPhone").value : ($("regPhone4") ? $("regPhone4").value : "")).replace(/[^\d]/g, "").replace(/^886/, "0");
      const phoneLast4 = /^09\d{8}$/.test(phoneFull) ? phoneFull.slice(-4) : (/^\d{4}$/.test(phoneFull) ? phoneFull : "");
      if (!name || !plate || !phoneLast4) {
        S.showToast("請填寫司機稱呼、車牌與正確的手機號碼（09 開頭 10 碼）");
        return;
      }
      const btn = $("btnSubmitDriverReg");
      btn.disabled = true;
      try {
        const rec = await store.registerDriver(state.fleetId, { name, plate, phoneLast4 });
        S.saveStoredDriverId(state.fleetId, rec.id);
        // 名片資料（編號、車型、顏色、抬頭、手機）一併寫入這位司機的雲端資料
        if (window.DriverCard && DriverCard.saveProfileAfterRegister) {
          try { await DriverCard.saveProfileAfterRegister(rec, { name, plate, phone: phoneFull, phoneLast4 }); }
          catch (e) { console.warn("driver profile save failed:", e && e.code); }
        }
        if (rec.status === "approved") {
          S.playChime("claim");
          S.showToast("✅ 已認出您是本車隊核准過的司機，直接進入接單畫面");
        } else if (rec.status === "suspended") {
          S.showToast("🚫 這個帳號目前已被群主停權");
        } else {
          S.showToast("📝 已送出申請，等待群主核准！");
        }
        attachDriverRecord();
      } catch (err) {
        S.showToast("送出失敗：" + err.message);
      } finally {
        btn.disabled = false;
      }
    });

    document.querySelectorAll("[data-reset-driver]").forEach(btn => {
      btn.addEventListener("click", () => {
        S.saveStoredDriverId(state.fleetId, null);
        state.myDriverId = null;
        state.myDriverRecord = null;
        clearSub("myDriver");
        renderDriverGate();
      });
    });

    $("btnSoundToggle").addEventListener("click", () => {
      state.soundOn = state.soundOn === false;
      S.setSound(state.soundOn);
      $("btnSoundToggle").textContent = state.soundOn ? "🔔 提示音開" : "🔇 提示音關";
      if (state.soundOn) S.playChime("new");
    });

    $("driverOrderList").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-claim-order]");
      if (!btn || btn.disabled || !state.myDriverRecord) return;
      btn.disabled = true;
      const res = await store.claimOrder(btn.dataset.claimOrder, state.fleetId, state.myDriverRecord);
      if (res && res.ok) {
        S.playChime("claim");
        S.vibrate([15, 50, 20]);
        S.showToast("🎉 搶單成功！已鎖定進行中畫面");
      } else {
        S.vibrate([120]);
        S.showToast("⚠️ " + ((res && res.reason) || "搶單失敗"));
        btn.disabled = false;
      }
    });

    $("activeTripSlot").addEventListener("click", async (e) => {
      const adv = e.target.closest("[data-advance-order]");
      if (adv) {
        const next = adv.dataset.nextStatus;
        await store.updateOrderStatus(adv.dataset.advanceOrder, state.fleetId, next);
        S.vibrate([12, 40, 16]);
        const msgMap = {
          arrived: "📍 已回報抵達上車點門口！",
          onboard: "🚕 乘客已上車，祝行車平安！",
          completed: "✅ 行程已完成！已解鎖回到待接單畫面"
        };
        S.showToast(msgMap[next] || "已更新行程狀態");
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
        S.showToast("↺ 已放棄這單，系統已自動重新派給本群其他司機");
        S.vibrate([30, 50, 30]);
      } else {
        S.showToast("⚠️ " + ((res && res.reason) || "放棄失敗"));
      }
    });

    $("btnAckCustomerCancel").addEventListener("click", () => { $("modalCustomerCancelled").hidden = true; });
  }

  async function boot() {
    bindEvents();
    if (!state.fleetId) { showOnly("driverNoFleet"); $("syncModeLabel").textContent = "未指定車隊"; return; }
    try {
      await store.init();
      const fleets = await store.getFleets();
      state.fleet = fleets.find(f => f.id === state.fleetId) || null;
      if (!state.fleet) { showOnly("driverNoFleet"); $("syncModeLabel").textContent = "找不到車隊"; return; }
      $("navFleetName").textContent = state.fleet.name + "・司機接單";
      $("syncModeLabel").textContent = "☁️ 即時同步";
      document.title = state.fleet.name + "｜司機接單";
      attachDriverRecord();
    } catch (err) {
      console.error("Boot error:", err);
      $("syncModeLabel").textContent = "⚠️ 雲端連線失敗";
      S.showToast("雲端連線失敗：" + err.message);
    }
  }

  boot();
})();
