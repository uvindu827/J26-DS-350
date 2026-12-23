"""Verify dated research exports and append complete issues. Default is a disposable replay."""
import argparse
import csv
import hashlib
import json
import math
import sqlite3
import tempfile
from contextlib import closing
from datetime import date, timedelta, datetime, timezone
from pathlib import Path

import numpy as np
import joblib
import pandas as pd
import xgboost as xgb

from import_research import DATA, DB, SOURCE, require

ROOT = DATA / "incremental"
MODE = "prospective_operational"
MODEL = DATA.parent / "saved_models/xgboost_final_tuned"
GROUPS = ["Biological", "Physical", "Nutrient", "Temporal", "Spatial"]
KEY = ["forecast_mode", "issue_date", "target_date", "location_id", "forecast_horizon"]
MANIFEST = json.loads((SOURCE / "backend_handoff_manifest.json").read_text())
FEATURES = MANIFEST["features"]
LOW, HIGH = 0.2126709519, 0.4330995018


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def report(folder, name, status, subset=None):
    path = folder / name
    marker = folder / "COMMITTED.json"
    require(json.loads(marker.read_bytes())["report_sha256"] == digest(path), str(path))
    data = json.loads(path.read_bytes())
    require(data["technical_status"] == status, str(path))
    hashes = data["output_hashes"]
    for file in subset or hashes:
        require(Path(file).name == file and digest(folder / file) == hashes[file], file)
    return data, digest(marker)


def read(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def references(root):
    group = root / "reference/grouped_shap"
    uncertainty = root / "reference/uncertainty"
    mapping = "feature_group_mapping.csv"
    calibration = "adaptive_calibration_parameters.csv"
    _, gh = report(group, "GROUPED_SHAP_REPORT.json", "GROUPED_SHAP_FINALIZED", [mapping])
    _, uh = report(uncertainty, "ADAPTIVE_UNCERTAINTY_REPORT.json",
                   "ADAPTIVE_UNCERTAINTY_COMPARISON_FINALIZED", [calibration])
    groups = {r["feature"]: r["group"] for r in read(group / mapping)}
    margins = {int(r["forecast_horizon"]): float(r["margin_log1p"]) for r in read(uncertainty / calibration)}
    require(set(groups) == set(FEATURES) and set(groups.values()) == set(GROUPS), "Feature mapping")
    require(set(margins) == {1, 2, 3} and all(math.isfinite(v) and v > 0 for v in margins.values()), "Margins")
    return groups, margins, gh, uh


def derive(row, values, base, groups, margins):
    chl = float(row["predicted_chl"])
    category = "Low" if chl < LOW else "High" if chl > HIGH else "Medium"
    require(category == row["productivity_category"], "Productivity mismatch")
    total = sum(values.values())
    require(abs(math.expm1(base + total) - chl) < 5e-6, "SHAP reconstruction")
    net = {g: sum(v for k, v in values.items() if groups[k] == g) for g in GROUPS}
    dominant = max(net, key=lambda g: abs(net[g]))
    direction = "positive" if net[dominant] > 0 else "negative" if net[dominant] < 0 else "neutral"
    margin = margins[int(row["forecast_horizon"])]
    lo = max(0, math.expm1(math.log1p(chl) - margin))
    hi = math.expm1(math.log1p(chl) + margin)
    possible = "|".join(c for c, ok in (("Low", lo < LOW), ("Medium", lo <= HIGH and hi >= LOW),
                                        ("High", hi > HIGH)) if ok)
    extra = {g + "_shap_log1p": v for g, v in net.items()}
    extra.update(base_value_log1p=base, dominant_group=dominant, dominant_group_direction=direction,
                 lower_chl=lo, upper_chl=hi, possible_categories=possible, category_stable="|" not in possible,
                 uncertainty_status="retrospective_provisional_not_prospectively_validated",
                 enhanced_provenance="derived_from_saved_SHAP_and_frozen_margins")

    def top(sign):
        ranked = sorted(values.items(), key=lambda pair: -sign * pair[1])
        return ", ".join(f"{k} ({v:+.6f})" for k, v in [(k,v) for k,v in ranked if sign*v > 0][:3])

    simple = (f"Predicted CHL is {chl:.4f} mg/m\u00b3 ({category} productivity). The largest net feature group is "
              f"{dominant} ({direction} contribution relative to the model baseline). The provisional interval "
              f"is {lo:.4f}\u2013{hi:.4f} mg/m\u00b3; it is not a validated guarantee. CHL is not a direct fish abundance prediction.")
    scientific = (f"Saved SHAP contributions on log1p CHL scale: positive {top(1)}; negative {top(-1)}. "
                  f"Base value {base:.8f}; net contribution {total:+.8f}. Contributions explain model output, "
                  f"not causal environmental effects. Retrospective provisional interval; possible categories {possible}. "
                  "Prospective coverage not validated.")
    return extra, dict(simple_explanation=simple, scientific_explanation=scientific,
                       explanation_provenance="backend_template_from_saved_artifacts", natural_language_status="derived")


def baseline(db, groups, margins):
    # Reproduce the notebook's newer deterministic template before using it for new issues.
    rows = db.execute("SELECT * FROM forecasts JOIN shap_values USING (" + ",".join(KEY) +
                      ") JOIN explanations USING (" + ",".join(KEY) +
                      ") WHERE explanation_provenance='new_template_from_saved_artifacts'")
    count = 0
    for row in rows:
        extra, text = derive(row, {k: row[k] for k in FEATURES}, row["base_value_log1p"], groups, margins)
        for k,v in extra.items():
            require(abs(row[k]-v) < 1e-10 if isinstance(v,float) else row[k] == v, k)
        for k in ("simple_explanation", "scientific_explanation"):
            require(text[k] == row[k], f"{text[k]} vs {row[k]}")
        count += 1
    require(count == 306, "Frozen template baseline")


def insert(db, table, records):
    columns = list(records[0])
    require(all(list(r) == columns for r in records), "Inconsistent schema")
    allowed = {r[1] for r in db.execute(f"PRAGMA table_info({table})")}
    require(set(columns) <= allowed, str(set(columns)-allowed))
    db.executemany(f"INSERT INTO {table} ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)})",
                   [tuple(r.values()) for r in records])


def prepare(root, issue, refs, locations, model, model_hash):
    forecasts = root / "forecasts" / issue
    shap = root / "shap" / issue
    fr, fh = report(forecasts, "step_31.9P_16T_32F_prospective_archive.json", "PASS")
    sr, sh = report(shap, "OPERATIONAL_SHAP_REPORT.json", "OPERATIONAL_SHAP_FINALIZED")
    require(sr["archive_commit_sha256"] == fh and sr["issue_date"] == fr["issue_plan"]["issue_date"] == issue,
            "Unmatched reports")
    groups, margins, gh, uh = refs
    start = date.fromisoformat(issue)
    pred = read(forecasts / "prospective_forecast_archive.csv")
    require(len(pred) == 102 and len(locations) == 34, "Incomplete issue")

    def aligned(name):
        data = read(shap / ("operational_shap_" + name + ".csv"))
        by_key = {r["archive_key"]: r for r in data}
        require(len(by_key) == len(data) == 102, name)
        rows = [by_key[r["archive_key"]] for r in pred]
        for row, archive in zip(rows, pred):
            require(all(row[k] == archive[k] for k in KEY[1:]), name)
        return rows

    values = aligned("values")
    bases = aligned("base_values")
    raw = aligned("raw_features")
    scaled = aligned("scaled_features")
    matrix = pd.DataFrame([{k: float(row[k]) for k in FEATURES} for row in scaled])
    require(list(matrix) == model.feature_names and np.isfinite(matrix).all().all(), "Scaled features")
    inputs = pd.DataFrame([{k: float(row[k] or "nan") for k in FEATURES} for row in raw])
    imputer = joblib.load(MODEL / "feature_median_imputer.joblib")
    scaler = joblib.load(MODEL / "feature_standard_scaler.joblib")
    np.testing.assert_allclose(scaler.transform(imputer.transform(inputs)), matrix, atol=1e-10, rtol=0)
    x = xgb.DMatrix(matrix)
    rounds = (0, model.best_iteration + 1)
    logs = model.predict(x, iteration_range=rounds)
    np.testing.assert_allclose(logs, [float(r["predicted_log1p_chl"]) for r in pred], atol=1e-6, rtol=0)
    np.testing.assert_allclose(np.expm1(logs.astype(float)), [float(r["predicted_chl"]) for r in pred],
                               atol=5e-6, rtol=0)
    contributions = model.predict(x, iteration_range=rounds, pred_contribs=True)
    np.testing.assert_allclose(contributions, [[float(v[k]) for k in FEATURES] + [float(b["base_value_log1p"])]
                                               for v,b in zip(values,bases)], atol=1e-5, rtol=0)
    result = {"forecasts": [], "shap_values": [], "explanations": []}
    seen = set()
    for r, v, b in zip(pred, values, bases):
        h = int(r["forecast_horizon"])
        loc = r["location_id"]
        target = str(start + timedelta(days=h))
        require(r["forecast_mode"] == MODE and r["issue_date"] == issue and r["target_date"] == target
                and r["archive_key"] == f"{issue}|{target}|{loc}" and h in (1,2,3), "Invalid key")
        require((loc,h) not in seen and locations[loc] == (float(r["latitude"]), float(r["longitude"])), loc)
        seen.add((loc,h))
        require(r["model_sha256"] == model_hash and r["chl_unit"] == "mg/m3"
                and float(r["low_medium_boundary"]) == LOW and float(r["medium_high_boundary"]) == HIGH
                and r["source_checkpoint_sha256"] == fr["source_checkpoint_sha256"], "Unexpected provenance")
        for flag in ("upstream_initialization_verified", "chl_temporal_processing_verified"):
            r[flag] = {"True": 1, "False": 0}[r[flag]]
        key = {k: r[k] for k in KEY}
        vals = {k: float(v[k]) for k in FEATURES}
        extra, text = derive(r, vals, float(b["base_value_log1p"]), groups, margins)
        result["forecasts"].append({**r, **extra})
        result["shap_values"].append({**key, **vals})
        result["explanations"].append({**key, **text})
    print(issue, "102 model predictions and 7038 SHAP contributions verified")
    return result, (fh, sh, gh, uh)


def sync(db, root=ROOT):
    db.row_factory = sqlite3.Row
    refs = references(root)
    baseline(db, *refs[:2])
    locations = {r[0]: tuple(r[1:]) for r in db.execute("SELECT * FROM locations")}
    issues = [{p.name for p in (root / folder).iterdir() if p.is_dir()} for folder in ("forecasts", "shap")]
    require(issues[0] == issues[1] and issues[0], "Forecast and SHAP date folders must match")
    path = MODEL / "xgboost_final_tuned_candidate.json"
    model = xgb.Booster()
    model.load_model(path)
    model_hash = digest(path)
    require(model_hash == db.execute("SELECT model_sha256 FROM forecasts WHERE issue_date='2026-12-20'").fetchone()[0],
            "Unexpected tuned model")
    with db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS daily_imports(
            issue TEXT PRIMARY KEY, forecast_hash TEXT, shap_hash TEXT, grouping_hash TEXT,
            calibration_hash TEXT, imported_utc TEXT)""")
        for issue in sorted(issues[0]):
            records, hashes = prepare(root, issue, refs, locations, model, model_hash)
            prior = db.execute("SELECT * FROM daily_imports WHERE issue=?", (issue,)).fetchone()
            if prior:
                require(tuple(prior[1:5]) == hashes, "Changed source for " + issue)
            for table, batch in records.items():
                if not prior:
                    insert(db, table, batch)
                count = db.execute(f"SELECT count(*) FROM {table} WHERE forecast_mode=? AND issue_date=?",
                                   (MODE, issue)).fetchone()[0]
                require(count == 102, table)
            if not prior:
                db.execute("INSERT INTO daily_imports VALUES (?,?,?,?,?,?)",
                           (issue, *hashes, datetime.now(timezone.utc).isoformat()))
            print(issue, "unchanged" if prior else "staged")
        require(db.execute("PRAGMA integrity_check").fetchone()[0] == "ok", "Integrity")
        print("Total forecasts:", db.execute("SELECT count(*) FROM forecasts").fetchone()[0])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    mode = "rw" if args.apply else "ro"
    with closing(sqlite3.connect(DB.as_uri() + "?mode=" + mode, uri=True)) as db:
        with tempfile.TemporaryDirectory(dir=DATA) as folder:
            backup = Path(folder) / "trial.db"
            if args.apply:
                backup = DATA / ("before_sync_" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ.db"))
            with closing(sqlite3.connect(backup)) as copy:
                db.backup(copy)
                if not args.apply:
                    sync(copy)
                    before = copy.total_changes
                    sync(copy)
                    require(copy.total_changes == before, "Repeat import wrote data")
                    print("Dry run and repeat passed")
                    return
            print("Backup:", backup)
            sync(db)
            print("Committed")


if __name__ == "__main__":
    main()
