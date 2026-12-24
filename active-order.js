/*
 * 無聊派車司機端「進行中的派單」置頂條（active-order.js，20261224b）
 * 資料由 join.js 從接單頁帶進來，只存在這支手機；4 小時後自動失效。
 */
(function () {
  "use strict";
  var KEY = "rideDemoActiveGoOrder_v1", TTL = 4 * 3600 * 1000;
  var SAFE = /^https:\/\/mac-mini\.taild7e31a\.ts\.net\/go\/c\/\d{4,6}\?k=[A-Za-z0-9]{4,32}$/;
  var box = document.getElementById("activeOrderBar");
  if (!box) return;
  var link = box.querySelector("a"), close = box.querySelector("button");
  function drop() { try { localStorage.removeItem(KEY); } catch (_) {} }
  function render() {
    var a = null;
    try { a = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (_) {}
    var ok = a && SAFE.test(a.ao) && /^\d{4,6}$/.test(a.ac) && typeof a.at === "number" && Date.now() - a.at < TTL;
    box.hidden = !ok;
    if (!ok) { if (a) drop(); return; }
    link.href = a.ao;
    link.textContent = "🚗 進行中的派單 " + a.ac + (a.ap ? "・" + a.ap : "") + " → 回到接單頁";
  }
  close.addEventListener("click", function () { drop(); box.hidden = true; });
  window.addEventListener("pageshow", render);
  window.addEventListener("storage", render);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) render(); });
  setInterval(render, 60000);
  render();
})();
