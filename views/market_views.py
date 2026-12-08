"""Streamlit views for the index dashboard and GICS rotation. `ui` supplies the app's shared styling helpers."""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import streamlit as st

import analytics_extras as ax
import gics_rotation as gr
import market_pages as mp

RANGES = {"1M": 21, "3M": 63, "6M": 126, "YTD": None, "1Y": 252, "3Y": 756, "5Y": 1260, "10Y": 2520, "MAX": 10 ** 6}
PALETTE = ["#f0a13a", "#2987cf", "#35a85d", "#ff5874", "#a4a9b0", "#c15fd0", "#e5c34d", "#21d9a3", "#718cff", "#ff8a5c", "#5ad1e6"]
QUADRANT_COLORS = {"LEADING": "#21d9a3", "WEAKENING": "#e5c34d", "LAGGING": "#ff5874", "IMPROVING": "#287bc1", "N/A": "#718198"}


def clip(series, label):
    if series.empty:
        return series
    if label == "YTD":
        return series[series.index.year == series.index[-1].year]
    return series.tail(RANGES[label])


def _line(ui, series: pd.Series, name: str, key: str, options: list[str], default: str, height: int = 320,
          allow_log: bool = False, suffix: str = "", reference: float | None = None) -> None:
    controls = st.columns([5, 1]) if allow_log else [st.container()]
    with controls[0]:
        label = st.radio(name, options, index=options.index(default), horizontal=True, key=key, label_visibility="collapsed")
    log_axis = allow_log and controls[1].checkbox("LOG", key=f"{key}_log")
    shown = clip(series.dropna(), label)
    if shown.empty:
        st.info(f"{name}: data unavailable.")
        return
    fig = go.Figure(go.Scatter(x=shown.index, y=shown, name=name, line=dict(color="#f0a13a", width=1.8),
                               hovertemplate="%{x|%Y-%m-%d}<br>%{y:,.2f}<extra></extra>"))
    ui["base_layout"](fig, height, "x unified")
    if reference is not None:
        fig.add_hline(y=reference, line_dash="dash", line_color="#718198")
    fig.update_yaxes(type="log" if log_axis else "linear", ticksuffix=suffix)
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})


def _table(ui, frame: pd.DataFrame, formats: dict, colored: list[str], **kwargs) -> None:
    style = frame.style.format(formats, na_rep="—")
    if colored:
        style = style.map(ui["color_return"], subset=colored)
    st.dataframe(style, use_container_width=True, hide_index=True, **kwargs)


def _movers(ui, closes, members, label: str) -> None:
    gainers, losers = mp.movers(closes, members)
    for column, title, table in zip(st.columns(2), (f"Top 10 gainers — {label}", f"Top 10 losers — {label}"), (gainers, losers)):
        with column:
            st.markdown(f"**{title}**")
            _table(ui, table, {"Price": "${:,.2f}", "% Chg": "{:+.2f}%"}, ["% Chg"], height=388)


def _rebased_chart(ui, frame: pd.DataFrame, key: str, default: str = "YTD") -> None:
    options = ["1M", "3M", "6M", "YTD", "1Y", "3Y"]
    label = st.radio(key, options, index=options.index(default), horizontal=True, key=key, label_visibility="collapsed")
    shown = clip(frame.dropna(how="all"), label)
    if shown.empty:
        return
    fig = go.Figure()
    for i, column in enumerate(shown.columns):
        s = shown[column].dropna()
        if len(s) < 2:
            continue
        fig.add_trace(go.Scatter(x=s.index, y=(s / s.iloc[0] - 1) * 100, name=column, line=dict(color=PALETTE[i % len(PALETTE)], width=1.4),
                                 hovertemplate=f"<b>{column}</b><br>%{{x|%Y-%m-%d}}<br>%{{y:+.1f}}%<extra></extra>"))
    ui["base_layout"](fig, 380, "x unified")
    fig.update_yaxes(ticksuffix="%", title="Cumulative price return")
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})


def render_index_dashboard(ui, data: dict) -> None:
    closes, spx, ndx = data["closes"], data["spx"], data["ndx"]
    etfs, index_long = data["etfs"], data["index_long"]
    spx_closes = closes[[s for s in spx.index if s in closes]]
    ndx_closes = closes[[s for s in ndx.index if s in closes]]
    as_of = closes.index[-1]
    cards = st.columns(4)
    for column, label, block in ((cards[0], "SPX ADV / DEC / UNCH", spx_closes), (cards[1], "NDX ADV / DEC / UNCH", ndx_closes)):
        ad = mp.advance_decline(mp.last_changes(block))
        column.metric(label, f"{ad['adv']} / {ad['dec']} / {ad['unch']}", f"RATIO {ad['ratio']:.2f}" if np.isfinite(ad["ratio"]) else None,
                      delta_color="off", delta_arrow="off")
    spx_above, ndx_above = ax.pct_above_history(spx_closes), ax.pct_above_history(ndx_closes)
    for column, label, series in ((cards[2], "SPX % ABOVE 200DMA", spx_above), (cards[3], "NDX % ABOVE 200DMA", ndx_above)):
        column.metric(label, f"{series.iloc[-1]:.1f}%" if len(series) else "N/A")
    st.caption(f"Prices as of {as_of:%Y-%m-%d} · official State Street weights: SPY {data['spx_as_of']} ({spx_closes.shape[1]} names), "
               f"QNDX {data['ndx_as_of']} ({ndx_closes.shape[1]} names) · current membership applied to history.")

    ui["section_header"]("S&P 500", "Price & Participation", "SPY price and the share of members above their 200-day average.")
    left, right = st.columns(2, gap="medium")
    with left:
        _line(ui, index_long["SPY"], "SPY price", "idx_spy", ["1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "10Y"], "1Y", allow_log=True)
    with right:
        _line(ui, spx_above, "% of S&P 500 above 200DMA", "idx_spx_above", ["1M", "3M", "6M", "YTD", "1Y", "MAX"], "6M", suffix="%", reference=50)
    _movers(ui, spx_closes, spx, "SPX")

    ui["section_header"]("SECTORS", "Performance · Weight · Contribution (1D)",
                         "Weights are aggregated from SPY holdings; contribution = sum of member weight x 1D return; 1D, week-to-date, month-to-date, 3-month and year-to-date returns use the sector ETFs.")
    performance = mp.sector_performance(spx_closes, spx, etfs, index_long["SPY"])
    horizons = list(mp.HORIZONS)
    _table(ui, performance, {"Weight %": "{:.2f}", "Contrib 1D": "{:+.3f}", **{h: "{:+.2f}%" for h in horizons}}, ["Contrib 1D", *horizons], height=500)
    st.markdown("**Sector cumulative price return**")
    _rebased_chart(ui, etfs, "idx_sector_returns")
    left, right = st.columns(2, gap="medium")
    with left:
        st.markdown("**Market breadth by sector (% above SMA)**")
        sector_map = spx["sector"].to_dict()
        breadth = ax.breadth_by_sector(spx_closes, sector_map)
        # A holding not yet in the classification file still counts in "All members" but gets no sector row.
        breadth = breadth[breadth["Sector"] != "Not in S&P 500"]
        percent = [c for c in breadth.columns if c.endswith("(%)")]
        st.dataframe(breadth.style.format({c: "{:.1f}" for c in percent}, na_rep="—").map(lambda v: ui["color_return"](v - 50), subset=percent),
                     use_container_width=True, hide_index=True, height=460)
    with right:
        st.markdown("**Moving-average slopes — member average of each 200DMA change over N sessions**")
        slopes = mp.ma_slopes(spx_closes, spx)
        windows = [c for c in slopes.columns if c != "Sector"]
        _table(ui, slopes, {c: "{:+.2f}%" for c in windows}, windows, height=425)

    ui["section_header"]("NASDAQ 100", "Price, Participation & Leadership", "QQQ price, breadth and the ten largest holdings by official fund weight (QNDX).")
    left, right = st.columns(2, gap="medium")
    with left:
        _line(ui, index_long["QQQ"], "QQQ price", "idx_qqq", ["1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y", "10Y"], "1Y", allow_log=True)
    with right:
        _line(ui, ndx_above, "% of Nasdaq 100 above 200DMA", "idx_ndx_above", ["1M", "3M", "6M", "YTD", "1Y", "MAX"], "6M", suffix="%", reference=50)
    top = ndx.sort_values("weight", ascending=False).head(10)
    changes = mp.last_changes(ndx_closes)
    holdings = pd.DataFrame({"Ticker": top.index, "Name": top["name"], "Sector": top["sector"], "Weight %": top["weight"],
                             "1D %": changes.reindex(top.index).to_numpy()})
    holdings["Contrib 1D"] = holdings["Weight %"] * holdings["1D %"] / 100
    st.markdown("**Top 10 holdings**")
    _table(ui, holdings, {"Weight %": "{:.2f}", "1D %": "{:+.2f}%", "Contrib 1D": "{:+.3f}"}, ["1D %", "Contrib 1D"], height=388)
    st.markdown("**Top 10 holdings — price return**")
    _rebased_chart(ui, closes[[s for s in top.index if s in closes]], "idx_top10_returns")
    _movers(ui, ndx_closes, ndx, "NDX")

    ui["section_header"]("VALUATION", "Nasdaq-100 Trailing P/E", "Monthly series and valuation table published by worldperatio.com (P/E of the QQQ ETF).")
    if data["pe_series"].empty:
        st.warning("Nasdaq-100 P/E source unavailable in this refresh.")
    else:
        pe_ranges = {"1Y": 1, "3Y": 3, "5Y": 5, "10Y": 10, "20Y": 20, "MAX": 100}
        span = st.radio("P/E range", list(pe_ranges), index=2, horizontal=True, key="idx_pe_range", label_visibility="collapsed")
        series = data["pe_series"]
        series = series[series.index >= series.index[-1] - pd.DateOffset(years=pe_ranges[span])]
        fig = go.Figure(go.Scatter(x=series.index, y=series, line=dict(color="#f0a13a", width=1.8), hovertemplate="%{x|%b %Y}<br>P/E %{y:.2f}<extra></extra>"))
        ui["base_layout"](fig, 320, "x unified")
        st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
        stats = data["pe_table"]
        if not stats.empty:
            numeric = ["Avg P/E", "Std dev", "-2σ", "-1σ", "+1σ", "+2σ"]
            _table(ui, stats, {**{c: "{:.2f}" for c in numeric}, "Deviation (σ)": "{:+.2f}"}, [], height=388)
            st.caption(f"Latest P/E {data['pe_series'].iloc[-1]:.2f} ({data['pe_series'].index[-1]:%b %Y}). Windows, bands and labels are the source's own.")


def render_gics_rotation(ui, data: dict) -> None:
    closes, spx = data["closes"], data["spx"]
    controls = st.columns([1.4, 1.2, 1.4, 0.8, 1.1])
    level = controls[0].radio("Level", list(gr.LEVELS), horizontal=True, key="gics_level", help="L1 sector → L4 sub-industry")
    weighting = controls[1].radio("Weighting", ["Cap", "Equal"], horizontal=True, key="gics_weight")
    lookback = controls[2].radio("Lookback", list(gr.WINDOWS), index=1, horizontal=True, key="gics_lookback")
    min_names = int(controls[3].number_input("Min names", 1, 20, 3, key="gics_min"))
    path_mode = controls[4].radio("Path", ["Arrows", "Tails"], horizontal=True, key="gics_path")
    result = gr.rotation(closes, spx, level, weighting == "Cap", min_names)
    table = result["table"]
    if table.empty:
        st.warning("No group has enough members with price history for these settings.")
        return
    st.caption(f"As of {closes.index[-1]:%Y-%m-%d} · {result['names_used']}/{len(spx)} names · {len(table)} {gr.LEVELS[level].lower()} groups · "
               f"{weighting.lower()}-weighted · official SPY weights as of {data['spx_as_of']}.")
    weeks = {"1M": 4, "3M": 13, "6M": 26, "12M": 52}[lookback]
    window = gr.WINDOWS[lookback]
    movers_first = sorted(table["Group"], key=lambda g: -abs(table.set_index("Group").at[g, f"RS {lookback}"]))
    labelled = set(movers_first[:12])
    chosen = st.multiselect("Trace groups in bold", list(table["Group"]), key=f"gics_trace_{level}")
    left, right = st.columns(2, gap="medium")
    with left:
        st.markdown("**Relative rotation graph (weekly 10w / 4w)**")
        fig = go.Figure()
        points = []
        for group in table["Group"]:
            trail = result["trails"][group].tail(weeks + 1)
            if len(trail) < 2:
                continue
            color = QUADRANT_COLORS[gr.quadrant(*trail.iloc[-1])]
            path = trail if path_mode == "Tails" or group in chosen else trail.iloc[[0, -1]]
            points.append(path)
            fig.add_trace(go.Scatter(x=path["rs_ratio"], y=path["rs_momentum"], mode="lines", showlegend=False, hoverinfo="skip",
                                     line=dict(color=color, width=3 if group in chosen else 1), opacity=1 if group in chosen else 0.55))
            show_text = group in labelled or group in chosen
            fig.add_trace(go.Scatter(x=[trail["rs_ratio"].iloc[-1]], y=[trail["rs_momentum"].iloc[-1]], mode="markers+text" if show_text else "markers",
                                     text=[group[:22]], textposition="middle right", textfont=dict(size=9, color=color), showlegend=False,
                                     marker=dict(color=color, size=9),
                                     hovertemplate=f"<b>{group}</b><br>RS-Ratio %{{x:.2f}}<br>RS-Momentum %{{y:.2f}}<extra></extra>"))
        ui["base_layout"](fig, 520)
        fig.add_vline(x=100, line_dash="dash", line_color="#71829a", line_width=1)
        fig.add_hline(y=100, line_dash="dash", line_color="#71829a", line_width=1)
        for x, y, text, anchor in ((.02, .98, "IMPROVING", "left"), (.98, .98, "LEADING", "right"), (.02, .02, "LAGGING", "left"), (.98, .02, "WEAKENING", "right")):
            fig.add_annotation(xref="paper", yref="paper", x=x, y=y, text=f"<b>{text}</b>", showarrow=False, xanchor=anchor,
                               font=dict(color=QUADRANT_COLORS[text], size=10))
        fig.update_xaxes(title="RS-Ratio")
        fig.update_yaxes(title="RS-Momentum")
        st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    with right:
        st.markdown("**Relative strength vs the same universe (rebased 100)**")
        names = chosen or list(table["Group"].head(3)) + list(table["Group"].tail(3))
        fig = go.Figure()
        for i, group in enumerate(dict.fromkeys(names)):
            s = result["strength"][group].tail(window + 1)
            fig.add_trace(go.Scatter(x=s.index, y=s / s.iloc[0] * 100, name=group[:28], line=dict(color=PALETTE[i % len(PALETTE)], width=1.6),
                                     hovertemplate=f"<b>{group}</b><br>%{{x|%Y-%m-%d}}<br>%{{y:.1f}}<extra></extra>"))
        ui["base_layout"](fig, 520, "x unified")
        fig.add_hline(y=100, line_dash="dash", line_color="#71829a")
        st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})

    indexed = table.set_index("Group")
    for title, groups in (("Strongest", list(table["Group"].head(3))), ("Weakest", list(table["Group"].tail(3))[::-1])):
        st.markdown(f"**{title} ({lookback})**")
        for column, group in zip(st.columns(3), groups):
            row, symbols = indexed.loc[group], result["members"][group]
            filled = closes[symbols].ffill(limit=2)
            moves = ((filled.iloc[-1] / filled.iloc[-1 - window] - 1) * 100).dropna().sort_values(ascending=False) if len(filled) > window else pd.Series(dtype=float)
            top_name = spx.loc[symbols, "weight"].idxmax()
            top_share = spx.at[top_name, "weight"] / spx.loc[symbols, "weight"].sum() * 100
            column.metric(group[:30], f"RS {row[f'RS {lookback}']:+.1f}%", f"{row['Quadrant']} · {len(symbols)} names", delta_color="off", delta_arrow="off")
            column.caption(f"{(moves > 0).mean() * 100:.0f}% up ({lookback}) · top {top_name} {top_share:.0f}%")
            column.dataframe(pd.DataFrame({"Ticker": moves.index, "Return %": moves.to_numpy()}).style.format({"Return %": "{:+.1f}"}).map(
                ui["color_return"], subset=["Return %"]), use_container_width=True, hide_index=True, height=213)
    st.markdown("**RS ranking** — click a header to sort")
    rs_cols = [f"RS {w}" for w in gr.WINDOWS]
    _table(ui, table, {**{c: "{:+.1f}%" for c in rs_cols}, "Breadth 3M (%)": "{:.0f}"}, rs_cols, height=min(600, 38 + 35 * len(table)))
    st.caption("Working GICS table (not GICS Direct); current membership over the whole window.")
