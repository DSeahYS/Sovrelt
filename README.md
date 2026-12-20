# Sovrelt

Pronounced `sov-RELT` (Sovereign + Orbital Belt / Velocity). Headquartered in Singapore.

Sovrelt builds ITAR-free autonomous flight software, digital verification twins, and modular edge AI hardware concepts for smallsat constellations across the Equatorial and Asia-Pacific orbital belt. Our technical focus is the vehicle- and swarm-level closed-loop guidance, navigation, and control (GNC) layer: separating AI perception and tasking from a deterministic Model Predictive Control (MPC) and rule-based safety shield.

## Public repository contents

| Path | Description |
| --- | --- |
| [brand/one-pager-teaser.md](brand/one-pager-teaser.md) | Non-confidential overview of the problem, four-layer stack, and safety architecture. |
| [brand/tokens.json](brand/tokens.json) | Brand color and typography tokens (`#0B0F17`, `#CBD5E1`, `#06B6D4`). |
| [docs/open-source-stack-and-licenses.md](docs/open-source-stack-and-licenses.md) | Permissive aerospace open-source catalog and copyleft/non-commercial license traps. |
| [products/twin/README.md](products/twin/README.md) | Clean-room `Sovrelt Twin` Phase 0 Python simulation, deterministic safety shield, tests, and 100-seed benchmark results. |
| [products/twin/architecture-spec.md](products/twin/architecture-spec.md) | Typed domain model, module isolation diagram, and benchmark verification criteria. |
| [site/index.html](site/index.html) | Zero-build Vantablack flagship showcase with cinema Earth hero, mission configurator, product suite, and exploded isometric 4-layer stack (`/`). |
| [site/lab/index.html](site/lab/index.html) | Dedicated Verification Lab hosting the interactive Shield Sandbox and verified benchmark tables (`/lab/`). |
| [site/console/index.html](site/console/index.html) | Static 3D CesiumJS replay console reading bundled telemetry JSON (`/console/`). |

## Deployment (`site/` and `products/twin/`)

The `site/` directory deploys directly with zero build step on Vercel or Cloudflare Pages (target domain `https://sovrelt.ai`). The live FastAPI simulation server in `products/twin/` also includes a Vercel Python entrypoint (`app:app`).

| Target | Root Directory | Build / Preset | Notes |
| --- | --- | --- | --- |
| Flagship showcase (`/`), Verification Lab (`/lab/`), and static replay console (`/console/`) | `site` | Vercel: **Other** (blank build/output) | Zero-404 static JSON replay; security and cache headers in `site/vercel.json` and `site/_headers`. |
| Live FastAPI Twin console | `products/twin` | Vercel: **Python** (`[tool.vercel] entrypoint = "app:app"`) | Installs `numpy`, `scipy`, `sgp4`, `fastapi` from `pyproject.toml`. |

## Four-layer stack

1. **Sovrelt Twin.** Ground V&V digital twin and hardware-in-the-loop (HIL) workbench for testing swarm autonomy, conjunction avoidance, comms blackouts, and safety envelopes before launch.
2. **Sovrelt Core.** Bus-agnostic onboard autonomy middleware enforcing deterministic safety invariants over decentralized cross-cueing and collision avoidance.
3. **Sovrelt Node.** Low-SWaP (`<1.5 kg`, `<10W`) drop-in edge-AI hardware kit concept built around partner-supplied rad-tolerant electronics and optical SDA sensors.
4. **Sovrelt Cloud.** Ground-in-the-loop command portal for behavioral envelopes and anonymized orbital traffic intelligence.

## Phase 0 verified 100-seed benchmark (`Sovrelt Twin`)

100 seeded 6-hour Near-Equatorial Orbit trials (`dt = 30.0 s`, 5 satellites: `SAR-1`, `RF-2`, `OPT-1`, `OPT-2`, `OPT-3`, ~70% correlated tropical cloud cover; `pytest` 10/10 passed; determinism SHA-256 match on seed `42`: `4396a4e6aef442a135401a5a67bd83a34d7895b68998f79cd84c7907aadfa98d`).

| Arm | Usable imagery % | Captures attempted | Unique events captured | Median / P95 latency (s) | Wasted downlink (MB) | Delta-v (m/s) | Invariant violations | Max shield P99 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `A_UNCUED` | 22.8% | 268.0 | 0.19 | n/a | 2483.88 | 0.555 | 0 | 0.0114 |
| `B_GROUND_PASS` | 25.2% | 11.59 | 2.86 | 208.2 / 228.2 | 104.76 | 0.555 | 0 | 0.0108 |
| `C_DECENTRALIZED` | 83.8% | 5.98 | 5.01 | 201.1 / 226.4 | 11.64 | 0.555 | 0 | 0.0107 |

Additional verified ground V&V GNC benchmarks in [products/twin/benchmarks/gnc-mpc-wcet.json](products/twin/benchmarks/gnc-mpc-wcet.json): 12-step `qoco` HCW SOCP MPC (`0.4366 ms` med, `0.5546 ms` p99, `100.0%` feasible), 6-DOF MEKF + RTS (`3.46x` blackout RMS reduction), and CARA `Pc` Foster/Chan sizing (`3.7047e-3 -> 9.79e-8`).

## Quickstart

Requires Python 3.12+ with `numpy`, `scipy`, `sgp4`, and `pytest`.

```powershell
cd products/twin
python -m pytest -v
$env:PYTHONPATH = "src"
python -m sovrelt_twin.cli serve --host 127.0.0.1 --port 8765
python -m sovrelt_twin.cli benchmark --seeds 100 --hours 6 --out benchmarks/phase0-100seed-summary.json
python -m sovrelt_twin.cli replay --seed 42 --hours 6 --arm C --czml benchmarks/seed42-armC.czml
```
