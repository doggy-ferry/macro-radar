"""Portfolio rebalancer view. Holdings live only in the browser session and are not written anywhere."""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import streamlit as st

import valuation_models as vm

EXAMPLE = pd.DataFrame({"ticker": ["SPY", "QQQ", "SOXX"], "class": ["Core", "Core", "Satellite"], "shares": [95.0, 57.0, 56.0],
                        "target": [40.0, 40.0, 20.0], "band": [5.0, 5.0, 3.0]})
PALETTE = ["#f0a13a", "#2987cf", "#35a85d", "#ff5874", "#a4a9b0", "#c15fd0", "#e5c34d", "#21d9a3"]


def render_rebalancing(ui, load) -> None:
    st.caption("Holdings stay in this browser session only; nothing is saved to disk or sent anywhere. Only the ticker symbols are used to request prices.")
    if st.button("Reset to example", key="reb_reset"):
        st.session_state.pop("reb_holdings", None)
    holdings = st.data_editor(EXAMPLE, key="reb_holdings", num_rows="dynamic", hide_index=True, use_container_width=True,
                              column_config={"ticker": "Ticker", "class": st.column_config.SelectboxColumn("Class", options=["Core", "Satellite"]),
                                             "shares": "Shares", "target": "Target %", "band": "Band ±pp"}).copy()
    holdings["ticker"] = holdings["ticker"].fillna("").astype(str).str.upper().str.strip()
    holdings = holdings[holdings["ticker"] != ""].drop_duplicates("ticker")
    for column in ("shares", "target", "band"):
        holdings[column] = pd.to_numeric(holdings[column], errors="coerce")
    first, second, third, fourth = st.columns(4)
    cash = first.number_input("Cash $", min_value=0.0, value=0.0, step=1000.0, key="reb_cash")
    new_cash = second.number_input("New cash $", min_value=0.0, value=0.0, step=1000.0, key="reb_new_cash")
    rule = third.radio("Rule", ["Band (trade out-of-band)", "Calendar (trade all)"], key="reb_rule")
    goal = fourth.radio("Rebalance to", ["Target", "Band edge"], key="reb_goal")
    if holdings.empty:
        return
    total_target = holdings["target"].sum()
    if abs(total_target - 100) > 0.01:
        st.warning(f"Target weights add to {total_target:.1f}%, not 100%.")
    history = load["price_history"](tuple(holdings["ticker"]))
    if history.empty:
        st.warning("No price history for these tickers.")
        return
    latest = history.ffill().iloc[-1]
    missing = [t for t in holdings["ticker"] if t not in latest or pd.isna(latest[t])]
    if missing:
        st.warning(f"No price for: {', '.join(missing)} — excluded.")
    table, summary = vm.blotter(holdings, latest, cash, new_cash, "band" if rule.startswith("Band") else "calendar",
                                "target" if goal == "Target" else "edge")
    if table.empty:
        return
    for column, (label, value) in zip(st.columns(5), (("ACCOUNT", f"${summary['account']:,.0f}"), ("INVESTED", f"${summary['invested']:,.0f}"),
                                                      ("CASH", f"${summary['cash']:,.0f}"), ("NEW CASH", f"${summary['new_cash']:,.0f}"),
                                                      ("TURNOVER", f"{summary['turnover']:.1f}%"))):
        column.metric(label, value)
    ui["section_header"]("BLOTTER", "Drift & Trade Blotter", "Whole-share trades at the latest close; taxes and commissions are not modelled here.")
    shown = table.rename(columns={"ticker": "Ticker", "class": "Class", "shares": "Shares", "price": "Price", "position": "Position", "weight": "Weight %",
                                  "target": "Target %", "drift": "Drift pp", "band": "Band ±pp", "trade_value": "Trade $", "trade_shares": "Trade shares", "action": "Action"})
    st.dataframe(shown.style.format({"Shares": "{:,.0f}", "Price": "${:,.2f}", "Position": "${:,.0f}", "Weight %": "{:.1f}", "Target %": "{:.1f}",
                                     "Drift pp": "{:+.1f}", "Band ±pp": "{:.0f}", "Trade $": "{:+,.0f}", "Trade shares": "{:+,.0f}"}, na_rep="—")
                 .map(ui["color_return"], subset=["Trade $"]), hide_index=True, use_container_width=True)
    fig = go.Figure([go.Bar(x=table["ticker"], y=table["weight"], name="Current", marker_color="#2987cf"),
                     go.Bar(x=table["ticker"], y=table["target"], name="Target", marker_color="#f0a13a")])
    ui["base_layout"](fig, 300)
    fig.update_yaxes(ticksuffix="%")
    st.markdown("**Current vs target weight**")
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    st.markdown("**New-cash deployment** — shortfall-weighted, no selling")
    if new_cash > 0:
        plan = vm.deploy_new_cash(table, summary["account"], new_cash)
        st.dataframe(pd.DataFrame({"Ticker": plan.index, "Buy $": plan.to_numpy(),
                                   "Buy shares": np.floor(plan.to_numpy() / table["price"].to_numpy())}).style.format({"Buy $": "${:,.0f}", "Buy shares": "{:,.0f}"}),
                     hide_index=True, use_container_width=True)
    else:
        st.caption("Enter New cash $ to see a deployment plan.")

    ui["section_header"]("BACKTEST", "Rebalancing Rules Over History", "Uses the targets and bands above; trades at the close, cost charged on traded value.")
    first, second, third = st.columns(3)
    lookback = first.radio("Lookback", ["3 years", "5 years", "10 years"], horizontal=True, key="reb_lookback")
    capital = second.number_input("Start capital $", min_value=1000.0, value=100000.0, step=10000.0, key="reb_capital")
    cost = third.number_input("Cost bps / trade", min_value=0.0, value=5.0, step=1.0, key="reb_cost")
    years = int(lookback.split()[0])
    names = list(table["ticker"])
    window = history[names].ffill(limit=2).dropna()
    window = window[window.index >= window.index[-1] - pd.DateOffset(years=years)] if len(window) else window
    result = vm.backtest(window, table.set_index("ticker")["target"], table.set_index("ticker")["band"], capital, cost)
    if not result:
        st.warning("Not enough overlapping history for a backtest.")
        return
    st.caption(f"{window.index[0]:%Y-%m-%d} → {window.index[-1]:%Y-%m-%d} (starts where every holding has data). Past results say nothing about the future.")
    stats = result["stats"]
    st.markdown("**Results by rule**")
    st.dataframe(stats.style.format({"End value": "${:,.0f}", "CAGR %": "{:+.2f}", "Ann. vol %": "{:.2f}", "Max drawdown %": "{:.2f}", "Traded value": "${:,.0f}"}),
                 hide_index=True, use_container_width=True)

    def lines(title, frame, suffix=""):
        figure = go.Figure()
        for i, column in enumerate(frame.columns):
            figure.add_trace(go.Scatter(x=frame.index, y=frame[column], name=str(column), line=dict(color=PALETTE[i % len(PALETTE)], width=1.6)))
        ui["base_layout"](figure, 320, "x unified")
        figure.update_yaxes(ticksuffix=suffix)
        st.markdown(f"**{title}**")
        st.plotly_chart(figure, use_container_width=True, config={"displaylogo": False})

    curves = result["curves"]
    lines("Growth of start capital (rebased 100)", curves / capital * 100)
    lines("Decline from peak", (curves / curves.cummax() - 1) * 100, "%")
    lines("Weight drift — never rebalanced", result["weights"]["Never"], "%")
    lines(f"Band rule — weights ({len(result['trades']['Band'])} trade dates)", result["weights"]["Band"], "%")
    left, right = st.columns(2)
    with left:
        st.markdown("**Correlation of daily returns**")
        st.dataframe(result["correlation"].style.format("{:.2f}"), use_container_width=True)
    with right:
        st.markdown("**Annualised volatility by rule**")
        figure = go.Figure(go.Bar(x=stats["Rule"], y=stats["Ann. vol %"], marker_color="#2987cf"))
        ui["base_layout"](figure, 260)
        figure.update_yaxes(ticksuffix="%")
        st.plotly_chart(figure, use_container_width=True, config={"displaylogo": False})
