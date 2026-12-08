import unittest

import numpy as np
import pandas as pd

import analytics_extras as ax


def days(n):
    return pd.bdate_range("2024-01-01", periods=n)


class BreadthTests(unittest.TestCase):
    def test_sector_percentages(self):
        closes = pd.DataFrame({"UP": np.arange(1, 11.0), "DOWN": np.arange(10, 0, -1.0),
                               "NEW": [np.nan] * 8 + [1.0, 2.0]}, index=days(10))
        table = ax.breadth_by_sector(closes, {"UP": "Tech", "DOWN": "Energy", "NEW": "Tech"}, windows=(5,)).set_index("Sector")
        self.assertEqual(table.loc["Tech", ">5D (%)"], 100.0)   # NEW lacks 5 closes: excluded, not counted as below
        self.assertEqual(table.loc["Energy", ">5D (%)"], 0.0)
        self.assertEqual(table.loc["All members", ">5D (%)"], 50.0)
        self.assertEqual(table.loc["Tech", "N"], 2)

    def test_history_drops_low_coverage_days(self):
        closes = pd.DataFrame({"A": np.arange(1, 11.0), "B": [np.nan] * 5 + list(range(1, 6))}, index=days(10))
        history = ax.pct_above_history(closes, window=3)
        self.assertEqual(history.index[0], closes.index[7])  # B first has a 3-day SMA here
        self.assertTrue((history == 100.0).all())


class WeeklyRrgTests(unittest.TestCase):
    def test_flat_relative_strength_is_neutral(self):
        index = days(120)
        bench = pd.Series(np.linspace(100, 130, 120), index=index)
        frame = ax.weekly_rrg_frame(bench * 2, bench)
        self.assertTrue(np.allclose(frame["rs_ratio"], 100))
        self.assertTrue(np.allclose(frame["rs_momentum"], 100))

    def test_needs_thirteen_weeks(self):
        index = days(60)  # 12 weeks: 10 for the ratio + 3 more is still short of momentum
        s = pd.Series(np.linspace(1, 2, 60), index=index)
        self.assertTrue(ax.weekly_rrg_frame(s, s).empty)

    def test_last_point_keeps_real_trading_date(self):
        index = pd.bdate_range("2026-01-05", "2026-06-10")  # ends on a Wednesday
        s = pd.Series(np.linspace(1, 2, len(index)), index=index)
        self.assertEqual(ax.weekly_rrg_frame(s, s).index[-1], pd.Timestamp("2026-06-10"))


class ZScoreTests(unittest.TestCase):
    def test_definition(self):
        price = pd.Series(np.arange(1, 301.0), index=days(300))
        z = ax.zscore_vs_200(price)
        expected = (300 - np.mean(np.arange(101, 301))) / np.std(np.arange(241, 301), ddof=1)
        self.assertAlmostEqual(z.iloc[-1], expected)
        self.assertEqual(len(z), 101)

    def test_forward_table_counts_only_completed_horizons(self):
        price = pd.Series(np.arange(1, 301.0), index=days(300))
        table, info = ax.forward_return_by_band(price, horizon=40)
        self.assertEqual(info["sessions"], 101 - 40)
        self.assertEqual(int(table["Count"].sum()), 61)
        top = table.set_index("Z-Score Band").loc["> 2.0"]
        self.assertEqual(top["Up Probability %"], 100.0)
        self.assertTrue(np.isnan(table.set_index("Z-Score Band").loc["< -2.0", "Mean Return %"]))

    def test_short_history_is_empty_not_fabricated(self):
        table, info = ax.forward_return_by_band(pd.Series(np.arange(1, 50.0), index=days(49)))
        self.assertEqual(info["sessions"], 0)
        self.assertEqual(int(table["Count"].sum()), 0)


if __name__ == "__main__":
    unittest.main()
