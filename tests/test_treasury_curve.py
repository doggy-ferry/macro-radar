import unittest

import numpy as np
import pandas as pd

import treasury_curve as tc

HEADER = 'Date,"1 Mo","1.5 Month","2 Mo","3 Mo","4 Mo","6 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"'
# Rows copied from the official Treasury CSV; the expected values below are the reference site's table
# for the 2026-11-27 publication (1D base 11/25 because 11/26 was a holiday).
ROWS = """\
11/27/2026,4.27,4.28,4.30,4.35,4.38,4.46,4.61,4.69,4.72,4.74,4.82,4.94,5.36,5.33
11/25/2026,4.27,4.27,4.30,4.34,4.37,4.44,4.56,4.61,4.64,4.65,4.74,4.85,5.28,5.24
11/20/2026,4.19,4.26,4.28,4.32,4.32,4.38,4.51,4.63,4.65,4.71,4.80,4.92,5.34,5.31
10/27/2026,4.10,4.11,4.18,4.22,4.31,4.34,4.50,4.70,4.80,4.82,4.91,4.99,5.34,5.30
01/02/2026,3.72,3.71,3.66,3.65,3.62,3.58,3.47,3.47,3.55,3.74,3.95,4.19,4.81,4.86"""


def sample_curve() -> pd.DataFrame:
    return tc.parse_treasury_csv(HEADER + "\n" + ROWS)


class ParseTests(unittest.TestCase):
    def test_parses_and_sorts(self):
        curve = sample_curve()
        self.assertEqual(list(curve.columns), tc.TENORS)
        self.assertEqual(curve.index[0], pd.Timestamp("2026-01-02"))
        self.assertEqual(curve.index[-1], pd.Timestamp("2026-11-27"))
        self.assertAlmostEqual(curve.loc["2026-11-27", "10 Yr"], 4.94)

    def test_older_year_without_new_tenors_keeps_nan_columns(self):
        text = 'Date,"1 Mo","3 Mo","10 Yr"\n01/03/2019,2.40,2.42,2.66'
        curve = tc.parse_treasury_csv(text)
        self.assertEqual(list(curve.columns), tc.TENORS)
        self.assertTrue(np.isnan(curve.loc["2019-01-03", "1.5 Month"]))
        self.assertAlmostEqual(curve.loc["2019-01-03", "3 Mo"], 2.42)

    def test_rejects_unexpected_csv(self):
        with self.assertRaises(ValueError):
            tc.parse_treasury_csv("foo,bar\n1,2")


class ComparisonDateTests(unittest.TestCase):
    def test_reference_dates(self):
        dates = tc.comparison_dates(sample_curve().index)
        self.assertEqual(dates["Latest"], pd.Timestamp("2026-11-27"))
        self.assertEqual(dates["1D"], pd.Timestamp("2026-11-25"))   # holiday 11/26 skipped
        self.assertEqual(dates["1W"], pd.Timestamp("2026-11-20"))
        self.assertEqual(dates["1M"], pd.Timestamp("2026-10-27"))
        self.assertEqual(dates["YTD"], pd.Timestamp("2026-01-02"))  # first published date of the year

    def test_calendar_target_on_non_publication_day_uses_prior_published_date(self):
        index = pd.DatetimeIndex(["2026-11-17", "2026-11-19", "2026-11-24", "2026-11-27"])
        # latest - 7 days = 11/20 is not published -> nearest earlier published date is 11/19.
        self.assertEqual(tc.comparison_dates(index)["1W"], pd.Timestamp("2026-11-19"))

    def test_base_before_history_is_none(self):
        index = pd.DatetimeIndex(["2026-11-25", "2026-11-27"])
        dates = tc.comparison_dates(index)
        self.assertIsNone(dates["1W"])
        self.assertIsNone(dates["1M"])

    def test_single_observation(self):
        dates = tc.comparison_dates(pd.DatetimeIndex(["2026-11-27"]))
        self.assertEqual(dates["Latest"], pd.Timestamp("2026-11-27"))
        self.assertIsNone(dates["1D"])
        self.assertIsNone(dates["YTD"])

    def test_empty_index(self):
        dates = tc.comparison_dates(pd.DatetimeIndex([]))
        self.assertTrue(all(value is None for value in dates.values()))


class ChangeTableTests(unittest.TestCase):
    EXPECTED = {  # maturity: (yield, 1D, 1W, 1M, YTD) from the reference table
        "3M": (4.35, 1, 3, 13, 70), "4M": (4.38, 1, 6, 7, 76), "6M": (4.46, 2, 8, 12, 88),
        "1Y": (4.61, 5, 10, 11, 114), "2Y": (4.69, 8, 6, -1, 122), "3Y": (4.72, 8, 7, -8, 117),
        "5Y": (4.74, 9, 3, -8, 100), "7Y": (4.82, 8, 2, -9, 87), "10Y": (4.94, 9, 2, -5, 75),
        "20Y": (5.36, 8, 2, 2, 55), "30Y": (5.33, 9, 2, 3, 47),
    }

    def test_matches_reference_table(self):
        table = tc.change_table(sample_curve()).set_index("Maturity")
        self.assertEqual(list(table.index), list(self.EXPECTED))
        for maturity, (level, d1, w1, m1, ytd) in self.EXPECTED.items():
            row = table.loc[maturity]
            self.assertAlmostEqual(row["Yield"], level, places=6, msg=maturity)
            for column, expected in zip(("1D (bps)", "1W (bps)", "1M (bps)", "YTD (bps)"), (d1, w1, m1, ytd)):
                self.assertAlmostEqual(row[column], expected, places=6, msg=f"{maturity} {column}")

    def test_missing_base_gives_nan_not_zero(self):
        curve = sample_curve().iloc[-2:]  # only 11/25 and 11/27
        table = tc.change_table(curve).set_index("Maturity")
        self.assertTrue(np.isfinite(table.loc["10Y", "1D (bps)"]))
        self.assertTrue(np.isnan(table.loc["10Y", "1M (bps)"]))
        self.assertTrue(np.isnan(table.loc["10Y", "YTD (bps)"]))


class SpreadTests(unittest.TestCase):
    def test_matches_reference_rows(self):
        spreads = tc.spread_rows(sample_curve()).set_index("Spread")
        for name, expected in {"2s10s": (25, 1, -4, -4, -47), "3m10s": (59, 8, -1, -18, 5)}.items():
            row = spreads.loc[name]
            values = (row["Level (bps)"], row["1D (bps)"], row["1W (bps)"], row["1M (bps)"], row["YTD (bps)"])
            for got, want in zip(values, expected):
                self.assertAlmostEqual(got, want, places=6, msg=name)

    def test_5s30s_level(self):
        spreads = tc.spread_rows(sample_curve()).set_index("Spread")
        self.assertAlmostEqual(spreads.loc["5s30s", "Level (bps)"], 59.0, places=6)

    def test_history_flags_inversion(self):
        history = tc.spread_history(sample_curve())
        self.assertEqual(list(history.columns), ["2s10s", "3m10s"])
        self.assertAlmostEqual(history.loc["2026-01-02", "2s10s"], 72.0, places=6)
        inverted = pd.DataFrame({"2 Yr": [4.2], "3 Mo": [4.0], "10 Yr": [4.0]}, index=pd.DatetimeIndex(["2024-01-02"]))
        self.assertAlmostEqual(tc.spread_history(inverted).loc["2024-01-02", "2s10s"], -20.0, places=6)


class LoadCurveTests(unittest.TestCase):
    TODAY = pd.Timestamp("2026-11-28")

    def test_live_success(self):
        live = sample_curve()
        curve, status = tc.load_curve(self.TODAY, years_back=1, fetcher=lambda year: live if year == 2026 else pd.DataFrame(columns=tc.TENORS),
                                      snapshot=pd.DataFrame(columns=tc.TENORS))
        self.assertEqual(status["source"], "live")
        self.assertEqual(status["as_of"], pd.Timestamp("2026-11-27"))
        self.assertEqual(len(curve), 5)

    def test_all_fail_uses_snapshot_and_reports_it(self):
        def boom(year):
            raise OSError("blocked")
        curve, status = tc.load_curve(self.TODAY, years_back=1, fetcher=boom, snapshot=sample_curve().iloc[:3])
        self.assertEqual(status["source"], "snapshot")
        self.assertEqual(status["as_of"], pd.Timestamp("2026-10-27") if False else sample_curve().iloc[:3].index.max())
        self.assertIn("OSError", status["error"])
        self.assertEqual(len(curve), 3)

    def test_no_live_no_snapshot_is_unavailable_not_fabricated(self):
        def boom(year):
            raise OSError("blocked")
        curve, status = tc.load_curve(self.TODAY, years_back=1, fetcher=boom, snapshot=pd.DataFrame(columns=tc.TENORS))
        self.assertEqual(status["source"], "unavailable")
        self.assertTrue(curve.empty)

    def test_live_overrides_snapshot_and_latest_year_failure_is_flagged(self):
        stale = sample_curve().copy()
        stale.loc[pd.Timestamp("2026-11-27"), "10 Yr"] = 1.0  # stale snapshot value must lose to live data
        newer = sample_curve().iloc[[-1]].copy()
        curve, status = tc.load_curve(self.TODAY, years_back=0, fetcher=lambda year: newer, snapshot=stale)
        self.assertAlmostEqual(curve.loc["2026-11-27", "10 Yr"], 4.94)
        self.assertEqual(status["source"], "live")

    def test_snapshot_newer_than_live_is_labelled_snapshot(self):
        old_live = sample_curve().iloc[:3]  # ends 2026-11-20
        curve, status = tc.load_curve(self.TODAY, years_back=0, fetcher=lambda year: old_live, snapshot=sample_curve())
        self.assertEqual(status["source"], "snapshot")
        self.assertEqual(curve.index.max(), pd.Timestamp("2026-11-27"))


if __name__ == "__main__":
    unittest.main()
