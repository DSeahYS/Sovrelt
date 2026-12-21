from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from sovrelt_twin.server import create_app

TWIN_ROOT = Path(__file__).resolve().parents[1]
VIEWER_ROOT = TWIN_ROOT / "viewer"
BANNED_VIEWER_STRINGS = (
    "nyx",
    "yamcs",
    "poliastro",
    "acado",
    "cosmos",
    "BEGIN PRIVATE KEY",
)


def _client() -> TestClient:
    return TestClient(create_app())


def test_health_and_benchmark_summary() -> None:
    client = _client()
    r_health = client.get("/api/health")
    assert r_health.status_code == 200
    body = r_health.json()
    assert body["status"] == "ok"
    assert body["backend"] == "scipy-slsqp+analytical"
    assert body["version"] == "0.1.0"

    r_bench = client.get("/api/benchmark-summary")
    assert r_bench.status_code == 200
    bench = r_bench.json()
    assert bench["num_seeds"] == 100
    assert len(bench["arms"]) == 3


def test_simulate_arm_c_bundle_contract_and_size() -> None:
    client = _client()
    resp = client.post("/api/simulate", json={"seed": 42, "arm": "C", "hours": 6.0})
    assert resp.status_code == 200
    raw = resp.content
    assert len(raw) < 1_000_000

    data = json.loads(raw)
    required_keys = {
        "report",
        "czml",
        "timeline",
        "events",
        "cues",
        "verdicts",
        "cloud_grid",
        "ground_stations",
        "envelope",
        "sat_specs",
        "backend",
    }
    assert required_keys.issubset(data.keys())
    assert data["report"]["invariant_violations"] == 0
    assert len(data["timeline"]) == 361
    assert data["timeline"][0]["t_s"] == 0.0
    assert data["timeline"][-1]["t_s"] == 21600.0
    assert len(data["cloud_grid"]["values"]) == 16
    assert len(data["cloud_grid"]["values"][0]) == 72
    assert len(data["sat_specs"]) == 5
    assert data["czml"][0]["id"] == "document"


def test_simulate_faults_and_custom_envelope() -> None:
    client = _client()
    r_faults = client.post(
        "/api/simulate",
        json={
            "seed": 7,
            "arm": "C",
            "hours": 6.0,
            "faults": ["ADVERSARIAL_PROPOSAL", "SEU_WATCHDOG"],
        },
    )
    assert r_faults.status_code == 200
    fault_data = r_faults.json()
    assert fault_data["report"]["invariant_violations"] == 0
    assert fault_data["report"]["watchdog_recoveries"] >= 1
    assert any(
        "WATCHDOG_SEU_SAFE_HOLD" in v["violated_codes"] for v in fault_data["verdicts"]
    )
    assert any(v["decision"] in ("CLAMPED", "REJECTED") for v in fault_data["verdicts"])

    r_env = client.post(
        "/api/simulate",
        json={
            "seed": 42,
            "arm": "C",
            "hours": 6.0,
            "envelope": {"conjunction_floor_m": 1400, "min_soc_pct": 30},
        },
    )
    assert r_env.status_code == 200
    env_data = r_env.json()
    assert env_data["envelope"]["conjunction_floor_m"] == 1400.0
    assert env_data["envelope"]["min_soc_pct"] == 30.0
    assert env_data["report"]["invariant_violations"] == 0

    r_bad = client.post(
        "/api/simulate",
        json={"seed": 42, "arm": "C", "faults": ["NOT_A_REAL_FAULT"]},
    )
    assert r_bad.status_code == 422


def test_static_viewer_served_and_hygiene_clean() -> None:
    client = _client()
    r_index = client.get("/")
    assert r_index.status_code == 200
    assert "SOVRELT" in r_index.text

    r_tokens = client.get("/tokens.css")
    assert r_tokens.status_code == 200
    assert "#000000" in r_tokens.text

    r_css = client.get("/styles.css")
    assert r_css.status_code == 200
    assert "var(--bg-void, #000000)" in r_css.text

    files = sorted(p for p in VIEWER_ROOT.rglob("*") if p.is_file())
    expected_names = {
        "app.js",
        "astro.js",
        "bplane.js",
        "charts.js",
        "earth-data.js",
        "gantt.js",
        "globe.js",
        "index.html",
        "layers3d.js",
        "live.js",
        "palette.js",
        "parsers.js",
        "styles.css",
        "tokens.css",
    }
    assert {p.name for p in files} == expected_names
    assert len(files) == len(expected_names)
    for path in files:
        text = path.read_text(encoding="utf-8")
        lowered = text.lower()
        for banned in BANNED_VIEWER_STRINGS:
            assert banned.lower() not in lowered, f"Banned string '{banned}' found in {path.name}"
