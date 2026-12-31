"""Integration checks against the frozen snapshot and any appended daily issues."""
import csv
import math
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app
from app.api.routes.research import DB, OP

client = TestClient(app)
base = "/api/research/"
source = DB.parent / "research"


class ArchiveTests(unittest.TestCase):
    def test_timeline(self):
        import sqlite3
        from contextlib import closing
        for mode in (OP, "historical_conditional_simulation"):
            with closing(sqlite3.connect(DB.as_uri()+"?mode=ro", uri=True)) as db:
                expected = db.execute("""SELECT target_date,max(issue_date) FROM forecasts
                    WHERE forecast_mode=? GROUP BY target_date ORDER BY target_date""", (mode,)).fetchall()
            frames = client.get(base+"forecasts/timeline", params={"mode": mode}).json()
            self.assertEqual([(f["target"], f["issue"]) for f in frames], expected)
            for f in frames:
                self.assertEqual(len({p["location_id"] for p in f["points"]}), 34)
                self.assertEqual({p["target_date"] for p in f["points"]}, {f["target"]})
            for f in [frames[0], *frames[-3:]]:
                archived = client.get(base+"forecasts/frame", params=dict(
                    mode=mode, issue_date=f["issue"], horizon=f["day"])).json()
                for p, original in zip(f["points"], archived, strict=True):
                    self.assertEqual(p, {key: original[key] for key in p})

    def test_matched_frames(self):
        import sqlite3
        from contextlib import closing
        with closing(sqlite3.connect(DB.as_uri()+"?mode=ro", uri=True)) as db:
            if not db.execute("SELECT 1 FROM sqlite_master WHERE name='prospective_matches'").fetchone():
                self.skipTest("Validation has not run")
            expected = db.execute("""SELECT issue_date,forecast_horizon,location_id,target_date,
                product,version,reference_chl FROM prospective_matches""").fetchall()
        actual = []
        for issue in client.get(base+"forecasts/issues", params={"mode": OP}).json():
            for day in (1, 2, 3):
                points = client.get(base+"visualization/3d", params=dict(
                    mode=OP, issue_date=issue, horizon=day)).json()
                self.assertEqual(len(points), 34)
                for p in points:
                    for r in p["references"]:
                        self.assertAlmostEqual(r["signed_error"], p["predicted_chl"]-r["reference_chl"])
                        actual.append((issue, day, p["location_id"], p["target_date"],
                                       r["product"], r["version"], r["reference_chl"]))
        self.assertCountEqual(actual, expected)

    def test_archive(self):
        self.assertEqual(len(client.get(base + "locations").json()), 34)
        latest = client.get(base + "forecasts/latest").json()
        dates = client.get(base + "forecasts/issues", params={"mode": OP}).json()
        self.assertEqual(latest["issue_date"], max(dates))
        self.assertIn("2026-12-20", dates)
        self.assertEqual(len(latest["forecasts"]), 102)
        self.assertTrue(all(r["actual_chl_reference"] is None for r in latest["forecasts"]))
        with (source / "unified_visualization_forecasts.csv").open(encoding="utf-8", newline="") as f:
            expected = list(csv.DictReader(f))
        for row in (expected[0], expected[-1]):
            mode = row["forecast_mode"]
            params = dict(mode=mode, issue_date=row["issue_date"], horizon=row["forecast_horizon"])
            issues = client.get(base + "forecasts/issues", params={"mode": mode}).json()
            if mode == OP:
                self.assertEqual(issues, dates)
            else:
                import pandas as pd
                end = "2026-12-14" if "2026-11-29" in issues else "2026-11-28"
                self.assertEqual(issues, list(pd.date_range("2026-05-01",end).strftime("%Y-%m-%d"))[::-1])
            frame = client.get(base + "forecasts/frame", params=params).json()
            self.assertEqual(len(frame), 34)
            self.assertEqual(frame, client.get(base + "visualization/3d", params=params).json())
            counts = client.get(base + "productivity", params=params).json()
            self.assertEqual(sum(counts.values()), 34)
            params.update(location_id=row["location_id"], target_date=row["target_date"])
            item = client.get(base + "explainability", params=params).json()
            self.assertEqual(item["predicted_chl"], float(row["predicted_chl"]))
            self.assertEqual(item["productivity_category"], row["productivity_category"])
            self.assertTrue(item["scientific_explanation"] and item["simple_explanation"])
            values = item["individual_shap_log1p"]
            self.assertEqual(len(values), 69)
            self.assertAlmostEqual(math.expm1(item["base_value_log1p"] + sum(values.values())),
                                   item["predicted_chl"], delta=5e-6)
            params["target_date"] = "2000-01-01"
            self.assertEqual(client.get(base + "explainability", params=params).status_code, 404)
            params["horizon"] = 4
            self.assertEqual(client.get(base + "forecasts/frame", params=params).status_code, 422)

    def test_daily_exports(self):
        folders = sorted((DB.parent / "incremental/forecasts").glob("????-??-??"))
        if not folders:
            self.skipTest("No daily exports installed")
        latest = client.get(base + "forecasts/latest").json()
        self.assertGreaterEqual(latest["issue_date"], folders[-1].name)
        for folder in folders:
            with (folder / "prospective_forecast_archive.csv").open(newline="", encoding="utf-8") as stream:
                expected = {r["archive_key"]: float(r["predicted_chl"]) for r in csv.DictReader(stream)}
            actual = {}
            for horizon in (1, 2, 3):
                params = dict(mode=OP, issue_date=folder.name, horizon=horizon)
                frame = client.get(base + "forecasts/frame", params=params).json()
                self.assertEqual(len(frame), 34)
                for row in frame:
                    actual["|".join(row[k] for k in ("issue_date", "target_date", "location_id"))] = row["predicted_chl"]
                params.update(location_id=row["location_id"], target_date=row["target_date"])
                detail = client.get(base + "explainability", params=params).json()
                self.assertEqual(len(detail["individual_shap_log1p"]), 69)
                self.assertTrue(detail["simple_explanation"] and detail["scientific_explanation"])
            self.assertEqual(expected, actual)

    def test_missing_archive(self):
        with patch("app.api.routes.research.DB", DB.with_suffix(".missing")):
            self.assertEqual(client.get(base + "locations").status_code, 503)
            self.assertEqual(client.get("/health").status_code, 200)
            self.assertEqual(client.get("/api/forecast/dates").status_code, 200)
