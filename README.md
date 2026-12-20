# Sovrelt

Pronounced `sov-RELT` (Sovereign + Orbital Belt / Velocity). Headquartered in Singapore.

Sovrelt builds ITAR-free autonomous flight software, digital verification twins, and deterministic safety infrastructure for smallsat constellations across the Equatorial and Asia-Pacific orbital belt. The core design separates probabilistic autonomy and AI perception from a deterministic convex optimization layer and rule-based safety shield so nothing commands a thruster without clearing explicit, auditable envelopes.

This repository is the public-safe showcase and clean-room simulation mirror containing the zero-build web suite (`site/`) and the standalone `Sovrelt Twin` Python package (`products/twin/`).

## Public repository map

| Path | Contents |
| --- | --- |
| [site/index.html](site/index.html) | Flagship showcase (`/`): Vantablack hero, architecture thesis, mission configurator, product suite, and exploded isometric 4-layer stack (`Twin -> Core -> Node -> Cloud`). |
| [site/who/index.html](site/who/index.html) | Clean-room principal systems architect dossier (`/who/`), public artifacts, and links to RFC-001 and Sovrelt Bench. |
| [site/rfc/001/index.html](site/rfc/001/index.html) | Interactive specification for RFC-001 (`Sovrelt-ROW` v1, 256-byte ISL wire format), clickable 26-field bitfield inspector, consensus-freeze FSM, and copyable C/FPP definitions (`/rfc/001/`). |
| [site/lab/index.html](site/lab/index.html) | Verification Lab (`/lab/`): Shield Sandbox, swarm FDIR comparison, 6 adversarial presets, Orbital Compute G4 storm telemetry, methodology/residuals drawer, and client-side WebCrypto audit verifier. |
| [site/console/index.html](site/console/index.html) | Static 3D replay console (`/console/`): CesiumJS `1.148.1` (Ion disabled) with Earth-fixed inertial view, `RIC RELATIVE` tracking, 3-sigma reachability tubes, TCAS handshake ticker, and 2D Canvas fallback. |
| [site/bench/index.html](site/bench/index.html) | Public sortable adversarial benchmark leaderboard (`/bench/`) backed by [site/data/bench-v0.1.json](site/data/bench-v0.1.json) and the Draft 2020-12 submission schema [site/data/bench-submission-schema.json](site/data/bench-submission-schema.json). |
| [products/twin/README.md](products/twin/README.md) | Clean-room `Sovrelt Twin` simulation overview, benchmark commands, and baseline metrics. |
| [products/twin/architecture-spec.md](products/twin/architecture-spec.md) | Typed domain model, module isolation diagram, and verification criteria for `Sovrelt Twin`. |
| [brand/one-pager-teaser.md](brand/one-pager-teaser.md) | Non-confidential teaser covering the four-layer stack and safety architecture. |
| [brand/tokens.json](brand/tokens.json) | Source visual design tokens (`#0B0F17`, `#CBD5E1`, `#06B6D4`). |
| [docs/open-source-stack-and-licenses.md](docs/open-source-stack-and-licenses.md) | Permissive aerospace open-source catalog and excluded copyleft/non-commercial license traps. |

## Four-layer architecture

1. **Sovrelt Twin.** Clean-room ground V&V digital twin for testing swarm autonomy, conjunction avoidance, swarm FDIR, space-weather drag envelopes, and communications blackouts before launch.
2. **Sovrelt Core.** Bus-agnostic onboard autonomy hypervisor separating untrusted planners from a deterministic SOCP safety shield, watchdog, and consensus-freeze authority.
3. **Sovrelt Node.** Low-SWaP (`<1.5 kg`, `<10 W`) drop-in edge-AI hardware module concept built around partner-supplied electronics and optical space domain awareness (SDA) sensors.
4. **Sovrelt Cloud.** Ground-in-the-loop clearinghouse concept for behavioral envelopes, tamper-evident logs, and anonymized orbital traffic intelligence.

## Web verification surfaces (`site/`)

All six routes are static HTML, CSS, and ES modules with zero build step and zero external Cesium Ion requests.

- **Zero-latency `/` stack fallback.** Inline SVG schematics render `01 TWIN -> 02 CORE -> 03 NODE -> 04 CLOUD` before `anatomy-stack.js` hydrates, and synchronous UTC clocks avoid `--:--:--` paint flashes.
- **Client-side Insurer Audit Verifier (`/lab/`).** Uses WebCrypto `crypto.subtle.digest('SHA-256')` and `crypto.subtle.verify('Ed25519')` (when supported by the browser engine) to independently check canonical JSON encoding (`ecmascript-json-sorted-keys-compact`), recompute `envelope_commitment_hex` from `payload.envelope`, verify `dual_signed_receipt` signatures and commit hashes, and enforce strict finite numeric convex bounds (`issued_dv_ms`, `koz_floor_m >= env.conjunction_floor_m`, `Math.abs(issued_slew_rate_deg_s) <= max_slew_deg_s`, `min_tca_caz_clearance_m > 0`, `invariant_violations === 0`). A one-click `TAMPER 1 BYTE` control mutates `issued_dv_ms` by `+0.001 m/s` and triggers `TAMPER DETECTED // VERIFICATION REJECTED`.
- **Honest cryptographic key labeling.** Exported sample bundles use deterministic demo Ed25519 seeds (`key_origin: "deterministic-demo-seed"`). The verifier displays `VERIFIED // HASH + DEMO ED25519 (NON-PRODUCTION KEY)` when demo signatures pass, or `INTEGRITY OK // SHA-256 + BOUNDS (NO SIG PROOF)` when signatures are absent or unsupported in the browser. It never claims a signed insurance policy or underwriting approval.
- **Six interactive `/lab/` presets.** `ephemeris_bias`, `star_tracker_blind_90s`, `thruster_loe_40`, `solar_storm_g4`, `dual_operator_tcas`, and `orbital_compute_g4_storm` each produce distinct SHA-256 audit digests and side-by-side comparison metrics.
- **Interactive `/rfc/001/` inspector.** Reads [site/data/rfc-001-wire-schema.json](site/data/rfc-001-wire-schema.json) (`26` contiguous fields, `0..255` bytes, zero gaps/overlaps) and maps each clicked field to byte offsets, bit widths, C struct fields, and FPP types.
- **3D `/console/` replay.** Loads bundled telemetry JSON and CZML (`seed42-armC.czml`, `tcas-dual-op.czml`) with self-hosted imagery and a 2D Canvas fallback. Supports switching between the 5-satellite equatorial swarm and Dual-Operator Space TCAS (`cooperative`, `silent`, `spoofed`), toggling `INERTIAL` vs `RIC RELATIVE`, inspecting 3-sigma reachability tubes (`TUBE-OP-A-TCA`, `TUBE-OP-B-TCA`), and scrubbing synchronized 256-byte handshake rows.
- **Static payload footprint.** `site/data/` contains `21` generated JSON/CZML artifacts totaling `3.37 MB` raw (`0.454 MB` gzipped).
- **Hardware telemetry slot.** The optional FlatSat pill on `/` stays hidden (`<meta name="flatsat-metrics" content="pending" />`) and `site/data/flatsat-metrics.json` is intentionally absent until a real embedded ARM soak runs.

## RFC-001 (`Sovrelt-ROW` v1) wire summary

The `Sovrelt-ROW` protocol defines a fixed 256-byte big-endian CCSDS-framed packet for autonomous multi-operator right-of-way negotiation during ground blackouts. Full interactive schema lives in [site/data/rfc-001-wire-schema.json](site/data/rfc-001-wire-schema.json) and `/rfc/001/`.

| Region | Byte range | Size | Purpose |
| --- | --- | --- | --- |
| CCSDS Primary Header | `0..5` | `6 B` | APID `0x401` (`ROW_PROPOSAL_TC`) or `0x402` (`ROW_COMMIT_TM`), sequence count, packet length. |
| Control & Identifiers | `6..55` | `50 B` | Version/phase (`PROPOSAL`, `COUNTER_BID`, `COMMIT`, `ABORT_SAFE_HOLD`), FDIR flags, `session_id`, Unix `epoch_t_ms`, operator/peer 16-byte tags. |
| Kinematics & Maneuver Bid | `56..159` | `104 B` | ECI position/velocity (`double[3]`), diagonal covariance (`float[3]`), `tca_s`, `predicted_miss_m`, `koz_radius_m`, RIC delta-v bid, fuel remaining/weight, max single burn, peer split ratio, `solve_time_us`. |
| Commitment & Nonce | `160..189` | `30 B` | 16-byte `envelope_commitment` (canonical SHA-256 prefix), `nonce_u64`, 6 reserved bytes. |
| Signature | `190..253` | `64 B` | Ed25519 signature over signed bytes `0..189`. |
| Trailer | `254..255` | `2 B` | CRC-16/CCITT frame integrity check. |

Dual-signed compliance receipts bind both `COMMIT` frames plus canonical metadata under domain separator `v1:domain+commit_a+commit_b+canonical_metadata`. In the current public sample bundle, `envelope_commitment_hex` matches across top-level bundle, payload, and `SHA-256(canonical(payload.envelope))[:32]`: `1ea10e12fddcc62a85c39aa9b84a5f61`.

## `Sovrelt Twin` module layout (`products/twin/`)

All modules in this public package run standalone with zero dependency on closed or private packages.

| Module | Responsibility |
| --- | --- |
| `src/sovrelt_twin/models.py` | Shared dataclasses, fault enums (`SHARED_EPHEMERIS_BIAS`, `THRUSTER_LOE_40PCT`, `STAR_TRACKER_BLIND_90S`, `STALE_ISL_PACKET`, etc.), report and telemetry types. |
| `src/sovrelt_twin/orbits.py` | J2 RK4 Cowell propagator, differential drag / equal-RAAN drift mode (`propagate_j2_with_drift`), and oblique GSD helper (`oblique_gsd_m`). |
| `src/sovrelt_twin/space_weather.py` | Offline NOAA SWPC public-schema parser (`Kp` and `>=10 MeV` proton flux) mapping storm scale (`G0`–`G5`) to drag cone multipliers and watchdog polling intervals. |
| `src/sovrelt_twin/environment.py` | Ground station visibility, equatorial cloud-cover grid, and adversarial fault injection hooks. |
| `src/sovrelt_twin/autonomy.py` | Decentralized task allocation, slew settling dead-time gating, and `PayloadThermalState` cold/warm-standby/active power-latency curves. |
| `src/sovrelt_twin/fdir.py` | Swarm consensus FDIR (`NOMINAL`, `LOCAL_ISOLATED`, `GLOBAL_BIAS_DECOUPLED`, `CONSENSUS_FREEZE`) separating coherent multi-craft reference bias from single-craft faults. |
| `src/sovrelt_twin/shield.py` | Deterministic `SafetyShield` convex projection with hard keep-out cones, fuel reserve floor, thermal ceilings, and `CONSENSUS_FREEZE` safe-orbit holds. |
| `src/sovrelt_twin/solvers.py` | Solver backends (`qoco-socp`, `osqp-qp`, `scipy-slsqp+analytical`) and WCET benchmarking utilities. |
| `src/sovrelt_twin/mpc.py` | 12-step HCW SOCP model predictive control solver (`qoco-socp-mpc`). |
| `src/sovrelt_twin/estimation.py` | 6-DOF MEKF attitude estimator and RTS smoother across sensor blackout windows. |
| `src/sovrelt_twin/cara.py` | Conjunction assessment probability of collision (`Pc`) via Foster and Chan formulations with avoidance delta-v sizing. |
| `src/sovrelt_twin/moonshot_scenarios.py` | `DUAL_OPERATOR_TCAS` (outer SCP tightening loop + 3-sigma HCW reachability tubes + silent/spoofed fallbacks), `ORBITAL_COMPUTE_G4_STORM` (`DEB-G4-X01` crossing threat + thermal/drag co-scheduler), `build_bench_v01()`, and Draft 2020-12 submission schema builder. |
| `src/sovrelt_twin/simulator.py` | Seeded multi-arm closed-loop simulation runner (`A_UNCUED`, `B_GROUND_PASS`, `C_DECENTRALIZED`). |
| `src/sovrelt_twin/era5.py` | Optional ERA5 NetCDF cloud-grid loader (`xarray` + `netCDF4`). |
| `src/sovrelt_twin/server.py` & `app.py` | FastAPI live simulation server and Vercel Python entrypoint (`app:app`). |
| `src/sovrelt_twin/cli.py` | Command-line interface (`serve`, `benchmark`, `replay`). |
| `viewer/` | Standalone copy of the 3D replay console UI synced with `site/console/`. |

## Verified benchmark results

Every metric below comes directly from the committed JSON artifacts under `site/data/` and `products/twin/benchmarks/`.

### 1. Phase 0 equatorial cross-cueing (`100` seeds, `6 h`, `dt = 30 s`)

Constellation: `SAR-1`, `RF-2`, `OPT-1`, `OPT-2`, `OPT-3` at ~550 km near-equatorial orbit with ~70% correlated tropical cloud cover. Seed `42` Arm C determinism SHA-256: `4396a4e6aef442a135401a5a67bd83a34d7895b68998f79cd84c7907aadfa98d`. Source: [site/data/phase0-100seed-summary.json](site/data/phase0-100seed-summary.json).

| Arm | Usable imagery | Captures (usable / attempted) | Unique events | Median / P95 latency (s) | Wasted downlink (MB) | Delta-v (m/s) | Violations | Max shield P99 (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `A_UNCUED` | `22.76%` | `61.01 / 268.0` | `0.19` | n/a | `2483.88` | `0.555` | `0` | `0.0114` |
| `B_GROUND_PASS` | `25.22%` | `2.86 / 11.59` | `2.86` | `208.2 / 228.2` | `104.76` | `0.555` | `0` | `0.0108` |
| `C_DECENTRALIZED` | `83.84%` | `5.01 / 5.98` | `5.01` | `201.1 / 226.4` | `11.64` | `0.555` | `0` | `0.0107` |

### 2. Multi-threat solver WCET (`500` iterations, seed `42`)

Source: [site/data/solver-wcet.json](site/data/solver-wcet.json). Kept separate from `monte-carlo-100seed` rows inside `bench-v0.1.json` under `solver_wcet_reference`.

| Backend | Median (ms) | P95 (ms) | P99 (ms) | Max (ms) | Feasible rate | Max diff vs SOCP (m/s) |
| --- | --- | --- | --- | --- | --- | --- |
| `qoco-socp` | `0.1975` | `0.3449` | `0.4074` | `0.4494` | `100.0%` | `0.0` |
| `osqp-qp` | `0.4583` | `0.6357` | `0.8673` | `1.8025` | `100.0%` | `4.84e-6` |
| `scipy-slsqp+analytical` | `0.3815` | `0.9140` | `2.6305` | `3.9285` | `100.0%` | `0.3245` |

### 3. GNC, attitude estimation, and CARA `Pc`

Source: [site/data/gnc-mpc-wcet.json](site/data/gnc-mpc-wcet.json).

- **12-step HCW SOCP MPC (`qoco-socp-mpc`, `100` iters):** `0.4366 ms` median, `0.5546 ms` P99, `0.6933 ms` max, `100.0%` feasible, `1.10e-9` max dynamics residual, `0.0 m` max KOZ violation.
- **6-DOF MEKF + RTS (`300 s`, `dt = 0.2 s`, `90 s` blackout `[100, 190] s`):** active RMS `0.0111°` (MEKF) / `0.0069°` (RTS); blackout RMS `0.4712°` (MEKF) / `0.1361°` (RTS), a `3.46x` blackout RMS reduction; final gyro bias error `0.00367°/s`.
- **CARA `Pc` sizing (`HBR = 20 m`, `TCA = 3600 s`, target `1e-7`):** Foster `3.7047e-3` vs Chan `3.7056e-3` (`2.33e-4` rel diff); `0.2493 m/s` avoidance burn increases miss from `150.0 m` to `1016.9 m`, cutting `Pc` to `9.79e-8`.

### 4. Dual-Operator Space TCAS (`DUAL_OPERATOR_TCAS`, seed `42`)

Operator A (Equatorial EO) and Operator B (high-area-to-mass Orbital AI Compute) converge to `120.0 m` nominal miss during a Singapore GS blackout. An outer 5-iteration SCP loop tightens uncertainty margins on the post-burn propagated state for strict `> 0.0 m` 3-sigma tube clearance, returning explicit `SAFE_HOLD_INFEASIBLE` when dispersion exceeds fixed thruster caps (for example `sigma_pos_m = 15, sigma_exec_frac = 0.25` or `sigma_pos_m = 80 / 120`) instead of crashing or issuing an unsafe burn.

| Peer mode | Pre / Post miss (m) | 3-sigma tube clearance (m) | Total delta-v (m/s) | Time to isolate (s) | Stale/rejected packets | Violations | Backend |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `cooperative` | `120.0 / 1437.0` | `+89.6` | `0.744` | `None` | `0` | `0` | `qoco-socp-mutual-split` |
| `silent` | `120.0 / 1490.0` | `+90.9` | `0.774` | `3.0` | `0` | `0` | `qoco-socp-unilateral` |
| `spoofed` | `120.0 / 1490.0` | `+90.9` | `0.774` | `4.0` | `1` | `0` | `qoco-socp-unilateral` |

### 5. Orbital Compute G4 storm (`ORBITAL_COMPUTE_G4_STORM`, offline NOAA SWPC schema)

Uses deterministic offline fixture `noaa_swpc_sample.json` (`G4`: `Kp = 8.33`, `1450 pfu`, `2.0x` drag cone multiplier, `5.0 s` watchdog polling, `2000 m` effective KOZ) and a J2-propagated crossing secondary object (`DEB-G4-X01`) exercised through `SafetyShield.evaluate()` across `11` steps (`CLAMPED`, `CONJUNCTION_CORRIDOR`).

| Metric | Unshielded (100% local / unfeathered) | Shielded (throttle + offload + feather + SOCP) |
| --- | --- | --- |
| Peak core temperature (ceiling `55.0 C`) | `69.58 C` | `53.5 C` (`peer 52.3 C`) |
| Altitude loss (hard floor `120.0 m`) | `187.29 m` | `56.187 m` (`131.103 m` saved) |
| Effective compute throughput | `36.46%` (`66/181`) | `100.0%` (`181/181`, `20.0%` ISL offload) |
| Thermal / altitude / conjunction violations | `115 / 65 / 1` (`181` total) | `0 / 0 / 0` (`0` total) |

### 6. Sovrelt Bench v0.1 (`site/data/bench-v0.1.json`)

Outcome-only SHA-256 (excludes live wall-clock `perf_counter()` timings): `06fcc8e287e3240c4363f5a276e1faf041643f0c709942386318af3b56d06a38`.

| Scenario | Ground-Pass / Analytical Baseline | Shield-Active / Unshielded Comparison | Sovrelt Core |
| --- | --- | --- | --- |
| `nominal_phase0_100seed` (`monte-carlo-100seed`) | `25.22%` (`2.86/11.59`), `0` viol, `0.0108 ms` | `22.76%` (`61.01/268.0`), `0` viol, `0.0114 ms` (`A_UNCUED`, shielded) | `83.84%` (`5.01/5.98`), `0` viol, `0.0107 ms` |
| `shared_ephemeris_bias` (`deterministic-sim-single-seed`) | `0.00%` (`0/9`), `100%` FP, `2.400 m/s`, `0` viol | `100.00%` (`2/2`), `100%` FP, `2.400 m/s`, `0` viol (no consensus FDIR) | `100.00%` (`6/6`), `0%` FP, `0.000 m/s`, `0` viol |
| `star_tracker_blind_90s` (`deterministic-sim-single-seed`) | `25.00%` (`3/12`), `0%` FP, `0` viol | `100.00%` (`6/6`), `0%` FP, `0` viol (no consensus FDIR) | `100.00%` (`6/6`), `0%` FP, `0` viol |
| `thruster_loe_40` (`deterministic-sim-single-seed`) | `25.00%` (`3/12`), `0%` FP, `0` viol | `100.00%` (`6/6`), `0%` FP, `0` viol (no consensus FDIR) | `100.00%` (`6/6`), `0%` FP, `0` viol |
| `dual_operator_tcas` (`qoco-mutual-split` / `analytical-unmitigated`) | `0.00%` (`0/1`), `1` viol (analytical) | `0.00%` (`0/1`), `1` viol (analytical) | `100.00%` (`1/1`), `0` viol, `0.744 m/s`, `0.3358 ms` (`n=1`) |
| `orbital_compute_g4_storm` (`g4-coupled-sim` / `analytical-unmitigated`) | `0.00%` (`0/181`), `100%` FP, `0` viol (analytical safe-hold) | `36.46%` (`66/181`), `181` viol (unshielded 100% GPU) | `100.00%` (`181/181`), `0` viol, `0.4892 ms` (`n=11`) |

External labs can validate submissions against the Draft 2020-12 schema in [site/data/bench-submission-schema.json](site/data/bench-submission-schema.json), which binds `target_bench_hash_sha256`, `num_seeds`, `latency_sample_count`, optional uncertainty fields, and an enum-constrained `data_origin`.

### 7. Propagator cross-check residuals (`SAR-1`, 550 km equatorial)

Source: [site/data/propagator-residuals.json](site/data/propagator-residuals.json). Compared against locally installed `brahe 1.10.0` (MIT) and `sgp4 2.25` (MIT). `Orekit` and `Basilisk` are marked `installed: false` until Linux/Docker CI runs them.

| Horizon | Comparison | Max pos err (m) | Max vel err (m/s) |
| --- | --- | --- | --- |
| `24h` (`dt = 60 s`, `5.43 ms`) | `brahe` J2 (Brouwer-Lyddane init) | `13,881.557` | `15.072` |
| `24h` (`dt = 60 s`) | `sgp4` (Kozai-matched mean motion) | `12,261.275` | `13.054` |
| `24h` (`dt = 60 s`) | `sgp4` (direct `build_sgp4_satrec` Keplerian `n`) | `884,096.578` | `968.493` |
| `7d` (`dt = 300 s`, `5.99 ms`) | `brahe` J2 (Brouwer-Lyddane init) | `60,254.662` | `65.691` |
| `7d` (`dt = 300 s`) | `sgp4` (Kozai-matched mean motion) | `47,116.839` | `50.636` |
| `7d` (`dt = 300 s`) | `sgp4` (direct `build_sgp4_satrec` Keplerian `n`) | `5,978,163.593` | `6,545.913` |

## Quickstart

Requires Python `3.12+` (verified on `3.13.5`).

```powershell
# 1. Run standalone Sovrelt Twin tests (69 passed)
cd products/twin
pip install -e ".[dev,solvers,astro]"
python -m pytest -v

# 2. Run the FastAPI Twin console locally
$env:PYTHONPATH = "src"
python -m sovrelt_twin.cli serve --host 127.0.0.1 --port 8765

# 3. Reproduce the 100-seed Monte Carlo summary or a single-seed CZML replay
python -m sovrelt_twin.cli benchmark --seeds 100 --hours 6 --out benchmarks/phase0-100seed-summary.json
python -m sovrelt_twin.cli replay --seed 42 --hours 6 --arm C --czml benchmarks/seed42-armC.czml

# 4. Serve the static 6-route web suite locally
cd ../..
python -m http.server 8770 --directory site
```

Optional extras in [products/twin/pyproject.toml](products/twin/pyproject.toml): `server` (`fastapi`, `uvicorn`), `solvers` (`qoco>=0.3`, `osqp>=1.0`), `astro` (`brahe>=1.10`), `era5` (`xarray`, `netCDF4`), and `dev` (`pytest`, `httpx>=0.27`, `brahe>=1.10`, `qoco>=0.3`, `osqp>=1.0`).

## Deployment

| Target | Root directory | Build / preset | Notes |
| --- | --- | --- | --- |
| Static showcase, `/who/`, `/rfc/001/`, `/lab/`, `/console/`, `/bench/` | `site` | Vercel / Cloudflare Pages: **Other** (no build step) | Deployed at `https://sovrelt-site.vercel.app/`. Security and caching headers live in `site/vercel.json` and `site/_headers`. |
| Live FastAPI Twin server | `products/twin` | Vercel: **Python** (`[tool.vercel] entrypoint = "app:app"`) | Serves live simulation endpoints alongside bundled viewer assets. |

## Scope, verification boundaries, and open work

To avoid overclaiming, the following items are explicitly **not** claimed complete in this public mirror:

- **Private / non-mirror components.** Only `site/` and standalone `products/twin/` live in this public repository; internal venture docs, hardware-loop bridges importing other layers, and private packages remain outside this repo.
- **Native C, CBMC, FPP, and WebAssembly CI.** Static solver compilation (`gcc -O3 -Wall -Werror`, `nm -u` zero-malloc check), CBMC bounded model checking, `fpp-check`, and Emscripten WASM compilation for the `/lab/` live C worker are pending Linux CI runners.
- **External propagator cross-checks.** `Orekit` and `Basilisk` comparisons are not included yet (deferred to Linux/Docker CI).
- **Physical ARM FlatSat hardware.** No embedded ARM silicon telemetry is committed. `#flatsatTelemetryPill` on `/` stays hidden until a 72-hour hardware-in-the-loop soak produces real target receipts.
- **Ed25519 keys.** Exported `dual_signed_receipt` artifacts in `site/data/` use deterministic demo seeds explicitly tagged `"key_origin": "deterministic-demo-seed"`. They verify cryptographic tamper detection mechanics, not production operator identity or insurance underwriting approval.

## Clean-room and license hygiene

See [docs/open-source-stack-and-licenses.md](docs/open-source-stack-and-licenses.md) for the verified permissive stack (`numpy`, `scipy`, `sgp4` MIT, `brahe` MIT, `qoco` BSD-3-Clause, `osqp` Apache-2.0, `CesiumJS` Apache-2.0) and explicitly excluded copyleft/non-commercial libraries (`nyx`, `yamcs`, `poliastro`, `acado`, `cosmos`).
