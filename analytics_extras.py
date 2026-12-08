"""Calculations behind the credit, breadth, weekly-RRG and z-score panels.

Formulas that the reference site states explicitly are followed verbatim (weekly RRG 10w/4w; z-score =
(price - 200DMA) / 60-day rolling std of price). Nothing here fills missing observations.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

# Public FRED series IDs.
CREDIT_OAS_SERIES = {"BAMLC0A4CBBB": "BBB (IG)", "BAMLH0A1HYBB": "BB", "BAMLH0A2HYB": "B",
                     "BAMLH0A3HYC": "CCC & lower", "BAMLH0A0HYM2": "HY aggregate"}
CREDIT_YIELD_SERIES = {"BAMLH0A0HYM2EY": "HY effective yield", "BAMLC0A0CMEY": "IG effective yield"}
REAL_RATE_SERIES = {"DFII10": "10Y real yield (TIPS)", "T10YIE": "10Y breakeven inflation",
                    "T5YIFR": "5Y5Y forward inflation"}

BREADTH_WINDOWS = (5, 20, 50, 100, 200)
Z_BANDS = [("< -2.0", -np.inf, -2.0), ("-2.0 to -1.5", -2.0, -1.5), ("-1.5 to -1.0", -1.5, -1.0),
           ("-1.0 to -0.5", -1.0, -0.5), ("-0.5 to 0.5", -0.5, 0.5), ("0.5 to 1.0", 0.5, 1.0),
           ("1.0 to 1.5", 1.0, 1.5), ("1.5 to 2.0", 1.5, 2.0), ("> 2.0", 2.0, np.inf)]


def _above_flags(closes: pd.DataFrame, window: int) -> pd.DataFrame:
    """1/0 above the SMA, NaN where either the close or a full-window SMA is missing."""
    sma = closes.rolling(window, min_periods=window).mean()
    return (closes > sma).astype(float).where(closes.notna() & sma.notna())


def breadth_by_sector(closes: pd.DataFrame, sectors: dict[str, str],
                      windows: tuple[int, ...] = BREADTH_WINDOWS) -> pd.DataFrame:
    """Latest percent of each sector's members above their N-day SMAs, plus an all-members row."""
    if closes.empty:
        return pd.DataFrame()
    latest = {window: _above_flags(closes, window).iloc[-1] for window in windows}
    groups: dict[str, list[str]] = {}
    for symbol in closes.columns:
        if symbol in sectors:
            groups.setdefault(sectors[symbol], []).append(symbol)
    members = [symbol for symbols in groups.values() for symbol in symbols]
    rows = []
    for name, symbols in [("All members", members), *sorted(groups.items())]:
        row = {"Sector": name, "N": len(symbols)}
        for window in windows:
            row[f">{window}D (%)"] = float(latest[window].reindex(symbols).mean() * 100)
        rows.append(row)
    return pd.DataFrame(rows)


def pct_above_history(closes: pd.DataFrame, window: int = 200, min_coverage: float = 0.9) -> pd.Series:
    """Daily percent of members above the N-day SMA; days with too few eligible members are dropped."""
    if closes.empty:
        return pd.Series(dtype=float)
    flags = _above_flags(closes, window)
    eligible = flags.notna().sum(axis=1)
    return (flags.mean(axis=1) * 100)[eligible >= min_coverage * closes.shape[1]].dropna()


def weekly_rrg_frame(target: pd.Series, benchmark: pd.Series) -> pd.DataFrame:
    """Weekly RRG: RS-Ratio = RS / 10-week mean; RS-Momentum = RS-Ratio / 4-week mean (100 = neutral)."""
    pair = pd.concat([target, benchmark], axis=1, keys=["target", "benchmark"]).dropna()
    if pair.empty:
        return pd.DataFrame(columns=["rs_ratio", "rs_momentum"])
    # Keep the actual last trading date of each week (the current week may be incomplete).
    weekly = pair.groupby(pair.index.to_period("W-FRI")).tail(1)
    strength = weekly["target"] / weekly["benchmark"]
    ratio = 100 * strength / strength.rolling(10, min_periods=10).mean()
    momentum = 100 * ratio / ratio.rolling(4, min_periods=4).mean()
    return pd.DataFrame({"rs_ratio": ratio, "rs_momentum": momentum}).dropna()


def zscore_vs_200(price: pd.Series, ma_window: int = 200, std_window: int = 60) -> pd.Series:
    """(price - 200DMA) / 60-day rolling std of price. A trend distance, not a standard-normal z."""
    clean = price.dropna()
    spread = clean - clean.rolling(ma_window, min_periods=ma_window).mean()
    std = clean.rolling(std_window, min_periods=std_window).std().replace(0, np.nan)
    return (spread / std).dropna()


def forward_return_by_band(price: pd.Series, horizon: int = 40) -> tuple[pd.DataFrame, dict]:
    """Historical forward returns grouped by the z-score on the entry day.

    Only entry days with a complete `horizon` of later closes are counted. Returns (table, sample info).
    """
    clean = price.dropna()
    z = zscore_vs_200(clean)
    forward = (clean.shift(-horizon) / clean - 1) * 100
    sample = pd.concat([z.rename("z"), forward.rename("fwd")], axis=1, sort=True).dropna()
    rows = []
    for label, low, high in Z_BANDS:
        values = sample.loc[(sample["z"] >= low) & (sample["z"] < high), "fwd"]
        rows.append({"Z-Score Band": label, "Count": int(len(values)),
                     "Mean Return %": float(values.mean()) if len(values) else np.nan,
                     "Median Return %": float(values.median()) if len(values) else np.nan,
                     "Up Probability %": float((values > 0).mean() * 100) if len(values) else np.nan})
    info = {"sessions": int(len(sample)), "start": sample.index.min() if len(sample) else None,
            "end": sample.index.max() if len(sample) else None,
            "latest_z": float(z.iloc[-1]) if len(z) else np.nan}
    return pd.DataFrame(rows), info
