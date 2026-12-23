/*
 * 首頁「登入我的車隊」（fleet-login.js）— 免密碼
 */
(function () {
  "use strict";
  const S = RideShared, A = FleetAuth, $ = S.$;
  const esc = S.escapeHtml;

  function setMode(mode) {
    const seg = $("homeSeg");
    seg.dataset.mode = mode;
    $("segLogin").classList.toggle("on", mode === "login");
    $("segCreate").classList.toggle("on", mode === "create");
    $("segLogin").setAttribute("aria-selected", String(mode === "login"));
    $("segCreate").setAttribute("aria-selected", String(mode === "create"));
    $("loginCard").hidden = mode !== "login";
    $("signupCard").hidden = mode !== "create";
    $("signupHero").hidden = mode === "login";
  }

  function showErr(msg) { const el = $("loginError"); el.textContent = msg || ""; el.hidden = !msg; }

  function fleetActionsHtml(f) {
    return '<div class="rc-btns">' +
      '<button type="button" class="btn btn-sky" data-go-driver="' + esc(f.id) + '">🚕 進入司機端</button>' +
      '<button type="button" class="btn btn-primary" data-go-dispatch="' + esc(f.id) + '">📋 進入派車端 🔒</button>' +
      '</div>';
  }

  function renderRecent() {
    const list = A.loadRecent();
    const box = $("recentBox");
    box.hidden = !list.length;
    $("loginDivider").hidden = !list.length;
    $("recentList").innerHTML = list.map(r =>
      '<div class="recent-card" data-recent="' + esc(r.id) + '">' +
        '<div><div class="rc-name">' + esc(r.name || r.id) + '</div><div class="rc-meta">車隊代碼：' + esc(r.id) + '</div></div>' +
        fleetActionsHtml(r) +
        '<button type="button" class="rc-forget" data-forget="' + esc(r.id) + '">從這支手機移除</button>' +
      '</div>').join("");
  }

  async function goDriver(id) {
    const f = await A.getFleet(id);
    if (!f) { S.showToast("找不到這個車隊"); return; }
    A.rememberRecent(f, "driver");
    location.href = A.driverHref(id);
  }
  async function goDispatch(id, originEl) {
    const f = await A.getFleet(id);
    if (!f) { S.showToast("找不到這個車隊"); return; }
    A.rememberRecent(f, "dispatch");
    const ok = await A.requestDispatchAuth(id, originEl);
    if (ok) location.href = A.fleetHref(id);
  }

  async function find(e) {
    e.preventDefault();
    showErr("");
    const q = $("loginQuery").value.trim();
    if (!q) { showErr("請輸入車隊代碼，或申請時填的聯絡電話／LINE ID"); $("loginQuery").focus(); return; }
    const btn = $("btnLoginFind");
    btn.disabled = true; btn.textContent = "查找中…";
    try {
      const list = await A.findFleets(q);
      const box = $("foundList");
      if (!list.length) {
        box.innerHTML = "";
        showErr("找不到車隊。請確認車隊代碼，或改用申請時填的聯絡電話／LINE ID。");
        return;
      }
      box.innerHTML = list.map(f =>
        '<div class="found-card recent-card" data-found="' + esc(f.id) + '">' +
          '<div><div class="rc-name">' + esc(f.name) + '</div><div class="rc-meta">車隊代碼：' + esc(f.id) + (f.region || f.city ? ' ・ ' + esc(f.region || f.city) : '') + '</div></div>' +
          fleetActionsHtml(f) +
          '<p class="pin-note">🔒 進入派車端需由群主驗證申請時的聯絡電話／LINE ID，或由群主允許的派單員進入</p>' +
        '</div>').join("");
      list.forEach(f => A.rememberRecent(f, "driver"));
      box.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      showErr("查找失敗，請檢查網路後再試一次");
    } finally {
      btn.disabled = false; btn.textContent = "查找我的車隊";
    }
  }

  function showHome(mode) {
    $("signupResult").hidden = true; $("signupIntro").hidden = false;
    setMode(mode); renderRecent();
  }

  function bind() {
    $("segLogin").addEventListener("click", () => setMode("login"));
    $("segCreate").addEventListener("click", () => setMode("create"));
    $("navLoginBtn").addEventListener("click", () => { showHome("login"); window.scrollTo({ top: 0, behavior: "smooth" }); });
    $("navSignupBtn").addEventListener("click", () => showHome("create"));
    $("loginForm").addEventListener("submit", find);
    // 「再開一個新車隊」：回到建立分頁
    $("btnNewAnother").addEventListener("click", () => setTimeout(() => showHome("create"), 0));
    document.addEventListener("click", e => {
      const d = e.target.closest("[data-go-driver]");
      if (d) { goDriver(d.dataset.goDriver); return; }
      const p = e.target.closest("[data-go-dispatch]");
      if (p) { goDispatch(p.dataset.goDispatch, p); return; }
      const f = e.target.closest("[data-forget]");
      if (f) { A.forgetRecent(f.dataset.forget); renderRecent(); }
    });
    const rd = $("btnResultDispatch");
    if (rd) rd.addEventListener("click", () => { const s = S.loadSelfSignup(); if (s && s.id) goDispatch(s.id, rd); });
  }

  function boot() {
    bind();
    // 之前在這支手機開通的車隊，自動列入「最近登入的車隊」
    const saved = S.loadSelfSignup();
    if (saved && saved.id && !A.loadRecent().some(r => r.id === saved.id)) A.rememberRecent(saved, "dispatch");
    const rd = $("btnResultDriver");
    if (rd && saved && saved.id) rd.href = A.driverHref(saved.id);
    renderRecent();
    const want = new URLSearchParams(location.search).get("mode");
    setMode(want === "create" ? "create" : "login");
    // 剛在這支手機開通完成後才顯示結果卡；之後從主畫面打開一律顯示登入畫面
    if (saved && saved.id && $("signupResult").hidden === false) {
      try {
        if (sessionStorage.getItem("ride_just_created") === saved.id) sessionStorage.removeItem("ride_just_created");
        else { $("signupResult").hidden = true; $("signupIntro").hidden = false; }
      } catch (_) {}
    }
  }
  boot();
})();
