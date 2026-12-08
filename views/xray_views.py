"""ETF X-Ray and portfolio X-Ray. The reference site's versions never rendered, so layout and metrics are our own."""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.express as px
import plotly.graph_objects as go
import streamlit as st

import etf_analytics as ea

PERIODS = ["1Y", "3Y", "5Y", "MAX"]


def _clean(text: str) -> str:
    return "".join(c for c in text.upper().strip().replace(".", "-") if c.isalnum() or c == "-")[:10]


def _window(prices: pd.DataFrame, period: str) -> pd.DataFrame:
    if period == "MAX" or prices.empty:
        return prices
    return prices[prices.index >= prices.index[-1] - pd.DateOffset(years=int(period[:-1]))]


def _performance(ui, fund: pd.Series, benchmark: pd.Series, name: str, benchmark_name: str) -> None:
    stats = ea.performance_stats(fund, benchmark)
    if not stats:
        st.info("Not enough overlapping price history.")
        return
    joined = pd.concat([fund, benchmark], axis=1, keys=[name, benchmark_name if benchmark_name != name else f"{benchmark_name} "]).dropna()
    st.caption(f"{joined.index[0]:%Y-%m-%d} to {joined.index[-1]:%Y-%m-%d}, dividend-adjusted.")
    table = pd.DataFrame({name: stats["Fund"], benchmark_name if benchmark_name != name else f"{benchmark_name} ": stats["Benchmark"]})
    left, right = st.columns([3, 2])
    left.dataframe(table.style.format("{:,.2f}", na_rep="—"), use_container_width=True)
    right.dataframe(pd.DataFrame({"vs benchmark": stats["relative"]}).style.format("{:,.2f}", na_rep="—"), use_container_width=True)
    for title, data in (("Growth of 100", joined / joined.iloc[0] * 100), ("Drawdown %", (joined / joined.cummax() - 1) * 100)):
        st.markdown(f"**{title}**")
        fig = go.Figure()
        for column, color in zip(data.columns, ("#f0a13a", "#2987cf")):
            fig.add_trace(go.Scatter(x=data.index, y=data[column], name=column, line=dict(color=color, width=1.4)))
        ui["base_layout"](fig, 300, "x unified")
        st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})


def _sector_chart(ui, columns: dict[str, pd.Series]) -> None:
    table = pd.DataFrame(columns).fillna(0.0)
    table = table.sort_values(table.columns[0])
    fig = go.Figure([go.Bar(y=table.index, x=table[c], name=c, orientation="h", marker_color=color)
                     for c, color in zip(table.columns, ("#f0a13a", "#2987cf"))])
    ui["base_layout"](fig, 90 + 34 * len(table))
    fig.update_layout(barmode="group")
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})


def render_etf_xray(ui, load) -> None:
    first, second, third = st.columns([1, 1, 3])
    st.session_state.setdefault("xray_etf", "XLK")
    ticker = _clean(first.text_input("ETF", key="xray_etf"))
    benchmark = _clean(second.text_input("Benchmark", "SPY", key="xray_benchmark"))
    period = third.radio("History", PERIODS, index=1, horizontal=True, key="xray_period")
    if not ticker or not benchmark:
        return
    fund, bench = load["fund_holdings"](ticker), load["fund_holdings"](benchmark)
    sectors = load["sectors"]()
    if fund["weights"].empty:
        st.info(f"No holdings available for {ticker}; showing price comparison only.")
    else:
        weights = fund["weights"]
        facts = ea.concentration(weights)
        cards = [("Holdings listed", f"{facts['holdings']}"), ("Top 10 weight", f"{facts['top10']:.1f}%"),
                 ("Largest position", f"{facts['largest']:.1f}%"), ("Effective N", f"{facts['effective_n']:.1f}")]
        if not bench["weights"].empty:
            shared = ea.overlap(weights, bench["weights"])
            cards += [(f"Overlap with {benchmark}", f"{shared:.1f}%"), ("Weight not shared", f"{max(0.0, weights.sum() - shared):.1f}%")]
        for column, (label, text) in zip(st.columns(len(cards)), cards):
            column.metric(label, text)
        st.caption(f"{ticker}: {fund['source']}." + (f" {benchmark}: {bench['source']}." if bench["source"] else ""))
        st.markdown("**Largest holdings**")
        top = pd.DataFrame({"Weight %": weights.nlargest(15)})
        if not bench["weights"].empty:
            top[f"{benchmark} %"] = bench["weights"].reindex(top.index).fillna(0.0)
            top["Active %"] = top["Weight %"] - top[f"{benchmark} %"]
        top.insert(0, "Name", fund["names"].reindex(top.index))
        st.dataframe(top.style.format({c: "{:,.2f}" for c in top.columns if c != "Name"}), use_container_width=True)
        if weights.sum() >= 80:
            st.markdown("**GICS sector mix**")
            columns = {ticker: ea.sector_weights(weights, sectors)}
            if benchmark != ticker and bench["weights"].sum() >= 80:
                columns[benchmark] = ea.sector_weights(bench["weights"], sectors)
            _sector_chart(ui, columns)
        else:
            st.caption(f"Only {weights.sum():.0f}% of the fund is listed, so the sector mix is not shown.")
    prices = _window(load["prices"](tuple(dict.fromkeys((ticker, benchmark)))), period)
    if ticker not in prices or benchmark not in prices:
        st.warning("Price history is unavailable for the fund or the benchmark.")
        return
    _performance(ui, prices[ticker], prices[benchmark], ticker, benchmark)


def render_portfolio_xray(ui, load) -> None:
    st.caption("One position per line: ticker and amount (for example “XLK 40”). Choose what the amounts mean.")
    first, second = st.columns([3, 2])
    st.session_state.setdefault("portfolio_text", "SPY 50\nXLK 20\nAAPL 15\nGLD 15")
    text = first.text_area("Positions", key="portfolio_text", height=170)
    mode = second.radio("Amounts are", ["Weights", "Shares", "Dollar values"], horizontal=True, key="portfolio_mode")
    period = second.radio("History", PERIODS, index=1, horizontal=True, key="portfolio_period")
    expand = second.checkbox("Look through ETFs into their holdings", value=True, key="portfolio_expand")
    positions = ea.parse_positions(text)
    if positions.empty:
        st.info("Enter at least one position.")
        return
    if len(positions) > 40:
        st.warning("Only the first 40 positions are analysed.")
        positions = positions.head(40)
    tickers = tuple(positions["ticker"])
    prices = load["prices"](tuple(dict.fromkeys(tickers + ("SPY",))))
    amounts = positions.set_index("ticker")["amount"]
    missing = [t for t in tickers if t not in prices or prices[t].dropna().empty]
    amounts = amounts.drop(missing)
    if missing:
        st.warning(f"No price history, left out: {', '.join(missing)}")
    if amounts.empty or "SPY" not in prices:
        return
    values = amounts * prices[amounts.index].ffill().iloc[-1] if mode == "Shares" else amounts
    weights = values / values.sum() * 100

    holdings = {t: load["fund_holdings"](t) for t in weights.index} if expand else {}
    exposure = ea.look_through(weights, {t: h["weights"] for t, h in holdings.items() if not h["weights"].empty})
    sectors = load["sectors"]()
    facts = ea.concentration(exposure["Total %"])
    cards = [("Positions", f"{len(weights)}"), ("Underlying lines", f"{facts['holdings']}"),
             ("Top 10 exposure", f"{facts['top10']:.1f}%"), ("Effective N", f"{facts['effective_n']:.1f}")]
    for column, (label, text_value) in zip(st.columns(len(cards)), cards):
        column.metric(label, text_value)
    used = [f"{t}: {h['source']}" for t, h in holdings.items() if not h["weights"].empty]
    if used:
        st.caption(" · ".join(used))
    left, right = st.columns([2, 3])
    with left:
        st.markdown("**Allocation**")
        fig = px.pie(values=weights, names=weights.index, hole=0.55)
        ui["base_layout"](fig, 330)
        st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    with right:
        st.markdown("**Largest underlying exposures**")
        st.dataframe(exposure.head(20).style.format("{:,.2f}"), use_container_width=True)
    st.markdown("**GICS sector exposure**")
    spy = load["fund_holdings"]("SPY")["weights"]
    columns = {"Portfolio": ea.sector_weights(exposure["Total %"], sectors)}
    if not spy.empty:
        columns["SPY"] = ea.sector_weights(spy, sectors)
    _sector_chart(ui, columns)
    st.caption("Stocks outside the S&P 500, bonds, commodities and unlisted fund remainders fall under “Other”.")

    window = _window(prices, period)
    series = ea.portfolio_series(window, weights)
    st.markdown("**Backtest of today's weights vs SPY**")
    st.caption("Holds these weights constant (rebalanced daily), no costs or taxes. It starts when every position has a price, "
               "so a recent listing shortens it. It is not your realised performance.")
    if series.empty:
        st.info("Not enough common history.")
        return
    _performance(ui, series, window["SPY"], "Portfolio", "SPY")
    returns = window[weights.index].dropna().pct_change().dropna()
    if len(weights) > 1 and len(returns) > 20:
        left, right = st.columns(2)
        with left:
            st.markdown("**Risk contribution**")
            st.dataframe(ea.risk_contribution(returns, weights).sort_values("Risk share %", ascending=False)
                         .style.format("{:,.1f}", na_rep="—"), use_container_width=True)
        with right:
            st.markdown("**Daily-return correlation**")
            matrix = returns.corr()
            fig = go.Figure(go.Heatmap(z=matrix, x=matrix.columns, y=matrix.index, zmin=-1, zmax=1, colorscale="RdBu_r",
                                       text=np.round(matrix.to_numpy(), 2), texttemplate="%{text}" if len(matrix) <= 12 else None))
            ui["base_layout"](fig, 360)
            st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
