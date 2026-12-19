from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np

from sovrelt_twin.cara import compute_pc_chan, compute_pc_foster_alfano, size_pc_avoidance_burn
from sovrelt_twin.estimation import run_mekf_and_rts, simulate_attitude_scenario
from sovrelt_twin.models import BenchmarkArm, MonteCarloSummary
from sovrelt_twin.mpc import benchmark_mpc
from sovrelt_twin.simulator import build_mission_bundle, export_czml, run_monte_carlo, run_simulation
from sovrelt_twin.solvers import benchmark_solvers

_ARM_ALIASES: dict[str, BenchmarkArm] = {
    "A": BenchmarkArm.A_UNCUED,
    "A_UNCUED": BenchmarkArm.A_UNCUED,
    "B": BenchmarkArm.B_GROUND_PASS,
    "B_GROUND_PASS": BenchmarkArm.B_GROUND_PASS,
    "C": BenchmarkArm.C_DECENTRALIZED,
    "C_DECENTRALIZED": BenchmarkArm.C_DECENTRALIZED,
}


def _print_summary_table(summary: MonteCarloSummary) -> None:
    header = (
        f"{'Arm':<18} {'Usable%':>8} {'Caps':>7} {'Events':>7} "
        f"{'MedLat(s)':>10} {'P95Lat(s)':>10} {'WasteMB':>8} {'DV(m/s)':>8} {'Viol':>5} {'P99(ms)':>8}"
    )
    print(header)
    print("-" * len(header))
    for arm in summary.arms:
        print(
            f"{arm.arm_id:<18} "
            f"{100.0 * arm.mean_usable_imagery_ratio:>7.1f}% "
            f"{arm.mean_captures_attempted:>7.1f} "
            f"{arm.mean_unique_events_captured:>7.1f} "
            f"{arm.mean_cue_to_capture_median_s:>10.1f} "
            f"{arm.mean_cue_to_capture_p95_s:>10.1f} "
            f"{arm.mean_wasted_downlink_mb:>8.1f} "
            f"{arm.mean_total_dv_ms:>8.3f} "
            f"{arm.total_invariant_violations:>5d} "
            f"{arm.max_shield_p99_ms:>8.3f}"
        )


def _cmd_benchmark(args: argparse.Namespace) -> int:
    seeds = range(args.start_seed, args.start_seed + args.seeds)
    summary, _ = run_monte_carlo(
        seeds=seeds,
        duration_hours=args.hours,
        dt_s=args.dt,
        cloud_data_path=args.cloud_data,
        shield_backend=args.shield_backend,
    )
    _print_summary_table(summary)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(summary.to_dict(), indent=2), encoding="utf-8")
        print(f"Wrote summary JSON to {out_path}")
    return 0


def _cmd_replay(args: argparse.Namespace) -> int:
    arm = _ARM_ALIASES[args.arm.upper()]
    result = run_simulation(
        seed=args.seed,
        arm=arm,
        duration_hours=args.hours,
        dt_s=args.dt,
        record_trace=True,
        cloud_data_path=args.cloud_data,
        shield_backend=args.shield_backend,
    )
    if args.czml and result.trace is not None:
        czml_path = export_czml(result.trace, args.czml)
        print(f"Wrote CZML replay to {czml_path}")
    if args.report:
        rep_path = Path(args.report)
        rep_path.parent.mkdir(parents=True, exist_ok=True)
        rep_path.write_text(json.dumps(result.report.to_dict(), indent=2), encoding="utf-8")
        print(f"Wrote report JSON to {rep_path}")
    if args.bundle:
        bundle_path = Path(args.bundle)
        bundle_path.parent.mkdir(parents=True, exist_ok=True)
        bundle_path.write_text(
            json.dumps(build_mission_bundle(result), separators=(",", ":")),
            encoding="utf-8",
        )
        print(f"Wrote mission bundle JSON to {bundle_path}")
    if not args.czml and not args.report and not args.bundle:
        print(json.dumps(result.report.to_dict(), indent=2))
    return 0


def _cmd_bench_solvers(args: argparse.Namespace) -> int:
    report = benchmark_solvers(iters=args.iters, seed=args.seed)
    backends = report["backends"]
    assert isinstance(backends, dict)
    header = (
        f"{'Backend':<26} {'Med(ms)':>9} {'P95(ms)':>9} {'P99(ms)':>9} "
        f"{'Max(ms)':>9} {'Feas%':>7} {'MaxDiff':>11}"
    )
    print(header)
    print("-" * len(header))
    for name, stats in backends.items():
        print(
            f"{name:<26} "
            f"{stats['median_ms']:>9.4f} "
            f"{stats['p95_ms']:>9.4f} "
            f"{stats['p99_ms']:>9.4f} "
            f"{stats['max_ms']:>9.4f} "
            f"{100.0 * stats['feasible_rate']:>6.1f}% "
            f"{stats['max_diff_vs_socp_ms']:>11.2e}"
        )
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"Wrote solver WCET JSON to {out_path}")
    return 0


def _cmd_bench_gnc(args: argparse.Namespace) -> int:
    mpc_report = benchmark_mpc(iters=args.iters, horizon=args.horizon, seed=args.seed)
    scenario = simulate_attitude_scenario(seed=args.seed)
    est_report = run_mekf_and_rts(scenario)

    rel_pos = np.array([150.0, 0.0, 0.0], dtype=np.float64)
    rel_vel = np.array([0.0, 7500.0, 0.0], dtype=np.float64)
    cov = np.diag([250.0**2, 800.0**2, 180.0**2]).astype(np.float64)
    hbr_m = 20.0
    tca_s = 3600.0
    target_pc = 1e-7
    min_miss_m = 1000.0
    max_dv_ms = 0.50

    pc_foster = compute_pc_foster_alfano(rel_pos, rel_vel, cov, hbr_m)
    pc_chan = compute_pc_chan(rel_pos, rel_vel, cov, hbr_m)
    avoid = size_pc_avoidance_burn(
        rel_pos,
        rel_vel,
        cov,
        hbr_m,
        tca_s=tca_s,
        target_pc=target_pc,
        min_miss_m=min_miss_m,
        max_dv_ms=max_dv_ms,
    )

    report: dict[str, object] = {
        "seed": args.seed,
        "mpc": mpc_report,
        "estimation": {
            "duration_s": float(scenario.times_s[-1]),
            "dt_s": float(scenario.dt_s),
            "blackout_windows_s": [list(w) for w in scenario.blackout_windows],
            "mekf_rms_deg": est_report.mekf_rms_deg,
            "rts_rms_deg": est_report.rts_rms_deg,
            "mekf_active_rms_deg": est_report.mekf_active_rms_deg,
            "rts_active_rms_deg": est_report.rts_active_rms_deg,
            "mekf_blackout_rms_deg": est_report.mekf_blackout_rms_deg,
            "rts_blackout_rms_deg": est_report.rts_blackout_rms_deg,
            "bias_final_err_deg_s": est_report.bias_final_err_deg_s,
            "bias_rts_final_err_deg_s": est_report.bias_rts_final_err_deg_s,
        },
        "cara": {
            "hbr_m": hbr_m,
            "tca_s": tca_s,
            "target_pc": target_pc,
            "min_miss_m": min_miss_m,
            "max_dv_ms": max_dv_ms,
            "pc_foster_initial": pc_foster,
            "pc_chan_initial": pc_chan,
            "pc_foster_vs_chan_rel_diff": abs(pc_foster - pc_chan) / max(pc_foster, 1e-30),
            "avoidance_dv_eci_ms": list(avoid.dv_eci_ms),
            "avoidance_dv_mag_ms": avoid.dv_mag_ms,
            "pc_post": avoid.pc_post,
            "miss_initial_m": avoid.miss_initial_m,
            "miss_post_m": avoid.miss_post_m,
            "feasible": avoid.feasible,
            "backend": avoid.backend,
        },
    }

    mpc_header = (
        f"{'Module':<16} {'Med(ms)':>9} {'P95(ms)':>9} {'P99(ms)':>9} "
        f"{'Max(ms)':>9} {'Feas%':>7} {'MaxDynRes':>11} {'MaxKozV':>9}"
    )
    print(mpc_header)
    print("-" * len(mpc_header))
    print(
        f"{str(mpc_report['backend']):<16} "
        f"{float(mpc_report['median_ms']):>9.4f} "
        f"{float(mpc_report['p95_ms']):>9.4f} "
        f"{float(mpc_report['p99_ms']):>9.4f} "
        f"{float(mpc_report['max_ms']):>9.4f} "
        f"{100.0 * float(mpc_report['feasible_rate']):>6.1f}% "
        f"{float(mpc_report['max_dynamics_residual']):>11.2e} "
        f"{float(mpc_report['max_koz_violation_m']):>9.2e}"
    )
    print()
    est_header = (
        f"{'Estimator':<16} {'AllRMS(d)':>10} {'ActRMS(d)':>10} {'BlkRMS(d)':>10} {'BiasErr(d/s)':>13}"
    )
    print(est_header)
    print("-" * len(est_header))
    print(
        f"{'MEKF':<16} "
        f"{est_report.mekf_rms_deg:>10.4f} "
        f"{est_report.mekf_active_rms_deg:>10.4f} "
        f"{est_report.mekf_blackout_rms_deg:>10.4f} "
        f"{est_report.bias_final_err_deg_s:>13.5f}"
    )
    print(
        f"{'RTS':<16} "
        f"{est_report.rts_rms_deg:>10.4f} "
        f"{est_report.rts_active_rms_deg:>10.4f} "
        f"{est_report.rts_blackout_rms_deg:>10.4f} "
        f"{est_report.bias_rts_final_err_deg_s:>13.5f}"
    )
    print()
    cara_header = (
        f"{'CARA':<16} {'PcFoster':>11} {'PcChan':>11} {'PcPost':>11} {'MissPost(m)':>12} {'DV(m/s)':>9} {'Feas':>6}"
    )
    print(cara_header)
    print("-" * len(cara_header))
    print(
        f"{avoid.backend:<16} "
        f"{pc_foster:>11.3e} "
        f"{pc_chan:>11.3e} "
        f"{avoid.pc_post:>11.3e} "
        f"{avoid.miss_post_m:>12.2f} "
        f"{avoid.dv_mag_ms:>9.4f} "
        f"{str(avoid.feasible):>6}"
    )

    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(f"Wrote GNC benchmark JSON to {out_path}")
    return 0


def _cmd_serve(args: argparse.Namespace) -> int:
    import uvicorn

    from sovrelt_twin.server import create_app

    uvicorn.run(create_app(), host=args.host, port=args.port)
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="sovrelt-twin")
    sub = parser.add_subparsers(dest="command", required=True)

    bench = sub.add_parser("benchmark", help="Run multi-seed Arm A vs B vs C benchmark.")
    bench.add_argument("--seeds", type=int, default=100)
    bench.add_argument("--start-seed", type=int, default=0)
    bench.add_argument("--hours", type=float, default=6.0)
    bench.add_argument("--dt", type=float, default=30.0)
    bench.add_argument("--cloud-data", type=str, default=None)
    bench.add_argument("--shield-backend", type=str, default=None)
    bench.add_argument("--out", type=str, default=None)
    bench.set_defaults(func=_cmd_benchmark)

    bench_solvers = sub.add_parser("bench-solvers", help="Benchmark compiled and fallback safety-shield solvers.")
    bench_solvers.add_argument("--iters", type=int, default=500)
    bench_solvers.add_argument("--seed", type=int, default=42)
    bench_solvers.add_argument("--out", type=str, default=None)
    bench_solvers.set_defaults(func=_cmd_bench_solvers)

    bench_gnc = sub.add_parser("bench-gnc", help="Benchmark HCW SOCP MPC, MEKF/RTS, and CARA avoidance sizing.")
    bench_gnc.add_argument("--iters", type=int, default=100)
    bench_gnc.add_argument("--horizon", type=int, default=12)
    bench_gnc.add_argument("--seed", type=int, default=42)
    bench_gnc.add_argument("--out", type=str, default=None)
    bench_gnc.set_defaults(func=_cmd_bench_gnc)

    replay = sub.add_parser("replay", help="Generate single-seed CZML replay and JSON report.")
    replay.add_argument("--seed", type=int, default=42)
    replay.add_argument("--hours", type=float, default=6.0)
    replay.add_argument("--dt", type=float, default=30.0)
    replay.add_argument("--arm", type=str, default="C", choices=sorted(_ARM_ALIASES.keys()))
    replay.add_argument("--cloud-data", type=str, default=None)
    replay.add_argument("--shield-backend", type=str, default=None)
    replay.add_argument("--czml", type=str, default=None)
    replay.add_argument("--report", type=str, default=None)
    replay.add_argument("--bundle", type=str, default=None)
    replay.set_defaults(func=_cmd_replay)

    serve = sub.add_parser("serve", help="Run the live FastAPI mission server and console.")
    serve.add_argument("--host", type=str, default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8765)
    serve.set_defaults(func=_cmd_serve)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return int(args.func(args))


if __name__ == "__main__":
    raise SystemExit(main())
