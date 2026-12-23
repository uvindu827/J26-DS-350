"""Build the frozen December 20 research snapshot. Never replace an existing database."""
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import pandas as pd

DATA = Path(__file__).resolve().parent / "data"
SOURCE = DATA / "research"
DB = DATA / "marine_research.db"
# Four notebook output digests plus the three locally supplied input fingerprints.
FILES = {
    "backend_handoff_manifest.json": "d04a7f4c515aeed9ff6963d9a03b102c1825adc5dff249e8e0961065f3110747",
    "verification_checks.csv": "e06859ba175bccfb46c835cfbe9e9484bf19d023a06efcd9539f008b92f9413a",
    "complete_forecast_explanations.csv": "75e02fb527bf98ef0def16a29426653b0c01903723714a6f471d016fd02ab348",
    "interactive_3d_chl_explainable_explorer.html": "a937819d70390eb3a4b6e62c6d7dbc1fc0a44781adfd8816fa51752b55be80ea",
    "unified_saved_shap_values.csv": "79c67ff557d478bdac1b2a64a500be64f5a89e142e5c4087a1bfcd95857f2a92",
    "unified_visualization_forecasts.csv": "a1c9b03ce8bfa935a56182b168a2890ce0e3c4fd1365a1dc55d8c4d5a40ead83",
    "visualization_locations.csv": "df040daeb1b073fb0c5e41a62b7ce7a9092822b27f7f0ab858418ad6f7f4cd15",
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def build(path):
    for name, digest in FILES.items():
        with (SOURCE / name).open("rb") as stream:
            require(hashlib.file_digest(stream, "sha256").hexdigest() == digest, name)
    checks = pd.read_csv(SOURCE / "verification_checks.csv")
    require(len(checks) == 1483 and checks.status.eq("PASS").all(), "Verification report")
    manifest = json.loads((SOURCE / "backend_handoff_manifest.json").read_text())
    key = manifest["primary_key"]

    def read(table, keys=key):
        file = SOURCE / Path(manifest[table + "_table"]).name
        df = pd.read_csv(file, float_precision="round_trip", low_memory=False)
        require(df[keys].notna().all().all(), table)
        require(not df.duplicated(keys).any(), table + ' duplicates')
        return df.set_index(keys).sort_index()

    loc = read("locations", ["location_id"])
    f, s, e = map(read, ("forecast", "shap", "explanation"))
    require(f.index.equals(s.index) and f.index.equals(e.index), "Forecast keys")
    require(len(loc) == 34 and len(f) == 22236, "Row counts")
    q = f.reset_index()
    op = q.forecast_mode.eq("prospective_operational")
    require(op.sum() == 612 and q.forecast_mode.eq("historical_conditional_simulation").sum() == 21624,
            "Forecast modes")
    require(q.loc[op, "actual_chl_reference"].isna().all(), "Prospective references")
    require(q.loc[op, "issue_date"].max() == manifest["snapshot_end"], "Snapshot date")
    days = (pd.to_datetime(q.target_date) - pd.to_datetime(q.issue_date)).dt.days
    require(days.equals(q.forecast_horizon.astype(days.dtype)) and days.isin([1, 2, 3]).all(), "Dates")
    frames = q.groupby(["forecast_mode", "issue_date", "forecast_horizon"]).location_id.nunique()
    require(frames.eq(34).all() and len(frames) == 654, "Frame coverage")
    np.testing.assert_allclose(q[["latitude", "longitude"]], loc.loc[q.location_id], atol=1e-10, rtol=0)
    require(e[["simple_explanation", "scientific_explanation"]].notna().all().all(), "Missing text")
    require(list(s) == manifest["features"] and len(s.columns) == 69, "Feature order")
    groups = [g + "_shap_log1p" for g in manifest["groups"]]
    for values in (s, f[groups]):
        require(np.isfinite(values).all().all(), "Nonfinite SHAP")
        reconstructed = np.expm1(f.base_value_log1p + values.sum(axis=1))
        np.testing.assert_allclose(reconstructed, f.predicted_chl, atol=5e-6, rtol=0)
        print("Max CHL reconstruction error:", abs(reconstructed - f.predicted_chl).max())
    bounds = manifest["thresholds"]
    chl = f.predicted_chl
    categories = np.where(chl < bounds["low_below"], "Low",
                          np.where(chl > bounds["high_above"], "High", "Medium"))
    require(f.productivity_category.eq(categories).all(), "Classification")
    require(chl.between(f.lower_chl, f.upper_chl).all(), "Intervals")
    # Only the final explanation export includes the 306 completed templates.
    f = f.drop(columns=["simple_explanation", "scientific_explanation", "natural_language_status"])
    with closing(sqlite3.connect(path)) as db:
        for name, df in (("locations", loc), ("forecasts", f), ("shap_values", s), ("explanations", e)):
            df.reset_index().to_sql(name, db, index=False)
            fields = ",".join(df.index.names)
            db.execute(f"CREATE UNIQUE INDEX {name}_key ON {name} ({fields})")
            require(db.execute(f"SELECT count(*) FROM {name}").fetchone()[0] == len(df), name)
        db.execute("CREATE INDEX frame ON forecasts(forecast_mode,issue_date,forecast_horizon)")
        db.execute("CREATE TABLE sources(filename TEXT PRIMARY KEY, sha256 TEXT)")
        db.executemany("INSERT INTO sources VALUES (?,?)", FILES.items())
        db.commit()
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "SQLite integrity")
    print(len(f), "forecasts,", len(frames), "frames verified")


if __name__ == "__main__":
    if DB.exists():
        raise FileExistsError(DB)
    with TemporaryDirectory(dir=DATA) as folder:
        staged = Path(folder) / DB.name
        build(staged)
        staged.rename(DB)
