(function () {
  "use strict";

  const mapElement = document.getElementById("pdfMap");
  if (!mapElement) return;

  const DEFAULT_CENTER = [9.5071, 49.0830]; // Qardho
  const DEFAULT_ZOOM = 13;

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

  let map = null;
  let routeLayerGroup = null;
  let activeBaseLayer = null;
  let selectedBaseLayer = "google";
  let mapConfig = { ...defaultMapConfig };
  let mapDataLoaded = false;
  let liveMapState = null;

  function readLiveMapState() {
    try {
      const raw = localStorage.getItem("plinesgis_pdf_map_state");
      if (!raw) return null;
      const state = JSON.parse(raw);
      // Use state only when it is recent enough to represent the user's live map.
      if (!state || !state.data || !state.saved_at) return null;
      if ((Date.now() - Number(state.saved_at)) > 30 * 60 * 1000) return null;
      return state;
    } catch (error) {
      return null;
    }
  }

  function applyLiveVisibility(data, visibility) {
    data = normalizeData(data);
    visibility = visibility || {};
    const pipeVis = visibility.pipelines || {};
    const boreVis = visibility.boreholes || {};
    const pointVis = visibility.points || {};

    data.pipelines = (data.pipelines || []).filter(p => pipeVis[String(p.id)] !== false);
    data.boreholes = (data.boreholes || []).filter(b => boreVis[String(b.id)] !== false);
    data.point_markers = (data.point_markers || []).filter(pt => pointVis[String(pt.id)] !== false);
    return data;
  }

  const BASE_LAYERS = {
    google: {
      name: "Google Map",
      url: "https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}",
      options: { maxZoom: 20, attribution: "Map data &copy; Google", crossOrigin: true }
    },
    street: {
      name: "Street Map",
      url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      options: { maxZoom: 20, attribution: "&copy; OpenStreetMap", crossOrigin: true }
    },
    satellite: {
      name: "Satellite Map",
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      options: { maxZoom: 20, attribution: "Tiles &copy; Esri", crossOrigin: true }
    },
    terrain: {
      name: "Terrain Map",
      url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png",
      options: { maxZoom: 17, attribution: "Map data &copy; OpenStreetMap, SRTM | OpenTopoMap", crossOrigin: true }
    }
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, function (ch) {
      return ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"})[ch] || ch;
    });
  }

  function isValidHexColor(value) {
    return /^#[0-9A-F]{6}$/i.test(String(value || "").trim());
  }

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

  function shortMapLabel(name) {
    name = (name || "").toString().trim();
    if (/^M\d+$/i.test(name)) return name.toUpperCase();
    if (/^L\d+(?:\/[A-Z0-9]+)+$/i.test(name)) return name.toUpperCase();
    const slashParts = name.split("/").filter(Boolean);
    if (slashParts.length >= 2 && /^M\d+$/i.test(slashParts[0]) && /^L\d+$/i.test(slashParts[1])) {
      return slashParts.slice(1).join("/").toUpperCase();
    }
    const parts = name.split(/[_\-\s]+/).filter(Boolean);
    const lIndex = parts.findIndex(part => /^L\d+$/i.test(part));
    if (lIndex !== -1) {
      const labelParts = [parts[lIndex].toUpperCase()];
      const next = parts[lIndex + 1];
      if (next && /^[A-Z0-9]+$/i.test(next)) labelParts.push(next.toUpperCase());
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

  function labelStyle(pipeline) {
    const savedFontSize = Number(pipeline && pipeline.map_label_font_size);
    const hasLineFontSize = Number.isFinite(savedFontSize) && savedFontSize > 0;
    const fontSize = hasLineFontSize ? savedFontSize : Number(mapConfig.label_font_size || 9);
    const textColor = (pipeline && pipeline.map_label_text_color) || mapConfig.label_text_color || "#000000";

    // No default label background in PDF map either.
    const lineBgColor = String((pipeline && pipeline.map_label_background_color) || "").trim();
    const hasLineBackground = isValidHexColor(lineBgColor);
    const lineOpacity = (pipeline && pipeline.map_label_background_opacity !== null && pipeline.map_label_background_opacity !== undefined)
      ? Number(pipeline.map_label_background_opacity)
      : 0;
    return { fontSize, hasLineFontSize, textColor, background: hasLineBackground ? hexToRgba(lineBgColor, lineOpacity || 0.70) : "transparent" };
  }

  function isMainLineLabel(label, pipeline) {
    const text = String(label || "").trim();
    const main = String((pipeline && pipeline.main_line) || "").trim();
    return /^M\d+$/i.test(text) || (!!main && text.toLowerCase() === main.toLowerCase());
  }

  function effectiveLabelFontSize(label, pipeline) {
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
    for (let i = 1; i < segment.length; i++) total += distanceMeters(segment[i - 1], segment[i]);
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
        return [start[0] + (end[0] - start[0]) * ratio, start[1] + (end[1] - start[1]) * ratio];
      }
      travelled += part;
    }
    return segment[segment.length - 1];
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

  function getPipelineRepeatCount(pipeline) {
    const lineRepeat = parseInt((pipeline && pipeline.label_repeat_count) || 0, 10);
    const globalRepeat = parseInt(mapConfig.label_repeat_count || 1, 10);
    const selectedRepeat = lineRepeat > 0 ? lineRepeat : globalRepeat;
    return Math.max(1, Math.min(50, Number.isFinite(selectedRepeat) ? selectedRepeat : 1));
  }

  function labelVisibilityMode(zoom) {
    // PDF labels must respond to the PDF map zoom exactly like the normal
    // Pipeline Map: when the PDF map is zoomed out, keep it clean with
    // main-line labels only; when the PDF map becomes larger/closer, show
    // one subline label per visible subline; repeated labels are only for
    // very high zoom.
    zoom = Number(zoom || 0);
    if (zoom <= 13) return "main";
    if (zoom <= 16) return "subline";
    return "repeat";
  }

  function shouldRenderPdfLabel(label, pipeline) {
    const mode = labelVisibilityMode(map ? map.getZoom() : DEFAULT_ZOOM);
    const mainLabel = isMainLineLabel(label, pipeline);
    if (mode === "main") return mainLabel;
    return true;
  }

  function getEffectivePdfRepeatCount(pipeline, label) {
    const mode = labelVisibilityMode(map ? map.getZoom() : DEFAULT_ZOOM);
    if (mode !== "repeat") return 1;
    return getPipelineRepeatCount(pipeline);
  }

  function pdfLabelBox(label, point, pipeline) {
    if (!map || !point) return null;
    const projected = map.latLngToContainerPoint(point);
    const fontSize = effectiveLabelFontSize(label, pipeline);
    const mainLabel = isMainLineLabel(label, pipeline);
    const width = Math.max(mainLabel ? 42 : 24, String(label || "").length * fontSize * (mainLabel ? 0.72 : 0.62) + (mainLabel ? 12 : 6));
    const height = fontSize + (mainLabel ? 10 : 6);
    const globalX = Number(mapConfig.label_offset_x || 0);
    const globalY = Number(mapConfig.label_offset_y || 0);
    const lineX = Number((pipeline && pipeline.label_offset_x) || 0);
    const lineY = Number((pipeline && pipeline.label_offset_y) || 0);
    const yOffset = mainLabel ? -8 : -5;
    const x = projected.x + globalX + lineX;
    const y = projected.y + globalY + lineY + yOffset;
    return { left: x - width / 2, right: x + width / 2, top: y - height / 2, bottom: y + height / 2 };
  }

  function pdfBoxesOverlap(a, b, padding) {
    padding = Number(padding || 0);
    return !(a.right + padding < b.left || a.left - padding > b.right || a.bottom + padding < b.top || a.top - padding > b.bottom);
  }

  function canPlacePdfLabel(boxes, label, point, pipeline, options) {
    const box = pdfLabelBox(label, point, pipeline);
    if (!box) return false;
    options = options || {};
    const size = map.getSize();
    const edgeMargin = options.edgeMargin ?? 2;
    if (!options.allowEdgeOverflow && (box.left < edgeMargin || box.top < edgeMargin || box.right > size.x - edgeMargin || box.bottom > size.y - edgeMargin)) return false;

    // Use real projected label bounding boxes. Do not skip a label just because
    // another label is nearby; skip only when the boxes truly intersect.
    const padding = Number(options.padding ?? 0);
    if (!options.allowCollision && boxes.some(existing => pdfBoxesOverlap(existing, box, padding))) return false;
    boxes.push(box);
    return true;
  }

  function addPdfTooltip(layerGroup, label, point, pipeline) {
    const globalX = Number(mapConfig.label_offset_x || 0);
    const globalY = Number(mapConfig.label_offset_y || 0);
    const lineX = Number((pipeline && pipeline.label_offset_x) || 0);
    const lineY = Number((pipeline && pipeline.label_offset_y) || 0);
    const mainLabel = isMainLineLabel(label, pipeline);
    const defaultOffsetY = mainLabel ? -8 : -5;
    const style = labelStyle(pipeline);

    L.tooltip({
      permanent: true,
      direction: "top",
      offset: [globalX + lineX, globalY + lineY + defaultOffsetY],
      opacity: 0.95,
      className: mainLabel ? "pipeline-label pdf-map-live-label main-line-label" : "pipeline-label pdf-map-live-label subline-label"
    }).setLatLng(point).setContent(
      `<span class="pipeline-label-text" style="font-size:${effectiveLabelFontSize(label, pipeline)}px !important;color:${style.textColor};background:${style.background};font-weight:${effectiveLabelFontWeight(label, pipeline)} !important;text-shadow:${effectiveLabelTextShadow(label, pipeline)};">${escapeHtml(label)}</span>`
    ).addTo(layerGroup);
  }

  function addRouteLabels(layerGroup, label, routeSegments, pipeline, boxes) {
    if (!routeSegments || !routeSegments.length) return;
    if (!shouldRenderPdfLabel(label, pipeline)) return;

    const repeatCount = getEffectivePdfRepeatCount(pipeline, label);
    const mainLabel = isMainLineLabel(label, pipeline);

    for (let i = 0; i < repeatCount; i++) {
      const baseFraction = (i + 1) / (repeatCount + 1);
      const fractions = [
        baseFraction,
        Math.max(0.05, baseFraction - 0.10),
        Math.min(0.95, baseFraction + 0.10),
        0.50,
        0.40,
        0.60,
        0.25,
        0.75
      ];

      for (const fraction of fractions) {
        const point = getPointAtRouteFraction(routeSegments, fraction);
        if (!point) continue;
        const canPlace = canPlacePdfLabel(boxes, label, point, pipeline, {
          padding: mainLabel ? 2 : 0,
          edgeMargin: 2
        });
        if (canPlace) {
          addPdfTooltip(layerGroup, label, point, pipeline);
          return;
        }
      }
    }

    // As in the normal map, avoid making the PDF unreadable with overlapping
    // subline labels. Main-line labels remain important and get one fallback.
    if (mainLabel) {
      const fallbackPoint = getPointAtRouteFraction(routeSegments, 0.5);
      if (fallbackPoint) {
        canPlacePdfLabel(boxes, label, fallbackPoint, pipeline, { allowCollision: true, allowEdgeOverflow: true });
        addPdfTooltip(layerGroup, label, fallbackPoint, pipeline);
      }
    }
  }

  function normalizeData(data) {
    data = data || {};
    data.pipelines = data.pipelines || [];
    data.boreholes = data.boreholes || [];
    data.point_markers = data.point_markers || data.points || [];
    data.map_config = data.map_config || {};
    return data;
  }

  function buildLegend(data) {
    const legend = document.getElementById("pdfMapLegendLines");
    if (!legend) return;
    const grouped = {};
    (data.pipelines || []).forEach(pipeline => {
      const main = pipeline.main_line || "No Main Line";
      if (!grouped[main]) grouped[main] = pipeline;
    });
    const names = Object.keys(grouped).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!names.length) {
      legend.innerHTML = '<div class="pdf-map-empty-legend">No pipeline routes available.</div>';
      return;
    }
    legend.innerHTML = names.map(name => {
      const sample = grouped[name];
      const color = lineColor(sample.status, sample);
      return '<div class="pdf-map-legend-line">' +
        '<span class="pdf-map-line-swatch" style="background:' + color + '"></span>' +
        '<span>' + escapeHtml(name) + '</span>' +
      '</div>';
    }).join("");
  }

  function collectCoordinatesFromRenderedData(data) {
    const coords = [];
    (data.pipelines || []).forEach(p => {
      cleanAndSplitRoute(p.points || []).forEach(segment => {
        segment.forEach(ll => coords.push([ll[1], ll[0]]));
      });
    });
    (data.boreholes || []).forEach(item => {
      if (Number.isFinite(Number(item.lng)) && Number.isFinite(Number(item.lat))) coords.push([Number(item.lng), Number(item.lat)]);
    });
    (data.point_markers || []).forEach(item => {
      if (Number.isFinite(Number(item.lng)) && Number.isFinite(Number(item.lat))) coords.push([Number(item.lng), Number(item.lat)]);
    });
    return coords;
  }

  function buildPrintableSvg(data) {
    const holder = document.getElementById("pdfMapPrintFallback");
    if (!holder) return;
    const coords = collectCoordinatesFromRenderedData(data);
    if (!coords.length) {
      holder.innerHTML = '<div class="pdf-map-empty-print">No map data available.</div>';
      return;
    }
    // This fallback is only for browsers that cannot print Leaflet tiles. The live Leaflet map is primary.
    holder.innerHTML = '<div class="pdf-map-empty-print">Printable map is rendered above from the live map data.</div>';
  }

  function initLeafletMap() {
    if (!window.L || map) return;
    map = L.map("pdfMap", { zoomControl: false, attributionControl: true, preferCanvas: true }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    L.control.zoom({ position: "topright" }).addTo(map);
    setBaseLayer(selectedBaseLayer);
  }

  function setBaseLayer(layerKey) {
    selectedBaseLayer = BASE_LAYERS[layerKey] ? layerKey : "google";
    if (!map || !window.L) return;
    if (activeBaseLayer) map.removeLayer(activeBaseLayer);
    const layer = BASE_LAYERS[selectedBaseLayer];
    activeBaseLayer = L.tileLayer(layer.url, layer.options).addTo(map);
    activeBaseLayer.on("load", function () { document.body.classList.add("pdf-map-tiles-ready"); });
    activeBaseLayer.on("tileerror", function () {
      if (selectedBaseLayer !== "street" && BASE_LAYERS.street && map) {
        selectedBaseLayer = "street";
        if (activeBaseLayer) map.removeLayer(activeBaseLayer);
        activeBaseLayer = L.tileLayer(BASE_LAYERS.street.url, BASE_LAYERS.street.options).addTo(map);
        activeBaseLayer.bringToBack();
      }
    });
    activeBaseLayer.bringToBack();
  }

  function percentile(values, ratio) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
    const index = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * ratio)));
    return sorted[index];
  }

  function getPipelineOnlyBounds(data) {
    const latlngs = [];
    (data.pipelines || []).forEach(p => {
      cleanAndSplitRoute(p.points || []).forEach(segment => {
        segment.forEach(ll => {
          const lat = Number(ll[0]);
          const lng = Number(ll[1]);
          if (Number.isFinite(lat) && Number.isFinite(lng)) latlngs.push([lat, lng]);
        });
      });
    });
    return latlngs;
  }

  function getRobustBoundsLatLngs(latlngs) {
    if (!latlngs || !latlngs.length) return [];
    if (latlngs.length < 30) return latlngs;
    const lats = latlngs.map(ll => Number(ll[0])).filter(Number.isFinite);
    const lngs = latlngs.map(ll => Number(ll[1])).filter(Number.isFinite);
    const minLat = percentile(lats, 0.01);
    const maxLat = percentile(lats, 0.99);
    const minLng = percentile(lngs, 0.01);
    const maxLng = percentile(lngs, 0.99);
    const filtered = latlngs.filter(ll => ll[0] >= minLat && ll[0] <= maxLat && ll[1] >= minLng && ll[1] <= maxLng);
    return filtered.length >= 2 ? filtered : latlngs;
  }

  function fitPdfMapToPipelineData(data, fallbackBounds) {
    if (!map) return;

    // The PDF page has a different shape and size than the normal map page.
    // Therefore, do not reuse a stale live-map viewport for PDF output.
    // Fit the actual visible pipeline coordinates inside the PDF map frame,
    // then let the same zoom-based label rules decide whether to show only
    // main lines, one subline label, or repeated labels.
    const pipelineBounds = getRobustBoundsLatLngs(getPipelineOnlyBounds(data));
    const fitLatLngs = pipelineBounds.length ? pipelineBounds : fallbackBounds;
    if (fitLatLngs && fitLatLngs.length) {
      const leafletBounds = L.latLngBounds(fitLatLngs);
      map.fitBounds(leafletBounds, { padding: [6, 6], maxZoom: 17 });

      // If the full system is still too far away, zoom in gently. This makes
      // subline labels appear when the PDF map is visually large enough,
      // matching the normal map behavior.
      const fittedZoom = map.getZoom();
      if (fittedZoom < 14) {
        map.setView(leafletBounds.getCenter(), 14);
      }
    } else {
      map.setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    }
  }

  function findPipelineForLiveLabel(data, liveLabel) {
    if (!liveLabel) return null;
    const id = String(liveLabel.pipeline_id || "");
    if (id) {
      const byId = (data.pipelines || []).find(p => String(p.id) === id);
      if (byId) return byId;
    }
    const name = String(liveLabel.pipeline_name || "").toLowerCase();
    if (name) {
      const byName = (data.pipelines || []).find(p => String(p.name || "").toLowerCase() === name);
      if (byName) return byName;
    }
    return null;
  }

  function addLabelsFromLiveMapState(data) {
    const labels = liveMapState && Array.isArray(liveMapState.renderedLabels) ? liveMapState.renderedLabels : [];
    if (!labels.length) return false;

    labels.forEach(liveLabel => {
      const lat = Number(liveLabel.lat);
      const lng = Number(liveLabel.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      const pipeline = findPipelineForLiveLabel(data, liveLabel) || {
        id: liveLabel.pipeline_id,
        name: liveLabel.pipeline_name || liveLabel.label,
        main_line: liveLabel.main_line || ""
      };
      addPdfTooltip(routeLayerGroup, liveLabel.label, [lat, lng], pipeline);
    });

    return true;
  }

  function drawLeafletMap(data) {
    if (!window.L) return;
    initLeafletMap();
    if (!map) return;

    if (routeLayerGroup) routeLayerGroup.remove();
    routeLayerGroup = L.featureGroup().addTo(map);
    const bounds = [];
    const labelRecords = [];

    (data.pipelines || []).forEach(p => {
      const routeSegments = cleanAndSplitRoute(p.points || []);
      const mapLabel = pipelineMapLabel(p);
      routeSegments.forEach(segment => {
        const polyline = L.polyline(segment, {
          color: lineColor(p.status, p),
          weight: lineWeight(p),
          opacity: 0.95,
          lineCap: "round",
          lineJoin: "round"
        }).addTo(routeLayerGroup);
        if (polyline.bringToFront) polyline.bringToFront();
        segment.forEach(ll => bounds.push(ll));
      });
      if (routeSegments.length) labelRecords.push({ label: mapLabel, routeSegments, pipeline: p });

      (p.issues || []).forEach(issue => {
        const lat = Number(issue.lat);
        const lng = Number(issue.lng);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
        L.circleMarker([lat, lng], {
          radius: Number(mapConfig.gps_point_radius || 3) + 6,
          color: mapConfig.issue_color,
          fillColor: mapConfig.issue_color,
          fillOpacity: 0.45
        }).addTo(routeLayerGroup);
        bounds.push([lat, lng]);
      });
    });

    (data.boreholes || []).forEach(b => {
      const lat = Number(b.lat);
      const lng = Number(b.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      const boreholeColor = (b.map_marker_color || mapConfig.borehole_marker_color || "#0f766e");
      const boreholeRadius = Number(b.map_marker_radius || mapConfig.borehole_marker_radius || 7);
      L.circleMarker([lat, lng], {
        radius: boreholeRadius,
        color: boreholeColor,
        fillColor: boreholeColor,
        fillOpacity: 0.90,
        weight: 2
      }).addTo(routeLayerGroup)
        .bindTooltip(b.name || "Borehole", { permanent: true, direction: "top", className: "map-entity-label borehole-label" });
      bounds.push([lat, lng]);
    });

    (data.point_markers || []).forEach(pt => {
      const lat = Number(pt.lat);
      const lng = Number(pt.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      const pointColor = (pt.map_marker_color || mapConfig.point_marker_color || "#7c3aed");
      const pointRadius = Number(pt.map_marker_radius || mapConfig.point_marker_radius || 6);
      L.circleMarker([lat, lng], {
        radius: pointRadius,
        color: pointColor,
        fillColor: pointColor,
        fillOpacity: 0.90,
        weight: 2
      }).addTo(routeLayerGroup)
        .bindTooltip(pt.name || "Point", { permanent: true, direction: "top", className: "map-entity-label point-label" });
      bounds.push([lat, lng]);
    });

    setTimeout(function () {
      map.invalidateSize();

      // IMPORTANT: when the user opens the PDF from the normal Pipeline Map,
      // the PDF must capture that exact live map state. Do not run PDF-only
      // fitBounds, zoom rules, or label filtering in that case.
      const hasLiveView = liveMapState && liveMapState.mapView &&
        Array.isArray(liveMapState.mapView.center) &&
        Number.isFinite(Number(liveMapState.mapView.center[0])) &&
        Number.isFinite(Number(liveMapState.mapView.center[1])) &&
        Number.isFinite(Number(liveMapState.mapView.zoom));

      if (hasLiveView) {
        map.setView(
          [Number(liveMapState.mapView.center[0]), Number(liveMapState.mapView.center[1])],
          Number(liveMapState.mapView.zoom),
          { animate: false }
        );
      } else {
        fitPdfMapToPipelineData(data, bounds);
      }

      if (activeBaseLayer) activeBaseLayer.bringToBack();

      setTimeout(function () {
        // If live labels were exported by the normal Pipeline Map, reuse them.
        // This makes PDF labels match the normal map instead of recalculating.
        if (liveMapState && addLabelsFromLiveMapState(data)) {
          return;
        }

        // Fallback only when the PDF page is opened directly.
        const boxes = [];
        labelRecords
          .sort((a, b) => {
            const am = isMainLineLabel(a.label, a.pipeline) ? 0 : 1;
            const bm = isMainLineLabel(b.label, b.pipeline) ? 0 : 1;
            return am - bm;
          })
          .forEach(record => addRouteLabels(routeLayerGroup, record.label, record.routeSegments, record.pipeline, boxes));
      }, 220);
    }, 250);
  }

  function readEmbeddedMapData() {
    const embedded = document.getElementById("embeddedPdfMapData");
    if (!embedded) return null;
    const raw = (embedded.textContent || "").trim();
    if (!raw || raw === "{}") return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  function renderData(data, options) {
    data = normalizeData(data);
    if (options && options.useLiveVisibility && liveMapState) {
      data = applyLiveVisibility(data, liveMapState.visibility);
    }
    mapConfig = { ...defaultMapConfig, ...(data.map_config || {}) };
    buildLegend(data);
    buildPrintableSvg(data);
    drawLeafletMap(data);
    mapDataLoaded = true;
    document.body.classList.add("pdf-map-ready");
  }

  function loadMapData() {
    liveMapState = readLiveMapState();

    // Highest priority: use the state exported by the live Pipeline Map page.
    // This keeps PDF data, colors, thickness and visibility identical to the
    // normal Pipeline Map. The PDF uses its own print-frame bounds and regenerates
    // labels from the same zoom-based rules so labels appear as the PDF map gets bigger.
    if (liveMapState && liveMapState.data) {
      if (liveMapState.baseLayer) {
        selectedBaseLayer = liveMapState.baseLayer;
        const select = document.getElementById("pdfMapLayerSelect");
        if (select) select.value = selectedBaseLayer;
      }
      renderData(liveMapState.data, { useLiveVisibility: true });
      return;
    }

    const embedded = readEmbeddedMapData();
    if (embedded) {
      renderData(embedded);
    }
    // Refresh from the live endpoint after loading, so changes made just before opening
    // the PDF map are reflected even if the browser cached the HTML page.
    fetch("/api/pdf-map-data/?_=" + Date.now(), { credentials: "same-origin", cache: "no-store" })
      .then(response => response.json())
      .then(data => renderData(data))
      .catch(function () {
        if (!embedded) renderData({ pipelines: [], boreholes: [], point_markers: [], map_config: {} });
      });
  }

  function safePdfFilename() {
    const dateText = (document.getElementById("pdfMapDate") || {}).textContent || "";
    const cleanDate = dateText.trim().replace(/[^0-9A-Za-z]+/g, "-").replace(/^-|-$/g, "");
    return "Hodman-Pipeline-System-Map" + (cleanDate ? "-" + cleanDate : "") + ".pdf";
  }

  function resetExportButton() {
    document.body.classList.remove("pdf-exporting");
    const button = document.getElementById("exportPdfMapButton");
    if (button) {
      button.disabled = false;
      button.textContent = "Export PDF";
    }
  }

  async function exportPdfWhenReady() {
    const button = document.getElementById("exportPdfMapButton");
    if (button) {
      button.disabled = true;
      button.textContent = "Preparing PDF...";
    }

    if (!mapDataLoaded) {
      setTimeout(exportPdfWhenReady, 300);
      return;
    }

    const report = document.getElementById("pdfMapReport");
    if (!report) {
      resetExportButton();
      return;
    }

    if (!window.html2canvas || !window.jspdf || !window.jspdf.jsPDF) {
      alert("PDF export library is still loading. Please try again in a few seconds.");
      resetExportButton();
      return;
    }

    document.body.classList.add("pdf-exporting");
    if (map) map.invalidateSize();

    try {
      await new Promise(resolve => setTimeout(resolve, 900));
      if (map) map.invalidateSize();

      const canvas = await window.html2canvas(report, {
        backgroundColor: "#ffffff",
        scale: 2,
        useCORS: true,
        allowTaint: false,
        logging: false,
        scrollX: 0,
        scrollY: -window.scrollY,
        windowWidth: document.documentElement.clientWidth,
        windowHeight: document.documentElement.clientHeight
      });

      const imgData = canvas.toDataURL("image/jpeg", 0.95);
      const pdf = new window.jspdf.jsPDF({
        orientation: "landscape",
        unit: "mm",
        format: "a4",
        compress: true
      });

      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const margin = 5;
      const maxWidth = pageWidth - margin * 2;
      const maxHeight = pageHeight - margin * 2;
      const ratio = Math.min(maxWidth / canvas.width, maxHeight / canvas.height);
      const imgWidth = canvas.width * ratio;
      const imgHeight = canvas.height * ratio;
      const x = (pageWidth - imgWidth) / 2;
      const y = (pageHeight - imgHeight) / 2;

      pdf.addImage(imgData, "JPEG", x, y, imgWidth, imgHeight);
      pdf.save(safePdfFilename());
    } catch (error) {
      console.error("PDF export failed", error);
      alert("PDF export failed. Please wait until the map finishes loading, then click Export PDF again.");
    } finally {
      resetExportButton();
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    const button = document.getElementById("exportPdfMapButton");
    if (button) button.addEventListener("click", exportPdfWhenReady);

    const layerSelect = document.getElementById("pdfMapLayerSelect");
    if (layerSelect) {
      layerSelect.value = selectedBaseLayer;
      layerSelect.addEventListener("change", function () {
        setBaseLayer(layerSelect.value);
        if (map) setTimeout(function () { map.invalidateSize(); }, 250);
      });
    }
  });

  loadMapData();
})();
