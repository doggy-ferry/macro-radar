import unittest
from datetime import date, time

import numpy as np
import pandas as pd

import macro_data as md
import market_calendar as cal


class CalendarTests(unittest.TestCase):
    def test_2026_holidays(self):
        expected = ["2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
                    "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25"]
        self.assertEqual(sorted(d.isoformat() for d in cal.nyse_holidays(2026)), expected)

    def test_saturday_new_year_does_not_close_prior_friday(self):
        self.assertTrue(cal.is_trading_day(date(2027, 12, 31)))  # 2028-01-01 is a Saturday
        self.assertNotIn(date(2028, 1, 1), cal.nyse_holidays(2028))

    def test_early_closes(self):
        self.assertEqual(cal.close_time(date(2026, 11, 27)), time(13, 0))
        self.assertEqual(cal.close_time(date(2026, 12, 24)), time(13, 0))
        self.assertEqual(cal.close_time(date(2026, 12, 8)), time(16, 0))

    def test_neighbours_and_staleness(self):
        self.assertEqual(cal.next_trading_day(date(2026, 11, 25)), date(2026, 11, 27))
        self.assertEqual(cal.previous_trading_day(date(2026, 11, 27)), date(2026, 11, 25))
        self.assertEqual(cal.sessions_behind(date(2026, 11, 25), date(2026, 11, 30)), 2)
        self.assertEqual(cal.sessions_behind(date(2026, 11, 30), date(2026, 11, 30)), 0)


def monthly(values, start="2025-01-01"):
    return pd.Series(values, index=pd.date_range(start, periods=len(values), freq="MS"))


class MacroTransformTests(unittest.TestCase):
    def test_yoy_is_calendar_based_when_a_month_is_missing(self):
        s = monthly([100.0] * 12 + [103.0, 104.0]).drop(pd.Timestamp("2025-02-01"))
        yoy = md.transform(s, "yoy")
        self.assertAlmostEqual(yoy[pd.Period("2026-01", "M")], 3.0)
        self.assertTrue(np.isnan(yoy[pd.Period("2026-02", "M")]))  # base month unpublished

    def test_diff_and_quarterly(self):
        self.assertEqual(md.transform(monthly([100.0, 265.0]), "diff").iloc[-1], 165.0)
        gdp = pd.Series([2.5, 4.3], index=pd.to_datetime(["2026-01-01", "2026-07-01"]))
        values = md.transform(gdp, "quarterly")
        self.assertEqual(values[pd.Period("2026-03", "M")], 2.5)
        self.assertEqual(values[pd.Period("2026-09", "M")], 4.3)
        self.assertTrue(np.isnan(values[pd.Period("2026-05", "M")]))
        self.assertEqual(md.latest_print(gdp, "quarterly")["prior"], 2.5)

    def test_table_leaves_unpublished_months_blank(self):
        frame = pd.DataFrame({"UNRATE": monthly([4.0, 4.1])})
        table = md.monthly_table(frame, "Labor Market", pd.Period("2025-03", "M"), months=3).set_index("Metric")
        self.assertEqual(table.loc["Unemployment Rate", "Feb 2025"], 4.1)
        self.assertTrue(np.isnan(table.loc["Unemployment Rate", "Mar 2025"]))
        self.assertTrue(np.isnan(table.loc["Job Openings (JOLTS)", "Jan 2025"]))


class PolicyPathTests(unittest.TestCase):
    def test_path_from_tracker_rows(self):
        rows = pd.DataFrame([["2026-12-04", "46372", "375bps - 400bps", field, value] for field, value in
                             (("Rate: mean", " 428.73"), ("Prob: cut", "   0.01"), ("Prob: hike", "  99.48"))],
                            columns=["date", "reference_start", "target_range", "field", "value"])
        path, info = md.policy_path(rows)
        row = path.iloc[0]
        self.assertEqual(row["Horizon"], "Dec 2026")
        self.assertAlmostEqual(row["Implied rate (%)"], 4.2873)
        self.assertAlmostEqual(row["vs target midpoint (bps)"], 41.23)
        self.assertAlmostEqual(row["Hold (%)"], 0.51)
        self.assertEqual(info["as_of"], "2026-12-04")

    def test_empty(self):
        path, info = md.policy_path(pd.DataFrame())
        self.assertTrue(path.empty)
        self.assertEqual(info, {})


if __name__ == "__main__":
    unittest.main()
