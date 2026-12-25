"""Check the deployed tuned model against saved predictions at three test positions."""
from pathlib import Path
import unittest

import pandas as pd
from fastapi.testclient import TestClient

from app.main import app

ROOT = Path(__file__).resolve().parents[1]


class DirectForecastTests(unittest.TestCase):
    def test_tuned_predictions_and_classes(self):
        features = pd.read_csv(ROOT / "saved_models/xgboost_final_tuned/xgboost_final_tuned_candidate_features.csv")["feature"].tolist()
        data = pd.read_csv(ROOT / "data/final_model_ready_test.csv")
        reference = pd.read_csv(ROOT / "data/xgboost_final_tuned_test_predictions.csv")
        self.assertEqual(len(data), len(reference))
        with TestClient(app) as client:
            for i in (0, len(data) // 2, len(data) - 1):
                with self.subTest(position=i):
                    row, expected = data.iloc[i], reference.iloc[i]
                    self.assertEqual(row.date, expected.date)
                    for coord in ("latitude", "longitude"):
                        self.assertAlmostEqual(row[coord], expected[coord], delta=1e-5)
                    response = client.post("/api/forecast/predict", json={
                        "features": {name: float(row[name]) for name in features}
                    })
                    self.assertEqual(response.status_code, 200)
                    result = response.json()
                    self.assertEqual(result["features_used"], 69)
                    self.assertAlmostEqual(result["predicted_chl_mg_m3"],
                                           expected.predicted_chl_mg_m3, delta=1e-5)
                    self.assertEqual(result["productivity_class"], expected.productivity_class)


if __name__ == "__main__":
    unittest.main()
