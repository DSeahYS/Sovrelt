#!/usr/bin/env python3
"""Clean-room fetcher for public CelesTrak SOCRATES conjunction screening data.

Uses only public CelesTrak endpoints (SOCRATES CSV and optional GP OMM JSON)
and Python stdlib modules so scheduled workflows require zero pip installs.
"""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import os
import socket
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SCHEMA_ID = "sovrelt-live-conjunctions-v1"
DEFAULT_SOCRATES_URL = "https://celestrak.org/SOCRATES/sort-minRange.csv"
DEFAULT_GP_OMM_URL = "https://celestrak.org/NORAD/elements/gp.php"
DEFAULT_USER_AGENT = "sovrelt-twin-conjunctions/0.1 (+https://sovrelt-site.vercel.app)"
DEFAULT_SOURCE = "CelesTrak SOCRATES"
DEFAULT_OUT_PATH = Path("site/data/live-conjunctions.json")
MAX_RESPONSE_BYTES = 20 * 1024 * 1024


class TransientFetchError(RuntimeError):
    """Transient HTTP or network failure (e.g. 429, 503, timeout)."""


class ParseValidationError(ValueError):
    """Unexpected payload schema or invalid data."""


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _format_utc(dt: datetime) -> str:
    utc_dt = dt.astimezone(timezone.utc)
    if utc_dt.microsecond:
        return utc_dt.strftime("%Y-%m-%dT%H:%M:%S.%f").rstrip("0") + "Z"
    return utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_utc_timestamp(raw: str) -> datetime:
    text = raw.strip()
    if not text:
        raise ValueError("Empty timestamp")
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    elif " " in text and "T" not in text:
        text = text.replace(" ", "T", 1)
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S.%f", "%Y-%m-%dT%H:%M:%S"):
            try:
                dt = datetime.strptime(raw.strip(), fmt)
                break
            except ValueError:
                continue
        else:
            raise ValueError(f"Unparseable UTC timestamp: {raw!r}")
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _parse_finite_float(raw: str | None, field: str, *, allow_none: bool = False) -> float | None:
    if raw is None:
        if allow_none:
            return None
        raise ValueError(f"Missing numeric field: {field}")
    text = raw.strip()
    if not text:
        if allow_none:
            return None
        raise ValueError(f"Empty numeric field: {field}")
    value = float(text)
    if not math.isfinite(value):
        raise ValueError(f"Non-finite value for {field}: {raw!r}")
    return value


def _parse_catnr(raw: str | None, field: str) -> int:
    if raw is None or not raw.strip():
        raise ValueError(f"Missing catalog id: {field}")
    catnr = int(raw.strip())
    if catnr <= 0:
        raise ValueError(f"Invalid catalog id for {field}: {raw!r}")
    return catnr


def _pick(row: dict[str, str], *keys: str) -> str | None:
    for key in keys:
        if key in row and row[key] is not None and row[key].strip() != "":
            return row[key].strip()
    return None


def _sanitize_omm(record: dict[str, Any]) -> dict[str, Any]:
    cleaned: dict[str, Any] = {}
    for key, value in record.items():
        if isinstance(value, float):
            if not math.isfinite(value):
                raise ParseValidationError(f"Non-finite float in OMM field {key!r}")
            cleaned[key] = value
        elif isinstance(value, (str, int, bool)) or value is None:
            cleaned[key] = value
    return cleaned


def _http_get_text(url: str, *, timeout_s: float, user_agent: str) -> str:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": user_agent,
            "Accept": "text/csv, application/json, text/plain;q=0.8",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_s) as resp:
            status = getattr(resp, "status", 200)
            if status in (429, 502, 503, 504):
                raise TransientFetchError(f"HTTP {status} from {url}")
            if status >= 400:
                raise ParseValidationError(f"Unexpected HTTP {status} from {url}")
            raw = resp.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as exc:
        if exc.code in (429, 500, 502, 503, 504):
            raise TransientFetchError(f"HTTP {exc.code} from {url}: {exc.reason}") from exc
        raise ParseValidationError(f"HTTP {exc.code} from {url}: {exc.reason}") from exc
    except (urllib.error.URLError, TimeoutError, socket.timeout, OSError) as exc:
        raise TransientFetchError(f"Network error fetching {url}: {exc}") from exc

    if len(raw) > MAX_RESPONSE_BYTES:
        raise ParseValidationError(f"Response from {url} exceeded {MAX_RESPONSE_BYTES} bytes")
    return raw.decode("utf-8", errors="strict")


def parse_socrates_csv(
    csv_text: str,
    *,
    limit: int = 25,
    now_utc: datetime | None = None,
    upcoming_only: bool = True,
) -> list[dict[str, Any]]:
    if limit <= 0:
        raise ParseValidationError("--limit must be positive")
    stripped = csv_text.lstrip("\ufeff").strip()
    if not stripped:
        raise ParseValidationError("SOCRATES CSV payload is empty")

    reader = csv.DictReader(io.StringIO(stripped))
    if not reader.fieldnames:
        raise ParseValidationError("SOCRATES CSV payload has no header row")

    normalized_headers = {name.strip().upper() for name in reader.fieldnames if name}
    has_id1 = "NORAD_CAT_ID_1" in normalized_headers
    has_id2 = "NORAD_CAT_ID_2" in normalized_headers
    has_tca = "TCA" in normalized_headers
    has_range = bool(normalized_headers & {"TCA_RANGE", "MIN_RANGE"})
    if not (has_id1 and has_id2 and has_tca and has_range):
        raise ParseValidationError(
            f"SOCRATES CSV missing required headers; got {sorted(normalized_headers)}"
        )

    cutoff = _utc_now() if now_utc is None else now_utc.astimezone(timezone.utc)
    records: list[tuple[float, str, str, dict[str, Any]]] = []
    parsed_any_row = False
    raw_row_count = 0

    for raw_row in reader:
        raw_row_count += 1
        row = {
            k.strip().upper(): (v.strip() if isinstance(v, str) else "")
            for k, v in raw_row.items()
            if k is not None
        }
        if not any(row.values()):
            continue
        try:
            id1 = _parse_catnr(_pick(row, "NORAD_CAT_ID_1"), "NORAD_CAT_ID_1")
            id2 = _parse_catnr(_pick(row, "NORAD_CAT_ID_2"), "NORAD_CAT_ID_2")
            name1 = _pick(row, "OBJECT_NAME_1") or f"NORAD {id1}"
            name2 = _pick(row, "OBJECT_NAME_2") or f"NORAD {id2}"
            tca_raw = _pick(row, "TCA")
            if not tca_raw:
                raise ValueError("Missing TCA")
            tca_dt = parse_utc_timestamp(tca_raw)
            range_km = _parse_finite_float(_pick(row, "TCA_RANGE", "MIN_RANGE"), "TCA_RANGE")
            assert range_km is not None
            if range_km < 0.0:
                raise ValueError(f"Negative TCA_RANGE: {range_km}")
            rel_speed_kms = _parse_finite_float(
                _pick(row, "TCA_RELATIVE_SPEED", "RELATIVE_SPEED"),
                "TCA_RELATIVE_SPEED",
                allow_none=True,
            )
            if rel_speed_kms is not None and rel_speed_kms < 0.0:
                raise ValueError(f"Negative TCA_RELATIVE_SPEED: {rel_speed_kms}")
            max_prob = _parse_finite_float(_pick(row, "MAX_PROB"), "MAX_PROB", allow_none=True)
            if max_prob is not None and not (0.0 <= max_prob <= 1.0):
                raise ValueError(f"MAX_PROB out of [0, 1]: {max_prob}")
            rcs1 = _pick(row, "RCS_TYPE_1", "OBJECT_TYPE_1")
            rcs2 = _pick(row, "RCS_TYPE_2", "OBJECT_TYPE_2")
        except ValueError as exc:
            raise ParseValidationError(f"Invalid SOCRATES CSV row {raw_row_count}: {exc}") from exc

        parsed_any_row = True
        if upcoming_only and tca_dt < cutoff:
            continue

        min_range_m = round(range_km * 1000.0, 3)
        rel_speed_ms = round(rel_speed_kms * 1000.0, 3) if rel_speed_kms is not None else None
        tca_utc = _format_utc(tca_dt)
        conj_id = f"SOCRATES-{id1}-{id2}-{tca_dt.strftime('%Y%m%dT%H%M%SZ')}"
        entry = {
            "id": conj_id,
            "tca_utc": tca_utc,
            "min_range_m": min_range_m,
            "max_probability": max_prob,
            "relative_speed_ms": rel_speed_ms,
            "obj1": {
                "name": name1,
                "id": id1,
                "rcs_type": rcs1,
            },
            "obj2": {
                "name": name2,
                "id": id2,
                "rcs_type": rcs2,
            },
            "omm1": None,
            "omm2": None,
        }
        records.append((min_range_m, tca_utc, conj_id, entry))

    if raw_row_count > 0 and not parsed_any_row:
        raise ParseValidationError("SOCRATES CSV contained rows but zero valid records")

    records.sort(key=lambda item: (item[0], item[1], item[2]))
    return [item[3] for item in records[:limit]]


def fetch_gp_omm(
    catnr: int,
    *,
    gp_url: str = DEFAULT_GP_OMM_URL,
    timeout_s: float = 15.0,
    user_agent: str = DEFAULT_USER_AGENT,
) -> dict[str, Any] | None:
    query = urllib.parse.urlencode({"CATNR": catnr, "FORMAT": "JSON"})
    url = f"{gp_url}?{query}"
    text = _http_get_text(url, timeout_s=timeout_s, user_agent=user_agent)
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ParseValidationError(f"Invalid GP OMM JSON for CATNR {catnr}: {exc}") from exc
    if not isinstance(data, list) or not data or not isinstance(data[0], dict):
        return None
    return _sanitize_omm(data[0])


def enrich_with_omm(
    conjunctions: list[dict[str, Any]],
    *,
    gp_url: str,
    timeout_s: float,
    user_agent: str,
    delay_s: float = 0.35,
) -> None:
    cache: dict[int, dict[str, Any] | None] = {}
    fetched_any = False
    for entry in conjunctions:
        for obj_key, omm_key in (("obj1", "omm1"), ("obj2", "omm2")):
            catnr = int(entry[obj_key]["id"])
            if catnr not in cache:
                if fetched_any and delay_s > 0:
                    time.sleep(delay_s)
                fetched_any = True
                try:
                    cache[catnr] = fetch_gp_omm(
                        catnr,
                        gp_url=gp_url,
                        timeout_s=timeout_s,
                        user_agent=user_agent,
                    )
                except TransientFetchError as exc:
                    print(f"WARN: skipping OMM for CATNR {catnr}: {exc}", file=sys.stderr)
                    cache[catnr] = None
            entry[omm_key] = cache[catnr]


def build_payload(
    conjunctions: list[dict[str, Any]],
    *,
    fetched_utc: datetime,
    source: str = DEFAULT_SOURCE,
) -> dict[str, Any]:
    return {
        "schema": SCHEMA_ID,
        "fetched_utc": _format_utc(fetched_utc),
        "source": source,
        "count": len(conjunctions),
        "conjunctions": conjunctions,
    }


def existing_cache_age_hours(path: Path, now_utc: datetime) -> float | None:
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict) or payload.get("schema") != SCHEMA_ID:
        return None
    raw_ts = payload.get("fetched_utc")
    if not isinstance(raw_ts, str):
        return None
    try:
        fetched = parse_utc_timestamp(raw_ts)
    except ValueError:
        return None
    age_s = (now_utc.astimezone(timezone.utc) - fetched).total_seconds()
    return age_s / 3600.0


def _atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    serialized = json.dumps(payload, indent=2, allow_nan=False) + "\n"
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=".live-conjunctions-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(serialized)
        os.replace(tmp_name, path)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Fetch public CelesTrak SOCRATES conjunctions into sovrelt-live-conjunctions-v1 JSON."
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT_PATH, help="Output JSON path.")
    parser.add_argument("--url", default=DEFAULT_SOCRATES_URL, help="CelesTrak SOCRATES CSV URL.")
    parser.add_argument("--gp-url", default=DEFAULT_GP_OMM_URL, help="CelesTrak GP OMM JSON endpoint.")
    parser.add_argument("--limit", type=int, default=25, help="Maximum closest upcoming conjunctions.")
    parser.add_argument(
        "--min-refresh-hours",
        type=float,
        default=2.0,
        help="Minimum hours since existing cache fetched_utc before refetching.",
    )
    parser.add_argument("--timeout", type=float, default=20.0, help="HTTP timeout in seconds.")
    parser.add_argument("--user-agent", default=DEFAULT_USER_AGENT, help="HTTP User-Agent header.")
    parser.add_argument(
        "--with-omm",
        action="store_true",
        help="Optionally enrich each unique catalog object with CelesTrak GP OMM JSON.",
    )
    parser.add_argument("--force", action="store_true", help="Ignore --min-refresh-hours rate-limit guard.")
    parser.add_argument("--dry-run", action="store_true", help="Fetch and validate, print summary, do not write.")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    if args.limit <= 0:
        print("ERROR: --limit must be positive", file=sys.stderr)
        return 1
    if not math.isfinite(args.min_refresh_hours) or args.min_refresh_hours < 0:
        print("ERROR: --min-refresh-hours must be finite and >= 0", file=sys.stderr)
        return 1
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        print("ERROR: --timeout must be finite and > 0", file=sys.stderr)
        return 1

    now = _utc_now()
    if not args.force and not args.dry_run and args.min_refresh_hours > 0:
        age_hours = existing_cache_age_hours(args.out, now)
        if age_hours is not None and 0.0 <= age_hours < args.min_refresh_hours:
            print(
                f"SKIP: {args.out} is {age_hours:.2f}h old (< {args.min_refresh_hours:.2f}h rate-limit guard)."
            )
            return 0

    try:
        csv_text = _http_get_text(args.url, timeout_s=args.timeout, user_agent=args.user_agent)
    except TransientFetchError as exc:
        print(f"WARN: transient CelesTrak fetch error; leaving cache untouched: {exc}", file=sys.stderr)
        return 0
    except ParseValidationError as exc:
        print(f"ERROR: CelesTrak fetch rejected: {exc}", file=sys.stderr)
        return 1

    try:
        conjunctions = parse_socrates_csv(csv_text, limit=args.limit, now_utc=now, upcoming_only=True)
        if args.with_omm and conjunctions:
            enrich_with_omm(
                conjunctions,
                gp_url=args.gp_url,
                timeout_s=args.timeout,
                user_agent=args.user_agent,
            )
        payload = build_payload(conjunctions, fetched_utc=now, source=DEFAULT_SOURCE)
        json.dumps(payload, allow_nan=False)
    except ParseValidationError as exc:
        print(f"ERROR: SOCRATES parse/validation failed: {exc}", file=sys.stderr)
        return 1
    except ValueError as exc:
        print(f"ERROR: JSON serialization validation failed: {exc}", file=sys.stderr)
        return 1

    if args.dry_run:
        summary = {
            "dry_run": True,
            "schema": payload["schema"],
            "fetched_utc": payload["fetched_utc"],
            "source": payload["source"],
            "count": payload["count"],
            "closest": payload["conjunctions"][0] if payload["conjunctions"] else None,
        }
        print(json.dumps(summary, indent=2, allow_nan=False))
        return 0

    _atomic_write_json(args.out, payload)
    print(f"WROTE: {args.out} ({payload['count']} upcoming conjunctions, fetched {payload['fetched_utc']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
