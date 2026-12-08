"""User-driven DCF, sum-of-the-parts and portfolio rebalancing calculations. All assumptions are the user's."""
from __future__ import annotations

import numpy as np
import pandas as pd

SOTP_METHODS = ["EV/EBITDA", "EV/EBIT", "EV/Sales", "P/E", "Direct EV", "Direct equity / stake"]
EQUITY_METHODS = {"P/E", "Direct equity / stake"}


def wacc(risk_free: float, beta: float, erp: float, cost_of_debt: float, tax_rate: float,
         market_cap: float, debt: float) -> dict:
    """Rates in percent. Weights use market equity and book debt."""
    cost_of_equity = risk_free + beta * erp
    total = market_cap + debt
    equity_weight = market_cap / total if total > 0 else 1.0
    value = equity_weight * cost_of_equity + (1 - equity_weight) * cost_of_debt * (1 - tax_rate / 100)
    return {"cost_of_equity": cost_of_equity, "equity_weight": equity_weight * 100, "debt_weight": (1 - equity_weight) * 100, "wacc": value}


def dcf(base_revenue: float, base_nwc: float, drivers: pd.DataFrame, discount_rate: float, tax_rate: float,
        exit_multiple: float, terminal_growth: float, cash: float, debt: float, shares: float,
        mid_year: bool = False) -> dict:
    """drivers: one row per forecast year with growth, ebit_margin, dna_pct, capex_pct, nwc_pct (all percent).

    Unlevered FCF = EBIAT + D&A - CapEx - increase in NWC; NWC is a percent of sales.
    The valuation uses the exit multiple; the perpetuity-growth value is returned as a cross-check.
    """
    required = ["growth", "ebit_margin", "dna_pct", "capex_pct", "nwc_pct"]
    if drivers[required].isna().any().any() or not np.isfinite(discount_rate):
        return {"complete": False}
    revenue, previous_nwc, rows = base_revenue, base_nwc, []
    for year, row in enumerate(drivers.itertuples(), start=1):
        revenue = revenue * (1 + row.growth / 100)
        ebit = revenue * row.ebit_margin / 100
        dna = revenue * row.dna_pct / 100
        capex = revenue * row.capex_pct / 100
        nwc = revenue * row.nwc_pct / 100
        fcf = ebit * (1 - tax_rate / 100) + dna - capex - (nwc - previous_nwc)
        previous_nwc = nwc
        exponent = year - 0.5 if mid_year else year
        rows.append({"revenue": revenue, "ebit": ebit, "dna": dna, "capex": capex, "fcf": fcf,
                     "pv": fcf / (1 + discount_rate / 100) ** exponent})
    table = pd.DataFrame(rows)
    years = len(table)
    ebitda = table["ebit"].iloc[-1] + table["dna"].iloc[-1]
    terminal = ebitda * exit_multiple
    pv_terminal = terminal / (1 + discount_rate / 100) ** years
    enterprise = float(table["pv"].sum() + pv_terminal)
    equity = enterprise + cash - debt
    spread = (discount_rate - terminal_growth) / 100
    perpetuity = table["fcf"].iloc[-1] * (1 + terminal_growth / 100) / spread if spread > 0 else np.nan
    return {"complete": True, "table": table, "terminal_ebitda": ebitda, "terminal_value": terminal, "pv_terminal": pv_terminal,
            "terminal_share": pv_terminal / enterprise * 100 if enterprise else np.nan, "sum_pv": float(table["pv"].sum()),
            "enterprise_value": enterprise, "equity_value": equity, "price_per_share": equity / shares if shares > 0 else np.nan,
            "perpetuity_terminal": perpetuity}


def dcf_sensitivity(arguments: dict, rate_steps=(-1.0, -0.5, 0.0, 0.5, 1.0), multiple_steps=(-2.0, -1.0, 0.0, 1.0, 2.0)) -> pd.DataFrame:
    grid = {}
    for step in multiple_steps:
        multiple = arguments["exit_multiple"] + step
        grid[f"{multiple:.1f}x"] = [dcf(**{**arguments, "discount_rate": arguments["discount_rate"] + r, "exit_multiple": multiple}).get("price_per_share", np.nan)
                                    for r in rate_steps]
    return pd.DataFrame(grid, index=[f"WACC {arguments['discount_rate'] + r:.2f}%" for r in rate_steps])


def sotp(segments: pd.DataFrame, non_operating: float, net_debt: float, preferred: float, pension: float,
         other: float, shares: float) -> pd.DataFrame:
    """segments: method, metric, bear, base, bull, own_pct. Direct methods take bear/base/bull as values."""
    bridge = non_operating - net_debt - preferred - pension - other
    result = {}
    for case in ("bear", "base", "bull"):
        operating = equity_segments = 0.0
        counted = 0
        for row in segments.itertuples():
            multiple = getattr(row, case)
            if not row.method or not np.isfinite(multiple if multiple is not None else np.nan):
                continue
            ownership = (row.own_pct if np.isfinite(row.own_pct) else 100.0) / 100
            if row.method.startswith("Direct"):
                value = multiple * ownership
            elif np.isfinite(row.metric):
                value = row.metric * multiple * ownership
            else:
                continue
            counted += 1
            if row.method in EQUITY_METHODS:
                equity_segments += value
            else:
                operating += value
        # With no segment entered the bridge alone would read as a (negative) valuation.
        total = operating + bridge + equity_segments if counted else np.nan
        result[case.title()] = {"Operating segment EV": operating, "Bridge": bridge, "Equity-method segments": equity_segments,
                                "Total equity value": total, "Value per share": total / shares if shares > 0 else np.nan}
    return pd.DataFrame(result)


# ----------------------------------------------------------------- rebalancing
def blotter(holdings: pd.DataFrame, prices: pd.Series, cash: float = 0.0, new_cash: float = 0.0,
            rule: str = "band", rebalance_to: str = "target") -> tuple[pd.DataFrame, dict]:
    """holdings: ticker, class, shares, target (percent), band (+/- percentage points).

    rule "band" trades only names outside their band; "calendar" trades every name.
    rebalance_to "target" or "edge" (the nearest band edge). Weights include existing and new cash.
    """
    data = holdings.dropna(subset=["ticker", "shares", "target"]).copy()
    data["price"] = prices.reindex(data["ticker"]).to_numpy()
    data = data.dropna(subset=["price"])
    data["position"] = data["shares"] * data["price"]
    invested = float(data["position"].sum())
    account = invested + cash + new_cash
    if data.empty or account <= 0:
        return pd.DataFrame(), {}
    data["weight"] = data["position"] / account * 100
    data["drift"] = data["weight"] - data["target"]
    outside = data["drift"].abs() > data["band"].fillna(0)
    goal = data["target"].astype(float).copy()
    if rebalance_to == "edge":
        goal = data["target"] + np.sign(data["drift"]) * np.minimum(data["drift"].abs(), data["band"].fillna(0))
    trade = (goal - data["weight"]) / 100 * account
    if rule == "band":
        trade = trade.where(outside, 0.0)
    data["trade_value"] = trade
    data["trade_shares"] = np.round(trade / data["price"])
    data["action"] = np.where(data["trade_shares"] > 0, "BUY", np.where(data["trade_shares"] < 0, "SELL", "HOLD"))
    turnover = float(data["trade_value"].abs().sum() / account * 100)
    return data.reset_index(drop=True), {"account": account, "invested": invested, "cash": cash, "new_cash": new_cash, "turnover": turnover}


def deploy_new_cash(table: pd.DataFrame, account: float, new_cash: float) -> pd.Series:
    """Spend new money only on underweights, pro rata to each name's dollar shortfall (no selling)."""
    shortfall = (table["target"] / 100 * account - table["position"]).clip(lower=0)
    total = float(shortfall.sum())
    if new_cash <= 0 or total <= 0:
        return pd.Series(0.0, index=table["ticker"])
    return pd.Series((shortfall / total * min(new_cash, total)).to_numpy(), index=table["ticker"])


def backtest(prices: pd.DataFrame, targets: pd.Series, bands: pd.Series, start_capital: float,
             cost_bps: float = 0.0) -> dict:
    """Daily simulation of: never rebalance, calendar (monthly, quarterly, annual) and band rules.

    Trades execute at that day's close; cost is charged on traded value.
    """
    px = prices[list(targets.index)].dropna()
    if len(px) < 2:
        return {}
    weights = targets / targets.sum()
    band = bands.reindex(targets.index).fillna(0) / 100
    periods = {"Monthly": px.index.to_period("M"), "Quarterly": px.index.to_period("Q"), "Annual": px.index.to_period("Y")}
    curves, stats, weight_paths, trades = {}, [], {}, {}
    for rule in ("Never", "Monthly", "Quarterly", "Annual", "Band"):
        units = start_capital * weights / px.iloc[0]
        values, history, count, traded, dates = [], [], 0, 0.0, []
        for i, (day, row) in enumerate(px.iterrows()):
            holding = units * row
            value = float(holding.sum())
            current = holding / value
            act = False
            if i:
                if rule == "Band":
                    act = bool(((current - weights).abs() > band).any())
                elif rule in periods:
                    act = i + 1 < len(px) and periods[rule][i] != periods[rule][i + 1]
            if act:
                volume = float((weights * value - holding).abs().sum())
                value -= volume * cost_bps / 10_000
                units = value * weights / row
                current = weights
                count += 1
                traded += volume
                dates.append(day)
            values.append(value)
            history.append(current.to_numpy())
        curve = pd.Series(values, index=px.index)
        returns = curve.pct_change().dropna()
        span = max((px.index[-1] - px.index[0]).days / 365.25, 1e-9)
        stats.append({"Rule": rule, "End value": curve.iloc[-1], "CAGR %": ((curve.iloc[-1] / start_capital) ** (1 / span) - 1) * 100,
                      "Ann. vol %": returns.std() * np.sqrt(252) * 100, "Max drawdown %": (curve / curve.cummax() - 1).min() * 100,
                      "Trades": count, "Traded value": traded})
        curves[rule] = curve
        weight_paths[rule] = pd.DataFrame(history, index=px.index, columns=targets.index) * 100
        trades[rule] = dates
    return {"curves": pd.DataFrame(curves), "stats": pd.DataFrame(stats), "weights": weight_paths, "trades": trades,
            "correlation": px.pct_change().dropna().corr()}
