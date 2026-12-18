/*
 * v2.1 共用工具（shared.js）：三個獨立頁面 driver.html / fleet.html / admin.html 共用
 *  - 共用 UI 小工具（toast、提示音、複製、時間）
 *  - 車隊連結產生（固定正式網址）
 *  - 司機上線判斷（lastSeenAt 60 秒內）
 *  - Leaflet 未接單地圖
 */
(function (global) {
  "use strict";

  const SITE_BASE = "https://yzsueuudpwos-lab.github.io/ride-demo/";
  const ONLINE_WINDOW_MS = 60000;
  const HEARTBEAT_MS = 25000;
  const ACTIVE_STATUSES = ["assigned", "arrived", "onboard"];

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function vibrate(pattern) {
    try { if (navigator && typeof navigator.vibrate === "function") navigator.vibrate(pattern); } catch (_) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
  }

  let soundOn = true;
  function setSound(on) { soundOn = !!on; }
  function playChime(type) {
    if (!soundOn) return;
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

  function waitMinutes(ts) {
    if (!ts) return 0;
    return Math.max(0, Math.round((Date.now() - ts) / 60000));
  }

  function agoText(ts) {
    if (!ts) return "—";
    const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (s < 60) return s + " 秒前";
    if (s < 3600) return Math.round(s / 60) + " 分鐘前";
    if (s < 86400) return Math.round(s / 3600) + " 小時前";
    return Math.round(s / 86400) + " 天前";
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch (__) {}
      ta.remove();
    }
    showToast("已複製" + (label || "連結"));
    vibrate([10, 40, 14]);
  }

  function driverUrl(fleetId) { return SITE_BASE + "driver.html?fleet=" + encodeURIComponent(fleetId); }
  function fleetUrl(fleetId) { return SITE_BASE + "fleet.html?fleet=" + encodeURIComponent(fleetId); }
  const ADMIN_URL = SITE_BASE + "admin.html";

  function getFleetParam() {
    const f = new URLSearchParams(window.location.search).get("fleet");
    return f ? f.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") : "";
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

  // ===== 司機記憶（同一支手機記住已核准身分） =====
  function driverStorageKey(fleetId) { return "multifleet_driver_id_v2_" + fleetId; }
  function loadStoredDriverId(fleetId) {
    try { return localStorage.getItem(driverStorageKey(fleetId)) || null; } catch (_) { return null; }
  }
  function saveStoredDriverId(fleetId, driverId) {
    try {
      if (!driverId) localStorage.removeItem(driverStorageKey(fleetId));
      else localStorage.setItem(driverStorageKey(fleetId), driverId);
    } catch (_) {}
  }

  // ===== 上線判斷 =====
  function isDriverOnline(d) {
    if (!d || d.status !== "approved") return false;
    if (d.isOnline === false) return false;
    return typeof d.lastSeenAt === "number" && (Date.now() - d.lastSeenAt) < ONLINE_WINDOW_MS;
  }
  function isActiveStatus(s) { return ACTIVE_STATUSES.includes(s); }
  function isUnclaimed(o) { return o && o.status === "pending"; }

  function orderLatLng(o) {
    const lat = typeof o.pickupLat === "number" ? o.pickupLat : (typeof o.lat === "number" ? o.lat : null);
    const lng = typeof o.pickupLng === "number" ? o.pickupLng : (typeof o.lng === "number" ? o.lng : null);
    return (lat == null || lng == null) ? null : [lat, lng];
  }

  // ===== 台灣優先、多重備援底圖（v2.2 地圖修正）=====
  // 原本用 CARTO Voyager，現在 CARTO 圖磚會回傳「API KEY REQUIRED」浮水印的空白圖（HTTP 仍是 200，不會觸發 tileerror），
  // 所以改成：1) 內政部國土測繪中心 臺灣通用電子地圖 2) OpenStreetMap 3) CARTO（最後備援）
  const TILE_PROVIDERS = [
    {
      key: "nlsc", label: "台灣電子地圖",
      // NLSC WMTS 的順序是 {z}/{y}/{x}（列在前、行在後），已實測台北車站圖磚正確
      url: "https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}",
      opts: { maxZoom: 19, maxNativeZoom: 19, attribution: '&copy; 內政部國土測繪中心' }
    },
    {
      key: "osm", label: "OpenStreetMap",
      url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      opts: { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' }
    },
    {
      key: "carto", label: "簡潔版",
      url: "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png",
      opts: { maxZoom: 19, subdomains: "abcd", attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>' }
    }
  ];
  const TILE_STORE_KEY = "rideTileProvider";

  function attachResilientTiles(map) {
    let idx = 0;
    try {
      const saved = localStorage.getItem(TILE_STORE_KEY);
      const i = TILE_PROVIDERS.findIndex(p => p.key === saved);
      if (i >= 0) idx = i;
    } catch (e) {}
    let layer = null;
    let errors = 0;
    let loaded = 0;
    const autoFailed = {};

    const SwitchBtn = L.Control.extend({
      options: { position: "topright" },
      onAdd: function () {
        const wrap = L.DomUtil.create("div", "leaflet-bar map-tile-switch");
        const btn = L.DomUtil.create("button", "map-tile-switch-btn", wrap);
        btn.type = "button";
        btn.id = (map.getContainer().id || "map") + "TileSwitch";
        btn.title = "切換底圖";
        L.DomEvent.disableClickPropagation(wrap);
        L.DomEvent.disableScrollPropagation(wrap);
        L.DomEvent.on(btn, "click", function (e) {
          L.DomEvent.preventDefault(e);
          setProvider((idx + 1) % TILE_PROVIDERS.length, true);
        });
        this._btn = btn;
        return wrap;
      }
    });
    const ctl = new SwitchBtn();
    ctl.addTo(map);

    function updateLabel() {
      if (ctl._btn) {
        ctl._btn.textContent = "🗺️ " + TILE_PROVIDERS[idx].label + "・切換底圖";
        ctl._btn.setAttribute("data-provider", TILE_PROVIDERS[idx].key);
      }
      map.getContainer().setAttribute("data-tile-provider", TILE_PROVIDERS[idx].key);
    }

    function setProvider(i, manual) {
      idx = i;
      errors = 0;
      loaded = 0;
      if (layer) { map.removeLayer(layer); layer = null; }
      const p = TILE_PROVIDERS[idx];
      layer = L.tileLayer(p.url, Object.assign({}, p.opts));
      const myLayer = layer;
      layer.on("tileerror", function () {
        if (myLayer !== layer) return;
        errors++;
        if ((errors >= 3 && loaded === 0) || errors >= 6) autoSwitch();
      });
      layer.on("tileload", function () { if (myLayer === layer) loaded++; });
      layer.addTo(map);
      if (manual) { try { localStorage.setItem(TILE_STORE_KEY, p.key); } catch (e) {} }
      updateLabel();
    }

    function autoSwitch() {
      autoFailed[TILE_PROVIDERS[idx].key] = true;
      for (let k = 1; k < TILE_PROVIDERS.length; k++) {
        const j = (idx + k) % TILE_PROVIDERS.length;
        if (!autoFailed[TILE_PROVIDERS[j].key]) { setProvider(j, false); return; }
      }
    }

    setProvider(idx, false);
    return { setProvider, current: () => TILE_PROVIDERS[idx].key };
  }

  function keepMapSized(map, el) {
    const fix = () => { try { map.invalidateSize({ pan: false }); } catch (e) {} };
    setTimeout(fix, 150);
    setTimeout(fix, 600);
    setTimeout(fix, 1500);
    window.addEventListener("resize", fix);
    window.addEventListener("orientationchange", () => setTimeout(fix, 300));
    window.addEventListener("pageshow", fix);
    if (typeof ResizeObserver !== "undefined") {
      try { new ResizeObserver(fix).observe(el); } catch (e) {}
    }
    return fix;
  }

  // ===== Leaflet 未接單地圖 =====
  function createUnclaimedMap(el, center, zoom) {
    const map = L.map(el, { zoomControl: false, attributionControl: true }).setView(center, zoom || 13);
    const tiles = attachResilientTiles(map);
    L.control.zoom({ position: "bottomright" }).addTo(map);
    const layer = L.layerGroup().addTo(map);
    let lastKey = "";
    let userMoved = false;
    map.on("dragstart zoomstart", () => { userMoved = false; });

    function render(orders, opts) {
      opts = opts || {};
      const key = orders.map(o => [o.id, o.status, o.storefrontSign, o.fare, o.reassignedCount, Math.round(waitMinutes(o.createdAt))].join("|")).join(";") + "#" + (opts.showFleet ? "f" : "");
      if (key === lastKey) return;
      lastKey = key;
      layer.clearLayers();
      const pts = [];
      orders.forEach(o => {
        const ll = orderLatLng(o);
        if (!ll) return;
        pts.push(ll);
        const sign = o.storefrontSign || o.pickup || "上車點";
        const fleetTag = opts.showFleet && o.fleetName ? '<span class="pin-fleet">' + escapeHtml(o.fleetName) + '</span>' : "";
        const icon = L.divIcon({
          className: "custom-div-icon",
          html: '<div class="pin-unclaimed" data-pin-order="' + escapeHtml(o.id) + '"><span class="pin-pulse"></span>🏪 ' + fleetTag + escapeHtml(sign.slice(0, 14)) + (o.fare ? ' <b>$' + escapeHtml(o.fare) + '</b>' : "") + '</div>',
          iconSize: [0, 0],
          iconAnchor: [0, 0]
        });
        const m = L.marker(ll, { icon, keyboard: false, zIndexOffset: 300 }).addTo(layer);
        const popup = '<div class="unclaimed-popup" data-popup-order="' + escapeHtml(o.id) + '">' +
          (opts.showFleet && o.fleetName ? '<div class="popup-fleet">🚕 ' + escapeHtml(o.fleetName) + '</div>' : "") +
          '<div class="popup-sign"><span>🏪 看招牌停車</span><b>' + escapeHtml(sign) + '</b></div>' +
          '<div class="popup-row">📍 ' + escapeHtml(o.pickup) + '</div>' +
          '<div class="popup-row">🏁 ' + escapeHtml(o.dest) + '</div>' +
          '<div class="popup-row">💰 ' + (o.fare ? "NT$ " + escapeHtml(o.fare) : "跳錶／面議") + ' ・ ⏱ 已等 ' + waitMinutes(o.createdAt) + ' 分鐘</div>' +
          (o.reassignedCount > 0 ? '<div class="popup-row" style="color:#fda4af;">🔁 第 ' + o.reassignedCount + ' 次重派</div>' : "") +
          (opts.allowCancel ? '<button type="button" class="btn btn-danger btn-sm popup-cancel" data-customer-cancel-order="' + escapeHtml(o.id) + '" data-fleet="' + escapeHtml(o.fleetId) + '">✖ 客人取消</button>' : "") +
          '</div>';
        m.bindPopup(popup, { closeButton: true, maxWidth: 280, className: "unclaimed-popup-wrap" });
      });
      if (pts.length && !userMoved) {
        if (pts.length === 1) map.setView(pts[0], 15, { animate: true });
        else map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: 15, animate: true });
      } else if (!pts.length && opts.fallbackCenter) {
        map.setView(opts.fallbackCenter, zoom || 13);
      }
    }

    const fix = keepMapSized(map, el);
    return { map, render, tiles, invalidate: () => setTimeout(fix, 60) };
  }


  // ===== v2.2 車隊免費自助申請（index.html）與總管停用／恢復（admin.html）=====
  const SELF_SIGNUP_KEY = "ride_self_signup_v22";
  const REGION_CENTER_FALLBACK = { lat: 24.5, lng: 120.9, label: "台灣" };

  function randomFleetSuffix(len) {
    const chars = "abcdefghjkmnpqrstuvwxyz23456789"; // 去掉容易看錯的 i l o 0 1
    let out = "";
    const buf = new Uint32Array(len);
    if (global.crypto && global.crypto.getRandomValues) global.crypto.getRandomValues(buf);
    else for (let i = 0; i < len; i++) buf[i] = Math.floor(Math.random() * 1e9);
    for (let i = 0; i < len; i++) out += chars[buf[i] % chars.length];
    return out;
  }

  function getDb() {
    const cfg = SyncStore.DEFAULT_FIREBASE_CONFIG;
    const app = firebase.apps.length ? firebase.apps[0] : firebase.initializeApp(cfg);
    return firebase.firestore(app);
  }

  /** 自助開通：產生不重複的 flt_xxxxxx 代碼並寫入 fleets/{id}（欄位沿用既有 id/name/city/contact/phone/driverCenter/createdAt） */
  async function registerSelfServeFleet({ name, region, ownerName, contact }) {
    const db = getDb();
    const cleanName = String(name || "").trim().slice(0, 80);
    if (!cleanName) throw new Error("請輸入車隊名稱");
    const city = String(region || "台北市").trim();
    const centers = SyncStore.CITY_CENTERS || {};
    let fleetId = "";
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = "flt_" + randomFleetSuffix(6);
      const snap = await db.collection("fleets").doc(candidate).get();
      if (!snap.exists) { fleetId = candidate; break; }
    }
    if (!fleetId) throw new Error("產生車隊代碼失敗，請再試一次");
    const owner = String(ownerName || "").trim();
    const fleet = {
      id: fleetId,
      name: cleanName,
      city: city,
      contact: owner || "車隊群主",
      phone: String(contact || "").trim(),
      driverCenter: centers[city] || REGION_CENTER_FALLBACK,
      region: city,
      ownerName: owner,
      contactInfo: String(contact || "").trim(),
      plan: "free",
      status: "active",
      selfRegistered: true,
      createdAt: Date.now(),
      createdAtServer: firebase.firestore.FieldValue.serverTimestamp()
    };
    await db.collection("fleets").doc(fleetId).set(fleet);
    return Object.assign({}, fleet, { createdAtServer: null });
  }

  /** 總管停用／恢復車隊 */
  async function setFleetStatus(fleetId, status) {
    if (status !== "active" && status !== "disabled") throw new Error("狀態不正確");
    await getDb().collection("fleets").doc(fleetId).update({ status: status, statusUpdatedAt: Date.now() });
  }

  function saveSelfSignup(fleet) {
    try {
      localStorage.setItem(SELF_SIGNUP_KEY, JSON.stringify({
        id: fleet.id, name: fleet.name, region: fleet.region || fleet.city, ownerName: fleet.ownerName || "", savedAt: Date.now()
      }));
    } catch (_) {}
  }
  function loadSelfSignup() {
    try { const raw = localStorage.getItem(SELF_SIGNUP_KEY); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  function clearSelfSignup() {
    try { localStorage.removeItem(SELF_SIGNUP_KEY); } catch (_) {}
  }

  function driverInviteMessage(fleetName, fleetId) {
    return "【" + fleetName + "】開始使用新的即時派單系統囉！\n" +
      "🚕 司機請點下面連結，填暱稱、車牌、手機後四碼申請：\n" +
      driverUrl(fleetId) + "\n" +
      "群主通過一次後，以後打開就直接上線接單，免裝 App。";
  }

  function formatDateTime(ts) {
    if (!ts) return "—";
    if (typeof ts === "object" && typeof ts.toMillis === "function") ts = ts.toMillis();
    const d = new Date(ts);
    if (isNaN(d.getTime())) return "—";
    const p = n => String(n).padStart(2, "0");
    return d.getFullYear() + "/" + p(d.getMonth() + 1) + "/" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  global.RideShared = {
    SITE_BASE, ONLINE_WINDOW_MS, HEARTBEAT_MS, ACTIVE_STATUSES, ADMIN_URL,
    $, escapeHtml, vibrate, showToast, setSound, playChime, haversineKm, formatTime, waitMinutes, agoText,
    copyText, driverUrl, fleetUrl, getFleetParam, googleNavUrl, streetViewUrl,
    loadStoredDriverId, saveStoredDriverId, isDriverOnline, isActiveStatus, isUnclaimed, orderLatLng,
    createUnclaimedMap, TILE_PROVIDERS,
    registerSelfServeFleet, setFleetStatus, saveSelfSignup, loadSelfSignup, clearSelfSignup, driverInviteMessage, formatDateTime
  };
})(window);
