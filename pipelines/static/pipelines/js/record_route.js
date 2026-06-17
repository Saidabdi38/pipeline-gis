// Qardho default center for recording page when no live GPS fix is available.
const QARDHO_CENTER = [9.5071, 49.0830];
const recordMap = L.map('recordMap').setView(QARDHO_CENTER, 15);

const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 20,
  attribution: '&copy; OpenStreetMap'
});
const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
  maxZoom: 19,
  attribution: 'Tiles &copy; Esri'
});
const topo = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
  maxZoom: 17,
  attribution: '&copy; OpenTopoMap'
});
street.addTo(recordMap);
L.control.layers({
  'Street Map': street,
  'Satellite Map': satellite,
  'Terrain/Topo Map': topo,
}).addTo(recordMap);

let watchId = null;
let routeLine = L.polyline([], { color: 'blue', weight: 6, opacity: 0.9 }).addTo(recordMap);
let liveMarker = null;
let accuracyCircle = null;
let lastSaved = null;
let savedCount = 0;
let isRecording = false;
let saving = false;
let lastFix = null;
let lastSavedAt = 0;
let wakeLock = null;

// Survey-style filtering: avoid GPS zigzag/noise that makes measured length too long.
const maxAccuracy = 15;       // accept only good outdoor GPS fixes (15m or better)
const preferredAccuracy = 8;  // show "good" when accuracy is excellent
const minDistance = 5;        // save a new point only after at least 5 meters of movement
const minIntervalMs = 4000;   // save at most once every 4 seconds
const maxJumpMeters = 30;     // reject sudden GPS jumps
const maxSurveySpeedMps = 8;  // ignore unrealistic speed for walking/slow survey work (~29 km/h)
const smoothingWindowSize = 5;
const stableStartFixCount = 5;  // wait for 5 accurate readings before saving any route point
const stableStartRadiusMeters = 5;  // first accepted GPS readings must stay within 5m before length starts
let recentGoodFixes = [];
let lastGoodFix = null;
let liveStartPoint = null;
let confirmedLengthM = 0;
let sessionLengthM = 0;
let gpsStableForRecording = false;
let routeHasStarted = false;
let stabilizationComplete = false;

const continueRouteMode = Boolean(window.CONTINUE_ROUTE_MODE);
const routePointsUrlTemplate = window.ROUTE_POINTS_URL_TEMPLATE || '';
let existingRoutePoints = [];
let existingRouteMarkers = L.layerGroup().addTo(recordMap);
let baseSavedCount = 0;
let baseLengthM = 0;
let loadingPreviousRoute = false;

const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const statusEl = document.getElementById('recordStatus');
const savedEl = document.getElementById('savedCount');
const accuracyEl = document.getElementById('accuracyText');
const latEl = document.getElementById('latText');
const lngEl = document.getElementById('lngText');
const lengthEl = document.getElementById('lengthText');
const mainLineSelect = document.getElementById('mainLineSelect');
const pipelineSelect = document.getElementById('pipelineSelect');
const allSublineOptions = Array.from(pipelineSelect.querySelectorAll('option')).map(option => option.cloneNode(true));


function getRoutePointsUrl(pipelineId) {
  return routePointsUrlTemplate.replace(/0\/?$/, `${pipelineId}/`);
}

function clearPreviousRouteDisplay() {
  existingRoutePoints = [];
  baseSavedCount = 0;
  baseLengthM = 0;
  lastSaved = null;
  existingRouteMarkers.clearLayers();
  routeLine.setLatLngs([]);
  savedEl.textContent = '0';
}

function drawExistingRoute(points, lengthM) {
  existingRouteMarkers.clearLayers();
  existingRoutePoints = points.map((point) => ({
    lat: Number(point.latitude),
    lng: Number(point.longitude),
    accuracy: point.accuracy,
    sequence: point.sequence
  })).filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng));

  baseSavedCount = existingRoutePoints.length;
  baseLengthM = Number.isFinite(Number(lengthM)) ? Number(lengthM) : 0;
  savedCount = baseSavedCount;
  sessionLengthM = 0;
  confirmedLengthM = baseLengthM;
  savedEl.textContent = String(savedCount);
  setDisplayedLength(baseLengthM);

  routeLine.setLatLngs(existingRoutePoints.map((point) => [point.lat, point.lng]));
  if (existingRoutePoints.length) {
    const first = existingRoutePoints[0];
    const last = existingRoutePoints[existingRoutePoints.length - 1];
    lastSaved = { lat: last.lat, lng: last.lng };
    L.circleMarker([first.lat, first.lng], { radius: 4, weight: 2, fillOpacity: 0.8 })
      .addTo(existingRouteMarkers)
      .bindPopup('Previous route start');
    L.circleMarker([last.lat, last.lng], { radius: 5, weight: 2, fillOpacity: 0.9 })
      .addTo(existingRouteMarkers)
      .bindPopup('Continue from this last saved point');
    if (routeLine.getLatLngs().length >= 2) {
      recordMap.fitBounds(routeLine.getBounds(), { padding: [30, 30], maxZoom: 19 });
    } else {
      recordMap.setView([last.lat, last.lng], 18);
    }
  }
}

async function loadPreviousRouteForSelectedPipeline() {
  if (!continueRouteMode || !pipelineSelect || !pipelineSelect.value) {
    if (continueRouteMode) clearPreviousRouteDisplay();
    return;
  }
  loadingPreviousRoute = true;
  statusEl.textContent = 'Loading previous route...';
  try {
    const response = await fetch(getRoutePointsUrl(pipelineSelect.value), { headers: { 'Accept': 'application/json' } });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || 'Could not load previous route.');
    drawExistingRoute(data.points || [], data.length_m || 0);
    statusEl.textContent = baseSavedCount ? `Previous route loaded. Saved points: ${baseSavedCount}` : 'No previous GPS points found for this route.';
  } catch (err) {
    clearPreviousRouteDisplay();
    statusEl.textContent = err.message;
  } finally {
    loadingPreviousRoute = false;
  }
}


function refreshSublineOptions() {
  const selectedMainLineId = mainLineSelect ? mainLineSelect.value : '';
  const previousValue = pipelineSelect.value;

  pipelineSelect.innerHTML = '';
  allSublineOptions.forEach((option) => {
    const isPlaceholder = !option.value;
    const belongsToMainLine = option.dataset.mainLineId === selectedMainLineId;
    if (isPlaceholder || (selectedMainLineId && belongsToMainLine)) {
      pipelineSelect.appendChild(option.cloneNode(true));
    }
  });

  pipelineSelect.disabled = !selectedMainLineId;
  if (selectedMainLineId && Array.from(pipelineSelect.options).some(option => option.value === previousValue)) {
    pipelineSelect.value = previousValue;
  } else {
    pipelineSelect.value = '';
  }
  updateSelectedLength();
  if (continueRouteMode) loadPreviousRouteForSelectedPipeline();
}

function updateSelectedLength() {
  if (!lengthEl || !pipelineSelect) return;
  if (continueRouteMode && pipelineSelect.value && existingRoutePoints.length) {
    setDisplayedLength(baseLengthM);
    return;
  }
  const selected = pipelineSelect.options[pipelineSelect.selectedIndex];
  const lengthValue = selected && selected.dataset.length ? Number(selected.dataset.length) : 0;
  lengthEl.textContent = Number.isFinite(lengthValue) ? lengthValue.toFixed(2) + ' m' : '0.00 m';
}

function getSelectedLengthValue() {
  if (!pipelineSelect) return 0;
  const selected = pipelineSelect.options[pipelineSelect.selectedIndex];
  const lengthValue = selected && selected.dataset.length ? Number(selected.dataset.length) : 0;
  return Number.isFinite(lengthValue) ? lengthValue : 0;
}

function setDisplayedLength(value) {
  if (!lengthEl) return;
  lengthEl.textContent = Number.isFinite(value) ? value.toFixed(2) + ' m' : '0.00 m';
}

function getLiveMovementMeters(current) {
  // Live GPS movement is used only for status/filtering.
  // It must not change Line length until the point is saved as a valid route point.
  if (!liveStartPoint) return 0;
  return Math.max(0, lastSaved ? distanceMeters(lastSaved, current) : distanceMeters(liveStartPoint, current));
}

function updateConfirmedLengthFromSavedPoint(current) {
  // Line length is calculated only from saved valid points in this recording session.
  if (!lastSaved) {
    sessionLengthM = 0;
  } else {
    sessionLengthM += distanceMeters(lastSaved, current);
  }
  confirmedLengthM = baseLengthM + sessionLengthM;
  setDisplayedLength(confirmedLengthM);
}

function getCookie(name) {
  const value = `; ${document.cookie}`;
  const parts = value.split(`; ${name}=`);
  if (parts.length === 2) return parts.pop().split(';').shift();
}

function distanceMeters(a, b) {
  const R = 6371000;
  const toRad = deg => deg * Math.PI / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

async function savePoint(lat, lng, accuracy) {
  const pipelineId = pipelineSelect.value;
  const response = await fetch(window.ROUTE_SAVE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRFToken': getCookie('csrftoken')
    },
    body: JSON.stringify({
      pipeline_id: pipelineId,
      latitude: lat,
      longitude: lng,
      accuracy: accuracy,
      point_name: 'Recorded route point'
    })
  });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error(data.error || 'Could not save GPS point');
  return data;
}

function updateLiveMap(lat, lng, accuracy) {
  const latLng = [lat, lng];

  if (!liveMarker) {
    liveMarker = L.marker(latLng).addTo(recordMap).bindPopup('Current GPS location');
  } else {
    liveMarker.setLatLng(latLng);
  }

  if (!accuracyCircle) {
    accuracyCircle = L.circle(latLng, { radius: accuracy, weight: 1, fillOpacity: 0.08 }).addTo(recordMap);
  } else {
    accuracyCircle.setLatLng(latLng);
    accuracyCircle.setRadius(accuracy);
  }

  if (savedCount === 0) {
    recordMap.setView(latLng, 18);
  } else {
    recordMap.panTo(latLng, { animate: true });
  }
}


function getSmoothedFix(current) {
  // Use a small weighted average of recent accurate fixes. This reduces zigzag GPS noise
  // while still following the real pipeline path.
  recentGoodFixes.push(current);
  if (recentGoodFixes.length > smoothingWindowSize) {
    recentGoodFixes.shift();
  }

  let totalWeight = 0;
  let weightedLat = 0;
  let weightedLng = 0;
  recentGoodFixes.forEach((fix) => {
    const weight = 1 / Math.max(1, fix.accuracy);
    totalWeight += weight;
    weightedLat += fix.lat * weight;
    weightedLng += fix.lng * weight;
  });

  return {
    ...current,
    rawLat: current.lat,
    rawLng: current.lng,
    lat: weightedLat / totalWeight,
    lng: weightedLng / totalWeight
  };
}

function hasStableStart() {
  if (recentGoodFixes.length < stableStartFixCount) return false;

  // The phone GPS can jump at the beginning even when accuracy looks good.
  // Only start saving after the last few accurate readings are close together.
  let maxDistanceFromLatest = 0;
  const latest = recentGoodFixes[recentGoodFixes.length - 1];
  recentGoodFixes.forEach((fix) => {
    maxDistanceFromLatest = Math.max(maxDistanceFromLatest, distanceMeters(fix, latest));
  });
  return maxDistanceFromLatest <= stableStartRadiusMeters;
}

function shouldSave(current) {
  // Strict recording state rules:
  // 1) While GPS is stabilizing, do NOT save points, do NOT add length, and do NOT append route coordinates.
  // 2) Only after GPS is stable and real movement is valid can the route start.
  // 3) After the route has started, do not return to "stabilizing GPS" status; simply pause saving when a fix is not valid.

  if (current.accuracy > maxAccuracy) {
    statusEl.textContent = `Weak GPS accuracy (${current.accuracy.toFixed(0)}m). Waiting for a better signal.`;
    return false;
  }

  if (current.isJump || isLikelyJump(current)) {
    statusEl.textContent = 'GPS jump ignored. Keep walking normally and stay outside.';
    return false;
  }

  // Stabilization is handled in watchPosition before this function is called.
  // This is a second hard safety gate: no point can be saved until stabilization is complete.
  if (!stabilizationComplete || !gpsStableForRecording) {
    if (continueRouteMode) {
      savedCount = baseSavedCount;
      savedEl.textContent = String(savedCount);
      const lastExistingPoint = existingRoutePoints[existingRoutePoints.length - 1];
      lastSaved = lastExistingPoint ? { lat: lastExistingPoint.lat, lng: lastExistingPoint.lng } : null;
      confirmedLengthM = baseLengthM;
      sessionLengthM = 0;
      setDisplayedLength(baseLengthM);
    } else {
      savedCount = 0;
      savedEl.textContent = '0';
      lastSaved = null;
      confirmedLengthM = 0;
      sessionLengthM = 0;
      routeLine.setLatLngs([]);
      setDisplayedLength(0);
    }
    lastSavedAt = 0;
    return false;
  }

  const now = Date.now();

  if (!lastSaved) {
    const firstMoved = getLiveMovementMeters(current);
    if (firstMoved < minDistance) {
      statusEl.textContent = `Recording... waiting for real movement (${firstMoved.toFixed(1)}m of ${minDistance}m)`;
      setDisplayedLength(0);
      return false;
    }
    if (firstMoved < current.accuracy * 0.75) {
      statusEl.textContent = `Recording... waiting for cleaner movement (${firstMoved.toFixed(1)}m)`;
      setDisplayedLength(0);
      return false;
    }
    current.firstSegmentReady = true;
    return true;
  }

  if (lastSavedAt && now - lastSavedAt < minIntervalMs) {
    statusEl.textContent = 'Recording...';
    return false;
  }

  const moved = distanceMeters(lastSaved, current);
  if (moved < minDistance) {
    statusEl.textContent = 'Recording...';
    return false;
  }

  // If movement is smaller than the current GPS error, treat it as drift and do not save it.
  if (moved < current.accuracy * 0.75) {
    statusEl.textContent = 'Recording... GPS drift ignored';
    return false;
  }

  return true;
}

async function saveCurrentGps(current) {
  if (!isRecording || saving || !shouldSave(current)) return;

  // After this point the GPS is already stable and movement is valid.
  // Never leave the UI in a stabilizing state while route data is being saved.
  if (statusEl.textContent.toLowerCase().includes('stabilizing')) {
    statusEl.textContent = 'Recording...';
  }

  saving = true;
  try {
    // For the first valid segment, save the stable start anchor first, then save
    // the current point. This keeps the measured route from starting late while
    // still preventing database saves until real movement is confirmed.
    if (!lastSaved && current.firstSegmentReady && liveStartPoint) {
      // Mark recording as started before the network request so another GPS callback
      // cannot return the UI to stabilization while the first point is saving.
      routeHasStarted = true;
      statusEl.textContent = 'Recording... saving first valid point';
      const anchorData = await savePoint(liveStartPoint.lat, liveStartPoint.lng, current.accuracy);
      lastSaved = { lat: liveStartPoint.lat, lng: liveStartPoint.lng };
      savedCount += 1;
      savedEl.textContent = savedCount;
      confirmedLengthM = 0;
      sessionLengthM = 0;
      setDisplayedLength(0);
      routeHasStarted = true;
      routeLine.addLatLng([liveStartPoint.lat, liveStartPoint.lng]);
      L.circleMarker([liveStartPoint.lat, liveStartPoint.lng], { radius: 4, weight: 2, fillOpacity: 0.8 })
        .addTo(recordMap)
        .bindPopup(`Saved start point<br>Accuracy: ${current.accuracy.toFixed(2)} m`);
    }

    routeHasStarted = true;
    const savedData = await savePoint(current.lat, current.lng, current.accuracy);
    updateConfirmedLengthFromSavedPoint(current);
    lastSaved = { lat: current.lat, lng: current.lng };
    lastSavedAt = Date.now();
    savedCount += 1;
    savedEl.textContent = savedCount;
    if (savedData.length_m !== undefined) {
      const serverLength = Number(savedData.length_m);
      const selected = pipelineSelect.options[pipelineSelect.selectedIndex];
      if (selected) selected.dataset.length = String(savedData.length_m);
      if (Number.isFinite(serverLength)) {
        confirmedLengthM = serverLength;
        setDisplayedLength(serverLength);
      }
    }
    routeLine.addLatLng([current.lat, current.lng]);

    L.circleMarker([current.lat, current.lng], { radius: 4, weight: 2, fillOpacity: 0.8 })
      .addTo(recordMap)
      .bindPopup(`Saved point ${savedCount}<br>Accuracy: ${current.accuracy.toFixed(2)} m`);

    const latLngs = routeLine.getLatLngs();
    if (latLngs.length >= 2) recordMap.fitBounds(routeLine.getBounds(), { padding: [30, 30], maxZoom: 19 });
    statusEl.textContent = 'Recording... point saved';
  } catch (err) {
    statusEl.textContent = err.message;
  } finally {
    saving = false;
  }
}


async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch (err) {
    // Wake Lock is optional. Recording still works without it.
    wakeLock = null;
  }
}

async function releaseWakeLock() {
  try {
    if (wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (err) {
    wakeLock = null;
  }
}

function isLikelyJump(current) {
  const referenceFix = lastGoodFix || lastFix;
  if (!referenceFix) return false;
  const moved = distanceMeters(referenceFix, current);
  const elapsedSeconds = Math.max(1, (current.timestamp - referenceFix.timestamp) / 1000);
  const speed = moved / elapsedSeconds;

  // Ignore a sudden location jump or unrealistic speed. These jumps cause the route
  // length to become much longer than manual wheel measurement.
  // Never use a jumped point as a distance/length point.
  return moved > maxJumpMeters || speed > maxSurveySpeedMps;
}

function updateStatusForGpsQuality(accuracy) {
  if (accuracy <= preferredAccuracy) {
    statusEl.textContent = 'Recording... GPS accuracy is good';
  } else if (accuracy <= maxAccuracy) {
    statusEl.textContent = `Recording... GPS accuracy is acceptable (${accuracy.toFixed(0)}m)`;
  } else {
    statusEl.textContent = `Weak GPS accuracy (${accuracy.toFixed(0)}m). Waiting for a better signal.`;
  }
}

function startRecording() {
  if (mainLineSelect && !mainLineSelect.value) return alert('Please select a main line first.');
  if (!pipelineSelect.value) return alert(continueRouteMode ? 'Please select a previous route first.' : 'Please select a subline first.');
  if (continueRouteMode && loadingPreviousRoute) return alert('Please wait until the previous route finishes loading.');
  if (continueRouteMode && existingRoutePoints.length === 0) return alert('This route has no previous GPS points to continue. Use Record Route for a new route.');
  if (!navigator.geolocation) return alert('This browser does not support GPS location.');

  if (continueRouteMode) {
    savedCount = baseSavedCount;
    const lastExistingPoint = existingRoutePoints[existingRoutePoints.length - 1];
    lastSaved = lastExistingPoint ? { lat: lastExistingPoint.lat, lng: lastExistingPoint.lng } : null;
    confirmedLengthM = baseLengthM;
    setDisplayedLength(baseLengthM);
    savedEl.textContent = String(savedCount);
  } else {
    savedCount = 0;
    lastSaved = null;
    confirmedLengthM = 0;
    routeLine.setLatLngs([]);
    savedEl.textContent = '0';
    setDisplayedLength(0);
  }
  lastFix = null;
  lastSavedAt = 0;
  recentGoodFixes = [];
  lastGoodFix = null;
  liveStartPoint = null;
  sessionLengthM = 0;
  gpsStableForRecording = false;
  routeHasStarted = false;
  stabilizationComplete = false;
  isRecording = true;
  statusEl.textContent = continueRouteMode ? 'Continue recording... waiting for GPS' : 'Recording... waiting for GPS';
  startBtn.disabled = true;
  stopBtn.disabled = false;
  requestWakeLock();

  watchId = navigator.geolocation.watchPosition((position) => {
    const current = {
      lat: position.coords.latitude,
      lng: position.coords.longitude,
      accuracy: position.coords.accuracy,
      timestamp: position.timestamp || Date.now()
    };

    // Show the raw GPS values, but save a slightly smoothed point to reduce noisy zigzags.
    latEl.textContent = current.lat.toFixed(7);
    lngEl.textContent = current.lng.toFixed(7);
    accuracyEl.textContent = current.accuracy.toFixed(2) + ' m';
    updateLiveMap(current.lat, current.lng, current.accuracy);

    // HARD STABILIZATION GATE:
    // While GPS is stabilizing, the app must NOT save points, add length,
    // append route coordinates, or keep any old route data in memory.
    // The only allowed action here is updating the current GPS display.
    if (!stabilizationComplete) {
      if (continueRouteMode) {
        savedCount = baseSavedCount;
        savedEl.textContent = String(savedCount);
        const lastExistingPoint = existingRoutePoints[existingRoutePoints.length - 1];
        lastSaved = lastExistingPoint ? { lat: lastExistingPoint.lat, lng: lastExistingPoint.lng } : null;
        confirmedLengthM = baseLengthM;
        sessionLengthM = 0;
        setDisplayedLength(baseLengthM);
      } else {
        savedCount = 0;
        savedEl.textContent = '0';
        lastSaved = null;
        confirmedLengthM = 0;
        sessionLengthM = 0;
        routeLine.setLatLngs([]);
        setDisplayedLength(0);
      }
      lastSavedAt = 0;
      routeHasStarted = false;

      if (current.accuracy > maxAccuracy) {
        statusEl.textContent = `Weak GPS accuracy (${current.accuracy.toFixed(0)}m). Waiting for a better signal.`;
        lastFix = current;
        return;
      }

      recentGoodFixes.push({ ...current });
      if (recentGoodFixes.length > stableStartFixCount) {
        recentGoodFixes.shift();
      }

      if (!hasStableStart()) {
        statusEl.textContent = `Recording... stabilizing GPS (${Math.min(recentGoodFixes.length, stableStartFixCount)}/${stableStartFixCount})`;
        lastFix = current;
        return;
      }

      // Stabilization has just completed. Do not save this GPS fix yet.
      // Use it only as the clean anchor for measuring the first real movement.
      stabilizationComplete = true;
      gpsStableForRecording = true;
      liveStartPoint = { lat: current.lat, lng: current.lng };
      recentGoodFixes = [];
      lastGoodFix = { ...current };
      lastFix = current;
      statusEl.textContent = 'Recording... GPS is stable. Start moving.';
      return;
    }

    let pointForSaving = current;
    if (current.accuracy <= maxAccuracy) {
      pointForSaving = getSmoothedFix(current);
      pointForSaving.isJump = isLikelyJump(pointForSaving);
      if (!pointForSaving.isJump) {
        lastGoodFix = { ...pointForSaving };
      }
    }

    // Saving is allowed only after stabilization is complete.
    saveCurrentGps(pointForSaving);
    lastFix = current;
  }, (error) => {
    statusEl.textContent = 'GPS error: ' + error.message + '. Keep the page open and try again.';
  }, {
    enableHighAccuracy: true,
    maximumAge: 0,
    timeout: 30000
  });
}

function stopRecording(showMessage = true) {
  isRecording = false;
  if (watchId !== null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  if (showMessage && savedCount === 0) {
    confirmedLengthM = 0;
    sessionLengthM = 0;
    setDisplayedLength(0);
    statusEl.textContent = 'Stopped. No valid route recorded';
  } else {
    statusEl.textContent = showMessage ? `Stopped. Saved points: ${savedCount}` : 'Stopped';
  }
  startBtn.disabled = false;
  stopBtn.disabled = true;
  releaseWakeLock();
}

if (mainLineSelect) {
  mainLineSelect.addEventListener('change', refreshSublineOptions);
  refreshSublineOptions();
}
if (pipelineSelect) {
  pipelineSelect.addEventListener('change', () => {
    updateSelectedLength();
    if (continueRouteMode) loadPreviousRouteForSelectedPipeline();
  });
  updateSelectedLength();
}

startBtn.addEventListener('click', startRecording);
stopBtn.addEventListener('click', () => stopRecording(true));
