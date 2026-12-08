"""Pure calculations for estimated ETF flows, ETF X-Ray and portfolio X-Ray.

Flows use the standard public creation / redemption estimate: change in shares outstanding x prior-day NAV.
Share counts and NAVs are the issuer's own daily history; secondary-market volume is never used."""
from __future__ import annotations

import re

import numpy as np
import pandas as pd

import market_pages as mp

NAVHIST_URL = "https://www.ssga.com/library-content/products/fund-data/etfs/us/navhist-us-en-{ticker}.xlsx"
FLOW_UNIVERSE = {
    "US equity": ["SPY", "SPYM", "SPTM", "SPYG", "SPYV", "SPMD", "MDY", "SPSM", "DIA", "QNDX", "SDY", "SPYD"],
    "Sectors": ["XLK", "XLF", "XLV", "XLY", "XLC", "XLI", "XLP", "XLE", "XLU", "XLRE", "XLB"],
    "Industries": ["XBI", "XOP", "XHB", "XME", "KRE", "KBE", "XRT", "XSD", "XAR", "XPH", "RWR"],
    "International": ["SPDW", "SPEM"],
    "Fixed income": ["BIL", "SPTS", "SPTI", "SPTL", "SPSB", "SPIB", "SPLB", "SPAB", "JNK", "SRLN", "FLRN"],
    "Gold": ["GLD", "GLDM"],
}
FLOW_WINDOWS = {"1D": 1, "5D": 5, "20D": 20, "60D": 60}
OTHER_SECTOR = "Other / not in S&P 500"


def parse_nav_history(payload: bytes) -> pd.DataFrame:
    """State Street NAV-history workbook -> frame indexed by date (ascending) with nav and shares."""
    rows = mp.xlsx_rows(payload)
    header = next(i for i, r in enumerate(rows) if r[:1] == ["Date"])
    column = {name: i for i, name in enumerate(rows[header])}
    width = max(column["NAV"], column["Shares Outstanding"])
    body = [r for r in rows[header + 1:] if len(r) > width and r[0]]
    frame = pd.DataFrame({"nav": pd.to_numeric([r[column["NAV"]] for r in body], errors="coerce"),
                          "shares": pd.to_numeric([r[column["Shares Outstanding"]] for r in body], errors="coerce")},
                         index=pd.to_datetime([r[0] for r in body], format="%d-%b-%Y", errors="coerce"))
    frame = frame[frame.index.notna()].dropna()
    return frame[(frame["nav"] > 0) & (frame["shares"] > 0)].sort_index()


def daily_flows(history: pd.DataFrame) -> pd.Series:
    """Dollar flow per day. A share split (NAV and share count moving by inverse factors) is not a flow."""
    prior = history.shift(1)
    price_ratio = history["nav"] / prior["nav"]
    split = ((price_ratio < 0.75) | (price_ratio > 1.33)) & (price_ratio * history["shares"] / prior["shares"]).between(0.9, 1.1)
    flows = (history["shares"] - prior["shares"]) * prior["nav"]
    flows[split] = (history["shares"] - prior["shares"] / price_ratio)[split] * history["nav"][split]
    return flows.dropna()


def flow_summary(histories: dict[str, pd.DataFrame]) -> pd.DataFrame:
    """One row per fund: assets, and net flow in $M and as % of assets at the start of each window.
    Funds whose file is more than five days behind the newest one are dropped rather than mixed in."""
    histories = {t: h for t, h in histories.items() if len(h) > 1}
    if not histories:
        return pd.DataFrame()
    newest = max(h.index[-1] for h in histories.values())
    category = {t: name for name, tickers in FLOW_UNIVERSE.items() for t in tickers}
    rows = []
    for ticker, history in histories.items():
        if (newest - history.index[-1]).days > 5:
            continue
        flows = daily_flows(history)
        assets = history["nav"] * history["shares"]
        row = {"ticker": ticker, "category": category.get(ticker, "Other"), "as_of": history.index[-1], "aum": assets.iloc[-1] / 1e6}
        for label, days in FLOW_WINDOWS.items():
            total = flows.tail(days).sum() if len(flows) >= days else np.nan
            row[f"flow_{label}"] = total / 1e6
            row[f"pct_{label}"] = total / assets.iloc[-days - 1] * 100 if len(assets) > days else np.nan
        rows.append(row)
    return pd.DataFrame(rows).set_index("ticker") if rows else pd.DataFrame()


def concentration(weights: pd.Series) -> dict:
    """weights in %. Effective N is the inverse Herfindahl of the weights rescaled to 100%."""
    w = weights.dropna()
    w = w[w > 0]
    if w.empty:
        return {"holdings": 0, "top10": np.nan, "largest": np.nan, "effective_n": np.nan}
    share = w / w.sum()
    return {"holdings": int(len(w)), "top10": float(w.nlargest(10).sum()), "largest": float(w.max()),
            "effective_n": float(1 / (share ** 2).sum())}


def overlap(first: pd.Series, second: pd.Series) -> float:
    """Shared weight in %: sum of the smaller of the two weights over every name."""
    joined = pd.concat([first, second], axis=1).fillna(0.0)
    return float(joined.min(axis=1).sum())


def sector_weights(weights: pd.Series, sectors: pd.Series) -> pd.Series:
    return weights.groupby(sectors.reindex(weights.index).fillna(OTHER_SECTOR)).sum().sort_values(ascending=False)


def performance_stats(prices: pd.Series, benchmark: pd.Series) -> dict:
    """Annualised statistics on the dates both series share. Sharpe uses a zero risk-free rate."""
    joined = pd.concat([prices, benchmark], axis=1, keys=["p", "b"]).dropna()
    if len(joined) < 21:
        return {}
    returns = joined.pct_change().dropna()
    years = (joined.index[-1] - joined.index[0]).days / 365.25
    excess = returns["p"] - returns["b"]
    tracking = excess.std() * np.sqrt(252)
    out = {}
    for name, key in (("Fund", "p"), ("Benchmark", "b")):
        total = joined[key].iloc[-1] / joined[key].iloc[0]
        volatility = returns[key].std() * np.sqrt(252)
        drawdown = joined[key] / joined[key].cummax() - 1
        out[name] = {"Total return %": (total - 1) * 100, "CAGR %": (total ** (1 / years) - 1) * 100 if years >= 1 else np.nan,
                     "Volatility %": volatility * 100, "Sharpe (rf=0)": returns[key].mean() * 252 / volatility if volatility else np.nan,
                     "Max drawdown %": drawdown.min() * 100}
    variance = returns["b"].var()
    out["relative"] = {"Beta": returns["p"].cov(returns["b"]) / variance if variance else np.nan,
                       "Correlation": returns["p"].corr(returns["b"]), "Tracking error %": tracking * 100,
                       "Information ratio": excess.mean() * 252 / tracking if tracking > 1e-9 else np.nan}
    return out


def parse_positions(text: str) -> pd.DataFrame:
    """One position per line, "TICKER amount" (comma, tab or space separated; $ and % ignored). Repeats are added up."""
    rows = []
    for line in text.splitlines():
        match = re.match(r"\s*([A-Za-z0-9][A-Za-z0-9.\-]{0,9})[\s,;:]+\$?\s*([\d,]*\.?\d+)\s*%?\s*$", line)
        if not match:
            continue
        amount = float(match[2].replace(",", ""))
        if amount > 0:
            rows.append({"ticker": match[1].upper().replace(".", "-"), "amount": amount})
    if not rows:
        return pd.DataFrame(columns=["ticker", "amount"])
    return pd.DataFrame(rows).groupby("ticker", as_index=False, sort=False)["amount"].sum()


def look_through(weights: pd.Series, holdings: dict[str, pd.Series]) -> pd.DataFrame:
    """weights: portfolio %, by ticker. holdings: fund -> constituent %. Funds without holdings stay as one line.
    Whatever a fund's list does not cover is kept under "<fund> (rest)" so the total still adds up."""
    direct, via = {}, {}
    for ticker, weight in weights.items():
        inside = holdings.get(ticker)
        if inside is None or inside.empty:
            direct[ticker] = direct.get(ticker, 0.0) + weight
            continue
        scale = min(1.0, 100 / inside.sum()) if inside.sum() > 0 else 1.0
        for name, part in inside.items():
            via[name] = via.get(name, 0.0) + weight * part * scale / 100
        rest = weight * max(0.0, 100 - inside.sum()) / 100
        if rest > 0.005:
            via[f"{ticker} (rest)"] = rest
    frame = pd.DataFrame({"Direct %": pd.Series(direct, dtype=float), "Via funds %": pd.Series(via, dtype=float)}).fillna(0.0)
    frame["Total %"] = frame["Direct %"] + frame["Via funds %"]
    return frame.sort_values("Total %", ascending=False)


def risk_contribution(returns: pd.DataFrame, weights: pd.Series) -> pd.DataFrame:
    """Share of portfolio variance from each position (sums to 100%)."""
    w = weights.reindex(returns.columns).fillna(0.0).to_numpy(dtype=float)
    w = w / w.sum()
    covariance = returns.cov().to_numpy() * 252
    variance = float(w @ covariance @ w)
    contribution = w * (covariance @ w) / variance if variance > 0 else np.full(len(w), np.nan)
    return pd.DataFrame({"Weight %": w * 100, "Volatility %": np.sqrt(np.diag(covariance)) * 100,
                         "Risk share %": contribution * 100}, index=returns.columns)


def portfolio_series(prices: pd.DataFrame, weights: pd.Series) -> pd.Series:
    """Growth of 100 holding today's weights constant (rebalanced daily), from the first date every position trades."""
    panel = prices[[t for t in weights.index if t in prices]].dropna()
    if panel.shape[1] == 0 or len(panel) < 2:
        return pd.Series(dtype=float)
    w = weights.reindex(panel.columns)
    returns = panel.pct_change().fillna(0.0) @ (w / w.sum())
    return (1 + returns).cumprod() * 100
