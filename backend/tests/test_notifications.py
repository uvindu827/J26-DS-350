import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from app.services import notifications as alerts
from app.services.scientific_validation import evaluate
from daily_forecast import BASE


class ScreeningTests(unittest.TestCase):
    def test_seven_conditional_reviews(self):
        files = sorted((BASE / "reusable_daily_workflow").glob("*/conditional_approval_audit/*.json"))
        files = [p for p in files if "2026-12-17" <= p.name[:10] <= "2026-12-23"]
        if not files:
            self.skipTest("Historical reviews not installed")
        self.assertEqual(len(files), 7)
        for path in files:
            audit = json.loads(path.read_bytes())
            self.assertTrue(audit["approval"]["approved"])
            e = audit["evidence"]
            sample = dict(metrics=e["compatibility_metrics"], locations=34,
                          targets=e["issue_plan"]["target_dates"], windows=e["source_windows"],
                          gap_dates=[None]*(e["gap_rows"]//34), environmental_values=e["environmental_values"])
            self.assertEqual(evaluate(sample)["decision"], "PASS", path.name)
        for key, value in (("pearson",0.6),("mae",0.02),("category_agreement_percentage",70),
                           ("paired_count", 850),("rmse",0.05),("maximum_absolute_difference",1)):
            with patch.dict(sample["metrics"], {key:value}):
                self.assertEqual(evaluate(sample)["decision"], "REVIEW")
        with patch.dict(sample["metrics"], {"pearson":float("nan")}):
            with self.assertRaises(ValueError):
                evaluate(sample)
        self.assertEqual(evaluate(dict(sample, gap_dates=[1,2,3]))["decision"], "REVIEW")
        with self.assertRaises(ValueError):
            evaluate(dict(sample, locations=33))


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        db = patch.object(alerts, "DB", Path(temp.name)/"outbox.db")
        db.start()
        self.addCleanup(db.stop)

    @patch.object(alerts, "email")
    @patch.object(alerts, "windows")
    def test_retry(self, win, email):
        email.side_effect = [OSError("private"), None]
        for _ in range(2):
            alerts.record("2026-12-23","a","REVIEW","demo", channels=("windows","email"))
            alerts.deliver()
        self.assertEqual(len(alerts.history()), 1)
        self.assertNotIn("private",str(alerts.history()))
        with patch.object(alerts.time,"time",return_value=4000000000):
            alerts.deliver()
        win.assert_called_once()
        self.assertEqual(email.call_count,2)
        self.assertTrue(all(d["state"]=="submitted" for d in alerts.history()[0]["deliveries"]))

    @patch.object(alerts,"email")
    def test_resolution(self, email):
        alerts.record("2026-12-23","a","REVIEW","demo", channels=("email",))
        alerts.record("2026-12-23","a","PUBLISHED","done")
        alerts.deliver()
        email.assert_not_called()
        self.assertEqual(alerts.history()[1]["deliveries"][0]["state"],"resolved")
