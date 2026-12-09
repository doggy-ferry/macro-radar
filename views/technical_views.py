"""Single-ticker technical panel, official-weight S&P 500 treemap and the growth / inflation map."""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st

import analytics_extras as ax
import i18n
import macro_data as md
import market_pages as mp

PALETTE = ["#f0a13a", "#2987cf", "#35a85d", "#c15fd0", "#e5c34d", "#21d9a3"]


def _periods(text: str) -> list[int]:
    values = [int(x) for x in text.replace(" ", "").split(",") if x.isdigit() and 2 <= int(x) <= 400]
    return list(dict.fromkeys(values))[:5] or [20, 50, 200]


def technical_summary(frame: pd.DataFrame, ma_windows: list[int]) -> dict:
    """frame: daily OHLCV. Relative volume = last volume / prior 20-session average.
    The 200DMA slope is its change over the last 20 sessions, annualised (x 252/20)."""
    close = frame["Close"].dropna()
    volume = frame["Volume"].reindex(close.index) if "Volume" in frame else pd.Series(dtype=float)
    average200 = close.rolling(200, min_periods=200).mean()
    z = ax.zscore_vs_200(close)
    year = close[close.index > close.index[-1] - pd.DateOffset(weeks=52)]
    prior_volume = volume.iloc[-21:-1].mean() if len(volume) > 20 else np.nan
    has_slope = average200.notna().sum() > 20
    return {"price": float(close.iloc[-1]), "day": float((close.iloc[-1] / close.iloc[-2] - 1) * 100) if len(close) > 1 else np.nan,
            "high52": float(year.max()), "low52": float(year.min()),
            "rel_volume": float(volume.iloc[-1] / prior_volume) if prior_volume and np.isfinite(prior_volume) else np.nan,
            "averages": {w: float(close.rolling(w, min_periods=w).mean().iloc[-1]) for w in ma_windows},
            "distance200": float((close.iloc[-1] / average200.iloc[-1] - 1) * 100) if np.isfinite(average200.iloc[-1]) else np.nan,
            "z": float(z.iloc[-1]) if len(z) else np.nan,
            "slope200": float((average200.iloc[-1] / average200.iloc[-21] - 1) * 252 / 20 * 100) if has_slope else np.nan}


def render_single_ticker(ui, ticker: str, frame: pd.DataFrame) -> None:
    if frame.empty or "Close" not in frame or frame["Close"].dropna().size < 60:
        st.info("Not enough daily history for this symbol.")
        return
    first, second, third, fourth = st.columns([2, 1, 3, 2])
    ma_windows = _periods(first.text_input("MA periods", "20,50,200", key="tech_ma_periods"))
    slope_days = int(second.number_input("Slope window (d)", 1, 100, 5, key="tech_slope_days"))
    span = third.radio("Range", ["1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "10Y"], index=4, horizontal=True, key="tech_range")
    style = fourth.radio("Style", ["Line", "Candles"], horizontal=True, key="tech_style")
    options = fourth.columns(2)
    log_axis = options[0].checkbox("LOG", key="tech_log")
    bands = options[1].checkbox("BB 200×1.5", value=True, key="tech_bb")
    summary = technical_summary(frame, ma_windows)
    value = lambda v, pattern="${:,.2f}": "N/A" if not np.isfinite(v) else pattern.format(v)
    items = [("PRICE", value(summary["price"])), ("DAY", value(summary["day"], "{:+.2f}%")), ("52W HIGH", value(summary["high52"])),
             ("52W LOW", value(summary["low52"])), ("REL VOL", value(summary["rel_volume"], "{:.2f}×")),
             *[(f"{w} DMA", value(v)) for w, v in summary["averages"].items()],
             ("DIST vs 200", value(summary["distance200"], "{:+.2f}%")), ("Z-SCORE", value(summary["z"], "{:+.2f}")),
             ("200 DMA SLOPE (ann.)", value(summary["slope200"], "{:+.2f}%"))]
    for start in range(0, len(items), 6):
        for column, (label, text) in zip(st.columns(6), items[start:start + 6]):
            column.metric(label, text)
    close = frame["Close"].dropna()
    days = {"1M": 21, "3M": 63, "6M": 126, "1Y": 252, "3Y": 756, "5Y": 1260, "10Y": 2520}
    shown = close[close.index.year == close.index[-1].year] if span == "YTD" else close.tail(days[span])
    window = frame.reindex(shown.index)
    fig = go.Figure()
    if style == "Candles" and {"Open", "High", "Low"} <= set(frame.columns):
        fig.add_trace(go.Candlestick(x=window.index, open=window["Open"], high=window["High"], low=window["Low"], close=window["Close"], name=ticker))
        fig.update_layout(xaxis_rangeslider_visible=False)
    else:
        fig.add_trace(go.Scatter(x=shown.index, y=shown, name=ticker, line=dict(color="#e5e7eb", width=1.6)))
    for w, color in zip(ma_windows, PALETTE):
        fig.add_trace(go.Scatter(x=shown.index, y=close.rolling(w, min_periods=w).mean().reindex(shown.index), name=f"SMA {w}", line=dict(color=color, width=1.2)))
    if bands:
        middle, deviation = close.rolling(200, min_periods=200).mean(), close.rolling(200, min_periods=200).std(ddof=0)
        for sign, show in ((1.5, True), (-1.5, False)):
            fig.add_trace(go.Scatter(x=shown.index, y=(middle + sign * deviation).reindex(shown.index), name="BB 200×1.5", showlegend=show,
                                     line=dict(color="#4f86d9", width=1, dash="dot")))
    ui["base_layout"](fig, 460, "x unified")
    fig.update_yaxes(type="log" if log_axis else "linear")
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    st.caption("Prices are split-adjusted without dividend back-adjustment. 200DMA slope = 20-session change, annualised.")
    left, right = st.columns(2)
    with left:
        st.markdown(f"**SMA slope (% per day, {slope_days}-day window)**")
        fig = go.Figure()
        for w, color in zip(ma_windows, PALETTE):
            average = close.rolling(w, min_periods=w).mean()
            slope = (average - average.shift(slope_days)) / (slope_days * average.shift(slope_days)) * 100
            fig.add_trace(go.Scatter(x=shown.index, y=slope.reindex(shown.index), name=f"{w}-day", line=dict(color=color, width=1.2)))
        ui["base_layout"](fig, 300, "x unified")
        fig.add_hline(y=0, line_dash="dash", line_color="#718198")
        st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    with right:
        st.markdown("**Z-score vs 200 DMA**")
        z = ax.zscore_vs_200(close).reindex(shown.index)
        fig = go.Figure(go.Bar(x=z.index, y=z, marker_color=np.where(z >= 0, "#21d9a3", "#ff5874"), name="Z"))
        ui["base_layout"](fig, 300, "x unified")
        for level, color in ((1.5, "#21d9a3"), (-1.5, "#ff5874")):
            fig.add_hline(y=level, line_dash="dash", line_color=color)
        st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})


def render_weight_treemap(ui, data: dict) -> None:
    spx, closes = data["spx"], data["closes"]
    changes = mp.last_changes(closes[[s for s in spx.index if s in closes]])
    frame = spx.loc[changes.index].assign(change=changes, symbol=changes.index)
    frame = frame[frame["sector"] != "Not in S&P 500"]
    fig = px.treemap(frame, path=["sector", "symbol"], values="weight", color="change", range_color=[-3, 3],
                     color_continuous_scale=[(0, "#ff3b4e"), (0.5, "#3a4252"), (1, "#22c55e")], custom_data=["name", "change", "weight"])
    fig.update_traces(texttemplate="%{label}<br>%{customdata[1]:+.2f}%",
                      hovertemplate="<b>%{label}</b> %{customdata[0]}<br>%{customdata[1]:+.2f}% · weight %{customdata[2]:.2f}%<extra></extra>")
    ui["base_layout"](fig, 720)
    fig.update_layout(margin=dict(l=4, r=4, t=4, b=4), coloraxis_showscale=False)
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    st.caption(f"Tile area = official SPY weight ({data['spx_as_of']}); colour = 1D change as of {closes.index[-1]:%Y-%m-%d}. {len(frame)} names.")


def growth_inflation_path(frame: pd.DataFrame, months: int = 12) -> pd.DataFrame:
    """Our own definition (the reference site does not publish thresholds):
    growth = Chicago Fed NAI 3-month average (below 0 = below trend); inflation momentum = change in headline PCE
    year-over-year versus three months earlier (above 0 = re-accelerating)."""
    if "CFNAIMA3" not in frame or "PCEPI" not in frame:
        return pd.DataFrame()
    growth = md.transform(frame["CFNAIMA3"], "level")
    inflation = md.transform(frame["PCEPI"], "yoy")
    path = pd.DataFrame({"growth": growth, "inflation_momentum": inflation - inflation.shift(3)}).dropna().tail(months)
    names = {(True, True): "Overheating", (True, False): "Goldilocks", (False, True): "Stagflation", (False, False): "Slowdown / disinflation"}
    path["regime"] = [names[(g >= 0, i > 0)] for g, i in zip(path["growth"], path["inflation_momentum"])]
    return path


def render_regime_map(ui, frame: pd.DataFrame) -> None:
    path = growth_inflation_path(frame)
    if path.empty:
        st.info("Regime map unavailable: required FRED series missing.")
        return
    latest = path.iloc[-1]
    when, up, hot = path.index[-1].strftime("%b %Y"), latest["growth"] >= 0, latest["inflation_momentum"] > 0
    if i18n.is_zh():
        st.markdown(f"**当前（{when}）：{i18n.tr(latest['regime'])}** — 增长{'高于' if up else '低于'}趋势，通胀{'重新加速' if hot else '回落'}。")
    else:
        st.markdown(f"**Now ({when}): {latest['regime']}** — growth {'above' if up else 'below'} trend, "
                    f"inflation {'re-accelerating' if hot else 'cooling'}.")
    labels = [p.strftime("%b %y") for p in path.index]
    fig = go.Figure(go.Scatter(x=path["growth"], y=path["inflation_momentum"], mode="lines+markers+text", text=labels, textposition="top center",
                               textfont=dict(size=9), line=dict(color="#718198", width=1),
                               marker=dict(size=[7] * (len(path) - 1) + [14], color=["#2987cf"] * (len(path) - 1) + ["#f0a13a"])))
    ui["base_layout"](fig, 380)
    fig.add_vline(x=0, line_dash="dash", line_color="#718198")
    fig.add_hline(y=0, line_dash="dash", line_color="#718198")
    fig.update_xaxes(title="Growth: Chicago Fed NAI (3-mo)")
    fig.update_yaxes(title="PCE YoY change vs 3 months earlier (pp)")
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    st.caption("This quadrant rule is this dashboard's own, chosen to be transparent; it is not the reference site's unpublished method.")
