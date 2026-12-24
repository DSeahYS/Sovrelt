import {
  REFERENCE_GROUND_STATIONS,
  subsolarPoint,
  computeTerminatorRing,
  earthShadowFactor,
  estSolarInputW,
  estOpticalGsdM,
  geodeticToEcefM,
  linkGeometry,
  gmstFromDate,
} from "./astro.js";
import { GIBS_WMTS_LAYERS, buildGibsTileUrl } from "./live.js";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const RE_EARTH_KM = 6378.137;
const DEFAULT_EPOCH_MS = Date.UTC(2026, 5, 1, 0, 0, 0);
const TERMINATOR_THROTTLE_S = 10;
const NIGHT_CANVAS_W = 512;
const NIGHT_CANVAS_H = 256;
const NIGHT_MAX_ALPHA = 0.48;
const TWILIGHT_HALF_DEG = 6;
const RIC_AXIS_LENGTH_M = 1600;
const CUE_LEAD_S = 45;
const CUE_TRAIL_S = 180;
const MAX_DOME_HEIGHT_M = 420000;
const MIN_SWATH_RADIUS_KM = 35;
const MAX_SWATH_RADIUS_KM = 380;

export const LAYER_REGISTRY = Object.freeze({
  terminator: Object.freeze({
    defaultReplay: true,
    defaultLive: true,
    requiresLive: false,
    label: "TERMINATOR",
  }),
  swaths: Object.freeze({
    defaultReplay: true,
    defaultLive: true,
    requiresLive: false,
    label: "SWATHS",
  }),
  isl: Object.freeze({
    defaultReplay: true,
    defaultLive: true,
    requiresLive: false,
    label: "256B ISL",
  }),
  domes: Object.freeze({
    defaultReplay: true,
    defaultLive: true,
    requiresLive: false,
    label: "GS DOMES",
  }),
  refStations: Object.freeze({
    defaultReplay: false,
    defaultLive: false,
    requiresLive: false,
    label: "PARTNER REF",
  }),
  ricTriad: Object.freeze({
    defaultReplay: true,
    defaultLive: true,
    requiresLive: false,
    label: "RIC TRIAD",
  }),
  boresight: Object.freeze({
    defaultReplay: false,
    defaultLive: false,
    requiresLive: false,
    label: "SENSOR POV",
  }),
  gibsClouds: Object.freeze({
    defaultReplay: false,
    defaultLive: false,
    requiresLive: true,
    label: "IR CLOUDS",
  }),
  gibsLights: Object.freeze({
    defaultReplay: false,
    defaultLive: false,
    requiresLive: false,
    label: "BLACK MARBLE",
  }),
});

export function createDefaultLayerState(dataMode = "replay") {
  const isLive = dataMode === "live";
  const state = {};
  for (const [key, cfg] of Object.entries(LAYER_REGISTRY)) {
    state[key] = Boolean(isLive ? cfg.defaultLive : cfg.defaultReplay);
  }
  return state;
}

function clamp(val, lo, hi) {
  return Math.max(lo, Math.min(hi, val));
}

function wrapLonDeg(lon) {
  return ((((lon + 180) % 360) + 360) % 360) - 180;
}

function sanitizeText(raw, maxLen = 120) {
  if (raw === null || raw === undefined) return "";
  const cleaned = String(raw)
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 3)}...` : cleaned;
}

function sanitizeUrl(raw) {
  const s = sanitizeText(raw, 500);
  return /^https?:\/\//i.test(s) ? s : null;
}

function sanitizeEonetEvents(events) {
  if (!Array.isArray(events)) return [];
  const out = [];
  const seen = new Set();
  for (const ev of events) {
    if (!ev || typeof ev !== "object") continue;
    const lat = Number(ev.lat_deg);
    const lon = Number(ev.lon_deg);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const id = sanitizeText(ev.id, 64);
    const title = sanitizeText(ev.title, 160);
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title,
      category: sanitizeText(ev.category, 64) || null,
      lat_deg: lat,
      lon_deg: lon,
      date_utc: sanitizeText(ev.date_utc, 48) || null,
      link: sanitizeUrl(ev.link),
    });
  }
  return out;
}

function parseBundleEpochMs(bundle) {
  const candidates = [
    bundle?.czml?.[0]?.clock?.interval?.split("/")?.[0],
    bundle?.timeline?.[0]?.epoch_utc,
    bundle?.epoch_utc,
  ];
  for (const raw of candidates) {
    if (!raw) continue;
    const ms = Date.parse(String(raw));
    if (Number.isFinite(ms)) return ms;
  }
  return DEFAULT_EPOCH_MS;
}

function leoVisibilityRadiusKm(altKm, minElDeg) {
  const h = Math.max(100, Number.isFinite(Number(altKm)) ? Number(altKm) : 550);
  const elDeg = clamp(Number.isFinite(Number(minElDeg)) ? Number(minElDeg) : 10, 0, 89);
  const el = elDeg * DEG_TO_RAD;
  const ratio = clamp((RE_EARTH_KM / (RE_EARTH_KM + h)) * Math.cos(el), -1, 1);
  return Math.max(0, RE_EARTH_KM * (Math.acos(ratio) - el));
}

function destinationPointDeg(latDeg, lonDeg, bearingRad, distKm) {
  const lat1 = latDeg * DEG_TO_RAD;
  const lon1 = lonDeg * DEG_TO_RAD;
  const ang = distKm / RE_EARTH_KM;
  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAng = Math.sin(ang);
  const cosAng = Math.cos(ang);
  const sinLat2 = clamp(sinLat1 * cosAng + cosLat1 * sinAng * Math.cos(bearingRad), -1, 1);
  const lat2 = Math.asin(sinLat2);
  const lon2 =
    lon1 + Math.atan2(Math.sin(bearingRad) * sinAng * cosLat1, cosAng - sinLat1 * sinLat2);
  return [wrapLonDeg(lon2 * RAD_TO_DEG), lat2 * RAD_TO_DEG];
}

function circleDegreesArrayHeights(latDeg, lonDeg, radiusKm, altM, segments = 64) {
  const arr = [];
  for (let i = 0; i <= segments; i += 1) {
    const az = (i / segments) * Math.PI * 2;
    const [lon, lat] = destinationPointDeg(latDeg, lonDeg, az, radiusKm);
    arr.push(lon, lat, altM);
  }
  return arr;
}

function interpolateSatAt(timeline, satId, tS) {
  if (!Array.isArray(timeline) || !timeline.length) return null;
  if (tS <= timeline[0].t_s) return timeline[0].sats?.[satId] || null;
  const last = timeline[timeline.length - 1];
  if (tS >= last.t_s) return last.sats?.[satId] || null;
  let lo = 0;
  let hi = timeline.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].t_s <= tS) lo = mid;
    else hi = mid;
  }
  const f0 = timeline[lo];
  const f1 = timeline[hi];
  const s0 = f0.sats?.[satId];
  const s1 = f1.sats?.[satId];
  if (!s0 || !s1) return s0 || s1 || null;
  const alpha = clamp((tS - f0.t_s) / Math.max(1e-6, f1.t_s - f0.t_s), 0, 1);
  let dLon = Number(s1.lon_deg) - Number(s0.lon_deg);
  if (dLon > 180) dLon -= 360;
  if (dLon < -180) dLon += 360;
  const lat0 = Number(s0.lat_deg);
  const lat1 = Number(s1.lat_deg);
  const alt0 = Number(s0.alt_km ?? 550);
  const alt1 = Number(s1.alt_km ?? alt0);
  const off0 = Number(s0.off_nadir_deg ?? 0);
  const off1 = Number(s1.off_nadir_deg ?? off0);
  return {
    ...s0,
    lat_deg: lat0 + (lat1 - lat0) * alpha,
    lon_deg: wrapLonDeg(Number(s0.lon_deg) + dLon * alpha),
    alt_km: alt0 + (alt1 - alt0) * alpha,
    off_nadir_deg: off0 + (off1 - off0) * alpha,
  };
}

function toVec3Array(val) {
  if (!val) return null;
  if (Array.isArray(val) && val.length >= 3) {
    const x = Number(val[0]);
    const y = Number(val[1]);
    const z = Number(val[2]);
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
  }
  if (typeof val === "object") {
    const x = Number(val.x);
    const y = Number(val.y);
    const z = Number(val.z);
    return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) ? [x, y, z] : null;
  }
  return null;
}

function makeCartesian(Cesium, vec) {
  if (Cesium && typeof Cesium.Cartesian3 === "function") {
    return new Cesium.Cartesian3(vec[0], vec[1], vec[2]);
  }
  return { x: vec[0], y: vec[1], z: vec[2] };
}

function makeColor(Cesium, hexOrRgb, alpha = 1) {
  if (Cesium?.Color?.fromCssColorString) {
    const c = Cesium.Color.fromCssColorString(hexOrRgb);
    if (alpha < 1 && typeof c?.withAlpha === "function") return c.withAlpha(alpha);
    return c;
  }
  if (Cesium && typeof Cesium.Color === "function") {
    return new Cesium.Color(1, 1, 1, alpha);
  }
  return { css: hexOrRgb, alpha };
}

function makeDashMaterial(Cesium, hexColor, alpha, dashLength = 10) {
  const color = makeColor(Cesium, hexColor, alpha);
  if (Cesium && typeof Cesium.PolylineDashMaterialProperty === "function") {
    return new Cesium.PolylineDashMaterialProperty({ color, dashLength });
  }
  return color;
}

function isSevereEonetCategory(category) {
  if (!category) return false;
  return /wildfire|volcano|storm|cyclone|flood|extreme/i.test(category);
}

function solarElevationDeg(latRad, lonRad, subsolarUnit) {
  const cosLat = Math.cos(latRad);
  const dot =
    cosLat * Math.cos(lonRad) * subsolarUnit[0] +
    cosLat * Math.sin(lonRad) * subsolarUnit[1] +
    Math.sin(latRad) * subsolarUnit[2];
  return Math.asin(clamp(dot, -1, 1)) * RAD_TO_DEG;
}

function twilightNightAlpha(elevDeg, maxAlpha) {
  if (elevDeg >= TWILIGHT_HALF_DEG) return 0;
  if (elevDeg <= -TWILIGHT_HALF_DEG) return maxAlpha;
  const t = (TWILIGHT_HALF_DEG - elevDeg) / (2 * TWILIGHT_HALF_DEG);
  return maxAlpha * t * t * (3 - 2 * t);
}

function bearingRad(lat1Deg, lon1Deg, lat2Deg, lon2Deg) {
  const lat1 = lat1Deg * DEG_TO_RAD;
  const lat2 = lat2Deg * DEG_TO_RAD;
  const dLon = (lon2Deg - lon1Deg) * DEG_TO_RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return Math.atan2(y, x);
}

function swathColorForRole(role) {
  const r = String(role || "").toUpperCase();
  if (r === "RF_SCOUT") return { hex: "#F59E0B", fillAlpha: 0.08, edgeAlpha: 0.42 };
  if (r === "SAR_SCOUT") return { hex: "#06B6D4", fillAlpha: 0.09, edgeAlpha: 0.46 };
  return { hex: "#E0F2FE", fillAlpha: 0.07, edgeAlpha: 0.36 };
}

export class Layers3DManager {
  constructor({ viewer = null, Cesium = null } = {}) {
    this._prefix = "w3-";
    this.viewer = viewer || null;
    this.Cesium = Cesium || null;
    this.dataMode = "replay";
    this.state = createDefaultLayerState(this.dataMode);
    this.eonetEvents = [];
    this.selectedEonetId = null;
    this.activeLinks = [];
    this.activeCues = [];
    this.boresightTelemetry = null;

    this.bundle = null;
    this._satSpecs = [];
    this._satSpecMap = new Map();
    this._timeline = [];
    this._groundStations = [];
    this._cues = [];
    this._bundleEpochMs = DEFAULT_EPOCH_MS;
    this._nominalAltKm = 550;

    this._ownedEntities = new Map();
    this._staticStationIds = new Set();
    this._eonetIds = new Set();
    this._terminatorIds = new Set();
    this._dynamicIds = new Set();
    this._ricTriadIds = new Set();

    this._nightLayer = null;
    this._nightCanvas = null;
    this._nightVersion = 0;
    this._lastTerminatorSimT = -Infinity;

    this._gibsCloudsLayer = null;
    this._gibsLightsLayer = null;
    this._boresightActive = false;
  }

  attachCesium(viewer, Cesium) {
    if (this.viewer && this.viewer !== viewer) {
      this.clear();
    }
    this.viewer = viewer || null;
    this.Cesium = Cesium || null;
    this._lastTerminatorSimT = -Infinity;
    if (this.viewer && this.Cesium) {
      this._rebuildStationEntities();
      if (this.state.gibsLights) this._syncGibsLayer("gibsLights");
      if (this.dataMode === "live") {
        this._renderEonetEntities();
        if (this.state.gibsClouds) this._syncGibsLayer("gibsClouds");
      }
    }
  }

  _hasCesium() {
    return Boolean(this.viewer && this.Cesium && this.viewer.entities);
  }

  _hasImageryLayers() {
    return Boolean(this.viewer && this.Cesium && this.viewer.imageryLayers);
  }

  _removeEntityById(id) {
    const ent = this._ownedEntities.get(id);
    if (ent) {
      if (this.viewer?.entities?.remove) {
        try {
          this.viewer.entities.remove(ent);
        } catch {
          // Viewer may already be destroyed.
        }
      }
      this._ownedEntities.delete(id);
    }
    this._staticStationIds.delete(id);
    this._eonetIds.delete(id);
    this._terminatorIds.delete(id);
    this._dynamicIds.delete(id);
    this._ricTriadIds.delete(id);
  }

  _clearIdSet(idSet) {
    for (const id of [...idSet]) {
      this._removeEntityById(id);
    }
    idSet.clear();
  }

  _upsertEntity(id, config, bucketSet) {
    if (!this._hasCesium()) return null;
    this._removeEntityById(id);
    const entity = this.viewer.entities.add({ id, ...config });
    if (entity) {
      this._ownedEntities.set(id, entity);
      if (bucketSet) bucketSet.add(id);
    }
    return entity;
  }

  _removeImageryLayer(layerRef) {
    if (!layerRef || !this._hasImageryLayers()) return null;
    try {
      this.viewer.imageryLayers.remove(layerRef, true);
    } catch {
      // Viewer may already be destroyed.
    }
    return null;
  }

  _removeGibsLayer(key) {
    if (key === "gibsClouds" && this._gibsCloudsLayer) {
      this._gibsCloudsLayer = this._removeImageryLayer(this._gibsCloudsLayer);
    } else if (key === "gibsLights" && this._gibsLightsLayer) {
      this._gibsLightsLayer = this._removeImageryLayer(this._gibsLightsLayer);
    }
  }

  _syncGibsLayer(key) {
    if (key !== "gibsClouds" && key !== "gibsLights") return;
    const layerMeta = LAYER_REGISTRY[key];
    if ((layerMeta?.requiresLive && this.dataMode !== "live") || !this.state[key]) {
      this._removeGibsLayer(key);
      return;
    }
    if (!this._hasImageryLayers()) return;
    if (key === "gibsClouds" && this._gibsCloudsLayer) return;
    if (key === "gibsLights" && this._gibsLightsLayer) return;
    if (typeof this.Cesium.UrlTemplateImageryProvider !== "function") return;

    const gibsKey = key === "gibsLights" ? "blackMarble" : "irCloudsNight";
    const cfg = GIBS_WMTS_LAYERS[gibsKey];
    const url = buildGibsTileUrl(gibsKey);
    const tilingScheme =
      typeof this.Cesium.GeographicTilingScheme === "function"
        ? new this.Cesium.GeographicTilingScheme({
            numberOfLevelZeroTilesX: 2,
            numberOfLevelZeroTilesY: 1,
          })
        : undefined;

    const provider = new this.Cesium.UrlTemplateImageryProvider({
      url,
      tilingScheme,
      maximumLevel: cfg.maxLevel,
      alpha: cfg.alpha,
      credit: "NASA GIBS",
    });
    const layer = this.viewer.imageryLayers.addImageryProvider(provider);
    if (layer && typeof layer === "object") {
      layer.alpha = cfg.alpha;
    }
    if (key === "gibsLights") this._gibsLightsLayer = layer || null;
    else this._gibsCloudsLayer = layer || null;
  }

  _clearTerminator() {
    this._nightVersion += 1;
    this._clearIdSet(this._terminatorIds);
    this._nightLayer = this._removeImageryLayer(this._nightLayer);
    this._lastTerminatorSimT = -Infinity;
  }

  _clearEonetEntities() {
    this._clearIdSet(this._eonetIds);
  }

  _activeGroundStations() {
    const out = [];
    const seen = new Set();
    for (const gs of this._groundStations) {
      const sid = String(gs.station_id ?? gs.name ?? "GS");
      if (seen.has(sid)) continue;
      seen.add(sid);
      out.push({
        ...gs,
        station_id: sid,
        name: gs.name || sid,
        min_elevation_deg: Number.isFinite(Number(gs.min_elevation_deg))
          ? Number(gs.min_elevation_deg)
          : Number.isFinite(Number(gs.min_el_deg))
            ? Number(gs.min_el_deg)
            : 10,
        is_reference: Boolean(gs.is_reference),
      });
    }
    if (this.state.refStations) {
      for (const gs of REFERENCE_GROUND_STATIONS) {
        if (seen.has(gs.station_id)) continue;
        seen.add(gs.station_id);
        out.push({ ...gs, is_reference: true });
      }
    }
    return out;
  }

  _rebuildStationEntities() {
    this._clearIdSet(this._staticStationIds);
    if (!this._hasCesium() || !this.state.domes) return;
    const Cesium = this.Cesium;
    const stations = this._activeGroundStations();

    for (const gs of stations) {
      const lat = Number(gs.lat_deg);
      const lon = Number(gs.lon_deg);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const isRef = Boolean(gs.is_reference);
      const rKm = leoVisibilityRadiusKm(this._nominalAltKm, gs.min_elevation_deg);
      const rM = rKm * 1000;
      const domeHeightM = Math.min(rM * 0.55, MAX_DOME_HEIGHT_M);
      const ringHex = isRef ? "#38BDF8" : "#06B6D4";
      const safeId = gs.station_id.replace(/[^A-Za-z0-9_-]/g, "_");

      const ringPositions = Cesium.Cartesian3?.fromDegreesArrayHeights
        ? Cesium.Cartesian3.fromDegreesArrayHeights(
            circleDegreesArrayHeights(lat, lon, rKm, 1200, 64)
          )
        : circleDegreesArrayHeights(lat, lon, rKm, 1200, 64);

      this._upsertEntity(
        `${this._prefix}gs-ring-${safeId}`,
        {
          polyline: {
            positions: ringPositions,
            width: isRef ? 1.0 : 1.35,
            material: makeColor(Cesium, ringHex, isRef ? 0.44 : 0.68),
          },
        },
        this._staticStationIds
      );

      const surfacePos = Cesium.Cartesian3?.fromDegrees
        ? Cesium.Cartesian3.fromDegrees(lon, lat, 0)
        : { lon_deg: lon, lat_deg: lat, alt_m: 0 };

      const orientation =
        Cesium.Transforms?.headingPitchRollQuaternion && typeof Cesium.HeadingPitchRoll === "function"
          ? Cesium.Transforms.headingPitchRollQuaternion(
              surfacePos,
              new Cesium.HeadingPitchRoll(0, 0, 0)
            )
          : undefined;

      this._upsertEntity(
        `${this._prefix}gs-dome-${safeId}`,
        {
          position: surfacePos,
          orientation,
          ellipsoid: {
            radii: makeCartesian(Cesium, [rM, rM, domeHeightM]),
            maximumCone: Math.PI / 2,
            material: makeColor(Cesium, ringHex, isRef ? 0.028 : 0.044),
            outline: true,
            outlineColor: makeColor(Cesium, ringHex, isRef ? 0.12 : 0.2),
            slicePartitions: 18,
            stackPartitions: 6,
          },
        },
        this._staticStationIds
      );

      const beaconPos = Cesium.Cartesian3?.fromDegrees
        ? Cesium.Cartesian3.fromDegrees(lon, lat, 2200)
        : { lon_deg: lon, lat_deg: lat, alt_m: 2200 };

      const labelText = isRef ? `${gs.name} [PARTNER REF]` : gs.station_id;
      this._upsertEntity(
        `${this._prefix}gs-beacon-${safeId}`,
        {
          position: beaconPos,
          point: {
            pixelSize: isRef ? 5 : 6,
            color: makeColor(Cesium, isRef ? "#38BDF8" : "#FFFFFF", isRef ? 0.85 : 0.96),
            outlineColor: makeColor(Cesium, ringHex, 0.9),
            outlineWidth: 1.5,
          },
          label: {
            text: labelText,
            font: '600 10px "JetBrains Mono", ui-monospace, monospace',
            fillColor: makeColor(Cesium, isRef ? "#BAE6FD" : "#E4E4E7", 0.92),
            showBackground: true,
            backgroundColor: makeColor(Cesium, "#050507", 0.78),
            backgroundPadding: Cesium.Cartesian2 ? new Cesium.Cartesian2(5, 3) : undefined,
            pixelOffset: Cesium.Cartesian2 ? new Cesium.Cartesian2(10, -4) : undefined,
          },
        },
        this._staticStationIds
      );
    }
  }

  _renderEonetEntities() {
    this._clearEonetEntities();
    if (this.dataMode !== "live" || !this._hasCesium()) return;
    const Cesium = this.Cesium;

    for (const ev of this.eonetEvents) {
      const severe = isSevereEonetCategory(ev.category);
      const hex = severe ? "#EF4444" : "#F59E0B";
      const safeId = ev.id.replace(/[^A-Za-z0-9_-]/g, "_");
      const pos = Cesium.Cartesian3?.fromDegrees
        ? Cesium.Cartesian3.fromDegrees(ev.lon_deg, ev.lat_deg, 3000)
        : { lon_deg: ev.lon_deg, lat_deg: ev.lat_deg, alt_m: 3000 };

      this._upsertEntity(
        `${this._prefix}eonet-${safeId}`,
        {
          name: ev.title,
          description: `${ev.category || "Event"} · ${Number(ev.lat_deg).toFixed(1)}°, ${Number(ev.lon_deg).toFixed(1)}°`,
          position: pos,
          point: {
            pixelSize: severe ? 7 : 6,
            color: makeColor(Cesium, hex, 0.92),
            outlineColor: makeColor(Cesium, "#050507", 0.88),
            outlineWidth: 1.5,
          },
          label: {
            show: ev.id === this.selectedEonetId,
            text: sanitizeText(ev.title, 34),
            font: '500 9.5px "JetBrains Mono", ui-monospace, monospace',
            fillColor: makeColor(Cesium, hex, 0.92),
            showBackground: true,
            backgroundColor: makeColor(Cesium, "#050507", 0.78),
            backgroundPadding: Cesium.Cartesian2 ? new Cesium.Cartesian2(4, 2) : undefined,
            pixelOffset: Cesium.Cartesian2 ? new Cesium.Cartesian2(9, -3) : undefined,
          },
        },
        this._eonetIds
      );
    }
  }

  setLayerState(key, enabled) {
    if (!Object.prototype.hasOwnProperty.call(LAYER_REGISTRY, key)) return false;
    const cfg = LAYER_REGISTRY[key];
    if (cfg.requiresLive && this.dataMode !== "live") {
      this.state[key] = false;
      this._removeGibsLayer(key);
      return false;
    }

    const next = Boolean(enabled);
    this.state[key] = next;

    if (key === "terminator") {
      if (!next) this._clearTerminator();
      else this._lastTerminatorSimT = -Infinity;
    } else if (key === "domes" || key === "refStations") {
      if (key === "domes" && !next) {
        this._clearIdSet(this._staticStationIds);
        this._clearPrefixFromSet(this._dynamicIds, `${this._prefix}rf-`);
        this.activeLinks = [];
      } else {
        this._rebuildStationEntities();
      }
    } else if (key === "swaths" && !next) {
      this._clearPrefixFromSet(this._dynamicIds, `${this._prefix}swath-`);
    } else if (key === "isl" && !next) {
      this._clearPrefixFromSet(this._dynamicIds, `${this._prefix}isl-`);
      this.activeCues = [];
    } else if (key === "ricTriad" && !next) {
      this._clearIdSet(this._ricTriadIds);
    } else if (key === "boresight" && !next) {
      this.boresightTelemetry = null;
      this._boresightActive = false;
    } else if (key === "gibsClouds" || key === "gibsLights") {
      this._syncGibsLayer(key);
    }
    return this.state[key];
  }

  _clearPrefixFromSet(idSet, prefix) {
    for (const id of [...idSet]) {
      if (id.startsWith(prefix)) {
        this._removeEntityById(id);
      }
    }
  }

  setDataMode(mode) {
    const nextMode = mode === "live" ? "live" : "replay";
    this.dataMode = nextMode;
    if (nextMode !== "live") {
      if (LAYER_REGISTRY.gibsClouds.requiresLive) {
        this.state.gibsClouds = false;
        this._removeGibsLayer("gibsClouds");
      }
      if (LAYER_REGISTRY.gibsLights.requiresLive) {
        this.state.gibsLights = false;
        this._removeGibsLayer("gibsLights");
      }
      this.selectedEonetId = null;
      this._clearEonetEntities();
    } else {
      this._renderEonetEntities();
    }
    return this.dataMode;
  }

  selectEonet(eventId) {
    this.selectedEonetId = eventId || null;
    if (this.dataMode === "live" && this._hasCesium()) {
      for (const ev of this.eonetEvents) {
        const safeId = ev.id.replace(/[^A-Za-z0-9_-]/g, "_");
        const ent = this._ownedEntities.get(`${this._prefix}eonet-${safeId}`);
        if (ent && ent.label) {
          ent.label.show = ev.id === this.selectedEonetId;
        }
      }
      this.viewer?.scene?.requestRender?.();
    }
    return this.selectedEonetId;
  }

  setEonetEvents(events) {
    this.eonetEvents = sanitizeEonetEvents(events);
    if (this.dataMode === "live") {
      this._renderEonetEntities();
    } else {
      this._clearEonetEntities();
    }
    return this.eonetEvents;
  }

  setBundle(bundle) {
    this._clearIdSet(this._staticStationIds);
    this._clearIdSet(this._dynamicIds);
    this._clearIdSet(this._ricTriadIds);
    this.activeLinks = [];
    this.activeCues = [];
    this.boresightTelemetry = null;
    this._lastTerminatorSimT = -Infinity;

    this.bundle = bundle || null;
    this._satSpecs = Array.isArray(bundle?.sat_specs) ? bundle.sat_specs : [];
    this._satSpecMap = new Map();
    let altSum = 0;
    let altCount = 0;
    for (const spec of this._satSpecs) {
      if (!spec || !spec.sat_id) continue;
      this._satSpecMap.set(spec.sat_id, spec);
      const alt = Number(spec.alt_km);
      if (Number.isFinite(alt) && alt > 0) {
        altSum += alt;
        altCount += 1;
      }
    }
    this._nominalAltKm = altCount > 0 ? altSum / altCount : 550;
    this._timeline = Array.isArray(bundle?.timeline) ? bundle.timeline : [];
    this._groundStations = Array.isArray(bundle?.ground_stations)
      ? bundle.ground_stations
      : bundle?.ground_station
        ? [bundle.ground_station]
        : [];
    this._cues = Array.isArray(bundle?.cues) ? bundle.cues : [];
    this._bundleEpochMs = parseBundleEpochMs(bundle);

    if (this._hasCesium() && this.state.domes) {
      this._rebuildStationEntities();
    }
  }

  _getSatGeo(satId, tS, frameState, satStates) {
    if (satStates && satStates[satId]) return satStates[satId];
    if (frameState?.sats && frameState.sats[satId]) return frameState.sats[satId];
    if (frameState && frameState[satId] && Number.isFinite(Number(frameState[satId].lat_deg))) {
      return frameState[satId];
    }
    return interpolateSatAt(this._timeline, satId, tS);
  }

  _getSatCartesian(satId, tS, satGeo, satPositionFn) {
    if (typeof satPositionFn === "function") {
      const p = satPositionFn(satId, tS);
      if (p) {
        if (this.Cesium?.Cartesian3 && p instanceof this.Cesium.Cartesian3) return p;
        const arr = toVec3Array(p);
        if (arr) return makeCartesian(this.Cesium, arr);
      }
    }
    if (satGeo && Number.isFinite(Number(satGeo.lat_deg)) && Number.isFinite(Number(satGeo.lon_deg))) {
      const altM = Number(satGeo.alt_km ?? this._nominalAltKm) * 1000;
      if (this.Cesium?.Cartesian3?.fromDegrees) {
        return this.Cesium.Cartesian3.fromDegrees(
          Number(satGeo.lon_deg),
          Number(satGeo.lat_deg),
          altM
        );
      }
      return { lon_deg: Number(satGeo.lon_deg), lat_deg: Number(satGeo.lat_deg), alt_m: altM };
    }
    return null;
  }

  _updateTerminator(epochDate, simT) {
    if (!this.state.terminator) {
      this._clearTerminator();
      return;
    }
    if (
      Number.isFinite(this._lastTerminatorSimT) &&
      Math.abs(simT - this._lastTerminatorSimT) < TERMINATOR_THROTTLE_S
    ) {
      return;
    }
    this._lastTerminatorSimT = simT;

    const subsolar = subsolarPoint(epochDate);
    const ring = computeTerminatorRing(epochDate, 120);
    if (!this._hasCesium()) return;

    const Cesium = this.Cesium;
    const flatHeights = [];
    for (const [lon, lat] of ring) {
      flatHeights.push(lon, lat, 4000);
    }
    if (ring.length > 0) {
      flatHeights.push(ring[0][0], ring[0][1], 4000);
    }
    const positions = Cesium.Cartesian3?.fromDegreesArrayHeights
      ? Cesium.Cartesian3.fromDegreesArrayHeights(flatHeights)
      : flatHeights;

    this._upsertEntity(
      `${this._prefix}terminator-ring`,
      {
        polyline: {
          positions,
          width: 1.25,
          material: makeColor(Cesium, "#FFFFFF", 0.42),
        },
      },
      this._terminatorIds
    );

    if (typeof document !== "undefined" && this._hasImageryLayers()) {
      this._updateNightOverlayImagery(subsolar);
    }
  }

  _updateNightOverlayImagery(subsolar) {
    const canvas =
      this._nightCanvas ||
      (this._nightCanvas = Object.assign(document.createElement("canvas"), {
        width: NIGHT_CANVAS_W,
        height: NIGHT_CANVAS_H,
      }));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const img = ctx.createImageData(NIGHT_CANVAS_W, NIGHT_CANVAS_H);
    const data = img.data;
    const sLat = subsolar.lat_deg * DEG_TO_RAD;
    const sLon = subsolar.lon_deg * DEG_TO_RAD;
    const sUnit = [
      Math.cos(sLat) * Math.cos(sLon),
      Math.cos(sLat) * Math.sin(sLon),
      Math.sin(sLat),
    ];

    let idx = 0;
    for (let y = 0; y < NIGHT_CANVAS_H; y += 1) {
      const latRad = (90 - ((y + 0.5) / NIGHT_CANVAS_H) * 180) * DEG_TO_RAD;
      for (let x = 0; x < NIGHT_CANVAS_W; x += 1) {
        const lonRad = (-180 + ((x + 0.5) / NIGHT_CANVAS_W) * 360) * DEG_TO_RAD;
        const elevDeg = solarElevationDeg(latRad, lonRad, sUnit);
        const alpha = twilightNightAlpha(elevDeg, NIGHT_MAX_ALPHA);
        data[idx] = 2;
        data[idx + 1] = 4;
        data[idx + 2] = 10;
        data[idx + 3] = Math.round(alpha * 255);
        idx += 4;
      }
    }
    ctx.putImageData(img, 0, 0);

    const Cesium = this.Cesium;
    if (!Cesium.SingleTileImageryProvider) return;
    const version = ++this._nightVersion;
    const url = canvas.toDataURL("image/png");
    const rect = Cesium.Rectangle?.MAX_VALUE;

    const applyProvider = (provider) => {
      if (!provider || version !== this._nightVersion || !this.state.terminator || !this._hasImageryLayers()) {
        return;
      }
      const prev = this._nightLayer;
      this._nightLayer = this.viewer.imageryLayers.addImageryProvider(provider);
      if (prev) this._removeImageryLayer(prev);
    };

    if (typeof Cesium.SingleTileImageryProvider.fromUrl === "function") {
      Promise.resolve(Cesium.SingleTileImageryProvider.fromUrl(url, { rectangle: rect }))
        .then(applyProvider)
        .catch(() => {});
    } else if (typeof Cesium.SingleTileImageryProvider === "function") {
      try {
        const provider = new Cesium.SingleTileImageryProvider({
          url,
          rectangle: rect,
          tileWidth: NIGHT_CANVAS_W,
          tileHeight: NIGHT_CANVAS_H,
        });
        applyProvider(provider);
      } catch {
        // Provider construction unavailable in mock environment.
      }
    }
  }

  _updateRfLinks(simT, frame, frameState, satPositionFn, keepDynamicIds) {
    this.activeLinks = [];
    if (!this.state.domes) return;

    const stations = this._activeGroundStations();
    if (!stations.length) return;
    const drawLinks = this._hasCesium() && frame === "FIXED";
    const Cesium = this.Cesium;
    const prevDt = simT >= 1 ? Math.min(5, simT) : 0;

    for (const spec of this._satSpecs) {
      const satId = spec.sat_id;
      const satGeo = this._getSatGeo(satId, simT, frameState, null);
      if (!satGeo || !Number.isFinite(Number(satGeo.lat_deg)) || !Number.isFinite(Number(satGeo.lon_deg))) {
        continue;
      }
      const prevSatGeo = prevDt > 0 ? this._getSatGeo(satId, simT - prevDt, null, null) : null;
      const satPos = drawLinks ? this._getSatCartesian(satId, simT, satGeo, satPositionFn) : null;

      for (const gs of stations) {
        const link = linkGeometry(satGeo, gs, {
          prevSatGeo: prevSatGeo || undefined,
          dtS: prevDt > 0 ? prevDt : 1,
        });
        if (!link.in_view) continue;

        this.activeLinks.push({
          sat_id: satId,
          station_id: gs.station_id,
          is_reference: Boolean(gs.is_reference),
          slant_range_km: link.slant_range_km,
          elevation_deg: link.elevation_deg,
          doppler_khz: link.doppler_khz,
          downlink_mbps: link.downlink_mbps,
        });

        if (drawLinks && satPos) {
          const id = `${this._prefix}rf-${satId}-${gs.station_id}`.replace(/[^A-Za-z0-9_-]/g, "_");
          keepDynamicIds.add(id);
          const gsPos = Cesium.Cartesian3?.fromDegrees
            ? Cesium.Cartesian3.fromDegrees(Number(gs.lon_deg), Number(gs.lat_deg), 2200)
            : { lon_deg: Number(gs.lon_deg), lat_deg: Number(gs.lat_deg), alt_m: 2200 };
          const hex = gs.is_reference ? "#38BDF8" : "#06B6D4";
          this._upsertEntity(
            id,
            {
              polyline: {
                positions: [gsPos, satPos],
                width: gs.is_reference ? 1.4 : 1.8,
                material: makeDashMaterial(Cesium, hex, gs.is_reference ? 0.68 : 0.85, 10),
              },
            },
            this._dynamicIds
          );
        }
      }
    }
  }

  _updateSwaths(simT, frame, frameState, satPositionFn, keepDynamicIds) {
    if (!this.state.swaths || frame !== "FIXED" || !this._hasCesium()) return;
    const Cesium = this.Cesium;

    for (const spec of this._satSpecs) {
      const satId = spec.sat_id;
      const satGeo = this._getSatGeo(satId, simT, frameState, null);
      if (!satGeo || !Number.isFinite(Number(satGeo.lat_deg)) || !Number.isFinite(Number(satGeo.lon_deg))) {
        continue;
      }
      const altKm = Math.max(100, Number(satGeo.alt_km ?? spec.alt_km ?? this._nominalAltKm));
      const fovDeg = Number(spec.sensor_fov_deg) || 20;
      const rawRadiusKm = altKm * Math.tan((fovDeg * 0.5) * DEG_TO_RAD) * 0.55;
      const radiusKm = clamp(rawRadiusKm, MIN_SWATH_RADIUS_KM, MAX_SWATH_RADIUS_KM);
      const colors = swathColorForRole(spec.role);
      const safeId = satId.replace(/[^A-Za-z0-9_-]/g, "_");
      const lat = Number(satGeo.lat_deg);
      const lon = Number(satGeo.lon_deg);

      const fpId = `${this._prefix}swath-fp-${safeId}`;
      keepDynamicIds.add(fpId);
      const centerGround = Cesium.Cartesian3?.fromDegrees
        ? Cesium.Cartesian3.fromDegrees(lon, lat, 500)
        : { lon_deg: lon, lat_deg: lat, alt_m: 500 };
      this._upsertEntity(
        fpId,
        {
          position: centerGround,
          ellipse: {
            semiMajorAxis: radiusKm * 1000,
            semiMinorAxis: radiusKm * 1000,
            height: 500,
            material: makeColor(Cesium, colors.hex, colors.fillAlpha),
            outline: true,
            outlineColor: makeColor(Cesium, colors.hex, colors.edgeAlpha),
            outlineWidth: 1,
          },
        },
        this._dynamicIds
      );

      const satPos = this._getSatCartesian(satId, simT, satGeo, satPositionFn);
      if (!satPos) continue;
      for (let i = 0; i < 4; i += 1) {
        const az = (Math.PI / 4) + (i * Math.PI) / 2;
        const [cLon, cLat] = destinationPointDeg(lat, lon, az, radiusKm);
        const cornerPos = Cesium.Cartesian3?.fromDegrees
          ? Cesium.Cartesian3.fromDegrees(cLon, cLat, 500)
          : { lon_deg: cLon, lat_deg: cLat, alt_m: 500 };
        const edgeId = `${this._prefix}swath-edge-${safeId}-${i}`;
        keepDynamicIds.add(edgeId);
        this._upsertEntity(
          edgeId,
          {
            polyline: {
              positions: [satPos, cornerPos],
              width: 1.0,
              material: makeColor(Cesium, colors.hex, colors.edgeAlpha * 0.72),
            },
          },
          this._dynamicIds
        );
      }
    }
  }

  _updateIsl(simT, frameState, satPositionFn, keepDynamicIds) {
    this.activeCues = [];
    if (!this.state.isl) return;

    const alpha = 0.45 + 0.45 * Math.abs(Math.sin(simT * 0.15));
    const Cesium = this.Cesium;

    for (const cue of this._cues) {
      const cueT = Number(cue?.t_s);
      if (!Number.isFinite(cueT)) continue;
      if (simT < cueT - CUE_LEAD_S || simT > cueT + CUE_TRAIL_S) continue;

      const targetIds = Array.isArray(cue.target_sat_ids) ? cue.target_sat_ids : [];
      this.activeCues.push({
        cue_id: cue.cue_id ?? null,
        source_sat_id: cue.source_sat_id ?? null,
        target_sat_ids: [...targetIds],
        t_s: cueT,
        wire_size_bytes: cue.wire_size_bytes ?? null,
        event_id: cue.event_id ?? null,
        clear_sky_prob: cue.clear_sky_prob ?? null,
      });

      if (!this._hasCesium() || !cue.source_sat_id || !targetIds.length) continue;
      const srcGeo = this._getSatGeo(cue.source_sat_id, simT, frameState, null);
      const srcPos = this._getSatCartesian(cue.source_sat_id, simT, srcGeo, satPositionFn);
      if (!srcPos) continue;

      for (const dstId of targetIds) {
        const dstGeo = this._getSatGeo(dstId, simT, frameState, null);
        const dstPos = this._getSatCartesian(dstId, simT, dstGeo, satPositionFn);
        if (!dstPos) continue;
        const beamId = `${this._prefix}isl-${cue.cue_id ?? cueT}-${dstId}`.replace(
          /[^A-Za-z0-9_-]/g,
          "_"
        );
        keepDynamicIds.add(beamId);
        this._upsertEntity(
          beamId,
          {
            polyline: {
              positions: [srcPos, dstPos],
              width: 2.3,
              material: makeColor(Cesium, "#06B6D4", alpha),
            },
          },
          this._dynamicIds
        );
      }
    }
  }

  _updateRicTriad(simT, frame, targetSatId, ricBasisFn) {
    if (!this.state.ricTriad || frame !== "RIC" || !targetSatId || typeof ricBasisFn !== "function") {
      this._clearIdSet(this._ricTriadIds);
      return;
    }
    const basis = ricBasisFn(targetSatId, simT);
    const origin = toVec3Array(basis?.p);
    const rHat = toVec3Array(basis?.rHat);
    const iHat = toVec3Array(basis?.iHat);
    const cHat = toVec3Array(basis?.cHat);
    if (!origin || !rHat || !iHat || !cHat || !this._hasCesium()) {
      this._clearIdSet(this._ricTriadIds);
      return;
    }

    const Cesium = this.Cesium;
    const axes = [
      { key: "R", label: "+R", hat: rHat, hex: "#EF4444" },
      { key: "I", label: "+I", hat: iHat, hex: "#06B6D4" },
      { key: "C", label: "+C", hat: cHat, hex: "#F59E0B" },
    ];
    const start = makeCartesian(Cesium, origin);
    for (const axis of axes) {
      const tipVec = [
        origin[0] + axis.hat[0] * RIC_AXIS_LENGTH_M,
        origin[1] + axis.hat[1] * RIC_AXIS_LENGTH_M,
        origin[2] + axis.hat[2] * RIC_AXIS_LENGTH_M,
      ];
      const tip = makeCartesian(Cesium, tipVec);
      this._upsertEntity(
        `${this._prefix}ric-axis-${axis.key}`,
        {
          polyline: {
            positions: [start, tip],
            width: 2.2,
            material: makeColor(Cesium, axis.hex, 0.94),
          },
        },
        this._ricTriadIds
      );
      this._upsertEntity(
        `${this._prefix}ric-label-${axis.key}`,
        {
          position: tip,
          label: {
            text: axis.label,
            font: '700 11px "JetBrains Mono", ui-monospace, monospace',
            fillColor: makeColor(Cesium, axis.hex, 0.98),
            showBackground: true,
            backgroundColor: makeColor(Cesium, "#050507", 0.78),
            backgroundPadding: Cesium.Cartesian2 ? new Cesium.Cartesian2(4, 2) : undefined,
          },
        },
        this._ricTriadIds
      );
    }
  }

  _updateBoresight(simT, epochDate, frame, targetSatId, frameState, cloudFractionFn) {
    if (!this.state.boresight || frame !== "FIXED") {
      this.boresightTelemetry = null;
      this._boresightActive = false;
      return;
    }

    let chosenId = targetSatId;
    if (!chosenId || (!this._satSpecMap.has(chosenId) && !this._getSatGeo(chosenId, simT, frameState, null))) {
      const optical = this._satSpecs.find((s) => String(s?.role || "").toUpperCase().includes("OPTICAL"));
      chosenId = optical?.sat_id || this._satSpecs[0]?.sat_id || null;
    }
    if (!chosenId) {
      this.boresightTelemetry = null;
      this._boresightActive = false;
      return;
    }

    const satGeo = this._getSatGeo(chosenId, simT, frameState, null);
    if (!satGeo || !Number.isFinite(Number(satGeo.lat_deg)) || !Number.isFinite(Number(satGeo.lon_deg))) {
      this.boresightTelemetry = null;
      this._boresightActive = false;
      return;
    }

    const spec = this._satSpecMap.get(chosenId);
    const altKm = Math.max(0, Number(satGeo.alt_km ?? spec?.alt_km ?? this._nominalAltKm));
    const latDeg = Number(satGeo.lat_deg);
    const lonDeg = Number(satGeo.lon_deg);
    const offNadirDeg = Number.isFinite(Number(satGeo.off_nadir_deg)) ? Number(satGeo.off_nadir_deg) : 0;

    let cloudFrac = null;
    if (typeof cloudFractionFn === "function") {
      const raw = Number(cloudFractionFn(latDeg, lonDeg, simT));
      if (Number.isFinite(raw)) cloudFrac = clamp(raw, 0, 1);
    } else if (Number.isFinite(Number(satGeo.cloud_frac))) {
      cloudFrac = clamp(Number(satGeo.cloud_frac), 0, 1);
    } else if (Number.isFinite(Number(satGeo.cloud_fraction))) {
      cloudFrac = clamp(Number(satGeo.cloud_fraction), 0, 1);
    }
    const clearSky =
      typeof satGeo.clear_sky === "boolean"
        ? satGeo.clear_sky
        : cloudFrac === null
          ? null
          : cloudFrac < 0.35;

    const ecefM = geodeticToEcefM(latDeg, lonDeg, altKm);
    const gmst = gmstFromDate(epochDate);
    const cosG = Math.cos(gmst);
    const sinG = Math.sin(gmst);
    const rEciM = [cosG * ecefM[0] - sinG * ecefM[1], sinG * ecefM[0] + cosG * ecefM[1], ecefM[2]];
    const subsolar = subsolarPoint(epochDate);
    const shadow = earthShadowFactor(rEciM, subsolar.sun_eci);
    const solarW = estSolarInputW(satGeo, shadow, spec?.max_solar_w ?? 180);
    const shutterFlash = Boolean(
      satGeo.mode === "IMAGING" ||
        satGeo.mode === "CAPTURING" ||
        this.activeCues.some(
          (c) => Array.isArray(c.target_sat_ids) && c.target_sat_ids.includes(chosenId) && Math.abs(simT - c.t_s) < 6
        )
    );

    this.boresightTelemetry = {
      sat_id: chosenId,
      alt_km: Number(altKm.toFixed(2)),
      lat_deg: Number(latDeg.toFixed(4)),
      lon_deg: Number(lonDeg.toFixed(4)),
      off_nadir_deg: Number(offNadirDeg.toFixed(2)),
      gsd_m: estOpticalGsdM(altKm),
      cloud_frac: cloudFrac,
      clear_sky: clearSky,
      shadow_state: shadow.state,
      solar_w: solarW,
      shutter_flash: shutterFlash,
    };

    if (this._hasCesium() && this.viewer.camera && typeof this.viewer.camera.setView === "function") {
      const nextGeo = this._getSatGeo(chosenId, simT + 5, null, null);
      const heading =
        nextGeo && Number.isFinite(Number(nextGeo.lat_deg))
          ? bearingRad(latDeg, lonDeg, Number(nextGeo.lat_deg), Number(nextGeo.lon_deg))
          : 0;
      const pitchDeg = -90 + Math.min(55, Math.abs(offNadirDeg));
      const destination = this.Cesium.Cartesian3?.fromDegrees
        ? this.Cesium.Cartesian3.fromDegrees(lonDeg, latDeg, altKm * 1000)
        : { lon_deg: lonDeg, lat_deg: latDeg, alt_m: altKm * 1000 };
      this.viewer.camera.setView({
        destination,
        orientation: {
          heading,
          pitch: pitchDeg * DEG_TO_RAD,
          roll: 0,
        },
      });
      this._boresightActive = true;
    }
  }

  updateCesium(
    t_s,
    {
      frame = "FIXED",
      targetSatId = null,
      satPositionFn = null,
      ricBasisFn = null,
      frameState = null,
      cloudFractionFn = null,
    } = {}
  ) {
    const simT = Number.isFinite(Number(t_s)) ? Number(t_s) : 0;
    const epochDate = new Date(this._bundleEpochMs + simT * 1000);
    const keepDynamicIds = new Set();

    this._updateTerminator(epochDate, simT);
    if (this.state.gibsLights && !this._gibsLightsLayer) this._syncGibsLayer("gibsLights");
    if (this.dataMode === "live" && this.state.gibsClouds && !this._gibsCloudsLayer) {
      this._syncGibsLayer("gibsClouds");
    }

    this._updateRfLinks(simT, frame, frameState, satPositionFn, keepDynamicIds);
    this._updateSwaths(simT, frame, frameState, satPositionFn, keepDynamicIds);
    this._updateIsl(simT, frameState, satPositionFn, keepDynamicIds);
    this._updateRicTriad(simT, frame, targetSatId, ricBasisFn);

    for (const id of [...this._dynamicIds]) {
      if (!keepDynamicIds.has(id)) {
        this._removeEntityById(id);
      }
    }

    this._updateBoresight(simT, epochDate, frame, targetSatId, frameState, cloudFractionFn);
  }

  render2D(ctx, { project, w, h, t_s = 0, frame = "FIXED", frameState = null, satStates = null } = {}) {
    if (!ctx || typeof project !== "function" || frame === "RIC") return;
    const simT = Number.isFinite(Number(t_s)) ? Number(t_s) : 0;
    const epochDate = new Date(this._bundleEpochMs + simT * 1000);

    if (this.state.terminator) {
      const subsolar = subsolarPoint(epochDate);
      const sLat = subsolar.lat_deg * DEG_TO_RAD;
      const sLon = subsolar.lon_deg * DEG_TO_RAD;
      const sUnit = [
        Math.cos(sLat) * Math.cos(sLon),
        Math.cos(sLat) * Math.sin(sLon),
        Math.sin(sLat),
      ];

      // Non-overlapping grid quads avoid seam stacking across projections.
      const cols = 36;
      const rows = 18;
      const dLon = 360 / cols;
      const dLat = 180 / rows;
      for (let r = 0; r < rows; r += 1) {
        const latTop = 90 - r * dLat;
        const latBot = latTop - dLat;
        const latMid = (latTop + latBot) * 0.5 * DEG_TO_RAD;
        for (let c = 0; c < cols; c += 1) {
          const lonL = -180 + c * dLon;
          const lonR = lonL + dLon;
          const lonMid = (lonL + lonR) * 0.5 * DEG_TO_RAD;
          const elev = solarElevationDeg(latMid, lonMid, sUnit);
          const alpha = twilightNightAlpha(elev, 0.34);
          if (alpha < 0.01) continue;
          const p0 = project(lonL, latTop, w, h);
          const p1 = project(lonR, latTop, w, h);
          const p2 = project(lonR, latBot, w, h);
          const p3 = project(lonL, latBot, w, h);
          if (!p0?.visible || !p1?.visible || !p2?.visible || !p3?.visible) continue;
          if (Math.abs(p1.x - p0.x) > w * 0.4 || Math.abs(p2.x - p3.x) > w * 0.4) continue;
          ctx.fillStyle = `rgba(2, 4, 10, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.lineTo(p3.x, p3.y);
          ctx.closePath();
          ctx.fill();
        }
      }

      const ring = computeTerminatorRing(epochDate, 96);
      ctx.save();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.42)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      let pen = false;
      let prevX = 0;
      for (let i = 0; i <= ring.length; i += 1) {
        const [lon, lat] = ring[i % ring.length];
        const p = project(lon, lat, w, h);
        if (p?.visible) {
          if (!pen || Math.abs(p.x - prevX) > w * 0.4) {
            ctx.moveTo(p.x, p.y);
            pen = true;
          } else {
            ctx.lineTo(p.x, p.y);
          }
          prevX = p.x;
        } else {
          pen = false;
        }
      }
      ctx.stroke();
      ctx.restore();
    }

    if (this.state.domes) {
      const stations = this._activeGroundStations();
      for (const gs of stations) {
        const rKm = leoVisibilityRadiusKm(this._nominalAltKm, gs.min_elevation_deg);
        const isRef = Boolean(gs.is_reference);
        ctx.save();
        ctx.strokeStyle = isRef ? "rgba(56, 189, 248, 0.42)" : "rgba(6, 182, 212, 0.62)";
        ctx.fillStyle = isRef ? "rgba(56, 189, 248, 0.03)" : "rgba(6, 182, 212, 0.04)";
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = isRef ? 0.95 : 1.15;
        ctx.beginPath();
        let pen = false;
        let prevX = 0;
        for (let az = 0; az <= 360; az += 10) {
          const [lon, lat] = destinationPointDeg(gs.lat_deg, gs.lon_deg, az * DEG_TO_RAD, rKm);
          const p = project(lon, lat, w, h);
          if (p?.visible) {
            if (!pen || Math.abs(p.x - prevX) > w * 0.4) {
              ctx.moveTo(p.x, p.y);
              pen = true;
            } else {
              ctx.lineTo(p.x, p.y);
            }
            prevX = p.x;
          } else {
            pen = false;
          }
        }
        ctx.stroke();
        ctx.restore();

        const gp = project(gs.lon_deg, gs.lat_deg, w, h);
        if (gp?.visible) {
          ctx.save();
          ctx.translate(gp.x, gp.y);
          ctx.rotate(Math.PI / 4);
          ctx.fillStyle = isRef ? "#38BDF8" : "#FFFFFF";
          ctx.fillRect(-3, -3, 6, 6);
          ctx.restore();
          ctx.font = '600 9px "JetBrains Mono", ui-monospace, monospace';
          ctx.fillStyle = isRef ? "#BAE6FD" : "#E4E4E7";
          ctx.fillText(isRef ? `${gs.name} [PARTNER REF]` : gs.station_id, gp.x + 8, gp.y + 10);
        }
      }

      this.activeLinks = [];
      for (const spec of this._satSpecs) {
        const satGeo = this._getSatGeo(spec.sat_id, simT, frameState, satStates);
        if (!satGeo || !Number.isFinite(Number(satGeo.lat_deg)) || !Number.isFinite(Number(satGeo.lon_deg))) {
          continue;
        }
        const sp = project(Number(satGeo.lon_deg), Number(satGeo.lat_deg), w, h);
        for (const gs of stations) {
          const link = linkGeometry(satGeo, gs);
          if (!link.in_view) continue;
          this.activeLinks.push({
            sat_id: spec.sat_id,
            station_id: gs.station_id,
            is_reference: Boolean(gs.is_reference),
            slant_range_km: link.slant_range_km,
            elevation_deg: link.elevation_deg,
            doppler_khz: link.doppler_khz,
            downlink_mbps: link.downlink_mbps,
          });
          const gp = project(Number(gs.lon_deg), Number(gs.lat_deg), w, h);
          if (sp?.visible && gp?.visible && Math.abs(sp.x - gp.x) <= w * 0.5) {
            ctx.save();
            ctx.strokeStyle = gs.is_reference ? "rgba(56, 189, 248, 0.68)" : "rgba(6, 182, 212, 0.85)";
            ctx.setLineDash([4, 3]);
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(gp.x, gp.y);
            ctx.lineTo(sp.x, sp.y);
            ctx.stroke();
            ctx.restore();
          }
        }
      }
    }

    if (this.state.isl) {
      const alpha = 0.45 + 0.45 * Math.abs(Math.sin(simT * 0.15));
      this.activeCues = [];
      for (const cue of this._cues) {
        const cueT = Number(cue?.t_s);
        if (!Number.isFinite(cueT) || simT < cueT - CUE_LEAD_S || simT > cueT + CUE_TRAIL_S) continue;
        const targetIds = Array.isArray(cue.target_sat_ids) ? cue.target_sat_ids : [];
        this.activeCues.push({
          cue_id: cue.cue_id ?? null,
          source_sat_id: cue.source_sat_id ?? null,
          target_sat_ids: [...targetIds],
          t_s: cueT,
          wire_size_bytes: cue.wire_size_bytes ?? null,
          event_id: cue.event_id ?? null,
          clear_sky_prob: cue.clear_sky_prob ?? null,
        });
        const srcGeo = cue.source_sat_id
          ? this._getSatGeo(cue.source_sat_id, simT, frameState, satStates)
          : null;
        if (!srcGeo) continue;
        const sp = project(Number(srcGeo.lon_deg), Number(srcGeo.lat_deg), w, h);
        if (!sp?.visible) continue;
        for (const dstId of targetIds) {
          const dstGeo = this._getSatGeo(dstId, simT, frameState, satStates);
          if (!dstGeo) continue;
          const dp = project(Number(dstGeo.lon_deg), Number(dstGeo.lat_deg), w, h);
          if (!dp?.visible || Math.abs(sp.x - dp.x) > w * 0.5) continue;
          ctx.save();
          ctx.strokeStyle = `rgba(6, 182, 212, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(dp.x, dp.y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    if (this.dataMode === "live" && this.eonetEvents.length) {
      for (const ev of this.eonetEvents) {
        const ep = project(ev.lon_deg, ev.lat_deg, w, h);
        if (!ep?.visible) continue;
        const severe = isSevereEonetCategory(ev.category);
        const rgb = severe ? "239, 68, 68" : "245, 158, 11";
        ctx.save();
        ctx.fillStyle = `rgba(${rgb}, 0.92)`;
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, severe ? 3.2 : 2.8, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(${rgb}, 0.45)`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(ep.x, ep.y, 6, 0, Math.PI * 2);
        ctx.stroke();
        if (ev.id === this.selectedEonetId) {
          ctx.font = '500 8.5px "JetBrains Mono", ui-monospace, monospace';
          ctx.fillStyle = `rgba(${rgb}, 0.9)`;
          ctx.fillText(sanitizeText(ev.title, 26), ep.x + 8, ep.y + 3);
        }
        ctx.restore();
      }
    }
  }

  getOverlaySummary() {
    return {
      activeLinks: this.activeLinks,
      activeCues: this.activeCues,
      boresightTelemetry: this.boresightTelemetry,
      eonetCount: this.eonetEvents.length,
    };
  }

  clear() {
    this._nightVersion += 1;
    for (const id of [...this._ownedEntities.keys()]) {
      this._removeEntityById(id);
    }
    if (this.viewer?.entities?.values && this.viewer.entities.remove) {
      const orphans = [];
      for (const ent of this.viewer.entities.values) {
        if (ent && String(ent.id || "").startsWith(this._prefix)) {
          orphans.push(ent);
        }
      }
      for (const ent of orphans) {
        try {
          this.viewer.entities.remove(ent);
        } catch {
          // Viewer may already be destroyed.
        }
      }
    }
    this._staticStationIds.clear();
    this._eonetIds.clear();
    this._terminatorIds.clear();
    this._dynamicIds.clear();
    this._ricTriadIds.clear();

    this._nightLayer = this._removeImageryLayer(this._nightLayer);
    this._gibsCloudsLayer = this._removeImageryLayer(this._gibsCloudsLayer);
    this._gibsLightsLayer = this._removeImageryLayer(this._gibsLightsLayer);

    this._lastTerminatorSimT = -Infinity;
    this.activeLinks = [];
    this.activeCues = [];
    this.boresightTelemetry = null;
    this._boresightActive = false;
  }
}
