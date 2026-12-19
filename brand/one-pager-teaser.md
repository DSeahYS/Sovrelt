# Sovrelt non-confidential teaser

Classification: **NON-CONFIDENTIAL**. Contains zero proprietary code, zero restricted data, and zero partner-confidential material. Safe for Phase 0 exploratory outreach.

## Sovereign autonomy in orbit

**Sovrelt** (`sov-RELT`, Singapore) builds the ITAR-free autonomy layer for smallsat constellations across the Equatorial and Asia-Pacific orbital belt. Operators define high-level mission rules on the ground; satellites coordinate payloads, avoid collisions, and manage tasking at the orbital edge without waiting for ground control.

## The problem

- **Ground-pass bottlenecks.** Smallsats spend most of their orbit out of sight from regional ground stations. Time-sensitive maritime anomalies, disasters, and conjunctions pass before manual uplinks arrive.
- **Equatorial cloud cover.** Persistent tropical cloud cover (~60-70%) causes optical payloads to waste downlink bandwidth and power capturing unusable frames.
- **Linear ops costs and debris risk.** Manual station-keeping and conjunction response break down as fleets grow from single spacecraft to 10-100+ satellites.
- **Export friction.** Leading US autonomy stacks align with US defense architectures and ITAR/EAR controls, leaving non-US commercial and sovereign fleets without a drop-in alternative.

## Four-layer modular stack

1. **Sovrelt Twin (Ground V&V Digital Twin).** Physics and orbital simulation workbench to verify swarm autonomy, conjunction maneuvers, comms blackouts, and edge compute budgets before launch.
2. **Sovrelt Core (Onboard Flight Software).** Bus-agnostic middleware running on existing OBCs and edge processors for decentralized cross-cueing, station-keeping, and collision avoidance.
3. **Sovrelt Node (Plug-and-Play Hardware Kit).** Low-SWaP (`<1.5 kg`, `<10W`) drop-in module combining partner-supplied rad-tolerant compute, optical SDA sensing, cross-link interface, and pre-loaded Sovrelt Core.
4. **Sovrelt Cloud (Fleet Ops and Orbital SDA).** Ground portal for setting behavioral envelopes, paired with an anonymized orbital traffic and conjunction intelligence network fed by deployed Nodes.

## Two technical commitments

- **Equatorial cross-cueing.** A wide-swath SAR or RF scout detects a dark vessel, oil spill, or clear-sky gap and autonomously cues a trailing optical satellite in the same Near-Equatorial Orbit to slew and capture with zero ground pass in the loop.
- **Bounded AI safety.** Perception and tasking models never command thrusters directly. A deterministic, physics-constrained MPC and rule-based safety shield enforces hard fuel, pointing, and collision-avoidance invariants over every proposed action.

## Partner-native Singapore approach

Rather than building custom buses, thrusters, or radiation-hardened silicon in-house, Sovrelt integrates with Singapore's upstream ecosystem and starts software-first with shadow-mode validation before closed-loop flight.

## Contact (exploratory discovery)

Phase 0 discovery only (non-commercial research and feedback). Reach out to discuss equatorial mission operations, digital twin validation needs, or shadow-mode flight testing.
