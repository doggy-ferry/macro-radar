"""Estimated ETF net-flow map with a single-fund flow chart, and the commodity futures board."""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st
from plotly.subplots import make_subplots

import etf_analytics as ea
import market_pages as mp

COMMODITIES = {"GC=F": ("Gold", "$/oz"), "SI=F": ("Silver", "$/oz"), "PL=F": ("Platinum", "$/oz"), "PA=F": ("Palladium", "$/oz"),
               "CL=F": ("WTI crude", "$/bbl"), "BZ=F": ("Brent crude", "$/bbl"), "HG=F": ("Copper", "$/lb"),
               "NG=F": ("Natural gas", "$/MMBtu"), "URA": ("Uranium (URA ETF proxy)", "$/share"), "DX-Y.NYB": ("US Dollar Index", "index")}


def render_commodities(ui, closes: pd.DataFrame) -> None:
    names = [s for s in COMMODITIES if s in closes and closes[s].notna().sum() > 1]
    if not names:
        st.info("Futures quotes are unavailable right now.")
        return
    rows = []
    for symbol in names:
        series = closes[symbol].dropna()
        row = {"Market": COMMODITIES[symbol][0], "Symbol": symbol, "Unit": COMMODITIES[symbol][1], "Last": series.iloc[-1],
               "Date": series.index[-1].strftime("%Y-%m-%d")}
        for label in mp.HORIZONS:
            row[label] = mp.horizon_return(series, label)
        rows.append(row)
    table = pd.DataFrame(rows)
    st.dataframe(table.style.format({"Last": "{:,.2f}", **{h: "{:+.2f}%" for h in mp.HORIZONS}}, na_rep="—")
                 .map(ui["color_return"], subset=list(mp.HORIZONS)), hide_index=True, use_container_width=True)
    first, second = st.columns([2, 3])
    symbol = first.selectbox("Chart", names, format_func=lambda s: COMMODITIES[s][0], key="commodity_chart")
    span = second.radio("Range", ["3M", "6M", "1Y", "2Y"], index=2, horizontal=True, key="commodity_range")
    series = closes[symbol].dropna().tail({"3M": 63, "6M": 126, "1Y": 252, "2Y": 504}[span])
    fig = go.Figure(go.Scatter(x=series.index, y=series, name=COMMODITIES[symbol][0], line=dict(color="#f0a13a", width=1.6)))
    ui["base_layout"](fig, 340, "x unified")
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    st.caption("Free Yahoo Finance quotes: front-month futures, not spot prices, so levels differ from a spot feed and returns include "
               "contract rolls. Uranium has no free quote and uses the URA miners ETF.")


def render_flow_map(ui, load) -> None:
    summary, failed = load["flow_summary"]()
    if summary.empty:
        st.warning("Issuer share histories are unavailable right now.")
        return
    first, second = st.columns([2, 3])
    window = first.radio("Window", list(ea.FLOW_WINDOWS), index=1, horizontal=True, key="flow_window")
    basis = second.radio("Colour", ["% of fund assets", "$ millions"], horizontal=True, key="flow_basis")
    column = f"pct_{window}" if basis.startswith("%") else f"flow_{window}"
    frame = summary.dropna(subset=[f"flow_{window}", f"pct_{window}"]).reset_index()
    # Colour limits follow the bulk of the funds so one outlier does not grey out everything else.
    limit = float(np.nanquantile(frame[column].abs(), 0.9)) or 1.0
    fig = px.treemap(frame, path=["category", "ticker"], values="aum", color=column, range_color=[-limit, limit],
                     color_continuous_scale=[(0, "#ff3b4e"), (0.5, "#3a4252"), (1, "#22c55e")],
                     custom_data=[f"flow_{window}", f"pct_{window}", "aum"])
    fig.update_traces(texttemplate="%{label}<br>%{customdata[0]:+,.0f}M",
                      hovertemplate="<b>%{label}</b><br>Net flow %{customdata[0]:+,.0f}M (%{customdata[1]:+.2f}% of assets)"
                                    "<br>Assets %{customdata[2]:,.0f}M<extra></extra>")
    ui["base_layout"](fig, 620)
    fig.update_layout(margin=dict(l=4, r=4, t=4, b=4), coloraxis_showscale=False)
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    note = f" Unavailable: {', '.join(failed)}." if failed else ""
    st.caption(f"Estimate = change in shares outstanding × prior-day NAV, summed over {window}, from State Street's daily fund history "
               f"through {summary['as_of'].max():%Y-%m-%d}. Tile area = fund assets. {len(frame)} SPDR funds only — other issuers are "
               f"not covered, and this is not the reference site's unpublished estimate.{note}")

    st.markdown("**Estimated daily net flow — single fund**")
    one, two, three = st.columns([2, 2, 3])
    ticker = one.selectbox("ETF", sorted(summary.index), index=sorted(summary.index).index("SPY") if "SPY" in summary.index else 0,
                           key="flow_ticker")
    style = two.radio("Price", ["Line", "Candles"], horizontal=True, key="flow_style")
    span = three.radio("Period", ["3M", "6M", "1Y", "2Y"], horizontal=True, key="flow_span")
    history = load["history"](ticker)
    days = {"3M": 63, "6M": 126, "1Y": 252, "2Y": 504}[span]
    flows = ea.daily_flows(history).tail(days) / 1e6
    if flows.empty:
        st.info("Not enough history for this fund.")
        return
    prices = load["ohlcv"](ticker)
    prices = prices.reindex(columns=["Open", "High", "Low", "Close"]) if not prices.empty else prices
    fig = make_subplots(rows=2, cols=1, shared_xaxes=True, row_heights=[0.62, 0.38], vertical_spacing=0.04)
    if not prices.empty and prices["Close"].notna().any():
        shown = prices[prices.index >= flows.index[0]]
        if style == "Candles":
            fig.add_trace(go.Candlestick(x=shown.index, open=shown["Open"], high=shown["High"], low=shown["Low"], close=shown["Close"],
                                         name=ticker), row=1, col=1)
        else:
            fig.add_trace(go.Scatter(x=shown.index, y=shown["Close"], name=ticker, line=dict(color="#e5e7eb", width=1.5)), row=1, col=1)
        for window_days, color in ((20, "#f0a13a"), (50, "#2987cf")):
            average = prices["Close"].rolling(window_days).mean().reindex(shown.index)
            fig.add_trace(go.Scatter(x=shown.index, y=average, name=f"SMA {window_days}", line=dict(color=color, width=1)), row=1, col=1)
    fig.add_trace(go.Bar(x=flows.index, y=flows, name="Net flow $M", marker_color=np.where(flows >= 0, "#21d9a3", "#ff5874")), row=2, col=1)
    ui["base_layout"](fig, 520, "x unified")
    fig.update_layout(xaxis_rangeslider_visible=False)
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    st.caption(f"{span} cumulative estimated net flow: {flows.sum():+,.0f}M.")
