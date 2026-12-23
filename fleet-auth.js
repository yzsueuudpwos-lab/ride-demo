/*
 * 車隊登入＋司機／派車切換＋派車權限（fleet-auth.js）— 免密碼方案（20261223b）
 *  - 群主：輸入當初申請車隊時填的「聯絡電話或 LINE ID」即可進入派車端
 *  - 授權派單員：司機名單中被群主勾選「允許派車」(canDispatch: true) 的核准司機，
 *    從司機端點「切換派車」直接放行；或在派車驗證視窗用「車牌／編號＋手機後四碼」驗證
 *  - 不寫入任何密碼；授權只記在這支手機（localStorage）
 */
(function (global) {
  "use strict";
  const S = global.RideShared;
  const RECENT_KEY = "ride_recent_fleets_v1";
  const GRANT_PREFIX = "ride_dispatch_grant_v1_";
  const FAIL_PREFIX = "ride_dispatch_fail_v1_";
  const MAX_FAILS = 5;
  const LOCK_MS = 30000;

  const ls = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem(k) || "null"); return v == null ? d : v; } catch (_) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} }
  };

  function db() {
    const cfg = SyncStore.DEFAULT_FIREBASE_CONFIG;
    const app = firebase.apps.length ? firebase.apps[0] : firebase.initializeApp(cfg);
    return firebase.firestore(app);
  }

  // ===== 車隊資料（正式 Firestore） =====
  let remoteCache = null, remoteAt = 0;
  async function listFleets(fresh) {
    if (!fresh && remoteCache && Date.now() - remoteAt < 60000) return remoteCache;
    const snap = await db().collection("fleets").get();
    remoteCache = snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
    remoteAt = Date.now();
    return remoteCache;
  }
  async function getFleet(id, fresh) {
    if (!id) return null;
    if (!fresh) {
      const f = (await listFleets()).find(x => x.id === id);
      if (f) return f;
    }
    const doc = await db().collection("fleets").doc(id).get();
    return doc.exists ? Object.assign({ id: doc.id }, doc.data()) : null;
  }
  async function listDrivers(fleetId) {
    const snap = await db().collection("fleets").doc(fleetId).collection("drivers").get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  }

  // ===== 聯絡方式比對（電話忽略 - 與空白；LINE ID 不分大小寫、忽略開頭 @） =====
  function normContact(s) {
    let v = String(s || "").trim().toLowerCase().replace(/^[@＠]/, "").replace(/[\s\-()（）]/g, "");
    if (/^\+?8869\d{8}$/.test(v)) v = "0" + v.replace(/^\+?886/, "");
    return v;
  }
  function contactMatches(fleet, input) {
    const v = normContact(input);
    if (!v) return false;
    return [fleet.contactInfo, fleet.phone].some(c => c && normContact(c) === v);
  }
  function cleanId(s) { return String(s || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, ""); }

  /** 用車隊代碼或聯絡電話／LINE ID 查找車隊 */
  async function findFleets(query) {
    const q = String(query || "").trim();
    if (!q) return [];
    const all = (await listFleets(true)).filter(f => f.status !== "disabled");
    const id = cleanId(q);
    const byId = all.filter(f => f.id === id || (id && !id.startsWith("flt_") && f.id === "flt_" + id));
    if (byId.length) return byId;
    return all.filter(f => contactMatches(f, q));
  }

  // ===== 司機比對：車牌或司機編號 ＋ 手機後四碼 =====
  const normPlate = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const normNo = (s) => String(s || "").trim().replace(/^[#＃]/, "").toUpperCase();
  function driverMatches(d, query) {
    const q = normPlate(query);
    if (!q) return false;
    const plates = [d.plate].map(normPlate).filter(Boolean);
    if (plates.some(p => p === q)) return true;
    if (d.driverNo && normNo(d.driverNo) === normNo(query)) return true;
    // 只輸入車牌後半段（例：8073 對應 CFG-8073），至少 3 碼
    if (q.length >= 3 && plates.some(p => p.length > q.length && p.endsWith(q))) return true;
    return false;
  }
  function findDrivers(drivers, query, last4) {
    const l4 = String(last4 || "").replace(/\D/g, "");
    if (!/^\d{4}$/.test(l4)) return [];
    return drivers.filter(d => !d.isDemo && String(d.phoneLast4 || "") === l4 && driverMatches(d, query));
  }

  // ===== 最近登入的車隊 =====
  function loadRecent() { const r = ls.get(RECENT_KEY, []); return Array.isArray(r) ? r : []; }
  function rememberRecent(fleet, role) {
    if (!fleet || !fleet.id) return;
    const list = loadRecent().filter(x => x.id !== fleet.id);
    list.unshift({ id: fleet.id, name: fleet.name, role: role || "driver", at: Date.now() });
    ls.set(RECENT_KEY, list.slice(0, 5));
  }
  function forgetRecent(id) { ls.set(RECENT_KEY, loadRecent().filter(x => x.id !== id)); }

  // ===== 本裝置派車授權 =====
  function getGrant(fleetId) { return ls.get(GRANT_PREFIX + fleetId, null); }
  function grant(fleet, info) {
    const id = typeof fleet === "string" ? fleet : fleet.id;
    ls.del(LOCKED_PREFIX + id);
    ls.set(GRANT_PREFIX + id, Object.assign({ at: Date.now(), via: "owner" }, info || {}));
  }
  const LOCKED_PREFIX = "ride_dispatch_locked_v1_";
  function revoke(fleetId) { ls.del(GRANT_PREFIX + fleetId); ls.set(LOCKED_PREFIX + fleetId, Date.now()); }
  function storedDriverId(fleetId) { try { return S.loadStoredDriverId(fleetId) || ""; } catch (_) { return ""; } }
  function driverCanDispatch(d) { return !!(d && d.canDispatch === true && d.status === "approved"); }

  /** 這支手機目前是否有派車權限（會向雲端確認授權派單員是否仍被允許） */
  async function checkGranted(fleetId) {
    const g = getGrant(fleetId);
    if (g) {
      if (g.via !== "driver") return true;
      try {
        const d = (await listDrivers(fleetId)).find(x => x.id === g.driverId);
        if (driverCanDispatch(d)) return true;
      } catch (_) { return true; } // 離線時沿用本機授權
      revoke(fleetId);
    }
    // 這支手機登入的司機已被群主勾選「允許派車」→ 直接放行（除非剛剛按過「鎖定派車權限」）
    const did = storedDriverId(fleetId);
    if (did && !ls.get(LOCKED_PREFIX + fleetId, null)) {
      try {
        const d = (await listDrivers(fleetId)).find(x => x.id === did);
        if (driverCanDispatch(d)) { grant(fleetId, { via: "driver", driverId: did }); return true; }
      } catch (_) {}
    }
    return false;
  }

  function failState(fleetId) { return ls.get(FAIL_PREFIX + fleetId, { n: 0, until: 0 }); }
  function noteFail(fleetId) {
    const f = failState(fleetId); f.n = (f.n || 0) + 1;
    if (f.n >= MAX_FAILS) { f.until = Date.now() + LOCK_MS; f.n = 0; }
    ls.set(FAIL_PREFIX + fleetId, f); return f;
  }
  function clearFail(fleetId) { ls.del(FAIL_PREFIX + fleetId); }

  const driverHref = id => "driver.html?fleet=" + encodeURIComponent(id);
  const fleetHref = id => "fleet.html?fleet=" + encodeURIComponent(id);
  const esc = s => S.escapeHtml(s);

  // ===== 彈窗（從觸發按鈕位置放大展開，0.32 秒先快後慢） =====
  let modalEl = null, lastFocus = null;
  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement("div");
    modalEl.className = "fa-backdrop";
    modalEl.id = "faModal";
    modalEl.hidden = true;
    modalEl.innerHTML = '<div class="fa-sheet" role="dialog" aria-modal="true" aria-labelledby="faTitle"><div id="faBody"></div></div>';
    document.body.appendChild(modalEl);
    modalEl.addEventListener("click", e => { if (e.target === modalEl && modalEl.dataset.lockBackdrop !== "1") closeModal(); });
    document.addEventListener("keydown", e => { if (e.key === "Escape" && !modalEl.hidden && modalEl.dataset.lockBackdrop !== "1") closeModal(); });
    return modalEl;
  }
  function openModal(html, originEl, lockBackdrop) {
    const m = ensureModal();
    lastFocus = originEl || document.activeElement;
    m.querySelector("#faBody").innerHTML = html;
    m.dataset.lockBackdrop = lockBackdrop ? "1" : "0";
    const sheet = m.querySelector(".fa-sheet");
    if (originEl && originEl.getBoundingClientRect) {
      const r = originEl.getBoundingClientRect();
      const sr = { w: Math.min(window.innerWidth - 32, 400), h: 360 };
      sheet.style.transformOrigin = (r.left + r.width / 2 - (window.innerWidth - sr.w) / 2) + "px " + (r.top + r.height / 2 - (window.innerHeight - sr.h) / 2) + "px";
    } else sheet.style.transformOrigin = "50% 50%";
    m.hidden = false;
    requestAnimationFrame(() => m.classList.add("show"));
    const inp = m.querySelector("input");
    if (inp) setTimeout(() => inp.focus(), 180);
  }
  function closeModal() {
    if (!modalEl || modalEl.hidden) return;
    modalEl.classList.remove("show");
    setTimeout(() => { modalEl.hidden = true; }, 160);
    try { if (lastFocus && lastFocus.focus) lastFocus.focus(); } catch (_) {}
  }
  function body() { return modalEl.querySelector("#faBody"); }
  function showErr(msg) {
    const el = body().querySelector(".fa-err");
    if (!el) return;
    el.textContent = msg || "";
    el.hidden = !msg;
    if (msg) { const s = body().querySelector(".fa-sheet-inner") || body(); s.classList.remove("fa-shake"); void s.offsetWidth; s.classList.add("fa-shake"); S.vibrate([30, 40, 30]); }
  }

  /**
   * 派車權限驗證（免密碼）。resolve(true) 代表通過；resolve(false) 代表取消。
   */
  async function requestDispatchAuth(fleetId, originEl, opts) {
    opts = opts || {};
    let fleet = null;
    try { fleet = await getFleet(fleetId); } catch (_) { S.showToast("雲端連線失敗，請稍後再試"); return false; }
    if (!fleet) { S.showToast("找不到這個車隊"); return false; }
    if (fleet.status === "disabled") { S.showToast("這個車隊已被停用"); return false; }
    if (!opts.forcePrompt && await checkGranted(fleetId)) return true;
    // 從司機端點「切換派車」：目前登入的司機若已被允許派車，直接放行（即使先前鎖定過）
    if (!opts.gateMode) {
      const did = storedDriverId(fleetId);
      if (did) {
        try {
          const d = (await listDrivers(fleetId)).find(x => x.id === did);
          if (driverCanDispatch(d)) { grant(fleetId, { via: "driver", driverId: did }); return true; }
        } catch (_) {}
      }
    }
    return new Promise(resolve => {
      let done = false;
      const finish = ok => { if (done) return; done = true; closeModal(); resolve(ok); };

      function renderVerify() {
        openModal(
          '<div class="fa-sheet-inner">' +
          '<div class="fa-ico">🔒</div>' +
          '<h3 id="faTitle">派車權限驗證</h3>' +
          '<p class="fa-sub">「' + esc(fleet.name) + '」的派車畫面只有群主或被允許派車的人員能進入，不用另外設密碼。</p>' +
          '<div class="fa-tabs" role="tablist">' +
            '<button type="button" role="tab" class="fa-tab on" data-fa-tab="owner">👑 我是群主</button>' +
            '<button type="button" role="tab" class="fa-tab" data-fa-tab="driver">🚕 授權派單員</button>' +
          '</div>' +
          '<div id="faOwnerPane">' +
            '<label class="fa-label" for="faContact">申請車隊時填的聯絡電話或 LINE ID</label>' +
            '<input id="faContact" class="fa-input" type="text" maxlength="60" autocomplete="off" autocapitalize="off" placeholder="例：0912-345-678 或 LINE ID">' +
          '</div>' +
          '<div id="faDriverPane" hidden>' +
            '<label class="fa-label" for="faDrvQ">車牌或司機編號</label>' +
            '<input id="faDrvQ" class="fa-input" type="text" maxlength="30" autocomplete="off" autocapitalize="characters" placeholder="例：8073 或 416">' +
            '<label class="fa-label" for="faDrv4">手機後四碼</label>' +
            '<input id="faDrv4" class="fa-input" type="tel" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="例：5678">' +
          '</div>' +
          '<p class="fa-err" id="faErr" hidden></p>' +
          '<button type="button" class="btn btn-primary btn-lg fa-full" id="faSubmit">驗證並進入派車端</button>' +
          '<button type="button" class="btn btn-ghost fa-full" id="faCancel">取消，留在原本畫面</button>' +
          '<p class="fa-help">通過後這支手機會記住，下次直接進入。派單員需由群主在派車端「司機名單」開啟「允許派車」。</p>' +
          '</div>', originEl, opts.lockBackdrop);
        let tab = "owner";
        body().querySelectorAll("[data-fa-tab]").forEach(b => b.addEventListener("click", () => {
          tab = b.dataset.faTab;
          body().querySelectorAll("[data-fa-tab]").forEach(x => x.classList.toggle("on", x === b));
          body().querySelector("#faOwnerPane").hidden = tab !== "owner";
          body().querySelector("#faDriverPane").hidden = tab !== "driver";
          showErr("");
          const inp = body().querySelector(tab === "owner" ? "#faContact" : "#faDrvQ");
          if (inp) inp.focus();
        }));
        const locked = () => {
          const st = failState(fleet.id);
          if (st.until && st.until > Date.now()) { showErr("錯誤太多次，請 " + Math.ceil((st.until - Date.now()) / 1000) + " 秒後再試"); return true; }
          return false;
        };
        const failed = (msg) => {
          const f = noteFail(fleet.id);
          showErr(f.until && f.until > Date.now() ? msg + "錯誤太多次，請 30 秒後再試" : msg);
        };
        const submit = async () => {
          if (locked()) return;
          const btn = body().querySelector("#faSubmit");
          btn.disabled = true;
          try {
            if (tab === "owner") {
              const c = body().querySelector("#faContact").value;
              if (!String(c).trim()) { showErr("請輸入申請車隊時填的聯絡電話或 LINE ID"); return; }
              fleet = (await getFleet(fleet.id, true)) || fleet;
              if (contactMatches(fleet, c)) {
                clearFail(fleet.id); grant(fleet, { via: "owner" }); S.vibrate([12, 40, 14]); finish(true);
              } else {
                body().querySelector("#faContact").value = "";
                failed("聯絡資料不符，無法進入派車端。");
              }
            } else {
              const q = body().querySelector("#faDrvQ").value.trim();
              const l4 = body().querySelector("#faDrv4").value.trim();
              if (!q || !/^\d{4}$/.test(l4)) { showErr("請輸入車牌或司機編號，以及 4 位數手機後四碼"); return; }
              const hits = findDrivers(await listDrivers(fleet.id), q, l4);
              const ok = hits.find(driverCanDispatch);
              if (ok) {
                clearFail(fleet.id); grant(fleet, { via: "driver", driverId: ok.id });
                try { if (!storedDriverId(fleet.id)) S.saveStoredDriverId(fleet.id, ok.id); } catch (_) {}
                S.vibrate([12, 40, 14]); finish(true);
              } else if (hits.length) {
                failed("這位司機尚未被群主允許派車。");
              } else {
                failed("找不到相符的司機，請確認車牌／編號與手機後四碼。");
              }
            }
          } catch (err) {
            showErr("驗證失敗，請檢查網路後再試一次");
          } finally {
            if (!done) btn.disabled = false;
          }
        };
        body().querySelector("#faSubmit").onclick = submit;
        body().querySelectorAll("input").forEach(i => i.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); submit(); } }));
        const cancelBtn = body().querySelector("#faCancel");
        if (opts.gateMode) cancelBtn.textContent = "🚕 我是司機，前往司機端";
        cancelBtn.onclick = () => { if (opts.gateMode) { done = true; closeModal(); resolve(false); location.href = driverHref(fleet.id); } else finish(false); };
      }
      renderVerify();
    });
  }

  // ===== 司機端：「切換派車」 =====
  function mountDriverSwitch() {
    const fleetId = S.getFleetParam();
    const actions = document.querySelector(".page-driver .nav-actions");
    if (!fleetId || !actions || document.getElementById("btnSwitchDispatch")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = "btnSwitchDispatch";
    btn.className = "fa-navbtn";
    btn.innerHTML = '<span aria-hidden="true">🔁</span> 切換派車';
    actions.insertBefore(btn, actions.firstChild);
    btn.addEventListener("click", async () => {
      rememberRecentSafe(fleetId, "driver");
      const ok = await requestDispatchAuth(fleetId, btn);
      if (ok) location.href = fleetHref(fleetId);
    });
  }
  async function rememberRecentSafe(fleetId, role) {
    try { const f = await getFleet(fleetId); if (f) rememberRecent(f, role); } catch (_) {}
  }

  // ===== 派車端：權限閘門＋「切換司機」「鎖定派車權限」 =====
  async function guardFleetPage() {
    const fleetId = S.getFleetParam();
    if (!fleetId) return true;
    let fleet = null;
    try { fleet = await getFleet(fleetId); } catch (_) { return true; }
    if (!fleet) return true; // 交給原本的「找不到車隊」畫面
    if (await checkGranted(fleetId)) { rememberRecent(fleet, "dispatch"); mountFleetActions(fleet); mountDispatchToggles(fleetId); return true; }
    document.body.classList.add("fa-dispatch-locked");
    const gate = document.createElement("main");
    gate.className = "gate-shell";
    gate.id = "faFleetGate";
    gate.innerHTML = '<div class="gate-card fa-gate-card"><div class="fa-ico">🔒</div><h2>派車畫面需要權限</h2>' +
      '<p>「' + esc(fleet.name) + '」的派車端只有群主或被允許派車的人員能進入。</p>' +
      '<button type="button" class="btn btn-primary btn-lg fa-full" id="faGateUnlock">驗證派車權限</button>' +
      '<a class="btn btn-ghost fa-full" href="' + driverHref(fleetId) + '">🚕 我是司機，前往司機端</a></div>';
    document.body.appendChild(gate);
    const unlock = async (origin) => {
      const ok = await requestDispatchAuth(fleetId, origin, { lockBackdrop: true, forcePrompt: true, gateMode: true });
      if (ok) location.reload();
    };
    gate.querySelector("#faGateUnlock").addEventListener("click", e => unlock(e.currentTarget));
    setTimeout(() => unlock(gate.querySelector("#faGateUnlock")), 250);
    return false;
  }
  function mountFleetActions(fleet) {
    const actions = document.querySelector(".page-fleet .nav-actions");
    if (!actions || document.getElementById("btnSwitchDriver")) return;
    const sw = document.createElement("button");
    sw.type = "button"; sw.id = "btnSwitchDriver"; sw.className = "fa-navbtn";
    sw.innerHTML = '<span aria-hidden="true">🚕</span> 切換司機';
    sw.addEventListener("click", () => { rememberRecent(fleet, "driver"); location.href = driverHref(fleet.id); });
    const lock = document.createElement("button");
    lock.type = "button"; lock.id = "btnLockDispatch"; lock.className = "fa-navbtn fa-navbtn-lock";
    lock.innerHTML = '<span aria-hidden="true">🔒</span> 鎖定派車權限';
    lock.addEventListener("click", () => {
      revoke(fleet.id);
      S.showToast("已鎖定這支手機的派車權限");
      setTimeout(() => location.reload(), 500);
    });
    actions.insertBefore(lock, actions.firstChild);
    actions.insertBefore(sw, actions.firstChild);
  }

  // ===== 派車端司機名單：「允許派車」開關（寫入司機文件 canDispatch） =====
  function mountDispatchToggles(fleetId) {
    const list = document.getElementById("driverRosterList");
    if (!list) return;
    const paint = () => {
      list.querySelectorAll("[data-driver-card]").forEach(card => {
        if (card.querySelector(".fa-candisp")) return;
        const id = card.dataset.driverCard;
        const d = (global.__faDrivers || []).find(x => x.id === id);
        if (!d || d.isDemo) return;
        const on = d.canDispatch === true;
        const approved = d.status === "approved";
        const row = document.createElement("label");
        row.className = "fa-candisp" + (on ? " on" : "") + (approved ? "" : " disabled");
        row.innerHTML = '<input type="checkbox" data-candisp="' + esc(id) + '"' + (on ? " checked" : "") + (approved ? "" : " disabled") + '>' +
          '<span class="fa-candisp-sw" aria-hidden="true"></span><span class="fa-candisp-txt">' +
          (approved ? (on ? "🔁 允許派車：已開啟（可切換到派車端）" : "🔁 允許派車：關閉") : "🔁 允許派車（核准後才能開啟）") + '</span>';
        const acts = card.querySelector(".order-actions");
        if (acts) card.insertBefore(row, acts); else card.appendChild(row);
      });
    };
    db().collection("fleets").doc(fleetId).collection("drivers").onSnapshot(snap => {
      global.__faDrivers = snap.docs.map(x => Object.assign({ id: x.id }, x.data()));
      list.querySelectorAll(".fa-candisp").forEach(el => el.remove());
      paint();
    }, err => console.warn("dispatch toggle snapshot:", err && err.code));
    new MutationObserver(paint).observe(list, { childList: true });
    list.addEventListener("change", async (e) => {
      const cb = e.target.closest && e.target.closest("input[data-candisp]");
      if (!cb) return;
      const id = cb.dataset.candisp;
      const val = !!cb.checked;
      cb.disabled = true;
      try {
        await db().collection("fleets").doc(fleetId).collection("drivers").doc(id).update({ canDispatch: val, updatedAt: Date.now() });
        S.showToast(val ? "✅ 已允許這位司機切換到派車端" : "已關閉這位司機的派車權限");
      } catch (err) {
        cb.checked = !val;
        S.showToast("設定失敗：" + (err && err.message ? err.message : "請稍後再試"));
      } finally { cb.disabled = false; }
    });
  }

  global.FleetAuth = {
    listFleets, getFleet, listDrivers, findFleets,
    contactMatches, normContact, findDrivers, driverMatches,
    loadRecent, rememberRecent, forgetRecent,
    getGrant, checkGranted, grant, revoke, requestDispatchAuth, mountDriverSwitch, guardFleetPage, driverHref, fleetHref, closeModal
  };
})(window);
