export const SWPC_ENDPOINTS = Object.freeze({
  kp: "https://services.swpc.noaa.gov/json/planetary_k_index_1m.json",
  flare: "https://services.swpc.noaa.gov/json/goes/primary/xray-flares-latest.json",
  alerts: "https://services.swpc.noaa.gov/products/alerts.json",
  aurora: "https://services.swpc.noaa.gov/json/ovation_aurora_latest.json",
});

export const LIVE_SOURCE_TAG = "LIVE SWPC";
export const UNAVAILABLE_SOURCE_TAG = "UNAVAILABLE";
export const OFFLINE_FALLBACK_TAG = "OFFLINE FALLBACK";

const DEFAULT_TIMEOUT_MS = 4500;
const MAX_ALERTS = 5;
const MIN_AURORA_INTENSITY = 12;
const MAX_AURORA_POINTS = 600;
const CONJUNCTION_SCHEMA = "sovrelt-live-conjunctions-v1";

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

function errorMessage(reason) {
  if (reason instanceof Error) return sanitizePlainText(reason.message, 200) || "fetch failed";
  return sanitizePlainText(reason, 200) || "fetch failed";
}

export async function fetchLiveSpaceWeather({ timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const fetchedUtc = new Date().toISOString();
  const safeTimeout = normalizeTimeoutMs(timeoutMs);

  const [kpRes, flareRes, alertsRes, auroraRes] = await Promise.allSettled([
    fetchJsonWithTimeout(SWPC_ENDPOINTS.kp, safeTimeout).then(parseKpPayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.flare, safeTimeout).then(parseFlarePayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.alerts, safeTimeout).then(parseAlertsPayload),
    fetchJsonWithTimeout(SWPC_ENDPOINTS.aurora, safeTimeout).then(parseAuroraPayload),
  ]);

  const endpointsOk = {
    kp: kpRes.status === "fulfilled",
    flare: flareRes.status === "fulfilled",
    alerts: alertsRes.status === "fulfilled",
    aurora: auroraRes.status === "fulfilled",
  };
  const errors = {};
  if (kpRes.status === "rejected") errors.kp = errorMessage(kpRes.reason);
  if (flareRes.status === "rejected") errors.flare = errorMessage(flareRes.reason);
  if (alertsRes.status === "rejected") errors.alerts = errorMessage(alertsRes.reason);
  if (auroraRes.status === "rejected") errors.aurora = errorMessage(auroraRes.reason);

  const okCount = Object.values(endpointsOk).filter(Boolean).length;
  const status = okCount === 4 ? "LIVE" : okCount > 0 ? "PARTIAL" : "OFFLINE";
  const source = okCount === 0 ? OFFLINE_FALLBACK_TAG : LIVE_SOURCE_TAG;
  const sources = {
    kp: endpointsOk.kp ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    flare: endpointsOk.flare ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    alerts: endpointsOk.alerts ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
    aurora: endpointsOk.aurora ? LIVE_SOURCE_TAG : UNAVAILABLE_SOURCE_TAG,
  };

  const kpData = kpRes.status === "fulfilled" ? kpRes.value : null;
  const flareData = flareRes.status === "fulfilled" ? flareRes.value : null;
  const alertsData = alertsRes.status === "fulfilled" ? alertsRes.value : [];
  const auroraData = auroraRes.status === "fulfilled" ? auroraRes.value : null;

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
