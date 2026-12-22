/*
 * 鳳凰＋普悠瑪 合規喊單規則（純函式，不碰 DOM）
 *  地點：預設行政區（去「區」）；同區 2 筆以上活單 → 改路名／地標關鍵字；禁喊台北市／新北市／桃園市；旅館房號一律濾掉
 *  時間：預約單預設「準」；即時單只給 5／10／15（5 的倍數且 < 20），有定位依距離估分鐘進位，未定位預設 10
 */
(function (root) {
  "use strict";

  // 行政區（台北 12、新北 29、桃園 13、基隆 7、新竹市 3）
  const DISTRICTS = [
    "中正","大同","中山","松山","大安","萬華","信義","士林","北投","內湖","南港","文山",
    "板橋","三重","中和","永和","新莊","新店","樹林","鶯歌","三峽","淡水","汐止","瑞芳","土城","蘆洲","五股","泰山","林口","深坑","石碇","坪林","三芝","石門","八里","平溪","雙溪","貢寮","金山","萬里","烏來",
    "桃園","中壢","平鎮","八德","楊梅","蘆竹","大溪","龍潭","龜山","大園","觀音","新屋","復興",
    "仁愛","信義","中正","中山","安樂","暖暖","七堵",
    "東區","北區","香山",
  ];
  const DSET = new Set(DISTRICTS);
  // 禁喊：縣市名（「桃園」同時是桃園區，喊了會被當成縣市，一律不用）
  const BANNED = new Set(["台北","臺北","新北","桃園","基隆","新竹","台北市","臺北市","新北市","桃園市","基隆市","新竹市","新竹縣"]);
  const HOTEL_RE = /(旅館|飯店|酒店|商旅|摩鐵|汽車旅館|旅店|民宿|會館|賓館|旅社|[Hh]otel|HOTEL|MOTEL)/;
  const LODGING_SUFFIX = /(商旅|旅館|飯店|酒店|旅店|民宿|會館|賓館|旅社|汽車旅館)$/;

  const SIMP = { "臺": "台", "區": "区", "號": "号", "桥": "橋", "县": "縣" };
  const simp = (s) => String(s || "").replace(/[臺區號桥县]/g, c => SIMP[c]);
  // 只做逐字替換（長度不變），之後用索引切回原文
  function normIndex(s) {
    return String(s || "").replace(/[臺區號桥县]/g, c => SIMP[c]);
  }

  // 去掉開頭的雜訊：車隊代號（S / C / F / N）、時間（05.30、21.40、2200）、郵遞區號（106）
  function stripLeadNoise(s) {
    let t = String(s || "");
    for (let i = 0; i < 3; i++) {
      const before = t;
      t = t.replace(/^[A-Za-z]\s*(?=\d|[\u4e00-\u9fff])/, "");            // 「S 板橋…」「C 新莊…」「F民生西路」
      t = t.replace(/^\d{1,2}[.:：]\d{2}\s*(?=[\u4e00-\u9fff])/, "");        // 「05.30中壢區…」
      t = t.replace(/^\d{3,4}\s*(?=[\u4e00-\u9fff])/, "");                  // 「2200 龜山區…」「106臺北市…」
      t = t.replace(/^[\/／\s.。]+/, "");
      if (t === before) break;
    }
    return t;
  }
  function cleanAddr(v) {
    return stripLeadNoise(String(v || "")
      .replace(/^(?:上車?地?點?|上車處|起點|上🚘)?\s*[:：]\s*/, "")
      .replace(/^[\/／\s.。]+/, "")
      .replace(/\s+/g, " ")
      .trim());
  }
  // 可用的喊單關鍵字：至少 2 字、要有中文字（或 2 字以上英文）、不含符號表情
  function usablePlace(p) {
    p = String(p || "");
    if (Array.from(p).length < 2) return false;
    if (!/^[\u4e00-\u9fffA-Za-z0-9]+$/.test(p)) return false;
    if (/^[A-Za-z0-9]+$/.test(p) && !/^[A-Za-z]{2,}$/.test(p)) return false;
    return true;
  }

  // 濾掉房號：508房、#502、502室、房號305、305號房
  function stripRoom(s) {
    return String(s || "")
      .replace(/房[號号間间]?\s*[:：]?\s*[#＃]?\s*\d{1,4}\s*[A-Za-z]?/g, " ")
      .replace(/[#＃]\s*\d{1,4}\s*[A-Za-z]?/g, " ")
      .replace(/\d{1,4}\s*[A-Za-z]?\s*(?:號房|号房|房|室)/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }
  function isHotel(s) {
    return HOTEL_RE.test(String(s || "")) || /[#＃]\s*\d{2,4}|\d{2,4}\s*(?:號房|号房|房|室)/.test(String(s || ""));
  }

  // 找行政區：回傳 { name, end }（end = 原文中行政區結束位置）
  function findDistrict(addr) {
    const raw = cleanAddr(addr);
    const idx = normIndex(raw);
    // 1) 「XX区」寫法
    const re = /([\u4e00-\u9fff]{2})区/g;
    let m;
    while ((m = re.exec(idx))) {
      const name = raw.substr(m.index, 2);
      const n = simp(name);
      if (DSET.has(n)) return { name: n.replace(/区$/, ""), end: m.index + 3 };
    }
    // 2) 沒寫「區」：縣市後面或開頭接行政區名（例：三重中華路、平鎮文心路）
    const city = idx.match(/^(台北市|新北市|桃園市|基隆市|新竹市|新竹縣)?/);
    let start = city && city[0] ? city[0].length : 0;
    const two = simp(raw.substr(start, 2));
    if (two.length === 2 && DSET.has(two) && !(two === "中山" && /捷運|捷运|站/.test(raw.slice(start + 2, start + 4)))) {
      const after = raw.charAt(start + 2);
      // 後面若直接接「路／街」代表是路名（例：中正路），不是行政區
      if (!/[路街大道段巷弄]/.test(after)) return { name: two, end: start + 2 };
    }
    return null;
  }

  // 路名／地標關鍵字（兩個字以上；英文保留完整單字）
  function roadKeyword(addr, opts) {
    const keepSuffix = !!(opts && opts.full);
    let raw = stripRoom(cleanAddr(addr));
    raw = raw.replace(/^(?:台北市|臺北市|新北市|桃園市)?北市(?=[\u4e00-\u9fff])/, ""); // 「T 北市農安街8號」→ 農安街
    const d = findDistrict(raw);
    let rest = d ? raw.slice(d.end) : raw.replace(/^(台北市|臺北市|新北市|桃園市|基隆市|新竹市|新竹縣)/, "");
    if (d && !/[区區]$/.test(raw.slice(d.end - 1, d.end)) && raw.charAt(d.end) === "市") rest = rest.slice(1); // 「板橋市大觀路」舊寫法 → 大觀路（「信義區市府路」不動）
    rest = rest.replace(/^(桃園|台北|臺北|新北)[区區]/, ""); // 桃園區：區名＝縣市名，禁喊，直接看後面路名
    rest = rest.replace(/^(桃園|台北|臺北|新北)(?=[\u4e00-\u9fff]{1,12}?(?:路|街|大道))/, ""); // 「桃園大興西路」→ 大興西
    rest = rest.replace(/^[\s,，、]+/, "");
    // 去掉「XX里」前綴（例：中華里中華路）
    rest = rest.replace(/^[\u4e00-\u9fff]{1,3}里(?=[\u4e00-\u9fffA-Za-z])/, "");
    if (!rest) return "";

    // 旅館：優先用旅館名（不含房號）
    if (isHotel(raw)) {
      const hotel = rest.match(new RegExp("^(.{1,12}?(?:商旅|旅館|飯店|酒店|旅店|民宿|會館|賓館|旅社|汽車旅館|MOTEL|HOTEL|[Hh]otel|[Mm]otel))"));
      if (hotel) {
        let h = hotel[1].replace(/\s+/g, "");
        if (h.length >= 2 && !BANNED.has(h)) return h;
      }
    }

    // 路／街／大道
    const road = rest.match(/^\s*([^\d\s,，、]{1,12}?)(路|街|大道)/);
    if (road) {
      let name = road[1];
      const suffix = road[2];
      if (/^[A-Za-z0-9 .'-]+$/.test(name)) return name.trim(); // 英文路名保留完整
      if (keepSuffix) {
        // 李家偉範本：喊單保留「路／街／大道」字尾（大觀路、金華街、民生西路）
        const withSfx = name + suffix;
        if (name.length >= 1 && !BANNED.has(name) && !BANNED.has(withSfx)) return withSfx;
      }
      if (name.length >= 3) return name;               // 林森北、南京東、忠孝東
      if (name.length === 2 && !BANNED.has(name)) return name; // 文心、中正
      // 單字路名（例：A路）→ 連同「路」
      const full = name + suffix;
      if (full.length >= 2 && !BANNED.has(full)) return full;
    }
    // 地標（捷運站、夜市、店名…）：取第一段，最多 6 字，不切英文單字
    let seg = rest.split(/[\s,，、（(]/)[0] || "";
    if (/^[A-Za-z0-9][A-Za-z0-9'&.-]*$/.test(seg)) return seg; // 英文地標保留完整單字
    seg = seg.replace(/\d+.*$/, "");
    if (/[A-Za-z]/.test(seg)) {
      const w = seg.match(/[A-Za-z][A-Za-z0-9'&.-]*/);
      if (w && w[0].length >= 2 && w.index === 0) return w[0];
    }
    // 「中山捷運站六號出口」→ 中山捷運站
    const st = seg.match(/^(.{2,6}?(?:捷運站|火車站|高鐵站|車站|夜市|機場))/);
    if (st) seg = st[1].replace(/^(台北|臺北|新北|桃園)/, "") || st[1];
    seg = Array.from(seg).slice(0, 6).join("");
    if (seg.length >= 2 && !BANNED.has(seg)) return seg;
    return "";
  }

  function districtOf(order) {
    const d = findDistrict((order && order.pickup) || "");
    return d ? d.name : null;
  }

  function isBooked(o) {
    if (!o) return false;
    if (o.kind === "預約單") return true;
    if (o.time) return true;
    if (o.time_word && o.time_word !== "現在") return true;
    return false;
  }

  // 市區車速估分鐘：約 22 km/h，進位成 5 的倍數，最小 5、最大 15
  const CITY_KMH = 22;
  function etaSlot(km) {
    if (km == null || !isFinite(km)) return "10";
    const min = km / CITY_KMH * 60;
    let s = Math.ceil(min / 5) * 5;
    if (s < 5) s = 5;
    if (s > 15) s = 15;
    return String(s);
  }

  function defaultSlot(order, driverDistKm) {
    if (isBooked(order)) return "準";
    return etaSlot(driverDistKm);
  }

  const SLOTS = ["5", "10", "15", "準"];

  // 地點關鍵字
  function placeKeyword(order, allLiveOrders) {
    const o = order || {};
    const addr = cleanAddr(o.pickup || o.claim_text || "");
    const d = findDistrict(addr);
    const hotel = isHotel(addr);
    let districtCount = 0;
    if (d) {
      const list = (allLiveOrders || []).filter(x => !x.status || x.status === "喊單中");
      districtCount = list.filter(x => districtOf(x) === d.name).length;
      if (!list.some(x => x === o || (o.key && x.key === o.key))) districtCount += 1;
    }
    const multi = districtCount >= 2;
    let place = "";
    let mode = "district";
    const roadFull0 = roadKeyword(addr, { full: true });
    const roadIsRoad = !!(roadFull0 && /(?:路|街|大道)$/.test(roadFull0) && !isHotel(addr));
    if (d && !multi && !BANNED.has(d.name) && !roadIsRoad) {
      // 李家偉範本：有路名就喊路名（板橋市大觀路三段 → 大觀路）；沒路名的地標才喊行政區
      place = d.name;
    } else {
      place = roadKeyword(addr, { full: true });
      mode = "road";
      if (!place && d && !BANNED.has(d.name)) { place = d.name; mode = "district"; }
    }
    // 最後防線：禁喊字、房號
    place = stripRoom(place).replace(/\s+/g, "");
    if (!place || BANNED.has(place) || /\d+\s*(房|室)$/.test(place) || !usablePlace(place)) {
      const alt = roadKeyword(addr, { full: true });
      place = alt && !BANNED.has(alt) && usablePlace(alt) ? alt : (d && !BANNED.has(d.name) ? d.name : "上車點");
    }
    return { place, mode, district: d ? d.name : null, districtCount, multi, hotel };
  }

  function buildCompliantClaim(order, allLiveOrders, driverDistKm, chosenSlot) {
    const info = placeKeyword(order, allLiveOrders);
    let slot = chosenSlot != null && SLOTS.includes(String(chosenSlot)) ? String(chosenSlot) : defaultSlot(order, driverDistKm);
    if (!isBooked(order) && slot === "準") slot = defaultSlot(order, driverDistKm); // 即時單不可喊準以外的規則：即時單仍可用 5/10/15
    return info.place + " " + slot;
  }

  // 地圖小招牌：行政區・路名（例：中山・林森北）
  function signboardLabel(order) {
    const addr = cleanAddr((order && order.pickup) || "");
    const d = findDistrict(addr);
    let road = roadKeyword(addr);
    if (!d && /捷運站$/.test(road)) road = road.replace(/捷運站$/, "") || road; // 招牌精簡：中山捷運站 → 中山
    const dist = d && !BANNED.has(d.name) ? d.name : null;
    if (road && !usablePlace(road)) road = "";
    if (road && dist && road === dist) road = "";
    if (dist && road) return { main: dist + "・" + road, district: dist, road };
    if (dist) return { main: dist, district: dist, road: "" };
    if (road) return { main: road, district: null, road };
    return { main: "上車點", district: null, road: "" };
  }


  // 接單後回報用的地名（李家偉範本）
  //  shortPlace：「到」用，路名不含「路／街／大道」（大觀、農安）；地標保留全名（桃園機場）
  //  roadFull：「跳等」用，帶「路／街／大道」的完整路名（大觀路、農安街）；地標同 shortPlace
  function reportPlaces(order) {
    const o = order || {};
    const addr = cleanAddr(o.pickup || o.claim_text || "").replace(/^[^\u4e00-\u9fffA-Za-z0-9]+/, ""); // 去掉開頭表情符號（🧸…）
    let raw = stripRoom(addr).replace(/^(?:台北市|臺北市|新北市|桃園市)?北市(?=[\u4e00-\u9fff])/, "");
    const d = findDistrict(raw);
    const short0 = roadKeyword(addr);
    const full0 = roadKeyword(addr, { full: true });
    const isRoad = !!(full0 && short0 && full0 !== short0 && /(?:路|街|大道)$/.test(full0));
    if (isRoad && usablePlace(short0) && usablePlace(full0)) return { shortPlace: short0, roadFull: full0, isRoad: true };
    // 地標：桃園機場 → 「桃園機場」（行政區剛好是縣市名被拿掉時補回）
    let lm = short0 || "";
    lm = lm.replace(/^(機場)[A-Za-z]?$/, "$1"); // 桃園機場T1 → 機場
    if (d && /^(機場)/.test(lm)) lm = d.name + lm;
    if (lm && !usablePlace(lm)) lm = "";
    if (!lm) lm = (d && !BANNED.has(d.name)) ? d.name : "上車點";
    return { shortPlace: lm, roadFull: lm, isRoad: false };
  }

  const api = { buildCompliantClaim, placeKeyword, signboardLabel, defaultSlot, etaSlot, isBooked, districtOf, findDistrict, roadKeyword, stripRoom, SLOTS, reportPlaces };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.ClaimRules = api;
})(typeof window !== "undefined" ? window : globalThis);
