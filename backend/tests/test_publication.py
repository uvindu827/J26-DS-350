"""Check public publication metadata independently of local production history."""
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from app.main import app
from app.api.routes import research
from app.services import notifications


class PublicationTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.archive = Path(folder.name) / "archive.db"
        self.events = Path(folder.name) / "events.db"
        for module, path in [(research, self.archive), (notifications, self.events)]:
            override = patch.object(module, "DB", path)
            override.start()
            self.addCleanup(override.stop)
        self.url = "/api/research/publication?issue_date=2026-12-30"
        self.client = TestClient(app)
        with closing(sqlite3.connect(self.archive)) as db, db:
            db.execute("CREATE TABLE forecasts(issue_date,forecast_mode,forecast_horizon,location_id)")
            db.executemany("INSERT INTO forecasts VALUES ('2026-12-30',?,?,?)",
                           [(research.OP,h,i) for h in (1,2,3) for i in range(34)])

    def test_legacy_and_missing(self):
        data = self.client.get(self.url).json()
        self.assertTrue(data['complete'])
        self.assertIsNone(data['review'])
        self.assertIsNone(data['latest_job'])
        self.assertFalse(self.events.exists())
        self.assertEqual(self.client.get(self.url[:-2]+"31").status_code,404)
        with closing(sqlite3.connect(self.archive)) as db, db:
            db.execute("DELETE FROM forecasts WHERE location_id=1")
        self.assertFalse(self.client.get(self.url).json()['complete'])

    def test_pending_and_screened(self):
        audit = dict(automatic=True, approved_utc="2026-12-30T02:00:00Z", reviewer="PRIVATE",
                     rationale="PRIVATE", screening=dict(policy="conditional-screen-v2",
                     decision="AMBER", reasons=["Elevated discrepancy"]))
        with closing(sqlite3.connect(self.archive)) as db, db:
            db.execute("CREATE TABLE live_reviews(issue,audit_json)")
            db.execute("INSERT INTO live_reviews VALUES ('2026-12-30',?)",(json.dumps(audit),))
        for status in ("REVIEW","VALIDATED"):
            notifications.record("2026-12-31","test",status,"PRIVATE")
        response = self.client.get(self.url)
        self.assertNotIn("PRIVATE",response.text)
        self.assertEqual(response.json()["review"]["decision"],"AMBER")
        self.assertEqual(response.json()["latest_job"],dict(issue="2026-12-31",status="REVIEW",validation="VALIDATED"))
        notifications.record("2026-12-31","test","PUBLISHED","ok")
        self.assertEqual(self.client.get(self.url).json()["latest_job"]["status"],"PUBLISHED")
