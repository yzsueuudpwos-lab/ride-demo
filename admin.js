/*
 * v2.1 總管專屬頁（admin.html）：全平台所有車隊總覽
 */
(function () {
  "use strict";
  const S = RideShared;
  const $ = S.$;
  const esc = S.escapeHtml;
  const store = SyncStore.create();

  const state = {
    fleets: [],
    ordersByFleet: {},
    driversByFleet: {},
    subs: {},
    map: null
  };

  function fleetName(id) {
    const f = state.fleets.find(x => x.id === id);
    return f ? f.name : id;
  }
  function allOrders() {
    return Object.values(state.ordersByFleet).flat().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  function syncFleetSubs() {
    const ids = new Set(state.fleets.map(f => f.id));
    Object.keys(state.subs).forEach(fid => {
      if (!ids.has(fid)) {
        state.subs[fid].forEach(u => { try { u(); } catch (_) {} });
        delete state.subs[fid];
        delete state.ordersByFleet[fid];
        delete state.driversByFleet[fid];
      }
    });
    state.fleets.forEach(f => {
      if (state.subs[f.id]) return;
      state.subs[f.id] = [
        store.subscribeFleetOrders(f.id, (orders) => { state.ordersByFleet[f.id] = orders; renderAll(); }),
        store.subscribeFleetDrivers(f.id, (drivers) => { state.driversByFleet[f.id] = drivers; renderAll(); })
      ];
    });
  }

  function renderKpis(orders) {
    const online = Object.values(state.driversByFleet).flat().filter(S.isDriverOnline).length;
    $("kpiFleets").textContent = state.fleets.length;
    $("kpiOnlineDrivers").textContent = online;
    $("kpiPendingOrders").textContent = orders.filter(S.isUnclaimed).length;
    $("kpiActiveOrders").textContent = orders.filter(o => S.isActiveStatus(o.status)).length;
    $("adminOnlineCount").textContent = online + " 位上線";
  }

  function renderMap(orders) {
    if (!state.map) return;
    const list = orders.filter(S.isUnclaimed).map(o => Object.assign({}, o, { fleetName: fleetName(o.fleetId) }));
    $("adminMapCount").textContent = list.length + " 筆未接單";
    state.map.render(list, { showFleet: true, allowCancel: false });
  }

  function renderOnline() {
    const box = $("adminOnlineByFleet");
    if (!state.fleets.length) { box.innerHTML = '<div class="empty-state">尚未建立任何車隊</div>'; return; }
    box.innerHTML = state.fleets.map(f => {
      const drivers = state.driversByFleet[f.id] || [];
      const online = drivers.filter(S.isDriverOnline);
      const pendingApproval = drivers.filter(d => d.status === "pending_approval").length;
      return '<div class="admin-online-group" data-online-fleet="' + esc(f.id) + '">' +
        '<div class="admin-online-head"><b>' + esc(f.name) + '</b><span class="code-badge">' + online.length + ' 位上線' + (pendingApproval ? ' ・ 待審 ' + pendingApproval : '') + '</span></div>' +
        (online.length ? '<div class="online-driver-list">' + online.map(d => {
          const run = d.dutyState === "running";
          return '<div class="online-driver ' + (run ? "running" : "idle") + '" data-online-driver="' + esc(d.id) + '">' +
            '<div><b>' + esc(d.name) + '</b><small>🚘 ' + esc(d.plate) + '</small></div>' +
            '<span class="duty-badge ' + (run ? "running" : "idle") + '">' + (run ? "🟡 跑單中" : "🟢 空車待命") + '</span></div>';
        }).join("") + '</div>' : '<div class="empty-state small">目前沒有司機上線</div>') +
      '</div>';
    }).join("");
  }

  function renderFleets(orders) {
    const grid = $("fleetGrid");
    if (!state.fleets.length) {
      grid.innerHTML = '<div class="empty-state">尚未建立任何車隊，請點右上角「＋ 開新車隊」</div>';
      return;
    }
    grid.innerHTML = state.fleets.map(f => {
      const fo = orders.filter(o => o.fleetId === f.id);
      const fPending = fo.filter(S.isUnclaimed).length;
      const fActive = fo.filter(o => S.isActiveStatus(o.status)).length;
      const drivers = state.driversByFleet[f.id] || [];
      const online = drivers.filter(S.isDriverOnline).length;
      const approved = drivers.filter(d => d.status === "approved").length;
      const fUrl = S.fleetUrl(f.id);
      const dUrl = S.driverUrl(f.id);
      return '<article class="fleet-card" data-fleet-card="' + esc(f.id) + '">' +
        '<div class="fleet-card-head">' +
          '<div><h2 class="fleet-title">' + esc(f.name) + '</h2>' +
          '<div class="fleet-meta">📍 ' + esc(f.city) + ' ・ 群主：' + esc(f.contact) + (f.phone ? "（" + esc(f.phone) + "）" : "") + '</div></div>' +
          '<span class="code-badge">ID: ' + esc(f.id) + '</span>' +
        '</div>' +
        '<div class="fleet-stats four">' +
          '<div class="fleet-stat-box"><small>上線司機</small><b style="color:#34d399;">' + online + '</b></div>' +
          '<div class="fleet-stat-box"><small>已核准司機</small><b>' + approved + '</b></div>' +
          '<div class="fleet-stat-box"><small>未接單</small><b style="color:var(--amber-bright);">' + fPending + '</b></div>' +
          '<div class="fleet-stat-box"><small>進行中</small><b style="color:#7dd3fc;">' + fActive + '</b></div>' +
        '</div>' +
        '<div class="link-box">' +
          '<div class="link-box-top"><span>📋 車隊群主連結</span>' +
            '<div class="link-btns">' +
              '<a class="btn btn-ghost btn-sm" href="' + esc(fUrl) + '" target="_blank" rel="noopener">開啟</a>' +
              '<button type="button" class="btn btn-sky btn-sm" data-copy-url="' + esc(fUrl) + '" data-copy-label="車隊群主連結">複製車隊群主連結</button>' +
            '</div></div>' +
          '<div class="link-url">' + esc(fUrl) + '</div>' +
        '</div>' +
        '<div class="link-box">' +
          '<div class="link-box-top"><span>🚕 司機申請連結（只看本群單）</span>' +
            '<div class="link-btns">' +
              '<a class="btn btn-ghost btn-sm" href="' + esc(dUrl) + '" target="_blank" rel="noopener">開啟</a>' +
              '<button type="button" class="btn btn-primary btn-sm" data-copy-url="' + esc(dUrl) + '" data-copy-label="司機申請連結">複製司機申請連結</button>' +
            '</div></div>' +
          '<div class="link-url">' + esc(dUrl) + '</div>' +
        '</div>' +
      '</article>';
    }).join("");
  }

  function orderRow(o) {
    const meta = SyncStore.STATUS_META[o.status] || SyncStore.STATUS_META.pending;
    return '<article class="order-card ' + esc(o.status) + '" data-order-id="' + esc(o.id) + '">' +
      '<div class="order-top">' +
        '<div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">' +
          '<span class="code-badge">🚕 ' + esc(fleetName(o.fleetId)) + '</span>' +
          '<span class="status-badge ' + meta.color + '">' + (o.status === "pending" ? '<span class="beacon-dot"></span>' : "") + meta.label + '</span>' +
          '<span style="font-size:12px; color:var(--text-muted);">' + S.formatTime(o.createdAt) + '</span>' +
        '</div>' +
        '<span class="fare-tag">' + (o.fare ? "NT$ " + o.fare : "跳錶／面議") + '</span>' +
      '</div>' +
      (o.storefrontSign ? '<div class="sign-callout sign-callout-sm"><span class="sign-label">🏪 看招牌停車</span><span class="sign-text">' + esc(o.storefrontSign) + '</span></div>' : "") +
      '<div class="route-block">' +
        '<div class="route-row"><span class="route-dot pickup"></span><span>' + esc(o.pickup) + '</span></div>' +
        '<div class="route-row"><span class="route-dot dest"></span><span>' + esc(o.dest) + '</span></div>' +
      '</div>' +
      (o.driverName ? '<div class="order-meta"><span style="color:#6ee7b7; font-weight:700;">🚕 接單司機：' + esc(o.driverName) + '（' + esc(o.driverPlate || "") + '）</span></div>' : "") +
    '</article>';
  }

  function renderOrders(orders) {
    const pending = orders.filter(S.isUnclaimed);
    const active = orders.filter(o => S.isActiveStatus(o.status));
    $("adminOrderCount").textContent = (pending.length + active.length) + " 筆";
    $("adminPendingCount").textContent = pending.length;
    $("adminActiveCount").textContent = active.length;
    $("adminPendingList").innerHTML = pending.length ? pending.map(orderRow).join("") : '<div class="empty-state">目前全平台沒有尚未被接單的訂單</div>';
    $("adminActiveList").innerHTML = active.length ? active.map(orderRow).join("") : '<div class="empty-state">目前全平台沒有進行中的訂單</div>';
  }

  function renderAll() {
    const orders = allOrders();
    renderKpis(orders);
    renderMap(orders);
    renderOnline();
    renderFleets(orders);
    renderOrders(orders);
  }

  function bindEvents() {
    document.querySelectorAll("[data-close-modal]").forEach(btn => {
      btn.addEventListener("click", () => { $(btn.dataset.closeModal).hidden = true; });
    });
    $("btnOpenNewFleet").addEventListener("click", () => {
      $("newFleetForm").reset();
      $("modalNewFleet").hidden = false;
      $("nfName").focus();
    });
    $("newFleetForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("nfName").value.trim();
      if (!name) { S.showToast("請輸入車隊名稱"); return; }
      try {
        const fleet = await store.createFleet({
          id: $("nfCode").value.trim(), name, city: $("nfCity").value,
          contact: $("nfContact").value.trim(), phone: $("nfPhone").value.trim()
        });
        $("modalNewFleet").hidden = true;
        S.showToast("✅ 已建立車隊「" + fleet.name + "」（代碼：" + fleet.id + "）");
        S.vibrate([12, 50, 16]);
      } catch (err) {
        S.showToast("⚠️ " + err.message);
      }
    });
    $("fleetGrid").addEventListener("click", (e) => {
      const copyBtn = e.target.closest("[data-copy-url]");
      if (copyBtn) S.copyText(copyBtn.dataset.copyUrl, copyBtn.dataset.copyLabel);
    });
  }

  async function boot() {
    bindEvents();
    try {
      await store.init();
      $("syncModeLabel").textContent = "☁️ 即時同步";
      state.map = S.createUnclaimedMap($("adminUnclaimedMap"), [23.9, 120.95], 7);
      store.subscribeFleets((list) => {
        state.fleets = list;
        syncFleetSubs();
        renderAll();
      });
      setInterval(renderAll, 10000);
    } catch (err) {
      console.error("Boot error:", err);
      $("syncModeLabel").textContent = "⚠️ 雲端連線失敗";
      S.showToast("雲端連線失敗：" + err.message);
    }
  }

  boot();
})();
