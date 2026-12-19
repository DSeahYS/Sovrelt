from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np
from scipy.ndimage import gaussian_filter

ERA5_ATTRIBUTION = (
    "Generated using Copernicus Climate Change Service (C3S) ERA5 information (CC-BY)"
)
_NETCDF_SUFFIXES = {".nc", ".nc4", ".cdf"}
_BAND_LAT_MIN = -15.0
_BAND_LAT_MAX = 15.0


class CloudFieldProtocol(Protocol):
    lat_min_deg: float
    lat_max_deg: float
    drift_deg_s: float
    attribution: str

    @property
    def drift_deg_per_s(self) -> float: ...

    def sample_scalar(self, lat_deg: float, lon_deg: float, t_s: float) -> float: ...

    def sample_batch(self, lats_deg: np.ndarray, lons_deg: np.ndarray, t_s: float) -> np.ndarray: ...

    def export_coarse_grid(self, n_lat: int = 16, n_lon: int = 72) -> dict[str, object]: ...


def _pick_key(candidates: tuple[str, ...], available: set[str], label: str) -> str:
    for key in candidates:
        if key in available:
            return key
    raise KeyError(f"Missing {label}; expected one of {candidates}, found {sorted(available)}")


def _times_to_seconds(raw_times: np.ndarray) -> np.ndarray:
    arr = np.asarray(raw_times)
    if arr.ndim == 0:
        return np.zeros(1, dtype=np.float64)
    if np.issubdtype(arr.dtype, np.datetime64):
        return ((arr - arr[0]) / np.timedelta64(1, "s")).astype(np.float64)
    vals = arr.astype(np.float64)
    return vals - vals[0]


def _normalize_grid(
    data: np.ndarray,
    lats: np.ndarray,
    lons: np.ndarray,
    times_s: np.ndarray,
    attribution: str,
    drift_deg_s: float = 0.0,
) -> ERA5CloudField:
    arr = np.asarray(data, dtype=np.float64)
    if arr.ndim == 2:
        arr = arr[np.newaxis, :, :]
    if arr.ndim != 3:
        raise ValueError(f"Expected 2D or 3D cloud-cover array, got shape {arr.shape}")

    lat_arr = np.asarray(lats, dtype=np.float64)
    lon_arr = np.asarray(lons, dtype=np.float64)
    t_arr = np.asarray(times_s, dtype=np.float64)

    if arr.shape != (t_arr.shape[0], lat_arr.shape[0], lon_arr.shape[0]):
        raise ValueError(
            f"Grid shape {arr.shape} does not match coords ({t_arr.shape[0]}, {lat_arr.shape[0]}, {lon_arr.shape[0]})"
        )

    if lat_arr.shape[0] > 1 and lat_arr[0] > lat_arr[-1]:
        lat_arr = lat_arr[::-1]
        arr = arr[:, ::-1, :]
    lat_order = np.argsort(lat_arr)
    if not np.all(lat_order == np.arange(lat_arr.shape[0])):
        lat_arr = lat_arr[lat_order]
        arr = arr[:, lat_order, :]

    band_mask = (lat_arr >= _BAND_LAT_MIN - 1e-9) & (lat_arr <= _BAND_LAT_MAX + 1e-9)
    if np.any(band_mask):
        lat_arr = lat_arr[band_mask]
        arr = arr[:, band_mask, :]
    else:
        nearest = int(np.argmin(np.abs(lat_arr)))
        lat_arr = lat_arr[nearest : nearest + 1]
        arr = arr[:, nearest : nearest + 1, :]
    lat_arr = np.clip(lat_arr, _BAND_LAT_MIN, _BAND_LAT_MAX)

    lon_wrapped = np.mod(lon_arr, 360.0)
    lon_order = np.argsort(lon_wrapped)
    lon_wrapped = lon_wrapped[lon_order]
    arr = arr[:, :, lon_order]
    _, unique_idx = np.unique(np.round(lon_wrapped, 9), return_index=True)
    if unique_idx.shape[0] != lon_wrapped.shape[0]:
        lon_wrapped = lon_wrapped[unique_idx]
        arr = arr[:, :, unique_idx]

    t_order = np.argsort(t_arr)
    if not np.all(t_order == np.arange(t_arr.shape[0])):
        t_arr = t_arr[t_order]
        arr = arr[t_order, :, :]

    cleaned = np.clip(np.nan_to_num(arr, nan=0.0, posinf=1.0, neginf=0.0), 0.0, 1.0)
    return ERA5CloudField(
        values=np.ascontiguousarray(cleaned, dtype=np.float32),
        lats_deg=np.ascontiguousarray(lat_arr, dtype=np.float64),
        lons_deg=np.ascontiguousarray(lon_wrapped, dtype=np.float64),
        times_s=np.ascontiguousarray(t_arr, dtype=np.float64),
        attribution=attribution,
        drift_deg_s=float(drift_deg_s),
    )


@dataclass(slots=True)
class ERA5CloudField:
    values: np.ndarray
    lats_deg: np.ndarray
    lons_deg: np.ndarray
    times_s: np.ndarray
    attribution: str = ERA5_ATTRIBUTION
    drift_deg_s: float = 0.0
    lat_min_deg: float = _BAND_LAT_MIN
    lat_max_deg: float = _BAND_LAT_MAX

    def __post_init__(self) -> None:
        self.lat_min_deg = float(self.lats_deg[0])
        self.lat_max_deg = float(self.lats_deg[-1])

    @property
    def drift_deg_per_s(self) -> float:
        return self.drift_deg_s

    @classmethod
    def from_path(cls, path: str | Path) -> ERA5CloudField:
        file_path = Path(path)
        suffix = file_path.suffix.lower()
        if suffix in _NETCDF_SUFFIXES:
            import xarray as xr

            with xr.open_dataset(file_path, engine="netcdf4") as ds:
                var_name = _pick_key(("tcc", "total_cloud_cover"), set(ds.data_vars), "cloud variable")
                da = ds[var_name]
                coord_names = set(da.dims) | set(ds.coords)
                lat_name = _pick_key(("latitude", "lat"), coord_names, "latitude coordinate")
                lon_name = _pick_key(("longitude", "lon"), coord_names, "longitude coordinate")
                time_name: str | None = None
                for cand in ("valid_time", "time"):
                    if cand in da.dims:
                        time_name = cand
                        break
                if time_name is not None:
                    da = da.transpose(time_name, lat_name, lon_name)
                    times_s = _times_to_seconds(ds[time_name].values)
                else:
                    da = da.transpose(lat_name, lon_name)
                    times_s = np.zeros(1, dtype=np.float64)
                attr = str(ds.attrs.get("attribution", ERA5_ATTRIBUTION))
                drift = float(ds.attrs.get("drift_deg_per_s", 0.0))
                return _normalize_grid(
                    data=da.values,
                    lats=ds[lat_name].values,
                    lons=ds[lon_name].values,
                    times_s=times_s,
                    attribution=attr,
                    drift_deg_s=drift,
                )

        if suffix == ".npz":
            with np.load(file_path, allow_pickle=False) as archive:
                keys = set(archive.files)
                var_name = _pick_key(("tcc", "total_cloud_cover", "values"), keys, "cloud array")
                lat_name = _pick_key(("latitude", "lat", "lats"), keys, "latitude array")
                lon_name = _pick_key(("longitude", "lon", "lons"), keys, "longitude array")
                time_key = next((k for k in ("valid_time", "time", "times_s") if k in keys), None)
                times_s = (
                    _times_to_seconds(archive[time_key])
                    if time_key is not None
                    else np.zeros(1, dtype=np.float64)
                )
                attr = str(archive["attribution"].item()) if "attribution" in keys else ERA5_ATTRIBUTION
                drift = float(archive["drift_deg_per_s"].item()) if "drift_deg_per_s" in keys else 0.0
                return _normalize_grid(
                    data=archive[var_name],
                    lats=archive[lat_name],
                    lons=archive[lon_name],
                    times_s=times_s,
                    attribution=attr,
                    drift_deg_s=drift,
                )

        raise ValueError(
            f"Unsupported cloud data format '{file_path.suffix}'. Expected .nc, .nc4, .cdf, or .npz."
        )

    def _time_bracket(self, t_s: float) -> tuple[int, int, float]:
        n_t = self.times_s.shape[0]
        if n_t == 1 or t_s <= self.times_s[0]:
            return 0, 0, 0.0
        if t_s >= self.times_s[-1]:
            return n_t - 1, n_t - 1, 0.0
        idx = int(np.searchsorted(self.times_s, t_s, side="right"))
        i0 = idx - 1
        i1 = idx
        span = float(self.times_s[i1] - self.times_s[i0])
        wt = (float(t_s) - float(self.times_s[i0])) / span if span > 1e-12 else 0.0
        return i0, i1, wt

    def _lat_bracket_scalar(self, lat_deg: float) -> tuple[int, int, float]:
        n_lat = self.lats_deg.shape[0]
        lat_c = max(self.lat_min_deg, min(self.lat_max_deg, max(_BAND_LAT_MIN, min(_BAND_LAT_MAX, lat_deg))))
        if n_lat == 1 or lat_c <= self.lats_deg[0]:
            return 0, 0, 0.0
        if lat_c >= self.lats_deg[-1]:
            return n_lat - 1, n_lat - 1, 0.0
        idx = int(np.searchsorted(self.lats_deg, lat_c, side="right"))
        i0 = idx - 1
        i1 = idx
        span = float(self.lats_deg[i1] - self.lats_deg[i0])
        wy = (lat_c - float(self.lats_deg[i0])) / span if span > 1e-12 else 0.0
        return i0, i1, wy

    def _lon_bracket_scalar(self, lon_deg: float) -> tuple[int, int, float]:
        n_lon = self.lons_deg.shape[0]
        lon_q = float(lon_deg) % 360.0
        if n_lon == 1:
            return 0, 0, 0.0
        idx = int(np.searchsorted(self.lons_deg, lon_q, side="right"))
        if idx == 0:
            i0, i1 = n_lon - 1, 0
            lon0 = float(self.lons_deg[-1]) - 360.0
            lon1 = float(self.lons_deg[0])
        elif idx == n_lon:
            i0, i1 = n_lon - 1, 0
            lon0 = float(self.lons_deg[-1])
            lon1 = float(self.lons_deg[0]) + 360.0
        else:
            i0, i1 = idx - 1, idx
            lon0 = float(self.lons_deg[i0])
            lon1 = float(self.lons_deg[i1])
        span = lon1 - lon0
        wx = (lon_q - lon0) / span if span > 1e-12 else 0.0
        return i0, i1, wx

    def sample_scalar(self, lat_deg: float, lon_deg: float, t_s: float) -> float:
        t0, t1, wt = self._time_bracket(t_s)
        y0, y1, wy = self._lat_bracket_scalar(lat_deg)
        x0, x1, wx = self._lon_bracket_scalar(lon_deg)

        g0 = self.values[t0]
        v00 = float(g0[y0, x0])
        v01 = float(g0[y0, x1])
        v10 = float(g0[y1, x0])
        v11 = float(g0[y1, x1])
        s0 = (1.0 - wy) * ((1.0 - wx) * v00 + wx * v01) + wy * ((1.0 - wx) * v10 + wx * v11)
        if t1 == t0 or wt == 0.0:
            return float(max(0.0, min(1.0, s0)))

        g1 = self.values[t1]
        u00 = float(g1[y0, x0])
        u01 = float(g1[y0, x1])
        u10 = float(g1[y1, x0])
        u11 = float(g1[y1, x1])
        s1 = (1.0 - wy) * ((1.0 - wx) * u00 + wx * u01) + wy * ((1.0 - wx) * u10 + wx * u11)
        val = (1.0 - wt) * s0 + wt * s1
        return float(max(0.0, min(1.0, val)))

    def sample_batch(self, lats_deg: np.ndarray, lons_deg: np.ndarray, t_s: float) -> np.ndarray:
        lat_arr = np.clip(
            np.asarray(lats_deg, dtype=np.float64),
            max(_BAND_LAT_MIN, self.lat_min_deg),
            min(_BAND_LAT_MAX, self.lat_max_deg),
        )
        lon_q = np.mod(np.asarray(lons_deg, dtype=np.float64), 360.0)
        n_lat = self.lats_deg.shape[0]
        n_lon = self.lons_deg.shape[0]

        if n_lat == 1:
            y0 = np.zeros_like(lat_arr, dtype=np.int32)
            y1 = y0
            wy = np.zeros_like(lat_arr, dtype=np.float64)
        else:
            yi = np.clip(np.searchsorted(self.lats_deg, lat_arr, side="right"), 1, n_lat - 1)
            y0 = (yi - 1).astype(np.int32)
            y1 = yi.astype(np.int32)
            span_y = np.maximum(self.lats_deg[y1] - self.lats_deg[y0], 1e-12)
            wy = np.clip((lat_arr - self.lats_deg[y0]) / span_y, 0.0, 1.0)

        if n_lon == 1:
            x0 = np.zeros_like(lon_q, dtype=np.int32)
            x1 = x0
            wx = np.zeros_like(lon_q, dtype=np.float64)
        else:
            xi = np.searchsorted(self.lons_deg, lon_q, side="right")
            x0 = ((xi - 1) % n_lon).astype(np.int32)
            x1 = (xi % n_lon).astype(np.int32)
            lon0 = np.where(xi == 0, self.lons_deg[-1] - 360.0, self.lons_deg[x0])
            lon1 = np.where(xi == n_lon, self.lons_deg[0] + 360.0, self.lons_deg[x1])
            span_x = np.maximum(lon1 - lon0, 1e-12)
            wx = np.clip((lon_q - lon0) / span_x, 0.0, 1.0)

        t0, t1, wt = self._time_bracket(t_s)
        g0 = self.values[t0]
        s0 = (1.0 - wy) * ((1.0 - wx) * g0[y0, x0] + wx * g0[y0, x1]) + wy * (
            (1.0 - wx) * g0[y1, x0] + wx * g0[y1, x1]
        )
        if t1 == t0 or wt == 0.0:
            return np.clip(s0, 0.0, 1.0)
        g1 = self.values[t1]
        s1 = (1.0 - wy) * ((1.0 - wx) * g1[y0, x0] + wx * g1[y0, x1]) + wy * (
            (1.0 - wx) * g1[y1, x0] + wx * g1[y1, x1]
        )
        return np.clip((1.0 - wt) * s0 + wt * s1, 0.0, 1.0)

    def mean_cloud_fraction(self, t_s: float) -> float:
        t0, t1, wt = self._time_bracket(t_s)
        if t1 == t0 or wt == 0.0:
            return float(self.values[t0].mean())
        return float((1.0 - wt) * self.values[t0].mean() + wt * self.values[t1].mean())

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


def write_synthetic_era5_netcdf(
    path: str | Path,
    seed: int = 42,
    num_hours: int = 6,
) -> Path:
    import xarray as xr

    if num_hours < 1:
        raise ValueError("num_hours must be >= 1")
    out_path = Path(path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    rng = np.random.Generator(np.random.PCG64(seed))
    n_times = num_hours + 1
    lats_desc = np.linspace(15.0, -15.0, 61, dtype=np.float64)
    lons_360 = np.linspace(0.0, 360.0, 360, endpoint=False, dtype=np.float64)
    valid_time = np.datetime64("2026-06-01T00:00:00") + np.arange(n_times) * np.timedelta64(1, "h")

    z1 = gaussian_filter(rng.standard_normal((lats_desc.size, lons_360.size)), sigma=(2.6, 4.2), mode=("nearest", "wrap"))
    z2 = gaussian_filter(rng.standard_normal((lats_desc.size, lons_360.size)), sigma=(2.6, 4.2), mode=("nearest", "wrap"))
    z1 = (z1 - float(z1.mean())) / max(float(z1.std()), 1e-6)
    z2 = (z2 - float(z2.mean())) / max(float(z2.std()), 1e-6)

    frames = np.empty((n_times, lats_desc.size, lons_360.size), dtype=np.float32)
    for idx in range(n_times):
        t_s = idx * 3600.0
        phase = 0.00028 * t_s
        z = np.cos(phase) * np.roll(z1, -idx, axis=1) + np.sin(phase) * np.roll(z2, -idx, axis=1)
        frames[idx] = np.clip(1.0 / (1.0 + np.exp(-(3.2 * z + 1.45))), 0.0, 1.0).astype(np.float32)

    ds = xr.Dataset(
        data_vars={
            "tcc": (
                ("valid_time", "latitude", "longitude"),
                frames,
                {
                    "long_name": "Total cloud cover",
                    "standard_name": "cloud_area_fraction",
                    "units": "(0 - 1)",
                },
            )
        },
        coords={
            "valid_time": valid_time,
            "latitude": (
                "latitude",
                lats_desc,
                {"standard_name": "latitude", "units": "degrees_north", "axis": "Y"},
            ),
            "longitude": (
                "longitude",
                lons_360,
                {"standard_name": "longitude", "units": "degrees_east", "axis": "X"},
            ),
        },
        attrs={
            "Conventions": "CF-1.7",
            "institution": "Synthetic offline fixture matching C3S ERA5 schema",
            "source": "Sovrelt Twin synthetic tropical cloud generator",
            "attribution": ERA5_ATTRIBUTION,
            "drift_deg_per_s": -0.00025,
        },
    )
    encoding = {
        "tcc": {"zlib": True, "complevel": 4, "dtype": "float32"},
        "valid_time": {"units": "seconds since 2026-06-01T00:00:00", "calendar": "proleptic_gregorian"},
    }
    ds.to_netcdf(out_path, engine="netcdf4", encoding=encoding)
    return out_path
