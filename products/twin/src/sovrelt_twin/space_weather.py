from __future__ import annotations

import json
import math
import urllib.request
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

SWPC_KP_URL = "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json"
SWPC_PROTONS_URL = "https://services.swpc.noaa.gov/json/goes/primary/integral-protons-1-day.json"
DEFAULT_FIXTURE_PATH = (
    Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "noaa_swpc_sample.json"
)


class StormScale(str, Enum):
    G0 = "G0"
    G1 = "G1"
    G2 = "G2"
    G3 = "G3"
    G4 = "G4"
    G5 = "G5"


_STORM_POLICY: dict[StormScale, tuple[float, float]] = {
    StormScale.G0: (1.0, 30.0),
    StormScale.G1: (1.15, 22.0),
    StormScale.G2: (1.35, 15.0),
    StormScale.G3: (1.60, 10.0),
    StormScale.G4: (2.0, 5.0),
    StormScale.G5: (2.6, 2.0),
}


@dataclass(frozen=True, slots=True)
class SpaceWeatherEnvelope:
    kp_index: float
    proton_flux_pfu: float
    storm_scale: StormScale
    drag_cone_multiplier: float
    watchdog_poll_interval_s: float
    source: str
    timestamp_utc: str

    def to_dict(self) -> dict[str, float | str]:
        return {
            "kp_index": self.kp_index,
            "proton_flux_pfu": self.proton_flux_pfu,
            "storm_scale": self.storm_scale.value,
            "drag_cone_multiplier": self.drag_cone_multiplier,
            "watchdog_poll_interval_s": self.watchdog_poll_interval_s,
            "source": self.source,
            "timestamp_utc": self.timestamp_utc,
        }


def map_kp_to_storm_scale(kp_index: float) -> StormScale:
    kp_val = float(kp_index)
    if not math.isfinite(kp_val):
        raise ValueError("kp_index must be finite.")
    kp = max(0.0, kp_val)
    if kp < 5.0:
        return StormScale.G0
    if kp < 6.0:
        return StormScale.G1
    if kp < 7.0:
        return StormScale.G2
    if kp < 8.0:
        return StormScale.G3
    if kp < 9.0:
        return StormScale.G4
    return StormScale.G5


def compute_weather_envelope(
    kp_index: float,
    proton_flux_pfu: float,
    source: str = "offline-fixture",
    timestamp_utc: str = "",
) -> SpaceWeatherEnvelope:
    kp_val = float(kp_index)
    flux_val = float(proton_flux_pfu)
    if not math.isfinite(kp_val):
        raise ValueError("kp_index must be finite.")
    if not math.isfinite(flux_val):
        raise ValueError("proton_flux_pfu must be finite.")
    kp = max(0.0, kp_val)
    flux = max(0.0, flux_val)
    scale = map_kp_to_storm_scale(kp)
    drag_mult, poll_s = _STORM_POLICY[scale]
    if flux >= 10000.0:
        poll_s = min(poll_s, 2.0)
    elif flux >= 1000.0:
        poll_s = min(poll_s, 5.0)
    return SpaceWeatherEnvelope(
        kp_index=kp,
        proton_flux_pfu=flux,
        storm_scale=scale,
        drag_cone_multiplier=drag_mult,
        watchdog_poll_interval_s=poll_s,
        source=source,
        timestamp_utc=timestamp_utc,
    )


def _extract_latest_kp(records: list[object]) -> tuple[float, str]:
    for entry in reversed(records):
        if isinstance(entry, dict) and "kp_index" in entry:
            raw_kp = entry["kp_index"]
            if raw_kp is None:
                continue
            try:
                kp = float(raw_kp)
            except (TypeError, ValueError):
                continue
            if not math.isfinite(kp):
                continue
            return kp, str(entry.get("time_tag", ""))
        if isinstance(entry, list) and len(entry) >= 2:
            if entry[1] is None:
                continue
            try:
                kp = float(entry[1])
            except (TypeError, ValueError):
                continue
            if not math.isfinite(kp):
                continue
            return kp, str(entry[0])
    raise ValueError("No valid kp_index record found in SWPC planetary K-index payload.")


def _extract_latest_proton_flux(records: list[object]) -> tuple[float, str]:
    for entry in reversed(records):
        if isinstance(entry, dict) and entry.get("energy") == ">=10 MeV" and "flux" in entry:
            raw_flux = entry["flux"]
            if raw_flux is None:
                continue
            try:
                flux = float(raw_flux)
            except (TypeError, ValueError):
                continue
            if not math.isfinite(flux):
                continue
            return flux, str(entry.get("time_tag", ""))
    raise ValueError("No valid >=10 MeV proton flux record found in SWPC proton payload.")


def load_swpc_fixture(path: str | Path, scenario: str = "G0") -> SpaceWeatherEnvelope:
    fixture_path = Path(path)
    payload = json.loads(fixture_path.read_text(encoding="utf-8"))
    scenarios = payload.get("scenarios", {})
    if scenario not in scenarios:
        raise KeyError(f"Scenario '{scenario}' not found in {fixture_path}.")
    record = scenarios[scenario]
    kp_index, kp_ts = _extract_latest_kp(record["planetary_k_index"])
    proton_flux_pfu, proton_ts = _extract_latest_proton_flux(record["integral_protons"])
    timestamp_utc = str(record.get("timestamp_utc") or proton_ts or kp_ts)
    return compute_weather_envelope(
        kp_index=kp_index,
        proton_flux_pfu=proton_flux_pfu,
        source=f"offline-fixture:{fixture_path.name}:{scenario}",
        timestamp_utc=timestamp_utc,
    )


def _fetch_json(url: str, timeout_s: float) -> list[object]:
    req = urllib.request.Request(url, headers={"User-Agent": "sovrelt-twin/0.1"})
    with urllib.request.urlopen(req, timeout=timeout_s) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if not isinstance(data, list):
        raise ValueError(f"Expected JSON list from {url}.")
    return data


def fetch_live_swpc_envelope(
    timeout_s: float = 5.0,
    fallback_path: str | Path | None = None,
) -> SpaceWeatherEnvelope:
    try:
        kp_records = _fetch_json(SWPC_KP_URL, timeout_s)
        proton_records = _fetch_json(SWPC_PROTONS_URL, timeout_s)
        kp_index, kp_ts = _extract_latest_kp(kp_records)
        proton_flux_pfu, proton_ts = _extract_latest_proton_flux(proton_records)
        return compute_weather_envelope(
            kp_index=kp_index,
            proton_flux_pfu=proton_flux_pfu,
            source="noaa-swpc-live",
            timestamp_utc=proton_ts or kp_ts,
        )
    except Exception:
        resolved = DEFAULT_FIXTURE_PATH if fallback_path is None else Path(fallback_path)
        if resolved.exists():
            return load_swpc_fixture(resolved, scenario="G0")
        return compute_weather_envelope(
            kp_index=2.0,
            proton_flux_pfu=0.42,
            source="offline-fallback-default",
            timestamp_utc="",
        )
