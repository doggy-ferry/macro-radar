"""Official U.S. Treasury par yield curve: download, parse, change windows and spreads.

Source: U.S. Department of the Treasury "Daily Treasury Par Yield Curve Rates" (public CSV, no API key).
Treasury publishes once per business day, usually late afternoon ET, so the latest row can lag the close.

Comparison-date conventions (verified against the 2026-11-27 publication, all 44 change values):
  * 1D  = the previous *published* date (holidays are skipped because nothing is published).
  * 1W  = the latest published date on or before (latest - 7 calendar days).
  * 1M  = the latest published date on or before (latest - 1 calendar month).
  * YTD = the first published date of the latest observation's calendar year.
When a calendar target falls on a non-publication day we take the nearest earlier published date
(confirmed on 2026-12-07: one month back is Saturday 11-07 and the reference table uses 11-06).
"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from io import StringIO
from pathlib import Path
from typing import Callable

import numpy as np
import pandas as pd

TENORS = ["1 Mo", "1.5 Month", "2 Mo", "3 Mo", "4 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr", "20 Yr", "30 Yr"]
TENOR_LABELS = {"1 Mo": "1M", "1.5 Month": "1.5M", "2 Mo": "2M", "3 Mo": "3M", "4 Mo": "4M", "6 Mo": "6M",
                "1 Yr": "1Y", "2 Yr": "2Y", "3 Yr": "3Y", "5 Yr": "5Y", "7 Yr": "7Y", "10 Yr": "10Y",
                "20 Yr": "20Y", "30 Yr": "30Y"}
TENOR_YEARS = {"1 Mo": 1 / 12, "1.5 Month": 1.5 / 12, "2 Mo": 2 / 12, "3 Mo": .25, "4 Mo": 4 / 12, "6 Mo": .5,
               "1 Yr": 1, "2 Yr": 2, "3 Yr": 3, "5 Yr": 5, "7 Yr": 7, "10 Yr": 10, "20 Yr": 20, "30 Yr": 30}
# The reference level/change table omits the three shortest bills; the curve chart plots all fourteen.
TABLE_TENORS = ["3 Mo", "4 Mo", "6 Mo", "1 Yr", "2 Yr", "3 Yr", "5 Yr", "7 Yr", "10 Yr", "20 Yr", "30 Yr"]
SPREADS = {"2s10s": ("2 Yr", "10 Yr"), "3m10s": ("3 Mo", "10 Yr"), "5s30s": ("5 Yr", "30 Yr")}
WINDOWS = ("1D", "1W", "1M", "YTD")
CSV_URL = ("https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/"
           "{year}/all?type=daily_treasury_yield_curve&field_tdr_date_value={year}&page&_format=csv")
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"
SNAPSHOT_PATH = Path(__file__).resolve().parent / "data" / "treasury_par_curve.csv"


def parse_treasury_csv(text: str) -> pd.DataFrame:
    """Parse one Treasury CSV into a date-indexed frame with the canonical tenor columns (percent)."""
    raw = pd.read_csv(StringIO(text))
    if "Date" not in raw:
        raise ValueError("unexpected Treasury CSV: no Date column")
    raw["Date"] = pd.to_datetime(raw["Date"], errors="coerce")
    raw = raw.dropna(subset=["Date"]).set_index("Date")
    frame = pd.DataFrame(index=raw.index)
    for tenor in TENORS:
        # Older years lack newer tenors (1.5 Month since 2025, 4 Mo since 2022): keep them as NaN.
        frame[tenor] = pd.to_numeric(raw[tenor], errors="coerce") if tenor in raw else np.nan
    frame = frame.dropna(how="all").sort_index()
    return frame[~frame.index.duplicated(keep="last")]


def fetch_year(year: int, timeout: float = 10.0) -> pd.DataFrame:
    import requests  # local import keeps the pure calculations importable without network libs

    response = requests.get(CSV_URL.format(year=year), headers={"User-Agent": USER_AGENT}, timeout=timeout)
    response.raise_for_status()
    return parse_treasury_csv(response.text)


def load_snapshot(path: Path | str = SNAPSHOT_PATH) -> pd.DataFrame:
    try:
        raw = pd.read_csv(path, index_col="Date", parse_dates=["Date"])
    except (OSError, ValueError, pd.errors.ParserError, KeyError):
        return pd.DataFrame(columns=TENORS)
    raw = raw.apply(pd.to_numeric, errors="coerce").reindex(columns=TENORS).dropna(how="all").sort_index()
    return raw[~raw.index.duplicated(keep="last")]


def load_curve(today: pd.Timestamp | None = None, years_back: int = 5,
               fetcher: Callable[[int], pd.DataFrame] = fetch_year,
               snapshot: pd.DataFrame | None = None) -> tuple[pd.DataFrame, dict]:
    """Return (curve, status). Live years take precedence cell-by-cell over the bundled snapshot.

    status: source in {"live", "snapshot", "unavailable"}, as_of (latest published date or None), error text.
    """
    today = pd.Timestamp.today().normalize() if today is None else pd.Timestamp(today).normalize()
    years = list(range(today.year - years_back, today.year + 1))
    live_parts: dict[int, pd.DataFrame] = {}
    errors: list[str] = []

    def one(year: int):
        try:
            return year, fetcher(year), None
        except Exception as exc:  # one blocked year must never blank the whole panel
            return year, None, f"{year}: {type(exc).__name__}"

    with ThreadPoolExecutor(max_workers=min(6, len(years))) as pool:
        for year, frame, error in pool.map(one, years):
            if frame is not None and not frame.empty:
                live_parts[year] = frame
            elif error:
                errors.append(error)
    snap = load_snapshot() if snapshot is None else snapshot
    live = pd.concat(live_parts.values()).sort_index() if live_parts else pd.DataFrame(columns=TENORS)
    combined = live.combine_first(snap) if not snap.empty else live
    combined = combined.reindex(columns=TENORS).dropna(how="all").sort_index()
    if combined.empty:
        return combined, {"source": "unavailable", "as_of": None, "error": "; ".join(errors) or "no data"}
    # "live" means the most recent observation came from the live download, not from the snapshot.
    latest_live = live.index.max() if not live.empty else None
    source = "live" if latest_live is not None and latest_live >= combined.index.max() else "snapshot"
    return combined, {"source": source, "as_of": combined.index.max(), "error": "; ".join(errors)}


def _on_or_before(index: pd.DatetimeIndex, target: pd.Timestamp) -> pd.Timestamp | None:
    eligible = index[index <= target]
    return eligible[-1] if len(eligible) else None


def comparison_dates(index: pd.DatetimeIndex) -> dict[str, pd.Timestamp | None]:
    """Published dates used for Latest / 1D / 1W / 1M / YTD."""
    index = pd.DatetimeIndex(index).sort_values()
    if index.empty:
        return {"Latest": None, **{window: None for window in WINDOWS}}
    latest = index[-1]
    year_start = index[index.year == latest.year]
    return {
        "Latest": latest,
        "1D": index[-2] if len(index) > 1 else None,
        "1W": _on_or_before(index[index < latest], latest - pd.Timedelta(days=7)),
        "1M": _on_or_before(index[index < latest], latest - pd.DateOffset(months=1)),
        # Treasury's first publication of a year falls within the first few days of January; a later first
        # row means the year is incomplete in our data, so YTD is left undefined instead of misleading.
        "YTD": year_start[0] if len(year_start) and year_start[0] != latest
        and year_start[0] <= pd.Timestamp(latest.year, 1, 7) else None,
    }


def curve_on(curve: pd.DataFrame, date: pd.Timestamp | None) -> pd.Series:
    if date is None or date not in curve.index:
        return pd.Series(np.nan, index=TENORS)
    return curve.loc[date]


def snapshot_curves(curve: pd.DataFrame) -> tuple[dict[str, pd.Series], dict[str, pd.Timestamp | None]]:
    """Curves for the four chart lines, keyed Latest / 1W / 1M / YTD, plus the dates behind them."""
    dates = comparison_dates(curve.index)
    return {label: curve_on(curve, dates[label]) for label in ("Latest", "1W", "1M", "YTD")}, dates


def change_table(curve: pd.DataFrame, tenors: list[str] | None = None) -> pd.DataFrame:
    """Level and 1D/1W/1M/YTD changes in basis points for each tenor (NaN when the base date is missing)."""
    tenors = TABLE_TENORS if tenors is None else tenors
    dates = comparison_dates(curve.index)
    latest = curve_on(curve, dates["Latest"])
    rows = []
    for tenor in tenors:
        row = {"Maturity": TENOR_LABELS[tenor], "Yield": float(latest.get(tenor, np.nan))}
        for window in WINDOWS:
            base = curve_on(curve, dates[window]).get(tenor, np.nan)
            row[f"{window} (bps)"] = float((latest[tenor] - base) * 100) if np.isfinite(base) and np.isfinite(latest[tenor]) else np.nan
        rows.append(row)
    return pd.DataFrame(rows)


def spread_rows(curve: pd.DataFrame) -> pd.DataFrame:
    """Level (bps) and window changes of the 2s10s / 3m10s / 5s30s curve slopes."""
    dates = comparison_dates(curve.index)
    rows = []
    for name, (short, long) in SPREADS.items():
        series = (curve[long] - curve[short]) * 100
        latest = series.get(dates["Latest"], np.nan)
        row = {"Spread": name, "Level (bps)": float(latest)}
        for window in WINDOWS:
            base = series.get(dates[window], np.nan) if dates[window] is not None else np.nan
            row[f"{window} (bps)"] = float(latest - base) if np.isfinite(base) and np.isfinite(latest) else np.nan
        rows.append(row)
    return pd.DataFrame(rows)


def spread_history(curve: pd.DataFrame, names: tuple[str, ...] = ("2s10s", "3m10s")) -> pd.DataFrame:
    """Slope history in basis points; negative values mean the curve is inverted."""
    return pd.DataFrame({name: (curve[SPREADS[name][1]] - curve[SPREADS[name][0]]) * 100 for name in names}).dropna(how="all")
