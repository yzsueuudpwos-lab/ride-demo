/*
 * 司機名片資料＋司機登入／首次加入分頁（driver-card.js）— 免密碼（20261223b）
 *  - 名片與即時活單 driver-live.js 共用同一份 localStorage：rideDemoDriverCard_v1
 *  - 司機資料（編號、車型、顏色、抬頭、手機）存在車隊司機文件 fleets/{fleetId}/drivers/{driverId}
 *    新增欄位：driverNo、carModel、carColor、cardTitle、phone、canDispatch（不改原本 name／plate／phoneLast4／status）
 *  - 司機登入：車牌或司機編號 ＋ 手機後四碼，比對該車隊司機名單後登入並帶回名片
 *  - 本機快取：ride_driver_profiles_v1（只作輔助，雲端為準）
 */
(function () {
  "use strict";
  const CARD_LS = "rideDemoDriverCard_v1";
  const PROF_LS = "ride_driver_profiles_v1";
  const S = window.RideShared;
  const $ = (id) => document.getElementById(id);
  const fleetId = (new URLSearchParams(location.search).get("fleet") || "").trim();
  const FIELDS = [
    ["title", "名片抬頭（可不填）", ""],
    ["driver", "司機稱呼", "例：五🌟好評"],
    ["no", "編號", "例：416"],
    ["model", "車型", "例：頭又大CC"],
    ["plate", "車牌", "例：8073"],
    ["color", "顏色", "例：白"],
  ];

  const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || "null"); return v == null ? d : v; } catch (_) { return d; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };
  const toast = (m) => { if (S && S.showToast) S.showToast(m); };
  function db() {
    const cfg = SyncStore.DEFAULT_FIREBASE_CONFIG;
    const app = firebase.apps.length ? firebase.apps[0] : firebase.initializeApp(cfg);
    return firebase.firestore(app);
  }
  const driversCol = (fid) => db().collection("fleets").doc(fid).collection("drivers");

  function fleetName() {
    const t = ($("navFleetName") && $("navFleetName").textContent || "").replace(/・司機接單\s*$/, "").trim();
    if (t && t !== "司機接單") return t;
    const g = ($("gateFleetCode") && $("gateFleetCode").textContent || "").trim();
    return g && g !== "--" ? g : "";
  }
  function defaultTitle() { const n = fleetName(); return n ? "🕊️" + n + "。駕駛🕊️" : "🕊️鳳凰。駕駛🕊️"; }

  function loadCard() { const v = lsGet(CARD_LS, {}); return v && typeof v === "object" ? v : {}; }
  function saveCard(c) { lsSet(CARD_LS, c); syncCloudFromCard(c); }
  function cardReady(c) { return ["driver", "model", "plate", "color"].every(k => String(c[k] || "").trim()); }
  function buildCardText(c) {
    const title = String(c.title || "").trim() || defaultTitle();
    const line = "————————————";
    return [title, line,
      "編號：" + String(c.no || "").trim(),
      "司機：" + String(c.driver || "").trim(),
      "車型：" + String(c.model || "").trim(),
      "車牌：" + String(c.plate || "").trim(),
      "顏色：" + String(c.color || "").trim(),
      line, "非常感謝您的搭乘"].join("\n");
  }

  // ===== 本機快取 =====
  function cacheProfile(fid, rec) {
    const all = lsGet(PROF_LS, {}) || {};
    all[fid] = Object.assign({}, all[fid] || {}, { [rec.id]: Object.assign({}, (all[fid] || {})[rec.id] || {}, rec, { cachedAt: Date.now() }) });
    lsSet(PROF_LS, all);
  }
  function cachedProfiles(fid) { const a = (lsGet(PROF_LS, {}) || {})[fid]; return a && typeof a === "object" ? Object.values(a) : []; }
  function currentDriverId() { try { return S.loadStoredDriverId(fleetId) || ""; } catch (_) { return ""; } }

  function cardFromDriver(d, fallback) {
    const cur = fallback || {};
    const has = ["driverNo", "carModel", "carColor", "cardTitle", "cardPlate"].some(k => String(d[k] || "").trim());
    if (!has && cur && Object.keys(cur).length) return cur; // 雲端還沒有名片資料，保留本機名片
    return {
      title: String(d.cardTitle || "").trim(),
      driver: String(d.name || "").trim(),
      no: String(d.driverNo || "").trim(),
      model: String(d.carModel || "").trim(),
      plate: String(d.cardPlate || d.plate || "").trim(),
      color: String(d.carColor || "").trim(),
    };
  }

  // ===== 首次加入：寫入名片欄位 =====
  async function saveProfileAfterRegister(rec, info) {
    if (!rec || !rec.id || !fleetId) return;
    const v = (id) => ($(id) ? $(id).value.trim() : "");
    const card = {
      title: v("regTitle"),
      driver: info.name,
      no: v("regNo"),
      model: v("regModel"),
      plate: info.plate,
      color: v("regColor"),
    };
    lsSet(CARD_LS, card);
    const patch = {
      driverNo: card.no,
      carModel: card.model,
      carColor: card.color,
      cardTitle: card.title,
      cardPlate: card.plate,
      phone: info.phone || "",
      updatedAt: Date.now(),
    };
    if (typeof rec.canDispatch !== "boolean") patch.canDispatch = false;
    cacheProfile(fleetId, Object.assign({}, rec, patch));
    await driversCol(fleetId).doc(rec.id).set(patch, { merge: true });
    document.dispatchEvent(new CustomEvent("drivercard:saved"));
  }

  // ===== 編輯名片後同步雲端 =====
  async function syncCloudFromCard(c) {
    const id = currentDriverId();
    if (!fleetId || !id) return;
    const patch = {
      driverNo: String(c.no || "").trim(),
      carModel: String(c.model || "").trim(),
      carColor: String(c.color || "").trim(),
      cardTitle: String(c.title || "").trim(),
      cardPlate: String(c.plate || "").trim(),
      updatedAt: Date.now(),
    };
    if (String(c.driver || "").trim()) patch.name = String(c.driver).trim();
    cacheProfile(fleetId, Object.assign({ id }, patch));
    try { await driversCol(fleetId).doc(id).set(patch, { merge: true }); }
    catch (e) { console.warn("driver card sync failed:", e && e.code); }
  }

  // ===== 分頁：司機登入｜首次加入 =====
  function setGateMode(mode) {
    const seg = $("driverGateSeg"); if (!seg) return;
    seg.dataset.mode = mode;
    seg.querySelectorAll("[data-dgate]").forEach(b => {
      const on = b.dataset.dgate === mode;
      b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on));
    });
    $("driverLoginBox").hidden = mode !== "login";
    $("driverJoinBox").hidden = mode !== "join";
  }
  function showLoginError(msg) { const e = $("driverLoginError"); e.textContent = msg; e.hidden = !msg; }

  async function doLogin(q, last4) {
    showLoginError("");
    q = String(q || "").trim(); last4 = String(last4 || "").replace(/\D/g, "");
    if (!q) { showLoginError("請輸入車牌或司機編號"); $("loginDriverQuery").focus(); return; }
    if (!/^\d{4}$/.test(last4)) { showLoginError("請輸入 4 位數的手機後四碼"); $("loginDriverPhone4").focus(); return; }
    const btn = $("btnDriverLogin"); btn.disabled = true;
    try {
      let docs = null;
      try {
        const snap = await driversCol(fleetId).get();
        docs = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
        docs.forEach(d => cacheProfile(fleetId, d));
      } catch (_) { docs = cachedProfiles(fleetId); } // 離線時用本機快取
      const hits = window.FleetAuth ? FleetAuth.findDrivers(docs, q, last4) : [];
      if (!hits.length) { showLoginError("找不到相符的司機。請確認車牌或編號、手機後四碼；第一次來請改用「首次加入」。"); return; }
      const rec = hits.find(d => d.status === "approved") || hits[0];
      lsSet(CARD_LS, cardFromDriver(rec, loadCard()));
      S.saveStoredDriverId(fleetId, rec.id);
      if (window.FleetAuth) { try { const f = await FleetAuth.getFleet(fleetId); if (f) FleetAuth.rememberRecent(f, "driver"); } catch (_) {} }
      toast(rec.status === "approved" ? "✅ 登入成功，已帶回你的名片" : "已找到你的申請紀錄");
      location.reload();
    } catch (err) {
      showLoginError("登入失敗，請檢查網路後再試一次");
    } finally { btn.disabled = false; }
  }

  function bindGate() {
    const seg = $("driverGateSeg"); if (!seg) return;
    seg.addEventListener("click", (e) => { const b = e.target.closest("[data-dgate]"); if (b) setGateMode(b.dataset.dgate); });
    setGateMode("login");
    $("driverLoginForm").addEventListener("submit", (e) => { e.preventDefault(); doLogin($("loginDriverQuery").value, $("loginDriverPhone4").value); });
  }

  // ===== 編輯名片／資料 =====
  function renderEditGrid() {
    const c = loadCard();
    $("driverCardEditGrid").innerHTML = FIELDS.map(([f, label, ph]) =>
      '<label class="dcard-f' + (f === "title" ? " wide" : "") + '"><span>' + label + '</span>' +
      '<input type="text" data-ecf="' + f + '" value="' + esc(c[f] || "") + '" placeholder="' + esc(f === "title" ? defaultTitle() : ph) + '" maxlength="30" autocomplete="off"></label>').join("");
    updatePrev();
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch])); }
  function readEdit() { const c = {}; $("driverCardEditGrid").querySelectorAll("input[data-ecf]").forEach(i => { c[i.dataset.ecf] = i.value.trim(); }); return c; }
  function updatePrev() { $("driverCardEditPrev").textContent = buildCardText(readEdit()); }
  function openEditor(origin) {
    const m = $("driverCardModal");
    renderEditGrid();
    const sheet = m.querySelector(".dcard-sheet");
    if (origin && origin.getBoundingClientRect) {
      const r = origin.getBoundingClientRect();
      sheet.style.transformOrigin = (r.left + r.width / 2) + "px " + (r.top + r.height / 2) + "px";
    } else sheet.style.transformOrigin = "";
    m.hidden = false;
    requestAnimationFrame(() => m.classList.add("open"));
    hideNudge();
  }
  function closeEditor() {
    const m = $("driverCardModal");
    m.classList.remove("open");
    setTimeout(() => { m.hidden = true; }, 160);
  }
  function bindEditor() {
    if (!$("btnEditDriverCard")) return;
    $("btnEditDriverCard").addEventListener("click", (e) => openEditor(e.currentTarget));
    $("btnCloseDriverCard").addEventListener("click", closeEditor);
    $("btnCancelDriverCard").addEventListener("click", closeEditor);
    $("driverCardEditGrid").addEventListener("input", updatePrev);
    $("btnSaveDriverCard").addEventListener("click", () => {
      saveCard(readEdit());
      closeEditor();
      toast("✅ 名片已儲存，一鍵複製開 LINE 會自動附上");
      document.dispatchEvent(new CustomEvent("drivercard:saved"));
    });
  }

  // ===== 即時活單：名片未填妥時的溫柔提示＋快速補填 =====
  let nudge;
  function ensureNudge() {
    if (nudge) return nudge;
    nudge = document.createElement("div");
    nudge.className = "dcard-nudge";
    nudge.id = "dlCardNudge";
    nudge.hidden = true;
    nudge.setAttribute("role", "status");
    nudge.innerHTML = '<span>✅ 已複製喊單。補填車型／車牌／顏色後會自動附上名片</span>' +
      '<button type="button" id="dlCardNudgeBtn">補填名片</button>' +
      '<button type="button" class="dcard-nudge-x" id="dlCardNudgeClose" aria-label="關閉">✕</button>';
    document.body.appendChild(nudge);
    nudge.querySelector("#dlCardNudgeBtn").addEventListener("click", (e) => openEditor(e.currentTarget));
    nudge.querySelector("#dlCardNudgeClose").addEventListener("click", hideNudge);
    return nudge;
  }
  function showNudge() { const n = ensureNudge(); n.hidden = false; requestAnimationFrame(() => n.classList.add("show")); }
  function hideNudge() { if (!nudge) return; nudge.classList.remove("show"); setTimeout(() => { if (nudge) nudge.hidden = true; }, 180); }

  window.DriverCard = { loadCard, saveCard, cardReady, buildCardText, defaultTitle, fleetName, showNudge, hideNudge, openEditor, saveProfileAfterRegister };

  function boot() {
    if (!$("driverGateSeg")) return;
    bindGate();
    bindEditor();
    const upd = () => { if ($("regTitle")) $("regTitle").placeholder = defaultTitle(); };
    upd(); setTimeout(upd, 1500); setTimeout(upd, 3500);
    // 已登入的司機：若本機還沒有名片，從雲端帶回
    const id = currentDriverId();
    if (fleetId && id && !cardReady(loadCard())) {
      driversCol(fleetId).doc(id).get().then(doc => {
        if (!doc.exists) return;
        const d = doc.data();
        const c = cardFromDriver(d, loadCard());
        if (cardReady(c) && !cardReady(loadCard())) { lsSet(CARD_LS, c); document.dispatchEvent(new CustomEvent("drivercard:saved")); }
      }).catch(() => {});
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
})();
