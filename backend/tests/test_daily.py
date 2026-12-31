"""Use the archived raw subset as an offline fixture. Never publish to the production DB."""
import io
import json
import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from datetime import date
from pathlib import Path
from unittest.mock import patch

import daily_forecast as job

ISSUE = date(2026, 12, 23)


class DailyTests(unittest.TestCase):
    def test_insufficient_future_coverage(self):
        spec = job.config()["datasets"]["sst"]
        catalogue = json.loads((job.SNAPSHOT / "catalogue_sst.json").read_bytes())
        with self.assertRaisesRegex(ValueError, "unavailable"):
            job.plan("sst", spec, catalogue, date(2030, 1, 1))

    def test_invalid_overlap(self):
        windows = json.loads((job.SNAPSHOT / "retrieval_plan.json").read_bytes())
        windows["chl_nrt"]["start"] = "2026-12-16"
        with self.assertRaisesRegex(ValueError, "overlap"):
            job.validate_windows(windows, ISSUE)

    @patch.object(job, "configured_policy", return_value=job.V1)
    def test_review_and_publish(self, _policy):
        with tempfile.TemporaryDirectory() as tmp, closing(sqlite3.connect(":memory:")) as db:
            folder = Path(tmp)
            with closing(sqlite3.connect(job.DB.as_uri()+"?mode=ro", uri=True)) as original:
                for name in ("forecasts", "shap_values", "explanations"):
                    db.execute(original.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone()[0])
                expected = original.execute("SELECT archive_key, predicted_chl FROM forecasts WHERE issue_date='2026-12-23' ORDER BY archive_key").fetchall()
            for path in job.SNAPSHOT.glob("catalogue_*.json"):
                shutil.copy(path, folder)
            shutil.copy(job.SNAPSHOT / "retrieval_plan.json", folder)
            shutil.copytree(job.SNAPSHOT / "raw_netcdf", folder / "raw_netcdf")
            manifest = json.loads((job.SNAPSHOT / "retrieval_manifest.json").read_bytes())
            for m in manifest:
                m["request"] = job.config()["datasets"][m["source"]]
                m["completed"] = m["retrieval_completed_utc"]
            job.save(folder / "retrieval_manifest.json", manifest)
            review, _ = job.review_data(folder, ISSUE)
            job.save(folder / "review.json", review)
            with redirect_stdout(io.StringIO()), patch.object(job, "today", return_value=ISSUE):
                with patch("builtins.input", side_effect=["fixture", "fixture", "NO"]):
                    with self.assertRaisesRegex(ValueError, "Not approved"):
                        job.publish(db, ISSUE, folder)
                self.assertFalse(job.exists(db, ISSUE))
                with patch("builtins.input", side_effect=["fixture", "offline test", "APPROVE"]):
                    job.publish(db, ISSUE, folder)
                self.assertTrue(job.exists(db, ISSUE))
                for table in ("forecasts", "shap_values", "explanations"):
                    self.assertEqual(db.execute("SELECT count(*) FROM " + table).fetchone()[0], 102)
                actual = db.execute("SELECT archive_key, predicted_chl FROM forecasts ORDER BY archive_key").fetchall()
                for (key, value), (ref_key, ref_value) in zip(actual, expected, strict=True):
                    self.assertEqual(key, ref_key)
                    self.assertAlmostEqual(value, ref_value, delta=5e-6)
                with patch.object(job, "auto_enabled", return_value=True), patch.object(job, "notify") as events:
                    with self.assertRaisesRegex(ValueError, "Already archived"):
                        job.process(db, ISSUE, folder)
                    for table in ("forecasts", "shap_values", "explanations", "live_reviews"):
                        db.execute("DELETE FROM " + table)
                    db.commit()
                    with patch("builtins.input", side_effect=AssertionError("Unexpected prompt")):
                        job.process(db, ISSUE, folder)
                    audit = json.loads(db.execute("SELECT audit_json FROM live_reviews").fetchone()[0])
                    self.assertTrue(audit["automatic"])
                    self.assertEqual(db.execute("SELECT count(*) FROM forecasts").fetchone()[0], 102)
                    review["evidence"]["metrics"]["pearson"] = 0.75
                    (folder / "review.json").write_text(json.dumps(review))
                    with patch.object(job, "publish") as publish:
                        job.process(db, ISSUE, folder)
                        publish.assert_not_called()
                        self.assertEqual(events.call_args.args[2], "REVIEW")
                review["evidence"]["locations"] = 33
                (folder / "review.json").write_text(json.dumps(review))
                with self.assertRaisesRegex(ValueError, "Review changed"):
                    job.publish(db, ISSUE, folder)
