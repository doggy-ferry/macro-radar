import unittest

import numpy as np
import pandas as pd

import sec_fundamentals as sf
import valuation_models as vm


def fact(start, end, val, filed="2027-01-01"):
    item = {"end": end, "val": val, "filed": filed}
    if start:
        item["start"] = start
    return item


def facts(**tags):
    return {"entityName": "Test Co", "facts": {"us-gaap": {tag: {"units": {unit: rows}} for tag, (unit, rows) in tags.items()}}}


REVENUE = [fact("2024-01-01", "2024-12-31", 400), fact("2025-01-01", "2025-12-31", 500),
           fact("2025-01-01", "2025-03-31", 100), fact("2025-01-01", "2025-06-30", 220),
           fact("2026-01-01", "2026-03-31", 130), fact("2026-01-01", "2026-06-30", 290)]


class FactTests(unittest.TestCase):
    def setUp(self):
        self.durations = sf.duration_facts(facts(Revenues=("USD", REVENUE)), ["Revenues"])

    def test_annual_and_derived_quarters(self):
        self.assertEqual(sf.annual_series(self.durations).tolist(), [400, 500])
        quarters = sf.quarterly_series(self.durations)
        self.assertEqual(quarters[pd.Timestamp("2025-06-30")], 120)   # 220 YTD - 100 Q1
        self.assertEqual(quarters[pd.Timestamp("2026-06-30")], 160)

    def test_ttm_is_year_plus_ytd_difference(self):
        value, end = sf.ttm_value(self.durations)
        self.assertEqual(value, 500 + 290 - 220)
        self.assertEqual(end, pd.Timestamp("2026-06-30"))

    def test_restatement_wins_and_preferred_tag_first(self):
        data = facts(Revenues=("USD", [fact("2025-01-01", "2025-12-31", 1, "2026-01-01"), fact("2025-01-01", "2025-12-31", 2, "2026-06-01")]),
                     SalesRevenueNet=("USD", [fact("2025-01-01", "2025-12-31", 9)]))
        self.assertEqual(sf.annual_series(sf.duration_facts(data, ["Revenues", "SalesRevenueNet"])).tolist(), [2])

    def test_split_adjusts_values_filed_before_the_split(self):
        data = facts(EarningsPerShareDiluted=("USD/shares", [fact("2024-01-01", "2024-12-31", 8.0, "2025-02-01")]))
        splits = pd.Series([4.0], index=pd.to_datetime(["2025-06-01"]))
        out = sf.duration_facts(data, ["EarningsPerShareDiluted"], "USD/shares", splits, per_share=True)
        self.assertEqual(out["val"].iloc[0], 2.0)

    def test_split_after_the_last_filing_restates_the_share_count(self):
        data = facts(Revenues=("USD", REVENUE))
        data["facts"]["dei"] = {"EntityCommonStockSharesOutstanding": {"units": {"shares": [fact(None, "2026-07-20", 100)]}}}
        splits = pd.Series([8.0], index=pd.to_datetime(["2026-11-20"]))
        self.assertEqual(sf.Company(data, splits).shares(), 800)
        self.assertEqual(sf.Company(data).shares(), 100)

    def test_negative_equity_gives_no_return_or_book_multiple(self):
        data = facts(Revenues=("USD", REVENUE), StockholdersEquity=("USD", [fact(None, "2026-06-30", -5)]),
                     NetIncomeLoss=("USD", REVENUE))
        company = sf.Company(data)
        self.assertTrue(np.isnan(sf.profitability(company)["ROE"]))
        self.assertTrue(np.isnan(sf.valuation(company, 10.0)["P/B"]))

    def test_stale_concept_is_not_reported_as_current(self):
        company = sf.Company(facts(Revenues=("USD", REVENUE), GrossProfit=("USD", [fact("2019-01-01", "2019-12-31", 50)])))
        self.assertTrue(np.isnan(company.ttm("gross_profit")))
        self.assertTrue(np.isnan(company.ttm("operating_income")))

    def test_company_missing_most_concepts_still_values(self):
        company = sf.Company(facts(Revenues=("USD", REVENUE)))
        quality = sf.profitability(company)
        self.assertEqual(quality["revenue"], 570)
        self.assertTrue(np.isnan(quality["ROE"]))
        self.assertTrue(np.isnan(sf.valuation(company, 10.0)["P/B"]))
        self.assertTrue(np.isnan(company.total_debt()))

    def test_dividend_summary(self):
        dates = pd.to_datetime([f"{year}-06-01" for year in range(2019, 2027)])
        summary = sf.dividend_summary(pd.Series([1.0, 1.0, 1.1, 1.2, 1.3, 1.4, 1.61051, 2.0], index=dates), 100.0, pd.Timestamp("2026-12-01"))
        self.assertEqual(summary["increase_years"], 5)
        self.assertAlmostEqual(summary["cagr_5y"], (1.61051 / 1.0) ** 0.2 * 100 - 100)
        self.assertEqual(summary["yield"], 2.0)


class DcfTests(unittest.TestCase):
    def arguments(self, **overrides):
        drivers = pd.DataFrame({"growth": [0.0], "ebit_margin": [20.0], "dna_pct": [5.0], "capex_pct": [5.0], "nwc_pct": [10.0]})
        base = dict(base_revenue=1000.0, base_nwc=100.0, drivers=drivers, discount_rate=10.0, tax_rate=25.0, exit_multiple=8.0,
                    terminal_growth=2.0, cash=100.0, debt=50.0, shares=10.0, mid_year=False)
        return {**base, **overrides}

    def test_one_year_model(self):
        result = vm.dcf(**self.arguments())
        fcf = 200 * 0.75
        expected_ev = fcf / 1.1 + 250 * 8 / 1.1
        self.assertAlmostEqual(result["enterprise_value"], expected_ev)
        self.assertAlmostEqual(result["price_per_share"], (expected_ev + 50) / 10)

    def test_incomplete_drivers_give_no_price(self):
        drivers = self.arguments()["drivers"].assign(growth=np.nan)
        self.assertFalse(vm.dcf(**self.arguments(drivers=drivers))["complete"])

    def test_sensitivity_centre_matches_model(self):
        grid = vm.dcf_sensitivity(self.arguments())
        self.assertAlmostEqual(grid.iloc[2, 2], vm.dcf(**self.arguments())["price_per_share"])

    def test_wacc(self):
        out = vm.wacc(4.0, 1.0, 5.0, 6.0, 25.0, 900.0, 100.0)
        self.assertAlmostEqual(out["wacc"], 0.9 * 9 + 0.1 * 4.5)

    def test_sotp_bridge_and_equity_methods(self):
        segments = pd.DataFrame({"method": ["EV/EBITDA", "P/E"], "metric": [100.0, 10.0], "bear": [5.0, 8.0], "base": [10.0, 10.0],
                                 "bull": [12.0, 12.0], "own_pct": [100.0, 50.0]})
        result = vm.sotp(segments, 0.0, 200.0, 0.0, 0.0, 0.0, 10.0)
        self.assertEqual(result.loc["Total equity value", "Base"], 1000 - 200 + 50)
        self.assertEqual(result.loc["Value per share", "Base"], 85.0)


class EmptySotpTests(unittest.TestCase):
    def test_no_segments_gives_no_valuation(self):
        blank = pd.DataFrame({"method": ["EV/EBITDA"], "metric": [np.nan], "bear": [np.nan], "base": [np.nan], "bull": [np.nan], "own_pct": [100.0]})
        self.assertTrue(vm.sotp(blank, 0.0, 200.0, 0.0, 0.0, 0.0, 10.0).loc["Value per share"].isna().all())


class RebalanceTests(unittest.TestCase):
    HOLDINGS = pd.DataFrame({"ticker": ["A", "B"], "class": ["Core", "Core"], "shares": [70.0, 30.0], "target": [50.0, 50.0], "band": [5.0, 5.0]})
    PRICES = pd.Series({"A": 10.0, "B": 10.0})

    def test_band_and_edge(self):
        table, summary = vm.blotter(self.HOLDINGS, self.PRICES)
        self.assertEqual(table["trade_shares"].tolist(), [-20, 20])
        self.assertEqual(table["action"].tolist(), ["SELL", "BUY"])
        self.assertAlmostEqual(summary["turnover"], 40.0)
        edge, _ = vm.blotter(self.HOLDINGS, self.PRICES, rebalance_to="edge")
        self.assertEqual(edge["trade_shares"].tolist(), [-15, 15])

    def test_inside_band_holds_unless_calendar(self):
        near = self.HOLDINGS.assign(shares=[52.0, 48.0])
        self.assertEqual(vm.blotter(near, self.PRICES)[0]["action"].tolist(), ["HOLD", "HOLD"])
        self.assertEqual(vm.blotter(near, self.PRICES, rule="calendar")[0]["action"].tolist(), ["SELL", "BUY"])

    def test_new_cash_only_buys_shortfalls(self):
        table, summary = vm.blotter(self.HOLDINGS, self.PRICES, new_cash=200.0)
        plan = vm.deploy_new_cash(table, summary["account"], 200.0)
        self.assertEqual(plan["A"], 0.0)
        self.assertAlmostEqual(plan["B"], 200.0)

    def test_backtest_band_rule_trades_and_costs(self):
        index = pd.bdate_range("2026-01-01", periods=4)
        prices = pd.DataFrame({"A": [10.0, 20.0, 20.0, 20.0], "B": [10.0, 10.0, 10.0, 10.0]}, index=index)
        result = vm.backtest(prices, pd.Series({"A": 50.0, "B": 50.0}), pd.Series({"A": 5.0, "B": 5.0}), 1000.0)
        stats = result["stats"].set_index("Rule")
        self.assertEqual(stats.loc["Never", "Trades"], 0)
        self.assertEqual(stats.loc["Band", "Trades"], 1)
        self.assertAlmostEqual(stats.loc["Band", "End value"], 1500.0)
        costly = vm.backtest(prices, pd.Series({"A": 50.0, "B": 50.0}), pd.Series({"A": 5.0, "B": 5.0}), 1000.0, cost_bps=100)
        self.assertAlmostEqual(costly["stats"].set_index("Rule").loc["Band", "End value"], 1495.0)


if __name__ == "__main__":
    unittest.main()
