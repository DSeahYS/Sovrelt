from __future__ import annotations

import argparse
import json
from pathlib import Path

from sovrelt_twin.models import BenchmarkArm, MonteCarloSummary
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
