import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  createParser,
  createStreamingParser,
  dataSources,
  mergeStatements,
} from "../../site/vendor/openui/openui-core.mjs";
import {
  BRIEF_INTENTS,
  buildEdgeSystemPrompt,
  lintClaimText,
  parseLabSnapshot,
  serializeSnapshotForPrompt,
  sovreltLibrary,
} from "../../site/openui/library.js";
import {
  buildSamplePatch,
  compileOfflineBrief,
} from "../../site/openui/offline-compiler.js";
import { renderBrief } from "../../site/openui/brief.js";
import {
  PROMPT_SHA256,
  SOVRELT_OPENUI_SYSTEM_PROMPT,
} from "../../site/api/_openui-prompt.js";
import edgeHandler from "../../site/api/openui-brief.js";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const SCHEMA = sovreltLibrary.toJSONSchema();

const summary = JSON.parse(
  readFileSync(join(REPO_ROOT, "site", "data", "phase0-100seed-summary.json"), "utf8")
);
const wcet = JSON.parse(
  readFileSync(join(REPO_ROOT, "site", "data", "solver-wcet.json"), "utf8")
);
const scenariosData = JSON.parse(
  readFileSync(join(REPO_ROOT, "site", "data", "sandbox-scenarios.json"), "utf8")
);

// Matches site/lab/lab.js solveAnalyticalKktProjection for contract testing.
function solveAnalyticalKktProjection(dvProp, dvMax, b0) {
  const px = Number(dvProp[0]);
  const py = Number(dvProp[1]);
  const pz = Number(dvProp[2]);
  const R = Number(dvMax);
  const b = Number(b0);
  const tol = 1e-12;
  const verifyTol = 1e-9;

  if (![px, py, pz, R, b].every(Number.isFinite)) {
    return {
      dvSafe: [0, 0, 0],
      decision: "REJECTED",
      l2Delta: 0,
      activeConstraints: ["NON_FINITE_INPUT"],
      constraintsSatisfied: false,
    };
  }
  const propNorm = Math.hypot(px, py, pz);
  let dvSafe = [0, 0, 0];
  let decision = "APPROVED";
  let activeConstraints = [];
  if (R < 0) {
    decision = "REJECTED";
    activeConstraints = ["NEGATIVE_DV_MAX"];
  } else if (b < -R - tol) {
    decision = "REJECTED";
    activeConstraints = ["INFEASIBLE_HALF_SPACE"];
  } else if (R === 0) {
    if (propNorm > tol) {
      decision = "REJECTED";
      activeConstraints = ["DV_MAX_ZERO"];
    }
  } else if (propNorm <= R + tol && px <= b + tol) {
    dvSafe = [px, py, pz];
  } else {
    const scale = propNorm > R ? R / propNorm : 1;
    const c1 = [px * scale, py * scale, pz * scale];
    if (c1[0] <= b + tol) {
      dvSafe = c1;
      decision = "CLAMPED";
      activeConstraints = ["L2_BALL"];
    } else {
      const vx = Math.max(-R, Math.min(b, R));
      const remSq = R * R - vx * vx;
      const rDisk = remSq > 0 ? Math.sqrt(remSq) : 0;
      const yzNorm = Math.hypot(py, pz);
      if (yzNorm <= rDisk + tol) {
        dvSafe = [vx, py, pz];
        activeConstraints = ["KOZ_HALF_SPACE"];
      } else if (yzNorm > 0) {
        const s = rDisk / yzNorm;
        dvSafe = [vx, py * s, pz * s];
        activeConstraints = ["L2_BALL", "KOZ_HALF_SPACE"];
      } else {
        dvSafe = [vx, 0, 0];
        activeConstraints = ["L2_BALL", "KOZ_HALF_SPACE"];
      }
      decision = "CLAMPED";
    }
  }
  const outNorm = Math.hypot(dvSafe[0], dvSafe[1], dvSafe[2]);
  return {
    dvSafe,
    decision,
    l2Delta: Math.hypot(dvSafe[0] - px, dvSafe[1] - py, dvSafe[2] - pz),
    activeConstraints,
    constraintsSatisfied:
      decision === "REJECTED" ? true : outNorm <= R + verifyTol && dvSafe[0] <= b + verifyTol,
  };
}

function makeSnapshot(overrides = {}) {
  return parseLabSnapshot(
    {
      activeArm: "C",
      activeKind: "scenario",
      activeScenario: "nominal",
      activePreset: null,
      summary,
      wcet,
      scenariosData,
      lastProjection: {
        dv_prop_ms: [0.42, -0.18, 0.05],
        dv_max_ms: 0.5,
        koz_b0_ms: 0.25,
        dv_safe_ms: [0.25, -0.18, 0.05],
        decision: "CLAMPED",
        l2_delta_ms: 0.17,
      },
      ...overrides,
    },
    { solveKkt: solveAnalyticalKktProjection }
  );
}

test("compileOfflineBrief validates cleanly across all 5 intents and key presets", () => {
  const parser = createParser(SCHEMA);
  const snapshots = [
    makeSnapshot(),
    makeSnapshot({ activeKind: "scenario", activeScenario: "conjunction" }),
    makeSnapshot({ activeKind: "preset", activePreset: "ephemeris_bias" }),
    makeSnapshot({ activeKind: "preset", activePreset: "dual_operator_tcas" }),
    makeSnapshot({ activeKind: "preset", activePreset: "orbital_compute_g4_storm" }),
  ];

  for (const intent of BRIEF_INTENTS) {
    for (const snap of snapshots) {
      const source = compileOfflineBrief(intent, snap);
      const result = parser.parse(source);
      assert.equal(result.root?.typeName, "BriefSection", `root missing for ${intent}`);
      assert.deepEqual(result.meta.errors, [], `errors for ${intent}: ${JSON.stringify(result.meta.errors)}`);
      assert.deepEqual(result.meta.orphaned, [], `orphans for ${intent}: ${JSON.stringify(result.meta.orphaned)}`);
      assert.deepEqual(result.meta.unresolved, [], `unresolved for ${intent}: ${JSON.stringify(result.meta.unresolved)}`);

      const sources = dataSources(result);
      assert.ok(sources && Object.keys(sources.components).length > 0, `dataSources empty for ${intent}`);
    }
  }
});

test("createStreamingParser parses incremental chunks identically to createParser", () => {
  const snap = makeSnapshot({ activeKind: "scenario", activeScenario: "conjunction" });
  const source = compileOfflineBrief("active_fault", snap);
  const streamParser = createStreamingParser(SCHEMA);
  let lastResult = null;
  for (let i = 0; i < source.length; i += 29) {
    const chunk = source.slice(i, i + 29);
    const done = i + 29 >= source.length;
    lastResult = streamParser.push(chunk, done);
  }
  const oneShot = createParser(SCHEMA).parse(source);
  assert.equal(lastResult.root?.typeName, "BriefSection");
  assert.deepEqual(lastResult.meta.errors, []);
  assert.equal(lastResult.meta.statementCount, oneShot.meta.statementCount);
});

test("buildSamplePatch merges cleanly via mergeStatements across all 5 intents", () => {
  const snap = makeSnapshot();
  const parser = createParser(SCHEMA);
  for (const intent of BRIEF_INTENTS) {
    const base = compileOfflineBrief(intent, snap);
    const patch = buildSamplePatch(intent);
    const merged = mergeStatements(base, patch);
    const result = parser.parse(merged);
    assert.equal(result.root?.typeName, "BriefSection");
    assert.deepEqual(result.meta.errors, [], `merge errors for ${intent}: ${JSON.stringify(result.meta.errors)}`);
    assert.deepEqual(result.meta.orphaned, [], `merge orphans for ${intent}`);
    assert.match(merged, /Patched via mergeStatements/);
  }
});

test("parser rejects invalid component names, orphaned statements, and invalid MetricKey enums", () => {
  const badProgram = [
    'hdr = VerdictHeader("Bad Brief", "nominal", "TEST")',
    'm1 = MetricStrip([BoundMetric("made_up_metric")])',
    'bad = InventedCard("raw html")',
    'orphan = ProseNote("never referenced", "neutral")',
    'root = BriefSection(hdr, [m1, bad])',
  ].join("\n");
  const result = createParser(SCHEMA).parse(badProgram);
  assert.ok(result.meta.errors.length >= 2, "expected validation errors");
  assert.ok(
    result.meta.errors.some((e) => e.code === "type-mismatch" && e.component === "BoundMetric"),
    "expected invalid MetricKey type-mismatch"
  );
  assert.ok(
    result.meta.errors.some((e) => e.code === "unknown-component" && e.component === "InventedCard"),
    "expected unknown-component error"
  );
  assert.ok(result.meta.orphaned.includes("orphan"), "expected orphaned statement");
});

test("lintClaimText flags prohibited claim words and passes grounded phrasing", () => {
  const bad = lintClaimText("This system is certified, accredited, guaranteed, flight-proven, and qoco-wasm-ready.");
  assert.equal(bad.flagged, true);
  assert.equal(bad.matches.length, 5);

  const ok = lintClaimText("Software verification readiness artifacts only; physical HIL and WASM CI remain pending.");
  assert.equal(ok.flagged, false);
  assert.deepEqual(ok.matches, []);
});

test("KktProbeCard clamps oversized proposal through solveAnalyticalKktProjection", () => {
  const source = [
    'hdr = VerdictHeader("KKT Probe Test", "warning", "HOST-GATE")',
    'kkt1 = KktProbeCard(0.95, -0.50, 0.25, 0.50, 0.25)',
    'root = BriefSection(hdr, [kkt1])',
  ].join("\n");
  const snap = makeSnapshot();
  const rendered = renderBrief(null, source, {
    activeArm: "C",
    activeKind: "scenario",
    activeScenario: "nominal",
    summary,
    wcet,
    scenariosData,
  }, { deps: { solveKkt: solveAnalyticalKktProjection } });

  assert.deepEqual(rendered.result.meta.errors, []);
  const probe = rendered.result.root.props.blocks[0];
  assert.equal(probe.typeName, "KktProbeCard");
  const { dvX, dvY, dvZ, dvMax, kozB0 } = probe.props;
  const solved = snap.solveKkt([dvX, dvY, dvZ], dvMax, kozB0);
  assert.equal(solved.decision, "CLAMPED");
  assert.equal(solved.constraintsSatisfied, true);
  assert.ok(Math.hypot(...solved.dvSafe) <= dvMax + 1e-9);
  assert.ok(solved.dvSafe[0] <= kozB0 + 1e-9);
  assert.ok(solved.activeConstraints.includes("L2_BALL"));
  assert.ok(solved.activeConstraints.includes("KOZ_HALF_SPACE"));
});

test("serializeSnapshotForPrompt stays compact scalar-only under 4 KB", () => {
  const snap = makeSnapshot({ activeKind: "preset", activePreset: "dual_operator_tcas" });
  const compact = serializeSnapshotForPrompt(snap);
  const bytes = Buffer.byteLength(JSON.stringify(compact), "utf8");
  assert.ok(bytes <= 4096, `snapshot too large: ${bytes}`);
  for (const val of Object.values(compact.metrics)) {
    assert.ok(typeof val === "string" || typeof val === "number" || typeof val === "boolean");
  }
});

test("site/api/_openui-prompt.js matches buildEdgeSystemPrompt byte-for-byte", () => {
  const expected = buildEdgeSystemPrompt();
  const expectedHash = createHash("sha256").update(expected).digest("hex");
  assert.equal(SOVRELT_OPENUI_SYSTEM_PROMPT, expected);
  assert.equal(PROMPT_SHA256, expectedHash);
});

test("site/api/openui-brief.js enforces OPTIONS, POST-only, body limits, and 501 offline fallback", async () => {
  const optRes = await edgeHandler(new Request("https://localhost/api/openui-brief", { method: "OPTIONS" }));
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get("X-Content-Type-Options"), "nosniff");

  const getRes = await edgeHandler(new Request("https://localhost/api/openui-brief", { method: "GET" }));
  assert.equal(getRes.status, 405);

  const badJsonRes = await edgeHandler(
    new Request("https://localhost/api/openui-brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    })
  );
  assert.equal(badJsonRes.status, 400);

  const oversizedRes = await edgeHandler(
    new Request("https://localhost/api/openui-brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "x".repeat(20000) }),
    })
  );
  assert.equal(oversizedRes.status, 400);

  const longPromptRes = await edgeHandler(
    new Request("https://localhost/api/openui-brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "a".repeat(401) }),
    })
  );
  assert.equal(longPromptRes.status, 400);

  const prevKey = process.env.OPENUI_LLM_API_KEY;
  delete process.env.OPENUI_LLM_API_KEY;
  try {
    const noKeyRes = await edgeHandler(
      new Request("https://localhost/api/openui-brief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "underwriter_summary",
          prompt: "Summarize active fault readiness.",
          contextSnapshot: { arm: "C", kind: "scenario", id: "nominal", metrics: { arm_violations: "0 count" } },
        }),
      })
    );
    assert.equal(noKeyRes.status, 501);
    const payload = await noKeyRes.json();
    assert.equal(payload.mode, "offline_only");
    assert.equal(noKeyRes.headers.get("Cache-Control"), "no-store");
  } finally {
    if (prevKey !== undefined) process.env.OPENUI_LLM_API_KEY = prevKey;
  }
});
