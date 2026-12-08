import unittest

import numpy as np
import pandas as pd

import etf_analytics as ea


def history(nav, shares, start="2026-11-02"):
    return pd.DataFrame({"nav": nav, "shares": shares}, index=pd.bdate_range(start, periods=len(nav)))


class FlowTests(unittest.TestCase):
    def test_flow_is_share_change_times_prior_nav(self):
        flows = ea.daily_flows(history([10.0, 11.0, 12.0], [100.0, 110.0, 105.0]))
        self.assertEqual(flows.tolist(), [100.0, -55.0])

    def test_split_is_not_a_flow(self):
        flows = ea.daily_flows(history([100.0, 50.0, 51.0], [10.0, 20.0, 22.0]))
        self.assertAlmostEqual(flows.iloc[0], 0.0)
        self.assertAlmostEqual(flows.iloc[1], 100.0)

    def test_summary_drops_stale_files(self):
        out = ea.flow_summary({"SPY": history([10.0, 10.0], [100.0, 120.0]), "OLD": history([10.0, 10.0], [1.0, 2.0], "2025-01-01")})
        self.assertEqual(list(out.index), ["SPY"])
        self.assertAlmostEqual(out.at["SPY", "pct_1D"], 20.0)
        self.assertTrue(np.isnan(out.at["SPY", "flow_5D"]))


class XrayTests(unittest.TestCase):
    def test_concentration_and_overlap(self):
        a, b = pd.Series({"A": 50.0, "B": 50.0}), pd.Series({"B": 20.0, "C": 80.0})
        self.assertAlmostEqual(ea.concentration(a)["effective_n"], 2.0)
        self.assertAlmostEqual(ea.overlap(a, b), 20.0)

    def test_look_through_keeps_the_total(self):
        out = ea.look_through(pd.Series({"ETF": 60.0, "A": 40.0}), {"ETF": pd.Series({"A": 50.0, "B": 25.0})})
        self.assertAlmostEqual(out.at["A", "Total %"], 70.0)
        self.assertAlmostEqual(out.at["ETF (rest)", "Total %"], 15.0)
        self.assertAlmostEqual(out["Total %"].sum(), 100.0)

    def test_parse_positions(self):
        out = ea.parse_positions("spy 50\nBRK.B, 1,000\n$ bad line\nspy,10%\nXLK $2,500.5")
        self.assertEqual(out["ticker"].tolist(), ["SPY", "BRK-B", "XLK"])
        self.assertEqual(out["amount"].tolist(), [60.0, 1000.0, 2500.5])

    def test_stats_against_itself(self):
        prices = pd.Series(np.linspace(100, 130, 300) + np.sin(np.arange(300)), index=pd.bdate_range("2025-01-01", periods=300))
        stats = ea.performance_stats(prices, prices)
        self.assertAlmostEqual(stats["relative"]["Beta"], 1.0)
        self.assertAlmostEqual(stats["relative"]["Tracking error %"], 0.0)

    def test_risk_shares_sum_to_100(self):
        rng = np.random.default_rng(1)
        returns = pd.DataFrame(rng.normal(0, 0.01, (200, 3)), columns=list("ABC"))
        table = ea.risk_contribution(returns, pd.Series({"A": 50.0, "B": 30.0, "C": 20.0}))
        self.assertAlmostEqual(table["Risk share %"].sum(), 100.0)

    def test_portfolio_series_starts_when_all_trade(self):
        prices = pd.DataFrame({"A": [10.0, 11.0, 12.1], "B": [np.nan, 10.0, 11.0]}, index=pd.bdate_range("2026-01-01", periods=3))
        series = ea.portfolio_series(prices, pd.Series({"A": 50.0, "B": 50.0}))
        self.assertEqual(len(series), 2)
        self.assertAlmostEqual(series.iloc[-1], 110.0)


if __name__ == "__main__":
    unittest.main()
