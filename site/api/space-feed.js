export const config = { runtime: "edge" };

const USER_AGENT = "sovrelt-twin-proxy/0.1 (+https://sovrelt-site.vercel.app)";
const UPSTREAM_TIMEOUT_MS = 8000;
const MAX_GP_RECORDS = 200;

const ALLOWED_GP_GROUPS = new Set([
  "stations",
  "active",
  "resource",
  "visual",
  "starlink",
  "planet",
  "geo",
]);

const GP_FIELDS = [
  "OBJECT_NAME",
  "OBJECT_ID",
  "EPOCH",
  "MEAN_MOTION",
  "ECCENTRICITY",
  "INCLINATION",
  "RA_OF_ASC_NODE",
  "ARG_OF_PERICENTER",
  "MEAN_ANOMALY",
  "NORAD_CAT_ID",
  "BSTAR",
  "MEAN_MOTION_DOT",
];

const SATNOGS_FIELDS = [
  "uuid",
  "description",
  "alive",
  "status",
  "mode",
  "baud",
  "uplink_low",
  "uplink_high",
  "downlink_low",
  "downlink_high",
  "norad_cat_id",
];

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Access-Control-Allow-Origin": "*",
};

function jsonResponse(body, status, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...BASE_HEADERS,
      ...extraHeaders,
    },
  });
}

function badRequest() {
  return jsonResponse(
    { error: "Invalid feed or parameter" },
    400,
    { "Cache-Control": "no-store" }
  );
}

function pickScalarFields(record, fields) {
  const out = {};
  for (const key of fields) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) continue;
    const val = record[key];
    if (
      val === null ||
      typeof val === "string" ||
      typeof val === "number" ||
      typeof val === "boolean"
    ) {
      out[key] = val;
    }
  }
  return out;
}

function parseGpParams(searchParams) {
  const group = searchParams.get("group") ?? "";
  if (!ALLOWED_GP_GROUPS.has(group)) return null;

  let limit = MAX_GP_RECORDS;
  if (searchParams.has("limit")) {
    const rawLimit = searchParams.get("limit") ?? "";
    if (!/^\d+$/.test(rawLimit)) return null;
    const parsed = Number(rawLimit);
    if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
    limit = Math.min(parsed, MAX_GP_RECORDS);
  }

  return {
    upstreamUrl: `https://celestrak.org/NORAD/elements/gp.php?GROUP=${encodeURIComponent(group)}&FORMAT=json`,
    transform(records) {
      return records
        .filter((item) => item && typeof item === "object")
        .slice(0, limit)
        .map((item) => pickScalarFields(item, GP_FIELDS));
    },
  };
}

function parseSatnogsParams(searchParams) {
  const rawId = searchParams.get("norad_cat_id") ?? "";
  if (!/^\d{1,9}$/.test(rawId)) return null;
  const noradId = Number(rawId);
  if (!Number.isSafeInteger(noradId) || noradId <= 0) return null;

  return {
    upstreamUrl: `https://db.satnogs.org/api/transmitters/?format=json&satellite__norad_cat_id=${encodeURIComponent(String(noradId))}`,
    transform(records) {
      // SatNOGS legacy norad_cat_id filtering can leak unrelated entries; enforce exact match.
      return records
        .filter(
          (item) =>
            item &&
            typeof item === "object" &&
            Number(item.norad_cat_id) === noradId
        )
        .map((item) => pickScalarFields(item, SATNOGS_FIELDS));
    },
  };
}

export default async function handler(request) {
  const method = (request?.method ?? "GET").toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        Allow: "GET, OPTIONS",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  if (method !== "GET") {
    return jsonResponse(
      { error: "Method not allowed" },
      405,
      {
        Allow: "GET, OPTIONS",
        "Cache-Control": "no-store",
      }
    );
  }

  let url;
  try {
    url = new URL(request.url, "https://localhost");
  } catch {
    return badRequest();
  }

  const feed = url.searchParams.get("feed") ?? "";
  let spec = null;
  if (feed === "gp") {
    spec = parseGpParams(url.searchParams);
  } else if (feed === "satnogs") {
    spec = parseSatnogsParams(url.searchParams);
  }

  if (!spec) {
    return badRequest();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  try {
    const upstream = await fetch(spec.upstreamUrl, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": USER_AGENT,
      },
      signal: controller.signal,
    });

    if (!upstream || !upstream.ok) {
      return jsonResponse(
        { error: "Upstream unavailable", feed },
        502,
        { "Cache-Control": "public, s-maxage=60" }
      );
    }

    const payload = await upstream.json();
    if (!Array.isArray(payload)) {
      return jsonResponse(
        { error: "Upstream unavailable", feed },
        502,
        { "Cache-Control": "public, s-maxage=60" }
      );
    }

    return jsonResponse(spec.transform(payload), 200, {
      "Cache-Control": "public, s-maxage=7200, stale-while-revalidate=3600",
    });
  } catch {
    return jsonResponse(
      { error: "Upstream unavailable", feed },
      502,
      { "Cache-Control": "public, s-maxage=60" }
    );
  } finally {
    clearTimeout(timer);
  }
}
