"""Calculations behind the index dashboard: holdings weights, movers, sector tables, slopes and NDX P/E."""
from __future__ import annotations

import re
import zipfile
from html import unescape
from io import BytesIO
from xml.etree import ElementTree as ET

import numpy as np
import pandas as pd


SSGA_URL = "https://www.ssga.com/us/en/intermediary/library-content/products/fund-data/etfs/us/holdings-daily-us-en-{ticker}.xlsx"
PE_URL = "https://worldperatio.com/index/nasdaq-100/"
SECTOR_ETFS = {"Information Technology": "XLK", "Financials": "XLF", "Health Care": "XLV", "Consumer Discretionary": "XLY",
               "Communication Services": "XLC", "Industrials": "XLI", "Consumer Staples": "XLP", "Energy": "XLE",
               "Utilities": "XLU", "Real Estate": "XLRE", "Materials": "XLB"}
SLOPE_WINDOWS = (5, 20, 50, 100, 200)
_NS = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"


def xlsx_rows(payload: bytes) -> list[list]:
    """Cells of the first worksheet, row by row (enough for State Street's flat workbooks; no openpyxl needed)."""
    book = zipfile.ZipFile(BytesIO(payload))
    shared = ([''.join(t.text or '' for t in item.iter(_NS + 't')) for item in ET.fromstring(book.read('xl/sharedStrings.xml'))]
              if 'xl/sharedStrings.xml' in book.namelist() else [])
    rows = []
    for row in ET.fromstring(book.read('xl/worksheets/sheet1.xml')).iter(_NS + 'row'):
        values = []
        for cell in row.findall(_NS + 'c'):
            node = cell.find(_NS + 'v')
            text = None if node is None else node.text
            if cell.get('t') == 's' and text is not None:
                text = shared[int(text)]
            elif cell.get('t') == 'inlineStr':
                text = ''.join(t.text or '' for t in cell.iter(_NS + 't'))
            values.append(text)
        rows.append(values)
    return rows


def parse_holdings(payload: bytes) -> tuple[pd.DataFrame, str]:
    """State Street daily holdings workbook -> (frame indexed by symbol with name and weight %, as-of text)."""
    rows = xlsx_rows(payload)
    as_of = next((r[1] for r in rows if r and r[0] == 'Holdings:' and len(r) > 1), '')
    header = next(i for i, r in enumerate(rows) if r[:2] == ['Name', 'Ticker'])
    column = {name: i for i, name in enumerate(rows[header])}
    records = []
    for r in rows[header + 1:]:
        if len(r) <= column['Weight'] or not r[column['Ticker']] or r[column['Ticker']] == '-':
            continue
        weight = pd.to_numeric(r[column['Weight']], errors='coerce')
        symbol = r[column['Ticker']].strip().replace('.', '-')
        # Cash and futures lines carry non-equity tickers.
        if np.isfinite(weight) and re.fullmatch(r'[A-Z]{1,5}(-[A-Z])?', symbol):
            records.append({'symbol': symbol, 'name': r[column['Name']].title(), 'weight': float(weight)})
    frame = pd.DataFrame(records).drop_duplicates('symbol').set_index('symbol')
    return frame, str(as_of).replace('As of ', '')


def last_changes(closes: pd.DataFrame) -> pd.Series:
    """One-session percent change per symbol; symbols without a print on the last session are excluded."""
    if len(closes) < 2:
        return pd.Series(dtype=float)
    previous = closes.iloc[:-1].ffill(limit=2).iloc[-1]
    return ((closes.iloc[-1] / previous - 1) * 100).dropna()


def advance_decline(changes: pd.Series) -> dict:
    adv, dec = int((changes > 0).sum()), int((changes < 0).sum())
    return {'adv': adv, 'dec': dec, 'unch': int((changes == 0).sum()), 'ratio': adv / dec if dec else np.nan}


def movers(closes: pd.DataFrame, members: pd.DataFrame, top: int = 10) -> tuple[pd.DataFrame, pd.DataFrame]:
    changes = last_changes(closes.reindex(columns=[s for s in members.index if s in closes]))
    table = pd.DataFrame({'Ticker': changes.index, 'Name': members.reindex(changes.index)['name'].to_numpy(),
                          'Sector': members.reindex(changes.index)['sector'].to_numpy(),
                          'Sub-sector': members.reindex(changes.index)['sub_industry'].to_numpy(),
                          'Price': closes.iloc[-1].reindex(changes.index).to_numpy(), '% Chg': changes.to_numpy()})
    ordered = table.sort_values('% Chg', ascending=False)
    return ordered.head(top).reset_index(drop=True), ordered.tail(top).iloc[::-1].reset_index(drop=True)


HORIZONS = ('1D', 'WTD', 'MTD', '3M', 'YTD')


def horizon_return(series: pd.Series, label: str) -> float:
    """1D, period-to-date, or 3 calendar months; the base is the last close before the period began."""
    s = series.dropna()
    if len(s) < 2:
        return np.nan
    if label == '1D':
        return float((s.iloc[-1] / s.iloc[-2] - 1) * 100)
    if label == '3M':
        base = s[s.index <= s.index[-1] - pd.DateOffset(months=3)]
        return float((s.iloc[-1] / base.iloc[-1] - 1) * 100) if len(base) else np.nan
    frequency = {'WTD': 'W-FRI', 'MTD': 'M', 'YTD': 'Y'}[label]
    periods = s.index.to_period(frequency)
    base = s[periods < periods[-1]]
    return float((s.iloc[-1] / base.iloc[-1] - 1) * 100) if len(base) else np.nan


def sector_performance(closes: pd.DataFrame, members: pd.DataFrame, etf_closes: pd.DataFrame,
                       index_series: pd.Series) -> pd.DataFrame:
    """Official-weight sector table. Contribution = sum(weight x 1D return) of members, in index points of %."""
    changes = last_changes(closes.reindex(columns=[s for s in members.index if s in closes]))
    weights = members['weight']
    index_row = {'Sector': 'S&P 500', 'ETF': '—', 'Weight %': float(weights.sum()),
                 'Contrib 1D': horizon_return(index_series, '1D')}
    index_row.update({h: horizon_return(index_series, h) for h in HORIZONS})
    rows = []
    for sector, etf in SECTOR_ETFS.items():
        symbols = members.index[members['sector'] == sector]
        used = changes.reindex(symbols).dropna()
        series = etf_closes[etf] if etf in etf_closes else pd.Series(dtype=float)
        row = {'Sector': sector, 'ETF': etf, 'Weight %': float(weights.reindex(symbols).sum()),
               'Contrib 1D': float((weights.reindex(used.index) * used).sum() / 100) if len(used) else np.nan}
        row.update({h: horizon_return(series, h) for h in HORIZONS})
        rows.append(row)
    table = pd.DataFrame(rows).sort_values('Weight %', ascending=False)
    residual = index_row['Contrib 1D'] - table['Contrib 1D'].sum()
    other = {'Sector': 'Other / residual', 'ETF': '—', 'Weight %': max(0.0, 100 - float(table['Weight %'].sum())), 'Contrib 1D': residual}
    return pd.concat([pd.DataFrame([index_row]), table, pd.DataFrame([other])], ignore_index=True)


def ma_slopes(closes: pd.DataFrame, members: pd.DataFrame, ma_window: int = 200,
              windows: tuple[int, ...] = SLOPE_WINDOWS) -> pd.DataFrame:
    """Per sector, the simple average of each member's 200-day SMA percent change over 5/20/50/100/200 sessions."""
    symbols = [s for s in members.index if s in closes]
    average = closes[symbols].ffill(limit=2).rolling(ma_window, min_periods=ma_window).mean()
    changes = {window: (average.iloc[-1] / average.iloc[-1 - window] - 1) * 100 if len(average) > window
               else pd.Series(np.nan, index=symbols) for window in windows}
    rows = []
    for sector in sorted(SECTOR_ETFS):
        block = [s for s in symbols if members.at[s, 'sector'] == sector]
        if block:
            rows.append({'Sector': sector, **{f'{window}D': float(changes[window].reindex(block).mean()) for window in windows}})
    return pd.DataFrame(rows)


def parse_pe_series(html: str) -> pd.Series:
    """Monthly Nasdaq-100 trailing P/E embedded in the public page (Highcharts months are zero-based)."""
    start = re.search(r'detailPE_data\s*=\s*\[', html)
    if not start:
        raise ValueError('P/E series not found in page')
    # The array literal contains no semicolons, so the statement ends at the first one.
    block = html[start.end():html.find(';', start.end())]
    points = re.findall(r'Date\.UTC\((\d+),\s*(\d+),\s*(\d+)\),\s*([\d.]+)', block)
    if not points:
        raise ValueError('P/E series is empty')
    index = pd.to_datetime([f'{y}-{int(m) + 1:02d}-{int(d):02d}' for y, m, d, _ in points])
    series = pd.Series([float(p[3]) for p in points], index=index).sort_index()
    return series[~series.index.duplicated(keep='last')]


def parse_pe_table(html: str) -> pd.DataFrame:
    """The source page's own valuation table (mean, sigma bands, current deviation per trailing window)."""
    for table in re.findall(r'<table.*?</table>', html, re.S):
        rows = []
        for row in re.findall(r'<tr.*?</tr>', table, re.S):
            cells = [unescape(re.sub(r'<[^>]+>', '', c)).strip() for c in re.findall(r'<t[dh][^>]*>(.*?)</t[dh]>', row, re.S)]
            if len(cells) >= 6 and cells[0].startswith('Last '):
                numbers = [float(x) for x in re.findall(r'-?\d+(?:\.\d+)?', cells[3])]
                if len(numbers) != 4:
                    continue
                rows.append({'Period': cells[0], 'Avg P/E': float(cells[1]), 'Std dev': float(cells[2]), '-2σ': numbers[0],
                             '-1σ': numbers[1], '+1σ': numbers[2], '+2σ': numbers[3],
                             'Deviation (σ)': float(re.findall(r'-?\d+(?:\.\d+)?', cells[-2])[0]), 'Valuation': cells[-1]})
        if rows:
            return pd.DataFrame(rows)
    return pd.DataFrame()
