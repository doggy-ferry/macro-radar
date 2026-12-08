import unittest

import numpy as np
import pandas as pd

from views.technical_views import growth_inflation_path, technical_summary


class TechnicalSummaryTests(unittest.TestCase):
    def test_cards(self):
        index = pd.bdate_range("2025-01-01", periods=300)
        volume = np.full(300, 100.0)
        volume[-1] = 250.0
        frame = pd.DataFrame({"Close": np.arange(1, 301.0), "Volume": volume}, index=index)
        out = technical_summary(frame, [20])
        self.assertEqual(out["price"], 300)
        self.assertEqual(out["high52"], 300)
        self.assertAlmostEqual(out["rel_volume"], 2.5)
        self.assertAlmostEqual(out["averages"][20], np.mean(np.arange(281, 301)))
        average = pd.Series(np.arange(1, 301.0)).rolling(200).mean()
        self.assertAlmostEqual(out["slope200"], (average.iloc[-1] / average.iloc[-21] - 1) * 12.6 * 100)


class RegimeTests(unittest.TestCase):
    def test_quadrant_names(self):
        months = pd.date_range("2025-01-01", periods=24, freq="MS")
        price = pd.Series(100 * np.cumprod(1 + np.linspace(0.001, 0.006, 24)), index=months)
        frame = pd.DataFrame({"CFNAIMA3": np.full(24, -0.1), "PCEPI": price})
        path = growth_inflation_path(frame)
        self.assertEqual(path["regime"].iloc[-1], "Stagflation")  # weak activity, inflation rising
        self.assertTrue(growth_inflation_path(pd.DataFrame()).empty)


if __name__ == "__main__":
    unittest.main()
