#!/usr/bin/env python3
"""Synchronize canonical site/console viewer files to products/twin/viewer.

Also checks/syncs site/earth-data.js -> site/console/earth-data.js -> products/twin/viewer/earth-data.js.
If site/console/index.html or site/console/styles.css references ../tokens.css,
the viewer copy rewrites that path to ./tokens.css and copies site/tokens.css
into products/twin/viewer/tokens.css so FastAPI StaticFiles serves it cleanly.
"""

from __future__ import annotations

import argparse
import hashlib
import re
import sys
from dataclasses import dataclass
from pathlib import Path

_SCRIPT_PATH = Path(__file__).resolve()
_TWIN_ROOT = _SCRIPT_PATH.parents[1]
_REPO_ROOT = _TWIN_ROOT.parents[1]
_SITE_DIR = _REPO_ROOT / "site"
_CONSOLE_DIR = _SITE_DIR / "console"
_VIEWER_DIR = _TWIN_ROOT / "viewer"

VIEWER_FILES = (
    "index.html",
    "styles.css",
    "app.js",
    "globe.js",
    "charts.js",
    "earth-data.js",
    "astro.js",
    "bplane.js",
    "live.js",
    "parsers.js",
    "layers3d.js",
    "gantt.js",
    "palette.js",
)
TOKEN_REWRITE_FILES = frozenset({"index.html", "styles.css"})
CALLBACK_CHECK_FILES = frozenset({"globe.js", "app.js"})
TOKENS_PARENT_REF = b"../tokens.css"
TOKENS_LOCAL_REF = b"./tokens.css"
CALLBACK_RE = re.compile(rb"\bon(?:Engine|Renderer)Ready\b")


@dataclass(frozen=True)
class SyncPair:
    label: str
    src: Path
    dst: Path
    transform: str | None = None


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _callback_tokens(data: bytes) -> set[str]:
    return {m.decode("ascii") for m in CALLBACK_RE.findall(data)}


def _expected_bytes(pair: SyncPair) -> bytes:
    raw = pair.src.read_bytes()
    if pair.transform == "rewrite_tokens_ref":
        return raw.replace(TOKENS_PARENT_REF, TOKENS_LOCAL_REF)
    return raw


def _build_pairs() -> tuple[list[SyncPair], bool]:
    tokens_referenced = False
    for name in TOKEN_REWRITE_FILES:
        candidate = _CONSOLE_DIR / name
        if candidate.is_file() and TOKENS_PARENT_REF in candidate.read_bytes():
            tokens_referenced = True
            break

    pairs: list[SyncPair] = [
        SyncPair(
            label="earth-data (site -> site/console)",
            src=_SITE_DIR / "earth-data.js",
            dst=_CONSOLE_DIR / "earth-data.js",
        )
    ]

    for name in VIEWER_FILES:
        src = _SITE_DIR / "earth-data.js" if name == "earth-data.js" else _CONSOLE_DIR / name
        transform = None
        if tokens_referenced and name in TOKEN_REWRITE_FILES:
            transform = "rewrite_tokens_ref"
        pairs.append(
            SyncPair(
                label=f"viewer/{name}",
                src=src,
                dst=_VIEWER_DIR / name,
                transform=transform,
            )
        )

    if tokens_referenced:
        pairs.append(
            SyncPair(
                label="viewer/tokens.css",
                src=_SITE_DIR / "tokens.css",
                dst=_VIEWER_DIR / "tokens.css",
            )
        )

    return pairs, tokens_referenced


def _check_pair(pair: SyncPair) -> tuple[bool, str]:
    if not pair.src.is_file():
        return False, f"MISSING_SRC  {pair.label}: {pair.src}"

    expected = _expected_bytes(pair)
    src_hash = _sha256_bytes(expected)[:12]

    if not pair.dst.is_file():
        note = " (with ../tokens.css -> ./tokens.css)" if pair.transform == "rewrite_tokens_ref" else ""
        return False, f"MISSING_DST  {pair.label}: dst missing (expected {src_hash}){note}"

    actual = pair.dst.read_bytes()
    if actual == expected:
        return True, f"IN_SYNC      {pair.label} ({src_hash})"

    dst_hash = _sha256_bytes(actual)[:12]
    notes: list[str] = []
    if pair.transform == "rewrite_tokens_ref":
        notes.append("transform=../tokens.css->./tokens.css")
    if pair.src.name in CALLBACK_CHECK_FILES:
        src_cbs = _callback_tokens(expected)
        dst_cbs = _callback_tokens(actual)
        if src_cbs != dst_cbs:
            src_lbl = "/".join(sorted(src_cbs)) or "none"
            dst_lbl = "/".join(sorted(dst_cbs)) or "none"
            notes.append(f"callback drift: src={src_lbl} vs dst={dst_lbl}")
    if actual.replace(b"\r\n", b"\n") == expected.replace(b"\r\n", b"\n"):
        notes.append("line-ending only (CRLF vs LF)")

    suffix = f" [{'; '.join(notes)}]" if notes else ""
    return False, f"DRIFT        {pair.label}: src={src_hash} dst={dst_hash}{suffix}"


def _sync_pair(pair: SyncPair) -> str:
    if not pair.src.is_file():
        raise FileNotFoundError(f"Source file missing: {pair.src}")

    expected = _expected_bytes(pair)
    src_hash = _sha256_bytes(expected)[:12]
    pair.dst.parent.mkdir(parents=True, exist_ok=True)

    if pair.dst.is_file() and pair.dst.read_bytes() == expected:
        return f"UNCHANGED    {pair.label} ({src_hash})"

    note = ""
    if pair.transform == "rewrite_tokens_ref" and TOKENS_PARENT_REF in pair.src.read_bytes():
        note = " [rewrote ../tokens.css -> ./tokens.css]"
    elif pair.src.name in CALLBACK_CHECK_FILES and pair.dst.is_file():
        src_cbs = _callback_tokens(expected)
        dst_cbs = _callback_tokens(pair.dst.read_bytes())
        if src_cbs != dst_cbs:
            src_lbl = "/".join(sorted(src_cbs)) or "none"
            dst_lbl = "/".join(sorted(dst_cbs)) or "none"
            note = f" [updated callback: {dst_lbl} -> {src_lbl}]"

    pair.dst.write_bytes(expected)
    return f"COPIED       {pair.label} ({src_hash}){note}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Sync canonical site/console viewer assets into products/twin/viewer/."
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify sync state without writing files; exits 1 if any file has drifted.",
    )
    args = parser.parse_args(argv)

    pairs, tokens_referenced = _build_pairs()
    if args.check:
        drifted = 0
        for pair in pairs:
            ok, message = _check_pair(pair)
            print(message)
            if not ok:
                drifted += 1
        if not tokens_referenced:
            print("NOTE         viewer/tokens.css not required (../tokens.css not referenced in site/console).")
        if drifted:
            print(f"RESULT       OUT OF SYNC ({drifted} item(s) drifted)")
            return 1
        print("RESULT       IN SYNC")
        return 0

    for pair in pairs:
        print(_sync_pair(pair))
    if not tokens_referenced:
        print("NOTE         viewer/tokens.css skipped (../tokens.css not referenced in site/console).")
    print("RESULT       SYNC COMPLETE")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
