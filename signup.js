/*
 * v2.2 車隊免費自助申請開通頁（index.html，無 ?role= 時顯示）
 */
(function () {
  "use strict";
  const S = RideShared;
  const $ = S.$;

  function showResult(fleet, restored) {
    const fUrl = S.fleetUrl(fleet.id);
    const dUrl = S.driverUrl(fleet.id);
    const msg = S.driverInviteMessage(fleet.name, fleet.id);
    $("resultFleetName").textContent = "「" + fleet.name + "」（車隊代碼：" + fleet.id + "）" + (restored ? "・這是你之前開通的車隊" : "");
    $("resultFleetUrl").textContent = fUrl;
    $("btnOpenFleetUrl").href = fUrl;
    $("resultDriverUrl").textContent = dUrl;
    $("resultDriverMsg").textContent = msg;
    $("btnCopyFleetUrl").onclick = () => S.copyText(fUrl, "群主派單頁連結");
    $("btnCopyDriverUrl").onclick = () => S.copyText(dUrl, "司機申請連結");
    $("btnCopyDriverMsg").onclick = () => S.copyText(msg, "給司機的 LINE 通知文案");
    $("signupResult").hidden = false;
    $("signupIntro").hidden = true;
    window.scrollTo({ top: 0, behavior: restored ? "auto" : "smooth" });
  }

  function showForm() {
    $("signupResult").hidden = true;
    $("signupIntro").hidden = false;
  }

  function showError(msg) {
    const el = $("signupError");
    el.textContent = msg;
    el.hidden = !msg;
  }

  function bind() {
    $("btnNewAnother").addEventListener("click", () => {
      S.clearSelfSignup();
      $("signupForm").reset();
      showError("");
      showForm();
    });

    $("signupForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      const name = $("suName").value.trim();
      const region = $("suRegion").value;
      const ownerName = $("suOwner").value.trim();
      const contact = $("suContact").value.trim();
      if (!name) { showError("請輸入車隊名稱"); $("suName").focus(); return; }
      if (!ownerName) { showError("請輸入負責人／群主稱呼"); $("suOwner").focus(); return; }
      if (!contact) { showError("請輸入聯絡電話或 LINE ID"); $("suContact").focus(); return; }
      showError("");
      const btn = $("btnSignup");
      btn.disabled = true;
      btn.textContent = "開通中…";
      try {
        const fleet = await S.registerSelfServeFleet({ name, region, ownerName, contact });
        S.saveSelfSignup(fleet);
        try { sessionStorage.setItem("ride_just_created", fleet.id); } catch (_) {}
        if (window.FleetAuth) {
          FleetAuth.rememberRecent(fleet, "dispatch");
          FleetAuth.grant(fleet, { via: "owner" }); // 剛開通的群主在這支手機直接有派車權限
          const rd = $("btnResultDriver"); if (rd) rd.href = FleetAuth.driverHref(fleet.id);
        }
        showResult(fleet, false);
        S.vibrate([12, 50, 16]);
        S.playChime("claim");
      } catch (err) {
        console.error("self signup error:", err);
        showError("開通失敗：" + (err && err.message ? err.message : "請檢查網路後再試一次"));
      } finally {
        btn.disabled = false;
        btn.textContent = "免費立即開通我的車隊";
      }
    });
  }

  function boot() {
    bind();
    const saved = S.loadSelfSignup();
    if (saved && saved.id) showResult(saved, true);
  }

  boot();
})();
