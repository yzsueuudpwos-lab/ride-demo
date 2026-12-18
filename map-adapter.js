/*
 * 地圖轉接層（MapAdapter）
 * 借鏡 Traccar 地圖層解耦概念：App 只呼叫此介面，日後換 Google Maps API 不必動主程式。
 */
(function (global) {
  function createLeafletAdapter() {
    let map = null;
    const markers = {};
    let line = null;

    return {
      name: "leaflet",
      createMap(el, opts) {
        if (map) {
          map.remove();
          map = null;
        }
        map = L.map(el, { zoomControl: false, attributionControl: true, tap: true })
          .setView(opts.center, opts.zoom || 14);
        L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
          maxZoom: 19,
          attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>'
        }).addTo(map);
        L.control.zoom({ position: "bottomright" }).addTo(map);
        return map;
      },
      setView(center, zoom) {
        if (map) map.setView(center, zoom || 14, { animate: true });
      },
      addHtmlMarker(id, latlng, html, o = {}) {
        this.removeMarker(id);
        const icon = L.divIcon({
          className: "custom-div-icon",
          html,
          iconSize: o.size || [0, 0],
          iconAnchor: o.anchor || [0, 0]
        });
        const m = L.marker(latlng, { icon, zIndexOffset: o.zIndex || 0, keyboard: false }).addTo(map);
        if (o.onClick) m.on("click", o.onClick);
        markers[id] = m;
        return m;
      },
      getMarkerEl(id) { return markers[id] ? markers[id].getElement() : null; },
      removeMarker(id) {
        if (markers[id] && map) {
          map.removeLayer(markers[id]);
          delete markers[id];
        }
      },
      clearAllMarkers() {
        Object.keys(markers).forEach(id => this.removeMarker(id));
      },
      drawLine(points, style = {}) {
        this.clearLine();
        if (!map || !points || points.length < 2) return;
        line = L.polyline(points, Object.assign({
          color: "#f59e0b",
          weight: 5,
          opacity: 0.9,
          dashArray: "8 10",
          lineCap: "round"
        }, style)).addTo(map);
      },
      clearLine() {
        if (line && map) {
          map.removeLayer(line);
          line = null;
        }
      },
      fitPoints(points, padding = {}) {
        if (!map || !points || !points.length) return;
        if (points.length === 1) {
          map.setView(points[0], 15, { animate: true });
          return;
        }
        const b = L.latLngBounds(points);
        map.fitBounds(b, {
          paddingTopLeft: [padding.left || 48, padding.top || 72],
          paddingBottomRight: [padding.right || 48, padding.bottom || 72],
          maxZoom: 15,
          animate: true
        });
      },
      invalidate() { if (map) setTimeout(() => map && map.invalidateSize(), 60); }
    };
  }

  global.MapAdapter = { create: createLeafletAdapter };
})(window);
