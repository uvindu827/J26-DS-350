"""Offline, read-only December 23 regression from raw NetCDF to CHL and SHAP."""
import hashlib
import json

import numpy as np
import pandas as pd

from app.services.operational import FIELDS, SPATIAL, align, check, forecast, sha
from sync_research import DATA, FEATURES, MODEL, ROOT, SOURCE, derive, references, report

ISSUE = "2026-12-23"
SNAPSHOT = DATA / "automation/regional_snapshots/20261223T060833879726Z"


def csv(path):
    return pd.read_csv(path, float_precision="round_trip")


def verify():
    previous = None
    stages = []
    for step in "BCDE":
        path, = SNAPSHOT.rglob(f"step_31.9P_16T_32{step}_*.json")
        record = json.loads(path.read_bytes())
        check(record["technical_status"] == "PASS" and record["issue_plan"]["issue_date"] == ISSUE, step)
        if previous:
            check(record["source_checkpoint_sha256"] == previous, "Broken checkpoint " + step)
        for name, expected in record["output_hashes"].items():
            check(sha(path.parent / name) == expected, name)
        previous = sha(path)
        stages.append(path.parent)
    archive = ROOT / "forecasts" / ISSUE
    fr, fh = report(archive, "step_31.9P_16T_32F_prospective_archive.json", "PASS")
    sr, _ = report(ROOT / "shap" / ISSUE, "OPERATIONAL_SHAP_REPORT.json", "OPERATIONAL_SHAP_FINALIZED")
    check(previous == fr["source_checkpoint_sha256"] and fh == sr["archive_commit_sha256"], "Archive link")
    protected = csv(SNAPSHOT / "protected_integrity_check.csv")
    for name in ["feature_median_imputer.joblib", "feature_standard_scaler.joblib", "xgboost_final_tuned_candidate.json"]:
        check(sha(MODEL / name) in set(protected.sha256), name)
    return stages


def spatial_lookup(locations):
    # Static metadata only, from two earlier issues. No Dec 23 predictor rows are used.
    sources = []
    for day in ("2026-12-21", "2026-12-22"):
        folder = ROOT / "shap" / day
        report(folder, "OPERATIONAL_SHAP_REPORT.json", "OPERATIONAL_SHAP_FINALIZED")
        sources.append(pd.read_csv(folder / "operational_shap_raw_features.csv",
                                   usecols=["location_id", *SPATIAL], float_precision="round_trip"))
    lookup = pd.concat(sources).drop_duplicates().set_index("location_id")
    check(lookup.index.is_unique and set(lookup.index) == set(locations.index), "Spatial coverage")
    encoded = locations.join(lookup[SPATIAL]).to_csv(lineterminator="\n").encode()
    protected = csv(SNAPSHOT / "protected_integrity_check.csv")
    expected, = protected.loc[protected.path.str.endswith("/operational_location_spatial_lookup.csv"), "sha256"]
    check(hashlib.sha256(encoded).hexdigest() == expected, "Original spatial lookup fingerprint")
    return lookup.loc[locations.index]


def replay():
    _, aligned, _, recursive = verify()
    locations = csv(SOURCE / "visualization_locations.csv").set_index("location_id").sort_index()
    check(len(locations) == 34 and locations.index.is_unique, "Locations")
    spatial = spatial_lookup(locations)
    dates, state, metrics = align(SNAPSHOT, locations, pd.Timestamp(ISSUE))
    print("MY/NRT overlap", metrics)
    ref = json.loads((aligned / "chl_compatibility_metrics.json").read_bytes())
    for key, value in metrics.items():
        # Maximum point discrepancy inherits the alignment tolerance.
        tolerance = 1e-8 if key == "maximum_absolute_difference" else 1e-9
        np.testing.assert_allclose(value, ref[key], atol=tolerance, rtol=0)
    panel = csv(aligned / "candidate_operational_marine_panel.csv").set_index(["date", "location_id"])
    idx = pd.MultiIndex.from_product([dates.strftime("%Y-%m-%d"), locations.index])
    expected = panel.loc[idx, FIELDS].values.reshape(state.shape)
    np.testing.assert_allclose(state, expected, atol=1e-8, rtol=0, equal_nan=True)
    result = list(forecast(dates, state, spatial, MODEL))
    check(len(result) == 5, "Expected two gap dates and three forecast dates")
    idx = pd.MultiIndex.from_product([[str(item[0].date()) for item in result], locations.index])
    errors = {"panel": float(np.nanmax(abs(expected-state)))}
    for n, label in enumerate(["raw", "imputed", "scaled"], start=1):
        saved = csv(recursive / f"recursive_{label}_features.csv").set_index(["date","location_id"])
        actual = np.vstack([item[n] for item in result])
        reference = saved.loc[idx, FEATURES].values
        errors[label] = float(np.max(abs(actual-reference)))
        print(label, errors[label])
        np.testing.assert_allclose(actual, reference, rtol=0, atol=1e-7)
    saved = csv(recursive / "all_recursive_predictions.csv").set_index(["target_date","location_id"]).loc[idx]
    log, chl = [np.concatenate([item[n] for item in result]) for n in (4,5)]
    errors["chl"] = float(np.max(abs(chl-saved.predicted_chl.values)))
    np.testing.assert_allclose(log, saved.predicted_log1p_chl, atol=1e-6, rtol=0)
    np.testing.assert_allclose(chl, saved.predicted_chl, atol=5e-6, rtol=0)
    contributions = np.vstack([item[6] for item in result[-3:]])
    future = idx[-102:]
    def match(path):
        return csv(path).set_index(["target_date", "location_id"]).loc[future]

    shap = ROOT / "shap" / ISSUE
    values = match(shap / "operational_shap_values.csv")[FEATURES]
    bases = match(shap / "operational_shap_base_values.csv").base_value_log1p
    target = np.column_stack([values.values, bases.values])
    errors["shap"] = float(np.max(abs(contributions-target)))
    np.testing.assert_allclose(contributions, target, atol=1e-5, rtol=0)
    archived = match(ROOT / "forecasts" / ISSUE / "prospective_forecast_archive.csv")
    np.testing.assert_allclose(chl[-102:], archived.predicted_chl, atol=5e-6, rtol=0)
    groups, margins, *_ = references(ROOT)
    for row, pred, vector in zip(archived.to_dict("records"), chl[-102:], contributions):
        row["predicted_chl"] = pred
        derive(row, dict(zip(FEATURES, vector[:-1])), vector[-1], groups, margins)
    print("PASS: 68 gap estimates, 102 forecasts, 7038 contributions. Maximum absolute errors:", errors)
    return errors


if __name__ == "__main__":
    replay()
