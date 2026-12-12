/*
 * 地圖轉接層（MapAdapter）
 * App 其他部分只呼叫這裡的函式，不直接碰 Leaflet。
 * 之後換成 Google Maps JavaScript API 時，只要改這個檔案（同樣的函式名稱與參數），app.js 不用動。
 *   createMap(el, {center, zoom})
 *   addHtmlMarker(id, latlng, html, {onClick, anchor, size, zIndex})
 *   updateHtmlMarker(id, html, className)
 *   setMarkerVisible(id, visible)
 *   removeMarker(id)
 *   drawLine(points, style) / clearLine()
 *   fitPoints(points, padding)
 */
(function (global) {
  function createLeafletAdapter() {
    let map = null;
    const markers = {};
    let line = null;

    return {
      name: "leaflet",
      createMap(el, opts) {
        map = L.map(el, { zoomControl: false, attributionControl: true, tap: true })
          .setView(opts.center, opts.zoom || 15);
        // OpenStreetMap 圖磚（免金鑰，依規定標示來源）。不要改用 Google 圖磚網址。
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> 貢獻者'
        }).addTo(map);
        return map;
      },
      addHtmlMarker(id, latlng, html, o = {}) {
        const icon = L.divIcon({ className: "", html, iconSize: o.size || [0, 0], iconAnchor: o.anchor || [0, 0] });
        const m = L.marker(latlng, { icon, zIndexOffset: o.zIndex || 0, keyboard: false }).addTo(map);
        if (o.onClick) m.on("click", o.onClick);
        markers[id] = m;
        return m;
      },
      getMarkerEl(id) { return markers[id] ? markers[id].getElement() : null; },
      removeMarker(id) { if (markers[id]) { map.removeLayer(markers[id]); delete markers[id]; } },
      drawLine(points, style = {}) {
        this.clearLine();
        // 示範用直線；正式版可換成 Google Directions 的實際路線
        line = L.polyline(points, Object.assign({ color: "#2f6bff", weight: 6, opacity: 0.9, dashArray: "1 12", lineCap: "round" }, style)).addTo(map);
      },
      clearLine() { if (line) { map.removeLayer(line); line = null; } },
      fitPoints(points, padding = {}) {
        const b = L.latLngBounds(points);
        map.fitBounds(b, {
          paddingTopLeft: [padding.left || 40, padding.top || 90],
          paddingBottomRight: [padding.right || 40, padding.bottom || 380],
          maxZoom: 16, animate: true
        });
      },
      invalidate() { if (map) map.invalidateSize(); }
    };
  }

  /* Google Maps 版本範例骨架（尚未啟用，需要 API 金鑰）：
  function createGoogleAdapter() {
    let map; const markers = {}; let line;
    return {
      name: "google",
      createMap(el, opts) { map = new google.maps.Map(el, { center: {lat: opts.center[0], lng: opts.center[1]}, zoom: opts.zoom, disableDefaultUI: true }); },
      addHtmlMarker(id, latlng, html, o = {}) { // 用 AdvancedMarkerElement 放自訂 HTML
        const div = document.createElement("div"); div.innerHTML = html;
        const m = new google.maps.marker.AdvancedMarkerElement({ map, position: {lat: latlng[0], lng: latlng[1]}, content: div });
        if (o.onClick) div.addEventListener("click", o.onClick);
        markers[id] = { m, div };
      },
      getMarkerEl(id) { return markers[id] ? markers[id].div : null; },
      removeMarker(id) { if (markers[id]) { markers[id].m.map = null; delete markers[id]; } },
      drawLine(points) { this.clearLine(); line = new google.maps.Polyline({ map, path: points.map(p => ({lat: p[0], lng: p[1]})), strokeColor: "#2f6bff", strokeWeight: 6 }); },
      clearLine() { if (line) { line.setMap(null); line = null; } },
      fitPoints(points, padding = {}) { const b = new google.maps.LatLngBounds(); points.forEach(p => b.extend({lat: p[0], lng: p[1]})); map.fitBounds(b, { top: padding.top || 90, bottom: padding.bottom || 380, left: 40, right: 40 }); },
      invalidate() {}
    };
  } */

  global.MapAdapter = { create: createLeafletAdapter };
})(window);
