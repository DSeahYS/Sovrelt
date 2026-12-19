from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from sovrelt_twin.models import BehavioralEnvelope, BenchmarkArm, FaultType
from sovrelt_twin.shield import SHIELD_BACKEND
from sovrelt_twin.simulator import build_mission_bundle, run_monte_carlo, run_simulation
from sovrelt_twin.solvers import available_backends, default_backend

_ARM_MAP: dict[str, BenchmarkArm] = {
    "A": BenchmarkArm.A_UNCUED,
    "B": BenchmarkArm.B_GROUND_PASS,
    "C": BenchmarkArm.C_DECENTRALIZED,
}
_TWIN_ROOT = Path(__file__).resolve().parents[2]
_BENCHMARK_SUMMARY_PATH = _TWIN_ROOT / "benchmarks" / "phase0-100seed-summary.json"
_VIEWER_DIR = _TWIN_ROOT / "viewer"


class EnvelopeOverride(BaseModel):
    min_dv_reserve_ms: float | None = Field(default=None, ge=0.0, le=12.0)
    max_dv_per_orbit_ms: float | None = Field(default=None, ge=0.1, le=5.0)
    conjunction_floor_m: float | None = Field(default=None, ge=200.0, le=5000.0)
    sun_keepout_half_angle_deg: float | None = Field(default=None, ge=5.0, le=60.0)
    max_slew_deg_s: float | None = Field(default=None, ge=0.5, le=10.0)
    min_soc_pct: float | None = Field(default=None, ge=5.0, le=80.0)
    max_temp_c: float | None = Field(default=None, ge=25.0, le=85.0)


class SimulateRequest(BaseModel):
    seed: int = 42
    arm: Literal["A", "B", "C"] = "C"
    hours: float = 6.0
    faults: list[str] = Field(default_factory=list)
    envelope: EnvelopeOverride | None = None
    shield_backend: str | None = None


def _parse_faults(raw_faults: list[str]) -> tuple[FaultType, ...]:
    parsed: list[FaultType] = []
    for name in raw_faults:
        try:
            parsed.append(FaultType[name])
        except KeyError as exc:
            valid = ", ".join(ft.name for ft in FaultType)
            raise HTTPException(
                status_code=422,
                detail=f"Unknown fault '{name}'. Valid values: {valid}",
            ) from exc
    return tuple(dict.fromkeys(parsed))


def _build_envelope(override: EnvelopeOverride | None) -> BehavioralEnvelope:
    base = BehavioralEnvelope()
    if override is None:
        return base
    updates = override.model_dump(exclude_none=True)
    return replace(base, **updates) if updates else base


def create_app() -> FastAPI:
    app = FastAPI(title="Sovrelt Twin Mission Server", version="0.1.0")

    @app.get("/api/health")
    def health() -> dict[str, object]:
        return {
            "status": "ok",
            "backend": SHIELD_BACKEND,
            "version": "0.1.0",
            "available_backends": list(available_backends()),
            "default_compiled_backend": default_backend(),
        }

    @app.get("/api/benchmark-summary")
    def benchmark_summary() -> dict[str, object]:
        if _BENCHMARK_SUMMARY_PATH.exists():
            return json.loads(_BENCHMARK_SUMMARY_PATH.read_text(encoding="utf-8"))
        summary, _ = run_monte_carlo(seeds=range(10), duration_hours=6.0, dt_s=30.0)
        return summary.to_dict()

    @app.post("/api/simulate")
    def simulate(req: SimulateRequest) -> dict[str, object]:
        arm = _ARM_MAP[req.arm]
        hours = max(1.0, min(12.0, float(req.hours)))
        faults = _parse_faults(req.faults)
        envelope = _build_envelope(req.envelope)
        if req.shield_backend is not None and req.shield_backend not in available_backends():
            valid = ", ".join(available_backends())
            raise HTTPException(
                status_code=422,
                detail=f"Unknown or unavailable shield_backend '{req.shield_backend}'. Valid values: {valid}",
            )
        result = run_simulation(
            seed=req.seed,
            arm=arm,
            duration_hours=hours,
            dt_s=30.0,
            faults=faults,
            envelope=envelope,
            record_trace=True,
            shield_backend=req.shield_backend,
        )
        return build_mission_bundle(result)

    if _VIEWER_DIR.exists():
        app.mount("/", StaticFiles(directory=str(_VIEWER_DIR), html=True), name="viewer")

    return app


app = create_app()
