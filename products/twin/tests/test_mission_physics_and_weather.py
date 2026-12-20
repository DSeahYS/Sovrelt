from __future__ import annotations

import json
import math
import urllib.request
from dataclasses import replace
from pathlib import Path

import brahe as bh
import numpy as np
import pytest
import sgp4
from sgp4.api import Satrec, WGS72

from sovrelt_twin.autonomy import (
    PayloadThermalState,
    build_default_constellation,
    compute_slew_settling_dead_time_s,
    payload_power_latency,
)
from sovrelt_twin.models import BenchmarkArm, SatelliteRole, SatelliteSpec
from sovrelt_twin.orbits import (
    EPOCH_DT_DEFAULT,
    J2,
    MU,
    R_E,
    _SGP4_EPOCH_JD,
    _mean_anomaly_from_true,
    build_sgp4_satrec,
    julian_date,
    oblique_gsd_m,
    propagate_j2,
    propagate_j2_with_drift,
    vec_norm,
    vec_sub,
)
from sovrelt_twin.simulator import run_simulation
from sovrelt_twin.space_weather import (
    StormScale,
    _extract_latest_kp,
    _extract_latest_proton_flux,
    compute_weather_envelope,
    fetch_live_swpc_envelope,
    load_swpc_fixture,
    map_kp_to_storm_scale,
)

TWIN_ROOT = Path(__file__).resolve().parents[1]
FIXTURE_PATH = TWIN_ROOT / "tests" / "fixtures" / "noaa_swpc_sample.json"
RESIDUALS_PATH = TWIN_ROOT / "benchmarks" / "propagator-residuals.json"
LEGACY_SEED42_ARMC_HASH = "4396a4e6aef442a135401a5a67bd83a34d7895b68998f79cd84c7907aadfa98d"


def _rms_and_max(errors: list[float]) -> tuple[float, float]:
    arr = np.array(errors, dtype=np.float64)
    return float(arr.max()), float(np.sqrt(np.mean(arr * arr)))


def _build_kozai_matched_satrec(spec: SatelliteSpec, epoch_jd: float) -> Satrec:
    a_m = spec.sma_km * 1000.0
    e = spec.ecc
    inc = math.radians(spec.inc_deg)
    p = a_m * (1.0 - e * e)
    n = math.sqrt(MU / (a_m**3))
    j2_k = (
        0.75
        * J2
        * ((R_E / p) ** 2)
        * math.sqrt(max(0.0, 1.0 - e * e))
        * (3.0 * math.cos(inc) ** 2 - 1.0)
    )
    sat = Satrec()
    sat.sgp4init(
        WGS72,
        "i",
        99000,
        epoch_jd - _SGP4_EPOCH_JD,
        0.0,
        0.0,
        0.0,
        e,
        math.radians(spec.argp_deg),
        inc,
        _mean_anomaly_from_true(math.radians(spec.ta_deg), e),
        n * (1.0 + j2_k) * 60.0,
        math.radians(spec.raan_deg),
    )
    return sat


def test_offline_swpc_fixture_and_storm_scale_no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    def _forbid_network(*args: object, **kwargs: object) -> object:
        raise AssertionError("Live HTTP call is forbidden in unit tests.")

    monkeypatch.setattr(urllib.request, "urlopen", _forbid_network)

    assert map_kp_to_storm_scale(4.9) == StormScale.G0
    assert map_kp_to_storm_scale(5.0) == StormScale.G1
    assert map_kp_to_storm_scale(6.0) == StormScale.G2
    assert map_kp_to_storm_scale(7.0) == StormScale.G3
    assert map_kp_to_storm_scale(8.0) == StormScale.G4
    assert map_kp_to_storm_scale(9.0) == StormScale.G5

    env_g0 = load_swpc_fixture(FIXTURE_PATH, scenario="G0")
    env_g4 = load_swpc_fixture(FIXTURE_PATH, scenario="G4")

    assert env_g0.storm_scale == StormScale.G0
    assert env_g0.drag_cone_multiplier == pytest.approx(1.0)
    assert env_g0.watchdog_poll_interval_s == pytest.approx(30.0)

    assert env_g4.storm_scale == StormScale.G4
    assert env_g4.drag_cone_multiplier > 1.0
    assert 1.85 <= env_g4.drag_cone_multiplier <= 2.2
    assert env_g4.watchdog_poll_interval_s < env_g0.watchdog_poll_interval_s
    assert env_g4.watchdog_poll_interval_s == pytest.approx(5.0)

    fallback = fetch_live_swpc_envelope(timeout_s=0.1, fallback_path=FIXTURE_PATH)
    assert fallback.storm_scale == StormScale.G0
    assert "offline-fixture" in fallback.source


def test_run_simulation_with_g4_weather_envelope_zero_violations() -> None:
    env_g4 = load_swpc_fixture(FIXTURE_PATH, scenario="G4")
    res = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        record_trace=True,
        weather_envelope=env_g4,
    )
    assert res.report.invariant_violations == 0
    assert res.trace is not None
    assert res.trace.space_weather is not None
    assert res.trace.space_weather["storm_scale"] == "G4"
    assert float(res.trace.space_weather["effective_conjunction_floor_m"]) == pytest.approx(
        1000.0 * env_g4.drag_cone_multiplier
    )
    assert float(res.trace.envelope["conjunction_floor_m"]) == pytest.approx(
        1000.0 * env_g4.drag_cone_multiplier
    )
    assert res.trace.conjunction_markers
    assert all(
        float(m["effective_floor_m"]) == pytest.approx(1000.0 * env_g4.drag_cone_multiplier)
        for m in res.trace.conjunction_markers
    )


def test_seven_day_equal_raan_differential_drag_drift_monotonic() -> None:
    base_spec = build_default_constellation().satellites[0]
    lead_spec = SatelliteSpec(
        sat_id="FORM-A",
        role=SatelliteRole.SAR_SCOUT,
        sma_km=base_spec.sma_km,
        ecc=base_spec.ecc,
        inc_deg=base_spec.inc_deg,
        raan_deg=20.0,
        argp_deg=0.0,
        ta_deg=0.0,
        mass_kg=100.0,
        inertia_kgm2=base_spec.inertia_kgm2,
        battery_wh=base_spec.battery_wh,
        max_slew_deg_s=base_spec.max_slew_deg_s,
        max_off_nadir_deg=base_spec.max_off_nadir_deg,
        propellant_dv_ms=base_spec.propellant_dv_ms,
        sensor_fov_deg=base_spec.sensor_fov_deg,
    )
    trail_spec = replace(lead_spec, sat_id="FORM-B")

    p_ref, v_ref = propagate_j2(lead_spec, 86400.0)
    p_zero, v_zero = propagate_j2_with_drift(lead_spec, 86400.0)
    assert p_zero == p_ref
    assert v_zero == v_ref

    rho = 2.0e-13
    seps_m: list[float] = []
    for day in range(8):
        t_s = day * 86400.0
        pos_a, _ = propagate_j2_with_drift(
            lead_spec, t_s, ballistic_coeff_m2_kg=0.02, atmospheric_density_kg_m3=rho
        )
        pos_b, _ = propagate_j2_with_drift(
            trail_spec, t_s, ballistic_coeff_m2_kg=0.05, atmospheric_density_kg_m3=rho
        )
        seps_m.append(vec_norm(vec_sub(pos_a, pos_b)))

    assert seps_m[0] == pytest.approx(0.0, abs=1e-6)
    for prev, curr in zip(seps_m, seps_m[1:]):
        assert curr > prev
    assert seps_m[-1] > 1000.0


def test_slew_settling_dead_time_and_oblique_gsd() -> None:
    assert compute_slew_settling_dead_time_s(0.0) == 0.0
    assert compute_slew_settling_dead_time_s(4.9) == 0.0
    assert 30.0 <= compute_slew_settling_dead_time_s(20.0) <= 60.0
    assert 30.0 <= compute_slew_settling_dead_time_s(35.0) <= 60.0
    assert compute_slew_settling_dead_time_s(50.0) == 60.0

    gsd_0 = oblique_gsd_m(1.0, 0.0, alt_km=550.0)
    gsd_20 = oblique_gsd_m(1.0, 20.0, alt_km=550.0)
    gsd_35 = oblique_gsd_m(1.0, 35.0, alt_km=550.0)
    assert gsd_0 == pytest.approx(1.0)
    assert gsd_0 < gsd_20 < gsd_35

    with pytest.raises(ValueError):
        oblique_gsd_m(1.0, 60.0, alt_km=550.0)

    res = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        record_trace=True,
        enable_slew_dead_time=True,
    )
    assert res.report.invariant_violations == 0
    assert res.trace is not None
    assert res.trace.slew_dead_time_suppressed > 0
    if res.trace.oblique_gsd_samples:
        for sample in res.trace.oblique_gsd_samples:
            assert float(sample["gsd_m"]) >= 1.0


def test_payload_thermal_state_curves_and_simulation() -> None:
    cold_lat, cold_energy = payload_power_latency(
        PayloadThermalState.COLD, PayloadThermalState.ACTIVE
    )
    warm_lat, warm_energy = payload_power_latency(
        PayloadThermalState.WARM_STANDBY, PayloadThermalState.ACTIVE
    )
    same_lat, same_energy = payload_power_latency(
        PayloadThermalState.ACTIVE, PayloadThermalState.ACTIVE
    )
    assert cold_lat > warm_lat > same_lat == 0.0
    assert cold_energy > warm_energy > same_energy == 0.0

    res = run_simulation(
        seed=42,
        arm=BenchmarkArm.C_DECENTRALIZED,
        duration_hours=6.0,
        record_trace=True,
        enable_payload_curves=True,
    )
    assert res.report.invariant_violations == 0
    assert res.trace is not None
    assert res.trace.payload_curve_energy_wh > 0.0


def test_propagator_residuals_json_matches_live_brahe_and_sgp4() -> None:
    assert RESIDUALS_PATH.exists()
    data = json.loads(RESIDUALS_PATH.read_text(encoding="utf-8"))
    assert data["libraries"]["brahe"]["version"] == bh.__version__
    assert data["libraries"]["sgp4"]["version"] == sgp4.__version__
    assert "orekit" in data["optional_ci_lanes"].lower()
    assert "basilisk" in data["optional_ci_lanes"].lower()

    bh.set_global_eop_provider_from_static_provider(bh.StaticEOPProvider.from_zero())
    spec = build_default_constellation().satellites[0]
    ep = bh.Epoch(2026, 6, 1, 0, 0, 0.0)
    jd0 = julian_date(EPOCH_DT_DEFAULT)
    fc = bh.ForceModelConfig(gravity=bh.GravityConfiguration.earth_zonal(bh.ZonalHarmonicsDegree.J2))
    prop_cfg = bh.NumericalPropagationConfig.default()

    pos0, vel0 = propagate_j2(spec, 0.0)
    x0_direct = np.array([*pos0, *vel0], dtype=np.float64)
    oe_mean = np.array([spec.sma_km * 1000.0, spec.ecc, spec.inc_deg, spec.raan_deg, spec.argp_deg, spec.ta_deg])
    oe_osc = bh.state_koe_mean_to_osc(oe_mean, bh.MeanElementMethod.BROUWER_LYDDANE, bh.AngleFormat.DEGREES)
    x0_bl = bh.state_koe_to_eci(oe_osc, bh.AngleFormat.DEGREES)

    sat_direct = build_sgp4_satrec(spec, jd0)
    sat_kozai = _build_kozai_matched_satrec(spec, jd0)

    for label in ("24h", "7d"):
        arc = data["arcs"][label]
        dur_s = float(arc["duration_s"])
        dt_s = float(arc["dt_s"])
        steps = int(arc["steps"])
        ts = [i * dt_s for i in range(steps)]
        assert ts[-1] == pytest.approx(dur_s)
        j2_states = [propagate_j2(spec, t) for t in ts]

        for key, x0_vec in (
            ("brahe_j2_brouwer_lyddane_init", x0_bl),
            ("brahe_j2_direct_osculating_init", x0_direct),
        ):
            prop = bh.NumericalOrbitPropagator(ep, x0_vec, prop_cfg, fc)
            pos_errs: list[float] = []
            vel_errs: list[float] = []
            for i, t in enumerate(ts):
                if i > 0:
                    prop.propagate_to(ep + t)
                st = prop.current_state()
                p, v = j2_states[i]
                pos_errs.append(math.sqrt(sum((st[k] - p[k]) ** 2 for k in range(3))))
                vel_errs.append(math.sqrt(sum((st[3 + k] - v[k]) ** 2 for k in range(3))))
            pmax, prms = _rms_and_max(pos_errs)
            vmax, vrms = _rms_and_max(vel_errs)
            recorded = arc["comparisons"][key]
            assert recorded["pos_err_max_m"] == pytest.approx(pmax, abs=1e-2)
            assert recorded["pos_err_rms_m"] == pytest.approx(prms, abs=1e-2)
            assert recorded["vel_err_max_ms"] == pytest.approx(vmax, abs=1e-5)
            assert recorded["vel_err_rms_ms"] == pytest.approx(vrms, abs=1e-5)

        for key, sat_obj in (
            ("sgp4_build_sgp4_satrec_direct", sat_direct),
            ("sgp4_kozai_matched_mean_motion", sat_kozai),
        ):
            pos_errs = []
            vel_errs = []
            for i, t in enumerate(ts):
                err, r_km, v_kms = sat_obj.sgp4(jd0 + t / 86400.0, 0.0)
                assert err == 0
                p, v = j2_states[i]
                pos_errs.append(math.sqrt(sum((r_km[k] * 1000.0 - p[k]) ** 2 for k in range(3))))
                vel_errs.append(math.sqrt(sum((v_kms[k] * 1000.0 - v[k]) ** 2 for k in range(3))))
            pmax, prms = _rms_and_max(pos_errs)
            vmax, vrms = _rms_and_max(vel_errs)
            recorded = arc["comparisons"][key]
            assert recorded["pos_err_max_m"] == pytest.approx(pmax, abs=1e-2)
            assert recorded["pos_err_rms_m"] == pytest.approx(prms, abs=1e-2)
            assert recorded["vel_err_max_ms"] == pytest.approx(vmax, abs=1e-5)
            assert recorded["vel_err_rms_ms"] == pytest.approx(vrms, abs=1e-5)


def test_legacy_default_parity_seed42_arm_c() -> None:
    res = run_simulation(seed=42, arm=BenchmarkArm.C_DECENTRALIZED, duration_hours=6.0)
    assert res.report.report_hash_sha256 == LEGACY_SEED42_ARMC_HASH
    assert res.report.total_captures_attempted == 6
    assert res.report.usable_captures == 6
    assert res.report.wasted_downlink_mb == 0.0
    assert res.report.invariant_violations == 0


def test_drag_drift_caps_mean_anomaly_at_clamp_and_oblique_gsd_rejects_nonfinite() -> None:
    base_spec = build_default_constellation().satellites[0]
    min_sma_km = (R_E + 150.0e3) / 1000.0
    floor_spec = replace(base_spec, sma_km=min_sma_km, ecc=0.0)
    p_ref, v_ref = propagate_j2(floor_spec, 5000.0)
    p_drag, v_drag = propagate_j2_with_drift(
        floor_spec,
        5000.0,
        ballistic_coeff_m2_kg=1.0,
        atmospheric_density_kg_m3=1.0e-8,
    )
    assert p_drag == pytest.approx(p_ref, abs=1e-6)
    assert v_drag == pytest.approx(v_ref, abs=1e-9)

    high_spec = replace(base_spec, sma_km=min_sma_km + 10.0, ecc=0.0)
    a0 = high_spec.sma_km * 1000.0
    rho = 1.0e-8
    b_eff = 1.0
    da_dt = -rho * b_eff * math.sqrt(MU * a0)
    t_clamp = (a0 - (R_E + 150.0e3)) / (-da_dt)
    n0 = math.sqrt(MU / (a0**3))
    p0 = a0
    inc = math.radians(high_spec.inc_deg)
    j2_factor = 1.5 * J2 * ((R_E / p0) ** 2) * n0
    m_dot = n0 + 0.5 * j2_factor * (3.0 * math.cos(inc) ** 2 - 1.0)
    delta_m_cap = -0.75 * n0 * (da_dt / a0) * (t_clamp * t_clamp)

    p_after, _ = propagate_j2_with_drift(
        high_spec,
        t_clamp + 1000.0,
        ballistic_coeff_m2_kg=b_eff,
        atmospheric_density_kg_m3=rho,
    )
    expected_m = math.radians(high_spec.ta_deg) + m_dot * (t_clamp + 1000.0) + delta_m_cap
    assert vec_norm(p_after) == pytest.approx(R_E + 150.0e3, abs=1e-6)
    raan_dot = -j2_factor * math.cos(inc)
    argp_dot = 0.5 * j2_factor * (5.0 * math.cos(inc) ** 2 - 1.0)
    raan = math.radians(high_spec.raan_deg) + raan_dot * (t_clamp + 1000.0)
    argp = math.radians(high_spec.argp_deg) + argp_dot * (t_clamp + 1000.0)
    r_expected = R_E + 150.0e3
    u = argp + expected_m
    exp_pos = (
        r_expected * (math.cos(raan) * math.cos(u) - math.sin(raan) * math.sin(u) * math.cos(inc)),
        r_expected * (math.sin(raan) * math.cos(u) + math.cos(raan) * math.sin(u) * math.cos(inc)),
        r_expected * (math.sin(u) * math.sin(inc)),
    )
    assert p_after == pytest.approx(exp_pos, abs=1e-3)

    for args in (
        (float("nan"), 10.0, 550.0),
        (1.0, float("inf"), 550.0),
        (1.0, 10.0, float("nan")),
        (float("-inf"), 10.0, 550.0),
    ):
        with pytest.raises(ValueError):
            oblique_gsd_m(*args)


def test_space_weather_rejects_nonfinite_and_requires_10mev_band() -> None:
    for bad in (float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValueError):
            map_kp_to_storm_scale(bad)
        with pytest.raises(ValueError):
            compute_weather_envelope(bad, 1.0)
        with pytest.raises(ValueError):
            compute_weather_envelope(2.0, bad)

    kp, kp_ts = _extract_latest_kp(
        [
            {"time_tag": "t0", "kp_index": 4.0},
            {"time_tag": "t1", "kp_index": None},
            ["t2", None],
            {"time_tag": "t3", "kp_index": float("nan")},
        ]
    )
    assert kp == pytest.approx(4.0)
    assert kp_ts == "t0"

    flux, flux_ts = _extract_latest_proton_flux(
        [
            {"time_tag": "p0", "energy": ">=10 MeV", "flux": 12.5},
            {"time_tag": "p1", "energy": ">=10 MeV", "flux": None},
            {"time_tag": "p2", "energy": ">=100 MeV", "flux": 999.0},
        ]
    )
    assert flux == pytest.approx(12.5)
    assert flux_ts == "p0"

    with pytest.raises(ValueError):
        _extract_latest_proton_flux(
            [{"time_tag": "p0", "energy": ">=100 MeV", "flux": 50.0}]
        )
