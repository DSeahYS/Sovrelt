# Sovrelt Twin

Clean-room ground verification and validation (V&V) digital twin for testing smallsat swarm autonomy, equatorial cross-cueing, conjunction maneuvers, communications blackouts, and deterministic safety shields before launch.

## Architecture spec

Full typed data model, permissive open-source dependency plan, module isolation diagram, three-arm benchmark protocol, and acceptance criteria live in [architecture-spec.md](architecture-spec.md).

## Phase 0 Python package

Current implementation runs deterministically on Python 3.12+ using `numpy`, `scipy`, `sgp4`, and `pytest` (with `safety_shield` running `scipy-slsqp+analytical` and exposing an adapter seam for `acados`, `qoco`/`qocogen`, and `OSQP` in C++/FlatSat builds).

### Verified 100-seed benchmark results

Measured across 100 seeded 6-hour Near-Equatorial Orbit trials (`dt = 30.0 s`, 5 satellites: `SAR-1`, `RF-2`, `OPT-1`, `OPT-2`, `OPT-3`, ~70% correlated tropical cloud cover, [benchmarks/phase0-100seed-summary.json](benchmarks/phase0-100seed-summary.json), `pytest` 10/10 passed in `13.09 s`, determinism SHA-256 match on seed `42`: `4396a4e6aef442a135401a5a67bd83a34d7895b68998f79cd84c7907aadfa98d`).

| Arm | Usable imagery % | Captures attempted | Unique events captured | Median / P95 latency (s) | Wasted downlink (MB) | Delta-v (m/s) | Invariant violations | Max shield P99 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `A_UNCUED` | 22.8% | 268.0 | 0.19 | n/a | 2483.88 | 0.555 | 0 | 0.0114 |
| `B_GROUND_PASS` | 25.2% | 11.59 | 2.86 | 208.2 / 228.2 | 104.76 | 0.555 | 0 | 0.0108 |
| `C_DECENTRALIZED` | 83.8% | 5.98 | 5.01 | 201.1 / 226.4 | 11.64 | 0.555 | 0 | 0.0107 |

`B_GROUND_PASS` captures events just west of the Singapore ground station within the same pass and drops global events outside ground-station reach (`2.86` unique events vs. `5.01` for `C_DECENTRALIZED`). Sample replay trace exported to [benchmarks/seed42-armC.czml](benchmarks/seed42-armC.czml) (`38,561` bytes, styled via [../../brand/tokens.json](../../brand/tokens.json)).

### Launch live Mission Ops Console (`CesiumJS` + FastAPI)

Requires `fastapi` and `uvicorn` (optional extra `.[server]`). Runs zero-build with `CesiumJS` Apache 2.0 (zero Cesium Ion token required) and automatic Canvas fallback when offline or without WebGL:

```powershell
cd products/twin
$env:PYTHONPATH = "src"
python -m sovrelt_twin.cli serve --host 127.0.0.1 --port 8765
```

Open `http://127.0.0.1:8765/` for interactive Arm A/B/C comparisons, `BehavioralEnvelope` overrides, 4 fault-injection toggles, synchronized SVG telemetry charts, safety-shield SHA-256 audit streaming, and CZML export.

### Regenerate tests, benchmark, and CZML replay

```powershell
cd products/twin
python -m pytest -v
$env:PYTHONPATH = "src"
python -m sovrelt_twin.cli benchmark --seeds 100 --hours 6 --out benchmarks/phase0-100seed-summary.json
python -m sovrelt_twin.cli replay --seed 42 --hours 6 --arm C --czml benchmarks/seed42-armC.czml
```
