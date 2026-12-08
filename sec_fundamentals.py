"""Company fundamentals from SEC EDGAR XBRL "company facts" (US-GAAP filers only).

Conventions
  * Annual = duration facts of ~1 year; discrete quarters are derived from year-to-date facts.
  * TTM = last fiscal year + current year-to-date - prior-year year-to-date.
  * Restatements win: for each period the most recently filed value is used.
  * Per-share values filed before a stock split are re-based with the split factors.
Nothing is estimated: a concept a company does not tag stays missing.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:0>10}.json"
SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik:0>10}.json"
TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
DEFAULT_USER_AGENT = "MacroQuantDesk/1.0 (research dashboard)"

# concept -> us-gaap tags in order of preference
FLOWS = {
    "revenue": ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet",
                "RevenueFromContractWithCustomerIncludingAssessedTax", "RevenuesNetOfInterestExpense"],
    "cost_of_revenue": ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold"],
    "gross_profit": ["GrossProfit"],
    "operating_income": ["OperatingIncomeLoss"],
    "pretax_income": ["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
                      "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"],
    "income_tax": ["IncomeTaxExpenseBenefit"],
    "net_income": ["NetIncomeLoss", "ProfitLoss"],
    "interest_expense": ["InterestExpense", "InterestExpenseNonoperating", "InterestExpenseDebt"],
    "dna": ["DepreciationDepletionAndAmortization", "DepreciationAmortizationAndAccretionNet", "DepreciationAndAmortization", "Depreciation"],
    "ocf": ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
    "capex": ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"],
    "investing_cf": ["NetCashProvidedByUsedInInvestingActivities"],
    "financing_cf": ["NetCashProvidedByUsedInFinancingActivities"],
    "dividends_paid": ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends"],
    "buybacks": ["PaymentsForRepurchaseOfCommonStock"],
}
PER_SHARE = {"eps_diluted": (["EarningsPerShareDiluted"], "USD/shares"),
             "diluted_shares": (["WeightedAverageNumberOfDilutedSharesOutstanding"], "shares")}
INSTANTS = {
    "cash": ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
    "short_investments": ["MarketableSecuritiesCurrent", "ShortTermInvestments", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"],
    "receivables": ["AccountsReceivableNetCurrent", "ReceivablesNetCurrent"],
    "inventory": ["InventoryNet"],
    "current_assets": ["AssetsCurrent"],
    "assets": ["Assets"],
    "payables": ["AccountsPayableCurrent", "AccountsPayableTradeCurrent"],
    "current_liabilities": ["LiabilitiesCurrent"],
    "commercial_paper": ["CommercialPaper", "ShortTermBorrowings"],
    "debt_current": ["LongTermDebtCurrent", "LongTermDebtAndCapitalLeaseObligationsCurrent"],
    "debt_noncurrent": ["LongTermDebtNoncurrent", "LongTermDebtAndCapitalLeaseObligations"],
    "liabilities": ["Liabilities"],
    "equity": ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
}


def _rows(facts: dict, tag: str, unit: str, taxonomy: str = "us-gaap") -> pd.DataFrame:
    items = facts.get("facts", {}).get(taxonomy, {}).get(tag, {}).get("units", {}).get(unit, [])
    if not items:
        return pd.DataFrame()
    frame = pd.DataFrame(items)
    for column in ("start", "end", "filed"):
        if column in frame:
            frame[column] = pd.to_datetime(frame[column], errors="coerce")
    return frame


def _split_adjust(frame: pd.DataFrame, splits: pd.Series | None, per_share: bool) -> pd.DataFrame:
    if splits is None or not len(splits) or frame.empty:
        return frame
    factor = np.array([float(np.prod(splits[splits.index > filed].to_numpy())) if (splits.index > filed).any() else 1.0
                       for filed in frame["filed"]])
    frame = frame.copy()
    frame["val"] = frame["val"] / factor if per_share else frame["val"] * factor
    return frame


def duration_facts(facts: dict, tags: list[str], unit: str = "USD", splits: pd.Series | None = None,
                   per_share: bool | None = None) -> pd.DataFrame:
    """One row per (start, end): value from the preferred tag and the latest filing."""
    parts = []
    for rank, tag in enumerate(tags):
        frame = _rows(facts, tag, unit)
        if frame.empty or "start" not in frame:
            continue
        frame = frame.dropna(subset=["start", "end"])
        if per_share is not None:
            frame = _split_adjust(frame, splits, per_share)
        parts.append(frame.assign(rank=rank)[["start", "end", "val", "filed", "rank"]])
    if not parts:
        # Typed empties: date comparisons must work for companies that never tag a concept.
        return pd.DataFrame({"start": pd.Series(dtype="datetime64[ns]"), "end": pd.Series(dtype="datetime64[ns]"),
                             "val": pd.Series(dtype=float), "days": pd.Series(dtype=int)})
    merged = pd.concat(parts).sort_values(["end", "start", "rank", "filed"], ascending=[True, True, True, False])
    merged = merged.drop_duplicates(["start", "end"], keep="first")
    merged["days"] = (merged["end"] - merged["start"]).dt.days
    return merged[["start", "end", "val", "days"]].reset_index(drop=True)


def annual_series(durations: pd.DataFrame) -> pd.Series:
    year = durations[durations["days"].between(340, 390)]
    return pd.Series(year["val"].to_numpy(dtype=float), index=pd.DatetimeIndex(year["end"])).sort_index()


def quarterly_series(durations: pd.DataFrame, additive: bool = True) -> pd.Series:
    """Discrete quarters: tagged quarters first, otherwise differences of year-to-date facts (additive only)."""
    quarters = {row.end: float(row.val) for row in durations[durations["days"].between(75, 105)].itertuples()}
    if additive:
        for _, block in durations.groupby("start"):
            block = block.sort_values("end")
            previous = None
            for row in block.itertuples():
                if previous is not None and 75 <= (row.end - previous.end).days <= 105 and row.end not in quarters:
                    quarters[row.end] = float(row.val - previous.val)
                previous = row
    return pd.Series(quarters, dtype=float).sort_index()


def ttm_value(durations: pd.DataFrame, as_of: pd.Timestamp | None = None) -> tuple[float, pd.Timestamp | None]:
    """Last fiscal year + current YTD - prior YTD, for the latest period ending on or before `as_of`."""
    data = durations if as_of is None else durations[durations["end"] <= as_of]
    years = data[data["days"].between(340, 390)].sort_values("end")
    if years.empty:
        return np.nan, None
    last_year = years.iloc[-1]
    later = data[(data["end"] > last_year["end"]) & (data["start"] > last_year["end"] - pd.Timedelta(days=10))]
    if later.empty:
        return float(last_year["val"]), last_year["end"]
    current = later.sort_values(["end", "days"]).iloc[-1]
    target_end = current["end"] - pd.DateOffset(years=1)
    prior = data[(abs((data["end"] - target_end).dt.days) <= 20) & (abs(data["days"] - current["days"]) <= 20)]
    if prior.empty:
        return float(last_year["val"]), last_year["end"]
    return float(last_year["val"] + current["val"] - prior.iloc[-1]["val"]), current["end"]


def instant_series(facts: dict, tags: list[str], unit: str = "USD", taxonomy: str = "us-gaap",
                   splits: pd.Series | None = None) -> pd.Series:
    """`splits` is for share counts: a count dated before a split is restated onto today's share basis."""
    parts = []
    for rank, tag in enumerate(tags):
        frame = _rows(facts, tag, unit, taxonomy)
        if not frame.empty:
            parts.append(frame.assign(rank=rank)[["end", "val", "filed", "rank"]])
    if not parts:
        return pd.Series(dtype=float, index=pd.DatetimeIndex([]))
    merged = pd.concat(parts).dropna(subset=["end"]).sort_values(["end", "rank", "filed"], ascending=[True, True, False])
    merged = merged.drop_duplicates("end", keep="first")
    if splits is not None:
        merged = _split_adjust(merged.assign(filed=merged["end"]), splits, per_share=False)
    return pd.Series(merged["val"].to_numpy(dtype=float), index=pd.DatetimeIndex(merged["end"]))


class Company:
    """Parsed fundamentals for one CIK."""

    def __init__(self, facts: dict, splits: pd.Series | None = None):
        self.name = facts.get("entityName", "")
        self.durations = {key: duration_facts(facts, tags) for key, tags in FLOWS.items()}
        for key, (tags, unit) in PER_SHARE.items():
            self.durations[key] = duration_facts(facts, tags, unit, splits, per_share=key == "eps_diluted")
        self.instants = {key: instant_series(facts, tags) for key, tags in INSTANTS.items()}
        cover = instant_series(facts, ["EntityCommonStockSharesOutstanding"], "shares", "dei", splits)
        self.cover_shares = cover
        revenue_end = self.durations["revenue"]["end"].max() if len(self.durations["revenue"]) else None
        self.latest_end = revenue_end
        self._fill_gross_profit()

    def _fill_gross_profit(self) -> None:
        revenue, cost, gross = (self.durations[k] for k in ("revenue", "cost_of_revenue", "gross_profit"))
        if revenue.empty or cost.empty:
            return
        derived = revenue.merge(cost, on=["start", "end", "days"], suffixes=("", "_cost"))
        derived["val"] = derived["val"] - derived["val_cost"]
        derived = derived[["start", "end", "val", "days"]]
        self.durations["gross_profit"] = pd.concat([gross, derived]).drop_duplicates(["start", "end"], keep="first")

    def ttm(self, key: str, as_of: pd.Timestamp | None = None) -> float:
        value, end = ttm_value(self.durations[key], as_of)
        # A concept that stopped being tagged long ago must not pose as current.
        reference = as_of if as_of is not None else self.latest_end
        if end is None or (reference is not None and (reference - end).days > 200):
            return np.nan
        return value

    def balance(self, key: str, as_of: pd.Timestamp | None = None) -> float:
        series = self.instants[key]
        reference = as_of if as_of is not None else self.latest_end
        if reference is not None:
            series = series[series.index <= reference + pd.Timedelta(days=10)]
        if series.empty or (reference is not None and (reference - series.index[-1]).days > 200):
            return np.nan
        return float(series.iloc[-1])

    def total_debt(self, as_of: pd.Timestamp | None = None) -> float:
        parts = [self.balance(k, as_of) for k in ("commercial_paper", "debt_current", "debt_noncurrent")]
        return float(np.nansum(parts)) if np.isfinite(parts).any() else np.nan

    def cash_and_investments(self, as_of: pd.Timestamp | None = None) -> float:
        parts = [self.balance(k, as_of) for k in ("cash", "short_investments")]
        return float(np.nansum(parts)) if np.isfinite(parts).any() else np.nan

    def shares(self) -> float:
        diluted = quarterly_series(self.durations["diluted_shares"], additive=False)
        if len(self.cover_shares) and (self.latest_end is None or (self.latest_end - self.cover_shares.index[-1]).days < 200):
            return float(self.cover_shares.iloc[-1])
        if len(diluted):
            return float(diluted.iloc[-1])
        annual = annual_series(self.durations["diluted_shares"])
        return float(annual.iloc[-1]) if len(annual) else np.nan


def _ratio(a: float, b: float) -> float:
    return a / b if np.isfinite(a) and np.isfinite(b) and b != 0 else np.nan


def profitability(company: Company, as_of: pd.Timestamp | None = None) -> dict:
    """TTM margins and returns. ROE uses average equity; ROIC = NOPAT / (debt + equity - cash & investments)."""
    revenue = company.ttm("revenue", as_of)
    operating = company.ttm("operating_income", as_of)
    net = company.ttm("net_income", as_of)
    fcf = company.ttm("ocf", as_of) - company.ttm("capex", as_of)
    ebitda = operating + company.ttm("dna", as_of)
    equity = company.balance("equity", as_of)
    debt, cash = company.total_debt(as_of), company.cash_and_investments(as_of)
    tax_rate = _ratio(company.ttm("income_tax", as_of), company.ttm("pretax_income", as_of))
    nopat = operating * (1 - tax_rate) if np.isfinite(tax_rate) else np.nan
    prior_revenue = company.ttm("revenue", (as_of or company.latest_end) - pd.DateOffset(years=1) + pd.Timedelta(days=10)) \
        if company.latest_end is not None else np.nan
    growth = (_ratio(revenue, prior_revenue) - 1) * 100
    fcf_margin = _ratio(fcf, revenue) * 100
    year_ago = (as_of or company.latest_end) - pd.DateOffset(years=1) + pd.Timedelta(days=10) if company.latest_end is not None else None
    prior_equity = company.balance("equity", year_ago) if year_ago is not None else np.nan
    average_equity = (equity + prior_equity) / 2 if np.isfinite(prior_equity) else equity
    # Returns on negative equity or negative capital have no economic meaning.
    if equity <= 0 or prior_equity <= 0:
        average_equity = np.nan
    capital = debt + equity - cash
    return {"revenue": revenue, "net_income": net, "ebitda": ebitda, "fcf": fcf,
            "Gross margin": _ratio(company.ttm("gross_profit", as_of), revenue) * 100,
            "Operating margin": _ratio(operating, revenue) * 100, "Net margin": _ratio(net, revenue) * 100,
            "ROE": _ratio(net, average_equity) * 100, "ROIC": _ratio(nopat, capital) * 100 if capital > 0 else np.nan,
            "FCF margin": fcf_margin, "Revenue growth": growth, "Rule of 40": growth + fcf_margin,
            "Cash conversion": _ratio(fcf, net) * 100, "Net debt / EBITDA": _ratio(debt - cash, ebitda)}


def valuation(company: Company, price: float) -> dict:
    ttm = profitability(company)
    shares = company.shares()
    market_cap = price * shares
    debt, cash = company.total_debt(), company.cash_and_investments()
    enterprise = market_cap + debt - cash
    eps = company.ttm("eps_diluted")
    book = company.balance("equity")
    return {"price": price, "shares": shares, "market_cap": market_cap, "enterprise_value": enterprise, "eps": eps,
            "P/E": _ratio(price, eps) if np.isfinite(eps) and eps > 0 else np.nan,
            "P/S": _ratio(market_cap, ttm["revenue"]), "P/B": _ratio(market_cap, book) if book > 0 else np.nan,
            "EV/EBITDA": _ratio(enterprise, ttm["ebitda"]), "EV/Revenue": _ratio(enterprise, ttm["revenue"])}


def period_table(company: Company, keys: list[str], quarterly: bool, periods: int = 6) -> pd.DataFrame:
    """Concepts (rows) by period end (columns), newest last. Balance-sheet keys are taken at each period end."""
    base = quarterly_series(company.durations["revenue"]) if quarterly else annual_series(company.durations["revenue"])
    ends = base.index[-periods:]
    columns = {}
    for key in keys:
        if key in company.instants:
            series = company.instants[key]
            columns[key] = [float(series[abs((series.index - end).days) <= 10].iloc[-1]) if (abs((series.index - end).days) <= 10).any() else np.nan for end in ends]
        else:
            durations = company.durations[key]
            additive = key != "diluted_shares"
            series = quarterly_series(durations, additive) if quarterly else annual_series(durations)
            columns[key] = [float(series.get(end, np.nan)) for end in ends]
    return pd.DataFrame(columns, index=ends).T


def filings_table(submissions: dict, cik: str, forms: tuple[str, ...] | None = None, limit: int = 60) -> pd.DataFrame:
    recent = submissions.get("filings", {}).get("recent", {})
    if not recent:
        return pd.DataFrame()
    frame = pd.DataFrame({"Form": recent.get("form", []), "Filed": recent.get("filingDate", []), "Period": recent.get("reportDate", []),
                          "Description": recent.get("primaryDocDescription", []), "accession": recent.get("accessionNumber", []),
                          "document": recent.get("primaryDocument", [])})
    if forms:
        frame = frame[frame["Form"].isin(forms)]
    frame = frame.head(limit).copy()
    frame["Link"] = [f"https://www.sec.gov/Archives/edgar/data/{int(cik)}/{a.replace('-', '')}/{d}" for a, d in zip(frame["accession"], frame["document"])]
    return frame.drop(columns=["accession", "document"]).reset_index(drop=True)


def dividend_summary(dividends: pd.Series, price: float, today: pd.Timestamp) -> dict:
    """From split-adjusted per-share cash dividends. Annual figures use completed calendar years."""
    if dividends.empty:
        return {"ttm_dps": 0.0, "yield": 0.0, "cagr_5y": np.nan, "increase_years": 0, "annual": pd.Series(dtype=float)}
    ttm = float(dividends[dividends.index > today - pd.DateOffset(years=1)].sum())
    annual = dividends.groupby(dividends.index.year).sum()
    complete = annual[annual.index < today.year]
    cagr = np.nan
    if len(complete) >= 6 and complete.iloc[-6] > 0:
        cagr = ((complete.iloc[-1] / complete.iloc[-6]) ** (1 / 5) - 1) * 100
    streak = 0
    values = complete.to_numpy()
    for i in range(len(values) - 1, 0, -1):
        if values[i] <= values[i - 1] * 1.0001:
            break
        streak += 1
    return {"ttm_dps": ttm, "yield": _ratio(ttm, price) * 100, "cagr_5y": cagr, "increase_years": streak, "annual": annual}
