"""Read-only checks against the installed research archives."""
import csv
import hashlib
import io
import json
import sqlite3
import unittest
from contextlib import closing
from zipfile import ZipFile

from fastapi.testclient import TestClient
from app.main import app
from app.api.routes.exports import DB, HISTORY, OP


class ExportTests(unittest.TestCase):
    client = TestClient(app)
    root = "/api/research/exports/"

    def download(self, route, **params):
        response = self.client.get(self.root+route, params=params)
        self.assertEqual(response.status_code, 200)
        tables = {}
        with ZipFile(io.BytesIO(response.content)) as archive:
            manifest = json.loads(archive.read("manifest.json"))
            for name, entry in manifest["files"].items():
                raw = archive.read(name)
                self.assertEqual(hashlib.sha256(raw).hexdigest(), entry["sha256"])
                rows = list(csv.DictReader(io.StringIO(raw.decode())))
                self.assertEqual(len(rows), entry["rows"])
                tables[name[:-4]] = rows
        return tables, manifest["methods"]

    @unittest.skipUnless(DB.exists(), "Research archive required")
    def test_issue_and_validation(self):
        with closing(sqlite3.connect(DB.as_uri()+"?mode=ro",uri=True)) as db:
            issue = db.execute("SELECT max(issue_date) FROM forecasts WHERE forecast_mode=?", (OP,)).fetchone()[0]
            expected = db.execute("""SELECT predicted_chl FROM forecasts WHERE forecast_mode=? AND issue_date=?
                ORDER BY forecast_horizon,location_id""", (OP,issue)).fetchall()
            cutoff, count, mae = db.execute("""SELECT max(target_date), count(*), avg(absolute_error)
                FROM prospective_matches WHERE forecast_horizon=1""").fetchone()
        if not issue or not count:
            self.skipTest("Operational data required")
        tables, _ = self.download("forecast",issue=issue)
        self.assertEqual([float(f["predicted_chl"]) for f in tables["forecasts"]],[x for x, in expected])
        for name in ("forecasts","shap_values","explanations"):
            self.assertEqual(len(tables[name]),102)
            self.assertFalse(any(k.endswith("_path") for k in tables[name][0]))
        tables, _ = self.download("validation",through=cutoff,horizon=1)
        self.assertEqual(len(tables["matches"]),count)
        self.assertAlmostEqual(sum(int(s["pairs"])*float(s["model.mae"]) for s in tables["scores"])/count,mae)

    @unittest.skipUnless(HISTORY.exists(), "Historical archive required")
    def test_history_and_analysis(self):
        rows = self.download("historical",day="1997-09-04",ids="LOC_001,LOC_102")[0]["observations"]
        self.assertEqual({r["location_id"] for r in rows},{"LOC_001","LOC_102"})
        self.assertEqual(rows[0]["predicted_chl_mg_m3"],"")
        params = dict(lat=5.8333335,lon=79.333336,end="2025-12-31",days=10346)
        for interval,n,r in [("Daily",10322,-.317445),("Monthly",340,-.457623),("Yearly",29,-.154417),
                             ("Seasonal",106,-.487630)]:
            tables,_ = self.download("analysis",interval=interval,complete=True,**params)
            self.assertEqual(len(tables["series"]),n)
            self.assertAlmostEqual(float(tables["correlations"][1]["pearson"]),r,places=5)
        tables,methods = self.download("analysis",interval="Trend",**params)
        self.assertAlmostEqual(methods["slope_mg_m3_per_decade"],.0308219351,places=6)
        self.assertEqual(sum(row["flag"]=="high" for row in tables["monthly"]),16)
        tables,_ = self.download("analysis",interval="Yearly",predicted=True,**params)
        self.assertEqual(tables["series"][0]["period"],"2021")
        self.assertEqual(int(tables["series"][0]["days"]),88)

    def test_invalid_inputs(self):
        for query in ("analysis?days=-1","historical?day=2025-01-01&ids=bad","validation?through=2025-01-01&horizon=4"):
            self.assertEqual(self.client.get(self.root+query).status_code,422)
