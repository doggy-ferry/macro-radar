"""English / Chinese switch.

The app is written in English. When Chinese is selected, text passed to Streamlit's text-bearing calls (titles, labels,
captions, tab names, option labels, chart titles) is looked up in a translation table at display time. Option *values*
are never changed, so the app's logic and saved widget state are unaffected. Text without an entry stays English."""
from __future__ import annotations

import functools
import json
import re
from pathlib import Path

import streamlit as st
from streamlit.delta_generator import DeltaGenerator

from i18n_zh_extra import EXTRA, PATTERNS

CJK = re.compile("[一-龥]")
_PATTERNS = [(re.compile(rx), repl) for rx, repl in PATTERNS]
LABELS = ("EN", "中文")
_TABLE: dict[str, str] | None = None
_FOLDED: dict[str, str] = {}


def table() -> dict[str, str]:
    global _TABLE
    if _TABLE is None:
        legacy = json.loads((Path(__file__).with_name("i18n_zh_legacy.json")).read_text(encoding="utf-8"))
        _TABLE = {**legacy, **EXTRA}
        _FOLDED.update({k.casefold(): v for k, v in _TABLE.items()})  # the page upper-cases some titles with CSS only
    return _TABLE


def is_zh() -> bool:
    return st.session_state.get("lang_choice") == LABELS[1]


def _lookup(text: str) -> str | None:
    zh = table()
    hit = zh.get(text)
    if hit is None and text.isascii():
        hit = _FOLDED.get(text.casefold())
    if hit is not None:
        return hit
    bold = re.match(r"^\*\*(.+?)\*\*(.*)$", text, re.S)
    if bold:
        head, rest = _lookup(bold[1]) or bold[1], bold[2]
        tail = _lookup(rest.strip()) if rest.strip() else None
        if head != bold[1] or tail:
            return f"**{head}**" + (f" {tail}" if tail else rest)
    lead = re.match(r"^([^A-Za-z0-9]+)(.+)$", text, re.S)  # "### ◈ TITLE", emoji and bullet prefixes
    if lead:
        inner = _lookup(lead[2])
        if inner:
            return lead[1] + inner
    for pattern, replacement in _PATTERNS:
        if pattern.fullmatch(text):
            return pattern.sub(replacement, text)
    if " · " in text:
        parts = text.split(" · ")
        done = [_lookup(p) or p for p in parts]
        if done != parts:
            return " · ".join(done)
    words = text.split(" ")
    if 1 < len(words) <= 4:  # "SPX DRAWDOWN"-style labels with a leading symbol or number
        head = _lookup(" ".join(words[1:]))
        if head and re.fullmatch(r"[\d.,+\-%$]+|[A-Z0-9^=.\-]{1,6}", words[0]):
            return f"{words[0]} {head}"
    return None


def tr(text):
    """Chinese text for `text` when Chinese is selected and a translation exists; otherwise `text` unchanged."""
    if not isinstance(text, str) or not text.strip() or not is_zh() or CJK.search(text):
        return text
    stripped = text.strip()
    hit = _lookup(stripped)
    return text.replace(stripped, hit) if hit else text


_TEXT_KW = ("label", "help", "placeholder", "body", "text", "caption", "value", "delta")
_OPTION_CALLS = {"radio", "selectbox", "multiselect", "select_slider", "segmented_control", "pills"}
_TEXT_CALLS = ["markdown", "caption", "info", "warning", "error", "success", "subheader", "header", "title", "metric", "toggle",
               "checkbox", "button", "text_input", "text_area", "number_input", "slider", "expander", "form_submit_button",
               "download_button", "date_input", "file_uploader", "popover", "status"]


def _inline(text: str) -> str:
    """Translate **bold** labels inside a longer markdown line, e.g. "- **AI momentum:** ..."."""
    return re.sub(r"\*\*([^*]+)\*\*", lambda m: "**" + tr(m[1]) + "**", text) if "**" in text else text


def _html_text(text: str) -> str:
    """Translate the text nodes of an HTML snippet (cards and banners the app builds by hand)."""
    return re.sub(r">([^<>]+)<", lambda m: ">" + tr(m[1]) + "<", text) if "<" in text else text


def _translate_args(name: str, args: tuple, kwargs: dict) -> tuple[tuple, dict]:
    args = list(args)
    if args and isinstance(args[0], str):
        args[0] = _inline(_html_text(tr(args[0]))) if name == "markdown" else tr(args[0])
    if name == "metric":  # label, value, delta
        args[1:3] = [tr(a) if isinstance(a, str) else a for a in args[1:3]]
    kwargs = {k: (tr(v) if k in _TEXT_KW and isinstance(v, str) else v) for k, v in kwargs.items()}
    if name in _OPTION_CALLS:
        original = kwargs.get("format_func") or str
        kwargs["format_func"] = lambda value, _f=original: tr(_f(value))
    return tuple(args), kwargs


def _translate_tabs(args: tuple, kwargs: dict) -> tuple[tuple, dict]:
    args = list(args)
    if args:
        args[0] = [tr(label) for label in args[0]]
    if isinstance(kwargs.get("default"), str):
        kwargs["default"] = tr(kwargs["default"])
    return tuple(args), kwargs


def _translate_figure(figure) -> None:
    layout = figure.layout
    if layout.title is not None and layout.title.text:
        layout.title.text = tr(layout.title.text)
    for key in layout:
        if key.startswith(("xaxis", "yaxis")):
            axis = layout[key]
            if axis.title is not None and axis.title.text:
                axis.title.text = tr(axis.title.text)


def _wrap(name: str, handler) -> None:
    original = getattr(DeltaGenerator, name, None)
    if original is None or getattr(original, "_i18n", False):
        return

    @functools.wraps(original)
    def wrapper(self, *args, **kwargs):
        if is_zh():
            args, kwargs = handler(args, kwargs)
        return original(self, *args, **kwargs)

    wrapper._i18n = True
    setattr(DeltaGenerator, name, wrapper)
    if hasattr(st, name):  # st.<name> was bound to the original method when streamlit was imported
        setattr(st, name, getattr(st._main, name))


def install() -> None:
    """Patch Streamlit once per process, then keep the language choice in session state (URL ?lang=zh preselects Chinese)."""
    for name in _TEXT_CALLS + sorted(_OPTION_CALLS):
        _wrap(name, functools.partial(_translate_args, name))
    _wrap("tabs", _translate_tabs)
    chart = getattr(DeltaGenerator, "plotly_chart", None)
    if chart is not None and not getattr(chart, "_i18n", False):
        @functools.wraps(chart)
        def plotly_chart(self, figure_or_data, *args, **kwargs):
            if is_zh() and hasattr(figure_or_data, "layout"):
                _translate_figure(figure_or_data)
            return chart(self, figure_or_data, *args, **kwargs)

        plotly_chart._i18n = True
        DeltaGenerator.plotly_chart = plotly_chart
        st.plotly_chart = st._main.plotly_chart
    if not getattr(st.spinner, "_i18n", False):
        spinner = st.spinner

        @functools.wraps(spinner)
        def wrapped_spinner(text="In progress...", *args, **kwargs):
            return spinner(tr(text), *args, **kwargs)

        wrapped_spinner._i18n = True
        st.spinner = wrapped_spinner
    if "lang_choice" not in st.session_state:
        st.session_state["lang_choice"] = LABELS[1] if st.query_params.get("lang") == "zh" else LABELS[0]


def language_toggle() -> None:
    st.radio("Language", list(LABELS), key="lang_choice", horizontal=True, label_visibility="collapsed")
    wanted = "zh" if is_zh() else "en"
    if st.query_params.get("lang") != wanted:
        st.query_params["lang"] = wanted
