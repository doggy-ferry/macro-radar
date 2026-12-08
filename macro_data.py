"""Macro snapshot / 12-month tables (FRED) and the Atlanta Fed market-implied policy path.

Missing prints stay missing: year-over-year and month-over-month changes are computed on a calendar-month
grid, so an unpublished month yields NaN instead of silently comparing against a different month.
"""
from __future__ import annotations

import re
import zipfile
from io import BytesIO
from xml.etree import ElementTree as ET

import numpy as np
import pandas as pd

# (label, unit, series id, transform)
SECTIONS = {
    "Growth & Activity": [
        ("Chicago Fed NAI (3-mo)", "vs trend", "CFNAIMA3", "level"),
        ("Atlanta Fed GDPNow", "SAAR %", "GDPNOW", "quarterly"),
        ("Real GDP", "QoQ SAAR %", "A191RL1Q225SBEA", "quarterly"),
        ("Industrial Production", "YoY %", "INDPRO", "yoy"),
        ("Real Retail Sales", "YoY %", "RRSFS", "yoy"),
        ("Personal Income", "MoM %", "PI", "mom"),
        ("Personal Spending", "MoM %", "PCE", "mom"),
        ("Empire State Mfg", "Index", "GACDISA066MSFRBNY", "level"),
        ("Philly Fed Mfg", "Index", "GACDFSA066MSFRBPHI", "level"),
    ],
    "Labor Market": [
        ("Unemployment Rate", "%", "UNRATE", "level"),
        ("Nonfarm Payrolls", "MoM k", "PAYEMS", "diff"),
        ("Avg Hourly Earnings", "YoY %", "CES0500000003", "yoy"),
        ("Job Openings (JOLTS)", "k", "JTSJOL", "level"),
    ],
    "Inflation — PCE & CPI": [
        ("Headline PCE", "YoY %", "PCEPI", "yoy"),
        ("Core PCE", "YoY %", "PCEPILFE", "yoy"),
        ("Trimmed Mean PCE · 1M ann.", "Ann. %", "PCETRIM1M158SFRBDAL", "level"),
        ("Trimmed Mean PCE · 6M ann.", "Ann. %", "PCETRIM6M680SFRBDAL", "level"),
        ("Trimmed Mean PCE · 12M", "YoY %", "PCETRIM12M159SFRBDAL", "level"),
        ("Headline CPI", "YoY %", "CPIAUCSL", "yoy"),
        ("Core CPI", "YoY %", "CPILFESL", "yoy"),
    ],
}
SERIES_IDS = tuple(dict.fromkeys([row[2] for rows in SECTIONS.values() for row in rows] + ["DFEDTARU"]))
SNAPSHOT_CARDS = [("Real GDP", "A191RL1Q225SBEA", "quarterly", "%"), ("GDPNow", "GDPNOW", "quarterly", "%"),
                  ("Unemployment", "UNRATE", "level", "%"), ("Nonfarm Payrolls", "PAYEMS", "diff", "k"),
                  ("Core PCE YoY", "PCEPILFE", "yoy", "%"), ("CPI YoY", "CPIAUCSL", "yoy", "%"),
                  ("Chicago Fed NAI", "CFNAIMA3", "level", ""), ("Fed Funds (upper)", "DFEDTARU", "level", "%")]
MPT_URL = ("https://www.atlantafed.org/-/media/Project/Atlanta/FRBA/Documents/research-and-data/data/"
           "market-probability-tracker/mpt_histdata.xlsx")
_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def transform(series: pd.Series, kind: str) -> pd.Series:
    """Return a month-indexed series in display units."""
    clean = series.dropna().sort_index()
    if clean.empty:
        return pd.Series(dtype=float)
    monthly = clean.groupby(clean.index.to_period("M")).last()
    grid = monthly.reindex(pd.period_range(monthly.index[0], monthly.index[-1], freq="M"))
    if kind == "yoy":
        result = (grid / grid.shift(12) - 1) * 100
    elif kind == "mom":
        result = (grid / grid.shift(1) - 1) * 100
    elif kind == "diff":
        result = grid - grid.shift(1)
    elif kind == "quarterly":
        # A quarterly print is shown against each month of its quarter.
        quarters = {period.asfreq("Q"): value for period, value in monthly.items()}
        months = pd.period_range(monthly.index[0], monthly.index[-1].asfreq("Q").asfreq("M", "end"), freq="M")
        result = pd.Series([quarters.get(month.asfreq("Q"), np.nan) for month in months], index=months)
    else:
        result = grid
    return result


def monthly_table(frame: pd.DataFrame, section: str, end: pd.Period, months: int = 12) -> pd.DataFrame:
    columns = pd.period_range(end=end, periods=months, freq="M")
    rows = []
    for label, unit, series_id, kind in SECTIONS[section]:
        values = transform(frame[series_id], kind) if series_id in frame else pd.Series(dtype=float)
        row = {"Metric": label, "Unit": unit}
        for month in columns:
            row[month.strftime("%b %Y")] = float(values.get(month, np.nan)) if len(values) else np.nan
        rows.append(row)
    return pd.DataFrame(rows)


def latest_print(series: pd.Series, kind: str) -> dict:
    """Latest published value, the one before it, and the observation month."""
    if kind == "quarterly":
        values = series.dropna().sort_index()
        values.index = values.index.to_period("M")
    else:
        values = transform(series, kind).dropna()
    if values.empty:
        return {"value": np.nan, "prior": np.nan, "period": None}
    return {"value": float(values.iloc[-1]), "prior": float(values.iloc[-2]) if len(values) > 1 else np.nan,
            "period": values.index[-1]}


def parse_mpt(payload: bytes) -> pd.DataFrame:
    """Rows of the tracker's DATA sheet for the most recent observation date only."""
    book = zipfile.ZipFile(BytesIO(payload))
    shared = ["".join(t.text or "" for t in item.iter(_NS + "t"))
              for item in ET.fromstring(book.read("xl/sharedStrings.xml"))]
    workbook = book.read("xl/workbook.xml").decode("utf-8")
    names = re.findall(r'<sheet [^>]*name="([^"]+)"', workbook)
    sheet = f"xl/worksheets/sheet{names.index('DATA') + 1}.xml"
    latest, rows = "", []
    for _, element in ET.iterparse(book.open(sheet)):
        if element.tag != _NS + "row":
            continue
        values = []
        for cell in element.findall(_NS + "c"):
            node = cell.find(_NS + "v")
            text = None if node is None else node.text
            values.append(shared[int(text)] if cell.get("t") == "s" and text is not None else text)
        element.clear()
        if len(values) < 5 or values[0] in (None, "date"):
            continue
        if values[0] > latest:  # ISO dates compare chronologically as text
            latest, rows = values[0], []
        if values[0] == latest:
            rows.append(values[:5])
    return pd.DataFrame(rows, columns=["date", "reference_start", "target_range", "field", "value"])


def policy_path(rows: pd.DataFrame, today: pd.Timestamp | None = None) -> tuple[pd.DataFrame, dict]:
    """Implied mean rate and cut / hold / hike odds per 3-month reference window."""
    if rows.empty:
        return pd.DataFrame(), {}
    data = rows.copy()
    data["value"] = pd.to_numeric(data["value"], errors="coerce")
    # Reference dates are stored as Excel serial numbers.
    data["start"] = pd.to_datetime(pd.to_numeric(data["reference_start"], errors="coerce"), unit="D", origin="1899-12-30")
    table = data.pivot_table(index="start", columns="field", values="value", aggfunc="first").sort_index()
    if "Rate: mean" not in table:
        return pd.DataFrame(), {}
    target = str(data["target_range"].iloc[0])
    bounds = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", target)[:2]]
    midpoint = sum(bounds) / 2 / 100 if len(bounds) == 2 else np.nan
    cut, hike = table.get("Prob: cut"), table.get("Prob: hike")
    path = pd.DataFrame({
        "Window start": table.index,
        "Horizon": table.index.strftime("%b %Y"),
        "Implied rate (%)": table["Rate: mean"] / 100,
        "vs target midpoint (bps)": table["Rate: mean"] - midpoint * 100,
        "Cut (%)": cut,
        "Hold (%)": (100 - cut - hike).clip(lower=0) if cut is not None and hike is not None else np.nan,
        "Hike (%)": hike,
    }).reset_index(drop=True)
    return path.dropna(subset=["Implied rate (%)"]), {"as_of": str(data["date"].iloc[0]), "target_range": target}


RELEASE_CALENDAR_URL = "https://fred.stlouisfed.org/releases/calendar?rid={rid}&y={year}"
RELEASES = {50: "Employment Situation (nonfarm payrolls)", 10: "Consumer Price Index", 9: "Advance Retail Sales",
            53: "Gross Domestic Product", 54: "Personal Income & Outlays (PCE)"}


def parse_release_dates(html: str) -> list[pd.Timestamp]:
    """Release timestamps in US Eastern time. FRED's public calendar prints US Central time."""
    blocks = re.split(r'font-weight: bold;">(\w+day [A-Z][a-z]+ \d{2}, \d{4})<', html)[1:]
    out = []
    for day, body in zip(blocks[::2], blocks[1::2]):
        date = pd.to_datetime(day, format="%A %B %d, %Y")
        clock = re.search(r"\b(\d{1,2}):(\d{2}) ([ap]m)\b", body)
        if clock:
            hour = int(clock[1]) % 12 + (12 if clock[3] == "pm" else 0)
            date += pd.Timedelta(hours=hour + 1, minutes=int(clock[2]))
        out.append(date)
    return out


def upcoming_releases(dates: dict[int, list[pd.Timestamp]], today: pd.Timestamp) -> pd.DataFrame:
    rows = []
    for rid, name in RELEASES.items():
        later = sorted(d for d in dates.get(rid, []) if d.normalize() >= today.normalize())
        for date in later[:3]:
            rows.append({"Date": date, "Release": name, "Days away": (date.normalize() - today.normalize()).days})
    if not rows:
        return pd.DataFrame(columns=["Date", "Release", "Days away"])
    return pd.DataFrame(rows).sort_values(["Date", "Release"]).reset_index(drop=True)
