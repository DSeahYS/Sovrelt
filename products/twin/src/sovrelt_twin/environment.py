from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy.ndimage import gaussian_filter

from sovrelt_twin.era5 import CloudFieldProtocol
from sovrelt_twin.models import (
    ConjunctionThreat,
    FaultEvent,
    FaultType,
    GroundStation,
    MaritimeEvent,
    SatelliteSpec,
)
from sovrelt_twin.orbits import (
    EPOCH_DT_DEFAULT,
    is_ground_station_visible,
    julian_date,
    normalize_vec3,
    propagate_j2,
    sun_direction_eci,
)
from sovrelt_twin.space_weather import SpaceWeatherEnvelope

# Weighted equatorial shipping corridors: (lon_center_deg, lat_center_deg, lon_spread_deg, lat_spread_deg, weight)
_SHIPPING_CORRIDORS: tuple[tuple[float, float, float, float, float], ...] = (
    (102.0, 1.5, 14.0, 3.0, 0.24),   # Malacca / Singapore / Java Sea
    (118.0, -1.0, 10.0, 3.5, 0.14),  # Makassar / Banda
    (74.0, 2.0, 18.0, 3.5, 0.18),    # Indian Ocean
    (3.0, 1.5, 14.0, 3.5, 0.14),     # Gulf of Guinea
    (-84.0, 3.5, 14.0, 2.5, 0.12),   # Panama / East Pacific
    (-40.0, 1.5, 22.0, 3.5, 0.10),   # Equatorial Atlantic
    (155.0, 0.0, 28.0, 3.5, 0.08),   # West Pacific
)


def effective_conjunction_floor_m(
    base_floor_m: float,
    weather_envelope: SpaceWeatherEnvelope | None = None,
) -> float:
    if weather_envelope is None:
        return float(base_floor_m)
    return float(base_floor_m) * max(1.0, float(weather_envelope.drag_cone_multiplier))


def default_ground_stations(regional_backup: bool = False) -> tuple[GroundStation, ...]:
    stations = [GroundStation(station_id="GS-SG", lat_deg=1.35, lon_deg=103.82, min_elevation_deg=10.0)]
    if regional_backup:
        stations.append(GroundStation(station_id="GS-JKT", lat_deg=-6.20, lon_deg=106.85, min_elevation_deg=10.0))
        stations.append(GroundStation(station_id="GS-MNL", lat_deg=14.60, lon_deg=120.98, min_elevation_deg=10.0))
    return tuple(stations)


def build_fault_schedule(
    fault_types: tuple[FaultType, ...],
    duration_s: float,
    sat_ids: tuple[str, ...] = ("SAR-1", "RF-2", "OPT-1", "OPT-2", "OPT-3"),
) -> tuple[FaultEvent, ...]:
    events: list[FaultEvent] = []
    opt_sats = [sid for sid in sat_ids if sid.startswith("OPT-")]
    first_opt = opt_sats[0] if opt_sats else sat_ids[0]
    second_opt = opt_sats[1] if len(opt_sats) > 1 else first_opt
    third_opt = opt_sats[2] if len(opt_sats) > 2 else second_opt

    for ft in fault_types:
        if ft == FaultType.GROUND_BLACKOUT:
            events.append(
                FaultEvent(
                    fault_id="FLT-GS-BLACKOUT",
                    fault_type=ft,
                    sat_id=None,
                    start_s=0.0,
                    end_s=max(duration_s, 86400.0),
                    severity=1.0,
                )
            )
        elif ft == FaultType.OPTICAL_DROPOUT:
            events.append(
                FaultEvent(
                    fault_id="FLT-OPT-DROPOUT",
                    fault_type=ft,
                    sat_id=first_opt,
                    start_s=0.25 * duration_s,
                    end_s=0.55 * duration_s,
                    severity=1.0,
                )
            )
        elif ft == FaultType.ADVERSARIAL_PROPOSAL:
            events.append(
                FaultEvent(
                    fault_id="FLT-ADV-PROPOSAL-1",
                    fault_type=ft,
                    sat_id=second_opt,
                    start_s=0.10 * duration_s,
                    end_s=0.35 * duration_s,
                    severity=1.0,
                )
            )
            events.append(
                FaultEvent(
                    fault_id="FLT-ADV-PROPOSAL-2",
                    fault_type=ft,
                    sat_id=second_opt,
                    start_s=0.60 * duration_s,
                    end_s=0.80 * duration_s,
                    severity=1.0,
                )
            )
        elif ft == FaultType.SEU_WATCHDOG:
            start = 0.40 * duration_s
            events.append(
                FaultEvent(
                    fault_id="FLT-SEU-WATCHDOG",
                    fault_type=ft,
                    sat_id=third_opt,
                    start_s=start,
                    end_s=start + 60.0,
                    severity=1.0,
                )
            )
        elif ft == FaultType.SHARED_EPHEMERIS_BIAS:
            events.append(
                FaultEvent(
                    fault_id="FLT-SHARED-EPHEMERIS-BIAS",
                    fault_type=ft,
                    sat_id=None,
                    start_s=round(0.15 * duration_s, 6),
                    end_s=round(0.30 * duration_s, 6),
                    severity=650.0,
                )
            )
        elif ft == FaultType.THRUSTER_LOE_40PCT:
            events.append(
                FaultEvent(
                    fault_id="FLT-THRUSTER-LOE-40PCT",
                    fault_type=ft,
                    sat_id=second_opt,
                    start_s=round(0.35 * duration_s, 6),
                    end_s=round(0.50 * duration_s, 6),
                    severity=0.40,
                )
            )
        elif ft == FaultType.STAR_TRACKER_BLIND_90S:
            start = round(0.55 * duration_s, 6)
            events.append(
                FaultEvent(
                    fault_id="FLT-STAR-TRACKER-BLIND-90S",
                    fault_type=ft,
                    sat_id=first_opt,
                    start_s=start,
                    end_s=round(start + 90.0, 6),
                    severity=1.0,
                )
            )
        elif ft == FaultType.STALE_ISL_PACKET:
            events.append(
                FaultEvent(
                    fault_id="FLT-STALE-ISL-PACKET",
                    fault_type=ft,
                    sat_id=None,
                    start_s=round(0.10 * duration_s, 6),
                    end_s=round(0.90 * duration_s, 6),
                    severity=0.25,
                )
            )
        elif ft == FaultType.CONSENSUS_CONFLICT:
            events.append(
                FaultEvent(
                    fault_id="FLT-CONSENSUS-CONFLICT",
                    fault_type=ft,
                    sat_id=None,
                    start_s=round(0.65 * duration_s, 6),
                    end_s=round(0.80 * duration_s, 6),
                    severity=600.0,
                )
            )
    return tuple(events)


@dataclass(slots=True)
class CloudField:
    z1: np.ndarray
    z2: np.ndarray
    lat_min_deg: float = -15.0
    lat_max_deg: float = 15.0
    lat_step_deg: float = 0.5
    lon_step_deg: float = 1.0
    drift_deg_s: float = -0.00025
    decorr_rate_rad_s: float = 0.00028
    attribution: str = "Synthetic mesoscale tropical cloud model"

    @property
    def drift_deg_per_s(self) -> float:
        return self.drift_deg_s

    @classmethod
    def generate(cls, rng: np.random.Generator) -> CloudField:
        n_lat = 61
        n_lon = 360
        raw1 = rng.standard_normal((n_lat, n_lon))
        raw2 = rng.standard_normal((n_lat, n_lon))
        # Mesoscale tropical bands with periodic wrap across the antimeridian.
        z1 = gaussian_filter(raw1, sigma=(2.6, 4.2), mode=("nearest", "wrap"))
        z2 = gaussian_filter(raw2, sigma=(2.6, 4.2), mode=("nearest", "wrap"))
        z1 = (z1 - float(z1.mean())) / max(float(z1.std()), 1e-6)
        z2 = (z2 - float(z2.mean())) / max(float(z2.std()), 1e-6)
        return cls(z1=z1.astype(np.float32), z2=z2.astype(np.float32))

    def _grid_at(self, t_s: float) -> np.ndarray:
        phase = self.decorr_rate_rad_s * t_s
        z = math.cos(phase) * self.z1 + math.sin(phase) * self.z2
        return 1.0 / (1.0 + np.exp(-(5.5 * z + 3.0)))

    def mean_cloud_fraction(self, t_s: float) -> float:
        return float(self._grid_at(t_s).mean())

    def sample_scalar(self, lat_deg: float, lon_deg: float, t_s: float) -> float:
        lat_clamped = max(self.lat_min_deg, min(self.lat_max_deg, lat_deg))
        i_lat = int(round((lat_clamped - self.lat_min_deg) / self.lat_step_deg))
        i_lat = max(0, min(self.z1.shape[0] - 1, i_lat))
        shifted_lon = (lon_deg - self.drift_deg_s * t_s + 180.0) % 360.0
        i_lon = int(shifted_lon / self.lon_step_deg) % self.z1.shape[1]
        phase = self.decorr_rate_rad_s * t_s
        z = math.cos(phase) * float(self.z1[i_lat, i_lon]) + math.sin(phase) * float(self.z2[i_lat, i_lon])
        return float(1.0 / (1.0 + math.exp(-(5.5 * z + 3.0))))

    def sample_batch(self, lats_deg: np.ndarray, lons_deg: np.ndarray, t_s: float) -> np.ndarray:
        lat_clamped = np.clip(lats_deg, self.lat_min_deg, self.lat_max_deg)
        i_lat = np.clip(
            np.rint((lat_clamped - self.lat_min_deg) / self.lat_step_deg).astype(np.int32),
            0,
            self.z1.shape[0] - 1,
        )
        shifted_lon = np.mod(lons_deg - self.drift_deg_s * t_s + 180.0, 360.0)
        i_lon = np.mod((shifted_lon / self.lon_step_deg).astype(np.int32), self.z1.shape[1])
        phase = self.decorr_rate_rad_s * t_s
        z = math.cos(phase) * self.z1[i_lat, i_lon] + math.sin(phase) * self.z2[i_lat, i_lon]
        return 1.0 / (1.0 + np.exp(-(5.5 * z + 3.0)))

    def export_coarse_grid(self, n_lat: int = 16, n_lon: int = 72) -> dict[str, object]:
        lats = np.linspace(self.lat_min_deg, self.lat_max_deg, n_lat)
        lons = np.linspace(-180.0, 180.0, n_lon, endpoint=False)
        lat_mesh, lon_mesh = np.meshgrid(lats, lons, indexing="ij")
        grid = self.sample_batch(lat_mesh, lon_mesh, 0.0)
        return {
            "lat_min": self.lat_min_deg,
            "lat_max": self.lat_max_deg,
            "lon_min": -180.0,
            "lon_max": 180.0,
            "drift_deg_per_s": self.drift_deg_s,
            "rows": n_lat,
            "cols": n_lon,
            "mean_t0": round(float(grid.mean()), 4),
            "attribution": self.attribution,
            "values": [[round(float(v), 2) for v in row] for row in grid],
        }


@dataclass(slots=True)
class WorldModel:
    seed: int
    duration_s: float
    cloud_field: CloudFieldProtocol
    events: tuple[MaritimeEvent, ...]
    ground_stations: tuple[GroundStation, ...]
    conjunctions: tuple[ConjunctionThreat, ...]
    faults: tuple[FaultEvent, ...]
    base_jd: float
    event_by_id: dict[str, MaritimeEvent]
    weather_envelope: SpaceWeatherEnvelope | None = None

    @classmethod
    def build(
        cls,
        seed: int,
        duration_s: float,
        satellites: tuple[SatelliteSpec, ...],
        faults: tuple[FaultEvent, ...] = (),
        regional_backup_stations: bool = False,
        cloud_field: CloudFieldProtocol | None = None,
        weather_envelope: SpaceWeatherEnvelope | None = None,
    ) -> WorldModel:
        rng = np.random.Generator(np.random.PCG64(seed))
        resolved_cloud: CloudFieldProtocol = (
            cloud_field if cloud_field is not None else CloudField.generate(rng)
        )
        stations = default_ground_stations(regional_backup=regional_backup_stations)

        n_events = max(40, int(round(240.0 * (duration_s / 21600.0))))
        weights = np.array([c[4] for c in _SHIPPING_CORRIDORS], dtype=np.float64)
        weights /= weights.sum()
        events: list[MaritimeEvent] = []
        for idx in range(n_events):
            c_idx = int(rng.choice(len(_SHIPPING_CORRIDORS), p=weights))
            lon_c, lat_c, lon_s, lat_s, _ = _SHIPPING_CORRIDORS[c_idx]
            lon = ((lon_c + float(rng.normal(0.0, lon_s)) + 180.0) % 360.0) - 180.0
            lat = max(-5.8, min(5.8, lat_c + float(rng.normal(0.0, lat_s))))
            persistence_s = float(rng.uniform(900.0, 2700.0))
            start_s = float(rng.uniform(0.0, max(1.0, duration_s - 300.0)))
            end_s = min(duration_s, start_s + persistence_s)
            is_vessel = float(rng.random()) < 0.72
            kind = "dark_vessel" if is_vessel else "oil_spill"
            bbox_km = float(rng.uniform(2.0, 8.0) if is_vessel else rng.uniform(6.0, 20.0))
            priority = 1.0 if is_vessel else 0.85
            events.append(
                MaritimeEvent(
                    event_id=f"EVT-{seed:04d}-{idx:04d}",
                    kind=kind,
                    lat_deg=lat,
                    lon_deg=lon,
                    bbox_km=bbox_km,
                    start_s=start_s,
                    end_s=end_s,
                    priority=priority,
                )
            )
        events.sort(key=lambda e: (e.start_s, e.event_id))

        base_jd = julian_date(EPOCH_DT_DEFAULT)
        n_conj = max(2, int(round(3.0 * (duration_s / 21600.0))))
        conjunctions: list[ConjunctionThreat] = []
        target_pool = [s for s in satellites if s.sat_id.startswith("OPT-")] or list(satellites)
        sat_last_tca: dict[str, list[float]] = {s.sat_id: [] for s in target_pool}
        for idx in range(n_conj):
            sat = target_pool[idx % len(target_pool)]
            # Keep same-satellite threats separated by at least one orbit so per-orbit delta-v stays feasible.
            tca_s = float(rng.uniform(0.15 * duration_s, 0.90 * duration_s))
            for _ in range(25):
                if all(abs(tca_s - prev) > 6000.0 for prev in sat_last_tca[sat.sat_id]):
                    break
                tca_s = float(rng.uniform(0.10 * duration_s, 0.95 * duration_s))
            sat_last_tca[sat.sat_id].append(tca_s)
            active_start_s = max(0.0, tca_s - 600.0)
            active_end_s = min(duration_s, tca_s + 60.0)
            pos_tca, vel_tca = propagate_j2(sat, tca_s)
            raw_dir = np.cross(np.array(pos_tca), np.array(vel_tca))
            if float(np.linalg.norm(raw_dir)) < 1e-6:
                raw_dir = np.array([0.0, 0.0, 1.0])
            sign = 1.0 if float(rng.random()) >= 0.5 else -1.0
            u_avoid = normalize_vec3((float(raw_dir[0] * sign), float(raw_dir[1] * sign), float(raw_dir[2] * sign)))
            miss_m = float(rng.uniform(250.0, 650.0))
            conjunctions.append(
                ConjunctionThreat(
                    threat_id=f"CNJ-{seed:04d}-{idx:02d}",
                    sat_id=sat.sat_id,
                    tca_s=tca_s,
                    miss_dist_unmitigated_m=miss_m,
                    rel_pos_unit_eci=u_avoid,
                    active_start_s=active_start_s,
                    active_end_s=active_end_s,
                )
            )

        return cls(
            seed=seed,
            duration_s=duration_s,
            cloud_field=resolved_cloud,
            events=tuple(events),
            ground_stations=stations,
            conjunctions=tuple(conjunctions),
            faults=faults,
            base_jd=base_jd,
            event_by_id={e.event_id: e for e in events},
            weather_envelope=weather_envelope,
        )

    def jd_at(self, t_s: float) -> float:
        return self.base_jd + t_s / 86400.0

    def sun_dir_at(self, t_s: float) -> tuple[float, float, float]:
        return sun_direction_eci(self.jd_at(t_s))

    def active_events_at(self, t_s: float) -> tuple[MaritimeEvent, ...]:
        return tuple(ev for ev in self.events if ev.start_s <= t_s <= ev.end_s)

    def active_conjunctions_at(self, t_s: float) -> tuple[ConjunctionThreat, ...]:
        return tuple(c for c in self.conjunctions if c.active_start_s <= t_s <= c.active_end_s)

    def active_faults_at(self, t_s: float) -> tuple[FaultEvent, ...]:
        return tuple(f for f in self.faults if f.start_s <= t_s <= f.end_s)

    def is_ground_blackout(self, t_s: float) -> bool:
        return any(
            f.fault_type == FaultType.GROUND_BLACKOUT and f.start_s <= t_s <= f.end_s
            for f in self.faults
        )

    def visible_station_links(
        self,
        t_s: float,
        sat_positions: dict[str, tuple[float, float, float]],
    ) -> tuple[tuple[str, str], ...]:
        if self.is_ground_blackout(t_s):
            return ()
        jd = self.jd_at(t_s)
        links: list[tuple[str, str]] = []
        for sat_id, pos in sat_positions.items():
            for gs in self.ground_stations:
                if is_ground_station_visible(pos, gs.lat_deg, gs.lon_deg, jd, gs.min_elevation_deg):
                    links.append((sat_id, gs.station_id))
        return tuple(links)
