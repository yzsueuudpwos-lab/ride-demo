/*
 * 一鍵接單 → 無聊派車 免重填自動加入（join.js，20261224b）
 * 網址 #join=<base64url JSON {n:稱呼, p:手機, pl:車號, c:車色車型}>。資料放在 # 後面，不會送到伺服器。
 */
(function () {
  "use strict";
  if (location.hash.indexOf("#join=") !== 0) return;
  var raw = location.hash.slice(6);
  history.replaceState(null, "", location.pathname + location.search); // 先把個資從網址列清掉

  var FLEET = "flt_b6bzj6";
  var TARGET = "driver.html?fleet=" + FLEET + "&tab=live";
  var clean = function (v, n) { return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, n); };
  var data;
  try {
    var bin = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    var bytes = Uint8Array.from(bin, function (c) { return c.charCodeAt(0); });
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (_) { return; }
  if (!data || typeof data !== "object") return;
  var name = clean(data.n, 20), phone = clean(data.p, 20).replace(/[^0-9+]/g, ""),
      plate = clean(data.pl, 12).toUpperCase().replace(/\s+/g, ""), car = clean(data.c, 30);
  // 進行中的派單：記下回接單頁的連結（只收自家接單網址）；結單則清掉
  var AKEY = "rideDemoActiveGoOrder_v1";
  var code = clean(data.ac, 6), back = String(data.ao || "");
  try {
    if (/^\d{4,6}$/.test(code) && /^https:\/\/mac-mini\.taild7e31a\.ts\.net\/go\/c\/\d{4,6}\?k=[A-Za-z0-9]{4,32}$/.test(back)) {
      localStorage.setItem(AKEY, JSON.stringify({ ao: back, ac: code, ap: clean(data.ap, 40), at: Date.now() }));
    } else if (data.ax) {
      var cur0 = JSON.parse(localStorage.getItem(AKEY) || "null");
      if (cur0 && cur0.ac === String(data.ax)) localStorage.removeItem(AKEY);
    }
  } catch (_) {}
  var alnum = plate.replace(/[^A-Z0-9]/g, "");
  if (alnum.length < 4) return;

  var m = car.match(/^(珍珠白|香檳金|鐵灰|深灰|淺灰|銀灰|深藍|寶藍|咖啡|白|黑|銀|灰|藍|紅|黃|綠|棕|金|橘|紫)色?\s*(.*)$/);
  var color = m ? m[1] : "", model = m ? m[2] : car;

  var get = function (k) { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { return null; } };
  var put = function (k, v) { try { localStorage.setItem(k, v); } catch (_) {} };

  // 名片（和即時活單共用）。同一台車保留原本填的抬頭、編號
  var old = get("rideDemoDriverCard_v1") || {};
  var same = String(old.plate || "").toUpperCase().replace(/[^A-Z0-9]/g, "") === alnum;
  var card = {
    title: same ? old.title || "" : "", driver: name || (same ? old.driver || "" : ""), no: same ? old.no || "" : "",
    model: model || (same ? old.model || "" : ""), plate: plate, color: color || (same ? old.color || "" : "")
  };
  put("rideDemoDriverCard_v1", JSON.stringify(card));

  var cover = document.createElement("div");
  cover.id = "joinCover";
  cover.setAttribute("role", "status");
  cover.style.cssText = "position:fixed;inset:0;z-index:99999;background:#f5f5f7;color:#1d1d1f;display:flex;align-items:center;justify-content:center;font:600 18px -apple-system,'PingFang TC',sans-serif";
  cover.textContent = "正在幫你登入無聊派車…";
  document.body.appendChild(cover);

  var remember = function (id) { put("multifleet_driver_id_v2_" + FLEET, id); };

  async function enroll() {
    var last4 = phone.replace(/\D/g, "").slice(-4);
    if (last4.length !== 4) return; // 沒留電話：名片照存，不建名冊
    var cfg = SyncStore.DEFAULT_FIREBASE_CONFIG;
    var app = firebase.apps.length ? firebase.apps[0] : firebase.initializeApp(cfg);
    var fleet = firebase.firestore(app).collection("fleets").doc(FLEET);
    var id = "drv-" + alnum.toLowerCase() + "-" + last4;
    var ref = fleet.collection("drivers").doc(id);
    var snap = await ref.get();
    var cur = snap.exists ? snap.data() : null;
    if (cur) remember(id);
    if (cur && cur.status === "suspended") return; // 被群主停權的人不能靠連結復權
    var now = Date.now();
    var rec = { id: id, fleetId: FLEET, plate: plate, phoneLast4: last4, phone: phone, status: "approved",
                cardPlate: plate, carModel: card.model, carColor: card.color, updatedAt: now };
    if (card.driver) rec.name = card.driver;
    if (!cur) Object.assign(rec, { name: card.driver || "司機", isDemo: false, canDispatch: false, createdAt: now });
    await ref.set(rec, { merge: true });
    remember(id);
  }

  var done = false;
  function go() { if (done) return; done = true; location.replace(TARGET); }
  var timer = setTimeout(go, 6000); // 雲端太慢或寫入失敗都不卡住
  enroll().catch(function (e) { console.warn("join failed:", e && e.code); })
    .then(function () { clearTimeout(timer); go(); });
})();
