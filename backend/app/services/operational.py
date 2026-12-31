"""Offline marine alignment and recursive inference. No archive writes or network calls."""
import hashlib
import json
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import xarray as xr
import xgboost as xgb

FIELDS = ["chl", "sst", "sss", "nitrate", "phosphate", "silicate"]
SPATIAL = ["latitude_normalized", "longitude_normalized", "latitude_centered",
           "longitude_centered", "spatial_distance_from_center"]
SOURCES = {
    "chl_my": {"CHL": "my"}, "chl_nrt": {"CHL": "nrt"},
    "sst": {"thetao": "sst"}, "sss": {"so": "sss"},
    "nutrients": {"no3": "nitrate", "po4": "phosphate", "si": "silicate"},
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def align(folder, locations, issue, *, comparison=None):
    """Build daily matrices in location order. NRT takes priority during overlap."""
    dates = pd.date_range(issue - pd.Timedelta(days=44), issue + pd.Timedelta(days=3))
    coords = {k: xr.DataArray(locations[k].values, dims="point") for k in ("latitude", "longitude")}
    manifest = json.loads((folder / "retrieval_manifest.json").read_bytes())
    check(len(manifest) == 5 and {m["source"] for m in manifest} == set(SOURCES), "Sources")
    data = {}
    for m in manifest:
        src = m["source"]
        path = folder / "raw_netcdf" / Path(m["path"]).name
        check(sha(path) == m["sha256"], path.name)
        with xr.open_dataset(path, engine="h5netcdf") as ds:
            if "depth" in ds.dims:
                check(ds.sizes["depth"] == 1 and 0 <= ds.depth.item() < 1, "Surface depth")
                ds = ds.isel(depth=0)
            times = pd.DatetimeIndex(ds.time.values)
            check(times.equals(pd.date_range(m["start"], m["end"])), "Calendar " + src)
            if src.startswith("chl"):
                check(times.max() <= issue, "Future CHL")
            for name, field in SOURCES[src].items():
                da = ds[name].transpose("time", "latitude", "longitude")
                check(da.attrs["units"] == m["units"][name], field)
                da = da.sortby("latitude").sortby("longitude")
                da = da.where(np.isfinite(da))
                if src.startswith("chl"):
                    da = da.where(da > 0)
                if src in ("sst", "sss"):
                    # Match the float32 decimal representation across the notebook CSV boundary.
                    values = da.sel(**coords, method="nearest", tolerance=1e-5).values.astype(str).astype(float)
                else:
                    # Step 32C uses independent axes before point selection at coastal masks.
                    axes = {k: np.unique(v.values) for k, v in coords.items()}
                    values = da.interp(**axes, method="linear", kwargs={"fill_value": np.nan}).sel(**coords).values
                data[field] = pd.DataFrame(values, index=times, columns=locations.index).reindex(dates)
    overlap = data["my"].notna() & data["nrt"].notna()
    diff = (data["my"] - data["nrt"]).values[overlap.values]
    check(diff.size > 0, "No MY/NRT overlap")
    my = data["my"].values[overlap.values]
    nrt = data["nrt"].values[overlap.values]
    if comparison is not None:
        days = overlap.any(axis=1)
        check(overlap.loc[days].all().all(), "Incomplete daily overlap")
        for day in overlap.index[days]:
            comparison[str(day.date())] = np.stack(
                [data[k].loc[day].to_numpy() for k in ("my", "nrt")])
    def category(x):
        return np.where(x < 0.2126709519, 0, np.where(x > 0.4330995018, 2, 1))
    metrics = dict(paired_count=diff.size, mae=np.abs(diff).mean(), rmse=np.sqrt(np.mean(diff**2)),
                   pearson=np.corrcoef(my, nrt)[0, 1], maximum_absolute_difference=np.abs(diff).max(),
                   category_agreement_percentage=100 * np.mean(category(my) == category(nrt)))
    data["chl"] = data["nrt"].combine_first(data["my"])
    state = np.stack([data[k].values for k in FIELDS], axis=-1)
    check(np.isfinite(state[:, :, 1:]).all(), "Incomplete environmental inputs")
    return dates, state, metrics


def features(state, t, day, spatial, names):
    check(t >= 30 and np.isnan(state[t:, :, 0]).all(), "Insufficient history or future CHL leakage")
    row = {name: state[t, :, j] for j, name in enumerate(FIELDS) if j}
    row.update(year=day.year, month=day.month, day=day.day, day_of_year=day.dayofyear,
               day_of_week=day.dayofweek, week_of_year=day.isocalendar().week)
    for key, offset, period in (("day_of_year", day.dayofyear-1, 365),
                                ("month", day.month-1, 12), ("day_of_week", day.dayofweek, 7)):
        angle = 2 * np.pi * offset / period
        row[key + "_sin"], row[key + "_cos"] = np.sin(angle), np.cos(angle)
    for j, field in enumerate(FIELDS):
        for lag in ([1, 2, 3, 5, 7, 14, 30] if j == 0 else [1, 3, 7, 14]):
            row[f"{field}_lag_{lag}"] = state[t-lag, :, j]
        for width in (3, 7, 14):
            window = state[t-width:t, :, j]
            row[f"{field}_rolling_mean_{width}"] = window.mean(axis=0)
            if j == 0 and width != 3:
                row[f"chl_rolling_std_{width}"] = window.std(axis=0, ddof=1)
    row.update({k: spatial[k].values for k in SPATIAL})
    check(set(row) == set(names) and len(names) == 69, "Feature schema")
    frame = pd.DataFrame(row, columns=names)
    check(np.isfinite(frame.values).all(), "Incomplete history")
    return frame


def forecast(dates, state, spatial, model_dir, *, historical=False):
    """Fill trailing missing days first. Last three dates are the forecast horizon."""
    state = state.copy()
    known = np.isfinite(state[:, :, 0]).all(axis=1)
    first = int(known.sum())
    check(30 <= first <= len(dates)-3 and known[:first].all() and np.isnan(state[first:,:,0]).all(),
          "Invalid CHL boundary")
    model = xgb.Booster()
    model.load_model(model_dir / "xgboost_final_tuned_candidate.json")
    imputer = joblib.load(model_dir / "feature_median_imputer.joblib")
    scaler = joblib.load(model_dir / "feature_standard_scaler.joblib")
    rounds = (0, model.best_iteration + 1)
    for t in range(first, len(dates)):
        day = dates[t]
        raw = features(state, t, day, spatial, model.feature_names)
        imputed = imputer.transform(raw)
        scaled = scaler.transform(imputed)
        matrix = xgb.DMatrix(scaled, feature_names=model.feature_names)
        log = model.predict(matrix, iteration_range=rounds)
        # The historical rolling notebook applied expm1 directly to float32.
        if not historical:
            log = log.astype(float)
        state[t,:,0] = np.maximum(0, np.expm1(log))
        contributions = model.predict(matrix, iteration_range=rounds, pred_contribs=True)
        yield day, raw, imputed, scaled, log, state[t,:,0].copy(), contributions
