"""Snapshot regression plus synthetic input rejection tests."""
import unittest

import numpy as np
import pandas as pd

from app.services.operational import forecast
from replay_dec23 import SNAPSHOT, replay


class OperationalTests(unittest.TestCase):
    @unittest.skipUnless(SNAPSHOT.is_dir(), "Local December 23 snapshot required")
    def test_raw_snapshot(self):
        replay()

    def test_reject_future_chl(self):
        state = np.ones((48, 34, 6))
        state[-3:, :, 0] = np.nan
        state[-1, 1, 0] = 2
        with self.assertRaisesRegex(ValueError, "CHL boundary"):
            next(forecast(pd.date_range("2026-11-09", periods=48), state, None, None))

    def test_reject_interior_gap(self):
        state = np.ones((48, 34, 6))
        state[-3:, :, 0] = np.nan
        state[19, :, 0] = np.nan
        with self.assertRaisesRegex(ValueError, "CHL boundary"):
            next(forecast(pd.date_range("2026-11-09", periods=48), state, None, None))
