import { MU_EARTH_M3_S2, findClosestApproach } from "./astro.js";

const ALPHA5_MAP = {
  A: 10, B: 11, C: 12, D: 13, E: 14, F: 15, G: 16, H: 17,
  J: 18, K: 19, L: 20, M: 21, N: 22, P: 23, Q: 24, R: 25,
  S: 26, T: 27, U: 28, V: 29, W: 30, X: 31, Y: 32, Z: 33,
};

function assertFiniteNumber(value, label) {
  const n = Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`${label} must be a finite number`);
  }
  return n;
}

function assertFiniteVec3(vec, label) {
  if (!Array.isArray(vec) || vec.length !== 3) {
    throw new Error(`${label} must be a 3-element array`);
  }
  return [
    assertFiniteNumber(vec[0], `${label}[0]`),
    assertFiniteNumber(vec[1], `${label}[1]`),
    assertFiniteNumber(vec[2], `${label}[2]`),
  ];
}

function assertFiniteMat3(mat, label) {
  if (!Array.isArray(mat) || mat.length !== 3) {
    throw new Error(`${label} must be a 3x3 array`);
  }
  return mat.map((row, i) => assertFiniteVec3(row, `${label}[${i}]`));
}

function normalizeIsoUtc(raw, label) {
  if (!raw || typeof raw !== "string") {
    throw new Error(`Missing ${label}`);
  }
  const s = raw.trim();
  const normalized = /Z$|[+-]\d{2}:\d{2}$/i.test(s) ? s : `${s}Z`;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    throw new Error(`Invalid ${label} timestamp: "${raw}"`);
  }
  return new Date(ms).toISOString();
}

function lengthScaleToMeters(unitRaw, defaultUnit) {
  const u = (unitRaw || defaultUnit).toLowerCase().trim();
  if (u === "km") return 1000;
  if (u === "m") return 1;
  if (u === "cm") return 0.01;
  throw new Error(`Unsupported length unit: "${unitRaw}"`);
}

function velScaleToMs(unitRaw, defaultUnit) {
  const u = (unitRaw || defaultUnit).toLowerCase().replace(/\s+/g, "");
  if (u === "km/s" || u === "km*s**-1") return 1000;
  if (u === "m/s" || u === "m*s**-1") return 1;
  throw new Error(`Unsupported velocity unit: "${unitRaw}"`);
}

function covScaleToM2(unitRaw, defaultUnit) {
  const u = (unitRaw || defaultUnit).toLowerCase().replace(/\s+/g, "");
  if (u === "m**2" || u === "m2" || u === "m^2") return 1;
  if (u === "km**2" || u === "km2" || u === "km^2") return 1e6;
  throw new Error(`Unsupported covariance unit: "${unitRaw}"`);
}

function symmetricEigenvalues3(mat) {
  const a = [
    [mat[0][0], 0.5 * (mat[0][1] + mat[1][0]), 0.5 * (mat[0][2] + mat[2][0])],
    [0.5 * (mat[0][1] + mat[1][0]), mat[1][1], 0.5 * (mat[1][2] + mat[2][1])],
    [0.5 * (mat[0][2] + mat[2][0]), 0.5 * (mat[1][2] + mat[2][1]), mat[2][2]],
  ];
  for (let iter = 0; iter < 40; iter += 1) {
    let p = 0;
    let q = 1;
    let maxOff = Math.abs(a[0][1]);
    if (Math.abs(a[0][2]) > maxOff) {
      p = 0;
      q = 2;
      maxOff = Math.abs(a[0][2]);
    }
    if (Math.abs(a[1][2]) > maxOff) {
      p = 1;
      q = 2;
      maxOff = Math.abs(a[1][2]);
    }
    if (maxOff < 1e-12) break;
    const app = a[p][p];
    const aqq = a[q][q];
    const apq = a[p][q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;
    a[p][p] = app - t * apq;
    a[q][q] = aqq + t * apq;
    a[p][q] = 0;
    a[q][p] = 0;
    for (let r = 0; r < 3; r += 1) {
      if (r === p || r === q) continue;
      const arp = a[r][p];
      const arq = a[r][q];
      a[r][p] = c * arp - s * arq;
      a[p][r] = a[r][p];
      a[r][q] = s * arp + c * arq;
      a[q][r] = a[r][q];
    }
  }
  return [a[0][0], a[1][1], a[2][2]].sort((x, y) => x - y);
}

function finalizeObjectState(raw, label) {
  const name = String(raw.OBJECT_NAME || raw.name || label).trim();
  const id = String(raw.OBJECT_DESIGNATOR || raw.id || name).trim();
  const x = assertFiniteNumber(raw.X, `${label}.X`);
  const y = assertFiniteNumber(raw.Y, `${label}.Y`);
  const z = assertFiniteNumber(raw.Z, `${label}.Z`);
  const vx = assertFiniteNumber(raw.X_DOT, `${label}.X_DOT`);
  const vy = assertFiniteNumber(raw.Y_DOT, `${label}.Y_DOT`);
  const vz = assertFiniteNumber(raw.Z_DOT, `${label}.Z_DOT`);

  const crR = raw.CR_R !== undefined ? assertFiniteNumber(raw.CR_R, `${label}.CR_R`) : 1600;
  const ctT = raw.CT_T !== undefined ? assertFiniteNumber(raw.CT_T, `${label}.CT_T`) : 48400;
  const cnN = raw.CN_N !== undefined ? assertFiniteNumber(raw.CN_N, `${label}.CN_N`) : 3600;
  const hasCtR = raw.CT_R !== undefined;
  const hasCnR = raw.CN_R !== undefined;
  const hasCnT = raw.CN_T !== undefined;
  const ctR = hasCtR ? assertFiniteNumber(raw.CT_R, `${label}.CT_R`) : 0;
  const cnR = hasCnR ? assertFiniteNumber(raw.CN_R, `${label}.CN_R`) : 0;
  const cnT = hasCnT ? assertFiniteNumber(raw.CN_T, `${label}.CN_T`) : 0;

  return {
    name,
    id,
    catalog_name: String(raw.CATALOG_NAME || "SATCAT").trim(),
    r_eci_m: [x, y, z],
    v_eci_ms: [vx, vy, vz],
    cov_rtn_m2: [
      [crR, ctR, cnR],
      [ctR, ctT, cnT],
      [cnR, cnT, cnN],
    ],
    cov_method: String(raw.COVARIANCE_METHOD || "CALCULATED").trim(),
    maneuverable: String(raw.MANEUVERABLE || "UNKNOWN").trim().toUpperCase(),
    bstar: raw.BSTAR !== undefined ? assertFiniteNumber(raw.BSTAR, `${label}.BSTAR`) : 0,
    cd_a_m: raw.CD_AREA_OVER_MASS !== undefined ? assertFiniteNumber(raw.CD_AREA_OVER_MASS, `${label}.CD_AREA_OVER_MASS`) : 0.02,
    cov_missing_off_diag: !(hasCtR && hasCnR && hasCnT),
  };
}

function buildEncounterFromCdm(meta, rawObj1, rawObj2, sourceFormat, filename) {
  const obj1 = finalizeObjectState(rawObj1, "OBJECT1");
  const obj2 = finalizeObjectState(rawObj2, "OBJECT2");
  const dx = obj2.r_eci_m[0] - obj1.r_eci_m[0];
  const dy = obj2.r_eci_m[1] - obj1.r_eci_m[1];
  const dz = obj2.r_eci_m[2] - obj1.r_eci_m[2];
  const geomMiss = Math.hypot(dx, dy, dz);
  const missDistanceM =
    meta.MISS_DISTANCE !== undefined
      ? assertFiniteNumber(meta.MISS_DISTANCE, "MISS_DISTANCE")
      : geomMiss;

  const tcaUtc = normalizeIsoUtc(meta.TCA, "TCA");
  const creationUtc = meta.CREATION_DATE
    ? normalizeIsoUtc(meta.CREATION_DATE, "CREATION_DATE")
    : tcaUtc;

  const encounter = {
    kind: "encounter",
    source_format: sourceFormat,
    data_origin: "USER_FILE",
    filename: filename || "",
    title: `${obj1.name} vs ${obj2.name}`,
    tca_utc: tcaUtc,
    creation_utc: creationUtc,
    miss_distance_m: missDistanceM,
    hbr_m: meta.HBR !== undefined ? assertFiniteNumber(meta.HBR, "HBR") : 20.0,
    obj1,
    obj2,
    consistency: null,
  };
  encounter.consistency = computeConsistencyScore(encounter);
  return encounter;
}

function parseKvnFieldLine(line) {
  const eqIdx = line.indexOf("=");
  if (eqIdx === -1) return null;
  const key = line.slice(0, eqIdx).trim().toUpperCase();
  const rhsRaw = line.slice(eqIdx + 1).trim();
  const unitMatch = rhsRaw.match(/\[([^\]]+)\]\s*$/);
  const unit = unitMatch ? unitMatch[1].trim() : null;
  const value = unitMatch ? rhsRaw.slice(0, unitMatch.index).trim() : rhsRaw;
  return { key, value, unit };
}

function parseCdmKvn(text, filename) {
  const lines = text.split(/\r?\n/);
  const meta = {};
  const objSections = { OBJECT1: {}, OBJECT2: {} };
  let activeObj = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || /^COMMENT\b/i.test(line)) continue;
    const kv = parseKvnFieldLine(line);
    if (!kv) continue;
    const { key, value, unit } = kv;

    if (key === "OBJECT") {
      const upper = value.toUpperCase();
      activeObj = upper === "OBJECT1" || upper === "OBJECT2" ? upper : null;
      continue;
    }

    const target = activeObj ? objSections[activeObj] : meta;
    if (key === "X" || key === "Y" || key === "Z") {
      target[key] = assertFiniteNumber(value, `${activeObj || "CDM"}.${key}`) * lengthScaleToMeters(unit, "km");
    } else if (key === "X_DOT" || key === "Y_DOT" || key === "Z_DOT") {
      target[key] = assertFiniteNumber(value, `${activeObj || "CDM"}.${key}`) * velScaleToMs(unit, "km/s");
    } else if (["CR_R", "CT_R", "CT_T", "CN_R", "CN_T", "CN_N"].includes(key)) {
      target[key] = assertFiniteNumber(value, `${activeObj || "CDM"}.${key}`) * covScaleToM2(unit, "m**2");
    } else if (key === "MISS_DISTANCE") {
      meta.MISS_DISTANCE = assertFiniteNumber(value, "MISS_DISTANCE") * lengthScaleToMeters(unit, "m");
    } else if (key === "CD_AREA_OVER_MASS" || key === "BSTAR" || key === "HBR") {
      target[key] = assertFiniteNumber(value, `${activeObj || "CDM"}.${key}`);
    } else {
      target[key] = value;
    }
  }

  return buildEncounterFromCdm(meta, objSections.OBJECT1, objSections.OBJECT2, "CCSDS_CDM_KVN", filename);
}

function stripXmlComments(xml) {
  return xml.replace(/<!--[\s\S]*?-->/g, "").replace(/<\?[\s\S]*?\?>/g, "");
}

function decodeXmlEntities(s) {
  return s
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function extractXmlTag(xml, tagName) {
  const re = new RegExp(`<(?:[\\w.-]+:)?${tagName}(\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${tagName}\\s*>`, "i");
  const m = xml.match(re);
  if (!m) return null;
  const attrs = m[1] || "";
  const unitMatch = attrs.match(/\bunits\s*=\s*["']([^"']+)["']/i);
  return {
    text: decodeXmlEntities(m[2].trim()),
    unit: unitMatch ? unitMatch[1].trim() : null,
  };
}

function extractXmlSegmentsRegex(xmlText) {
  const cleaned = stripXmlComments(xmlText);
  const segRe = /<(?:[\w.-]+:)?segment(?:\s[^>]*)?>([\s\S]*?)<\/(?:[\w.-]+:)?segment\s*>/gi;
  const segments = [];
  let m;
  while ((m = segRe.exec(cleaned)) !== null) {
    segments.push(m[1]);
  }
  const readObj = (segXml) => {
    const out = {};
    for (const key of ["OBJECT", "OBJECT_NAME", "OBJECT_DESIGNATOR", "CATALOG_NAME", "COVARIANCE_METHOD", "MANEUVERABLE"]) {
      const f = extractXmlTag(segXml, key);
      if (f) out[key] = f.text;
    }
    for (const key of ["X", "Y", "Z"]) {
      const f = extractXmlTag(segXml, key);
      if (f) out[key] = assertFiniteNumber(f.text, key) * lengthScaleToMeters(f.unit, "km");
    }
    for (const key of ["X_DOT", "Y_DOT", "Z_DOT"]) {
      const f = extractXmlTag(segXml, key);
      if (f) out[key] = assertFiniteNumber(f.text, key) * velScaleToMs(f.unit, "km/s");
    }
    for (const key of ["CR_R", "CT_R", "CT_T", "CN_R", "CN_T", "CN_N"]) {
      const f = extractXmlTag(segXml, key);
      if (f) out[key] = assertFiniteNumber(f.text, key) * covScaleToM2(f.unit, "m**2");
    }
    for (const key of ["CD_AREA_OVER_MASS", "BSTAR"]) {
      const f = extractXmlTag(segXml, key);
      if (f) out[key] = assertFiniteNumber(f.text, key);
    }
    return out;
  };

  const meta = {};
  for (const key of ["CREATION_DATE", "TCA"]) {
    const f = extractXmlTag(cleaned, key);
    if (f) meta[key] = f.text;
  }
  const miss = extractXmlTag(cleaned, "MISS_DISTANCE");
  if (miss) {
    meta.MISS_DISTANCE = assertFiniteNumber(miss.text, "MISS_DISTANCE") * lengthScaleToMeters(miss.unit, "m");
  }
  const hbr = extractXmlTag(cleaned, "HBR");
  if (hbr) meta.HBR = assertFiniteNumber(hbr.text, "HBR");

  const objSections = { OBJECT1: null, OBJECT2: null };
  for (const seg of segments) {
    const parsed = readObj(seg);
    const idTag = String(parsed.OBJECT || "").toUpperCase();
    if (idTag === "OBJECT1") objSections.OBJECT1 = parsed;
    else if (idTag === "OBJECT2") objSections.OBJECT2 = parsed;
    else if (!objSections.OBJECT1) objSections.OBJECT1 = parsed;
    else if (!objSections.OBJECT2) objSections.OBJECT2 = parsed;
  }
  if (!objSections.OBJECT1 || !objSections.OBJECT2) {
    throw new Error("CDM XML must contain two <segment> blocks for OBJECT1 and OBJECT2");
  }
  return { meta, obj1: objSections.OBJECT1, obj2: objSections.OBJECT2 };
}

function getDomTag(parent, localName) {
  const target = localName.toUpperCase();
  const nodes = parent.getElementsByTagName("*");
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const name = (node.localName || node.nodeName.split(":").pop() || "").toUpperCase();
    if (name === target) {
      return {
        text: (node.textContent || "").trim(),
        unit: node.getAttribute ? node.getAttribute("units") : null,
      };
    }
  }
  return null;
}

function extractXmlSegmentsDom(xmlText) {
  const parser = new globalThis.DOMParser();
  const doc = parser.parseFromString(xmlText, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error("Malformed CCSDS CDM XML document");
  }
  const all = doc.getElementsByTagName("*");
  const segments = [];
  for (let i = 0; i < all.length; i += 1) {
    const name = (all[i].localName || all[i].nodeName.split(":").pop() || "").toUpperCase();
    if (name === "SEGMENT") segments.push(all[i]);
  }
  if (segments.length < 2) {
    throw new Error("CDM XML must contain two <segment> elements for OBJECT1 and OBJECT2");
  }
  const meta = {};
  for (const key of ["CREATION_DATE", "TCA"]) {
    const f = getDomTag(doc, key);
    if (f) meta[key] = f.text;
  }
  const miss = getDomTag(doc, "MISS_DISTANCE");
  if (miss) {
    meta.MISS_DISTANCE = assertFiniteNumber(miss.text, "MISS_DISTANCE") * lengthScaleToMeters(miss.unit, "m");
  }
  const hbr = getDomTag(doc, "HBR");
  if (hbr) meta.HBR = assertFiniteNumber(hbr.text, "HBR");

  const readSeg = (el) => {
    const out = {};
    for (const key of ["OBJECT", "OBJECT_NAME", "OBJECT_DESIGNATOR", "CATALOG_NAME", "COVARIANCE_METHOD", "MANEUVERABLE"]) {
      const f = getDomTag(el, key);
      if (f) out[key] = f.text;
    }
    for (const key of ["X", "Y", "Z"]) {
      const f = getDomTag(el, key);
      if (f) out[key] = assertFiniteNumber(f.text, key) * lengthScaleToMeters(f.unit, "km");
    }
    for (const key of ["X_DOT", "Y_DOT", "Z_DOT"]) {
      const f = getDomTag(el, key);
      if (f) out[key] = assertFiniteNumber(f.text, key) * velScaleToMs(f.unit, "km/s");
    }
    for (const key of ["CR_R", "CT_R", "CT_T", "CN_R", "CN_T", "CN_N"]) {
      const f = getDomTag(el, key);
      if (f) out[key] = assertFiniteNumber(f.text, key) * covScaleToM2(f.unit, "m**2");
    }
    for (const key of ["CD_AREA_OVER_MASS", "BSTAR"]) {
      const f = getDomTag(el, key);
      if (f) out[key] = assertFiniteNumber(f.text, key);
    }
    return out;
  };

  const objSections = { OBJECT1: null, OBJECT2: null };
  for (const seg of segments) {
    const parsed = readSeg(seg);
    const idTag = String(parsed.OBJECT || "").toUpperCase();
    if (idTag === "OBJECT1") objSections.OBJECT1 = parsed;
    else if (idTag === "OBJECT2") objSections.OBJECT2 = parsed;
    else if (!objSections.OBJECT1) objSections.OBJECT1 = parsed;
    else if (!objSections.OBJECT2) objSections.OBJECT2 = parsed;
  }
  if (!objSections.OBJECT1 || !objSections.OBJECT2) {
    throw new Error("CDM XML must define OBJECT1 and OBJECT2 segments");
  }
  return { meta, obj1: objSections.OBJECT1, obj2: objSections.OBJECT2 };
}

function parseCdmXml(text, filename) {
  const { meta, obj1, obj2 } =
    typeof globalThis.DOMParser === "function"
      ? extractXmlSegmentsDom(text)
      : extractXmlSegmentsRegex(text);
  return buildEncounterFromCdm(meta, obj1, obj2, "CCSDS_CDM_XML", filename);
}

function normalizeOmmObject(raw, idx) {
  if (!raw || typeof raw !== "object") {
    throw new Error(`OMM entry ${idx} must be an object`);
  }
  const required = [
    "NORAD_CAT_ID",
    "OBJECT_NAME",
    "EPOCH",
    "MEAN_MOTION",
    "ECCENTRICITY",
    "INCLINATION",
    "RA_OF_ASC_NODE",
    "ARG_OF_PERICENTER",
    "MEAN_ANOMALY",
  ];
  for (const field of required) {
    if (raw[field] === undefined || raw[field] === null || raw[field] === "") {
      throw new Error(`OMM entry ${idx} missing required field "${field}"`);
    }
  }
  const catStr = String(raw.NORAD_CAT_ID).trim();
  if (!/^\d+$/.test(catStr)) {
    throw new Error(`OMM entry ${idx} has invalid NORAD_CAT_ID: "${catStr}"`);
  }
  const meanMotion = assertFiniteNumber(raw.MEAN_MOTION, `OMM[${idx}].MEAN_MOTION`);
  if (meanMotion <= 0) throw new Error(`OMM[${idx}].MEAN_MOTION must be positive`);
  const ecc = assertFiniteNumber(raw.ECCENTRICITY, `OMM[${idx}].ECCENTRICITY`);
  if (ecc < 0 || ecc >= 1) throw new Error(`OMM[${idx}].ECCENTRICITY must be in [0, 1)`);

  return {
    NORAD_CAT_ID: Number(catStr),
    OBJECT_DESIGNATOR: catStr,
    OBJECT_NAME: String(raw.OBJECT_NAME).trim(),
    EPOCH: normalizeIsoUtc(String(raw.EPOCH), `OMM[${idx}].EPOCH`),
    MEAN_MOTION: meanMotion,
    ECCENTRICITY: ecc,
    INCLINATION: assertFiniteNumber(raw.INCLINATION, `OMM[${idx}].INCLINATION`),
    RA_OF_ASC_NODE: assertFiniteNumber(raw.RA_OF_ASC_NODE, `OMM[${idx}].RA_OF_ASC_NODE`),
    ARG_OF_PERICENTER: assertFiniteNumber(raw.ARG_OF_PERICENTER, `OMM[${idx}].ARG_OF_PERICENTER`),
    MEAN_ANOMALY: assertFiniteNumber(raw.MEAN_ANOMALY, `OMM[${idx}].MEAN_ANOMALY`),
    BSTAR: raw.BSTAR !== undefined && raw.BSTAR !== null && raw.BSTAR !== "" ? assertFiniteNumber(raw.BSTAR, `OMM[${idx}].BSTAR`) : 0,
    MEAN_MOTION_DOT:
      raw.MEAN_MOTION_DOT !== undefined && raw.MEAN_MOTION_DOT !== null && raw.MEAN_MOTION_DOT !== ""
        ? assertFiniteNumber(raw.MEAN_MOTION_DOT, `OMM[${idx}].MEAN_MOTION_DOT`)
        : 0,
    data_origin: "USER_FILE",
  };
}

function parseOmmJson(text, filename) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Malformed CCSDS OMM JSON: ${err.message}`);
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  if (!list.length) {
    throw new Error("CCSDS OMM JSON catalog is empty");
  }
  const objects = list.map((item, idx) => normalizeOmmObject(item, idx));
  return {
    kind: "omm_catalog",
    source_format: "CCSDS_OMM_JSON",
    data_origin: "USER_FILE",
    filename: filename || "",
    objects,
    warnings: [],
  };
}

function decodeTleCatId(rawField) {
  const s = rawField.trim().toUpperCase();
  if (!s) throw new Error("Empty TLE catalog number field");
  if (/^[A-Z]/.test(s)) {
    const prefix = ALPHA5_MAP[s[0]];
    if (prefix === undefined) {
      throw new Error(`Invalid Alpha-5 leading character "${s[0]}" in TLE catalog ID "${s}"`);
    }
    const rest = s.slice(1);
    if (!/^\d{4}$/.test(rest)) {
      throw new Error(`Invalid Alpha-5 TLE catalog ID format: "${s}"`);
    }
    return { id: prefix * 10000 + parseInt(rest, 10), designator: s, isAlpha5: true };
  }
  if (!/^\d{1,5}$/.test(s)) {
    throw new Error(`Invalid TLE catalog ID: "${s}"`);
  }
  return { id: parseInt(s, 10), designator: s.padStart(5, "0"), isAlpha5: false };
}

function parseTleImpliedDecimal(field, label) {
  const s = field.trim();
  if (!s || s === "00000-0" || s === "00000+0" || s === "+00000-0" || s === "-00000-0") return 0;
  const m = s.match(/^([+-]?)(\d+)([+-]\d)$/);
  if (!m) {
    const direct = Number(s);
    if (Number.isFinite(direct)) return direct;
    throw new Error(`Invalid TLE ${label} field: "${field}"`);
  }
  const sign = m[1] === "-" ? -1 : 1;
  const mantissa = Number(`0.${m[2]}`);
  const exp = parseInt(m[3], 10);
  return sign * mantissa * Math.pow(10, exp);
}

function tleEpochToIso(epochField) {
  const s = epochField.trim();
  if (!/^\d{2}\d{3}(\.\d+)?$/.test(s)) {
    throw new Error(`Invalid TLE epoch field: "${epochField}"`);
  }
  const yy = parseInt(s.slice(0, 2), 10);
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const doy = parseFloat(s.slice(2));
  const ms = Date.UTC(year, 0, 1, 0, 0, 0) + (doy - 1) * 86400000;
  if (!Number.isFinite(ms)) throw new Error(`Invalid TLE epoch conversion: "${epochField}"`);
  return new Date(ms).toISOString();
}

function computeTleChecksum(line) {
  let sum = 0;
  for (let i = 0; i < Math.min(68, line.length); i += 1) {
    const ch = line[i];
    if (ch >= "0" && ch <= "9") sum += ch.charCodeAt(0) - 48;
    else if (ch === "-") sum += 1;
  }
  return sum % 10;
}

function parseTle(text, filename) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);
  const objects = [];
  const warnings = [];
  let sawLegacy = false;

  let i = 0;
  while (i < lines.length) {
    let name = null;
    let line1;
    let line2;
    if (lines[i].startsWith("1 ") && i + 1 < lines.length && lines[i + 1].startsWith("2 ")) {
      line1 = lines[i];
      line2 = lines[i + 1];
      i += 2;
    } else if (
      i + 2 < lines.length &&
      lines[i + 1].startsWith("1 ") &&
      lines[i + 2].startsWith("2 ")
    ) {
      name = lines[i].replace(/^0\s+/, "").trim();
      line1 = lines[i + 1];
      line2 = lines[i + 2];
      i += 3;
    } else {
      throw new Error(`Malformed TLE record near line "${lines[i]}"`);
    }

    if (line1.length < 68 || line2.length < 68) {
      throw new Error("TLE lines must be at least 68 characters");
    }

    const cat1 = decodeTleCatId(line1.slice(2, 7));
    const cat2 = decodeTleCatId(line2.slice(2, 7));
    if (cat1.id !== cat2.id) {
      throw new Error(`TLE catalog ID mismatch between line 1 (${cat1.designator}) and line 2 (${cat2.designator})`);
    }
    if (!cat1.isAlpha5) sawLegacy = true;

    if (line1.length >= 69 && /\d/.test(line1[68])) {
      const exp1 = computeTleChecksum(line1);
      if (parseInt(line1[68], 10) !== exp1) {
        warnings.push(`TLE line 1 checksum mismatch for ${cat1.designator}`);
      }
    }
    if (line2.length >= 69 && /\d/.test(line2[68])) {
      const exp2 = computeTleChecksum(line2);
      if (parseInt(line2[68], 10) !== exp2) {
        warnings.push(`TLE line 2 checksum mismatch for ${cat1.designator}`);
      }
    }

    const epoch = tleEpochToIso(line1.slice(18, 32));
    const meanMotionDot = assertFiniteNumber(line1.slice(33, 43).trim(), "TLE MEAN_MOTION_DOT");
    const bstar = parseTleImpliedDecimal(line1.slice(53, 61), "BSTAR");
    const inclination = assertFiniteNumber(line2.slice(8, 16).trim(), "TLE INCLINATION");
    const raan = assertFiniteNumber(line2.slice(17, 25).trim(), "TLE RA_OF_ASC_NODE");
    const eccRaw = line2.slice(26, 33).trim();
    if (!/^\d{7}$/.test(eccRaw)) {
      throw new Error(`Invalid TLE eccentricity field: "${eccRaw}"`);
    }
    const eccentricity = Number(`0.${eccRaw}`);
    const argp = assertFiniteNumber(line2.slice(34, 42).trim(), "TLE ARG_OF_PERICENTER");
    const meanAnomaly = assertFiniteNumber(line2.slice(43, 51).trim(), "TLE MEAN_ANOMALY");
    const meanMotion = assertFiniteNumber(line2.slice(52, 63).trim(), "TLE MEAN_MOTION");
    if (meanMotion <= 0) throw new Error(`TLE MEAN_MOTION must be positive for ${cat1.designator}`);

    objects.push({
      NORAD_CAT_ID: cat1.id,
      OBJECT_DESIGNATOR: String(cat1.id),
      ALPHA5_DESIGNATOR: cat1.isAlpha5 ? cat1.designator : null,
      OBJECT_NAME: name || `SAT-${cat1.id}`,
      EPOCH: epoch,
      MEAN_MOTION: meanMotion,
      ECCENTRICITY: eccentricity,
      INCLINATION: inclination,
      RA_OF_ASC_NODE: raan,
      ARG_OF_PERICENTER: argp,
      MEAN_ANOMALY: meanAnomaly,
      BSTAR: bstar,
      MEAN_MOTION_DOT: meanMotionDot,
      data_origin: "USER_FILE",
    });
  }

  if (!objects.length) throw new Error("No valid TLE records found");
  if (sawLegacy) {
    warnings.unshift(
      "Legacy 5-digit TLE format; prefer CCSDS OMM JSON for catalog IDs >= 100,000"
    );
  }

  return {
    kind: "omm_catalog",
    source_format: "TLE",
    data_origin: "USER_FILE",
    filename: filename || "",
    objects,
    warnings,
  };
}

/**
 * Auto-detect and parse CCSDS CDM (KVN or XML), CCSDS OMM (JSON), or 2-/3-line TLE text.
 * @param {string} text
 * @param {string} [filename=""]
 * @returns {object}
 */
export function parseOrbitalFile(text, filename = "") {
  if (typeof text !== "string" || !text.trim()) {
    throw new Error("Input orbital file content is empty");
  }
  const trimmed = text.trim();
  if (trimmed.startsWith("<") || /<(?:[\w.-]+:)?(cdm|relativeStateVector|segment)\b/i.test(trimmed)) {
    return parseCdmXml(trimmed, filename);
  }
  if (/^\s*CCSDS_CDM_VERS\s*=/im.test(trimmed)) {
    return parseCdmKvn(trimmed, filename);
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    return parseOmmJson(trimmed, filename);
  }
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const hasTlePair = lines.some(
    (l, i) => l.startsWith("1 ") && i + 1 < lines.length && lines[i + 1].startsWith("2 ")
  );
  if (hasTlePair) {
    return parseTle(trimmed, filename);
  }
  throw new Error(
    `Unrecognized orbital file format${filename ? ` (${filename})` : ""}. Supported: CCSDS CDM (KVN/XML), CCSDS OMM (JSON), 2-/3-line TLE.`
  );
}

/**
 * Screen two parsed OMM/TLE objects for closest approach over horizonS and score consistency.
 * @param {object} objA
 * @param {object} objB
 * @param {number} [horizonS=86400]
 * @returns {object}
 */
export function pairOmmEncounter(objA, objB, horizonS = 86400) {
  const encounter = findClosestApproach(objA, objB, horizonS);
  encounter.consistency = computeConsistencyScore(encounter);
  return encounter;
}

/**
 * Compute an Ephemeris Consistency Score (0..100) and diagnostic flags for an encounter.
 * @param {object} encounter
 * @returns {{ score: number, grade: string, flags: Array<{ code: string, severity: string, message: string }> }}
 */
export function computeConsistencyScore(encounter) {
  if (!encounter || typeof encounter !== "object" || !encounter.obj1 || !encounter.obj2) {
    throw new Error("Encounter must contain obj1 and obj2");
  }
  const flags = [];
  let score = 100;

  const tcaMs = Date.parse(encounter.tca_utc);
  const creationMs = Date.parse(encounter.creation_utc);
  if (Number.isFinite(tcaMs) && Number.isFinite(creationMs)) {
    const ageHours = (tcaMs - creationMs) / 3600000;
    if (ageHours > 96) {
      score -= 25;
      flags.push({
        code: "COV_STALE_SEVERE",
        severity: "severe",
        message: `Covariance age ${ageHours.toFixed(1)}h exceeds 96h severe threshold`,
      });
    } else if (ageHours > 48) {
      score -= 12;
      flags.push({
        code: "COV_STALE_WARN",
        severity: "warning",
        message: `Covariance age ${ageHours.toFixed(1)}h exceeds 48h warning threshold`,
      });
    } else if (ageHours < -1) {
      score -= 10;
      flags.push({
        code: "CREATION_AFTER_TCA",
        severity: "warning",
        message: `CREATION_DATE is ${Math.abs(ageHours).toFixed(1)}h after TCA`,
      });
    }
  }

  for (const [label, obj] of [["obj1", encounter.obj1], ["obj2", encounter.obj2]]) {
    const cov = assertFiniteMat3(obj.cov_rtn_m2, `${label}.cov_rtn_m2`);
    const eigs = symmetricEigenvalues3(cov);
    if (eigs[0] < -1e-9) {
      score -= 30;
      flags.push({
        code: "COV_NON_PSD",
        severity: "severe",
        message: `${obj.name || label} RTN covariance is not PSD (min eigenvalue ${eigs[0].toExponential(2)} m^2)`,
      });
    } else if (eigs[0] <= 0) {
      score -= 18;
      flags.push({
        code: "COV_NOT_STRICT_PD",
        severity: "warning",
        message: `${obj.name || label} RTN covariance is singular (min eigenvalue ${eigs[0].toExponential(2)} m^2)`,
      });
    }

    const diagPositive = cov[0][0] > 0 && cov[1][1] > 0 && cov[2][2] > 0;
    const allCrossZero =
      Math.abs(cov[0][1]) < 1e-12 &&
      Math.abs(cov[0][2]) < 1e-12 &&
      Math.abs(cov[1][2]) < 1e-12;
    if (obj.cov_missing_off_diag || (diagPositive && allCrossZero)) {
      score -= 8;
      flags.push({
        code: "COV_MISSING_CROSS_TERMS",
        severity: "warning",
        message: `${obj.name || label} missing off-diagonal RTN cross terms (CT_R, CN_R, CN_T)`,
      });
    }

    const bstar = Number(obj.bstar || 0);
    const cdAM = Number(obj.cd_a_m || 0);
    if (Math.abs(bstar) > 1e-3 || cdAM > 0.05) {
      score -= 10;
      flags.push({
        code: "HIGH_DRAG_SENSITIVITY",
        severity: "warning",
        message: `${obj.name || label} elevated drag sensitivity (BSTAR=${bstar.toExponential(2)}, Cd*A/m=${cdAM.toFixed(3)})`,
      });
    }

    const r = assertFiniteVec3(obj.r_eci_m, `${label}.r_eci_m`);
    const v = assertFiniteVec3(obj.v_eci_ms, `${label}.v_eci_ms`);
    const rMag = Math.hypot(r[0], r[1], r[2]);
    const vMag = Math.hypot(v[0], v[1], v[2]);
    const vCirc = Math.sqrt(MU_EARTH_M3_S2 / Math.max(1, rMag));
    const ratio = vMag / vCirc;
    if (ratio >= Math.SQRT2 || ratio < 0.65) {
      score -= 25;
      flags.push({
        code: "ORBITAL_SPEED_ANOMALY",
        severity: "severe",
        message: `${obj.name || label} speed ratio ${ratio.toFixed(3)}x circular is outside bound-orbit envelope [0.65, 1.414)`,
      });
    }
  }

  const r1 = encounter.obj1.r_eci_m;
  const r2 = encounter.obj2.r_eci_m;
  const geomMiss = Math.hypot(r2[0] - r1[0], r2[1] - r1[1], r2[2] - r1[2]);
  const reportedMiss = Number(encounter.miss_distance_m);
  if (encounter.unannounced_maneuver) {
    score -= 25;
    flags.push({
      code: "UNANNOUNCED_MANEUVER_HINT",
      severity: "severe",
      message: "Unannounced maneuver residual flagged on encounter state",
    });
  } else if (Number.isFinite(reportedMiss)) {
    const residual = Math.abs(reportedMiss - geomMiss);
    const tol = Math.max(50, 0.15 * Math.max(reportedMiss, geomMiss));
    if (residual > tol) {
      score -= 20;
      flags.push({
        code: "MISS_DISTANCE_RESIDUAL",
        severity: "severe",
        message: `Reported MISS_DISTANCE (${reportedMiss.toFixed(1)} m) differs from |r2 - r1| (${geomMiss.toFixed(1)} m) by ${residual.toFixed(1)} m`,
      });
    }
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  const grade =
    score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 40 ? "D" : "F";
  return { score, grade, flags };
}

/**
 * Generate a realistic synthetic LEO 142 m close-approach CCSDS CDM KVN sample and parsed encounter.
 * @returns {{ kvn: string, filename: string, data_origin: string, encounter: object }}
 */
export function createSampleCdmBundle() {
  const rKm = 6928.137;
  const vKms = Math.sqrt(MU_EARTH_M3_S2 / (rKm * 1000)) / 1000;
  const inc1 = (6.0 * Math.PI) / 180;
  const inc2 = (97.6 * Math.PI) / 180;

  const x1 = rKm;
  const y1 = 0.0;
  const z1 = 0.0;
  const vx1 = 0.0;
  const vy1 = vKms * Math.cos(inc1);
  const vz1 = vKms * Math.sin(inc1);

  const drKm = 0.142;
  const x2 = rKm + drKm;
  const y2 = 0.0;
  const z2 = 0.0;
  const vx2 = 0.0;
  const vy2 = vKms * Math.cos(inc2);
  const vz2 = vKms * Math.sin(inc2);

  const kvn = [
    "CCSDS_CDM_VERS = 1.0",
    "COMMENT SYNTHETIC SAMPLE - NOT LIVE CONJUNCTION DATA",
    "CREATION_DATE = 2026-06-01T00:00:00.000",
    "ORIGINATOR = SOVRELT-SYNTHETIC",
    "MESSAGE_FOR = SATELLITE-OPS",
    "MESSAGE_ID = SYN-LEO-142M-001",
    "TCA = 2026-06-01T18:00:00.000",
    "MISS_DISTANCE = 142.0 [m]",
    "",
    "OBJECT = OBJECT1",
    "OBJECT_DESIGNATOR = 59012",
    "CATALOG_NAME = SATCAT",
    "OBJECT_NAME = SVL-OPT-01",
    "MANEUVERABLE = YES",
    "COVARIANCE_METHOD = CALCULATED",
    "CD_AREA_OVER_MASS = 0.0220",
    `X = ${x1.toFixed(6)} [km]`,
    `Y = ${y1.toFixed(6)} [km]`,
    `Z = ${z1.toFixed(6)} [km]`,
    `X_DOT = ${vx1.toFixed(6)} [km/s]`,
    `Y_DOT = ${vy1.toFixed(6)} [km/s]`,
    `Z_DOT = ${vz1.toFixed(6)} [km/s]`,
    "CR_R = 1600.0 [m**2]",
    "CT_R = 1150.0 [m**2]",
    "CT_T = 48400.0 [m**2]",
    "CN_R = 240.0 [m**2]",
    "CN_T = 680.0 [m**2]",
    "CN_N = 3600.0 [m**2]",
    "",
    "OBJECT = OBJECT2",
    "OBJECT_DESIGNATOR = 104821",
    "CATALOG_NAME = SATCAT",
    "OBJECT_NAME = DEB-LEO-104821",
    "MANEUVERABLE = NO",
    "COVARIANCE_METHOD = CALCULATED",
    "CD_AREA_OVER_MASS = 0.0310",
    `X = ${x2.toFixed(6)} [km]`,
    `Y = ${y2.toFixed(6)} [km]`,
    `Z = ${z2.toFixed(6)} [km]`,
    `X_DOT = ${vx2.toFixed(6)} [km/s]`,
    `Y_DOT = ${vy2.toFixed(6)} [km/s]`,
    `Z_DOT = ${vz2.toFixed(6)} [km/s]`,
    "CR_R = 2500.0 [m**2]",
    "CT_R = 1800.0 [m**2]",
    "CT_T = 62500.0 [m**2]",
    "CN_R = 310.0 [m**2]",
    "CN_T = 820.0 [m**2]",
    "CN_N = 4900.0 [m**2]",
  ].join("\n");

  const filename = "synthetic-leo-142m.cdm";
  const encounter = parseOrbitalFile(kvn, filename);
  encounter.data_origin = "SYNTHETIC SAMPLE";
  encounter.title = "SVL-OPT-01 vs DEB-LEO-104821 (142 m SYNTHETIC SAMPLE)";
  encounter.consistency = computeConsistencyScore(encounter);

  return {
    kvn,
    filename,
    data_origin: "SYNTHETIC SAMPLE",
    encounter,
  };
}
