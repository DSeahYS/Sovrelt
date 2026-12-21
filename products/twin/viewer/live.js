export const SWPC_ENDPOINTS = Object.freeze({
  kp: "https://services.swpc.noaa.gov/json/planetary_k_index_1m.json",
  flare: "https://services.swpc.noaa.gov/json/goes/primary/xray-flares-latest.json",
  alerts: "https://services.swpc.noaa.gov/products/alerts.json",
  aurora: "https://services.swpc.noaa.gov/json/ovation_aurora_latest.json",
  rtswMag: "https://services.swpc.noaa.gov/json/rtsw/rtsw_mag_1m.json",
  rtswWind: "https://services.swpc.noaa.gov/json/rtsw/rtsw_wind_1m.json",
  xray6h: "https://services.swpc.noaa.gov/json/goes/primary/xrays-6-hour.json",
  eonet: "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=25",
});

export const GIBS_WMTS_LAYERS = Object.freeze({
  irCloudsDay: Object.freeze({
    id: "VIIRS_NOAA20_Brightness_Temp_BandI5_Day",
    matrix: "250m",
    ext: "png",
    maxLevel: 8,
    dateOffsetDays: 2,
    label: "VIIRS IR Clouds (Day)",
    alpha: 0.22,
  }),
  irCloudsNight: Object.freeze({
    id: "VIIRS_NOAA20_Brightness_Temp_BandI5_Night",
    matrix: "250m",
    ext: "png",
    maxLevel: 8,
    dateOffsetDays: 2,
    label: "VIIRS IR Clouds (Night)",
    alpha: 0.22,
  }),
  blackMarble: Object.freeze({
    id: "VIIRS_Black_Marble",
    matrix: "500m",
    ext: "png",
    maxLevel: 7,
    fixedDate: "2016-01-01",
    label: "VIIRS Black Marble",
    alpha: 0.42,
  }),
});

export const LIVE_SOURCE_TAG = "LIVE SWPC";
export const UNAVAILABLE_SOURCE_TAG = "UNAVAILABLE";
export const OFFLINE_FALLBACK_TAG = "OFFLINE FALLBACK";

const DEFAULT_TIMEOUT_MS = 4500;
const MAX_ALERTS = 5;
const MIN_AURORA_INTENSITY = 12;
const MAX_AURORA_POINTS = 600;
const CONJUNCTION_SCHEMA = "sovrelt-live-conjunctions-v1";
const EONET_SOURCE_TAG = "NASA EONET";
const SPACE_FEED_GP_GROUPS = new Set([
  "stations",
  "active",
  "resource",
  "visual",
  "starlink",
  "planet",
  "geo",
]);

const STORM_DRAG_MULTIPLIERS = Object.freeze({
  G0: 1.0,
  G1: 1.15,
  G2: 1.35,
  G3: 1.65,
  G4: 2.0,
  G5: 2.6,
});

export function kpToStormScale(kp) {
  if (kp === null || kp === undefined || kp === "") return null;
  const val = Number(kp);
  if (!Number.isFinite(val)) return null;
  const clamped = Math.max(0, val);
  if (clamped < 5) return "G0";
  if (clamped < 6) return "G1";
  if (clamped < 7) return "G2";
  if (clamped < 8) return "G3";
  if (clamped < 9) return "G4";
  return "G5";
}

export function stormScaleToDragMultiplier(scale) {
  if (typeof scale !== "string") return null;
  const key = scale.trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(STORM_DRAG_MULTIPLIERS, key)
    ? STORM_DRAG_MULTIPLIERS[key]
    : null;
}

function toFiniteNumber(raw) {
  if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") return null;
  const val = Number(raw);
  return Number.isFinite(val) ? val : null;
}

/**
 * Convert GOES 0.1-0.8 nm X-ray flux (W/m^2) into standard flare class (e.g. "B2.7").
 */
export function fluxToFlareClass(fluxWm2) {
  const flux = toFiniteNumber(fluxWm2);
  if (flux === null || flux <= 0) return null;
  let letter;
  let base;
  if (flux < 1e-7) {
    letter = "A";
    base = 1e-8;
  } else if (flux < 1e-6) {
    letter = "B";
    base = 1e-7;
  } else if (flux < 1e-5) {
    letter = "C";
    base = 1e-6;
  } else if (flux < 1e-4) {
    letter = "M";
    base = 1e-5;
  } else {
    letter = "X";
    base = 1e-4;
  }
  return `${letter}${(flux / base).toFixed(1)}`;
}

/**
 * Build a NASA GIBS EPSG:4326 WMTS URL template preserving Cesium {z}/{y}/{x} tokens.
 */
export function buildGibsTileUrl(layerKey, dateInput = new Date()) {
  if (typeof layerKey !== "string" || !Object.prototype.hasOwnProperty.call(GIBS_WMTS_LAYERS, layerKey)) {
    throw new Error(`Unknown GIBS WMTS layer: ${String(layerKey)}`);
  }
  const layer = GIBS_WMTS_LAYERS[layerKey];
  let dateStr = layer.fixedDate;
  if (!dateStr) {
    const baseDate = dateInput instanceof Date ? dateInput : new Date(dateInput);
    if (Number.isNaN(baseDate.getTime())) {
      throw new Error("Invalid dateInput for buildGibsTileUrl");
    }
    const offsetDays = Number.isFinite(layer.dateOffsetDays) ? layer.dateOffsetDays : 0;
    dateStr = new Date(baseDate.getTime() - offsetDays * 86400000).toISOString().slice(0, 10);
  }
  return `https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/${layer.id}/default/${dateStr}/${layer.matrix}/{z}/{y}/{x}.${layer.ext}`;
}

function normalizeUtcTimestamp(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)) {
    return `${trimmed.replace(" ", "T")}Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(trimmed)) {
    return `${trimmed}Z`;
  }
  return trimmed;
}

function sanitizePlainText(raw, maxLen = 1200) {
  if (raw === null || raw === undefined) return "";
  if (typeof raw !== "string" && typeof raw !== "number") return "";
  const stripped = String(raw)
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
    .replace(/\t/g, " ");
  const cleaned = stripped
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

function normalizeTimeoutMs(timeoutMs) {
  const val = Number(timeoutMs);
  return Number.isFinite(val) && val > 0 ? val : DEFAULT_TIMEOUT_MS;
}

async function fetchJsonWithTimeout(url, timeoutMs) {
  const safeTimeout = normalizeTimeoutMs(timeoutMs);
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(new Error(`Timeout after ${safeTimeout}ms`)), safeTimeout)
    : null;
  try {
    const response = await globalThis.fetch(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller ? controller.signal : undefined,
    });
    if (!response || !response.ok) {
      const status = response ? response.status : "unknown";
      throw new Error(`HTTP ${status} from ${url}`);
    }
    return await response.json();
  } catch (err) {
    if (err && err.name === "AbortError") {
      throw new Error(`timeout after ${safeTimeout}ms`);
    }
    throw err instanceof Error ? err : new Error(String(err));
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function parseKpPayload(payload) {
  if (!Array.isArray(payload)) {
    throw new Error("Expected planetary_k_index_1m JSON array");
  }
  for (let i = payload.length - 1; i >= 0; i -= 1) {
    const entry = payload[i];
    if (!entry || typeof entry !== "object") continue;
    const rawKp = entry.kp_index ?? entry.estimated_kp;
    if (rawKp === null || rawKp === undefined || rawKp === "") continue;
    const kp = Number(rawKp);
    if (!Number.isFinite(kp) || kp < 0 || kp > 12) continue;
    const stormScale = kpToStormScale(kp);
    const dragMultiplier = stormScaleToDragMultiplier(stormScale);
    return {
      kp_index: Math.round(kp * 100) / 100,
      storm_scale: stormScale,
      drag_multiplier: dragMultiplier,
      kp_timestamp_utc: normalizeUtcTimestamp(entry.time_tag),
    };
  }
  throw new Error("No valid kp_index entry found");
}

function parseFlarePayload(payload) {
  const entries = Array.isArray(payload) ? payload : payload && typeof payload === "object" ? [payload] : null;
  if (!entries) {
    throw new Error("Expected xray-flares-latest JSON array");
  }
  let best = null;
  let bestTime = -Infinity;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const maxClass = sanitizePlainText(entry.max_class, 32) || null;
    const currentClass = sanitizePlainText(entry.current_class, 32) || null;
    const beginTime = normalizeUtcTimestamp(entry.begin_time);
    const maxTime = normalizeUtcTimestamp(entry.max_time);
    if (!maxClass && !currentClass && !beginTime && !maxTime) continue;
    const sortStamp = Date.parse(maxTime || entry.time_tag || beginTime || "") || -Infinity;
    if (best === null || sortStamp >= bestTime) {
      bestTime = sortStamp;
      best = {
        max_class: maxClass,
        current_class: currentClass,
        begin_time: beginTime,
        max_time: maxTime,
        source: LIVE_SOURCE_TAG,
      };
    }
  }
  return best;
}

function parseAlertsPayload(payload) {
  if (!Array.isArray(payload)) {
    throw new Error("Expected SWPC alerts JSON array");
  }
  const normalized = [];
  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue;
    const message = sanitizePlainText(entry.message, 1200);
    if (!message) continue;
    const issueDatetime = normalizeUtcTimestamp(entry.issue_datetime);
    const productId = sanitizePlainText(entry.product_id, 32) || null;
    const sortKey = Date.parse(issueDatetime || "") || 0;
    normalized.push({
      sortKey,
      value: {
        product_id: productId,
        issue_datetime: issueDatetime,
        message,
        source: LIVE_SOURCE_TAG,
      },
    });
  }
  normalized.sort((a, b) => b.sortKey - a.sortKey);
  return normalized.slice(0, MAX_ALERTS).map((item) => item.value);
}

function wrapLonDeg(lon) {
  return (((lon % 360) + 540) % 360) - 180;
}

function strideSample(items, count) {
  if (count <= 0 || items.length === 0) return [];
  if (items.length <= count) return items.slice();
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push(items[Math.floor((i * items.length) / count)]);
  }
  return out;
}

function decimateHemisphere(points, quota) {
  if (quota <= 0 || points.length === 0) return [];
  if (points.length <= quota) {
    return points.slice().sort((a, b) => a.lon_deg - b.lon_deg || a.lat_deg - b.lat_deg);
  }
  const bins = new Map();
  for (const pt of points) {
    const bin = Math.floor((pt.lon_deg + 180) / 2);
    const bucket = bins.get(bin);
    if (!bucket) {
      bins.set(bin, [pt]);
    } else {
      bucket.push(pt);
    }
  }
  const peaks = [];
  const rest = [];
  for (const bucket of bins.values()) {
    bucket.sort((a, b) => b.intensity - a.intensity || a.lat_deg - b.lat_deg);
    peaks.push(bucket[0]);
    for (let i = 1; i < bucket.length; i += 1) {
      rest.push(bucket[i]);
    }
  }
  peaks.sort((a, b) => a.lon_deg - b.lon_deg || a.lat_deg - b.lat_deg);
  if (peaks.length >= quota) {
    return strideSample(peaks, quota);
  }
  rest.sort((a, b) => a.lon_deg - b.lon_deg || b.intensity - a.intensity);
  const selected = peaks.concat(strideSample(rest, quota - peaks.length));
  selected.sort((a, b) => a.lon_deg - b.lon_deg || a.lat_deg - b.lat_deg);
  return selected;
}

function parseAuroraPayload(payload, maxPoints = MAX_AURORA_POINTS) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.coordinates)) {
    throw new Error("Expected ovation_aurora_latest object with coordinates array");
  }
  const north = [];
  const south = [];
  for (const row of payload.coordinates) {
    if (!Array.isArray(row) || row.length < 3) continue;
    const rawLon = Number(row[0]);
    const rawLat = Number(row[1]);
    const rawIntensity = Number(row[2]);
    if (!Number.isFinite(rawLon) || !Number.isFinite(rawLat) || !Number.isFinite(rawIntensity)) {
      continue;
    }
    if (rawLat < -90 || rawLat > 90 || rawIntensity < MIN_AURORA_INTENSITY) continue;
    const normalized = Math.min(100, Math.max(0, rawIntensity)) / 100;
    const point = {
      lon_deg: Math.round(wrapLonDeg(rawLon) * 100) / 100,
      lat_deg: Math.round(rawLat * 100) / 100,
      intensity: Math.round(normalized * 10000) / 10000,
    };
    if (rawLat >= 0) {
      north.push(point);
    } else {
      south.push(point);
    }
  }

  let auroraPoints;
  const total = north.length + south.length;
  if (total <= maxPoints) {
    auroraPoints = north.concat(south).sort((a, b) => a.lat_deg - b.lat_deg || a.lon_deg - b.lon_deg);
  } else if (north.length === 0) {
    auroraPoints = decimateHemisphere(south, maxPoints);
  } else if (south.length === 0) {
    auroraPoints = decimateHemisphere(north, maxPoints);
  } else {
    const floor = Math.floor(maxPoints * 0.35);
    let northQuota = Math.round((north.length / total) * maxPoints);
    northQuota = Math.max(Math.min(north.length, floor), Math.min(north.length, northQuota));
    let southQuota = maxPoints - northQuota;
    if (southQuota < Math.min(south.length, floor)) {
      southQuota = Math.min(south.length, floor);
      northQuota = maxPoints - southQuota;
    }
    if (southQuota > south.length) {
      southQuota = south.length;
      northQuota = Math.min(north.length, maxPoints - southQuota);
    }
    auroraPoints = decimateHemisphere(north, northQuota).concat(decimateHemisphere(south, southQuota));
  }

  return {
    aurora_points: auroraPoints,
    aurora_observation_time: normalizeUtcTimestamp(payload["Observation Time"] || payload.observation_time),
  };
}

function parseRtswEntry(payload, requiredField, label) {
  if (!Array.isArray(payload)) {
    throw new Error(`Expected ${label} JSON array`);
  }
  let bestActive = null;
  let bestActiveStamp = -Infinity;
  let bestFallback = null;
  let bestFallbackStamp = -Infinity;

  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue;
    if (toFiniteNumber(entry[requiredField]) === null) continue;
    const timeTag = normalizeUtcTimestamp(entry.time_tag);
    const parsedTime = timeTag ? Date.parse(timeTag) : NaN;
    const stamp = Number.isFinite(parsedTime) ? parsedTime : -Infinity;

    if (entry.active === true && (bestActive === null || stamp > bestActiveStamp)) {
      bestActive = entry;
      bestActiveStamp = stamp;
    }
    if (bestFallback === null || stamp > bestFallbackStamp) {
      bestFallback = entry;
      bestFallbackStamp = stamp;
    }
  }
  const chosen = bestActive || bestFallback;
  if (!chosen) {
    throw new Error(`No valid ${label} entry found`);
  }
  return chosen;
}

function parseRtswMagPayload(payload) {
  const chosen = parseRtswEntry(payload, "bz_gsm", "rtsw_mag_1m");
  return {
    bt_nt: toFiniteNumber(chosen.bt),
    bz_gsm_nt: toFiniteNumber(chosen.bz_gsm),
    bz_gse_nt: toFiniteNumber(chosen.bz_gse),
    source_sc: sanitizePlainText(chosen.source, 32) || null,
    time_tag: normalizeUtcTimestamp(chosen.time_tag),
  };
}

function parseRtswWindPayload(payload) {
  const chosen = parseRtswEntry(payload, "proton_speed", "rtsw_wind_1m");
  return {
    speed_kms: toFiniteNumber(chosen.proton_speed),
    density_cm3: toFiniteNumber(chosen.proton_density),
    temp_k: toFiniteNumber(chosen.proton_temperature),
    source_sc: sanitizePlainText(chosen.source, 32) || null,
    time_tag: normalizeUtcTimestamp(chosen.time_tag),
  };
}

function parseXray6hPayload(payload) {
  if (!Array.isArray(payload)) {
    throw new Error("Expected xrays-6-hour JSON array");
  }
  let sampleCount = 0;
  let maxFlux = -Infinity;
  let latestFlux = null;
  let latestTimeTag = null;
  let latestStamp = -Infinity;

  for (const entry of payload) {
    if (!entry || typeof entry !== "object") continue;
    if (entry.energy !== "0.1-0.8nm") continue;
    const flux = toFiniteNumber(entry.flux);
    if (flux === null || flux <= 0) continue;
    sampleCount += 1;
    if (flux > maxFlux) maxFlux = flux;
    const timeTag = normalizeUtcTimestamp(entry.time_tag);
    const parsedTime = timeTag ? Date.parse(timeTag) : NaN;
    const stamp = Number.isFinite(parsedTime) ? parsedTime : -Infinity;
    if (latestFlux === null || stamp >= latestStamp) {
      latestStamp = stamp;
      latestFlux = flux;
      latestTimeTag = timeTag;
    }
  }
  if (sampleCount === 0) {
    throw new Error("No valid 0.1-0.8nm X-ray flux entries found");
  }
  return {
    latest_flux_wm2: latestFlux,
    latest_class: fluxToFlareClass(latestFlux),
    max_flux_6h_wm2: maxFlux,
    max_class_6h: fluxToFlareClass(maxFlux),
    time_tag: latestTimeTag,
    sample_count: sampleCount,
  };
}

function errorMessage(reason) {
  if (reason instanceof Error) return sanitizePlainText(reason.message, 200) || "fetch failed";
  return sanitizePlainText(reason, 200) || "fetch failed";
}

export async function fetchLiveSpaceWeather({ timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const fetchedUtc = new Date().toISOString();
  const safeTimeout = normalizeTimeoutMs(timeoutMs);

  const [kpRes, flareRes, alertsRes, auroraRes, rtswMagRes, rtswWindRes, xray6hRes] = await Promise.allSettled([
    fetchJsonWithTimeout(SWPC_ENDPOINTS.kp, safeTimeout).then(parseKpPayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.flare, safeTimeout).then(parseFlarePayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.alerts, safeTimeout).then(parseAlertsPayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.aurora, safeTimeout).then(parseAuroraPayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.rtswMag, safeTimeout).then(parseRtswMagPayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.rtswWind, safeTimeout).then(parseRtswWindPayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.xray6h, safeTimeout).then(parseXray6hPayload),
  ]);

  const endpointsOk = {
    kp: kpRes.status === "fulfilled",
    flare: flareRes.status === "fulfilled",
    alerts: alertsRes.status === "fulfilled",
    aurora: auroraRes.status === "fulfilled",
    rtswMag: rtswMagRes.status === "fulfilled",
    rtswWind: rtswWindRes.status === "fulfilled",
    xray6h: xray6hRes.status === "fulfilled",
  };
  const errors = {};
  if (kpRes.status === "rejected") errors.kp = errorMessage(kpRes.reason);
  if (flareRes.status === "rejected") errors.flare = errorMessage(flareRes.reason);
  if (alertsRes.status === "rejected") errors.alerts = errorMessage(alertsRes.reason);
  if (auroraRes.status === "rejected") errors.aurora = errorMessage(auroraRes.reason);
  if (rtswMagRes.status === "rejected") errors.rtswMag = errorMessage(rtswMagRes.reason);
  if (rtswWindRes.status === "rejected") errors.rtswWind = errorMessage(rtswWindRes.reason);
  if (xray6hRes.status === "rejected") errors.xray6h = errorMessage(xray6hRes.reason);

  const okCount = Object.values(endpointsOk).filter(Boolean).length;
  const status = okCount === 7 ? "LIVE" : okCount > 0 ? "PARTIAL" : "OFFLINE";
  const source = okCount === 0 ? OFFLINE_FALLBACK_TAG : LIVE_SOURCE_TAG;
  const sources = {
    kp: endpointsOk.kp ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    flare: endpointsOk.flare ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    alerts: endpointsOk.alerts ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    aurora: endpointsOk.aurora ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    rtswMag: endpointsOk.rtswMag ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    rtswWind: endpointsOk.rtswWind ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    xray6h: endpointsOk.xray6h ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
  };

  const kpData = kpRes.status === "fulfilled" ? kpRes.value : null;
  const flareData = flareRes.status === "fulfilled" ? flareRes.value : null;
  const alertsData = alertsRes.status === "fulfilled" ? alertsRes.value : [];
  const auroraData = auroraRes.status === "fulfilled" ? auroraRes.value : null;
  const imfData = rtswMagRes.status === "fulfilled" ? rtswMagRes.value : null;
  const solarWindData = rtswWindRes.status === "fulfilled" ? rtswWindRes.value : null;
  const xray6hData = xray6hRes.status === "fulfilled" ? xray6hRes.value : null;

  return {
    status,
    source,
    sources,
    fetched_utc: fetchedUtc,
    kp_index: kpData ? kpData.kp_index : null,
    storm_scale: kpData ? kpData.storm_scale : null,
    drag_multiplier: kpData ? kpData.drag_multiplier : null,
    kp_timestamp_utc: kpData ? kpData.kp_timestamp_utc : null,
    latest_flare: flareData,
    alerts: alertsData,
    aurora_points: auroraData ? auroraData.aurora_points : [],
    aurora_observation_time: auroraData ? auroraData.aurora_observation_time : null,
    imf: imfData,
    solar_wind: solarWindData,
    xray_6h: xray6hData,
    endpoints_ok: endpointsOk,
    errors,
  };
}

function isValidObjectInfo(obj) {
  return Boolean(
    obj &&
      typeof obj === "object" &&
      typeof obj.name === "string" &&
      obj.name.trim().length > 0 &&
      (typeof obj.id === "number" || typeof obj.id === "string")
  );
}

function isValidConjunction(item) {
  if (!item || typeof item !== "object") return false;
  if (typeof item.id !== "string" || !item.id.trim()) return false;
  if (typeof item.tca_utc !== "string" || !Number.isFinite(Date.parse(item.tca_utc))) return false;
  const rangeM = Number(item.min_range_m);
  if (!Number.isFinite(rangeM) || rangeM < 0) return false;
  if (item.max_probability !== null && item.max_probability !== undefined) {
    const prob = Number(item.max_probability);
    if (!Number.isFinite(prob) || prob < 0 || prob > 1) return false;
  }
  if (item.relative_speed_ms !== null && item.relative_speed_ms !== undefined) {
    const relV = Number(item.relative_speed_ms);
    if (!Number.isFinite(relV) || relV < 0) return false;
  }
  return isValidObjectInfo(item.obj1) && isValidObjectInfo(item.obj2);
}

export async function fetchLiveConjunctions(
  url = "../data/live-conjunctions.json",
  { timeoutMs = DEFAULT_TIMEOUT_MS } = {}
) {
  try {
    const payload = await fetchJsonWithTimeout(url, timeoutMs);
    if (
      !payload ||
      typeof payload !== "object" ||
      payload.schema !== CONJUNCTION_SCHEMA ||
      !Array.isArray(payload.conjunctions)
    ) {
      return {
        status: "PENDING_CRON",
        fetched_utc: null,
        source: UNAVAILABLE_SOURCE_TAG,
        conjunctions: [],
      };
    }
    const fetchedUtc = normalizeUtcTimestamp(payload.fetched_utc);
    if (!fetchedUtc || !Number.isFinite(Date.parse(fetchedUtc))) {
      return {
        status: "PENDING_CRON",
        fetched_utc: null,
        source: UNAVAILABLE_SOURCE_TAG,
        conjunctions: [],
      };
    }
    const conjunctions = payload.conjunctions.filter(isValidConjunction);
    if (payload.conjunctions.length > 0 && conjunctions.length === 0) {
      return {
        status: "PENDING_CRON",
        fetched_utc: null,
        source: UNAVAILABLE_SOURCE_TAG,
        conjunctions: [],
      };
    }
    return {
      status: "LIVE_CACHE",
      fetched_utc: fetchedUtc,
      source: sanitizePlainText(payload.source, 80) || "CelesTrak SOCRATES",
      conjunctions,
    };
  } catch {
    return {
      status: "PENDING_CRON",
      fetched_utc: null,
      source: UNAVAILABLE_SOURCE_TAG,
      conjunctions: [],
    };
  }
}

function extractEonetLatLon(geom) {
  if (!geom || typeof geom !== "object") return null;
  const coords = geom.coordinates;
  if (!Array.isArray(coords) || coords.length === 0) return null;
  if (geom.type === "Point") {
    const lon = toFiniteNumber(coords[0]);
    const lat = toFiniteNumber(coords[1]);
    if (lon === null || lat === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      return null;
    }
    return {
      lat_deg: Math.round(lat * 10000) / 10000,
      lon_deg: Math.round(lon * 10000) / 10000,
    };
  }
  if (geom.type === "Polygon") {
    const ring = Array.isArray(coords[0]) && Array.isArray(coords[0][0]) ? coords[0] : coords;
    const pts = [];
    for (const pt of ring) {
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const lon = toFiniteNumber(pt[0]);
      const lat = toFiniteNumber(pt[1]);
      if (lon === null || lat === null || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        continue;
      }
      pts.push([lon, lat]);
    }
    if (pts.length === 0) return null;
    let count = pts.length;
    if (count > 1 && pts[0][0] === pts[count - 1][0] && pts[0][1] === pts[count - 1][1]) {
      count -= 1;
    }
    let sumLon = 0;
    let sumLat = 0;
    for (let i = 0; i < count; i += 1) {
      sumLon += pts[i][0];
      sumLat += pts[i][1];
    }
    return {
      lat_deg: Math.round((sumLat / count) * 10000) / 10000,
      lon_deg: Math.round((sumLon / count) * 10000) / 10000,
    };
  }
  return null;
}

function parseEonetPayload(payload) {
  if (!payload || typeof payload !== "object" || !Array.isArray(payload.events)) {
    throw new Error("Expected EONET v3 events array");
  }
  const events = [];
  for (const ev of payload.events) {
    if (!ev || typeof ev !== "object") continue;
    const id = sanitizePlainText(ev.id, 64);
    const title = sanitizePlainText(ev.title, 200);
    if (!id || !title || !Array.isArray(ev.geometry)) continue;

    let bestPos = null;
    let bestDate = null;
    let bestStamp = -Infinity;
    for (const geom of ev.geometry) {
      const pos = extractEonetLatLon(geom);
      if (!pos) continue;
      const dateUtc = normalizeUtcTimestamp(geom.date);
      const parsedTime = dateUtc ? Date.parse(dateUtc) : NaN;
      const stamp = Number.isFinite(parsedTime) ? parsedTime : -Infinity;
      if (bestPos === null || stamp >= bestStamp) {
        bestPos = pos;
        bestDate = dateUtc;
        bestStamp = stamp;
      }
    }
    if (!bestPos) continue;

    const firstCat = Array.isArray(ev.categories) && ev.categories.length > 0 ? ev.categories[0] : null;
    const category = firstCat ? sanitizePlainText(firstCat.title || firstCat.id, 80) || null : null;
    const rawLink = sanitizePlainText(ev.link, 500);
    const link = /^https?:\/\//i.test(rawLink) ? rawLink : null;

    events.push({
      id,
      title,
      category,
      lat_deg: bestPos.lat_deg,
      lon_deg: bestPos.lon_deg,
      date_utc: bestDate,
      link,
      source: EONET_SOURCE_TAG,
    });
  }
  return events;
}

/**
 * Fetch open natural events from NASA EONET v3.
 * Note: EONET responds with JSON even though its Content-Type header can be application/rss+xml.
 */
export async function fetchLiveEonetEvents({ limit = 25, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const fetchedUtc = new Date().toISOString();
  const numLimit = toFiniteNumber(limit);
  const safeLimit = numLimit !== null && numLimit > 0 ? Math.min(100, Math.floor(numLimit)) : 25;
  const url =
    safeLimit === 25
      ? SWPC_ENDPOINTS.eonet
      : `https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=${safeLimit}`;

  try {
    const payload = await fetchJsonWithTimeout(url, timeoutMs);
    const events = parseEonetPayload(payload);
    return {
      status: "LIVE",
      source: EONET_SOURCE_TAG,
      fetched_utc: fetchedUtc,
      events,
    };
  } catch {
    return {
      status: "OFFLINE",
      source: UNAVAILABLE_SOURCE_TAG,
      fetched_utc: fetchedUtc,
      events: [],
    };
  }
}

export async function fetchSpaceFeed(params, { endpoint = "/api/space-feed", timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!params || typeof params !== "object") {
    return { status: "UNAVAILABLE", source: UNAVAILABLE_SOURCE_TAG, data: [], error: "Invalid params object" };
  }

  const query = new URLSearchParams();
  let defaultSource = UNAVAILABLE_SOURCE_TAG;

  if (params.feed === "gp") {
    if (typeof params.group !== "string" || !SPACE_FEED_GP_GROUPS.has(params.group)) {
      return { status: "UNAVAILABLE", source: UNAVAILABLE_SOURCE_TAG, data: [], error: "Invalid gp group" };
    }
    query.set("feed", "gp");
    query.set("group", params.group);
    defaultSource = "CelesTrak GP";
  } else if (params.feed === "satnogs") {
    const rawId = params.norad_cat_id;
    const noradId =
      typeof rawId === "number"
        ? rawId
        : typeof rawId === "string" && /^\d+$/.test(rawId.trim())
          ? Number(rawId.trim())
          : NaN;
    if (!Number.isSafeInteger(noradId) || noradId <= 0) {
      return {
        status: "UNAVAILABLE",
        source: UNAVAILABLE_SOURCE_TAG,
        data: [],
        error: "Invalid norad_cat_id: expected positive integer",
      };
    }
    query.set("feed", "satnogs");
    query.set("norad_cat_id", String(noradId));
    defaultSource = "SatNOGS";
  } else {
    return { status: "UNAVAILABLE", source: UNAVAILABLE_SOURCE_TAG, data: [], error: "Unsupported feed" };
  }

  const base = typeof endpoint === "string" && endpoint.trim() ? endpoint.trim() : "/api/space-feed";
  const sep = base.includes("?") ? "&" : "?";
  const url = `${base}${sep}${query.toString()}`;

  try {
    const payload = await fetchJsonWithTimeout(url, timeoutMs);
    if (Array.isArray(payload)) {
      return { status: "LIVE", source: defaultSource, data: payload };
    }
    if (payload && typeof payload === "object") {
      if (payload.status === "UNAVAILABLE" || payload.error) {
        return {
          status: "UNAVAILABLE",
          source: sanitizePlainText(payload.source, 80) || UNAVAILABLE_SOURCE_TAG,
          data: [],
          error: sanitizePlainText(payload.error, 200) || "feed unavailable",
        };
      }
      if (Array.isArray(payload.data)) {
        return {
          status: "LIVE",
          source: sanitizePlainText(payload.source, 80) || defaultSource,
          data: payload.data,
        };
      }
    }
    return {
      status: "UNAVAILABLE",
      source: UNAVAILABLE_SOURCE_TAG,
      data: [],
      error: "Unexpected space-feed payload shape",
    };
  } catch (err) {
    return {
      status: "UNAVAILABLE",
      source: UNAVAILABLE_SOURCE_TAG,
      data: [],
      error: errorMessage(err),
    };
  }
}
