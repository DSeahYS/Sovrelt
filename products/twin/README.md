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

## Compiled-C safety-shield WCET benchmark (500 multi-threat SOCPs)

Measured across 500 deterministic 1- to 3-threat conjunction projection problems (`seed=42`, [benchmarks/solver-wcet.json](benchmarks/solver-wcet.json), `qoco==0.3.2` `BSD-3-Clause`, `osqp==1.1.3` `Apache 2.0`):

| Backend | Median (ms) | P95 (ms) | P99 (ms) | Max (ms) | Feasible rate | Max diff vs SOCP (m/s) |
| --- | --- | --- | --- | --- | --- | --- |
| `qoco-socp` | 0.1975 | 0.3449 | 0.4074 | 0.4494 | 100.0% | 0.0 |
| `osqp-qp` | 0.4583 | 0.6357 | 0.8673 | 1.8025 | 100.0% | 4.84e-6 |
| `scipy-slsqp+analytical` | 0.3815 | 0.9140 | 2.6305 | 3.9285 | 100.0% | 0.3245 |

`src/sovrelt_twin/era5.py` loads Copernicus C3S `ERA5` total cloud cover (`tcc` / `total_cloud_cover`) from NetCDF-4 `.nc` (`xarray` + `netCDF4`) or `.npz` files with `[0, 360)` longitude wrap and CC-BY attribution.

## GNC stack (`mpc.py`, `estimation.py`, `cara.py`)

Measured via `python -m sovrelt_twin.cli bench-gnc --iters 100 --horizon 12 --seed 42 --out benchmarks/gnc-mpc-wcet.json` ([benchmarks/gnc-mpc-wcet.json](benchmarks/gnc-mpc-wcet.json), `brahe 1.10.0` `MIT` cross-checked against `orbits.py`):

| Module | Capability | Verified metric (`seed=42`) |
| --- | --- | --- |
| `src/sovrelt_twin/mpc.py` | 12-step receding-horizon HCW LVLH/RTN lossless-convexification SOCP (`qoco`) with KOZ separating hyperplanes | `0.4366 ms` med, `0.4884 ms` p95, `0.5546 ms` p99, `0.6933 ms` max, `100.0%` feasible, `1.10e-9` max dynamics residual, `0.0 m` max KOZ violation |
| `src/sovrelt_twin/estimation.py` | 6-DOF quaternion + 3-axis reaction-wheel RK4 dynamics, Joseph-form MEKF, backward RTS smoother | `90 s` star-tracker blackout RMS: MEKF `0.4712 deg` -> RTS `0.1361 deg` (`3.46x` reduction); active ST RMS `0.0111 deg` / `0.0069 deg` |
| `src/sovrelt_twin/cara.py` | 2D encounter B-plane Foster/Alfano quadrature, Chan analytical series, `qoco-socp` avoidance burn sizing | `Pc` initial `3.7047e-3` (Foster) vs `3.7056e-3` (Chan, rel diff `2.33e-4`); `0.2493 m/s` burn -> `9.79e-8` (`150.0 m` -> `1016.90 m`) |

### Launch live Mission Ops Console (`CesiumJS` + FastAPI)

Requires `fastapi` and `uvicorn` (optional extra `.[server]`). Runs zero-build with `CesiumJS` Apache 2.0 (zero Cesium Ion token required) and automatic Canvas fallback when offline or without WebGL:

```powershell
cd products/twin
$env:PYTHONPATH = "src"
python -m sovrelt_twin.cli serve --host 127.0.0.1 --port 8765
```

Open `http://127.0.0.1:8765/` for interactive Arm A/B/C comparisons, `BehavioralEnvelope` overrides, 4 fault-injection toggles, synchronized SVG telemetry charts, safety-shield SHA-256 audit streaming, and CZML export.

### Regenerate tests, benchmarks, ERA5 run, and CZML replay

```powershell
cd products/twin
python -m pytest -v
$env:PYTHONPATH = "src"
python -m sovrelt_twin.cli bench-solvers --iters 500 --out benchmarks/solver-wcet.json
python -m sovrelt_twin.cli benchmark --seeds 100 --hours 6 --shield-backend qoco-socp --out benchmarks/phase0-100seed-summary.json
python -m sovrelt_twin.cli replay --seed 42 --hours 6 --arm C --cloud-data path/to/era5_tcc.nc --czml benchmarks/seed42-armC.czml
```
