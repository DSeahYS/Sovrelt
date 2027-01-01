import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const VENDOR_DIR = join(REPO_ROOT, "site", "vendor", "openui");
const BUNDLE_PATH = join(VENDOR_DIR, "openui-core.mjs");
const MANIFEST_PATH = join(VENDOR_DIR, "MANIFEST.json");
const NOTICES_PATH = join(VENDOR_DIR, "THIRD_PARTY_NOTICES.txt");
const LIBRARY_PATH = join(REPO_ROOT, "site", "openui", "library.js");
const PROMPT_MODULE_PATH = join(REPO_ROOT, "site", "api", "_openui-prompt.js");

const PINS = {
  "@openuidev/lang-core": "1.4.2",
  zod: "4.1.12",
  esbuild: "0.25.10",
};

const FORBIDDEN_PATTERNS = [
  { key: "posthog", pattern: /posthog/i },
  { key: "cloudfront", pattern: /cloudfront/i },
  { key: "phc_", pattern: /phc_/ },
  { key: "new Function(", pattern: /new Function\(/ },
  { key: "eval(", pattern: /eval\(/ },
  { key: "node:child_process", pattern: /node:child_process/ },
  { key: "node:fs", pattern: /node:fs/ },
];

const ENTRY_SOURCE = `import * as z from "zod";
z.config({ jitless: true });
export { z };
export {
  createLibrary,
  defineComponent,
  defineFunction,
  defineAction,
  createParser,
  createStreamingParser,
  generateSystemPrompt,
  mergeStatements,
  dataSources,
  createStore,
  evaluateElementProps,
  evaluateRoot,
  parseMessage,
  buildMessage,
} from "@openuidev/lang-core";
`;

function sha256Hex(bufferOrText) {
  return createHash("sha256").update(bufferOrText).digest("hex");
}

function scanForbidden(text) {
  const result = {};
  for (const { key, pattern } of FORBIDDEN_PATTERNS) {
    result[key] = pattern.test(text);
  }
  return result;
}

function runNpm(args, cwd) {
  const isWin = process.platform === "win32";
  const cmd = isWin ? "cmd.exe" : "npm";
  const cmdArgs = isWin ? ["/d", "/s", "/c", "npm", ...args] : args;
  execFileSync(cmd, cmdArgs, { cwd, stdio: "inherit" });
}

function extractExportedNames(source) {
  const names = new Set();
  const blockRegex = /export\s*\{([^}]+)\}/g;
  let match;
  while ((match = blockRegex.exec(source)) !== null) {
    for (const rawEntry of match[1].split(",")) {
      const entry = rawEntry.trim();
      if (!entry) continue;
      const parts = entry.split(/\s+as\s+/);
      const exported = (parts[1] ?? parts[0]).trim();
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(exported)) {
        names.add(exported);
      }
    }
  }
  return Array.from(names);
}

function neutralizeValidationTelemetry(source, filePath) {
  const regionRegex = /\/\/#region src\/telemetry\/runtime\.ts[\s\S]*?\/\/#endregion/;
  if (!regionRegex.test(source)) {
    throw new Error(`Expected src/telemetry/runtime.ts region not found in ${filePath}`);
  }
  const replacement = [
    "//#region src/telemetry/runtime.ts",
    "function recordSystemPromptGeneration() {}",
    "function prepareParserParseTelemetry() { return undefined; }",
    "function captureParserParseResult() {}",
    "function captureParserParseException() {}",
    "//#endregion",
  ].join("\n");
  return source.replace(regionRegex, replacement);
}

async function vendorBundle() {
  const workDir = join(
    tmpdir(),
    `sovrelt-openui-vendor-${process.pid}-${Date.now()}`
  );
  mkdirSync(workDir, { recursive: true });
  try {
    writeFileSync(
      join(workDir, "package.json"),
      JSON.stringify({ name: "sovrelt-openui-vendor-tmp", private: true, type: "module" }, null, 2)
    );
    const specs = Object.entries(PINS).map(([name, version]) => `${name}@${version}`);
    runNpm(["install", "--ignore-scripts", "--no-audit", "--no-fund", ...specs], workDir);

    const entryPath = join(workDir, "entry.mjs");
    writeFileSync(entryPath, ENTRY_SOURCE, "utf8");

    const esbuildPath = join(workDir, "node_modules", "esbuild", "lib", "main.js");
    const esbuild = await import(pathToFileURL(esbuildPath).href);

    const stubbedFiles = [];
    const neutralizedFiles = [];

    const stripTelemetryPlugin = {
      name: "sovrelt-strip-openui-telemetry",
      setup(build) {
        build.onLoad(
          { filter: /@openuidev[\\/]+lang-core[\\/]+dist[\\/]+shared-[^\\/]+\.mjs$/ },
          (args) => {
            const raw = readFileSync(args.path, "utf8");
            const exportedNames = extractExportedNames(raw);
            if (exportedNames.length === 0) {
              throw new Error(`No exports found in ${args.path}`);
            }
            stubbedFiles.push(args.path.split(/[\\/]/).pop());
            const contents = exportedNames
              .map((name) => `export function ${name}() {}`)
              .join("\n");
            return { contents, loader: "js" };
          }
        );

        build.onLoad(
          { filter: /@openuidev[\\/]+lang-core[\\/]+dist[\\/]+validation-[^\\/]+\.mjs$/ },
          (args) => {
            const raw = readFileSync(args.path, "utf8");
            const cleaned = neutralizeValidationTelemetry(raw, args.path);
            neutralizedFiles.push(args.path.split(/[\\/]/).pop());
            return { contents: cleaned, loader: "js" };
          }
        );
      },
    };

    const outPath = join(workDir, "openui-core.mjs");
    try {
      await esbuild.build({
        entryPoints: [entryPath],
        bundle: true,
        format: "esm",
        platform: "browser",
        target: "es2022",
        minify: true,
        legalComments: "none",
        outfile: outPath,
        plugins: [stripTelemetryPlugin],
        logLevel: "warning",
      });
    } finally {
      if (typeof esbuild.stop === "function") {
        await esbuild.stop();
      }
    }

    if (stubbedFiles.length === 0) {
      throw new Error("Telemetry shared-*.mjs stub plugin did not match any file");
    }
    if (neutralizedFiles.length === 0) {
      throw new Error("Telemetry validation-*.mjs filter did not match any file");
    }

    const bundleBuf = readFileSync(outPath);
    const bundleText = bundleBuf.toString("utf8");
    const gzipBuf = gzipSync(bundleBuf, { level: 9 });
    const securityScan = scanForbidden(bundleText);

    const hits = Object.entries(securityScan)
      .filter(([, found]) => found)
      .map(([key]) => key);
    if (hits.length > 0) {
      throw new Error(`Forbidden substrings found in openui-core.mjs: ${hits.join(", ")}`);
    }

    const langCorePkg = JSON.parse(
      readFileSync(join(workDir, "node_modules", "@openuidev", "lang-core", "package.json"), "utf8")
    );
    const zodPkg = JSON.parse(
      readFileSync(join(workDir, "node_modules", "zod", "package.json"), "utf8")
    );
    const langCoreLicense = readFileSync(
      join(workDir, "node_modules", "@openuidev", "lang-core", "LICENSE"),
      "utf8"
    ).trim();
    const zodLicense = readFileSync(
      join(workDir, "node_modules", "zod", "LICENSE"),
      "utf8"
    ).trim();

    const notices = [
      "THIRD-PARTY NOTICES",
      "===================",
      "",
      "The file site/vendor/openui/openui-core.mjs bundles the following MIT-licensed packages",
      "with OpenUI telemetry modules stripped at vendor time and Zod configured with jitless: true.",
      "",
      `Package: @openuidev/lang-core@${langCorePkg.version}`,
      "License: MIT",
      "------------------------------------------------------------",
      langCoreLicense,
      "",
      `Package: zod@${zodPkg.version}`,
      "License: MIT",
      "------------------------------------------------------------",
      zodLicense,
      "",
    ].join("\n");

    mkdirSync(VENDOR_DIR, { recursive: true });
    writeFileSync(BUNDLE_PATH, bundleBuf);
    writeFileSync(NOTICES_PATH, notices, "utf8");

    const manifest = {
      bundle: "site/vendor/openui/openui-core.mjs",
      packages: {
        "@openuidev/lang-core": langCorePkg.version,
        zod: zodPkg.version,
        esbuild: PINS.esbuild,
      },
      zodJitless: true,
      stubbedFiles,
      neutralizedFiles,
      rawBytes: bundleBuf.length,
      gzipBytes: gzipBuf.length,
      sha256: sha256Hex(bundleBuf),
      securityScan,
    };
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    console.log(JSON.stringify(manifest, null, 2));
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows can hold an ephemeral esbuild executable handle briefly after stop().
    }
  }
}

async function loadPromptFromLibrary() {
  if (!existsSync(LIBRARY_PATH)) {
    throw new Error(`Missing library module at ${LIBRARY_PATH}`);
  }
  const mod = await import(`${pathToFileURL(LIBRARY_PATH).href}?t=${Date.now()}`);
  if (typeof mod.buildEdgeSystemPrompt !== "function") {
    throw new Error("site/openui/library.js must export buildEdgeSystemPrompt()");
  }
  const prompt = mod.buildEdgeSystemPrompt();
  if (typeof prompt !== "string" || prompt.length === 0) {
    throw new Error("buildEdgeSystemPrompt() returned an empty or non-string value");
  }
  return prompt;
}

function formatPromptModule(prompt, hash) {
  return [
    "// Generated by scripts/vendor_openui.mjs --emit-prompt. Do not edit manually.",
    `export const PROMPT_SHA256 = ${JSON.stringify(hash)};`,
    `export const SOVRELT_OPENUI_SYSTEM_PROMPT = ${JSON.stringify(prompt)};`,
    "",
  ].join("\n");
}

async function emitPrompt() {
  const prompt = await loadPromptFromLibrary();
  const hash = sha256Hex(prompt);
  mkdirSync(dirname(PROMPT_MODULE_PATH), { recursive: true });
  writeFileSync(PROMPT_MODULE_PATH, formatPromptModule(prompt, hash), "utf8");
  console.log(JSON.stringify({ file: "site/api/_openui-prompt.js", sha256: hash, bytes: Buffer.byteLength(prompt, "utf8") }));
}

async function checkOffline() {
  const errors = [];
  if (!existsSync(BUNDLE_PATH)) errors.push(`Missing ${BUNDLE_PATH}`);
  if (!existsSync(MANIFEST_PATH)) errors.push(`Missing ${MANIFEST_PATH}`);
  if (!existsSync(NOTICES_PATH)) errors.push(`Missing ${NOTICES_PATH}`);

  if (errors.length === 0) {
    const bundleBuf = readFileSync(BUNDLE_PATH);
    const bundleText = bundleBuf.toString("utf8");
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    const actualSha = sha256Hex(bundleBuf);
    const actualScan = scanForbidden(bundleText);

    if (actualSha !== manifest.sha256) {
      errors.push(`SHA-256 mismatch: manifest=${manifest.sha256} actual=${actualSha}`);
    }
    if (bundleBuf.length !== manifest.rawBytes) {
      errors.push(`rawBytes mismatch: manifest=${manifest.rawBytes} actual=${bundleBuf.length}`);
    }
    for (const [key, found] of Object.entries(actualScan)) {
      if (found) errors.push(`Forbidden pattern present in openui-core.mjs: ${key}`);
      if (manifest.securityScan?.[key] !== false) {
        errors.push(`MANIFEST.json securityScan[${key}] is not false`);
      }
    }
  }

  if (!existsSync(PROMPT_MODULE_PATH)) {
    errors.push(`Missing ${PROMPT_MODULE_PATH}`);
  } else {
    const expectedPrompt = await loadPromptFromLibrary();
    const expectedHash = sha256Hex(expectedPrompt);
    const expectedModule = formatPromptModule(expectedPrompt, expectedHash);
    const actualModule = readFileSync(PROMPT_MODULE_PATH, "utf8");
    if (actualModule !== expectedModule) {
      errors.push("site/api/_openui-prompt.js does not match buildEdgeSystemPrompt() byte-for-byte");
    }
  }

  if (errors.length > 0) {
    console.error("OpenUI vendor check failed:");
    for (const err of errors) console.error(`- ${err}`);
    process.exit(1);
  }

  const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  console.log(
    JSON.stringify({
      ok: true,
      rawBytes: manifest.rawBytes,
      gzipBytes: manifest.gzipBytes,
      sha256: manifest.sha256,
      promptMatches: true,
    })
  );
}

const args = new Set(process.argv.slice(2));
if (args.has("--check")) {
  await checkOffline();
} else if (args.has("--emit-prompt")) {
  await emitPrompt();
} else {
  await vendorBundle();
}
