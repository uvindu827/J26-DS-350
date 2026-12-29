"""Build the historical archive offline. Run from backend with python import_history.py."""
import sqlite3
import tempfile
from pathlib import Path

import numpy as np
import pandas as pd

DATA = Path(__file__).resolve().parent / "data"
SOURCE = DATA / "historical"
KEY = ["date", "latitude", "longitude"]
XY = KEY[1:]
SPLITS = [
    ("train", "1997-09-04", "2017-07-09", 736950, 7225, 102),
    ("validation", "2017-07-10", "2021-10-04", 157896, 1548, 102),
    ("test", "2021-10-05", "2025-12-31", 157998, 1549, 102),
]


def check(condition, message):
    if not condition:
        raise ValueError(message)


def validated():
    base = pd.read_csv(SOURCE / "daily_feature_engineering_base.csv")
    check(not base.duplicated(KEY).any() and np.isfinite(base.drop(columns="date")).all().all(), "Invalid base")
    check((base.chlorophyll_a >= 0).all(), "Negative CHL")
    report = pd.read_csv(SOURCE / "temporal_train_validation_test_split_report.csv")
    check(list(report.itertuples(index=False, name=None)) == SPLITS, "Split report changed")
    continuity = pd.read_csv(SOURCE / "location_date_continuity_check.csv").set_index(XY).sort_index()
    stats = base.groupby(XY).date.agg(["size", "min", "max"])
    check(stats.index.equals(continuity.index) and len(stats) == 102, "Locations")
    for field, values in dict(actual_days=stats["size"], expected_days=10346,
                              missing_days=10346-stats["size"], first_date=stats["min"], last_date=stats["max"]).items():
        check((continuity[field] == values).all(), field)
    missing = pd.read_csv(SOURCE / "final_modelling_missing_value_report.csv").set_index("feature")
    counts = None
    labels = []
    # Compare by key, independent of the export order.
    indexed = base.set_index(KEY)
    for chunk in pd.read_csv(SOURCE / "final_daily_modelling_dataset_with_split.csv", chunksize=50000):
        nulls = chunk.isna().sum()
        counts = nulls if counts is None else counts + nulls
        part = chunk.set_index(KEY)
        np.testing.assert_allclose(part[indexed.columns], indexed.loc[part.index], rtol=1e-10, atol=1e-12)
        labels.append(part.data_split)
    check(counts[counts > 0].to_dict() == missing.missing_values.to_dict(), "Missing value report")
    np.testing.assert_allclose(missing.missing_percentage, missing.missing_values * 100 / len(base))
    split = pd.concat(labels, verify_integrity=True)
    check(len(split) == len(base), "Missing keys")
    base["data_split"] = split.reindex(indexed.index).values
    for label, start, end, rows, days, locations in SPLITS:
        group = base[base.data_split == label]
        check((group.date.min(), group.date.max(), len(group), group.date.nunique(),
               len(group[XY].drop_duplicates())) == (start, end, rows, days, locations), label)
        print(label, rows, days, flush=True)
    pred = pd.read_csv(DATA / "xgboost_final_tuned_test_predictions.csv")
    base = base.merge(pred, how="left", on=KEY, validate="one_to_one")
    test = base.data_split == "test"
    check(len(pred) == test.sum() and base.predicted_chl_mg_m3.notna().equals(test), "Prediction keys")
    np.testing.assert_allclose(base.loc[test, "chlorophyll_a"], base.loc[test, "actual_chl_mg_m3"], rtol=1e-5)
    value = base.predicted_chl_mg_m3.fillna(base.chlorophyll_a)
    category = np.select([value < 0.2126709519, value > 0.4330995018], ["Low", "High"], default="Medium")
    check((category[test] == base.loc[test, "productivity_class"]).all(), "Test classes")
    base["productivity_class"] = category
    return base.drop(columns="actual_chl_mg_m3").rename(columns={"chlorophyll_a": "actual_chl_mg_m3"})


if __name__ == "__main__":
    frame = validated()
    with tempfile.TemporaryDirectory(dir=SOURCE) as tmp:
        path = Path(tmp) / "history.db"
        db = sqlite3.connect(path)
        try:
            frame.to_sql("observations", db, index=False, chunksize=10000)
            db.execute("CREATE UNIQUE INDEX by_location ON observations(latitude,longitude,date)")
            db.execute("CREATE INDEX by_date ON observations(date)")
            db.commit()
            check(db.execute("PRAGMA integrity_check").fetchone() == ("ok",), "SQLite integrity")
            check(db.execute("SELECT count(*) FROM observations").fetchone()[0] == len(frame), "Row count")
        finally:
            db.close()
        path.replace(SOURCE / "history.db")
    print("Verified and imported", len(frame))
