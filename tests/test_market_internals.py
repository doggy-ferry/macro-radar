import unittest

import numpy as np
import pandas as pd

from market_internals import drawdown_detail


class DrawdownDetailTests(unittest.TestCase):
    def test_drawdown_from_high_with_trading_day_count(self):
        index = pd.bdate_range("2026-10-01", periods=6)
        s = pd.Series([100, 110, 120, 114, 108, 102.0], index=index)
        d = drawdown_detail(s)
        self.assertAlmostEqual(d["pct"], (102 / 120 - 1) * 100)
        self.assertEqual(d["high_date"], index[2])
        self.assertEqual(d["trading_days"], 3)  # three sessions after the high

    def test_latest_close_is_the_high(self):
        s = pd.Series([1, 2, 3.0], index=pd.bdate_range("2026-01-05", periods=3))
        d = drawdown_detail(s)
        self.assertEqual(d["pct"], 0.0)
        self.assertEqual(d["trading_days"], 0)

    def test_repeated_high_uses_latest_occurrence(self):
        s = pd.Series([5, 9, 7, 9, 8.0], index=pd.bdate_range("2026-01-05", periods=5))
        d = drawdown_detail(s)
        self.assertEqual(d["high_date"], s.index[3])
        self.assertEqual(d["trading_days"], 1)

    def test_nan_values_are_ignored_not_counted_as_sessions(self):
        s = pd.Series([10, np.nan, 12, np.nan, 11.0], index=pd.bdate_range("2026-01-05", periods=5))
        d = drawdown_detail(s)
        self.assertEqual(d["trading_days"], 1)
        self.assertAlmostEqual(d["pct"], (11 / 12 - 1) * 100)

    def test_empty_series_is_undefined(self):
        d = drawdown_detail(pd.Series(dtype=float))
        self.assertTrue(np.isnan(d["pct"]))
        self.assertIsNone(d["high_date"])


if __name__ == "__main__":
    unittest.main()
