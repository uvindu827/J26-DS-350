import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch

from app.api.routes.research import dashboard, DB, OP


class DashboardTests(unittest.TestCase):
    def test_rollover(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)/"test.db"
            with closing(sqlite3.connect(path)) as db:
                db.execute("""CREATE TABLE forecasts(forecast_mode,issue_date,target_date,forecast_horizon,
                    location_id,latitude,longitude,predicted_chl,productivity_category,lower_chl,
                    upper_chl,actual_chl_reference,prediction_type)""")
                def publish(issue, count):
                    db.executemany("""INSERT INTO forecasts VALUES(?,?,date(?,'+'||?||' days'),?,?,0,0,
                        0.3,'Medium',0,1,NULL,'future_forecast')""",
                        [(OP,issue,issue,i//34+1,i//34+1,i%34) for i in range(count)])
                    db.commit()
                with patch("app.api.routes.research.DB",path):
                    publish("2026-12-30",102)
                    publish("2026-12-31",102)
                    publish("2027-01-01",101)
                    self.assertEqual({x["issue"] for x in dashboard("latest")},{"2026-12-31"})
                    self.assertEqual({x["issue"] for x in dashboard("archive")},{"2026-12-30"})
                    db.execute("DELETE FROM forecasts WHERE issue_date='2027-01-01'")
                    publish("2027-01-01",102)
                    self.assertEqual([x["target"] for x in dashboard("latest")],
                                     ["2027-01-02","2027-01-03","2027-01-04"])
                    self.assertEqual({x["issue"] for x in dashboard("archive")},{"2026-12-30","2026-12-31"})

    def test_backfill(self):
        with closing(sqlite3.connect(DB.as_uri()+"?mode=ro",uri=True)) as db:
            if not db.execute("SELECT 1 FROM forecasts WHERE prediction_type='retrospective_backfill'").fetchone():
                self.skipTest("No backfill installed")
            expected = db.execute("""SELECT target_date,max(issue_date) FROM forecasts
                WHERE issue_date<(SELECT max(issue_date) FROM forecasts WHERE forecast_mode=?)
                GROUP BY target_date ORDER BY target_date""",(OP,)).fetchall()
            self.assertEqual(db.execute("""SELECT count(*) FROM prospective_matches
                WHERE issue_date BETWEEN '2026-11-29' AND '2026-12-14'""").fetchone()[0],0)
        frames = dashboard("archive")
        self.assertEqual([(f["target"],f["issue"]) for f in frames],expected)
        self.assertEqual(sum(f["backfill"] for f in frames),16)
        self.assertTrue(all(len(f["points"])==34 for f in frames))
        self.assertEqual(len(dashboard("latest")),3)
