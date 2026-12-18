/*
 * 多車隊雲端即時同步與儲存層（SyncStore v2.0）
 * 預設連線：Google Firebase Firestore（獨立專案 yzsu-ride-2026）
 *   - onSnapshot 跨不同手機毫秒級即時推送
 *   - runTransaction 原子鎖單（防重複搶單）、原子放棄重派、原子客人取消
 *   - 嚴格多車隊隔離：fleets/{fleetId}/orders 與 fleets/{fleetId}/drivers
 * 離線降級：若 Firebase SDK 無法載入，自動平滑降級為 IndexedDB + BroadcastChannel 本機多分頁同步
 */
(function (global) {
  "use strict";

  const DEFAULT_FIREBASE_CONFIG = {
    apiKey: "AIzaSyDZnWMhTNXuOIIyPubdxAIRuJi-g5XYpBg",
    authDomain: "yzsu-ride-2026.firebaseapp.com",
    projectId: "yzsu-ride-2026",
    storageBucket: "yzsu-ride-2026.firebasestorage.app",
    messagingSenderId: "27641863350",
    appId: "1:27641863350:web:73ae7428c0745edfc6da17"
  };

  const FB_CONFIG_KEY = "multifleet_firebase_config_v2";

  const LANDMARKS = [
    { name: "台北車站", defaultSign: "微風台北車站 東三門 門口", city: "台北市", lat: 25.0478, lng: 121.5170, aliases: ["北車", "台北火車站", "忠孝西路"] },
    { name: "忠孝復興站 3 號出口", defaultSign: "SOGO 復興館 1F 門口", city: "台北市", lat: 25.0416, lng: 121.5438, aliases: ["忠孝復興", "忠孝復興3號出口", "SOGO復興"] },
    { name: "台北 101", defaultSign: "台北 101 購物中心 松智路大門", city: "台北市", lat: 25.0339, lng: 121.5645, aliases: ["101", "信義區", "世貿", "市府路"] },
    { name: "松山機場 第一航廈", defaultSign: "松山機場 一航 1號門臨停區", city: "台北市", lat: 25.0636, lng: 121.5519, aliases: ["松山機場", "松機"] },
    { name: "桃園機場 第二航廈", defaultSign: "桃機二航 入境大廳 26號柱", city: "桃園市", lat: 25.0777, lng: 121.2328, aliases: ["桃園機場二航", "桃機二航", "二航廈", "桃園機場", "桃機"] },
    { name: "桃園機場 第一航廈", defaultSign: "桃機一航 入境大廳 12號柱", city: "桃園市", lat: 25.0802, lng: 121.2367, aliases: ["桃園機場一航", "桃機一航", "一航廈"] },
    { name: "行天宮站 2 號出口", defaultSign: "7-ELEVEN 行天宮門市 門口", city: "台北市", lat: 25.0599, lng: 121.5332, aliases: ["行天宮", "行天宮站"] },
    { name: "松江南京站 5 號出口", defaultSign: "星巴克 松江南京門市 門口", city: "台北市", lat: 25.0520, lng: 121.5331, aliases: ["松江南京", "松江南京站"] },
    { name: "南京復興站 3 號出口", defaultSign: "全家 南京復興門市 門口", city: "台北市", lat: 25.0523, lng: 121.5440, aliases: ["南京復興", "南京復興站"] },
    { name: "西門町 6 號出口", defaultSign: "屈臣氏 西門門市 門口", city: "台北市", lat: 25.0421, lng: 121.5074, aliases: ["西門町", "西門站", "成都路"] },
    { name: "饒河街夜市", defaultSign: "松山慈祐宮 牌樓旁", city: "台北市", lat: 25.0509, lng: 121.5775, aliases: ["饒河夜市", "松山站"] },
    { name: "寧夏夜市", defaultSign: "7-ELEVEN 寧夏門市 門口", city: "台北市", lat: 25.0558, lng: 121.5153, aliases: ["寧夏", "雙連"] },
    { name: "士林夜市", defaultSign: "劍潭站 1 號出口 萊爾富門口", city: "台北市", lat: 25.0879, lng: 121.5241, aliases: ["士林", "劍潭站"] },
    { name: "林森北路 錢櫃", defaultSign: "錢櫃 林森店 1F 大廳前", city: "台北市", lat: 25.0548, lng: 121.5256, aliases: ["林森北", "錢櫃", "條通"] },
    { name: "板橋車站", defaultSign: "環球板橋車站 北二門 門口", city: "新北市", lat: 25.0143, lng: 121.4637, aliases: ["板橋", "新板特區"] },
    { name: "內湖科學園區", defaultSign: "星巴克 瑞光門市 門口", city: "台北市", lat: 25.0797, lng: 121.5753, aliases: ["內科", "瑞光路", "港墘"] },
    { name: "南港展覽館", defaultSign: "南港展覽館 1 館 經貿二路大門", city: "台北市", lat: 25.0562, lng: 121.6181, aliases: ["南港", "LaLaport"] },
    { name: "高鐵左營站", defaultSign: "7-ELEVEN 高鐵左營門市 門口", city: "高雄市", lat: 22.6873, lng: 120.3075, aliases: ["左營高鐵", "左營站", "新左營"] },
    { name: "高雄國際機場", defaultSign: "高雄機場 國際線 1號門臨停區", city: "高雄市", lat: 22.5771, lng: 120.3500, aliases: ["小港機場", "高雄機場"] },
    { name: "瑞豐夜市", defaultSign: "屈臣氏 瑞豐裕誠門市 門口", city: "高雄市", lat: 22.6660, lng: 120.2999, aliases: ["瑞豐", "巨蛋", "漢神巨蛋"] },
    { name: "義享天地", defaultSign: "星巴克 義享門市 1F 門口", city: "高雄市", lat: 22.6566, lng: 120.3065, aliases: ["義享", "凹子底"] },
    { name: "美麗島站", defaultSign: "7-ELEVEN 六合門市 門口", city: "高雄市", lat: 22.6314, lng: 120.3019, aliases: ["六合夜市", "美麗島"] },
    { name: "駁二藝術特區", defaultSign: "誠品生活 駁二店 門口", city: "高雄市", lat: 22.6201, lng: 120.2816, aliases: ["駁二", "鹽埕埔"] },
    { name: "夢時代購物中心", defaultSign: "星巴克 夢時代門市 門口", city: "高雄市", lat: 22.5951, lng: 120.3069, aliases: ["夢時代", "凱旋"] },
    { name: "高雄車站", defaultSign: "高雄車站 建國二路臨停區", city: "高雄市", lat: 22.6396, lng: 120.3026, aliases: ["高雄火車站"] },
    { name: "高鐵台中站", defaultSign: "7-ELEVEN 高鐵台中門市 門口", city: "台中市", lat: 24.1119, lng: 120.6157, aliases: ["台中高鐵", "烏日高鐵"] },
    { name: "逢甲夜市", defaultSign: "麥當勞 逢甲福星店 門口", city: "台中市", lat: 24.1788, lng: 120.6467, aliases: ["逢甲"] },
    { name: "台中歌劇院", defaultSign: "台中歌劇院 惠來路正門", city: "台中市", lat: 24.1627, lng: 120.6403, aliases: ["七期", "新光三越台中"] }
  ];

  const CITY_CENTERS = {
    "台北市": { lat: 25.0523, lng: 121.5333, label: "中山區・松江長春路口" },
    "新北市": { lat: 25.0143, lng: 121.4637, label: "板橋車站周邊" },
    "桃園市": { lat: 24.9936, lng: 121.3010, label: "桃園市區" },
    "台中市": { lat: 24.1618, lng: 120.6469, label: "西屯七期周邊" },
    "台南市": { lat: 22.9971, lng: 120.2126, label: "台南車站周邊" },
    "高雄市": { lat: 22.6660, lng: 120.3045, label: "左營巨蛋周邊" }
  };

  const STATUS_META = {
    pending:               { label: "待搶單",       step: 0,  color: "amber" },
    assigned:              { label: "前往上車點",   step: 1,  color: "sky" },
    arrived:               { label: "已抵達上車點", step: 2,  color: "violet" },
    onboard:               { label: "載客中",       step: 3,  color: "emerald" },
    completed:             { label: "已完成",       step: 4,  color: "slate" },
    canceled:              { label: "已取消",       step: -1, color: "rose" },
    cancelled_by_customer: { label: "客人已取消",   step: -1, color: "rose" }
  };

  const DRIVER_STATUS_META = {
    pending_approval: { label: "待審核",       color: "amber" },
    approved:         { label: "已核准・可接單", color: "emerald" },
    suspended:        { label: "已停權",       color: "rose" }
  };

  const DISTRICTS = [
    { name: "中正區", city: "台北市", lat: 25.0320, lng: 121.5183 }, { name: "大同區", city: "台北市", lat: 25.0633, lng: 121.5130 },
    { name: "中山區", city: "台北市", lat: 25.0640, lng: 121.5330 }, { name: "松山區", city: "台北市", lat: 25.0550, lng: 121.5570 },
    { name: "大安區", city: "台北市", lat: 25.0263, lng: 121.5434 }, { name: "萬華區", city: "台北市", lat: 25.0290, lng: 121.4990 },
    { name: "信義區", city: "台北市", lat: 25.0305, lng: 121.5710 }, { name: "士林區", city: "台北市", lat: 25.0920, lng: 121.5240 },
    { name: "北投區", city: "台北市", lat: 25.1320, lng: 121.5010 }, { name: "內湖區", city: "台北市", lat: 25.0690, lng: 121.5880 },
    { name: "南港區", city: "台北市", lat: 25.0540, lng: 121.6070 }, { name: "文山區", city: "台北市", lat: 24.9890, lng: 121.5700 },
    { name: "板橋區", city: "新北市", lat: 25.0110, lng: 121.4590 }, { name: "中和區", city: "新北市", lat: 24.9990, lng: 121.4990 },
    { name: "永和區", city: "新北市", lat: 25.0080, lng: 121.5160 }, { name: "新莊區", city: "新北市", lat: 25.0360, lng: 121.4500 },
    { name: "林森北路", city: "台北市", lat: 25.0530, lng: 121.5258 },
    { name: "新興區", city: "高雄市", lat: 22.6310, lng: 120.3060 }, { name: "前金區", city: "高雄市", lat: 22.6270, lng: 120.2940 },
    { name: "苓雅區", city: "高雄市", lat: 22.6230, lng: 120.3210 }, { name: "三民區", city: "高雄市", lat: 22.6480, lng: 120.3100 },
    { name: "左營區", city: "高雄市", lat: 22.6790, lng: 120.2930 }, { name: "鼓山區", city: "高雄市", lat: 22.6520, lng: 120.2760 },
    { name: "前鎮區", city: "高雄市", lat: 22.5970, lng: 120.3140 }, { name: "鳳山區", city: "高雄市", lat: 22.6260, lng: 120.3570 }
  ];

  function matchLandmark(text, fallbackCity) {
    if (!text) return null;
    const clean = text.replace(/\s+/g, "");
    for (const lm of LANDMARKS) {
      if (clean.includes(lm.name.replace(/\s+/g, ""))) return lm;
      for (const alias of lm.aliases) {
        if (clean.includes(alias.replace(/\s+/g, ""))) return lm;
      }
    }
    for (const d of DISTRICTS) {
      if (clean.includes(d.name)) {
        let h2 = 0;
        for (let i = 0; i < clean.length; i++) h2 = ((h2 << 5) - h2 + clean.charCodeAt(i)) | 0;
        return { name: text, city: d.city, lat: d.lat + (((h2 % 100) / 100) - 0.5) * 0.008, lng: d.lng + ((((h2 >> 7) % 100) / 100) - 0.5) * 0.008, approx: true, district: d.name };
      }
    }
    const center = CITY_CENTERS[fallbackCity] || CITY_CENTERS["台北市"];
    let h = 0;
    for (let i = 0; i < clean.length; i++) h = ((h << 5) - h + clean.charCodeAt(i)) | 0;
    const dLat = (((h % 100) / 100) - 0.5) * 0.022;
    const dLng = ((((h >> 7) % 100) / 100) - 0.5) * 0.024;
    return { name: text, city: fallbackCity || "台北市", lat: center.lat + dLat, lng: center.lng + dLng, approx: true };
  }

  function parseLineRideText(raw, city) {
    const text = (raw || "").trim();
    if (!text) return null;

    const result = {
      pickup: "", dest: "", fare: "", passengerName: "", passengerPhone: "",
      vehicleType: "一般四人座", note: "", matchedCount: 0
    };
    let work = text.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();

    const phoneMatch = work.match(/09\d{2}[-\s]?\d{3}[-\s]?\d{3}/);
    if (phoneMatch) {
      result.passengerPhone = phoneMatch[0].replace(/[-\s]/g, "");
      work = work.replace(phoneMatch[0], " ");
      result.matchedCount++;
    }

    const fareMatch = work.match(/(?:現金|車資|預估|報價|NT\$?|\$)\s*(\d{2,5})\s*元?|(\d{2,5})\s*元/i);
    if (fareMatch) {
      result.fare = fareMatch[1] || fareMatch[2];
      work = work.replace(fareMatch[0], " ");
      result.matchedCount++;
    }

    const nameMatch = work.match(/([\u4e00-\u9fffA-Za-z]{1,4}(?:先生|小姐|女士|大哥|大姐|大姊|老師|經理|總))/);
    if (nameMatch) {
      result.passengerName = nameMatch[1];
      work = work.replace(nameMatch[0], " ");
      result.matchedCount++;
    }

    if (/九人座|9人座|保母車/.test(work)) result.vehicleType = "九人座商務";
    else if (/休旅|SUV|七人座|7人座|大車|Wish/i.test(work)) result.vehicleType = "休旅／大車";
    else if (/多元|黑車|高級|賓士|特斯拉/i.test(work)) result.vehicleType = "尊榮多元車";

    const labeledPickup = work.match(/(?:上車點?|起點|出發)[：:\s]+([^\s,，。]+)/);
    const labeledDest = work.match(/(?:目的地?|下車點?|終點)[：:\s]+([^\s,，。]+)/);
    if (labeledPickup && labeledDest) {
      result.pickup = labeledPickup[1];
      result.dest = labeledDest[1];
      work = work.replace(labeledPickup[0], " ").replace(labeledDest[0], " ");
      result.matchedCount += 2;
    } else {
      const routeMatch = work.match(/([^\s,，]+(?:\s*\d+\s*號出口)?)\s*(?:到|往|去|至|→|->|=>)\s*([^\s,，]+(?:\s*(?:一|二|第[一二])航廈?)?)/);
      if (routeMatch) {
        result.pickup = routeMatch[1].trim();
        result.dest = routeMatch[2].trim();
        work = work.replace(routeMatch[0], " ");
        result.matchedCount += 2;
      }
    }

    const leftover = work
      .replace(/(?:現金|車資|預估|上車|下車|目的|乘客|聯絡|電話)[：:\s]*/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (leftover) {
      result.note = leftover;
      result.matchedCount++;
    }

    const pLm = matchLandmark(result.pickup, city);
    const dLm = matchLandmark(result.dest, city);
    if (pLm) { result.pickupLat = pLm.lat; result.pickupLng = pLm.lng; }
    if (dLm) { result.destLat = dLm.lat; result.destLng = dLm.lng; }
    return result;
  }

  async function lookupStorefrontSign(address, fallbackLat, fallbackLng, city) {
    const query = (address || "").trim();
    const localLm = matchLandmark(query, city);
    let lat = typeof fallbackLat === "number" ? fallbackLat : (localLm ? localLm.lat : null);
    let lng = typeof fallbackLng === "number" ? fallbackLng : (localLm ? localLm.lng : null);
    const candidates = [];

    function pushCandidate(name, score, tag) {
      const clean = (name || "").trim();
      if (!clean || candidates.some(c => c.name === clean)) return;
      candidates.push({ name: clean, score, tag: tag || "" });
    }

    function scorePoi(name, tags) {
      let s = 10;
      const n = (name || "").toLowerCase();
      if (/7-?eleven|7-?11|全家|familymart|萊爾富|hi-?life|ok超商|ok mart/.test(n)) s += 90;
      else if (/星巴克|starbucks|路易莎|louisa|cama|50嵐|清心|迷客夏|麥當勞|mcdonald|肯德基|kfc|摩斯|mos/.test(n)) s += 80;
      else if (/屈臣氏|watsons|康是美|cosmed|寶雅|poya|全聯|家樂福|sogo|新光三越|遠東|微風|誠品/.test(n)) s += 75;
      else if (/銀行|郵局|bank|電信|中華電信|台灣大哥大|遠傳/.test(n)) s += 60;
      else if (tags && (tags.shop === "convenience" || tags.amenity === "cafe" || tags.amenity === "fast_food")) s += 55;
      else if (tags && (tags.shop || tags.amenity === "bank" || tags.amenity === "pharmacy")) s += 40;
      else if (tags && (tags.amenity === "restaurant" || tags.tourism)) s += 25;
      return s;
    }

    async function fetchWithTimeout(url, opts, ms) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), ms);
      try {
        const res = await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
        if (!res.ok) return null;
        return await res.json();
      } catch (_) { return null; }
      finally { clearTimeout(timer); }
    }

    if (query) {
      const q = /台灣|臺灣|台北|新北|桃園|台中|台南|高雄/.test(query) ? query : ((city || "台灣") + " " + query);
      const nomUrl = "https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&namedetails=1&countrycodes=tw&limit=1&accept-language=zh-TW&q=" + encodeURIComponent(q);
      const nomData = await fetchWithTimeout(nomUrl, { headers: { "Accept": "application/json" } }, 4500);
      if (Array.isArray(nomData) && nomData.length > 0) {
        const hit = nomData[0];
        const nLat = parseFloat(hit.lat);
        const nLng = parseFloat(hit.lon);
        if (!Number.isNaN(nLat) && !Number.isNaN(nLng)) { lat = nLat; lng = nLng; }
        const poiName = (hit.namedetails && (hit.namedetails["name:zh"] || hit.namedetails.name)) || hit.name;
        if (poiName && poiName.length <= 24 && !/^\d+號?$/.test(poiName) && poiName !== query) {
          pushCandidate(poiName, scorePoi(poiName, { shop: hit.type }), "Nominatim");
        }
      }
    }

    if (typeof lat === "number" && typeof lng === "number") {
      const overpassQuery =
        '[out:json][timeout:4];(' +
        'node(around:45,' + lat.toFixed(6) + ',' + lng.toFixed(6) + ')["name"]["shop"];' +
        'node(around:45,' + lat.toFixed(6) + ',' + lng.toFixed(6) + ')["name"]["amenity"~"cafe|fast_food|restaurant|bank|pharmacy|post_office|convenience"];' +
        'node(around:45,' + lat.toFixed(6) + ',' + lng.toFixed(6) + ')["name"]["tourism"];' +
        'way(around:45,' + lat.toFixed(6) + ',' + lng.toFixed(6) + ')["name"]["shop"];' +
        'way(around:45,' + lat.toFixed(6) + ',' + lng.toFixed(6) + ')["name"]["amenity"~"cafe|fast_food|bank|pharmacy"];' +
        ');out center 12;';
      const ovData = await fetchWithTimeout("https://overpass-api.de/api/interpreter", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: "data=" + encodeURIComponent(overpassQuery)
      }, 5000);
      if (ovData && Array.isArray(ovData.elements)) {
        for (const el of ovData.elements) {
          const tags = el.tags || {};
          const name = tags["name:zh"] || tags["name:zh-Hant"] || tags.name;
          if (name) pushCandidate(name, scorePoi(name, tags), tags.shop || tags.amenity || tags.tourism || "POI");
        }
      }
    }

    if (localLm && localLm.defaultSign) {
      pushCandidate(localLm.defaultSign, candidates.length ? 55 : 95, "地標常用招牌");
    }

    candidates.sort((a, b) => b.score - a.score);
    const fmt = (n) => (/門口|大廳|臨停|大門|旁|柱/.test(n) ? n : n + " 門口");
    return {
      sign: candidates.length ? fmt(candidates[0].name) : "",
      lat, lng,
      candidates: candidates.slice(0, 4).map(c => fmt(c.name)),
      source: candidates.length ? candidates[0].tag : "none"
    };
  }

  function buildSeedData() {
    const now = Date.now();
    const fleets = [
      {
        id: "paoge", name: "炮哥台北車隊", city: "台北市", contact: "炮哥", phone: "0910-888-168",
        driverCenter: { lat: 25.0523, lng: 121.5333, label: "中山區・松江長春路口" },
        createdAt: now - 86400000 * 3
      },
      {
        id: "azheng", name: "阿正高雄車隊", city: "高雄市", contact: "阿正", phone: "0922-666-520",
        driverCenter: { lat: 22.6685, lng: 120.3045, label: "左營巨蛋・博愛二路" },
        createdAt: now - 86400000 * 2
      }
    ];

    const drivers = [
      { id: "demo-drv-wang", fleetId: "paoge", name: "王大哥（示範）", plate: "TDA-8866", phoneLast4: "8866", status: "approved", isDemo: true, createdAt: now - 86400000 * 2, updatedAt: now - 86400000 * 2 },
      { id: "demo-drv-ming", fleetId: "paoge", name: "阿明哥", plate: "TDE-5588", phoneLast4: "5588", status: "approved", isDemo: true, createdAt: now - 86400000, updatedAt: now - 86400000 },
      { id: "demo-drv-chen", fleetId: "azheng", name: "阿雄哥（示範）", plate: "KHA-7799", phoneLast4: "7799", status: "approved", isDemo: true, createdAt: now - 86400000, updatedAt: now - 86400000 }
    ];

    const orders = [
      {
        id: "ord-pg-101", fleetId: "paoge", status: "pending",
        pickup: "行天宮站 2 號出口（松江路）", storefrontSign: "7-ELEVEN 行天宮門市 門口",
        pickupLat: 25.0599, pickupLng: 121.5332,
        dest: "台北車站（忠孝西路）", destLat: 25.0478, destLng: 121.5170,
        fare: 220, passengerName: "林小姐", passengerPhone: "0912345601",
        vehicleType: "一般四人座", note: "站牌旁穿米色外套，趕高鐵",
        driverId: null, driverName: null, driverPlate: null,
        reassignedCount: 0, lastReleasedBy: null, lastReleaseReason: null,
        version: 1, createdAt: now - 1000 * 60 * 6, updatedAt: now - 1000 * 60 * 6
      },
      {
        id: "ord-pg-102", fleetId: "paoge", status: "pending",
        pickup: "松江南京站 5 號出口（南京東路二段）", storefrontSign: "星巴克 松江南京門市 門口",
        pickupLat: 25.0520, pickupLng: 121.5331,
        dest: "台北 101（市府路）", destLat: 25.0339, destLng: 121.5645,
        fare: 280, passengerName: "張先生", passengerPhone: "0988123402",
        vehicleType: "休旅／大車", note: "兩件登機箱，需要發票收據",
        driverId: null, driverName: null, driverPlate: null,
        reassignedCount: 0, lastReleasedBy: null, lastReleaseReason: null,
        version: 1, createdAt: now - 1000 * 60 * 3, updatedAt: now - 1000 * 60 * 3
      },
      {
        id: "ord-az-201", fleetId: "azheng", status: "pending",
        pickup: "高鐵左營站（4 號出口臨停區）", storefrontSign: "7-ELEVEN 高鐵左營門市 門口",
        pickupLat: 22.6873, pickupLng: 120.3075,
        dest: "義享天地", destLat: 22.6566, destLng: 120.3065,
        fare: 260, passengerName: "許小姐", passengerPhone: "0963111201",
        vehicleType: "一般四人座", note: "剛下高鐵，帶一位小朋友",
        driverId: null, driverName: null, driverPlate: null,
        reassignedCount: 0, lastReleasedBy: null, lastReleaseReason: null,
        version: 1, createdAt: now - 1000 * 60 * 5, updatedAt: now - 1000 * 60 * 5
      },
      {
        id: "ord-az-202", fleetId: "azheng", status: "pending",
        pickup: "瑞豐夜市（裕誠路入口）", storefrontSign: "屈臣氏 瑞豐裕誠門市 門口",
        pickupLat: 22.6660, pickupLng: 120.2999,
        dest: "高雄國際機場", destLat: 22.5771, destLng: 120.3500,
        fare: 550, passengerName: "蔡先生", passengerPhone: "0975222302",
        vehicleType: "休旅／大車", note: "三件大行李，趕晚班機",
        driverId: null, driverName: null, driverPlate: null,
        reassignedCount: 0, lastReleasedBy: null, lastReleaseReason: null,
        version: 1, createdAt: now - 1000 * 60 * 2, updatedAt: now - 1000 * 60 * 2
      }
    ];

    return { fleets, drivers, orders };
  }

  function getSavedFirebaseConfig() {
    try {
      const raw = localStorage.getItem(FB_CONFIG_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return DEFAULT_FIREBASE_CONFIG;
  }

  function saveFirebaseConfig(cfg) {
    if (!cfg) localStorage.removeItem(FB_CONFIG_KEY);
    else localStorage.setItem(FB_CONFIG_KEY, JSON.stringify(cfg));
  }

  // ===== Firebase Firestore 雲端即時同步引擎 =====
  function createFirestoreStore(config) {
    const app = firebase.apps.length ? firebase.apps[0] : firebase.initializeApp(config);
    const db = firebase.firestore(app);

    const fleetsCol = () => db.collection("fleets");
    const ordersCol = (fleetId) => db.collection("fleets").doc(fleetId).collection("orders");
    const driversCol = (fleetId) => db.collection("fleets").doc(fleetId).collection("drivers");

    async function init() {
      const snap = await fleetsCol().limit(1).get();
      if (snap.empty) {
        await seedInitialData();
      }
      return {
        mode: "firebase",
        projectId: config.projectId,
        modeLabel: "☁️ Firebase 跨手機即時同步（" + config.projectId + "）"
      };
    }

    async function seedInitialData() {
      const seed = buildSeedData();
      const batch = db.batch();
      seed.fleets.forEach(f => batch.set(fleetsCol().doc(f.id), f, { merge: true }));
      seed.drivers.forEach(d => batch.set(driversCol(d.fleetId).doc(d.id), d, { merge: true }));
      seed.orders.forEach(o => batch.set(ordersCol(o.fleetId).doc(o.id), o, { merge: true }));
      await batch.commit();
    }

    async function resetDemoData() {
      const seed = buildSeedData();
      const batch = db.batch();
      seed.fleets.forEach(f => batch.set(fleetsCol().doc(f.id), f));
      seed.drivers.forEach(d => batch.set(driversCol(d.fleetId).doc(d.id), d));
      seed.orders.forEach(o => batch.set(ordersCol(o.fleetId).doc(o.id), o));
      await batch.commit();
    }

    async function getFleets() {
      const snap = await fleetsCol().get();
      const list = snap.docs.map(d => d.data());
      return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    }

    function subscribeFleets(cb) {
      return fleetsCol().onSnapshot(snap => {
        const list = snap.docs.map(d => d.data()).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
        cb(list);
      }, err => console.error("fleets onSnapshot error:", err));
    }

    async function createFleet({ id, name, city, contact, phone }) {
      const cleanId = (id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") ||
        ("fleet-" + Math.random().toString(36).slice(2, 7));
      const ref = fleetsCol().doc(cleanId);
      const exists = await ref.get();
      if (exists.exists) throw new Error("車隊代碼「" + cleanId + "」已存在，請換一個代碼");
      const center = CITY_CENTERS[city] || CITY_CENTERS["台北市"];
      const fleet = {
        id: cleanId, name: name.trim(), city: city || "台北市",
        contact: (contact || "").trim() || "車隊調度員",
        phone: (phone || "").trim(),
        driverCenter: center,
        createdAt: Date.now()
      };
      await ref.set(fleet);
      // 同步建一位示範司機方便立即展示
      await driversCol(cleanId).doc("demo-drv-" + cleanId).set({
        id: "demo-drv-" + cleanId, fleetId: cleanId,
        name: "示範司機", plate: "DEMO-888", phoneLast4: "0888",
        status: "approved", isDemo: true, createdAt: Date.now(), updatedAt: Date.now()
      });
      return fleet;
    }

    async function getAllOrdersForFleets(fleetIds) {
      const results = await Promise.all(fleetIds.map(async fid => {
        const snap = await ordersCol(fid).get();
        return snap.docs.map(d => d.data());
      }));
      return results.flat().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }

    function subscribeFleetOrders(fleetId, cb) {
      return ordersCol(fleetId).onSnapshot(snap => {
        const list = snap.docs.map(d => d.data())
          .filter(o => o.fleetId === fleetId)
          .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
        cb(list);
      }, err => console.error("orders onSnapshot error:", err));
    }

    function subscribeFleetDrivers(fleetId, cb) {
      return driversCol(fleetId).onSnapshot(snap => {
        const list = snap.docs.map(d => d.data())
          .filter(d => d.fleetId === fleetId)
          .sort((a, b) => {
            const rank = { pending_approval: 0, approved: 1, suspended: 2 };
            const r = (rank[a.status] ?? 9) - (rank[b.status] ?? 9);
            return r !== 0 ? r : (b.createdAt || 0) - (a.createdAt || 0);
          });
        cb(list);
      }, err => console.error("drivers onSnapshot error:", err));
    }

    function subscribeDriverRecord(fleetId, driverId, cb) {
      return driversCol(fleetId).doc(driverId).onSnapshot(doc => {
        cb(doc.exists ? doc.data() : null);
      }, err => console.error("driver doc onSnapshot error:", err));
    }

    async function getDemoDriver(fleetId) {
      const snap = await driversCol(fleetId).where("isDemo", "==", true).limit(1).get();
      if (!snap.empty) return snap.docs[0].data();
      const d = {
        id: "demo-drv-" + fleetId, fleetId, name: "王大哥（示範）", plate: "TDA-8866",
        phoneLast4: "8866", status: "approved", isDemo: true, createdAt: Date.now(), updatedAt: Date.now()
      };
      await driversCol(fleetId).doc(d.id).set(d);
      return d;
    }

    async function registerDriver(fleetId, { name, plate, phoneLast4 }) {
      const cleanPlate = plate.trim().toUpperCase().replace(/\s+/g, "");
      const id = "drv-" + cleanPlate.replace(/[^A-Z0-9]/g, "").toLowerCase() + "-" + phoneLast4.trim();
      const now = Date.now();
      const ref = driversCol(fleetId).doc(id);
      const snap = await ref.get();
      if (snap.exists) {
        return snap.data();
      }
      const rec = {
        id, fleetId, name: name.trim(), plate: cleanPlate,
        phoneLast4: phoneLast4.trim(),
        status: "pending_approval",
        isDemo: false,
        createdAt: now, updatedAt: now
      };
      await ref.set(rec);
      return rec;
    }

    /** 司機上線心跳：只更新 lastSeenAt / isOnline / dutyState（規則要求結果文件仍含 fleetId、status、name、plate） */
    async function updateDriverPresence(fleetId, driverId, info) {
      const patch = {
        lastSeenAt: Date.now(),
        isOnline: info && info.isOnline === false ? false : true,
        dutyState: (info && info.dutyState) || "idle",
        activeOrderId: (info && info.activeOrderId) || null
      };
      await driversCol(fleetId).doc(driverId).update(patch);
      return patch;
    }

    async function updateDriverStatus(fleetId, driverId, status) {
      await driversCol(fleetId).doc(driverId).update({
        status, updatedAt: Date.now()
      });
    }

    async function createOrder(fleetId, data) {
      const fleetSnap = await fleetsCol().doc(fleetId).get();
      const city = fleetSnap.exists ? fleetSnap.data().city : "台北市";
      const pLm = matchLandmark(data.pickup, city);
      const dLm = matchLandmark(data.dest, city);
      const now = Date.now();
      const id = "ord-" + fleetId.slice(0, 4) + "-" + String(now).slice(-6) + Math.floor(Math.random() * 10);
      const order = {
        id, fleetId, status: "pending",
        pickup: data.pickup.trim(),
        storefrontSign: (data.storefrontSign || "").trim() || (pLm && pLm.defaultSign) || "",
        pickupLat: typeof data.pickupLat === "number" ? data.pickupLat : pLm.lat,
        pickupLng: typeof data.pickupLng === "number" ? data.pickupLng : pLm.lng,
        lat: typeof data.pickupLat === "number" ? data.pickupLat : pLm.lat,
        lng: typeof data.pickupLng === "number" ? data.pickupLng : pLm.lng,
        geoSource: data.geoSource || (typeof data.pickupLat === "number" ? "lookup" : "fallback"),
        dest: data.dest.trim(),
        destLat: typeof data.destLat === "number" ? data.destLat : dLm.lat,
        destLng: typeof data.destLng === "number" ? data.destLng : dLm.lng,
        fare: Number(data.fare) || 0,
        passengerName: (data.passengerName || "").trim() || "現場乘客",
        passengerPhone: (data.passengerPhone || "").trim(),
        vehicleType: data.vehicleType || "一般四人座",
        note: (data.note || "").trim(),
        rawLineText: (data.rawLineText || "").trim(),
        driverId: null, driverName: null, driverPlate: null,
        reassignedCount: 0, lastReleasedBy: null, lastReleaseReason: null, lastReleasedAt: null,
        cancelNoticeForDriverId: null, cancelledAt: null,
        version: 1, createdAt: now, updatedAt: now
      };
      await ordersCol(fleetId).doc(id).set(order);
      return order;
    }

    async function patchOrderSign(orderId, fleetId, storefrontSign, lat, lng) {
      if (!storefrontSign) return null;
      const patch = { storefrontSign, updatedAt: Date.now() };
      if (typeof lat === "number" && typeof lng === "number") {
        patch.pickupLat = lat;
        patch.pickupLng = lng;
      }
      if (typeof lat === "number" && typeof lng === "number") { patch.lat = lat; patch.lng = lng; }
      await ordersCol(fleetId).doc(orderId).update(patch);
      return patch;
    }

    /**
     * Firestore runTransaction 原子鎖單（跨不同手機絕不重複搶單）
     */
    async function claimOrder(orderId, fleetId, driver) {
      const ref = ordersCol(fleetId).doc(orderId);
      const drvRef = driversCol(fleetId).doc(driver.id);
      return db.runTransaction(async (tx) => {
        const [ordSnap, drvSnap] = await Promise.all([tx.get(ref), tx.get(drvRef)]);
        if (!drvSnap.exists || drvSnap.data().status !== "approved") {
          return { ok: false, reason: "您的司機帳號尚未核准或已被停權，無法搶單" };
        }
        if (!ordSnap.exists) return { ok: false, reason: "找不到這筆訂單" };
        const ord = ordSnap.data();
        if (ord.fleetId !== fleetId) return { ok: false, reason: "訂單不屬於本車隊" };
        if (ord.status !== "pending") {
          return { ok: false, reason: "手慢一步！這筆單已被 " + (ord.driverName || "其他司機") + " 搶走了" };
        }
        const now = Date.now();
        const updated = Object.assign({}, ord, {
          status: "assigned",
          driverId: driver.id,
          driverName: driver.name,
          driverPlate: driver.plate,
          claimedAt: now,
          updatedAt: now,
          version: (ord.version || 1) + 1
        });
        tx.update(ref, {
          status: "assigned",
          driverId: driver.id,
          driverName: driver.name,
          driverPlate: driver.plate,
          claimedAt: now,
          updatedAt: now,
          version: updated.version
        });
        return { ok: true, order: updated };
      });
    }

    /**
     * 司機放棄這單：原子交易重設回 pending，記錄 reassignedCount 與 lastReleasedBy，即時重派給同群其他司機
     */
    async function releaseOrderByDriver(orderId, fleetId, driver, reason) {
      const ref = ordersCol(fleetId).doc(orderId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { ok: false, reason: "找不到訂單" };
        const ord = snap.data();
        if (ord.driverId !== driver.id) return { ok: false, reason: "這筆單目前不在您名下" };
        if (!["assigned", "arrived", "onboard"].includes(ord.status)) {
          return { ok: false, reason: "目前狀態無法放棄" };
        }
        const now = Date.now();
        const nextCount = (ord.reassignedCount || 0) + 1;
        tx.update(ref, {
          status: "pending",
          driverId: null,
          driverName: null,
          driverPlate: null,
          claimedAt: null,
          reassignedCount: nextCount,
          lastReleasedBy: driver.name + "（" + driver.plate + "）",
          lastReleaseReason: reason || "司機臨時有事",
          lastReleasedAt: now,
          updatedAt: now,
          version: (ord.version || 1) + 1
        });
        return { ok: true, reassignedCount: nextCount };
      });
    }

    /**
     * 群主按「客人取消」：轉為終態 cancelled_by_customer，不再重派，若已有司機接單則即時通知該司機
     */
    async function cancelOrderByCustomer(orderId, fleetId) {
      const ref = ordersCol(fleetId).doc(orderId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { ok: false, reason: "找不到訂單" };
        const ord = snap.data();
        if (ord.status === "completed" || ord.status === "cancelled_by_customer") {
          return { ok: false, reason: "訂單已結束" };
        }
        const now = Date.now();
        tx.update(ref, {
          status: "cancelled_by_customer",
          cancelNoticeForDriverId: ord.driverId || null,
          cancelledAt: now,
          updatedAt: now,
          version: (ord.version || 1) + 1
        });
        return { ok: true, hadDriver: !!ord.driverId, driverName: ord.driverName };
      });
    }

    async function updateOrderStatus(orderId, fleetId, nextStatus) {
      const ref = ordersCol(fleetId).doc(orderId);
      const now = Date.now();
      const patch = { status: nextStatus, updatedAt: now };
      if (nextStatus === "arrived") patch.arrivedAt = now;
      if (nextStatus === "onboard") patch.onboardAt = now;
      if (nextStatus === "completed") patch.completedAt = now;
      if (nextStatus === "pending") {
        patch.driverId = null;
        patch.driverName = null;
        patch.driverPlate = null;
        patch.claimedAt = null;
      }
      await ref.update(patch);
      return { ok: true };
    }

    return {
      mode: "firebase",
      projectId: config.projectId,
      init,
      resetDemoData,
      getFleets,
      subscribeFleets,
      createFleet,
      getAllOrdersForFleets,
      subscribeFleetOrders,
      subscribeFleetDrivers,
      subscribeDriverRecord,
      getDemoDriver,
      registerDriver,
      updateDriverStatus,
      updateDriverPresence,
      createOrder,
      patchOrderSign,
      claimOrder,
      releaseOrderByDriver,
      cancelOrderByCustomer,
      updateOrderStatus,
      getFirebaseConfig: getSavedFirebaseConfig,
      saveFirebaseConfig
    };
  }

  function create() {
    const cfg = getSavedFirebaseConfig();
    if (typeof firebase !== "undefined" && firebase.firestore && cfg && cfg.projectId) {
      return createFirestoreStore(cfg);
    }
    throw new Error("Firebase Firestore SDK 尚未載入，請確認網路連線");
  }

  global.SyncStore = {
    create,
    DEFAULT_FIREBASE_CONFIG,
    LANDMARKS,
    CITY_CENTERS,
    STATUS_META,
    DRIVER_STATUS_META,
    matchLandmark,
    parseLineRideText,
    lookupStorefrontSign
  };
})(window);
