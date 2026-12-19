# Sovrelt Twin Phase 0 architecture spec

- **Status:** Phase 0 Clean-Room Implementation
- **Date:** 2026-12-19
- **Companion docs:** [README.md](README.md), [../../docs/open-source-stack-and-licenses.md](../../docs/open-source-stack-and-licenses.md), [../../brand/tokens.json](../../brand/tokens.json)

## 1. Objective

Deliver a reproducible, open-data simulation proving that decentralized onboard cross-cueing across 5 Near-Equatorial Orbit (NEO) satellites improves usable maritime imagery and cuts cue-to-capture latency under persistent tropical cloud cover (~70%) and regional ground-pass blackouts, with zero safety invariant violations.

## 2. Permissive dependency plan

Target production/FlatSat stack uses permissive licenses only (full catalog and excluded copyleft/non-commercial traps in [../../docs/open-source-stack-and-licenses.md](../../docs/open-source-stack-and-licenses.md)):

| Component | Target / reference package | License | Role |
| --- | --- | --- | --- |
| Phase 0 Python runtime | Python 3.12+, `numpy`, `scipy`, `sgp4`, `pytest` | PSF / BSD / MIT | Deterministic benchmark harness, J2 + SGP4 cross-check, SLSQP + analytical safety shield reference backend. |
| Orbital dynamics and FSW | `AVSLab/basilisk`, `AVSLab/bsk_rl`, `CS-SI/Orekit`, `brahe` | `ISC` / `MIT` / `Apache 2.0` | High-fidelity spacecraft dynamics, RL tasking patterns, and ephemeris cross-checks. |
| Embedded MPC / SOCP solvers | `acados/acados`, `qoco-org/qoco` + `qocogen`, `osqp/osqp` | `BSD-2` / `BSD-3` / `Apache 2.0` | Deterministic Stage 1 C++/FlatSat safety-shield solvers. |
| Flight software wrappers | `nasa/fprime`, `space-ros/space-ros` | `Apache 2.0` / `BSD-3` | Component message passing and NPR 7150.2-aligned autonomy nodes. |
| 3D replay and operator UI | `CesiumJS` + `nasa/openmct` | `Apache 2.0` | Read-only globe and telemetry console styled via [../../brand/tokens.json](../../brand/tokens.json). |
| Commercial-safe datasets | `ERA5`, `SHIRT`, `ESA-ADB` / `OPS-SAT-AD` | `CC-BY` / `CC-BY-4.0` | Cloud climatology, HIL rendezvous imagery, and anomaly telemetry with attribution. |

Excluded license traps: `nyx-space/nyx` (`AGPL-3.0`), `yamcs/yamcs` (`AGPL-3.0`), `OpenC3/cosmos` (`Builder's License`), legacy `acado/acado` (`LGPL-3.0`), `SPEED+` image dataset (`CC BY-NC-SA 4.0`), and archived `poliastro/poliastro`.

## 3. Domain data model

All cross-module interfaces are typed frozen dataclasses and Enums defined in `src/sovrelt_twin/models.py`:

- **Enums:** `SatelliteRole`, `SpacecraftMode`, `BenchmarkArm`, `ShieldDecision`, `InvariantCode`, `FaultType`.
- **Dataclasses:** `SatelliteSpec`, `ConstellationConfig`, `SpacecraftState`, `BehavioralEnvelope`, `MaritimeEvent`, `GroundStation`, `ConjunctionThreat`, `FaultEvent`, `EnvironmentSnapshot`, `CuePacket`, `ManeuverOrTaskProposal`, `SafetyShieldVerdict`, `BenchmarkRunReport`, `MonteCarloSummary`.

## 4. Module architecture and safety isolation

`edge_autonomy` holds zero direct actuator authority and communicates exclusively through `safety_shield`:

```text
+-------------+     +---------------+     +------------------------+
| environment | --> |    orbits /   | --> |        autonomy        |
| (cloud grid |     |   simulator   |     | (scout detect + cue    |
|  events, GS |     | (J2 + SGP4,   |     |  allocator, zero auth) |
|  conj, SEU) |     |  power/therm) |     +------------------------+
+-------------+     +---------------+                 |
                            ^                         v
                      issued_cmd           ManeuverOrTaskProposal
                            |                         |
                    +---------------+                 v
                    | safety_shield | <---------------+
                    | (deterministic| --> SafetyShieldVerdict (SHA-256 audit log)
                    |  convex gate) |
                    +---------------+
                            |
                            v
                    +---------------+
                    |  export_czml  |
                    |  (CesiumJS)   |
                    +---------------+
```

## 5. Three-arm benchmark protocol

Run all three arms against identical orbital geometries, ~70% correlated tropical cloud grids, maritime events, ground-station blackouts, and conjunction schedules across 100 seeded 6-hour Monte Carlo trials:

- **Arm A (`A_UNCUED`).** Fixed periodic nadir optical collection without SAR/RF cross-cueing.
- **Arm B (`B_GROUND_PASS`).** Scouts buffer `CuePacket` alerts until passing over a ground station; tasking uplinks only when a trailing optical satellite subsequently enters ground-station view.
- **Arm C (`C_DECENTRALIZED`).** Scouts relay 256-byte `CuePacket` alerts over simulated inter-satellite links directly to trailing optical satellites, which slew within limits and veto thick-cloud frames before passing every proposal through `safety_shield`.

Mandatory fault-injection suite verified on Arm C:

1. Extended regional ground-station blackout (`GROUND_BLACKOUT`).
2. Optical payload sensor dropout (`OPTICAL_DROPOUT`).
3. Adversarial out-of-envelope AI proposals (`ADVERSARIAL_PROPOSAL`).
4. Synthetic SEU reboot / watchdog timeout forcing `SAFE_HOLD` within 1 tick (`SEU_WATCHDOG`).

## 6. Acceptance criteria

- `invariant_violations == 0` across all 100 Monte Carlo trials and all 4 fault-injection scenarios.
- Bit-identical SHA-256 report and verdict hashes across identical-seed runs (wall-clock `solve_ms` excluded from hashes).
- `shield_p99_ms < 50.0` on reference dev CPU.
- Valid CZML export containing `document` + all 5 satellite packets styled with `#06B6D4` and `#CBD5E1`.
- Zero banned/copyleft imports verified by AST scan in `tests/test_twin_benchmark.py`.
