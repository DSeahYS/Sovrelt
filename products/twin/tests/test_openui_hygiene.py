import hashlib
import json
import os
import re
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[3]
VENDOR_DIR = REPO_ROOT / "site" / "vendor" / "openui"
BUNDLE_PATH = VENDOR_DIR / "openui-core.mjs"
MANIFEST_PATH = VENDOR_DIR / "MANIFEST.json"
OPENUI_DIR = REPO_ROOT / "site" / "openui"
EDGE_HANDLER = REPO_ROOT / "site" / "api" / "openui-brief.js"
EDGE_PROMPT = REPO_ROOT / "site" / "api" / "_openui-prompt.js"

FORBIDDEN_SUBSTRINGS = (
    "posthog",
    "cloudfront",
    "phc_",
    "new Function(",
    "eval(",
    "node:child_process",
    "node:fs",
)
SECRET_KEY_PATTERN = re.compile(r"(?<![A-Za-z0-9])(sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{8,})")
DOM_SINK_SUBSTRINGS = ("innerHTML", "outerHTML", "insertAdjacentHTML")


def _shipped_openui_files() -> list[Path]:
    files = [BUNDLE_PATH, EDGE_HANDLER, EDGE_PROMPT]
    files.extend(sorted(p for p in OPENUI_DIR.rglob("*") if p.is_file()))
    return files


def test_openui_manifest_integrity():
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    bundle_bytes = BUNDLE_PATH.read_bytes()
    actual_sha = hashlib.sha256(bundle_bytes).hexdigest()
    assert manifest["sha256"] == actual_sha
    assert manifest["rawBytes"] == len(bundle_bytes)
    assert manifest["zodJitless"] is True
    for key in FORBIDDEN_SUBSTRINGS:
        assert manifest["securityScan"][key] is False


def test_no_package_json_or_node_modules_in_repo():
    offenders: list[str] = []
    for root, dirs, files in os.walk(REPO_ROOT):
        if ".git" in dirs:
            dirs.remove(".git")
        if "node_modules" in dirs:
            offenders.append(str(Path(root) / "node_modules"))
            dirs.remove("node_modules")
        if "package.json" in files:
            offenders.append(str(Path(root) / "package.json"))
    assert offenders == []


def test_no_telemetry_eval_node_or_secrets_in_shipped_openui():
    for path in _shipped_openui_files():
        text = path.read_text(encoding="utf-8")
        lower = text.lower()
        for needle in FORBIDDEN_SUBSTRINGS:
            if needle in ("posthog", "cloudfront"):
                assert needle not in lower, f"{needle} found in {path}"
            else:
                assert needle not in text, f"{needle} found in {path}"
        assert SECRET_KEY_PATTERN.search(text) is None, f"secret-like prefix found in {path}"


def test_no_unsafe_dom_sinks_in_site_openui():
    for path in sorted(p for p in OPENUI_DIR.rglob("*") if p.is_file()):
        text = path.read_text(encoding="utf-8")
        for sink in DOM_SINK_SUBSTRINGS:
            assert sink not in text, f"{sink} found in {path}"


def test_pending_meta_gates_and_brief_mount_preserved():
    lab_html = (REPO_ROOT / "site" / "lab" / "index.html").read_text(encoding="utf-8")
    index_html = (REPO_ROOT / "site" / "index.html").read_text(encoding="utf-8")
    assert '<meta name="sovrelt-wasm" content="pending" />' in lab_html
    assert 'id="briefMount"' in lab_html
    assert '<meta name="flatsat-metrics" content="pending" />' in index_html


def test_vercel_csp_and_vendor_cache_headers():
    vercel = json.loads((REPO_ROOT / "site" / "vercel.json").read_text(encoding="utf-8"))
    by_source = {
        entry["source"]: {h["key"]: h["value"] for h in entry["headers"]}
        for entry in vercel["headers"]
    }
    root_csp = by_source["/(.*)"]["Content-Security-Policy"]
    assert "'unsafe-eval'" not in root_csp
    for banned in ("posthog", "cloudfront", "openai", "anthropic", "openui"):
        assert banned not in root_csp.lower()
    assert by_source["/vendor/(.*)"]["Cache-Control"] == "public, max-age=31536000, immutable"
