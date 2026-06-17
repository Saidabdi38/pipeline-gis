
(function () {
  "use strict";

  const mapElement = document.getElementById("map");
  if (!mapElement || !window.L) {
    return;
  }

  const DEFAULT_CENTER = [9.5071, 49.0830]; // Qardho default center when no map data exists
  const DEFAULT_ZOOM = 13;
  const isPdfReportMap = mapElement.classList.contains("pdf-report-live-map") || !!document.getElementById("pdfMapReport");

  const map = L.map("map", {
    zoomAnimation: false,
    fadeAnimation: false,
    markerZoomAnimation: false,
    preferCanvas: isPdfReportMap
  }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);

  const googleMap = L.tileLayer("https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", {
    maxZoom: 20,
    attribution: "Map data &copy; Google"
  });

  const street = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 20,
    attribution: "&copy; OpenStreetMap"
  });

  const topo = L.tileLayer("https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", {
    maxZoom: 17,
    attribution: "&copy; OpenTopoMap"
  });

  const satellite = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 19,
    attribution: "Tiles &copy; Esri"
  });

  googleMap.addTo(map);
  googleMap.on("tileerror", function () {
    if (map.hasLayer(googleMap)) {
      map.removeLayer(googleMap);
      street.addTo(map);
      currentBaseLayerForPdf = "street";
      exportPdfMapState();
    }
  });

  L.control.layers({
    "Google Map": googleMap,
    "Street Map": street,
    "Satellite Map": satellite,
    "Terrain/Topo Map": topo
  }).addTo(map);

  const defaultMapConfig = {
    label_font_size: 9,
    label_text_color: "#000000",
    label_background_color: "",
    label_background_opacity: 0,
    label_repeat_count: 1,
    label_offset_x: 0,
    label_offset_y: 0,
    active_line_color: "#2563eb",
    maintenance_line_color: "#f59e0b",
    damaged_line_color: "#dc2626",
    inactive_line_color: "#64748b",
    line_weight: 4,
    gps_point_color: "#0f766e",
    gps_point_radius: 3,
    borehole_marker_color: "#0f766e",
    borehole_marker_radius: 7,
    point_marker_color: "#7c3aed",
    point_marker_radius: 6,
    issue_color: "#dc2626"
  };

  let mapConfig = { ...defaultMapConfig };

  // State exported to the PDF map page so the PDF renders the same visible map
  // the user sees on the live Pipeline Map page.
  let currentMapDataForPdf = null;
  let currentBaseLayerForPdf = "google";
  let currentVisibilityForPdf = { pipelines: {}, boreholes: {}, points: {} };
  let currentRenderedLabelsForPdf = [];
  let pdfMapRenderReady = false;
  // Dynamic label rendering: labels are not permanently drawn at page load.
  // They are redrawn by zoom level to avoid clutter, especially on mobile.
  const routeLabelRecords = [];
  const activeRouteLabelLayers = [];
  let labelRefreshTimer = null;

  function cloneForStorage(value) {
    try {
      return JSON.parse(JSON.stringify(value || {}));
    } catch (error) {
      return {};
    }
  }

  function exportPdfMapState() {
    if (!currentMapDataForPdf) return;
    try {
      const center = map.getCenter();
      const state = {
        version: "live-map-state-v1",
        saved_at: Date.now(),
        baseLayer: currentBaseLayerForPdf,
        mapView: {
          center: [center.lat, center.lng],
          zoom: map.getZoom(),
          bounds: (function () {
            const b = map.getBounds();
            return [[b.getSouth(), b.getWest()], [b.getNorth(), b.getEast()]];
          }())
        },
        visibility: cloneForStorage(currentVisibilityForPdf),
        renderedLabels: cloneForStorage(currentRenderedLabelsForPdf),
        data: cloneForStorage(currentMapDataForPdf)
      };
      localStorage.setItem("plinesgis_pdf_map_state", JSON.stringify(state));
    } catch (error) {
      console.warn("Could not export PDF map state", error);
    }
  }

  map.on("baselayerchange", function (event) {
    const name = (event && event.name || "").toLowerCase();
    if (name.includes("google")) currentBaseLayerForPdf = "google";
    else if (name.includes("satellite")) currentBaseLayerForPdf = "satellite";
    else if (name.includes("terrain") || name.includes("topo")) currentBaseLayerForPdf = "terrain";
    else currentBaseLayerForPdf = "street";
    exportPdfMapState();
  });


  function hexToRgba(hex, opacity) {
    const clean = String(hex || "#ffffff").replace("#", "").trim();
    const full = clean.length === 3 ? clean.split("").map(x => x + x).join("") : clean;
    const num = parseInt(full, 16);
    if (Number.isNaN(num)) return `rgba(255,255,255,${opacity})`;
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r},${g},${b},${opacity})`;
  }

  function applyMapConfig(config) {
    mapConfig = { ...defaultMapConfig, ...(config || {}) };

    document.documentElement.style.setProperty("--map-label-font-size", `${mapConfig.label_font_size}px`);
    document.documentElement.style.setProperty("--map-label-color", mapConfig.label_text_color);
    document.documentElement.style.setProperty("--map-label-bg", "transparent");
  }

  function shortMapLabel(name) {
    name = (name || "").toString().trim();

    // M1 stays M1.
    if (/^M\d+$/i.test(name)) return name.toUpperCase();

    // L9/A, L1/B, L2/2 must stay complete. Previously these were shortened
    // to L9/L1/L2 because the fallback L-token regex stopped at the slash.
    if (/^L\d+(?:\/[A-Z0-9]+)+$/i.test(name)) {
      return name.toUpperCase();
    }

    // M1/L1/A -> L1/A, M1/L10/B -> L10/B.
    const slashParts = name.split("/").filter(Boolean);
    if (slashParts.length >= 2 && /^M\d+$/i.test(slashParts[0]) && /^L\d+$/i.test(slashParts[1])) {
      return slashParts.slice(1).join("/").toUpperCase();
    }

    // M1_L1_A_2_... -> L1/A, M1_L10_B_... -> L10/B.
    const parts = name.split(/[_\-\s]+/).filter(Boolean);
    const lIndex = parts.findIndex(part => /^L\d+$/i.test(part));
    if (lIndex !== -1) {
      const labelParts = [parts[lIndex].toUpperCase()];
      const next = parts[lIndex + 1];
      if (next && /^[A-Z0-9]+$/i.test(next)) {
        labelParts.push(next.toUpperCase());
      }
      return labelParts.join("/");
    }

    const lSlashMatch = name.match(/(?:^|[\/_\-\s])(L\d+(?:\/[A-Z0-9]+)+)(?=$|[\/_\-\s])/i);
    if (lSlashMatch) return lSlashMatch[1].toUpperCase();

    const lMatch = name.match(/(?:^|[\/_\-\s])(L\d+)(?=$|[\/_\-\s])/i);
    if (lMatch) return lMatch[1].toUpperCase();

    const mMatch = name.match(/M\d+/i);
    if (mMatch) return mMatch[0].toUpperCase();

    return name;
  }

  function isValidHexColor(value) {
    return /^#[0-9A-F]{6}$/i.test(String(value || "").trim());
  }

  function lineColor(status, pipeline) {
    const configuredColor = String((pipeline && pipeline.map_line_color) || "").trim();
    if (isValidHexColor(configuredColor)) return configuredColor;

    status = (status || "").toString().toLowerCase();
    if (status === "damaged" && isValidHexColor(mapConfig.damaged_line_color)) return mapConfig.damaged_line_color;
    if (status === "maintenance" && isValidHexColor(mapConfig.maintenance_line_color)) return mapConfig.maintenance_line_color;
    if (status === "inactive" && isValidHexColor(mapConfig.inactive_line_color)) return mapConfig.inactive_line_color;
    return isValidHexColor(mapConfig.active_line_color) ? mapConfig.active_line_color : "#2563eb";
  }

  function pipelineMapLabel(pipeline) {
    if (!pipeline) return "";
    const serverLabel = String(pipeline.map_label || pipeline.full_label || "").trim();
    if (serverLabel) return shortMapLabel(serverLabel);
    return shortMapLabel(pipeline.name || "");
  }

  function isMainLinePipeline(pipeline) {
    if (!pipeline) return false;
    const name = String(pipeline.name || "").trim();
    const main = String(pipeline.main_line || "").trim();
    const label = shortMapLabel(name);

    // Main route records are M-only routes. They may be stored as:
    //   M1
    //   M1_Haanta...
    //   M1-Haanta...
    // They must NOT contain a subline token like L1, L1/A, L2/2.
    const hasSublineToken = /(?:^|[\/_\-\s])L\d+(?:$|[\/_\-\s])/i.test(name);
    const labelIsMain = /^M\d+$/i.test(label);
    const nameIsMain = /^M\d+$/i.test(name);
    const sameAsMain = !!main && name.toLowerCase() === main.toLowerCase();
    const startsWithMainOnly = !!main && name.toLowerCase().startsWith(main.toLowerCase()) && !hasSublineToken;

    // A route that contains an L-token is a subline even if its stored name
    // begins with M1/M2/etc.  This keeps default thickness at 2 for sublines
    // such as M1_L1_A, while pure main routes use thickness 4.
    if (hasSublineToken) return false;
    return nameIsMain || sameAsMain || labelIsMain || startsWithMainOnly;
  }

  function lineWeight(pipeline) {
    const mainLine = isMainLinePipeline(pipeline);
    const selectedRaw = pipeline ? pipeline.map_line_weight : null;
    const selected = selectedRaw === null || selectedRaw === undefined || selectedRaw === '' ? null : Number(selectedRaw);
    if (selected !== null && !Number.isNaN(selected) && selected > 0) {
      return selected;
    }
    return mainLine ? 4 : 2;
  }

  function pipelineGpsPointColor(pipeline) {
    return (pipeline && pipeline.map_gps_point_color) || mapConfig.gps_point_color || "#0f766e";
  }

  function pipelineGpsPointRadius(pipeline) {
    const selected = Number(pipeline && pipeline.map_gps_point_radius);
    return Number.isFinite(selected) && selected > 0 ? selected : Number(mapConfig.gps_point_radius || 3);
  }

  function labelStyle(pipeline) {
    const savedFontSize = Number(pipeline && pipeline.map_label_font_size);
    const hasLineFontSize = Number.isFinite(savedFontSize) && savedFontSize > 0;
    const fontSize = hasLineFontSize ? savedFontSize : Number(mapConfig.label_font_size || 9);
    const textColor = (pipeline && pipeline.map_label_text_color) || mapConfig.label_text_color || "#000000";

    // No default label background for main lines or sublines.
    // A background is shown only when a line-specific background color is explicitly saved.
    const lineBgColor = String((pipeline && pipeline.map_label_background_color) || "").trim();
    const hasLineBackground = isValidHexColor(lineBgColor);
    const lineOpacity = (pipeline && pipeline.map_label_background_opacity !== null && pipeline.map_label_background_opacity !== undefined)
      ? Number(pipeline.map_label_background_opacity)
      : 0;

    return {
      fontSize,
      hasLineFontSize,
      textColor,
      background: hasLineBackground ? hexToRgba(lineBgColor, lineOpacity || 0.70) : "transparent"
    };
  }

  function effectiveLabelFontSize(label, pipeline) {
    // Restore normal readable label sizes. Main labels are only slightly larger.
    const savedFontSize = Number(pipeline && pipeline.map_label_font_size);
    if (Number.isFinite(savedFontSize) && savedFontSize > 0) return savedFontSize;
    return isMainLineLabel(label, pipeline) ? 11 : 9;
  }

  function effectiveLabelFontWeight(label, pipeline) {
    // Keep the current font size unchanged; all main-line and subline labels are bold.
    return '900';
  }

  function effectiveLabelTextShadow(label, pipeline) {
    return isMainLineLabel(label, pipeline)
      ? "0 0 2px #ffffff"
      : "none";
  }

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, function (ch) {
      return ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[ch] || ch;
    });
  }

  function distanceMeters(a, b) {
    const R = 6371000;
    const lat1 = a[0] * Math.PI / 180;
    const lat2 = b[0] * Math.PI / 180;
    const dLat = (b[0] - a[0]) * Math.PI / 180;
    const dLng = (b[1] - a[1]) * Math.PI / 180;
    const x = Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
  }

  function cleanAndSplitRoute(points) {
    const sorted = (points || []).slice().sort((a, b) => Number(a.sequence || 0) - Number(b.sequence || 0));
    const cleaned = [];
    const seen = new Set();

    sorted.forEach(pt => {
      const lat = Number(pt.lat ?? pt.latitude);
      const lng = Number(pt.lng ?? pt.longitude ?? pt.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

      const key = `${lat.toFixed(7)},${lng.toFixed(7)}`;
      if (seen.has(key)) return;

      seen.add(key);
      cleaned.push({ latlng: [lat, lng], sequence: Number(pt.sequence || 0) });
    });

    const segments = [];
    let current = [];
    const maxJumpMeters = 300;

    cleaned.forEach(pt => {
      if (current.length) {
        const prev = current[current.length - 1];
        const sequenceGap = pt.sequence && prev.sequence && Math.abs(pt.sequence - prev.sequence) > 100;
        const bigJump = distanceMeters(prev.latlng, pt.latlng) > maxJumpMeters;

        if (sequenceGap || bigJump) {
          if (current.length > 1) segments.push(current.map(x => x.latlng));
          current = [];
        }
      }
      current.push(pt);
    });

    if (current.length > 1) segments.push(current.map(x => x.latlng));
    return segments;
  }

  function segmentLength(segment) {
    let total = 0;
    for (let i = 1; i < segment.length; i++) {
      total += distanceMeters(segment[i - 1], segment[i]);
    }
    return total;
  }

  function getPointAtFraction(segment, fraction) {
    if (!segment || !segment.length) return null;
    if (segment.length === 1) return segment[0];

    const total = segmentLength(segment);
    if (!total) return segment[Math.floor(segment.length / 2)];

    const target = total * fraction;
    let travelled = 0;

    for (let i = 1; i < segment.length; i++) {
      const start = segment[i - 1];
      const end = segment[i];
      const part = distanceMeters(start, end);

      if (travelled + part >= target) {
        const ratio = part ? (target - travelled) / part : 0;
        return [
          start[0] + (end[0] - start[0]) * ratio,
          start[1] + (end[1] - start[1]) * ratio
        ];
      }

      travelled += part;
    }

    return segment[segment.length - 1];
  }

  function rememberRenderedLabelForPdf(label, point, pipeline) {
    if (!point || !pipeline) return;
    currentRenderedLabelsForPdf.push({
      pipeline_id: pipeline.id,
      pipeline_name: pipeline.name || "",
      main_line: pipeline.main_line || "",
      label: String(label || ""),
      lat: Number(point[0]),
      lng: Number(point[1]),
      is_main: isMainLineLabel(label, pipeline)
    });
  }

  function addSingleRouteLabel(layerGroup, label, point, pipeline) {
    if (!point) return null;

    const style = labelStyle(pipeline);
    const mainLabel = isMainLineLabel(label, pipeline);

    const globalX = Number(mapConfig.label_offset_x || 0);
    const globalY = Number(mapConfig.label_offset_y || 0);
    const lineX = Number((pipeline && pipeline.label_offset_x) || 0);
    const lineY = Number((pipeline && pipeline.label_offset_y) || 0);

    // Main line labels must not sit directly on top of the route.
    // Apply a safe default upward offset while still respecting saved offsets.
    const defaultMainOffsetY = mainLabel ? (isMobileMapView() ? -10 : -8) : -4;
    const offsetX = globalX + lineX;
    const offsetY = globalY + lineY + defaultMainOffsetY;

    const tooltip = L.tooltip({
      permanent: true,
      direction: "top",
      offset: [offsetX, offsetY],
      opacity: 0.95,
      className: mainLabel ? "pipeline-label main-line-label" : "pipeline-label subline-label"
    })
      .setLatLng(point)
      .setContent(function () {
        const fontSize = effectiveLabelFontSize(label, pipeline);
        const fontWeight = effectiveLabelFontWeight(label, pipeline);
        const textShadow = effectiveLabelTextShadow(label, pipeline);
        return `<span class="pipeline-label-text" style="font-size:${fontSize}px !important;font-weight:${fontWeight} !important;color:${style.textColor};background:${style.background};text-shadow:${textShadow};">${escapeHtml(label)}</span>`;
      }());

    tooltip.addTo(layerGroup);
    rememberRenderedLabelForPdf(label, point, pipeline);
    return tooltip;
  }

  function getPipelineRepeatCount(pipeline) {
    const lineRepeat = parseInt((pipeline && pipeline.label_repeat_count) || 0, 10);
    const globalRepeat = parseInt(mapConfig.label_repeat_count || 1, 10);
    const selectedRepeat = lineRepeat > 0 ? lineRepeat : globalRepeat;
    return Math.max(1, Math.min(50, Number.isFinite(selectedRepeat) ? selectedRepeat : 1));
  }

  function getPointAtRouteFraction(segments, fraction) {
    const validSegments = (segments || []).filter(segment => segment && segment.length);
    if (!validSegments.length) return null;

    const lengths = validSegments.map(segmentLength);
    const total = lengths.reduce((sum, value) => sum + value, 0);

    if (!total) {
      const first = validSegments[0];
      return first[Math.floor(first.length / 2)];
    }

    let target = total * fraction;

    for (let i = 0; i < validSegments.length; i++) {
      if (target <= lengths[i] || i === validSegments.length - 1) {
        const segmentFraction = lengths[i] ? target / lengths[i] : 0.5;
        return getPointAtFraction(validSegments[i], Math.max(0, Math.min(1, segmentFraction)));
      }
      target -= lengths[i];
    }

    const lastSegment = validSegments[validSegments.length - 1];
    return lastSegment[lastSegment.length - 1];
  }

  function isMobileMapView() {
    return window.matchMedia && window.matchMedia("(max-width: 768px)").matches;
  }

  function isMainLineLabel(label, pipeline) {
    const text = String(label || "").trim();
    const name = String((pipeline && pipeline.name) || "").trim();
    const main = String((pipeline && pipeline.main_line) || "").trim();

    // Main-line labels are simple M-number names, or records whose name is the same
    // as the main line. Sublines such as L1, L1/A, M1/L1, etc. are not main labels.
    return /^M\d+$/i.test(text) || (main && name.toLowerCase() === main.toLowerCase());
  }

  function labelVisibilityMode(zoom) {
    const mobile = isMobileMapView();

    // Mobile maps need stricter label density because the map is narrow.
    // Low zoom: only main-line labels.
    // Medium zoom: subline labels, one per line, with collision filtering.
    // High zoom: repeated labels if configured.
    if (mobile) {
      if (zoom <= 15) return "main";
      if (zoom <= 16) return "subline";
      return "repeat";
    }

    if (zoom <= 14) return "main";
    if (zoom <= 16) return "subline";
    return "repeat";
  }

  function shouldShowRouteLabel(label, pipeline, zoom) {
    const mode = labelVisibilityMode(zoom);
    const mainLabel = isMainLineLabel(label, pipeline);

    if (mode === "main") {
      return mainLabel;
    }

    // At medium and high zoom, show sublines and main lines, but collision control
    // still decides which labels are actually placed.
    return true;
  }

  function getEffectiveRepeatCount(pipeline, zoom) {
    const mode = labelVisibilityMode(zoom);
    if (mode !== "repeat") return 1;

    const repeat = getPipelineRepeatCount(pipeline);
    return isMobileMapView() ? Math.min(repeat, 2) : repeat;
  }

  function labelBoxForPoint(label, point, pipeline) {
    if (!point) return null;
    const projected = map.latLngToContainerPoint(point);
    if (!projected) return null;

    const style = labelStyle(pipeline);
    const mainLabel = isMainLineLabel(label, pipeline);
    const fontSize = effectiveLabelFontSize(label, pipeline);
    const mobileExtra = isMobileMapView() ? 26 : 16;
    const width = Math.max(mainLabel ? 48 : 42, String(label || "").length * fontSize * 0.82 + mobileExtra);
    const height = fontSize + (isMobileMapView() ? 20 : 14);

    const globalX = Number(mapConfig.label_offset_x || 0);
    const globalY = Number(mapConfig.label_offset_y || 0);
    const lineX = Number((pipeline && pipeline.label_offset_x) || 0);
    const lineY = Number((pipeline && pipeline.label_offset_y) || 0);
    const defaultMainOffsetY = mainLabel ? (isMobileMapView() ? -10 : -8) : -4;
    const x = projected.x + globalX + lineX;
    const y = projected.y + globalY + lineY + defaultMainOffsetY;

    return {
      left: x - width / 2,
      right: x + width / 2,
      top: y - height / 2,
      bottom: y + height / 2
    };
  }

  function boxesOverlap(a, b, padding) {
    padding = Number(padding || 0);
    return !(a.right + padding < b.left ||
             a.left - padding > b.right ||
             a.bottom + padding < b.top ||
             a.top - padding > b.bottom);
  }

  function canPlaceLabel(labelBoxes, label, point, pipeline) {
    const box = labelBoxForPoint(label, point, pipeline);
    if (!box) return false;

    // Do not place labels where they would be clipped by the map edge.
    const size = map.getSize();
    const edgeMargin = isMobileMapView() ? 10 : 6;
    if (box.left < edgeMargin || box.top < edgeMargin ||
        box.right > size.x - edgeMargin || box.bottom > size.y - edgeMargin) {
      return false;
    }

    const padding = isMobileMapView() ? 14 : 8;
    const overlaps = labelBoxes.some(existing => boxesOverlap(existing, box, padding));
    if (overlaps) return false;
    labelBoxes.push(box);
    return true;
  }

  function clearRouteLabels() {
    activeRouteLabelLayers.forEach(item => {
      try {
        if (item.layerGroup && item.layer) item.layerGroup.removeLayer(item.layer);
        else if (item.layer) map.removeLayer(item.layer);
      } catch (error) {
        // Ignore stale Leaflet layers.
      }
    });
    activeRouteLabelLayers.length = 0;
  }

  function addRouteLabels(layerGroup, label, routeSegments, pipeline, labelBoxes) {
    const zoom = map.getZoom();
    if (!shouldShowRouteLabel(label, pipeline, zoom)) return;

    const segments = Array.isArray(routeSegments && routeSegments[0] && routeSegments[0][0])
      ? routeSegments
      : [routeSegments];

    if (!segments.length) return;

    const repeatCount = getEffectiveRepeatCount(pipeline, zoom);

    for (let i = 0; i < repeatCount; i++) {
      const fraction = (i + 1) / (repeatCount + 1);
      const point = getPointAtRouteFraction(segments, fraction);
      if (!canPlaceLabel(labelBoxes, label, point, pipeline)) continue;
      const layer = addSingleRouteLabel(layerGroup, label, point, pipeline);
      if (layer) activeRouteLabelLayers.push({ layerGroup, layer });
    }
  }

  function refreshRouteLabels() {
    clearRouteLabels();
    currentRenderedLabelsForPdf = [];
    const labelBoxes = [];
    routeLabelRecords.forEach(record => {
      if (!record.layerGroup || !map.hasLayer(record.layerGroup)) return;
      addRouteLabels(record.layerGroup, record.label, record.routeSegments, record.pipeline, labelBoxes);
    });
    exportPdfMapState();
  }

  function scheduleLabelRefresh() {
    clearTimeout(labelRefreshTimer);
    labelRefreshTimer = setTimeout(refreshRouteLabels, 80);
  }

  map.on("zoomend moveend", scheduleLabelRefresh);
  window.addEventListener("resize", scheduleLabelRefresh);

  function getSidebarContainer() {
    return document.getElementById("pipelineList") ||
           document.getElementById("pipeline-groups") ||
           document.querySelector(".pipeline-groups") ||
           document.querySelector(".pipeline-list");
  }

  function sublineLabel(pipelineName, mainName) {
    const name = (pipelineName || "").toString().trim();
    const main = (mainName || "").toString().trim();
    if (!name) return "Unnamed line";
    if (main && name.toLowerCase() === main.toLowerCase()) return name;
    if (main && name.toLowerCase().startsWith((main + "/").toLowerCase())) {
      return name.slice(main.length + 1);
    }
    return name;
  }

  function filterGroupedSidebar(list, query) {
    const q = (query || "").trim().toLowerCase();
    const sections = list.querySelectorAll(".map-sidebar-section");

    sections.forEach(section => {
      let visibleCount = 0;
      const titleText = (section.dataset.search || section.textContent || "").toLowerCase();
      section.querySelectorAll(".pipeline-map-button, .map-entity-row").forEach(item => {
        const itemText = (item.dataset.search || item.textContent || "").toLowerCase();
        const match = !q || titleText.includes(q) || itemText.includes(q);
        item.hidden = !match;
        if (match) visibleCount += 1;
      });
      section.hidden = visibleCount === 0 && q !== "";
      if (q && visibleCount > 0 && section.tagName.toLowerCase() === "details") section.open = true;
    });
  }

  function fitLayerOrPoint(layerOrPoint) {
    if (!layerOrPoint) return;
    if (Array.isArray(layerOrPoint)) {
      map.setView(layerOrPoint, Math.max(map.getZoom(), 18));
      return;
    }
    if (layerOrPoint.getBounds) {
      const bounds = layerOrPoint.getBounds();
      if (bounds.isValid()) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 18 });
    } else if (layerOrPoint.getLatLng) {
      map.setView(layerOrPoint.getLatLng(), Math.max(map.getZoom(), 18));
      if (layerOrPoint.openPopup) layerOrPoint.openPopup();
    }
  }

  function makeEntitySection(title, count) {
    const details = document.createElement("details");
    details.className = "mainline-group map-sidebar-section";
    details.dataset.search = title;
    details.open = false;

    const summary = document.createElement("summary");
    summary.innerHTML = `<span class="mainline-name">${title}</span><small>${count} items</small>`;
    details.appendChild(summary);

    const body = document.createElement("div");
    body.className = "subline-list map-entity-list";
    details.appendChild(body);
    return { details, body };
  }

  function checkboxRowMarkup(id, checked, label, text, extraHtml) {
    return `
      <label class="line-visibility-toggle entity-visibility-toggle" title="Show or hide ${label} on the map">
        <input type="checkbox" ${checked ? "checked" : ""} class="line-toggle entity-toggle" aria-label="Show or hide ${label}">
      </label>
      <span class="subline-name entity-name">${text}</span>
      ${extraHtml || ""}
    `;
  }

  function setLayerVisibility(layer, visible, type, id) {
    if (type && id !== undefined && id !== null) {
      const key = String(id);
      if (!currentVisibilityForPdf[type]) currentVisibilityForPdf[type] = {};
      currentVisibilityForPdf[type][key] = !!visible;
    }
    if (!layer) {
      exportPdfMapState();
      return;
    }
    if (visible) {
      if (!map.hasLayer(layer)) layer.addTo(map);
    } else if (map.hasLayer(layer)) {
      map.removeLayer(layer);
    }
    exportPdfMapState();
  }

  function buildGroupedSidebar(pipelines, pipelineLayers, boreholes, boreholeLayers, pointMarkers, pointLayers) {
    const list = getSidebarContainer();
    if (!list) return;

    list.innerHTML = "";

    const grouped = {};
    pipelines.forEach(p => {
      const main = p.main_line || "No Main Line";
      if (!grouped[main]) grouped[main] = { pipelines: [], points: [] };
      grouped[main].pipelines.push(p);
    });

    (pointMarkers || []).forEach(pt => {
      const main = pt.main_line || "No Main Line";
      if (!grouped[main]) grouped[main] = { pipelines: [], points: [] };
      grouped[main].points.push(pt);
    });

    Object.keys(grouped)
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .forEach((main, index) => {
        const lines = grouped[main].pipelines.slice().sort((a, b) => (a.name || "").localeCompare((b.name || ""), undefined, { numeric: true }));
        const pointsForMain = grouped[main].points.slice().sort((a, b) => (a.name || "").localeCompare((b.name || ""), undefined, { numeric: true }));
        const itemCount = lines.length + pointsForMain.length;
        const details = document.createElement("details");
        details.className = "mainline-group map-sidebar-section";
        details.dataset.main = main;
        details.dataset.search = `${main} ${lines.map(x => x.name || "").join(" ")} ${pointsForMain.map(x => x.name || "").join(" ")}`;
        details.open = false;

        const summary = document.createElement("summary");
        summary.innerHTML = `<span class="mainline-name">${main}</span><small>${lines.length} lines, ${pointsForMain.length} points</small>`;
        details.appendChild(summary);

        const subList = document.createElement("div");
        subList.className = "subline-list";

        lines.forEach(p => {
          const item = document.createElement("div");
          item.className = "pipeline-item pipeline-map-button";
          const label = sublineLabel(p.name, main);
          item.dataset.search = `${main} ${p.name || ""} ${label} ${p.description || ""}`;
          item.innerHTML = checkboxRowMarkup(p.id, true, label, label, "");

          const toggle = item.querySelector(".line-toggle");
          toggle.addEventListener("click", (e) => e.stopPropagation());
          toggle.addEventListener("change", (e) => setLayerVisibility(pipelineLayers[p.id], e.target.checked, "pipelines", p.id));

          item.addEventListener("click", () => {
            const group = pipelineLayers[p.id];
            if (group) {
              if (!map.hasLayer(group)) {
                toggle.checked = true;
                group.addTo(map);
                currentVisibilityForPdf.pipelines[String(p.id)] = true;
                exportPdfMapState();
              }
              fitLayerOrPoint(group);
            }
          });
          subList.appendChild(item);
        });

        pointsForMain.forEach(pt => {
          const row = document.createElement("div");
          row.className = "pipeline-item map-entity-row point-map-row";
          row.dataset.search = `${pt.name || ""} ${pt.main_line || ""} ${pt.description || ""} point`;
          row.innerHTML = checkboxRowMarkup(pt.id, true, pt.name || "Point", pt.name || "Point", `<small>${pt.main_line || ""}</small>`);
          const toggle = row.querySelector(".entity-toggle");
          toggle.addEventListener("click", (e) => e.stopPropagation());
          toggle.addEventListener("change", (e) => setLayerVisibility(pointLayers[pt.id], e.target.checked, "points", pt.id));
          row.addEventListener("click", () => {
            const layer = pointLayers[pt.id];
            if (layer) {
              if (!map.hasLayer(layer)) {
                toggle.checked = true;
                layer.addTo(map);
                currentVisibilityForPdf.points[String(pt.id)] = true;
                exportPdfMapState();
              }
              fitLayerOrPoint(layer);
            }
          });
          subList.appendChild(row);
        });

        if (itemCount > 0) {
          details.appendChild(subList);
          list.appendChild(details);
        }
      });

    const validBoreholes = (boreholes || []).filter(b => Number.isFinite(Number(b.lat)) && Number.isFinite(Number(b.lng)));
    if (validBoreholes.length) {
      const section = makeEntitySection("Boreholes", validBoreholes.length);
      section.details.open = false;
      validBoreholes.forEach(b => {
        const row = document.createElement("div");
        row.className = "pipeline-item map-entity-row borehole-map-row";
        row.dataset.search = `${b.name || ""} ${b.description || ""} borehole`;
        row.innerHTML = checkboxRowMarkup(b.id, true, b.name || "Borehole", b.name || "Borehole", "");
        const toggle = row.querySelector(".entity-toggle");
        toggle.addEventListener("click", (e) => e.stopPropagation());
        toggle.addEventListener("change", (e) => setLayerVisibility(boreholeLayers[b.id], e.target.checked, "boreholes", b.id));
        row.addEventListener("click", () => {
          const layer = boreholeLayers[b.id];
          if (layer) {
            if (!map.hasLayer(layer)) {
              toggle.checked = true;
              layer.addTo(map);
            }
            fitLayerOrPoint(layer);
          }
        });
        section.body.appendChild(row);
      });
      list.appendChild(section.details);
    }

    const search = document.getElementById("mapLineSearch");
    if (search) {
      search.addEventListener("input", () => filterGroupedSidebar(list, search.value));
    }

    const expandAll = document.getElementById("expandAllLines");
    if (expandAll) {
      expandAll.addEventListener("click", () => {
        list.querySelectorAll(".mainline-group:not([hidden])").forEach(group => { group.open = true; });
      });
    }

    const collapseAll = document.getElementById("collapseAllLines");
    if (collapseAll) {
      collapseAll.addEventListener("click", () => {
        list.querySelectorAll(".mainline-group").forEach(group => { group.open = false; });
      });
    }
  }

  function renderPipelineMapData(data) {
      data = data || {};
      pdfMapRenderReady = false;
      applyMapConfig(data.map_config);

      const pipelines = data.pipelines || [];
      const boreholeData = data.boreholes || [];
      const pointMarkerData = data.point_markers || [];
      currentMapDataForPdf = cloneForStorage(data);
      currentVisibilityForPdf = { pipelines: {}, boreholes: {}, points: {} };
      pipelines.forEach(p => { currentVisibilityForPdf.pipelines[String(p.id)] = true; });
      boreholeData.forEach(b => { currentVisibilityForPdf.boreholes[String(b.id)] = true; });
      pointMarkerData.forEach(pt => { currentVisibilityForPdf.points[String(pt.id)] = true; });
      const bounds = [];
      const pipelineLayers = {};
      const boreholeLayers = {};
      const pointLayers = {};
      clearRouteLabels();
      routeLabelRecords.length = 0;

      pipelines.forEach(p => {
        const layerGroup = L.featureGroup().addTo(map);
        pipelineLayers[p.id] = layerGroup;

        const routeSegments = cleanAndSplitRoute(p.points || []);
        // IMPORTANT: Map label is short only.
        const mapLabel = pipelineMapLabel(p);

        routeSegments.forEach(segment => {
          const polyline = L.polyline(segment, {
            color: lineColor(p.status, p),
            weight: lineWeight(p),
            opacity: 0.95,
            lineCap: "round",
            lineJoin: "round"
          }).addTo(layerGroup);
          if (polyline.bringToFront) polyline.bringToFront();

          polyline.bindPopup(
            `<b>${p.name}</b><br>Map label: ${mapLabel}<br>${p.description || ""}<br>Main Line: ${p.main_line || ""}<br>Length: ${p.length} m<br>Points: ${(p.points || []).length}`
          );

          segment.forEach(ll => bounds.push(ll));

        });

        // Do not draw every saved pipeline GPS point on top of the route line.
        // Dense point markers can visually cover the configured pipeline color at normal zoom.
        // The route polyline below is the single visible pipeline layer.

        if (routeSegments.length) {
          routeLabelRecords.push({
            layerGroup: layerGroup,
            label: mapLabel,
            routeSegments: routeSegments,
            pipeline: p
          });
        }

        (p.issues || []).forEach(issue => {
          const lat = Number(issue.lat);
          const lng = Number(issue.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

          L.circleMarker([lat, lng], {
            radius: Number(mapConfig.gps_point_radius || 3) + 6,
            color: mapConfig.issue_color,
            fillColor: mapConfig.issue_color,
            fillOpacity: 0.45
          }).addTo(layerGroup)
            .bindPopup(`<b>${issue.issue_type}</b><br>${p.name}<br>${issue.description || ""}`);

          bounds.push([lat, lng]);
        });
      });

      const boreholeLayer = L.featureGroup().addTo(map);
      boreholeData.forEach(b => {
        const lat = Number(b.lat);
        const lng = Number(b.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        const boreholeColor = (b.map_marker_color || mapConfig.borehole_marker_color || "#0f766e");
        const boreholeRadius = Number(b.map_marker_radius || mapConfig.borehole_marker_radius || 7);
        const marker = L.circleMarker([lat, lng], {
          radius: boreholeRadius,
          color: boreholeColor,
          fillColor: boreholeColor,
          fillOpacity: 0.90,
          weight: 2
        }).addTo(boreholeLayer)
          .bindTooltip(b.name || "Borehole", { permanent: true, direction: "top", className: "map-entity-label borehole-label" })
          .bindPopup(`<b>Borehole: ${b.name || ""}</b><br>${b.description || ""}<br>Accuracy: ${b.accuracy || "-"} m`);
        boreholeLayers[b.id] = marker;
        bounds.push([lat, lng]);
      });

      const pointLayer = L.featureGroup().addTo(map);
      pointMarkerData.forEach(pt => {
        const lat = Number(pt.lat);
        const lng = Number(pt.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        const pointColor = (pt.map_marker_color || mapConfig.point_marker_color || "#7c3aed");
        const pointRadius = Number(pt.map_marker_radius || mapConfig.point_marker_radius || 6);
        const marker = L.circleMarker([lat, lng], {
          radius: pointRadius,
          color: pointColor,
          fillColor: pointColor,
          fillOpacity: 0.90,
          weight: 2
        }).addTo(pointLayer)
          .bindTooltip(pt.name || "Point", { permanent: true, direction: "top", className: "map-entity-label point-label" })
          .bindPopup(`<b>Point: ${pt.name || ""}</b><br>Main Line: ${pt.main_line || "-"}<br>${pt.description || ""}<br>Accuracy: ${pt.accuracy || "-"} m`);
        pointLayers[pt.id] = marker;
        bounds.push([lat, lng]);
      });

      buildGroupedSidebar(pipelines, pipelineLayers, boreholeData, boreholeLayers, pointMarkerData, pointLayers);

      setTimeout(() => {
        map.invalidateSize(false);
        if (bounds.length) {
          map.fitBounds(bounds, { padding: [30, 30], animate: false });
        } else {
          map.setView(DEFAULT_CENTER, DEFAULT_ZOOM, { animate: false });
        }
        map.invalidateSize(false);
        scheduleLabelRefresh();
        setTimeout(function () {
          map.invalidateSize(false);
          refreshRouteLabels();
          markPdfMapReadySoon();
        }, 500);
      }, 250);

  }


  function waitMs(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function waitForPdfMapRenderReady() {
    if (!isPdfReportMap) return;
    const started = Date.now();
    while (!pdfMapRenderReady && Date.now() - started < 6000) {
      await waitMs(150);
    }
    await waitMs(300);
  }

  function markPdfMapReadySoon() {
    if (!isPdfReportMap) return;
    pdfMapRenderReady = false;
    setTimeout(async function () {
      map.invalidateSize(false);
      refreshRouteLabels();
      await waitForLeafletTiles();
      map.invalidateSize(false);
      refreshRouteLabels();
      pdfMapRenderReady = true;
    }, 650);
  }


  function todayPdfDate() {
    const now = new Date();
    return now.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  }

  function waitForLeafletTiles() {
    return new Promise(function (resolve) {
      let pending = 0;
      let done = false;

      function finishSoon() {
        if (done) return;
        done = true;
        setTimeout(resolve, 250);
      }

      map.eachLayer(function (layer) {
        if (layer instanceof L.TileLayer) {
          const container = layer.getContainer && layer.getContainer();
          if (!container) return;
          container.querySelectorAll("img.leaflet-tile").forEach(function (img) {
            if (!img.complete || !img.naturalWidth) {
              pending += 1;
              const clear = function () {
                pending -= 1;
                if (pending <= 0) finishSoon();
              };
              img.addEventListener("load", clear, { once: true });
              img.addEventListener("error", clear, { once: true });
            }
          });
        }
      });

      if (pending <= 0) finishSoon();
      setTimeout(finishSoon, 2500);
    });
  }

  function setPdfOverlayVisibility(hidden) {
    if (!map || !map.getPanes) return [];
    const panes = map.getPanes();
    const names = ["overlayPane", "markerPane", "shadowPane", "tooltipPane", "popupPane"];
    const previous = [];
    names.forEach(function (name) {
      const pane = panes[name];
      if (!pane) return;
      previous.push([pane, pane.style.visibility]);
      pane.style.visibility = hidden ? "hidden" : "";
    });
    return previous;
  }

  function restorePdfOverlayVisibility(previous) {
    (previous || []).forEach(function (item) {
      item[0].style.visibility = item[1] || "";
    });
  }

  function getCanvasScale(canvas) {
    const rect = mapElement.getBoundingClientRect();
    return {
      x: rect.width ? canvas.width / rect.width : 1,
      y: rect.height ? canvas.height / rect.height : 1
    };
  }

  function drawPdfLineOnCanvas(ctx, canvas, segment, pipeline) {
    if (!segment || segment.length < 2) return;
    const scale = getCanvasScale(canvas);
    ctx.save();
    ctx.beginPath();
    segment.forEach(function (latlng, index) {
      const pt = map.latLngToContainerPoint(latlng);
      const x = pt.x * scale.x;
      const y = pt.y * scale.y;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = lineColor(pipeline.status, pipeline);
    ctx.lineWidth = Math.max(1, lineWeight(pipeline) * ((scale.x + scale.y) / 2));
    ctx.globalAlpha = 0.95;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
    ctx.restore();
  }

  function drawPdfLabelOnCanvas(ctx, canvas, label, latlng, pipeline) {
    if (!latlng) return;
    const scale = getCanvasScale(canvas);
    const pt = map.latLngToContainerPoint(latlng);
    const globalX = Number(mapConfig.label_offset_x || 0);
    const globalY = Number(mapConfig.label_offset_y || 0);
    const lineX = Number((pipeline && pipeline.label_offset_x) || 0);
    const lineY = Number((pipeline && pipeline.label_offset_y) || 0);
    const mainLabel = isMainLineLabel(label, pipeline);
    const defaultOffsetY = mainLabel ? -8 : -5;
    const style = labelStyle(pipeline);
    const fontSize = effectiveLabelFontSize(label, pipeline);
    const x = (pt.x + globalX + lineX) * scale.x;
    const y = (pt.y + globalY + lineY + defaultOffsetY) * scale.y;

    ctx.save();
    ctx.font = `${effectiveLabelFontWeight(label, pipeline)} ${fontSize * ((scale.x + scale.y) / 2)}px Arial, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (style.background && style.background !== "transparent") {
      const metrics = ctx.measureText(String(label || ""));
      const padX = (mainLabel ? 6 : 3) * scale.x;
      const padY = (mainLabel ? 4 : 2) * scale.y;
      const h = fontSize * scale.y + padY * 2;
      ctx.fillStyle = style.background;
      ctx.fillRect(x - metrics.width / 2 - padX, y - h / 2, metrics.width + padX * 2, h);
    }
    if (mainLabel) {
      ctx.lineWidth = Math.max(2, 2 * ((scale.x + scale.y) / 2));
      ctx.strokeStyle = "#ffffff";
      ctx.strokeText(String(label || ""), x, y);
    }
    ctx.fillStyle = style.textColor || "#000000";
    ctx.fillText(String(label || ""), x, y);
    ctx.restore();
  }

  function drawPdfMarkerOnCanvas(ctx, canvas, lat, lng, options) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const scale = getCanvasScale(canvas);
    const pt = map.latLngToContainerPoint([lat, lng]);
    const radius = Number(options.radius || 5) * ((scale.x + scale.y) / 2);
    ctx.save();
    ctx.beginPath();
    ctx.arc(pt.x * scale.x, pt.y * scale.y, radius, 0, Math.PI * 2);
    ctx.fillStyle = options.fill || options.color || "#0f766e";
    ctx.strokeStyle = options.color || "#0f766e";
    ctx.globalAlpha = options.opacity || 0.9;
    ctx.lineWidth = Math.max(1, 2 * ((scale.x + scale.y) / 2));
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawPdfVectorLayersOnCanvas(canvas) {
    if (!canvas || !currentMapDataForPdf) return canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) return canvas;
    const data = currentMapDataForPdf || {};
    const labelRecords = [];

    (data.pipelines || []).forEach(function (pipeline) {
      if (currentVisibilityForPdf.pipelines && currentVisibilityForPdf.pipelines[String(pipeline.id)] === false) return;
      const segments = cleanAndSplitRoute(pipeline.points || []);
      segments.forEach(function (segment) { drawPdfLineOnCanvas(ctx, canvas, segment, pipeline); });
      if (segments.length) labelRecords.push({ label: pipelineMapLabel(pipeline), routeSegments: segments, pipeline: pipeline });
      (pipeline.issues || []).forEach(function (issue) {
        const lat = Number(issue.lat), lng = Number(issue.lng);
        drawPdfMarkerOnCanvas(ctx, canvas, lat, lng, { color: mapConfig.issue_color || "#dc2626", fill: mapConfig.issue_color || "#dc2626", radius: Number(mapConfig.gps_point_radius || 3) + 6, opacity: 0.45 });
      });
    });

    (data.boreholes || []).forEach(function (b) {
      if (currentVisibilityForPdf.boreholes && currentVisibilityForPdf.boreholes[String(b.id)] === false) return;
      const lat = Number(b.lat), lng = Number(b.lng);
      drawPdfMarkerOnCanvas(ctx, canvas, lat, lng, { color: b.map_marker_color || mapConfig.borehole_marker_color || "#0f766e", fill: b.map_marker_color || mapConfig.borehole_marker_color || "#0f766e", radius: Number(b.map_marker_radius || mapConfig.borehole_marker_radius || 7), opacity: 0.9 });
    });

    (data.point_markers || []).forEach(function (pt) {
      if (currentVisibilityForPdf.points && currentVisibilityForPdf.points[String(pt.id)] === false) return;
      const lat = Number(pt.lat), lng = Number(pt.lng);
      drawPdfMarkerOnCanvas(ctx, canvas, lat, lng, { color: pt.map_marker_color || mapConfig.point_marker_color || "#7c3aed", fill: pt.map_marker_color || mapConfig.point_marker_color || "#7c3aed", radius: Number(pt.map_marker_radius || mapConfig.point_marker_radius || 6), opacity: 0.9 });
    });

    const boxes = [];
    labelRecords
      .sort(function (a, b) {
        const am = isMainLineLabel(a.label, a.pipeline) ? 0 : 1;
        const bm = isMainLineLabel(b.label, b.pipeline) ? 0 : 1;
        return am - bm;
      })
      .forEach(function (record) {
        if (!shouldShowRouteLabel(record.label, record.pipeline, map.getZoom())) return;
        const repeatCount = getEffectiveRepeatCount(record.pipeline, map.getZoom());
        for (let i = 0; i < repeatCount; i++) {
          const fraction = (i + 1) / (repeatCount + 1);
          const point = getPointAtRouteFraction(record.routeSegments, fraction);
          if (!point) continue;
          drawPdfLabelOnCanvas(ctx, canvas, record.label, point, record.pipeline);
        }
      });

    return canvas;
  }

  async function captureLiveMapImage() {
    if (!window.html2canvas) {
      throw new Error("html2canvas is not loaded.");
    }

    // html2canvas can misread Leaflet CSS transforms for SVG/vector panes on
    // the PDF page.  Capture only the correctly positioned tile layer, then
    // draw pipeline vectors and labels onto the canvas using Leaflet's own
    // latLngToContainerPoint projection. This keeps PDF lines aligned with OSM.
    await waitForPdfMapRenderReady();
    map.invalidateSize(false);
    refreshRouteLabels();
    await waitForLeafletTiles();
    await waitMs(300);
    map.invalidateSize(false);

    const hiddenPanes = isPdfReportMap ? setPdfOverlayVisibility(true) : [];
    try {
      const canvas = await window.html2canvas(mapElement, {
        useCORS: true,
        allowTaint: false,
        backgroundColor: "#ffffff",
        scale: Math.min(2, window.devicePixelRatio || 1),
        logging: false,
        scrollX: 0,
        scrollY: -window.scrollY,
        windowWidth: document.documentElement.clientWidth,
        windowHeight: document.documentElement.clientHeight
      });
      if (isPdfReportMap) drawPdfVectorLayersOnCanvas(canvas);
      return canvas;
    } finally {
      restorePdfOverlayVisibility(hiddenPanes);
    }
  }

  async function generatePdfFromLiveMap() {
    const button = document.getElementById("generatePdfMapFromLive");
    const originalText = button ? button.textContent : "";
    if (button) {
      button.disabled = true;
      button.textContent = "Generating PDF...";
    }

    try {
      const canvas = await captureLiveMapImage();
      if (!window.jspdf || !window.jspdf.jsPDF) {
        throw new Error("jsPDF is not loaded.");
      }

      const pdf = new window.jspdf.jsPDF({ orientation: "landscape", unit: "pt", format: "a4" });
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 10;
      const headerHeight = 72;
      const mapTop = headerHeight + 10;
      const mapMaxWidth = pageWidth - margin * 2;
      const mapMaxHeight = pageHeight - mapTop - margin;

      pdf.setFont("helvetica", "bold");
      pdf.setTextColor(15, 23, 42);
      pdf.setFontSize(30);
      pdf.text("Hodman Pipeline System", pageWidth / 2, 34, { align: "center" });

      pdf.setFontSize(10);
      pdf.setTextColor(0, 0, 0);
      pdf.text("Date: " + todayPdfDate(), margin, 56);
      pdf.text("Generated By: plinesgis.com", pageWidth / 2, 56, { align: "center" });
      pdf.text("Scale: N/A", pageWidth - margin - 70, 56);

      pdf.setDrawColor(148, 163, 184);
      pdf.setLineWidth(0.5);
      pdf.line(margin, 66, pageWidth - margin, 66);

      const image = canvas.toDataURL("image/png");
      const imageRatio = canvas.width / canvas.height;
      let drawWidth = mapMaxWidth;
      let drawHeight = drawWidth / imageRatio;
      if (drawHeight > mapMaxHeight) {
        drawHeight = mapMaxHeight;
        drawWidth = drawHeight * imageRatio;
      }
      const drawX = margin + (mapMaxWidth - drawWidth) / 2;

      pdf.addImage(image, "PNG", drawX, mapTop, drawWidth, drawHeight);
      pdf.save("hodman_pipeline_system_map.pdf");
    } catch (error) {
      console.error("PDF generation failed", error);
      alert("PDF generation failed. Please wait for the map to finish loading and try again.");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = originalText || "Generate PDF Map";
      }
    }
  }

  function setupGeneratePdfMapButton() {
    const button = document.getElementById("generatePdfMapFromLive");
    if (!button) return;
    button.addEventListener("click", function (event) {
      event.preventDefault();
      generatePdfFromLiveMap();
    });
  }

  function loadEmbeddedMapData() {
    const embedded = document.getElementById("embeddedMapData");
    if (!embedded) return null;
    const raw = (embedded.textContent || "").trim();
    if (!raw || raw === "{}") return null;
    try {
      return JSON.parse(raw);
    } catch (error) {
      console.error("Could not parse embedded map data:", error);
      return null;
    }
  }

  setupGeneratePdfMapButton();

  const embeddedMapData = loadEmbeddedMapData();
  if (embeddedMapData) {
    renderPipelineMapData(embeddedMapData);
  } else {
    fetch("/api/pipelines/")
      .then(r => r.json())
      .then(data => renderPipelineMapData(data))
      .catch(error => {
        console.error("Could not load pipeline map data:", error);
        map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
      });
  }

})();
