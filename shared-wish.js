/* 宇智速共用許願池（派車系統）｜Firebase taipei-help-2026 / Firestore wishes
   - 用 ES module 版 SDK 11.6.1 的獨立具名 App「yzsu-shared-wish」，與本站 compat 10.14.1 的 yzsu-ride-2026 完全分開。
   - 入口：頁面上任何帶 data-ride-wish 的按鈕／連結。
   - 分類：💡 許願／建議（category "wish"）、🤝 合作洽談（category "collab"）。 */
(function () {
  "use strict";
  if (window.YZSU_SHARED_WISH) return;
  var FB_CONFIG = {
    apiKey: "AIzaSyA1crUAoFHXy0S2WAGe1cOjyAs2CtcQtns",
    authDomain: "taipei-help-2026.firebaseapp.com",
    projectId: "taipei-help-2026",
    storageBucket: "taipei-help-2026.firebasestorage.app",
    messagingSenderId: "291934584307",
    appId: "1:291934584307:web:3f46dabad3ba16a29f6686"
  };
  var APP_NAME = "yzsu-shared-wish";
  var SITE = "派車系統";
  var LINE_URL = "https://lin.ee/sp7xKD6";
  var RM = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var dbPromise = null;

  function getDb() {
    if (!dbPromise) {
      dbPromise = Promise.all([
        import("https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js"),
        import("https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js")
      ]).then(function (mods) {
        var appMod = mods[0], fsMod = mods[1];
        var existing = appMod.getApps().find(function (a) { return a.name === APP_NAME; });
        var app = existing || appMod.initializeApp(FB_CONFIG, APP_NAME);
        return { db: fsMod.getFirestore(app), fs: fsMod };
      }).catch(function (err) { dbPromise = null; throw err; });
    }
    return dbPromise;
  }

  async function submitWish(opts) {
    var wishText = String((opts && opts.wish) || "").trim();
    if (!wishText) throw new Error("請先填寫內容");
    if (wishText.length > 1000) wishText = wishText.slice(0, 1000);
    var contact = String((opts && opts.contact) || "").trim().slice(0, 120);
    var category = (opts && opts.category) === "collab" ? "collab" : "wish";
    var ctx = await getDb();
    return ctx.fs.addDoc(ctx.fs.collection(ctx.db, "wishes"), {
      site: SITE,
      siteUrl: window.location.href,
      wish: wishText,
      contact: contact,
      category: category,
      isPublic: false,
      createdAt: ctx.fs.serverTimestamp()
    });
  }

  window.YZSU_SHARED_WISH = { LINE_URL: LINE_URL, SITE: SITE, submitWish: submitWish, getDb: getDb };

  /* ---------------- 介面 ---------------- */
  var COPY = {
    wish: {
      lead: "用起來有哪裡不順、想要什麼新功能，都可以寫給宇智速。",
      label: "想許願的東西／建議",
      ph: "例如：希望司機端可以顯示預估車資；派單時可以記住常用地址",
      contactLabel: "聯絡方式",
      contactSmall: "選填，想收到回覆再填",
      contactPh: "LINE ID、電話或 Email",
      send: "送出許願",
      empty: "請先寫下想許願的東西或建議",
      done: "收到你的許願了！宇智速會認真看每一則建議。"
    },
    collab: {
      lead: "想跟宇智速合作嗎？寫下你的合作想法，建議留下聯絡方式，方便我們回覆你。",
      label: "合作洽談留言",
      ph: "想討論車隊導入、客製功能、異業合作或其他想法，歡迎留言…",
      contactLabel: "聯絡方式",
      contactSmall: "建議填寫 LINE ID、電話或 Email，方便我們聯繫您",
      contactPh: "LINE ID、電話或 Email",
      send: "送出合作留言",
      empty: "請先寫下你的合作想法",
      done: "收到你的合作洽談留言了！宇智速會盡快聯繫你。"
    }
  };

  var CSS = [
    ".rw-entry{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:8px 16px;border-radius:999px;border:1px solid var(--border,rgba(148,163,184,.18));background:rgba(255,255,255,.04);color:var(--text,#f1f5f9);font:600 14px/1.2 inherit;font-family:inherit;cursor:pointer;text-decoration:none;transition:transform .15s cubic-bezier(.22,1,.36,1),background .2s}",
    ".rw-entry:active{transform:scale(.96)}",
    ".rw-entry-sm{min-height:34px;padding:6px 11px;font-size:13px;white-space:nowrap}",
    ".rw-card{margin:18px 0 0;padding:20px 18px;border-radius:var(--radius,18px);border:1px solid var(--border,rgba(148,163,184,.18));background:var(--card,#151f32);text-align:center}",
    ".rw-card h3{margin:0 0 6px;font-size:17px;color:var(--text,#f1f5f9)}",
    ".rw-card p{margin:0 0 14px;font-size:14px;line-height:1.6;color:var(--text-sub,#94a3b8)}",
    ".rw-foot-link{display:inline-block;margin-top:8px;padding:6px 4px;border:0;background:none;color:var(--text-sub,#94a3b8);font:500 13px/1.4 inherit;font-family:inherit;text-decoration:underline;text-underline-offset:3px;cursor:pointer}",
    ".rw-driver-foot{padding:18px 16px calc(18px + env(safe-area-inset-bottom));text-align:center}",
    ".rw-backdrop{position:fixed;inset:0;z-index:1200;display:flex;align-items:flex-end;justify-content:center;background:rgba(2,6,23,.62);opacity:0;transition:opacity .25s cubic-bezier(.22,1,.36,1)}",
    ".rw-backdrop.rw-open{opacity:1}",
    ".rw-sheet{width:100%;max-width:520px;max-height:92vh;max-height:92dvh;display:flex;flex-direction:column;overflow:hidden;border-radius:22px 22px 0 0;border:1px solid var(--border,rgba(148,163,184,.18));border-bottom:0;background:var(--bg-elev,#111827);color:var(--text,#f1f5f9);box-shadow:0 -12px 40px rgba(2,6,23,.55);transform:translateY(100%);transition:transform .32s cubic-bezier(.22,1,.36,1);font-family:inherit}",
    ".rw-open .rw-sheet{transform:translateY(0)}",
    ".rw-backdrop.rw-closing{opacity:0;transition-duration:.15s}",
    ".rw-closing .rw-sheet{transform:translateY(100%);transition-duration:.15s}",
    "@media (min-width:720px){.rw-backdrop{align-items:center;padding:20px}.rw-sheet{border-radius:22px;border-bottom:1px solid var(--border,rgba(148,163,184,.18))}.rw-sheet{transform:translateY(24px) scale(.98)}.rw-open .rw-sheet{transform:none}}",
    ".rw-grip{width:40px;height:5px;margin:9px auto 2px;border-radius:999px;background:rgba(148,163,184,.35)}",
    ".rw-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 18px 10px}",
    ".rw-head h2{margin:0;font-size:19px;font-weight:800}",
    ".rw-close{width:36px;height:36px;border-radius:50%;border:1px solid var(--border,rgba(148,163,184,.18));background:rgba(255,255,255,.04);color:var(--text-sub,#94a3b8);font-size:16px;cursor:pointer}",
    ".rw-seg{position:relative;display:grid;grid-template-columns:1fr 1fr;gap:4px;margin:0 18px 12px;padding:4px;border-radius:14px;background:rgba(2,6,23,.45);border:1px solid var(--border,rgba(148,163,184,.18))}",
    ".rw-seg button{position:relative;z-index:1;min-height:44px;border:0;border-radius:11px;background:transparent;color:var(--text-sub,#94a3b8);font:700 15px/1.2 inherit;font-family:inherit;cursor:pointer;transition:color .25s cubic-bezier(.22,1,.36,1)}",
    ".rw-seg button[aria-selected=true]{color:#0b1120}",
    ".rw-pill{position:absolute;z-index:0;top:4px;bottom:4px;left:4px;width:calc(50% - 6px);border-radius:11px;background:var(--amber,#f59e0b);transition:transform .3s cubic-bezier(.22,1,.36,1)}",
    ".rw-seg[data-on=collab] .rw-pill{transform:translateX(calc(100% + 4px))}",
    ".rw-body{flex:1 1 auto;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;padding:0 18px calc(18px + env(safe-area-inset-bottom))}",
    ".rw-lead{margin:0 0 12px;font-size:14px;line-height:1.6;color:var(--text-sub,#94a3b8)}",
    ".rw-label{display:block;margin:10px 0 6px;font-size:14px;font-weight:700}",
    ".rw-label small{display:block;margin-top:2px;font-weight:400;font-size:12.5px;color:var(--text-muted,#64748b)}",
    ".rw-in{display:block;width:100%;box-sizing:border-box;min-height:48px;padding:0 14px;border-radius:12px;border:1px solid var(--border,rgba(148,163,184,.18));background:rgba(2,6,23,.35);color:var(--text,#f1f5f9);font:16px/1.4 inherit;font-family:inherit;outline:none}",
    ".rw-in:focus{border-color:var(--border-strong,rgba(245,158,11,.45))}",
    "textarea.rw-in{min-height:120px;padding:12px 14px;resize:none;line-height:1.55}",
    ".rw-count{margin:4px 0 0;text-align:right;font-size:12px;color:var(--text-muted,#64748b)}",
    ".rw-err{margin:8px 0 0;font-size:14px;color:#fda4af}",
    ".rw-send{display:block;width:100%;min-height:50px;margin-top:14px;border:0;border-radius:14px;background:var(--amber,#f59e0b);color:#0b1120;font:800 16px/1.2 inherit;font-family:inherit;cursor:pointer;transition:transform .15s cubic-bezier(.34,1.4,.64,1)}",
    ".rw-send:active{transform:scale(.97)}",
    ".rw-send[disabled]{opacity:.6;cursor:default}",
    ".rw-line{display:flex;align-items:center;justify-content:center;gap:6px;min-height:46px;margin-top:12px;border-radius:14px;border:1px solid rgba(6,199,85,.45);background:rgba(6,199,85,.10);color:#d1fae5;font:700 15px/1.2 inherit;font-family:inherit;text-decoration:none}",
    ".rw-note{margin:10px 0 0;text-align:center;font-size:12px;color:var(--text-muted,#64748b)}",
    ".rw-done{padding:18px 4px 6px;text-align:center}",
    ".rw-done .rw-check{width:64px;height:64px;margin:0 auto 14px}",
    ".rw-done svg circle{fill:rgba(16,185,129,.14)}",
    ".rw-done svg path{fill:none;stroke:#34d399;stroke-width:4;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:40;stroke-dashoffset:40;animation:rwDraw .45s .15s cubic-bezier(.22,1,.36,1) forwards}",
    "@keyframes rwDraw{to{stroke-dashoffset:0}}",
    ".rw-done p{margin:0 0 16px;font-size:17px;font-weight:700;line-height:1.6}",
    ".rw-again{min-height:44px;padding:0 18px;border-radius:12px;border:1px solid var(--border,rgba(148,163,184,.18));background:rgba(255,255,255,.04);color:var(--text,#f1f5f9);font:600 15px/1 inherit;font-family:inherit;cursor:pointer}",
    "@media (prefers-reduced-motion: reduce){.rw-backdrop,.rw-sheet,.rw-pill,.rw-seg button,.rw-entry,.rw-send{transition:none!important}.rw-done svg path{animation:none;stroke-dashoffset:0}}"
  ].join("\n");

  var st = { cat: "wish", sending: false, backdrop: null, trigger: null, prevFocus: null };
  var draft = { wish: { wish: "", contact: "" }, collab: { wish: "", contact: "" } };

  function injectCss() {
    if (document.getElementById("rw-style")) return;
    var s = document.createElement("style"); s.id = "rw-style"; s.textContent = CSS; document.head.appendChild(s);
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function build() {
    if (st.backdrop) return;
    injectCss();
    var b = document.createElement("div");
    b.className = "rw-backdrop"; b.id = "rwBackdrop"; b.hidden = true;
    b.innerHTML =
      '<div class="rw-sheet" role="dialog" aria-modal="true" aria-labelledby="rwTitle">' +
        '<div class="rw-grip" aria-hidden="true"></div>' +
        '<div class="rw-head"><h2 id="rwTitle">💬 宇智速許願池</h2><button type="button" class="rw-close" id="rwClose" aria-label="關閉">✕</button></div>' +
        '<div class="rw-seg" id="rwSeg" role="tablist" data-on="wish"><span class="rw-pill" aria-hidden="true"></span>' +
          '<button type="button" role="tab" data-cat="wish" aria-selected="true">💡 許願／建議</button>' +
          '<button type="button" role="tab" data-cat="collab" aria-selected="false">🤝 合作洽談</button>' +
        '</div>' +
        '<div class="rw-body" id="rwBody"></div>' +
      '</div>';
    document.body.appendChild(b);
    st.backdrop = b;
    b.addEventListener("click", function (e) { if (e.target === b) close(); });
    b.querySelector("#rwClose").addEventListener("click", close);
    b.querySelectorAll("#rwSeg [data-cat]").forEach(function (btn) {
      btn.addEventListener("click", function () { setCat(btn.getAttribute("data-cat")); });
    });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape" && st.backdrop && !st.backdrop.hidden) close(); });
  }

  function saveDraft() {
    var w = document.getElementById("rwWish"), c = document.getElementById("rwContact");
    if (w) draft[st.cat].wish = w.value;
    if (c) draft[st.cat].contact = c.value;
  }

  function renderForm() {
    var c = COPY[st.cat], d = draft[st.cat];
    document.getElementById("rwBody").innerHTML =
      '<p class="rw-lead" id="rwLead">' + esc(c.lead) + '</p>' +
      '<label class="rw-label" for="rwWish" id="rwWishLabel">' + esc(c.label) + '</label>' +
      '<textarea class="rw-in" id="rwWish" maxlength="1000" placeholder="' + esc(c.ph) + '"></textarea>' +
      '<p class="rw-count"><span id="rwCount">0</span>/1000</p>' +
      '<label class="rw-label" for="rwContact" id="rwContactLabel">' + esc(c.contactLabel) + '<small id="rwContactSmall">' + esc(c.contactSmall) + '</small></label>' +
      '<input class="rw-in" id="rwContact" type="text" maxlength="120" placeholder="' + esc(c.contactPh) + '">' +
      '<p class="rw-err" id="rwErr" hidden></p>' +
      '<button type="button" class="rw-send" id="rwSend">' + esc(c.send) + '</button>' +
      '<a class="rw-line" id="rwLine" href="' + LINE_URL + '" target="_blank" rel="noopener">💬 直接聯繫宇智速官方 LINE</a>' +
      '<p class="rw-note">留言只會送到宇智速，不會公開。</p>';
    var w = document.getElementById("rwWish"), ct = document.getElementById("rwContact");
    w.value = d.wish; ct.value = d.contact;
    document.getElementById("rwCount").textContent = String(w.value.length);
    w.addEventListener("input", function () { draft[st.cat].wish = w.value; document.getElementById("rwCount").textContent = String(w.value.length); });
    ct.addEventListener("input", function () { draft[st.cat].contact = ct.value; });
    document.getElementById("rwSend").addEventListener("click", send);
  }

  function renderDone() {
    document.getElementById("rwBody").innerHTML =
      '<div class="rw-done" id="rwDone" role="status">' +
        '<div class="rw-check"><svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true"><circle cx="32" cy="32" r="30"/><path d="M19 33l9 9 17-19"/></svg></div>' +
        '<p id="rwDoneText">' + esc(COPY[st.cat].done) + '</p>' +
        '<button type="button" class="rw-again" id="rwAgain">再寫一則</button>' +
        '<a class="rw-line" id="rwLine" href="' + LINE_URL + '" target="_blank" rel="noopener">💬 直接聯繫宇智速官方 LINE</a>' +
      '</div>';
    document.getElementById("rwAgain").addEventListener("click", renderForm);
  }

  function setCat(cat) {
    cat = cat === "collab" ? "collab" : "wish";
    if (document.getElementById("rwWish")) saveDraft();
    st.cat = cat;
    var seg = document.getElementById("rwSeg");
    seg.setAttribute("data-on", cat);
    seg.querySelectorAll("[data-cat]").forEach(function (b) { b.setAttribute("aria-selected", b.getAttribute("data-cat") === cat ? "true" : "false"); });
    renderForm();
  }

  function showErr(msg) {
    var e = document.getElementById("rwErr");
    if (!e) return;
    e.textContent = msg; e.hidden = false;
  }

  async function send() {
    if (st.sending) return;
    saveDraft();
    var d = draft[st.cat];
    if (!d.wish.trim()) { showErr(COPY[st.cat].empty); document.getElementById("rwWish").focus(); return; }
    var btn = document.getElementById("rwSend"), label = btn.textContent;
    st.sending = true; btn.disabled = true; btn.textContent = "送出中…";
    try {
      await submitWish({ wish: d.wish, contact: d.contact, category: st.cat });
      draft[st.cat] = { wish: "", contact: "" };
      renderDone();
    } catch (err) {
      btn.disabled = false; btn.textContent = label;
      showErr("送出沒有成功，請檢查網路後再試一次，或直接用下方 LINE 聯繫宇智速。");
    } finally {
      st.sending = false;
    }
  }

  function open(trigger) {
    build();
    st.prevFocus = document.activeElement;
    st.trigger = trigger || null;
    var b = st.backdrop;
    b.hidden = false; b.classList.remove("rw-closing");
    setCat("wish");
    document.documentElement.style.overflow = "hidden";
    // 從觸發按鈕位置展開的感覺：面板由下往上滑入
    requestAnimationFrame(function () { requestAnimationFrame(function () { b.classList.add("rw-open"); }); });
    setTimeout(function () { var c = document.getElementById("rwClose"); if (c) c.focus({ preventScroll: true }); }, RM ? 0 : 340);
  }

  function close() {
    var b = st.backdrop;
    if (!b || b.hidden) return;
    if (document.getElementById("rwWish")) saveDraft();
    b.classList.remove("rw-open"); b.classList.add("rw-closing");
    document.documentElement.style.overflow = "";
    setTimeout(function () { b.hidden = true; b.classList.remove("rw-closing"); }, RM ? 0 : 160);
    var f = st.trigger || st.prevFocus;
    if (f && f.focus) try { f.focus({ preventScroll: true }); } catch (e) {}
  }

  document.addEventListener("click", function (e) {
    var t = e.target.closest && e.target.closest("[data-ride-wish]");
    if (!t) return;
    e.preventDefault();
    open(t);
  });

  function ready() { injectCss(); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", ready); else ready();

  window.YZSU_SHARED_WISH.open = open;
  window.YZSU_SHARED_WISH.close = close;
})();
