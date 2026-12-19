# Open-source stack and commercial license reference

Catalog of permissive aerospace open-source libraries suitable for clean-room commercial builds, alongside popular repositories carrying copyleft or non-commercial license restrictions. Always inspect the exact `LICENSE` file in each pinned release before importing code.

Companion spec: [../products/twin/architecture-spec.md](../products/twin/architecture-spec.md).

## 1. Commercial-safe permissive catalog

### Astrodynamics, physics, and digital twin (`Sovrelt Twin`)

| Repo / tool | License | Language | Role | Canonical source |
| --- | --- | --- | --- | --- |
| `AVSLab/basilisk` | `ISC` | C++ / Python | Orbital and attitude dynamics, sensors, actuators, fault injection (`BSK_Faults`), and Vizard rendering. | `github.com/AVSLab/basilisk` |
| `AVSLab/bsk_rl` | `MIT` | Python | Multi-satellite autonomy and RL tasking sandbox built on Basilisk (imaging, power, downlink constraints). | `github.com/AVSLab/bsk_rl` |
| `CS-SI/Orekit` | `Apache 2.0` | Java (+ Python wrappers) | Flight dynamics, eclipse and ground-station event detection, orbit determination, and CCSDS file parsing. | `orekit.org` |
| `duncaneddy/brahe` | `MIT` | Rust / Python | Lightweight modern astrodynamics and coordinate frame utilities. | `github.com/duncaneddy/brahe` |
| `tudat-team/tudatpy` | `BSD-3-Clause` | C++ / Python | Multi-body trajectory optimization kernel. | `tudat-team.github.io` |
| `CesiumGS/cesium` | `Apache 2.0` | JS / TypeScript | Interactive browser 3D globe (use self-hosted open tiles only; paid `Cesium ion` cloud tiers are separate). | `cesium.com` |

### Flight software and autonomy plumbing (`Sovrelt Core` OS layer)

| Repo / tool | License | Language | Role | Canonical source |
| --- | --- | --- | --- | --- |
| `nasa/fprime` (+ `nasa/fpp`) | `Apache 2.0` | C++ (opt. Rust) | JPL component flight-software architecture with FPP interfaces, queues, and test harnesses. | `github.com/nasa/fprime` |
| `space-ros/space-ros` | `BSD-3-Clause` / Apache permissive mix | C++ / Python | ROS 2 hardened toward NASA NPR 7150.2 mission assurance standards. | `github.com/space-ros` |
| `nasa/cfs` (+ `cFE`, `CF`) | `Apache 2.0` | C | Legacy bus compatibility (Goddard cFS and CCSDS CFDP `CF` app). | `github.com/nasa/cfs` |

### Deterministic GNC, MPC, and trajectory solvers (`Sovrelt Core` brain)

| Repo / tool | License | Language | Role | Canonical source |
| --- | --- | --- | --- | --- |
| `acados/acados` | `BSD-2-Clause` | C / Python / MATLAB | Fast embedded Nonlinear MPC and Moving Horizon Estimation. **Do not confuse with legacy `acado/acado` (`LGPL-3.0`).** | `github.com/acados/acados` |
| `qoco-org/qoco` + `qocogen` | `BSD-3-Clause` | C / Python / MATLAB | C solver and code generator for Quadratic Objective Second-Order Cone Programs (SOCPs) for lossless convexification in RPO and collision-avoidance burns. | `github.com/qoco-org/qoco` |
| `osqp/osqp` | `Apache 2.0` | C / Python | Embedded quadratic-program solver for linear MPC fallback and tight WCET verification. | `osqp.org` |

### Optical navigation, star trackers, and commercial-safe datasets

| Repo / dataset | License | Type | Role | Canonical source |
| --- | --- | --- | --- | --- |
| `tetra3rs` / ESA `tetra3` / `cedar-solve` | `MIT` / `Apache 2.0` | Rust / Python | Fast lost-in-space star plate solvers using compact Gaia catalogs (verify exact repo license before import). | `esa.int` / GitHub |
| `UWCubeSat/lost` | `MIT` | C++ | Low-power CubeSat star tracker stack using Eigen3 (verify exact repo license before import). | GitHub |
| `tpark94/speedplusbaseline` | `MIT` (code only) | PyTorch | Pose-estimation baseline code. **Do not train commercial weights on the SPEED+ image dataset.** | GitHub |
| Stanford SLAB `SHIRT` | `CC-BY-4.0` | Dataset | HIL satellite rendezvous trajectory imagery with attribution. | Stanford SLAB |
| `kplabs-pl/ESA-ADB` & `OPS-SAT-AD` | `CC-BY` | Dataset | Labeled ESA satellite anomaly telemetry for onboard health monitoring. | `zenodo.org` / GitHub |

### Ground ops, telemetry UI, and conjunction logic

| Repo / tool | License | Language | Role | Canonical source |
| --- | --- | --- | --- | --- |
| `nasa/openmct` | `Apache 2.0` | JS / Web | Modular web-based mission control console for behavioral envelopes and telemetry. | `github.com/nasa/openmct` |
| `nasa/CARA_Analysis_Tools` | `NOSA` | MATLAB + docs | Reference Conjunction Assessment Risk Analysis algorithms and best-practices handbook. | `github.com/nasa/CARA_Analysis_Tools` |

## 2. Commercial license traps (excluded from core)

| Repo / asset | License trap | Commercial impact | Approved alternative |
| --- | --- | --- | --- |
| `nyx-space/nyx` | `AGPL-3.0` (+ dual-license) | Network copyleft requires source disclosure for cloud/SaaS wrappers. | `Basilisk`, `Orekit`, or `brahe`. |
| `yamcs/yamcs` | `AGPL-3.0` (server) | Proprietary SaaS ops backends trigger AGPL disclosure unless commercially licensed. | `OpenMCT` + custom backend. |
| `OpenC3/cosmos` | `OpenC3 Builder's License` (+ eval-only plugins) | Restricts commercial distribution and key plugins (check `openc3.com` terms). | `F Prime` / `OpenMCT` / custom CCSDS layer. |
| `acado/acado` (legacy 2014) | `LGPL-3.0` | Easy name collision with `acados`; copyleft linking complicates static embedded builds. | `acados/acados` (`BSD-2-Clause`). |
| `SPEED+` image dataset | `CC BY-NC-SA 4.0` | Non-commercial clause blocks commercial RPO/vision weights. | `SHIRT` (`CC-BY-4.0`) or synthetic renders. |
| `poliastro/poliastro` | `MIT` (archived Oct 2023) | Read-only and unmaintained. | `Basilisk`, `Orekit`, or `brahe`. |
