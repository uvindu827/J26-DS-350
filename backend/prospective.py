"""Compare immutable prospective forecasts to first accepted MY and NRT references separately."""
import argparse
from contextlib import closing
from datetime import date, datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3

import numpy as np
import pandas as pd
import xarray as xr

from app.services.operational import sha
from copernicus_worker import BASE, ZONE, config
from sync_research import DB, HIGH, LOW, MODE, require


def schema(db):
    db.execute("""CREATE TABLE IF NOT EXISTS chl_references(
        product TEXT, version TEXT, target_date TEXT, location_id TEXT,
        reference_chl REAL NOT NULL CHECK(reference_chl>0), reference_category TEXT NOT NULL,
        dataset_id TEXT NOT NULL, snapshot TEXT NOT NULL, raw_sha256 TEXT NOT NULL,
        retrieved_utc TEXT NOT NULL, PRIMARY KEY(product,version,target_date,location_id))""")
    db.execute("""CREATE VIEW IF NOT EXISTS prospective_matches AS
        SELECT f.issue_date, f.target_date, f.location_id, f.forecast_horizon, f.effective_lead_days,
        f.prediction_timestamp_utc, f.predicted_chl, f.persistence_chl, f.productivity_category,
        f.lower_chl, f.upper_chl, r.reference_chl, r.reference_category, r.product, r.version,
        r.snapshot, r.retrieved_utc, r.raw_sha256, r.dataset_id,
        f.predicted_chl-r.reference_chl AS signed_error,
        abs(f.predicted_chl-r.reference_chl) AS absolute_error
        FROM forecasts f JOIN chl_references r USING(target_date,location_id)
        WHERE f.forecast_mode='prospective_operational'
        AND f.issue_date < f.target_date
        AND julianday(f.prediction_timestamp_utc)<julianday(f.target_date,'-330 minutes')
        AND julianday(f.prediction_timestamp_utc)<julianday(r.retrieved_utc)""")


def category(x):
    return np.where(x < LOW, "Low", np.where(x > HIGH, "High", "Medium"))


def observations(db, folder, cutoff):
    review = json.loads((folder / "review.json").read_bytes())
    evidence = review["evidence"]
    issue = date.fromisoformat(evidence["issue"])
    require(issue <= datetime.now(ZONE).date(), "Future snapshot")
    manifest = folder / "retrieval_manifest.json"
    require(sha(manifest) == evidence["manifest"], "Manifest mismatch")
    loc = pd.read_sql_query("SELECT * FROM locations ORDER BY location_id", db).set_index("location_id")
    require(len(loc) == 34 and loc.index.is_unique, "Reference location count")
    for key, point in review["coordinates"].items():
        np.testing.assert_allclose(loc.loc[key, ["latitude","longitude"]], [point["latitude"],point["longitude"]],
                                   rtol=0, atol=1e-8)
    require(set(loc.index) == set(review["coordinates"]), "Location set mismatch")
    targets = {r[0] for r in db.execute("SELECT DISTINCT target_date FROM forecasts WHERE forecast_mode=? AND target_date<=?",
                                       (MODE, str(min(cutoff, issue-timedelta(days=1)))))}
    specs = config()["datasets"]
    files = [m for m in json.loads(manifest.read_bytes()) if m["source"] in ("chl_my","chl_nrt")]
    require(len(files)==2 and len({m["source"] for m in files})==2, "Missing CHL source")
    for m in files:
        source = m["source"]
        product = source[4:].upper()
        dataset = specs[source]["dataset_id"]
        path = folder / "raw_netcdf" / Path(m["path"]).name
        require(m["request"]["dataset_id"] == dataset and m["request"]["dataset_version"] == m["version"]
                and m["version"] == evidence["windows"][source]["version"], "Dataset mismatch")
        require(sha(path) == m["sha256"], "Reference hash mismatch")
        retrieved = datetime.fromisoformat(m["completed"])
        require(retrieved.astimezone(ZONE).date() == issue, "Retrieval date mismatch")
        with xr.open_dataset(path, engine="h5netcdf") as ds:
            require(ds.CHL.attrs["units"] == "milligram m-3", "Reference units")
            dates = pd.DatetimeIndex(ds.time.values)
            require(dates.equals(pd.date_range(m["start"], m["end"])), "Unexpected reference dates")
            days = sorted(targets.intersection(dates.strftime("%Y-%m-%d")))
            if not days:
                continue
            chl = ds.CHL.sel(time=pd.to_datetime(days)).sortby("latitude").sortby("longitude").load()
            chl = chl.where(np.isfinite(chl) & (chl > 0))
            # Step 32H-C: scalar spatial interpolation, no extrapolation or temporal filling.
            for key, point in loc.iterrows():
                series = chl.interp(latitude=float(point.latitude), longitude=float(point.longitude),
                                    method="linear", kwargs={"fill_value":np.nan})
                for day, value in zip(days, series.values, strict=True):
                    if np.isfinite(value) and value > 0:
                        yield (product, m["version"], day, key, float(value), str(category(value)),
                               dataset, folder.name, m["sha256"], m["completed"])


def update(db, folder, cutoff):
    records = list(observations(db, folder, cutoff))
    with db:
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        before = db.total_changes
        db.executemany("""INSERT INTO chl_references VALUES(?,?,?,?,?,?,?,?,?,?)
                        ON CONFLICT(product,version,target_date,location_id) DO NOTHING""", records)
        added = db.total_changes - before
    return added


def metrics(frame):
    y = frame.reference_chl.to_numpy()
    result = dict(pairs=len(y), unique_references=len(frame.drop_duplicates(["target_date","location_id"])),
                  dates=frame.target_date.nunique(), coverage_pct=100*float(frame.reference_chl.between(frame.lower_chl,frame.upper_chl).mean()),
                  mean_width=float((frame.upper_chl-frame.lower_chl).mean()))
    for key, column in [("model","predicted_chl"),("persistence","persistence_chl")]:
        p = frame[column].to_numpy()
        require(np.isfinite(p).all() and (p>=0).all(), "Invalid prediction")
        error = p-y
        total = np.sum((y-y.mean())**2)
        labels = ("Low", "Medium", "High")
        actual, predicted = category(y), category(p)
        matrix = {a: {b: int(np.sum((actual == a) & (predicted == b))) for b in labels} for a in labels}
        recalls = [row[a]/sum(row.values()) for a,row in matrix.items() if sum(row.values())]
        result[key] = dict(mae=float(np.abs(error).mean()), rmse=float(np.sqrt(np.mean(error**2))),
                           bias=float(error.mean()), r2=float(1-np.sum(error**2)/total) if total else None,
                           agreement_pct=float(100*np.mean(predicted == actual)),
                           balanced_accuracy_pct=float(100*np.mean(recalls)),
                           counts_by_reference_then_prediction=matrix)
    return result


def summary(db, cutoff):
    frame = pd.read_sql_query("SELECT * FROM prospective_matches WHERE target_date<=? ORDER BY target_date,issue_date,location_id",
                              db, params=(str(cutoff),))
    total, eligible = db.execute("SELECT count(*),count(CASE WHEN target_date<=? THEN 1 END) FROM forecasts WHERE forecast_mode=?",
                                 (str(cutoff),MODE)).fetchone()
    output = dict(through=str(cutoff), archived=total, due=eligible, later=total-eligible, products=[])
    for (product,version), group in frame.groupby(["product","version"]):
        require(not group.duplicated(["issue_date","target_date","location_id","forecast_horizon"]).any(), "Duplicate match")
        output["products"].append(dict(product=product, version=version, first=group.target_date.min(),
            last=group.target_date.max(), unmatched_due=eligible-len(group), overall=metrics(group),
            horizons={str(h):metrics(g) for h,g in group.groupby("forecast_horizon")}))
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--through", type=date.fromisoformat, default=datetime.now(ZONE).date()-timedelta(days=1))
    parser.add_argument("--update", action="store_true", help="Index verified daily references before reporting")
    parser.add_argument("--export", type=Path, help="Write matched rows to a new CSV")
    args = parser.parse_args()
    mode = "rw" if args.update else "ro"
    with closing(sqlite3.connect(DB.as_uri()+"?mode="+mode, uri=True)) as db:
        if args.update:
            for path in sorted((BASE/"daily").glob("*/*/review.json")):
                print("New reference values:", update(db, path.parent, args.through))
        print(json.dumps(summary(db,args.through),indent=2,allow_nan=False))
        if args.export:
            pd.read_sql_query("SELECT * FROM prospective_matches WHERE target_date<=? ORDER BY product,version,target_date,issue_date,location_id",
                              db,params=(str(args.through),)).to_csv(args.export,index=False,mode="x")
