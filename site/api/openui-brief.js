import { SOVRELT_OPENUI_SYSTEM_PROMPT } from "./_openui-prompt.js";

export const config = { runtime: "edge" };

const MAX_BODY_BYTES = 16384;
const MAX_SNAPSHOT_BYTES = 4096;
const MAX_PROMPT_LEN = 400;
const MAX_STREAM_BYTES = 24576;
const UPSTREAM_TIMEOUT_MS = 15000;
const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-4o-mini";

const ALLOWED_INTENTS = new Set([
  "active_fault",
  "underwriter_summary",
  "arm_comparison",
  "kkt_constraints",
  "proof_scope",
]);

const ALLOWED_TOP_SCALARS = new Set(["arm", "kind", "id", "decision", "mode"]);

const BASE_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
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

function getEnv(name) {
  if (typeof process === "undefined" || !process?.env) return "";
  const val = process.env[name];
  return typeof val === "string" ? val.trim() : "";
}

function sanitizeScalarSnapshot(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) return null;

  const out = {};
  for (const key of ALLOWED_TOP_SCALARS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const val = raw[key];
    if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
      out[key] = typeof val === "string" ? val.slice(0, 64) : val;
    }
  }
  if (raw.metrics && typeof raw.metrics === "object" && !Array.isArray(raw.metrics)) {
    const metrics = {};
    for (const [k, v] of Object.entries(raw.metrics)) {
      if (!/^[a-z0-9_]{1,48}$/.test(k)) continue;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        metrics[k] = typeof v === "string" ? v.slice(0, 64) : v;
      }
    }
    out.metrics = metrics;
  }

  const serialized = JSON.stringify(out);
  if (new TextEncoder().encode(serialized).byteLength > MAX_SNAPSHOT_BYTES) {
    return null;
  }
  return out;
}

async function readBoundedJson(request) {
  const contentLength = Number(request.headers?.get?.("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return { error: `Request body exceeds ${MAX_BODY_BYTES} bytes.` };
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    return { error: `Request body exceeds ${MAX_BODY_BYTES} bytes.` };
  }
  if (!text.trim()) {
    return { error: "Request body is required." };
  }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { error: "Request body must be a JSON object." };
    }
    return { value: parsed };
  } catch {
    return { error: "Request body must be valid JSON." };
  }
}

export default async function handler(request) {
  const method = (request?.method ?? "GET").toUpperCase();

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
        Allow: "POST, OPTIONS",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      },
    });
  }

  if (method !== "POST") {
    return jsonResponse(
      { error: "Method not allowed" },
      405,
      { Allow: "POST, OPTIONS" }
    );
  }

  const bodyRes = await readBoundedJson(request);
  if (bodyRes.error) {
    return jsonResponse({ error: bodyRes.error }, 400);
  }

  const body = bodyRes.value;
  const rawPrompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (rawPrompt.length < 1 || rawPrompt.length > MAX_PROMPT_LEN) {
    return jsonResponse(
      { error: `Prompt length must be between 1 and ${MAX_PROMPT_LEN} characters.` },
      400
    );
  }

  const intent =
    typeof body.intent === "string" && ALLOWED_INTENTS.has(body.intent)
      ? body.intent
      : "active_fault";

  const hasSnapshot = Object.prototype.hasOwnProperty.call(body, "contextSnapshot") && body.contextSnapshot !== null;
  const contextSnapshot = hasSnapshot ? sanitizeScalarSnapshot(body.contextSnapshot) : null;
  if (hasSnapshot && !contextSnapshot) {
    return jsonResponse(
      { error: `contextSnapshot must be a scalar object under ${MAX_SNAPSHOT_BYTES} bytes.` },
      400
    );
  }

  const apiKey = getEnv("OPENUI_LLM_API_KEY");
  if (!apiKey) {
    return jsonResponse(
      { error: "Live LLM provider not configured", mode: "offline_only" },
      501
    );
  }

  const baseUrl = (getEnv("OPENUI_LLM_BASE_URL") || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const model = getEnv("OPENUI_LLM_MODEL") || DEFAULT_MODEL;
  const userMessage = [
    `Intent: ${intent}`,
    `User request: ${rawPrompt}`,
    contextSnapshot ? `Verified snapshot (read-only context): ${JSON.stringify(contextSnapshot)}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  let upstream;
  try {
    upstream = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        stream: true,
        temperature: 0.2,
        messages: [
          { role: "system", content: SOVRELT_OPENUI_SYSTEM_PROMPT },
          { role: "user", content: userMessage },
        ],
      }),
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    return jsonResponse({ error: "Upstream LLM request failed or timed out." }, 502);
  }

  if (!upstream || !upstream.ok || !upstream.body) {
    clearTimeout(timer);
    return jsonResponse(
      { error: `Upstream LLM unavailable (HTTP ${upstream?.status ?? 502}).` },
      502
    );
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = upstream.body.getReader();

  const stream = new ReadableStream({
    async start(streamCtrl) {
      let buffer = "";
      let emittedBytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split("\n\n");
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const line = frame
              .split("\n")
              .find((entry) => entry.startsWith("data:"));
            if (!line) continue;
            const rawData = line.slice(5).trim();
            if (rawData === "[DONE]") {
              streamCtrl.enqueue(encoder.encode("data: [DONE]\n\n"));
              return;
            }
            try {
              const parsed = JSON.parse(rawData);
              const delta = parsed?.choices?.[0]?.delta?.content;
              if (typeof delta === "string" && delta.length > 0) {
                const deltaBytes = encoder.encode(delta).byteLength;
                if (emittedBytes + deltaBytes > MAX_STREAM_BYTES) {
                  streamCtrl.enqueue(encoder.encode("data: [DONE]\n\n"));
                  await reader.cancel();
                  return;
                }
                emittedBytes += deltaBytes;
                streamCtrl.enqueue(
                  encoder.encode(`data: ${JSON.stringify({ delta })}\n\n`)
                );
              }
            } catch {
              // Ignore non-JSON keepalive frames from compatible providers.
            }
          }
        }
        streamCtrl.enqueue(encoder.encode("data: [DONE]\n\n"));
      } catch {
        streamCtrl.enqueue(encoder.encode("data: [DONE]\n\n"));
      } finally {
        clearTimeout(timer);
        streamCtrl.close();
      }
    },
    cancel() {
      clearTimeout(timer);
      controller.abort();
      reader.cancel().catch(() => {});
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
