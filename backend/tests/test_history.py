"""Read-only integration checks for the installed historical archive."""
import unittest
from datetime import date, timedelta

from fastapi.testclient import TestClient
from app.main import app
from app.services.forecast_service import HISTORY


@unittest.skipUnless(HISTORY.exists(), "Run import_history.py first")
class HistoryTests(unittest.TestCase):
    def get(self, path, **params):
        response = TestClient(app).get("/api/forecast/" + path, params=params)
        response.raise_for_status()
        return response.json()

    def test_split_boundaries(self):
        for day, split in [("1997-09-04", "train"), ("2017-07-09", "train"),
                           ("2017-07-10", "validation"), ("2021-10-04", "validation"),
                           ("2021-10-05", "test"), ("2025-12-31", "test")]:
            cells = self.get("map", date=day)["cells"]
            self.assertEqual(len(cells), 102)
            for cell in cells:
                self.assertEqual(cell["data_split"], split)
                self.assertEqual(cell["predicted_chl_mg_m3"] is None, split != "test")
                self.assertIsNotNone(cell["actual_chl_mg_m3"])
            self.assertEqual(self.get("historical", date=day, latitude=5.8333335,
                                      longitude=79.333336), cells[0])

    def test_full_history(self):
        dates = self.get("dates")["dates"]
        self.assertEqual(len(set(dates)), 10322)
        missing = sorted({str(date(1997, 9, 4)+timedelta(days=i)) for i in range(10346)} - set(dates))
        self.assertEqual(len(missing), 24)
        self.assertEqual(self.get("map", date=missing[0])["count"], 0)
        records = self.get("analysis", latitude=5.8333335, longitude=79.333336,
                           date="2025-12-31", days=10346)["records"]
        self.assertEqual([r["date"] for r in records], dates)
        self.assertAlmostEqual(records[0]["environment"]["sst"], 28.4614093378)
        self.assertAlmostEqual(records[0]["actual_chl_mg_m3"], 0.5232339)
        for row in records:
            if row["date"] < "2021-10-05":
                self.assertIsNone(row["absolute_error_mg_m3"])
            else:
                self.assertAlmostEqual(row["absolute_error_mg_m3"],
                                       abs(row["actual_chl_mg_m3"] - row["predicted_chl_mg_m3"]))
