/*
 * 司機端「即時活單」分頁（預覽版）
 *  - 導覽「車隊派單｜即時活單」：免密碼、免邀請碼；不改 driver.js 的車隊／登入流程
 *  - 每 5 秒讀 Mac mini /dispatch/api/live（可用 ?api= 覆寫）；展開原文時不重畫，收合後補更新
 *  - 沒帶 ?fleet= 時預設直接開「即時活單」；帶 ?tab=live / ?tab=fleet 可指定
 */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const qs = new URLSearchParams(location.search);
  const API = qs.get("api") || "https://mac-mini.taild7e31a.ts.net/dispatch/api/live";
  const FILTERS = ["全部", "雙北", "桃園", "機場", "即時單", "預約單"];
  const st = { tab: "fleet", filter: "全部", showGone: true, goneCollapsed: true, live: null, open: new Set(), err: false, loading: true, lastOk: null };
  let pending = false, timer = null;

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const rawHtml = (s) => esc(s).replace(/[\u2B07\u2935\u21E9]\uFE0F?|[\u21A3\u27A5]|➺\s*➺?\s*➤/g, "↓");

  function agoLabel(sec) {
    if (sec == null) return "";
    if (sec < 15) return "剛刷過";
    if (sec < 60) return sec + "秒前";
    const m = Math.floor(sec / 60);
    if (m < 60) return m + "分前";
    return Math.floor(m / 60) + "小時前";
  }
  function match(o, f) {
    if (f === "全部") return true;
    if (f === "即時單" || f === "預約單") return o.kind === f;
    return (o.areas || []).includes(f);
  }

  // ===== 分頁切換 =====
  function setTab(tab, push) {
    st.tab = tab === "live" ? "live" : "fleet";
    document.body.classList.toggle("dtab-live", st.tab === "live");
    $("driverTabs").dataset.tab = st.tab;
    document.querySelectorAll("#driverTabs button").forEach(b => {
      const on = b.dataset.dtab === st.tab;
      b.classList.toggle("on", on); b.setAttribute("aria-selected", String(on));
    });
    $("driverLiveShell").hidden = st.tab !== "live";
    if (push) {
      try {
        const u = new URL(location.href);
        u.searchParams.set("tab", st.tab);
        history.replaceState(null, "", u.pathname + u.search + u.hash);
      } catch (_) {}
    }
    if (st.tab === "live") { refresh(true); startTimer(); }
    else { stopTimer(); setTimeout(() => window.dispatchEvent(new Event("resize")), 60); } // 讓地圖重新量尺寸
  }
  function startTimer() { if (!timer) timer = setInterval(() => refresh(false), 5000); }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

  // ===== 畫面 =====
  function card(o) {
    const gone = o.status === "已消失";
    const open = st.open.has(o.key);
    const tags = [];
    if (o.time) tags.push('<span class="dl-t book">預約 ' + esc(o.time) + '</span>');
    else if (o.time_word && o.time_word !== "現在") tags.push('<span class="dl-t book">' + esc(o.time_word) + '</span>');
    else tags.push('<span class="dl-t">即時</span>');
    if (o.amount) tags.push('<span class="dl-t money">$' + esc(o.amount) + '</span>');
    if (o.pax) tags.push('<span class="dl-t">' + esc(o.pax) + '</span>');
    (o.notes || []).forEach(n => tags.push('<span class="dl-t">' + esc(n) + '</span>'));
    (o.areas || []).forEach(a => tags.push('<span class="dl-t area">' + esc(a) + '</span>'));
    const seen = agoLabel(o.age_sec) + " · 刷" + o.seen_count + "次";
    const last = (o.last_seen_at || "").slice(11, 19);
    return '<article class="dl-card' + (gone ? " gone" : "") + '" data-key="' + esc(o.key) + '">' +
      '<div class="dl-row1"><span class="dl-dot" aria-hidden="true"></span><span class="dl-fleet">' + esc(o.fleet) + '</span>' +
        '<span class="dl-ago">' + esc(seen) + '</span></div>' +
      (o.rate_label ? '<div><span class="dl-rate">' + esc(o.rate_label) + '</span></div>' : "") +
      '<div class="dl-pick">' + esc(o.pickup || "（未寫上車點）") + '</div>' +
      (o.dropoff ? '<div class="dl-drop"><span class="arr">↓</span><span>' + esc(o.dropoff) + '</span></div>' : '<div class="dl-drop nodrop">（未寫下車點）</div>') +
      '<div class="dl-tags">' + tags.join("") + '</div>' +
      '<div class="dl-foot"><span class="dl-status">' + (gone ? "已消失" : "喊單中") + '</span>' +
        '<div class="dl-acts"><button type="button" class="dl-rawbtn" aria-expanded="' + open + '" data-raw="' + esc(o.key) + '">查看原文<span class="cv">▼</span></button>' +
        (!gone && o.claim_text ? '<button type="button" class="dl-claim" data-claim="' + esc(o.key) + '">複製並開 LINE</button>' : "") +
        '</div></div>' +
      '<div class="dl-rawbox' + (open ? " open" : "") + '"><div>' +
        '<div class="dl-rawh">原文第 ' + esc(o.latest_raw_id) + ' 則 · ' + esc(last) + ' · 共出現 ' + esc((o.raw_ids || []).length) + ' 次</div>' +
        '<div class="dl-rawtext">' + rawHtml(o.raw_text) + '</div></div></div>' +
    '</article>';
  }

  function render() {
    const d = st.live;
    $("dlError").hidden = !st.err;
    if (!d) {
      $("dlList").innerHTML = st.loading && !st.err ? '<div class="dl-skel"></div><div class="dl-skel"></div><div class="dl-skel"></div>' : "";
      return;
    }
    $("dlLiveN").textContent = d.live_count;
    $("dlGoneN").textContent = d.gone_count;
    $("dtabLiveN").textContent = d.live_count;
    $("dtabLiveN").hidden = false;
    const t = (d.ref_time || "").slice(11, 19);
    $("dlSub").textContent = (st.err ? "更新暫停 · 顯示 " : "每 5 秒自動更新 · ") + (st.lastOk || t) + (st.err ? " 的資料" : " 更新");
    $("dlChips").innerHTML = FILTERS.map(f => {
      const n = d.orders.filter(o => o.status === "喊單中" && match(o, f)).length;
      return '<button type="button" class="dl-chip' + (st.filter === f ? " on" : "") + '" data-f="' + f + '">' + f + '<span class="n">' + n + '</span></button>';
    }).join("");
    const live = d.orders.filter(o => o.status === "喊單中" && match(o, st.filter));
    const gone = d.orders.filter(o => o.status === "已消失" && match(o, st.filter));
    $("dlFilterInfo").textContent = st.filter === "全部" ? "" : st.filter + "：喊單中 " + live.length + " 筆";
    let h = '<div class="dl-sec"><span>喊單中 ' + live.length + ' 筆</span></div>';
    h += live.length ? live.map(card).join("") : '<div class="dl-empty">目前沒有符合的喊單</div>';
    if (st.showGone) {
      h += '<div class="dl-sec"><span>已消失 ' + gone.length + ' 筆</span><button type="button" id="dlCollapseGone">' + (st.goneCollapsed ? "展開" : "收合") + '</button></div>';
      if (!st.goneCollapsed) h += gone.map(card).join("");
    }
    $("dlList").innerHTML = h;
  }

  async function refresh(force) {
    if (st.tab !== "live" && !force) return;
    if (!force && st.open.size > 0) { pending = true; return; }
    try {
      const ctl = new AbortController();
      const to = setTimeout(() => ctl.abort(), 8000);
      const r = await fetch(API, { cache: "no-store", signal: ctl.signal });
      clearTimeout(to);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      if (!d || !Array.isArray(d.orders)) throw new Error("bad json");
      st.live = d; st.err = false; st.loading = false;
      st.lastOk = new Date().toLocaleTimeString("zh-TW", { hour12: false });
      pending = false;
      render();
    } catch (e) {
      st.err = true; st.loading = false;
      render();
    }
  }

  // ===== 複製並開 LINE =====
  let toastTimer = null;
  function toast(msg) {
    const t = $("toast"); if (!t) return;
    t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 2000);
  }
  function fallbackCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text; ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px";
    document.body.appendChild(ta);
    const sel = window.getSelection();
    const saved = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
    document.body.removeChild(ta);
    if (saved && sel) { sel.removeAllRanges(); sel.addRange(saved); }
    return ok;
  }
  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
    }
    return fallbackCopy(text);
  }
  function openLine() {
    if (qs.get("noline") === "1") return; // 預覽測試用
    try { window.location.href = "line://"; } catch (_) {}
  }
  async function claim(btn) {
    const o = st.live && st.live.orders.find(x => x.key === btn.dataset.claim);
    if (!o || !o.claim_text) return;
    const ok = await copyText(o.claim_text);
    if (ok) { toast("已複製「" + o.claim_text + "」，開啟 LINE 中…"); setTimeout(openLine, 180); }
    else toast("複製失敗，請長按文字手動複製：" + o.claim_text);
  }

  document.addEventListener("click", (e) => {
    const tb = e.target.closest("#driverTabs button[data-dtab]");
    if (tb) { setTab(tb.dataset.dtab, true); window.scrollTo({ top: 0 }); return; }
    const cb = e.target.closest(".dl-claim");
    if (cb) { claim(cb); return; }
    const chip = e.target.closest(".dl-chip[data-f]");
    if (chip) { st.filter = chip.dataset.f; render(); return; }
    const rb = e.target.closest(".dl-rawbtn");
    if (rb) {
      const k = rb.dataset.raw, box = rb.closest(".dl-card").querySelector(".dl-rawbox");
      const open = !st.open.has(k);
      if (open) st.open.add(k); else st.open.delete(k);
      box.classList.toggle("open", open); rb.setAttribute("aria-expanded", String(open));
      if (!open && pending) refresh(true);
      return;
    }
    if (e.target.closest("#dlCollapseGone")) { st.goneCollapsed = !st.goneCollapsed; render(); return; }
    if (e.target.closest("#dlRetry")) { st.loading = true; render(); refresh(true); }
  });
  $("dlShowGone").addEventListener("change", (e) => { st.showGone = e.target.checked; render(); });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopTimer();
    else if (st.tab === "live") { refresh(true); startTimer(); }
  });

  // 背景先抓一次，讓分頁上的數字先出來
  const wantTab = qs.get("tab");
  const hasFleet = !!(qs.get("fleet") || "").trim();
  const initial = wantTab === "live" || wantTab === "fleet" ? wantTab : (hasFleet ? "fleet" : "live");
  fetch(API, { cache: "no-store" }).then(r => r.ok ? r.json() : null).then(d => {
    if (d && Array.isArray(d.orders) && !st.live) { st.live = d; st.loading = false; $("dtabLiveN").textContent = d.live_count; $("dtabLiveN").hidden = false; if (st.tab === "live") render(); }
  }).catch(() => {});
  setTab(initial, false);
  if (initial !== "live") render();
})();
