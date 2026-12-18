/*
 * 多車隊同步與儲存層（SyncStore）
 * 借鏡架構：
 *  - Fleetbase：以 fleetId 嚴格隔離各車隊訂單、清楚的訂單狀態機
 *  - Namma Yatri：原子鎖單（防兩位司機同時搶到同一張單）與司機行程推進
 * 同步模式：
 *  - 預設：IndexedDB + BroadcastChannel（同瀏覽器多分頁／多視窗即時同步，免伺服器免註冊）
 *  - 進階：預留 Firebase Firestore 接頭（填入 firebaseConfig 即可升級跨手機雲端即時同步＋runTransaction 原子鎖單）
 */
(function (global) {
  "use strict";

  const DB_NAME = "multifleet_dispatch_v1";
  const DB_VERSION = 1;
  const CHANNEL_NAME = "multifleet_dispatch_sync_v1";
  const FB_CONFIG_KEY = "multifleet_firebase_config_v1";

  // 台灣常見地標座標庫（含常用門口顯眼招牌，供離線優雅降級與快速點選）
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
    // 高雄
    { name: "高鐵左營站", defaultSign: "7-ELEVEN 高鐵左營門市 門口", city: "高雄市", lat: 22.6873, lng: 120.3075, aliases: ["左營高鐵", "左營站", "新左營"] },
    { name: "高雄國際機場", defaultSign: "高雄機場 國際線 1號門臨停區", city: "高雄市", lat: 22.5771, lng: 120.3500, aliases: ["小港機場", "高雄機場"] },
    { name: "瑞豐夜市", defaultSign: "屈臣氏 瑞豐裕誠門市 門口", city: "高雄市", lat: 22.6660, lng: 120.2999, aliases: ["瑞豐", "巨蛋", "漢神巨蛋"] },
    { name: "義享天地", defaultSign: "星巴克 義享門市 1F 門口", city: "高雄市", lat: 22.6566, lng: 120.3065, aliases: ["義享", "凹子底"] },
    { name: "美麗島站", defaultSign: "7-ELEVEN 六合門市 門口", city: "高雄市", lat: 22.6314, lng: 120.3019, aliases: ["六合夜市", "美麗島"] },
    { name: "駁二藝術特區", defaultSign: "誠品生活 駁二店 門口", city: "高雄市", lat: 22.6201, lng: 120.2816, aliases: ["駁二", "鹽埕埔"] },
    { name: "夢時代購物中心", defaultSign: "星巴克 夢時代門市 門口", city: "高雄市", lat: 22.5951, lng: 120.3069, aliases: ["夢時代", "凱旋"] },
    { name: "高雄車站", defaultSign: "高雄車站 建國二路臨停區", city: "高雄市", lat: 22.6396, lng: 120.3026, aliases: ["高雄火車站"] },
    // 台中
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
    pending:   { label: "待搶單",       step: 0, color: "amber" },
    assigned:  { label: "前往上車點",   step: 1, color: "sky" },
    arrived:   { label: "已抵達上車點", step: 2, color: "violet" },
    onboard:   { label: "載客中",       step: 3, color: "emerald" },
    completed: { label: "已完成",       step: 4, color: "slate" },
    canceled:  { label: "已取消",       step: -1, color: "rose" }
  };

  function matchLandmark(text, fallbackCity) {
    if (!text) return null;
    const clean = text.replace(/\s+/g, "");
    for (const lm of LANDMARKS) {
      if (clean.includes(lm.name.replace(/\s+/g, ""))) return lm;
      for (const alias of lm.aliases) {
        if (clean.includes(alias.replace(/\s+/g, ""))) return lm;
      }
    }
    const center = CITY_CENTERS[fallbackCity] || CITY_CENTERS["台北市"];
    let h = 0;
    for (let i = 0; i < clean.length; i++) h = ((h << 5) - h + clean.charCodeAt(i)) | 0;
    const dLat = (((h % 100) / 100) - 0.5) * 0.022;
    const dLng = ((((h >> 7) % 100) / 100) - 0.5) * 0.024;
    return { name: text, city: fallbackCity || "台北市", lat: center.lat + dLat, lng: center.lng + dLng, approx: true };
  }

  /**
   * 智慧解析 LINE 群組叫車訊息
   * 例：「忠孝復興3號出口 到 桃園機場二航 現金1200 陳先生 0912345678 兩件大行李」
   */
  function parseLineRideText(raw, city) {
    const text = (raw || "").trim();
    if (!text) return null;

    const result = {
      pickup: "",
      dest: "",
      fare: "",
      passengerName: "",
      passengerPhone: "",
      vehicleType: "一般四人座",
      note: "",
      matchedCount: 0
    };

    let work = text.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();

    // 1. 擷取手機
    const phoneMatch = work.match(/09\d{2}[-\s]?\d{3}[-\s]?\d{3}/);
    if (phoneMatch) {
      result.passengerPhone = phoneMatch[0].replace(/[-\s]/g, "");
      work = work.replace(phoneMatch[0], " ");
      result.matchedCount++;
    }

    // 2. 擷取車資
    const fareMatch = work.match(/(?:現金|車資|預估|報價|NT\$?|\$)\s*(\d{2,5})\s*元?|(\d{2,5})\s*元/i);
    if (fareMatch) {
      result.fare = fareMatch[1] || fareMatch[2];
      work = work.replace(fareMatch[0], " ");
      result.matchedCount++;
    }

    // 3. 擷取乘客稱呼
    const nameMatch = work.match(/([\u4e00-\u9fffA-Za-z]{1,4}(?:先生|小姐|女士|大哥|大姐|大姊|老師|經理|總))/);
    if (nameMatch) {
      result.passengerName = nameMatch[1];
      work = work.replace(nameMatch[0], " ");
      result.matchedCount++;
    }

    // 4. 擷取車種
    if (/九人座|9人座|保母車/.test(work)) {
      result.vehicleType = "九人座商務";
    } else if (/休旅|SUV|七人座|7人座|大車|Wish/i.test(work)) {
      result.vehicleType = "休旅／大車";
    } else if (/多元|黑車|高級|賓士|特斯拉/i.test(work)) {
      result.vehicleType = "尊榮多元車";
    }

    // 5. 擷取 上車 -> 目的地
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

    // 6. 備註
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

  /**
   * 「看招牌停車」全自動查詢門口商家招牌名稱
   * 1. OpenStreetMap Nominatim 定位座標與 POI
   * 2. Overpass API 查半徑 45 公尺內顯眼店家（優先便利商店、咖啡、速食、藥妝、銀行、百貨）
   * 3. 離線或逾時時優雅降級為常用地標招牌，絕不報錯
   */
  async function lookupStorefrontSign(address, fallbackLat, fallbackLng, city) {
    const query = (address || "").trim();
    const localLm = matchLandmark(query, city);
    let lat = typeof fallbackLat === "number" ? fallbackLat : (localLm ? localLm.lat : null);
    let lng = typeof fallbackLng === "number" ? fallbackLng : (localLm ? localLm.lng : null);
    const candidates = [];

    function pushCandidate(name, score, tag) {
      const clean = (name || "").trim();
      if (!clean) return;
      if (candidates.some(c => c.name === clean)) return;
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
      } catch (_) {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }

    if (query) {
      const q = /台灣|臺灣|台北|新北|桃園|台中|台南|高雄/.test(query) ? query : ((city || "台灣") + " " + query);
      const nomUrl = "https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&namedetails=1&countrycodes=tw&limit=1&accept-language=zh-TW&q=" + encodeURIComponent(q);
      const nomData = await fetchWithTimeout(nomUrl, { headers: { "Accept": "application/json" } }, 4500);
      if (Array.isArray(nomData) && nomData.length > 0) {
        const hit = nomData[0];
        const nLat = parseFloat(hit.lat);
        const nLng = parseFloat(hit.lon);
        if (!Number.isNaN(nLat) && !Number.isNaN(nLng)) {
          lat = nLat;
          lng = nLng;
        }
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
          if (name) {
            pushCandidate(name, scorePoi(name, tags), tags.shop || tags.amenity || tags.tourism || "POI");
          }
        }
      }
    }

    if (localLm && localLm.defaultSign) {
      pushCandidate(localLm.defaultSign, candidates.length ? 55 : 95, "地標常用招牌");
    }

    candidates.sort((a, b) => b.score - a.score);
    const fmt = (n) => (/門口|大廳|臨停|大門|旁|柱/.test(n) ? n : n + " 門口");
    const best = candidates.length ? fmt(candidates[0].name) : "";

    return {
      sign: best,
      lat,
      lng,
      candidates: candidates.slice(0, 4).map(c => fmt(c.name)),
      source: candidates.length ? candidates[0].tag : "none"
    };
  }

  function buildSeedData() {
    const now = Date.now();
    const fleets = [
      {
        id: "paoge",
        name: "炮哥台北車隊",
        city: "台北市",
        contact: "炮哥",
        phone: "0910-888-168",
        driverCenter: { lat: 25.0523, lng: 121.5333, label: "中山區・松江長春路口" },
        createdAt: now - 86400000 * 3
      },
      {
        id: "azheng",
        name: "阿正高雄車隊",
        city: "高雄市",
        contact: "阿正",
        phone: "0922-666-520",
        driverCenter: { lat: 22.6685, lng: 120.3045, label: "左營巨蛋・博愛二路" },
        createdAt: now - 86400000 * 2
      }
    ];

    const orders = [
      {
        id: "ord-pg-101",
        fleetId: "paoge",
        status: "pending",
        pickup: "行天宮站 2 號出口（松江路）",
        storefrontSign: "7-ELEVEN 行天宮門市 門口",
        pickupLat: 25.0599,
        pickupLng: 121.5332,
        dest: "台北車站（忠孝西路）",
        destLat: 25.0478,
        destLng: 121.5170,
        fare: 220,
        passengerName: "林小姐",
        passengerPhone: "0912345601",
        vehicleType: "一般四人座",
        note: "站牌旁穿米色外套，趕高鐵",
        driverId: null,
        driverName: null,
        driverPlate: null,
        version: 1,
        createdAt: now - 1000 * 60 * 6,
        updatedAt: now - 1000 * 60 * 6
      },
      {
        id: "ord-pg-102",
        fleetId: "paoge",
        status: "pending",
        pickup: "松江南京站 5 號出口（南京東路二段）",
        storefrontSign: "星巴克 松江南京門市 門口",
        pickupLat: 25.0520,
        pickupLng: 121.5331,
        dest: "台北 101（市府路）",
        destLat: 25.0339,
        destLng: 121.5645,
        fare: 280,
        passengerName: "張先生",
        passengerPhone: "0988123402",
        vehicleType: "休旅／大車",
        note: "兩件登機箱，需要發票收據",
        driverId: null,
        driverName: null,
        driverPlate: null,
        version: 1,
        createdAt: now - 1000 * 60 * 3,
        updatedAt: now - 1000 * 60 * 3
      },
      {
        id: "ord-pg-103",
        fleetId: "paoge",
        status: "onboard",
        pickup: "林森北路 錢櫃",
        storefrontSign: "錢櫃 林森店 1F 大廳前",
        pickupLat: 25.0548,
        pickupLng: 121.5256,
        dest: "板橋車站",
        destLat: 25.0143,
        destLng: 121.4637,
        fare: 420,
        passengerName: "黃大哥",
        passengerPhone: "0935777803",
        vehicleType: "尊榮多元車",
        note: "熟客，現金結帳",
        driverId: "drv-li",
        driverName: "阿明哥",
        driverPlate: "TDE-5588",
        version: 3,
        createdAt: now - 1000 * 60 * 24,
        updatedAt: now - 1000 * 60 * 9,
        claimedAt: now - 1000 * 60 * 22,
        onboardAt: now - 1000 * 60 * 9
      },
      {
        id: "ord-az-201",
        fleetId: "azheng",
        status: "pending",
        pickup: "高鐵左營站（4 號出口臨停區）",
        storefrontSign: "7-ELEVEN 高鐵左營門市 門口",
        pickupLat: 22.6873,
        pickupLng: 120.3075,
        dest: "義享天地",
        destLat: 22.6566,
        destLng: 120.3065,
        fare: 260,
        passengerName: "許小姐",
        passengerPhone: "0963111201",
        vehicleType: "一般四人座",
        note: "剛下高鐵，帶一位小朋友",
        driverId: null,
        driverName: null,
        driverPlate: null,
        version: 1,
        createdAt: now - 1000 * 60 * 5,
        updatedAt: now - 1000 * 60 * 5
      },
      {
        id: "ord-az-202",
        fleetId: "azheng",
        status: "pending",
        pickup: "瑞豐夜市（裕誠路入口）",
        storefrontSign: "屈臣氏 瑞豐裕誠門市 門口",
        pickupLat: 22.6660,
        pickupLng: 120.2999,
        dest: "高雄國際機場",
        destLat: 22.5771,
        destLng: 120.3500,
        fare: 550,
        passengerName: "蔡先生",
        passengerPhone: "0975222302",
        vehicleType: "休旅／大車",
        note: "三件大行李，趕晚班機",
        driverId: null,
        driverName: null,
        driverPlate: null,
        version: 1,
        createdAt: now - 1000 * 60 * 2,
        updatedAt: now - 1000 * 60 * 2
      }
    ];

    return { fleets, orders };
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("fleets")) {
          db.createObjectStore("fleets", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("orders")) {
          const os = db.createObjectStore("orders", { keyPath: "id" });
          os.createIndex("fleetId", "fleetId", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function idbGetAll(db, storeName) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  function idbPut(db, storeName, item) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(item);
      tx.oncomplete = () => resolve(item);
      tx.onerror = () => reject(tx.error);
    });
  }

  function createLocalStore() {
    let dbPromise = null;
    const listeners = new Set();
    let bc = null;

    if (typeof BroadcastChannel !== "undefined") {
      bc = new BroadcastChannel(CHANNEL_NAME);
      bc.onmessage = (ev) => {
        if (ev.data && ev.data.type === "sync") notify(ev.data.reason || "remote");
      };
    }

    window.addEventListener("storage", (ev) => {
      if (ev.key === CHANNEL_NAME) notify("storage");
    });

    function notify(reason) {
      listeners.forEach(fn => {
        try { fn({ reason, mode: "local" }); } catch (e) { console.error(e); }
      });
    }

    function broadcast(reason) {
      if (bc) bc.postMessage({ type: "sync", reason, ts: Date.now() });
      try { localStorage.setItem(CHANNEL_NAME, String(Date.now()) + ":" + reason); } catch (_) {}
      notify(reason);
    }

    async function getDb() {
      if (!dbPromise) dbPromise = openDb();
      return dbPromise;
    }

    async function init() {
      const db = await getDb();
      const existingFleets = await idbGetAll(db, "fleets");
      if (!existingFleets.length) await resetDemoData();
      return { mode: "local", modeLabel: "本機多分頁即時同步（IndexedDB + BroadcastChannel）" };
    }

    async function resetDemoData() {
      const db = await getDb();
      const seed = buildSeedData();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(["fleets", "orders"], "readwrite");
        tx.objectStore("fleets").clear();
        tx.objectStore("orders").clear();
        seed.fleets.forEach(f => tx.objectStore("fleets").put(f));
        seed.orders.forEach(o => tx.objectStore("orders").put(o));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      broadcast("reset");
    }

    async function getFleets() {
      const db = await getDb();
      const list = await idbGetAll(db, "fleets");
      return list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    }

    async function createFleet({ id, name, city, contact, phone }) {
      const db = await getDb();
      const cleanId = (id || "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "") ||
        ("fleet-" + Math.random().toString(36).slice(2, 7));
      const existing = await idbGetAll(db, "fleets");
      if (existing.some(f => f.id === cleanId)) {
        throw new Error("車隊代碼「" + cleanId + "」已存在，請換一個代碼");
      }
      const center = CITY_CENTERS[city] || CITY_CENTERS["台北市"];
      const fleet = {
        id: cleanId,
        name: name.trim(),
        city: city || "台北市",
        contact: (contact || "").trim() || "車隊調度員",
        phone: (phone || "").trim(),
        driverCenter: center,
        createdAt: Date.now()
      };
      await idbPut(db, "fleets", fleet);
      broadcast("fleet:created");
      return fleet;
    }

    async function getAllOrders() {
      const db = await getDb();
      const list = await idbGetAll(db, "orders");
      return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    }

    async function getOrdersByFleet(fleetId) {
      if (!fleetId) return [];
      const db = await getDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("orders", "readonly");
        const idx = tx.objectStore("orders").index("fleetId");
        const req = idx.getAll(IDBKeyRange.only(fleetId));
        req.onsuccess = () => {
          const list = (req.result || []).filter(o => o.fleetId === fleetId);
          list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          resolve(list);
        };
        req.onerror = () => reject(req.error);
      });
    }

    async function createOrder(fleetId, data) {
      if (!fleetId) throw new Error("缺少車隊代碼");
      const db = await getDb();
      const fleets = await idbGetAll(db, "fleets");
      const fleet = fleets.find(f => f.id === fleetId);
      const city = fleet ? fleet.city : "台北市";
      const pLm = matchLandmark(data.pickup, city);
      const dLm = matchLandmark(data.dest, city);

      const now = Date.now();
      const order = {
        id: "ord-" + fleetId.slice(0, 4) + "-" + String(now).slice(-5) + Math.floor(Math.random() * 10),
        fleetId,
        status: "pending",
        pickup: data.pickup.trim(),
        storefrontSign: (data.storefrontSign || "").trim() || (pLm && pLm.defaultSign) || "",
        pickupLat: typeof data.pickupLat === "number" ? data.pickupLat : pLm.lat,
        pickupLng: typeof data.pickupLng === "number" ? data.pickupLng : pLm.lng,
        dest: data.dest.trim(),
        destLat: typeof data.destLat === "number" ? data.destLat : dLm.lat,
        destLng: typeof data.destLng === "number" ? data.destLng : dLm.lng,
        fare: Number(data.fare) || 0,
        passengerName: (data.passengerName || "").trim() || "現場乘客",
        passengerPhone: (data.passengerPhone || "").trim(),
        vehicleType: data.vehicleType || "一般四人座",
        note: (data.note || "").trim(),
        rawLineText: (data.rawLineText || "").trim(),
        driverId: null,
        driverName: null,
        driverPlate: null,
        version: 1,
        createdAt: now,
        updatedAt: now
      };
      await idbPut(db, "orders", order);
      broadcast("order:created:" + fleetId);
      return order;
    }

    async function claimOrder(orderId, fleetId, driver) {
      const db = await getDb();
      const res = await new Promise((resolve, reject) => {
        const tx = db.transaction("orders", "readwrite");
        const store = tx.objectStore("orders");
        const req = store.get(orderId);
        let outcome = null;
        req.onsuccess = () => {
          const ord = req.result;
          if (!ord || ord.fleetId !== fleetId) {
            outcome = { ok: false, reason: "找不到這筆車隊訂單" };
            return;
          }
          if (ord.status !== "pending") {
            outcome = { ok: false, reason: "手慢一步！這筆單已被 " + (ord.driverName || "其他司機") + " 搶走了" };
            return;
          }
          const now = Date.now();
          ord.status = "assigned";
          ord.driverId = driver.id;
          ord.driverName = driver.name;
          ord.driverPlate = driver.plate;
          ord.claimedAt = now;
          ord.updatedAt = now;
          ord.version = (ord.version || 1) + 1;
          store.put(ord);
          outcome = { ok: true, order: ord };
        };
        tx.oncomplete = () => resolve(outcome);
        tx.onerror = () => reject(tx.error);
      });
      if (res && res.ok) broadcast("order:claimed:" + fleetId);
      return res;
    }

    async function updateOrderStatus(orderId, fleetId, nextStatus, extra = {}) {
      const db = await getDb();
      const res = await new Promise((resolve, reject) => {
        const tx = db.transaction("orders", "readwrite");
        const store = tx.objectStore("orders");
        const req = store.get(orderId);
        let outcome = null;
        req.onsuccess = () => {
          const ord = req.result;
          if (!ord || ord.fleetId !== fleetId) {
            outcome = { ok: false, reason: "找不到訂單" };
            return;
          }
          const now = Date.now();
          ord.status = nextStatus;
          ord.updatedAt = now;
          ord.version = (ord.version || 1) + 1;
          if (nextStatus === "arrived") ord.arrivedAt = now;
          if (nextStatus === "onboard") ord.onboardAt = now;
          if (nextStatus === "completed") ord.completedAt = now;
          if (nextStatus === "canceled") ord.canceledAt = now;
          if (nextStatus === "pending") {
            ord.driverId = null;
            ord.driverName = null;
            ord.driverPlate = null;
            ord.claimedAt = null;
          }
          Object.assign(ord, extra);
          store.put(ord);
          outcome = { ok: true, order: ord };
        };
        tx.oncomplete = () => resolve(outcome);
        tx.onerror = () => reject(tx.error);
      });
      if (res && res.ok) broadcast("order:updated:" + fleetId);
      return res;
    }

    async function patchOrderSign(orderId, fleetId, storefrontSign, lat, lng) {
      if (!storefrontSign) return null;
      const db = await getDb();
      const updated = await new Promise((resolve, reject) => {
        const tx = db.transaction("orders", "readwrite");
        const store = tx.objectStore("orders");
        const req = store.get(orderId);
        let out = null;
        req.onsuccess = () => {
          const ord = req.result;
          if (!ord || ord.fleetId !== fleetId) return;
          ord.storefrontSign = storefrontSign;
          if (typeof lat === "number" && typeof lng === "number") {
            ord.pickupLat = lat;
            ord.pickupLng = lng;
          }
          ord.updatedAt = Date.now();
          store.put(ord);
          out = ord;
        };
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
      });
      if (updated) broadcast("order:sign:" + fleetId);
      return updated;
    }

    function subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    }

    function getFirebaseConfig() {
      try {
        const raw = localStorage.getItem(FB_CONFIG_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (_) { return null; }
    }

    function saveFirebaseConfig(cfg) {
      if (!cfg) localStorage.removeItem(FB_CONFIG_KEY);
      else localStorage.setItem(FB_CONFIG_KEY, JSON.stringify(cfg));
    }

    return {
      mode: "local",
      init,
      resetDemoData,
      getFleets,
      createFleet,
      getAllOrders,
      getOrdersByFleet,
      createOrder,
      claimOrder,
      updateOrderStatus,
      patchOrderSign,
      subscribe,
      getFirebaseConfig,
      saveFirebaseConfig
    };
  }

  global.SyncStore = {
    create: createLocalStore,
    LANDMARKS,
    CITY_CENTERS,
    STATUS_META,
    matchLandmark,
    parseLineRideText,
    lookupStorefrontSign
  };
})(window);
