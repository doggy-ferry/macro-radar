"""Company research views (valuation, peers, statements, dividends, filings, DCF, SOTP).

`ui` supplies shared styling helpers; `load` supplies cached data loaders defined by the app.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
import plotly.graph_objects as go
import streamlit as st
from plotly.subplots import make_subplots

import gics_rotation as gr
import sec_fundamentals as sf
import valuation_models as vm

FORM_FILTERS = {"Key filings": ("10-K", "10-Q", "8-K", "DEF 14A"), "All filings": None, "Annual (10-K)": ("10-K",),
                "Quarterly (10-Q)": ("10-Q",), "Current (8-K)": ("8-K",), "Proxy (DEF 14A)": ("DEF 14A",), "Insider (Form 4)": ("4",),
                "13D activist": ("SC 13D", "SC 13D/A", "SCHEDULE 13D", "SCHEDULE 13D/A"), "13G passive": ("SC 13G", "SC 13G/A", "SCHEDULE 13G", "SCHEDULE 13G/A")}


def money(value: float) -> str:
    if not np.isfinite(value):
        return "N/A"
    for scale, suffix in ((1e12, "T"), (1e9, "B"), (1e6, "M")):
        if abs(value) >= scale:
            return f"${value / scale:,.2f}{suffix}"
    return f"${value:,.0f}"


def number(value: float, pattern: str = "{:.2f}", suffix: str = "") -> str:
    return "N/A" if not np.isfinite(value) else pattern.format(value) + suffix


def _cards(items: list[tuple[str, str]], per_row: int = 4) -> None:
    for start in range(0, len(items), per_row):
        for column, (label, value) in zip(st.columns(per_row), items[start:start + per_row]):
            column.metric(label, value)


def _bars_and_line(ui, labels, bars: dict, line: tuple[str, pd.Series] | None, title: str, line_suffix: str = "") -> None:
    fig = make_subplots(specs=[[{"secondary_y": True}]])
    for (name, values), color in zip(bars.items(), ("#2987cf", "#27914c", "#ff5874")):
        fig.add_trace(go.Bar(x=labels, y=values, name=name, marker_color=color), secondary_y=False)
    if line is not None:
        fig.add_trace(go.Scatter(x=labels, y=line[1], name=line[0], line=dict(color="#f0a13a", width=2)), secondary_y=True)
        fig.update_yaxes(ticksuffix=line_suffix, secondary_y=True)
    ui["base_layout"](fig, 300, "x unified")
    st.markdown(f"**{title}**")
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})


def _lines(ui, labels, series: dict, title: str) -> None:
    fig = go.Figure()
    for (name, values), color in zip(series.items(), ("#c15fd0", "#2987cf", "#21d9a3")):
        fig.add_trace(go.Scatter(x=labels, y=values, name=name, line=dict(color=color, width=2)))
    ui["base_layout"](fig, 300, "x unified")
    fig.update_yaxes(ticksuffix="%")
    st.markdown(f"**{title}**")
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})


def _statement(company: sf.Company, rows: dict, quarterly: bool, include_ttm: bool = True) -> pd.DataFrame:
    table = sf.period_table(company, list(rows), quarterly)
    table = table[table.columns[::-1]]
    out = pd.DataFrame(index=[rows[k] for k in table.index])
    if include_ttm:
        out["TTM"] = [company.ttm(k) / (1 if k == "eps_diluted" else 1e6) if k in company.durations else company.balance(k) / 1e6 for k in table.index]
    for column in table.columns:
        values = table[column].copy()
        out[column.strftime("%b %Y")] = [v if k == "eps_diluted" else v / 1e6 for k, v in values.items()]
    return out.reset_index(names="($ millions)")


def _show_statement(frame: pd.DataFrame) -> None:
    columns = frame.columns[1:]
    st.dataframe(frame.style.format({c: lambda v: "—" if pd.isna(v) else (f"{v:,.2f}" if abs(v) < 100 else f"{v:,.0f}") for c in columns}),
                 use_container_width=True, hide_index=True)


def _valuation(ui, company, price, ticker) -> None:
    value, now = sf.valuation(company, price), sf.profitability(company)
    year_ago = sf.profitability(company, company.latest_end - pd.DateOffset(years=1) + pd.Timedelta(days=10))
    st.markdown("**Valuation multiples (trailing)**")
    _cards([("TRAILING P/E", number(value["P/E"], "{:.1f}")), ("P/S", number(value["P/S"])), ("P/B", number(value["P/B"])),
            ("EV/EBITDA", number(value["EV/EBITDA"], "{:.1f}")), ("EV/REVENUE", number(value["EV/Revenue"])),
            ("TRAILING EPS", number(value["eps"], "${:.2f}")), ("MARKET CAP", money(value["market_cap"])),
            ("ENTERPRISE VALUE", money(value["enterprise_value"]))])
    st.markdown("**Profitability & quality (TTM, arrows vs one year earlier)**")

    def arrow(key: str) -> str:
        if not np.isfinite(now[key]) or not np.isfinite(year_ago[key]) or now[key] == year_ago[key]:
            return ""
        return " ▲" if now[key] > year_ago[key] else " ▼"

    _cards([(key.upper(), number(now[key], "{:.1f}", "%") + arrow(key)) for key in
            ("Gross margin", "Operating margin", "Net margin", "ROE", "ROIC", "FCF margin")], per_row=3)
    _cards([("REVENUE GROWTH", number(now["Revenue growth"], "{:+.1f}", "%")), ("RULE OF 40", number(now["Rule of 40"], "{:.0f}", "%")),
            ("CASH CONVERSION", number(now["Cash conversion"], "{:.0f}", "%")), ("NET DEBT / EBITDA", number(now["Net debt / EBITDA"], "{:.2f}", "x"))])
    st.caption("ROE = TTM net income ÷ average equity. ROIC = NOPAT ÷ (debt + equity − cash and short-term investments). "
               "Rule of 40 = revenue growth + FCF margin. Cash conversion = FCF ÷ net income.")
    quarterly = st.radio("Trend frequency", ["Annual", "Quarterly"], horizontal=True, key="company_trend_freq") == "Quarterly"
    keys = ["revenue", "gross_profit", "operating_income", "net_income", "eps_diluted", "ocf", "capex", "equity", "cash",
            "short_investments", "commercial_paper", "debt_current", "debt_noncurrent"]
    table = sf.period_table(company, keys, quarterly, periods=12)
    if table.empty:
        return
    labels = [d.strftime("%b %y") for d in table.columns]
    row = {k: table.loc[k] for k in keys}
    margin = lambda k: row[k] / row["revenue"] * 100
    lag = 4 if quarterly else 1
    left, right = st.columns(2)
    with left:
        _bars_and_line(ui, labels, {"Revenue ($B)": row["revenue"] / 1e9}, ("Growth % YoY", (row["revenue"] / row["revenue"].shift(lag) - 1) * 100), "Revenue & growth", "%")
        _bars_and_line(ui, labels, {"Net income ($B)": row["net_income"] / 1e9}, ("Diluted EPS ($)", row["eps_diluted"]), "Net income & diluted EPS")
        _lines(ui, labels, {"ROE": row["net_income"] / row["equity"] * 100}, "Return on equity (period)")
    with right:
        _lines(ui, labels, {"Gross": margin("gross_profit"), "Operating": margin("operating_income"), "Net": margin("net_income")}, "Margins")
        fcf = row["ocf"] - row["capex"]
        _bars_and_line(ui, labels, {"FCF ($B)": fcf / 1e9}, ("FCF margin %", fcf / row["revenue"] * 100), "Free cash flow & FCF margin", "%")
        cash = table.loc[["cash", "short_investments"]].sum(min_count=1) / 1e9
        debt = table.loc[["commercial_paper", "debt_current", "debt_noncurrent"]].sum(min_count=1) / 1e9
        _bars_and_line(ui, labels, {"Cash & ST inv ($B)": cash, "Total debt ($B)": debt}, ("Net debt ($B)", debt - cash), "Balance sheet — cash vs debt")


def _peers(ui, load, ticker: str, info: pd.DataFrame) -> None:
    if ticker not in info.index:
        st.info("Peer comparison is built from S&P 500 members; this ticker is not in the classification file.")
        return
    basis = st.radio("Peer group", ["GICS industry", "GICS sector"], horizontal=True, key="company_peer_basis")
    classified = gr.classify(info.rename(columns={"GICS Sector": "sector", "GICS Sub-Industry": "sub_industry"}))
    column = "L3" if basis == "GICS industry" else "L1"
    group = classified.at[ticker, column]
    members = list(classified.index[classified[column] == group])
    st.caption(f"{group} · {len(members)} S&P 500 members. Each one needs its own SEC download, so large groups take a while.")
    if not st.button(f"Load {len(members)} peers", key="company_load_peers") and st.session_state.get("company_peers_for") != (ticker, basis):
        return
    st.session_state["company_peers_for"] = (ticker, basis)
    prices = load["latest_prices"](tuple(members))
    rows, failed = [], []
    progress = st.progress(0.0)
    for i, symbol in enumerate(members):
        try:
            company = load["company"](symbol, str(info.at[symbol, "CIK"]))
            price = float(prices.get(symbol, np.nan))
            value, quality = sf.valuation(company, price), sf.profitability(company)
            rows.append({"Ticker": symbol, "Name": info.at[symbol, "Security"], "Mkt cap ($B)": value["market_cap"] / 1e9,
                         "P/E": value["P/E"], "EV/EBITDA": value["EV/EBITDA"], "EV/Sales": value["EV/Revenue"], "P/S": value["P/S"], "P/B": value["P/B"],
                         **{k: quality[k] for k in ("Gross margin", "Operating margin", "Net margin", "ROE", "ROIC", "Revenue growth")}})
        except Exception:
            failed.append(symbol)
        progress.progress((i + 1) / len(members))
    progress.empty()
    if not rows:
        st.warning("No peer filings could be loaded.")
        return
    table = pd.DataFrame(rows).sort_values("Mkt cap ($B)", ascending=False)
    median = {"Ticker": "MEDIAN", "Name": "Peer-group median", **table.drop(columns=["Ticker", "Name"]).median().to_dict()}
    table = pd.concat([pd.DataFrame([median]), table], ignore_index=True)
    numeric = table.columns[2:]
    st.dataframe(table.style.format({c: "{:.1f}" for c in numeric}, na_rep="—").apply(
        lambda r: ["font-weight:700;color:#f0a13a" if r["Ticker"] == ticker else "" for _ in r], axis=1),
        use_container_width=True, hide_index=True, height=min(700, 38 + 35 * len(table)))
    if failed:
        st.caption(f"Not loaded: {', '.join(failed)}")


def _financials(company) -> None:
    quarterly = st.radio("Statement frequency", ["Annual", "Quarterly"], horizontal=True, key="company_statement_freq") == "Quarterly"
    st.markdown("**Income statement**")
    _show_statement(_statement(company, {"revenue": "Revenue", "gross_profit": "Gross profit", "operating_income": "Operating income",
                                         "pretax_income": "Pre-tax income", "income_tax": "Income tax", "net_income": "Net income",
                                         "eps_diluted": "Diluted EPS ($)"}, quarterly))
    table = sf.period_table(company, ["revenue", "gross_profit", "operating_income", "net_income", "eps_diluted", "dna", "capex"], quarterly)
    table = table[table.columns[::-1]]
    revenue = table.loc["revenue"]
    older = revenue.shift(-4 if quarterly else -1)
    margins = pd.DataFrame({"Gross margin %": table.loc["gross_profit"] / revenue * 100, "Operating margin %": table.loc["operating_income"] / revenue * 100,
                            "EBITDA margin %": (table.loc["operating_income"] + table.loc["dna"]) / revenue * 100,
                            "Net margin %": table.loc["net_income"] / revenue * 100, "CapEx % of sales": table.loc["capex"] / revenue * 100,
                            "Revenue growth %": (revenue / older - 1) * 100,
                            "EPS growth %": (table.loc["eps_diluted"] / table.loc["eps_diluted"].shift(-4 if quarterly else -1) - 1) * 100}).T
    margins.columns = [c.strftime("%b %Y") for c in margins.columns]
    st.markdown("**Margins & growth**")
    st.dataframe(margins.reset_index(names="Metric").style.format({c: "{:.2f}" for c in margins.columns}, na_rep="—"), use_container_width=True, hide_index=True)
    st.markdown("**Balance sheet**")
    _show_statement(_statement(company, {"cash": "Cash & equivalents", "short_investments": "Short-term investments", "receivables": "Receivables",
                                         "inventory": "Inventory", "current_assets": "Current assets", "assets": "Total assets", "payables": "Accounts payable",
                                         "current_liabilities": "Current liabilities", "debt_current": "Current term debt", "debt_noncurrent": "Long-term debt",
                                         "liabilities": "Total liabilities", "equity": "Shareholders' equity"}, quarterly, include_ttm=False))
    st.markdown("**Cash flow**")
    _show_statement(_statement(company, {"ocf": "Operating cash flow", "capex": "Capital expenditure", "investing_cf": "Investing cash flow",
                                         "financing_cf": "Financing cash flow", "dividends_paid": "Dividends paid", "buybacks": "Share repurchases",
                                         "dna": "Depreciation & amortisation"}, quarterly))


def _dividends(ui, load, company, ticker, price) -> None:
    dividends, splits = load["corporate_actions"](ticker)
    summary = sf.dividend_summary(dividends, price, pd.Timestamp.today())
    market_cap = price * company.shares()
    returned = np.nansum([company.ttm("dividends_paid"), company.ttm("buybacks")])
    _cards([("DIVIDEND YIELD", number(summary["yield"], "{:.2f}", "%")), ("TTM DPS", number(summary["ttm_dps"], "${:.2f}")),
            ("5Y DIVIDEND CAGR", number(summary["cagr_5y"], "{:.1f}", "%")), ("CONSECUTIVE INCREASES", f"{summary['increase_years']} yrs"),
            ("SHAREHOLDER YIELD", number(returned / market_cap * 100 if market_cap > 0 else np.nan, "{:.2f}", "%"))], per_row=5)
    st.caption("Dividends and splits from Yahoo Finance; buybacks, dividends paid and share count from SEC filings.")
    if len(summary["annual"]):
        annual = summary["annual"].tail(20)
        fig = go.Figure(go.Bar(x=[str(y) for y in annual.index], y=annual, marker_color="#27914c"))
        ui["base_layout"](fig, 300)
        st.markdown("**Dividend history (per share, by calendar year; current year partial)**")
        st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})
    else:
        st.info("No cash dividends on record.")
    st.markdown("**Stock splits**")
    if len(splits):
        st.dataframe(pd.DataFrame({"Date": splits.index.strftime("%Y-%m-%d"), "Ratio": [f"{v:g}-for-1" for v in splits]}).iloc[::-1],
                     hide_index=True, use_container_width=True)
    else:
        st.caption("No splits on record.")
    table = sf.period_table(company, ["buybacks", "dividends_paid", "net_income", "diluted_shares"], False, periods=10)
    if not table.empty:
        labels = [d.strftime("FY%y") for d in table.columns]
        _bars_and_line(ui, labels, {"Buybacks ($B)": table.loc["buybacks"] / 1e9, "Dividends ($B)": table.loc["dividends_paid"] / 1e9},
                       ("Diluted shares (M)", table.loc["diluted_shares"] / 1e6), "Capital return — buybacks, dividends and share count")
        payout = pd.DataFrame({"Payout ratio %": table.loc["dividends_paid"] / table.loc["net_income"] * 100,
                               "Share count YoY %": (table.loc["diluted_shares"] / table.loc["diluted_shares"].shift(1) - 1) * 100})
        payout.index = labels
        st.dataframe(payout.T.reset_index(names="Metric").style.format({c: "{:.1f}" for c in labels}, na_rep="—"), hide_index=True, use_container_width=True)


def _filings(load, cik: str) -> None:
    choice = st.selectbox("Show", list(FORM_FILTERS), key="company_filing_filter")
    table = sf.filings_table(load["submissions"](cik), cik, FORM_FILTERS[choice])
    if table.empty:
        st.info("No matching filings in the recent submissions feed.")
        return
    st.dataframe(table, hide_index=True, use_container_width=True, height=560,
                 column_config={"Link": st.column_config.LinkColumn("Document", display_text="open")})


def _dcf(ui, load, company, ticker, price) -> None:
    st.caption("A teaching model, not a target price or advice. Historical figures come from SEC filings; every assumption is yours.")
    history = sf.period_table(company, ["revenue", "operating_income", "income_tax", "dna", "capex", "receivables", "inventory", "payables"], False, periods=5)
    if history.empty:
        st.warning("Not enough annual history for this company.")
        return
    nwc = history.loc[["receivables", "inventory"]].sum(min_count=1) - history.loc["payables"].fillna(0)
    shown = pd.DataFrame({"Revenue": history.loc["revenue"] / 1e6, "% growth": history.loc["revenue"].pct_change() * 100,
                          "EBIT % margin": history.loc["operating_income"] / history.loc["revenue"] * 100,
                          "D&A % sales": history.loc["dna"] / history.loc["revenue"] * 100,
                          "CapEx % sales": history.loc["capex"] / history.loc["revenue"] * 100, "NWC % sales": nwc / history.loc["revenue"] * 100}).T
    shown.columns = [d.strftime("FY%Y") for d in history.columns]
    st.markdown("**Historical (SEC)** — NWC here = receivables + inventory − payables")
    st.dataframe(shown.reset_index(names="($ millions)").style.format({c: "{:,.1f}" for c in shown.columns}, na_rep="—"), hide_index=True, use_container_width=True)
    value = sf.valuation(company, price)
    debt, cash = company.total_debt(), company.cash_and_investments()
    tax_default = company.ttm("income_tax") / company.ttm("pretax_income") * 100
    interest = company.ttm("interest_expense")
    risk_free = load["ten_year_yield"]()
    beta_default = load["beta"](ticker)
    defaults = {"rf": risk_free, "beta": beta_default, "erp": 5.0,
                "kd": interest / debt * 100 if np.isfinite(interest) and debt > 0 else risk_free + 1,
                "tax": tax_default if np.isfinite(tax_default) else 21.0,
                "multiple": value["EV/EBITDA"] if np.isfinite(value["EV/EBITDA"]) else 10.0, "g": 3.0}
    labels = {"rf": "Risk-free (10y UST) %", "beta": "Beta (1y daily vs SPY)", "erp": "Equity risk premium %", "kd": "Cost of debt %",
              "tax": "Tax rate %", "multiple": "Exit multiple EV/EBITDA", "g": "Terminal growth % (cross-check)"}
    inputs = {}
    for column, key in zip(st.columns(7), labels):
        inputs[key] = column.number_input(labels[key], value=float(round(defaults[key], 2)) if np.isfinite(defaults[key]) else 0.0, key=f"dcf_{ticker}_{key}")
    mid_year = st.checkbox("Mid-year convention", key=f"dcf_{ticker}_mid")
    capital = vm.wacc(inputs["rf"], inputs["beta"], inputs["erp"], inputs["kd"], inputs["tax"], value["market_cap"], 0 if np.isnan(debt) else debt)
    st.markdown(f"**WACC = {capital['wacc']:.2f}%** · cost of equity {capital['cost_of_equity']:.2f}% · equity {capital['equity_weight']:.1f}% / debt {capital['debt_weight']:.1f}%")
    first = history.columns[-1].year + 1
    st.markdown("**Forecast drivers** — fill every cell to see the implied price")
    blank = pd.DataFrame({"year": [f"FY{first + i}E" for i in range(5)], **{k: [np.nan] * 5 for k in ("growth", "ebit_margin", "dna_pct", "capex_pct", "nwc_pct")}})
    drivers = st.data_editor(blank, key=f"dcf_{ticker}_drivers", hide_index=True, use_container_width=True, disabled=["year"],
                             column_config={"year": "Year", **{k: st.column_config.NumberColumn(t, format="%.1f") for k, t in
                                            (("growth", "Revenue growth %"), ("ebit_margin", "EBIT margin %"), ("dna_pct", "D&A % sales"),
                                             ("capex_pct", "CapEx % sales"), ("nwc_pct", "NWC % sales"))}})
    arguments = dict(base_revenue=float(history.loc["revenue"].iloc[-1]), base_nwc=float(np.nan_to_num(nwc.iloc[-1])), drivers=drivers,
                     discount_rate=capital["wacc"], tax_rate=inputs["tax"], exit_multiple=inputs["multiple"], terminal_growth=inputs["g"],
                     cash=float(np.nan_to_num(cash)), debt=float(np.nan_to_num(debt)), shares=value["shares"], mid_year=mid_year)
    result = vm.dcf(**arguments)
    if not result["complete"]:
        st.info("Complete the forecast drivers to see the valuation and sensitivity table.")
        return
    _cards([("IMPLIED SHARE PRICE", number(result["price_per_share"], "${:,.2f}")), ("CURRENT PRICE", number(price, "${:,.2f}")),
            ("UPSIDE / DOWNSIDE", number((result["price_per_share"] / price - 1) * 100, "{:+.1f}", "%")),
            ("TERMINAL % OF EV", number(result["terminal_share"], "{:.0f}", "%"))])
    bridge = pd.DataFrame({"($ millions)": ["Σ PV of forecast FCF", "Terminal EBITDA", "Terminal value (exit multiple)", "PV of terminal value",
                                            "Enterprise value", "+ Cash & ST investments", "− Total debt", "Equity value", "Perpetuity-growth terminal (cross-check)"],
                           "Value": np.array([result["sum_pv"], result["terminal_ebitda"], result["terminal_value"], result["pv_terminal"], result["enterprise_value"],
                                              arguments["cash"], arguments["debt"], result["equity_value"], result["perpetuity_terminal"]]) / 1e6})
    st.dataframe(bridge.style.format({"Value": "{:,.0f}"}, na_rep="—"), hide_index=True, use_container_width=True)
    st.markdown("**Sensitivity — implied price (WACC × exit multiple)**")
    st.dataframe(vm.dcf_sensitivity(arguments).style.format("${:,.2f}"), use_container_width=True)
    fig = go.Figure(go.Bar(x=["Your DCF", "Current price"], y=[result["price_per_share"], price], marker_color=["#f0a13a", "#a4a9b0"]))
    ui["base_layout"](fig, 280)
    st.plotly_chart(fig, use_container_width=True, config={"displaylogo": False})


def _sotp(company, ticker, price) -> None:
    st.caption("A teaching template, not a target price. Value = metric × multiple × ownership %. EV-method segments run through the net-debt "
               "bridge; equity-method segments (P/E, stakes) are added after it. For Direct methods, Bear/Base/Bull are values in $ millions.")
    debt, cash = company.total_debt(), company.cash_and_investments()
    columns = st.columns(6)
    shares = columns[0].number_input("Diluted shares (M)", value=float(round(np.nan_to_num(company.shares()) / 1e6)), key=f"sotp_{ticker}_shares")
    net_debt = columns[1].number_input("Net debt ($M)", value=float(round(np.nan_to_num(debt - cash) / 1e6)), key=f"sotp_{ticker}_netdebt")
    extra = [columns[i].number_input(label, value=0.0, key=f"sotp_{ticker}_{label}") for i, label in
             enumerate(("Non-operating assets", "Preferred equity", "Pension (after tax)", "Other / legal"), start=2)]
    blank = pd.DataFrame({"segment": [""] * 3, "method": ["EV/EBITDA"] * 3, "metric": [np.nan] * 3, "bear": [np.nan] * 3,
                          "base": [np.nan] * 3, "bull": [np.nan] * 3, "own_pct": [100.0] * 3})
    segments = st.data_editor(blank, key=f"sotp_{ticker}_segments", num_rows="dynamic", hide_index=True, use_container_width=True,
                              column_config={"segment": "Segment", "method": st.column_config.SelectboxColumn("Method", options=vm.SOTP_METHODS),
                                             "metric": "Metric $M", "bear": "Bear ×/$", "base": "Base ×/$", "bull": "Bull ×/$", "own_pct": "Own %"})
    segments = segments.copy()
    for column in ("metric", "bear", "base", "bull", "own_pct"):
        segments[column] = pd.to_numeric(segments[column], errors="coerce")
    result = vm.sotp(segments, extra[0], net_debt, extra[1], extra[2], extra[3], shares)
    if result.loc["Value per share"].isna().all():
        st.info("Enter at least one segment (metric and multiple, or a direct value) to see the valuation.")
        return
    st.dataframe(result.style.format("{:,.2f}", na_rep="—"), use_container_width=True)
    if np.isfinite(result.loc["Value per share", "Base"]):
        base = result.loc["Value per share", "Base"]
        st.markdown(f"**Base value per share ${base:,.2f}** · current ${price:,.2f} · {((base / price) - 1) * 100:+.1f}%")


def render_company(ui, load) -> None:
    info = load["constituent_info"]()
    first, second, _ = st.columns([1, 1, 4])
    st.session_state.setdefault("company_ticker", "AAPL")  # the command bar presets this key
    ticker = "".join(c for c in first.text_input("Ticker", key="company_ticker").upper().strip().replace(".", "-") if c.isalnum() or c == "-")[:10]
    manual_cik = second.text_input("CIK (only if not S&P 500)", key="company_cik").strip()
    if not ticker:
        return
    cik = manual_cik if manual_cik.isdigit() else load["cik"](ticker, info)
    if not cik:
        st.info("No SEC CIK for this ticker. It is filled automatically for S&P 500 members; enter the CIK, or set SEC_USER_AGENT "
                "(a name and contact address, as SEC's fair-access policy asks) to look up any ticker.")
        return
    try:
        with st.spinner(f"Loading SEC filings for {ticker}…"):
            company = load["company"](ticker, cik)
            price = float(load["latest_prices"]((ticker,)).get(ticker, np.nan))
    except Exception as exc:
        st.warning(f"SEC fundamentals unavailable: {type(exc).__name__}: {exc}")
        return
    if company.latest_end is None or not np.isfinite(price):
        st.warning("No US-GAAP revenue facts or no market price for this ticker (foreign filers using IFRS are not covered).")
        return
    st.markdown(f"### {company.name} · {ticker} · ${price:,.2f}")
    st.caption(f"SEC EDGAR filings through {company.latest_end:%Y-%m-%d}. Trailing and reported figures only — no estimates.")
    views = st.radio("View", ["Valuation & Quality", "Relative Value", "Financials", "Dividends", "SEC Filings", "DCF", "SOTP"],
                     horizontal=True, key="company_view", label_visibility="collapsed")
    if views == "Valuation & Quality":
        _valuation(ui, company, price, ticker)
    elif views == "Relative Value":
        _peers(ui, load, ticker, info)
    elif views == "Financials":
        _financials(company)
    elif views == "Dividends":
        _dividends(ui, load, company, ticker, price)
    elif views == "SEC Filings":
        _filings(load, cik)
    elif views == "DCF":
        _dcf(ui, load, company, ticker, price)
    else:
        _sotp(company, ticker, price)
