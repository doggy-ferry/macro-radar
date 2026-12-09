"""Reference-style command bar: type a function code (and optionally a ticker), press Enter, land on that panel.

Panels are ordinary st.tabs, which stay client-side so switching them never reruns the app; the jump is therefore a
small script that clicks the target tab."""
from __future__ import annotations

import json

import streamlit as st

import i18n

COMPANY = {"VAL": "Valuation & Quality", "RV": "Relative Value", "FA": "Financials", "DVD": "Dividends",
           "CF": "SEC Filings", "DCF": "DCF", "SOTP": "SOTP"}
PANELS = {"GP": "05  TECHNICALS", "MKT": "02  MARKETS & BREADTH", "IMAP": "03  HEAT MAPS", "RRG": "01  SECTOR & THEMES RRG",
          "REBAL": "14  REBALANCING", "YCRV": "09  FIXED INCOME", "MACRO": "11  MACRO DEEP DIVE",
          "FLOW": "03  HEAT MAPS", "XRAY": "10  ETF X-RAY", "PORT": "10  ETF X-RAY"}
COMPANY_TAB = "13  COMPANY RESEARCH"
HELP = ("Company: " + " · ".join(f"{c} {t}" for c, t in COMPANY.items()) +
        "  |  Markets: GP technicals · MKT · IMAP heat maps · FLOW · RRG · REBAL  |  X-Ray: XRAY · PORT  |  Rates & macro: YCRV · MACRO  |  "
        "Add a ticker to company codes, GP or XRAY (\"DCF MSFT\"). A ticker on its own opens it.")


HELP_ZH = ("个股：" + " · ".join(f"{c} {t}" for c, t in {"VAL": "估值", "RV": "相对估值", "FA": "财报", "DVD": "分红", "CF": "SEC 公告", "DCF": "DCF", "SOTP": "分部估值"}.items()) +
           "  |  市场：GP 技术面 · MKT · IMAP 热力图 · FLOW 资金流 · RRG · REBAL  |  透视：XRAY · PORT  |  利率与宏观：YCRV · MACRO  |  "
           "个股代码和 GP、XRAY 后面可加股票代码（如 \"DCF MSFT\"）；直接输入代码也能打开。")


def parse_command(text: str, members=()) -> dict | None:
    """Return {tab, state} for a command, or None if it is not understood.
    A bare ticker opens company research for S&P 500 members and the technical panel for anything else."""
    words = text.upper().split()
    if not words or len(words) > 2:
        return None
    code = next((w for w in words if w in COMPANY or w in PANELS), None)
    rest = [w for w in words if w != code]
    ticker = "".join(c for c in rest[0].replace(".", "-") if c.isalnum() or c in "-^=")[:15] if rest else ""
    if code is None:
        if len(words) != 1 or not ticker:
            return None
        code = "VAL" if ticker in members else "GP"
    if code in COMPANY:
        state = {"load_company_research": True, "company_view": COMPANY[code]}
        if ticker:
            state |= {"company_ticker": ticker, "company_cik": ""}
        return {"tab": COMPANY_TAB, "state": state}
    state = {}
    if code == "GP" and ticker:
        state = {"single_ticker": ticker, "tech_panel_on": True}
    elif code == "REBAL":
        state = {"load_rebalancer": True}
    elif code == "FLOW":
        state = {"load_flow_map": True}
    elif code == "PORT":
        state = {"load_portfolio_xray": True}
    elif code == "XRAY":
        state = {"load_etf_xray": True} | ({"xray_etf": ticker} if ticker else {})
    return {"tab": PANELS[code], "state": state}


def render_command_bar(members) -> None:
    """Must run before the tabs and their widgets are created, because it presets their session state."""
    target = None
    bar, language = st.columns([9, 2])
    with language:
        i18n.language_toggle()
    help_text = HELP_ZH if i18n.is_zh() else HELP
    with bar, st.form("command_bar", clear_on_submit=True, border=False):
        field, button = st.columns([8, 1])
        text = field.text_input("Command", key="command_text", label_visibility="collapsed",
                                placeholder="Command (Ctrl+K): VAL AAPL · GP QQQ · YCRV · MACRO …", help=help_text)
        submitted = button.form_submit_button("GO", use_container_width=True)
    if submitted and text.strip():
        result = parse_command(text, members() if len(text.split()) == 1 else ())
        if result is None:
            st.caption((f"无法识别的命令“{text.strip()[:30]}”。{help_text}" if i18n.is_zh() else f"Unknown command “{text.strip()[:30]}”. {help_text}"))
        else:
            for key, value in result["state"].items():
                st.session_state[key] = value
            st.session_state["command_jumps"] = st.session_state.get("command_jumps", 0) + 1
            target = result["tab"]
    script = """
    const doc = window.parent === window ? document : window.parent.document;
    if (!doc.commandKey) {
        doc.commandKey = true;
        doc.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
                const input = doc.querySelector('input[aria-label="Command"], input[aria-label="命令"]');
                if (input) { event.preventDefault(); input.scrollIntoView({block: 'center'}); input.focus(); }
            }
        });
    }
    """
    if target:
        wanted = json.dumps(" ".join(i18n.tr(target).split()))
        script += f"""
    let tries = 0;
    const timer = setInterval(() => {{
        const tab = [...doc.querySelectorAll('[role="tab"]')].find(t => t.innerText.replace(/\\s+/g, ' ').trim() === {wanted});
        if (tab) {{ tab.click(); tab.scrollIntoView({{block: 'start'}}); }}
        if (tab || ++tries > 100) clearInterval(timer);
    }}, 150);  // jump {st.session_state["command_jumps"]}
    """
    st.html(f"<script>(() => {{{script}}})();</script>", unsafe_allow_javascript=True)
