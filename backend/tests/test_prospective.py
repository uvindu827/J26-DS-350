import json
import sqlite3
import unittest
from contextlib import closing
from datetime import date
from unittest.mock import patch

from fastapi.testclient import TestClient
from app.main import app
from check_forecast import check_issue
from prospective import BASE, DB, summary, update
import daily_forecast as job


class ProspectiveTests(unittest.TestCase):
    def test_december_cutoff(self):
        paths = sorted((BASE / "daily/2026-12-24").glob("*/review.json"))
        if not paths or not DB.exists():
            self.skipTest("December 24 snapshot and archive required")
        with closing(sqlite3.connect(DB.as_uri()+"?mode=ro", uri=True)) as source, closing(sqlite3.connect(":memory:")) as db:
            source.backup(db)
            db.execute("DROP VIEW IF EXISTS prospective_matches")
            db.execute("DROP TABLE IF EXISTS chl_references")
            folder = paths[0].parent
            cutoff = date(2026,12,22)
            self.assertEqual(update(db,folder,cutoff),238)
            self.assertEqual(update(db,folder,cutoff),0)
            out = summary(db,cutoff)
            self.assertEqual(out["due"],612)
            nrt, = out["products"]
            self.assertEqual(nrt["product"],"NRT")
            self.assertEqual(nrt["unmatched_due"],0)
            self.assertEqual([v["pairs"] for v in nrt["horizons"].values()],[238,204,170])
            self.assertEqual(summary(db,date(2026,12,15))["products"],[])
            self.assertEqual(summary(db,date(2026,12,16))["products"][0]["overall"]["pairs"],34)
            self.assertEqual(db.execute("SELECT count(*) FROM forecasts WHERE forecast_mode='prospective_operational' AND actual_chl_reference IS NOT NULL").fetchone()[0],0)
            db.execute("UPDATE forecasts SET prediction_timestamp_utc='2026-12-16T00:00:00Z' WHERE target_date='2026-12-16'")
            self.assertEqual(summary(db,date(2026,12,16))["products"],[])
            check_issue(db,"2026-12-24")
            db.execute("DELETE FROM explanations WHERE issue_date='2026-12-24'")
            with self.assertRaisesRegex(ValueError,"explanations"):
                check_issue(db,"2026-12-24")

    def test_validation_failure_separate(self):
        with patch("prospective.update",side_effect=ValueError("bad hash")), patch.object(job,"save"), patch.object(job,"notify") as notify:
            job.validate_previous(None,date(2026,12,24),BASE)
            self.assertEqual(notify.call_args.args[2],"VALIDATION_FAILED")

    def test_validation_api(self):
        with closing(sqlite3.connect(DB.as_uri()+"?mode=ro",uri=True)) as db:
            if not db.execute("SELECT 1 FROM sqlite_master WHERE name='prospective_matches'").fetchone():
                self.skipTest("Validation database not initialized")
        response=TestClient(app).get("/api/research/validation?through=2026-12-22")
        self.assertEqual(response.status_code,200)
        self.assertEqual(response.json()["due"],612)
