"""Small, dependency-light market summary calculations used by the header strip."""
from __future__ import annotations

import numpy as np
import pandas as pd


def drawdown_detail(series: pd.Series) -> dict:
    """Drawdown of the last observation from the highest close in `series`.

    Returns pct (<= 0), the date of that high, and the number of trading days elapsed since the high
    (rows after the high date through the latest row; 0 when the latest close is the high).
    The high is the *latest* occurrence if the same maximum close appears more than once.
    """
    clean = pd.Series(series).dropna()
    if clean.empty:
        return {"pct": np.nan, "high": np.nan, "high_date": None, "trading_days": None}
    values = clean.to_numpy(dtype=float)
    high_pos = len(values) - 1 - int(np.argmax(values[::-1]))
    high = float(values[high_pos])
    if not np.isfinite(high) or high <= 0:
        return {"pct": np.nan, "high": np.nan, "high_date": None, "trading_days": None}
    return {"pct": float((values[-1] / high - 1) * 100), "high": high,
            "high_date": clean.index[high_pos], "trading_days": int(len(values) - 1 - high_pos)}
