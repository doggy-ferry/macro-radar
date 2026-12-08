import unittest

import numpy as np
import pandas as pd

import gics_rotation as gr
import market_pages as mp


def frame(data):
    return pd.DataFrame(data, index=pd.bdate_range("2025-01-01", periods=len(next(iter(data.values())))))


MEMBERS = pd.DataFrame({"name": ["A", "B", "C", "D"], "weight": [60.0, 20.0, 15.0, 5.0],
                        "sector": ["Energy", "Energy", "Materials", "Materials"],
                        "sub_industry": ["Integrated Oil & Gas", "Oil & Gas Drilling", "Steel", "Gold"]}, index=["A", "B", "C", "D"])


class MoverTests(unittest.TestCase):
    def test_movers_and_advance_decline(self):
        closes = frame({"A": [10, 11.0], "B": [10, 9.0], "C": [10, 10.0], "D": [10, np.nan]})
        gainers, losers = mp.movers(closes, MEMBERS, top=2)
        self.assertEqual(gainers.iloc[0]["Ticker"], "A")
        self.assertEqual(losers.iloc[0]["Ticker"], "B")
        ad = mp.advance_decline(mp.last_changes(closes))
        self.assertEqual((ad["adv"], ad["dec"], ad["unch"]), (1, 1, 1))  # D has no print and is not counted

    def test_contribution_is_weight_times_member_return(self):
        closes = frame({"A": [10, 11.0], "B": [10, 10.0], "C": [10, 9.0], "D": [10, 10.0]})
        table = mp.sector_performance(closes, MEMBERS, pd.DataFrame(), closes["A"]).set_index("Sector")
        self.assertAlmostEqual(table.loc["Energy", "Contrib 1D"], 6.0)
        self.assertAlmostEqual(table.loc["Materials", "Contrib 1D"], -1.5)
        self.assertAlmostEqual(table.loc["Energy", "Weight %"], 80.0)

    def test_slopes_average_member_200_day_changes(self):
        closes = frame({"A": np.arange(1, 501.0), "B": np.full(500, 10.0)})
        row = mp.ma_slopes(closes, MEMBERS).set_index("Sector").loc["Energy"]
        average = pd.Series(np.arange(1, 501.0)).rolling(200).mean()
        rising = (average.iloc[-1] / average.iloc[-201] - 1) * 100
        self.assertAlmostEqual(row["200D"], rising / 2)  # flat member contributes zero, equally weighted


class HorizonTests(unittest.TestCase):
    def test_period_to_date_bases(self):
        s = pd.Series([100.0, 110.0, 121.0], index=pd.to_datetime(["2026-09-30", "2026-12-04", "2026-12-07"]))
        self.assertAlmostEqual(mp.horizon_return(s, "WTD"), 10.0)   # from Friday 12/04
        self.assertAlmostEqual(mp.horizon_return(s, "MTD"), 21.0)   # last close before December
        self.assertTrue(np.isnan(mp.horizon_return(s, "3M")))       # nothing on or before 9/07
        self.assertTrue(np.isnan(mp.horizon_return(s, "YTD")))      # no prior-year close


class PeTests(unittest.TestCase):
    HTML = ('<script>detailPE_data = [[Date.UTC(2026, 10, 1),28.5],[Date.UTC(2026, 11, 1),24.48]];</script>'
            '<table><tr><th>Period</th></tr><tr><td>Last 1Y</td><td>31.55</td><td>1.78</td>'
            '<td>[27.99 · 29.77 , 33.34 · 35.12]</td><td></td><td>-3.97 &sigma;</td><td>Cheap</td></tr></table>')

    def test_series_months_are_zero_based(self):
        series = mp.parse_pe_series(self.HTML)
        self.assertEqual(series.index[-1], pd.Timestamp("2026-12-01"))
        self.assertEqual(series.iloc[-1], 24.48)

    def test_source_table(self):
        row = mp.parse_pe_table(self.HTML).iloc[0]
        self.assertEqual((row["Avg P/E"], row["-2σ"], row["+2σ"], row["Deviation (σ)"], row["Valuation"]),
                         (31.55, 27.99, 35.12, -3.97, "Cheap"))

    def test_missing_series_raises(self):
        with self.assertRaises(ValueError):
            mp.parse_pe_series("<html></html>")


class RotationTests(unittest.TestCase):
    def setUp(self):
        n = 300
        step = {"A": 1.002, "B": 1.002, "C": 1.0, "D": 1.0}
        self.closes = frame({s: 100 * np.power(g, np.arange(n)) for s, g in step.items()})

    def test_outperformer_ranks_first_and_cap_weighted_rs_nets_out(self):
        result = gr.rotation(self.closes, MEMBERS, "L1", cap_weighted=True, min_names=2)
        table = result["table"]
        self.assertEqual(table.iloc[0]["Group"], "Energy")
        self.assertGreater(table.iloc[0]["RS 3M"], 0)
        self.assertLess(table.iloc[1]["RS 3M"], 0)
        self.assertEqual(table.iloc[0]["Breadth 3M (%)"], 100.0)

    def test_min_names_filters_groups(self):
        self.assertTrue(gr.rotation(self.closes, MEMBERS, "L4", True, min_names=2)["table"].empty)
        self.assertEqual(len(gr.rotation(self.closes, MEMBERS, "L4", False, min_names=1)["table"]), 4)

    def test_cap_weights_drift_with_price(self):
        closes = frame({"A": [50.0, 100.0], "B": [100.0, 100.0]})
        panel = gr.cap_weights(closes, pd.Series({"A": 50.0, "B": 50.0}))
        # A doubled to reach an equal weight today, so yesterday it was one third of the basket.
        self.assertAlmostEqual(panel.iloc[0]["A"] / panel.iloc[0].sum(), 1 / 3)
        index = gr.group_index(closes.pct_change().iloc[1:], panel)
        self.assertAlmostEqual(index.iloc[-1], 200 / 150)

    def test_hierarchy_levels(self):
        info = gr.classify(MEMBERS)
        self.assertEqual(info.loc["C", "L2"], "Materials")
        self.assertEqual(info.loc["C", "L3"], "Metals & Mining")


if __name__ == "__main__":
    unittest.main()
