"""Replay 28C-D and append only the Nov 29–Dec 14 conditional simulations."""
import argparse
from contextlib import closing
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3

import numpy as np
import pandas as pd

from app.services.operational import align, forecast, FIELDS, SPATIAL, sha
from sync_research import (DB, MODEL, FEATURES, ROOT, LOW, HIGH, KEY, derive,
                           insert, references, require)

HIST = "historical_conditional_simulation"
FILES = DB.parent / "historical_backfill"
SNAPSHOT = DB.parent / "automation/daily/2026-12-31/20261231T023027422297Z"
ISSUES = pd.date_range("2026-11-29", "2026-12-14")
SNAP_HASH = "487844a920c4a0396661e71b29493b2f41237de5c2d1a7d3067108a6d002a2e7"
RUN = "backfill_28CD_" + SNAPSHOT.name
# Report digests pinned in step 29A of notebook 06.
A_HASH = "0a544db3fadffe08a84ba138c47c99c1625df5298c083930f8c5cfb19cbf5882"
B_HASH = "9dfcaf709229d6683f1dee55e3a9729c5128fff56791855eced1be947de2c8da"


def load():
    a, b = FILES/"approved", FILES/"reconstruction"
    first = a/"step_31.9P_16T_28C_A_historical_population_approval.json"
    second = b/"step_31.9P_16T_28C_B_feature_reconstruction.json"
    require(sha(first)==A_HASH and sha(second)==B_HASH, "Notebook report mismatch")
    manifest = a/"historical_population_approval_integrity_manifest.csv"
    require(sha(manifest)==json.loads(first.read_bytes())["integrity_manifest_sha256"], "Manifest")
    hashes = {Path(r.path).name:r.sha256 for r in pd.read_csv(manifest).itertuples()}
    hashes.update(json.loads(second.read_bytes())["output_hashes"])
    config = a/"approved_historical_experiment_configuration.json"
    panel = a/"approved_historical_marine_panel.csv"
    locations = a/"approved_historical_locations.csv"
    order = a/"approved_original_feature_order.csv"
    lookup = b/"historical_spatial_lookup.csv"
    for path in [config,panel,locations,order,lookup]:
        require(sha(path)==hashes[path.name], path.name)
    cfg = json.loads(config.read_bytes())
    require(pd.read_csv(order).feature.tolist()==FEATURES and cfg["prediction_iteration_range"]==[0,71], "Model contract")
    require(sha(MODEL/"xgboost_final_tuned_candidate.json")==cfg["model_sha256"], "Model hash")
    loc = pd.read_csv(locations).set_index("location_id").sort_index()
    spatial = pd.read_csv(lookup).set_index("location_id").loc[loc.index,SPATIAL]
    dates = pd.date_range("2026-03-18","2026-12-01")
    idx = pd.MultiIndex.from_product([dates,loc.index])
    source = pd.read_csv(panel,parse_dates=["date"]).set_index(["date","location_id"])
    require(len(source)==8806 and len(loc)==34 and loc.index.is_unique, "Source coverage")
    data = source.loc[idx,FIELDS].to_numpy(float).reshape(len(dates),34,6)
    # Use only multi-year CHL. Operational alignment normally prefers NRT.
    require(sha(SNAPSHOT/"retrieval_manifest.json")==SNAP_HASH, "Changed snapshot")
    pairs = {}
    extended, state, _ = align(SNAPSHOT,loc,pd.Timestamp("2026-12-31"),comparison=pairs)
    for t,d in enumerate(extended[:extended.get_loc("2026-12-17")+1]):
        state[t,:,0] = pairs[str(d.date())][0]
    shared = extended.intersection(dates)
    diff = abs(data[-len(shared):]-state[:len(shared)])
    require(len(shared)==15 and diff[:,:,0].max()<1e-10, "CHL overlap")
    print("15-day overlap max absolute difference",dict(zip(FIELDS,diff.max((0,1)).tolist())))
    data = np.concatenate([data,state[extended.get_loc("2026-12-02"):extended.get_loc("2026-12-17")+1]])
    require(np.isfinite(data).all() and (data[:,:,0]>0).all(), "Incomplete historical inputs")
    return loc,spatial,pd.date_range(dates[0],"2026-12-17"),data,cfg["model_sha256"]


def simulate(inputs, issue):
    loc,spatial,dates,cube,_ = inputs
    t = dates.get_loc(issue)
    state = cube[t-44:t+4].copy()
    state[45:,:,0] = np.nan
    for day,_,_,_,logs,chl,shap in forecast(dates[t-44:t+4],state,spatial,MODEL,historical=True):
        np.testing.assert_allclose(shap.astype(float).sum(axis=1),logs,atol=1e-5,rtol=0)
        for i,location in enumerate(loc.index):
            key = dict(forecast_mode=HIST,issue_date=str(issue.date()),target_date=str(day.date()),
                       location_id=location,forecast_horizon=(day-issue).days)
            yield key,float(logs[i]),float(chl[i]),dict(zip(FEATURES,map(float,shap[i,:-1]))),float(shap[i,-1])


def regression(db, inputs):
    errors = []
    for issue in pd.date_range("2026-11-26","2026-11-28"):
        for key,log,pred,values,base in simulate(inputs,issue):
            row = db.execute("SELECT * FROM forecasts JOIN shap_values USING ("+",".join(KEY)+
                             ") WHERE "+" AND ".join(k+"=?" for k in key),tuple(key.values())).fetchone()
            errors.append([abs(pred-row["predicted_chl"]),abs(log-row["predicted_log1p_chl"]),
                           abs(base-row["base_value_log1p"]),max(abs(v-row[k]) for k,v in values.items())])
    print("306 replay max errors (CHL, log, base, SHAP)",np.max(errors,axis=0))
    require(len(errors)==306 and np.max(errors)<1e-6, "Historical regression")


def category(value):
    return "Low" if value < LOW else "High" if value > HIGH else "Medium"


def generate(inputs):
    loc,_,dates,cube,model = inputs
    groups,margins,_,_ = references(ROOT)
    stamp = datetime.now(timezone.utc).isoformat()
    out = {"forecasts":[], "shap_values":[], "explanations":[]}
    for issue in ISSUES:
        for key,log,pred,values,base in simulate(inputs,issue):
            t = dates.get_loc(issue)
            i = loc.index.get_loc(key["location_id"])
            # Evaluation only, after the issue's CHL inputs have been masked.
            ref = float(cube[t+key["forecast_horizon"],i,0])
            prior = float(cube[t,i,0])
            row = dict(**key, **loc.iloc[i].to_dict(), predicted_log1p_chl=log,
                       predicted_chl=pred,chl_unit="mg/m3",productivity_category=category(pred),
                       forecast_run_id=RUN,model_sha256=model,actual_chl_reference=ref,
                       reference_source="Copernicus_Marine_MY_L4",reference_unit="mg/m3",
                       reference_role="evaluation_only",reference_available=1,
                       independent_observation_verified=0,persistence_source_date=key["issue_date"],
                       persistence_chl=prior,reference_productivity_category=category(ref),
                       persistence_productivity_category=category(prior),
                       issue_month=key["issue_date"][:7],target_month=key["target_date"][:7],
                       evaluation_mode="historical_conditional_reference_comparison",
                       snapshot_id=SNAPSHOT.name,source_checkpoint_sha256=SNAP_HASH,
                       prediction_type="retrospective_backfill",archive_created_at_utc=stamp,
                       low_medium_boundary=LOW,medium_high_boundary=HIGH,
                       upstream_initialization_verified=0,chl_temporal_processing_verified=0)
            extra,text = derive(row,values,base,groups,margins)
            extra.update(uncertainty_status="historical_exploratory",enhanced_provenance=RUN)
            out["forecasts"].append({**row,**extra})
            out["shap_values"].append({**key,**values})
            out["explanations"].append({**key,**text})
    return out


def check_saved(db, batches):
    for table,batch in batches.items():
        saved = db.execute(f"SELECT * FROM {table} WHERE forecast_mode=? AND issue_date BETWEEN ? AND ?",
                           (HIST,"2026-11-29","2026-12-14")).fetchall()
        def identity(r):
            return tuple(r[k] for k in KEY)
        lookup = {identity(r):r for r in saved}
        require(len(saved)==len(lookup)==len(batch)==1632, table)
        for r in batch:
            stored = lookup[identity(r)]
            for name,value in r.items():
                if name!="archive_created_at_utc":
                    require(stored[name]==value, f"{table} {identity(r)} {name}")
    require(db.execute("PRAGMA foreign_key_check").fetchone() is None, "Foreign keys")
    require(db.execute("PRAGMA quick_check").fetchone()[0]=="ok","Database check")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--apply",action="store_true")
    apply = parser.parse_args().apply
    inputs = load()
    with closing(sqlite3.connect(DB.as_uri()+"?mode=ro",uri=True)) as source:
        source.row_factory = sqlite3.Row
        regression(source,inputs)
        batches = generate(inputs)
        if source.execute("SELECT 1 FROM forecasts WHERE forecast_run_id=?",(RUN,)).fetchone():
            check_saved(source,batches)
            print("Already verified")
            return
        if apply:
            backup = DB.with_name("before_backfill_"+datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ.db"))
            with closing(sqlite3.connect(backup)) as dest:
                source.backup(dest)
                require(dest.execute("PRAGMA quick_check").fetchone()[0]=="ok","Backup")
            print("Backup",backup.name)
            target = sqlite3.connect(DB.as_uri()+"?mode=rw",uri=True)
        else:
            target = sqlite3.connect(":memory:")
            source.backup(target)
        with closing(target) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE")
            require(not db.execute("SELECT 1 FROM forecasts WHERE issue_date BETWEEN '2026-11-29' AND '2026-12-14'").fetchone(),"Existing issue")
            for table,batch in batches.items():
                insert(db,table,batch)
            check_saved(db,batches)
    print("Committed" if apply else "Dry run passed")


if __name__=="__main__":
    main()
