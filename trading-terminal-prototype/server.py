from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


ROOT = Path(__file__).resolve().parent
CACHE: dict[str, tuple[float, bytes]] = {}
INTERVALS = {
    "1m": ("1m", "7d"),
    "5m": ("5m", "60d"),
    "15m": ("15m", "60d"),
    "1h": ("60m", "2y"),
    "1D": ("1d", "5y"),
    "1W": ("1wk", "10y"),
}
INTRADAY_TIMEFRAMES = {"1m", "5m", "15m", "1h"}
REFRESH_RANGES = {"1m": "1d", "5m": "5d", "15m": "5d", "1h": "1mo", "1D": "1mo", "1W": "6mo"}
YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/"
DAY_MS = 86_400_000
# Span of one older-history page (`before` requests).  Intraday spans stay
# inside Yahoo's per-request limits (1m: 8 days per request).
HISTORY_PAGE_SPAN_MS = {
    "1m": 7 * DAY_MS,
    "5m": 30 * DAY_MS,
    "15m": 30 * DAY_MS,
    "1h": 180 * DAY_MS,
    "1D": 5 * 365 * DAY_MS,
    "1W": 10 * 365 * DAY_MS,
}
# Yahoo only serves recent intraday history: 1m within 30 days, 5m/15m within
# 60 days, 60m within 730 days.  One day of margin keeps period1 inside the
# window even when Yahoo's clock evaluates the request slightly later.
# Daily and weekly bars have no retention limit; they end at firstTradeDate.
INTRADAY_RETENTION_MS = {
    "1m": 29 * DAY_MS,
    "5m": 59 * DAY_MS,
    "15m": 59 * DAY_MS,
    "1h": 729 * DAY_MS,
}
MAX_BEFORE_FUTURE_SKEW_MS = DAY_MS
HISTORY_PAGE_TTL = 120


def now_ms() -> int:
    return int(time.time() * 1000)


def ceil_seconds(milliseconds: int) -> int:
    return -(-int(milliseconds) // 1000)


def parse_chart_query(query_string: str) -> dict[str, list[str]]:
    """Parse /api/chart parameters like parse_qs, but keep blank `before`.

    Other parameters keep parse_qs default semantics (blank values dropped) so
    existing requests behave exactly as before; a blank `before` must be
    rejected rather than silently treated as an initial request.
    """
    parsed = urllib.parse.parse_qs(query_string, keep_blank_values=True)
    query: dict[str, list[str]] = {}
    for key, values in parsed.items():
        kept = values if key == "before" else [value for value in values if value]
        if kept:
            query[key] = kept
    return query


def parse_before(values: list[str] | None, current_ms: int) -> int | None:
    """Validate the optional `before` epoch-millisecond cursor.

    Returns None when absent; raises ValueError with a client-facing message.
    """
    if values is None:
        return None
    if len(values) != 1:
        raise ValueError("before 参数只能出现一次")
    raw = values[0]
    if not raw or len(raw) > 16 or not raw.isascii() or not raw.isdigit():
        raise ValueError("before 必须是正整数毫秒时间戳")
    before = int(raw)
    if before <= 0:
        raise ValueError("before 必须是正整数毫秒时间戳")
    if before > current_ms + MAX_BEFORE_FUTURE_SKEW_MS:
        raise ValueError("before 不能晚于当前时间")
    return before


def plan_history_window(timeframe: str, before: int, current_ms: int) -> dict:
    """Plan the bounded Yahoo period1/period2 window for one older page.

    period2 covers `before`; bars at or after `before` are filtered later.
    `limitReason` is set when the window reaches a hard floor, meaning no older
    page can be requested after this one.
    """
    span = HISTORY_PAGE_SPAN_MS[timeframe]
    retention = INTRADAY_RETENTION_MS.get(timeframe)
    retention_start = current_ms - retention if retention is not None else None
    start = before - span
    limit_reason = None
    if retention_start is not None and start <= retention_start:
        start = retention_start
        limit_reason = "retention_limit"
    if start <= 0:
        start = 0
        limit_reason = "epoch_floor"
    period1 = ceil_seconds(start)
    period2 = ceil_seconds(before)
    exhausted = period2 <= period1
    return {
        "timeframe": timeframe,
        "interval": INTERVALS[timeframe][0],
        "before": before,
        "period1": None if exhausted else period1,
        "period2": None if exhausted else period2,
        "windowStart": None if exhausted else period1 * 1000,
        "retentionStart": retention_start,
        "limitReason": limit_reason,
        "exhausted": exhausted,
    }


def build_chart_url(symbol: str, timeframe: str, include_pre_post: bool, *, refresh: bool = False, plan: dict | None = None) -> str:
    interval, range_name = INTERVALS[timeframe]
    encoded = urllib.parse.quote(symbol, safe="")
    if plan is not None:
        window = f"period1={plan['period1']}&period2={plan['period2']}"
    else:
        window = f"range={REFRESH_RANGES[timeframe] if refresh else range_name}"
    return f"{YAHOO_CHART_URL}{encoded}?interval={interval}&{window}&events=div%2Csplits&includePrePost={'true' if include_pre_post else 'false'}"


def chart_cache_key(symbol: str, timeframe: str, session_mode: str, refresh: bool, before: int | None) -> str:
    mode = f"before={before}" if before is not None else ("refresh" if refresh else "history")
    return f"chart:{symbol}:{timeframe}:{session_mode}:{mode}"


def build_pagination(plan: dict, bars: list[dict], first_trade_ms: int | None) -> dict:
    """Conservative cursor metadata for the browser prepend channel.

    `mayHaveMore` only means another older request may be attempted; it is
    never a promise that older bars exist.
    """
    oldest = bars[0]["time"] if bars else None
    reason = plan["limitReason"]
    if plan["exhausted"]:
        reason = reason or "retention_limit"
    elif reason is None and first_trade_ms is not None and plan["windowStart"] <= first_trade_ms:
        reason = "first_trade_date"
    elif reason is None and not bars and first_trade_ms is None:
        # An empty window with no known listing date gives no evidence that
        # older history exists; stop rather than probe indefinitely.
        reason = "empty_window"
    may_have_more = reason is None
    next_before = None
    if may_have_more:
        next_before = oldest if oldest is not None else plan["windowStart"]
    return {
        "requestedBefore": plan["before"],
        "windowStart": plan["windowStart"],
        "oldestTime": oldest,
        "count": len(bars),
        "mayHaveMore": may_have_more,
        "nextBefore": next_before,
        "endReason": reason,
        "retentionStart": plan["retentionStart"],
    }


def normalize_chart_payload(payload: dict, symbol: str, timeframe: str, include_pre_post: bool, before: int | None = None) -> dict:
    interval = INTERVALS[timeframe][0]
    chart = payload.get("chart", {})
    if chart.get("error"):
        raise ValueError(chart["error"].get("description") or "上游返回错误")
    result = (chart.get("result") or [None])[0]
    if not result:
        raise ValueError("没有返回行情")
    timestamps = result.get("timestamp") or []
    quote = ((result.get("indicators") or {}).get("quote") or [{}])[0]
    bars = []
    for index, timestamp in enumerate(timestamps):
        values = [quote.get(name, [None] * len(timestamps))[index] for name in ("open", "high", "low", "close")]
        if any(value is None for value in values):
            continue
        if before is not None and int(timestamp) * 1000 >= before:
            continue
        bars.append({
            "time": int(timestamp) * 1000,
            "open": values[0],
            "high": values[1],
            "low": values[2],
            "close": values[3],
            "volume": (quote.get("volume") or [0] * len(timestamps))[index] or 0,
        })
    meta = result.get("meta") or {}
    raw_periods = meta.get("currentTradingPeriod") or {}
    periods = {name: normalize_period(raw_periods.get(name)) for name in ("pre", "regular", "post")}
    regular_period = periods.get("regular")
    extended_starts = periods.get("pre", {}).get("session", "").split("-")[0] if periods.get("pre") else ""
    extended_ends = periods.get("post", {}).get("session", "").split("-")[-1] if periods.get("post") else ""
    has_extended_hours = bool(
        timeframe in INTRADAY_TIMEFRAMES
        and regular_period
        and extended_starts
        and extended_ends
        and f"{extended_starts}-{extended_ends}" != regular_period["session"]
    )
    selected_session = "extended" if include_pre_post and has_extended_hours else "regular"
    selected_hours = (
        f"{extended_starts}-{extended_ends}"
        if selected_session == "extended"
        else (regular_period or {}).get("session", "24x7")
    )
    subsessions = [{"id": "regular", "description": "Regular Trading Hours", "session": (regular_period or {}).get("session", "24x7")}]
    if has_extended_hours:
        subsessions.extend([
            {"id": "extended", "description": "Extended Trading Hours", "session": f"{extended_starts}-{extended_ends}"},
            {"id": "premarket", "description": "Pre-market", "session": periods["pre"]["session"]},
            {"id": "postmarket", "description": "Post-market", "session": periods["post"]["session"]},
        ])
    events = []
    for event_type, values in (result.get("events") or {}).items():
        for event in (values or {}).values():
            event_time = int(event.get("date") or 0) * 1000
            if before is not None and event_time >= before:
                continue
            events.append({
                "type": "dividend" if event_type == "dividends" else "split",
                "time": event_time,
                "amount": event.get("amount"),
                "numerator": event.get("numerator"),
                "denominator": event.get("denominator"),
                "splitRatio": event.get("splitRatio"),
            })
    events.sort(key=lambda item: item["time"])
    latest_previous_close = bars[-2]["close"] if len(bars) >= 2 else None
    return {
        "source": "Yahoo Finance",
        "delayed": True,
        "symbol": meta.get("symbol") or symbol,
        "exchange": meta.get("fullExchangeName") or meta.get("exchangeName") or "US",
        "currency": meta.get("currency") or "USD",
        "instrumentType": meta.get("instrumentType") or "",
        "timezone": meta.get("exchangeTimezoneName") or "America/New_York",
        "exchangeTimezoneShortName": meta.get("timezone") or "",
        "priceHint": int(meta.get("priceHint") or 2),
        "dataGranularity": meta.get("dataGranularity") or interval,
        "validRanges": meta.get("validRanges") or [],
        "dataStatus": "delayed",
        "sessionMode": selected_session,
        "session": selected_hours,
        "subsessions": subsessions,
        "hasExtendedHours": has_extended_hours,
        "marketPhase": market_phase(periods),
        "currentTradingPeriod": periods,
        "regularMarketPrice": meta.get("regularMarketPrice"),
        # Do not use chartPreviousClose here: on long chart ranges it is
        # the close before the requested history, not yesterday's close.
        "regularMarketPreviousClose": meta.get("regularMarketPreviousClose"),
        # Keep the adjacent interval close for indicator/candle comparisons.
        # The status line uses regularMarketPreviousClose instead.
        "previousClose": latest_previous_close,
        "events": events,
        "bars": bars,
    }


def first_trade_ms(payload: dict) -> int | None:
    result = ((payload.get("chart") or {}).get("result") or [None])[0] or {}
    value = (result.get("meta") or {}).get("firstTradeDate")
    return int(value) * 1000 if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def exhausted_history_payload(symbol: str, timeframe: str, plan: dict) -> dict:
    """Response for a cursor already beyond the retention floor; no upstream call."""
    return {
        "source": "Yahoo Finance",
        "delayed": True,
        "dataStatus": "delayed",
        "symbol": symbol,
        "dataGranularity": INTERVALS[timeframe][0],
        "events": [],
        "bars": [],
        "pagination": build_pagination(plan, [], None),
    }


def local_hhmm(timestamp: int | None, gmt_offset: int = 0) -> str:
    if not timestamp:
        return ""
    value = datetime.fromtimestamp(int(timestamp), UTC) + timedelta(seconds=int(gmt_offset or 0))
    return value.strftime("%H%M")


def normalize_period(period: dict | None) -> dict | None:
    if not period or not period.get("start") or not period.get("end"):
        return None
    offset = int(period.get("gmtoffset") or period.get("gmtOffset") or 0)
    return {
        "start": int(period["start"]) * 1000,
        "end": int(period["end"]) * 1000,
        "timezone": period.get("timezone") or "",
        "gmtOffset": offset,
        "session": f'{local_hhmm(period["start"], offset)}-{local_hhmm(period["end"], offset)}',
    }


def market_phase(periods: dict[str, dict | None]) -> str:
    now = int(time.time() * 1000)
    for phase in ("pre", "regular", "post"):
        period = periods.get(phase)
        if period and period["start"] <= now < period["end"]:
            return phase
    return "closed"


def fetch_json(url: str) -> dict:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 NorthstarTerminal/0.1",
            "Accept": "application/json,text/plain,*/*",
        },
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self) -> None:
        # This is a local development server: always serve the UI and ES
        # modules fresh so a normal reload cannot keep yesterday's code.
        if not urllib.parse.urlparse(self.path).path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_json(self, payload: dict, status: int = 200, cache_seconds: int = 0) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", f"private, max-age={cache_seconds}" if cache_seconds else "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/chart":
            self.handle_chart(parse_chart_query(parsed.query))
            return
        if parsed.path == "/api/search":
            self.handle_search(urllib.parse.parse_qs(parsed.query))
            return
        if parsed.path == "/api/quotes":
            self.handle_quotes(urllib.parse.parse_qs(parsed.query))
            return
        super().do_GET()

    def cached(self, key: str, ttl: int, loader) -> bytes:
        cached = CACHE.get(key)
        if cached and time.monotonic() - cached[0] < ttl:
            return cached[1]
        body = json.dumps(loader(), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        CACHE[key] = (time.monotonic(), body)
        return body

    def send_cached(self, key: str, ttl: int, loader) -> None:
        try:
            body = self.cached(key, ttl, loader)
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            # The process already owns a short in-memory cache.  Prevent the
            # browser from keeping stale normalized metadata across restarts.
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError, KeyError) as error:
            self.send_json({"error": f"行情源暂时不可用：{error}"}, 502)

    def handle_chart(self, query: dict[str, list[str]]) -> None:
        symbol = query.get("symbol", [""])[0].strip()[:32]
        timeframe = query.get("timeframe", ["1D"])[0]
        session_mode = query.get("session", ["regular"])[0]
        if session_mode not in {"regular", "extended"}:
            session_mode = "regular"
        if not symbol or timeframe not in INTERVALS:
            self.send_json({"error": "无效的品种或周期"}, 400)
            return
        refresh = query.get("refresh", ["0"])[0] == "1"
        current_ms = now_ms()
        try:
            before = parse_before(query.get("before"), current_ms)
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
            return
        if before is not None and refresh:
            self.send_json({"error": "before 不能与 refresh=1 同时使用"}, 400)
            return
        include_pre_post = session_mode == "extended" and timeframe in INTRADAY_TIMEFRAMES
        key = chart_cache_key(symbol, timeframe, session_mode, refresh, before)

        if before is not None:
            plan = plan_history_window(timeframe, before, current_ms)
            if plan["exhausted"]:
                self.send_json(exhausted_history_payload(symbol, timeframe, plan))
                return
            history_url = build_chart_url(symbol, timeframe, include_pre_post, plan=plan)

            def load_page() -> dict:
                payload = fetch_json(history_url)
                page = normalize_chart_payload(payload, symbol, timeframe, include_pre_post, before)
                page["pagination"] = build_pagination(plan, page["bars"], first_trade_ms(payload))
                return page

            # Older pages are immutable enough to cache longer than the
            # forming-candle refresh path.
            self.send_cached(key, HISTORY_PAGE_TTL, load_page)
            return

        url = build_chart_url(symbol, timeframe, include_pre_post, refresh=refresh)

        def load() -> dict:
            return normalize_chart_payload(fetch_json(url), symbol, timeframe, include_pre_post)

        # The browser refreshes the active chart every 12 seconds.  Keep just
        # enough upstream caching to avoid duplicate bursts while still letting
        # the forming candle move during an open market.
        ttl = 8 if timeframe in {"1m", "5m", "15m", "1h"} else 15
        self.send_cached(key, ttl, load)

    def handle_search(self, query: dict[str, list[str]]) -> None:
        term = query.get("q", [""])[0].strip()[:80]
        if not term:
            self.send_json({"results": []})
            return
        url = "https://query1.finance.yahoo.com/v1/finance/search?" + urllib.parse.urlencode({"q": term, "quotesCount": 12, "newsCount": 0})

        def load() -> dict:
            payload = fetch_json(url)
            allowed = {"EQUITY", "ETF", "FUTURE", "INDEX"}
            results = []
            for item in payload.get("quotes") or []:
                if item.get("quoteType") not in allowed or not item.get("symbol"):
                    continue
                results.append({
                    "code": item["symbol"],
                    "name": item.get("longname") or item.get("shortname") or item["symbol"],
                    "exchange": item.get("exchDisp") or item.get("exchange") or "US",
                    "type": item.get("quoteType") or "",
                })
            return {"results": results}

        self.send_cached(f"search:{term.lower()}", 300, load)

    def handle_quotes(self, query: dict[str, list[str]]) -> None:
        raw_symbols = query.get("symbols", [""])[0]
        symbols = []
        for value in raw_symbols.split(","):
            symbol = value.strip()[:32]
            if symbol and symbol not in symbols:
                symbols.append(symbol)
        symbols = symbols[:30]
        if not symbols:
            self.send_json({"quotes": []})
            return
        url = "https://query1.finance.yahoo.com/v7/finance/spark?" + urllib.parse.urlencode({
            "symbols": ",".join(symbols),
            "range": "5d",
            "interval": "1d",
        })

        def load() -> dict:
            payload = fetch_json(url)
            quotes = []
            for item in (payload.get("spark") or {}).get("result") or []:
                response = item.get("response") or []
                meta = (response[0] if response else {}).get("meta") or {}
                price = meta.get("fulldayPrice")
                if price is None:
                    price = meta.get("regularMarketPrice")
                change = meta.get("fulldayChangePercent")
                if change is None:
                    change = meta.get("regularMarketChangePercent")
                if price is None:
                    continue
                quotes.append({
                    "symbol": item.get("symbol") or meta.get("symbol"),
                    "price": price,
                    "changePercent": change or 0,
                    "previousClose": meta.get("regularMarketPreviousClose") or meta.get("previousClose") or meta.get("chartPreviousClose"),
                    "marketTime": (meta.get("regularMarketTime") or 0) * 1000,
                    "exchange": meta.get("fullExchangeName") or meta.get("exchangeName") or "US",
                    "name": meta.get("longName") or meta.get("shortName") or item.get("symbol"),
                })
            return {"source": "Yahoo Finance", "delayed": True, "quotes": quotes}

        self.send_cached(f"quotes:{','.join(symbols)}", 10, load)

    def log_message(self, format: str, *args) -> None:
        print(f"[{self.log_date_time_string()}] {format % args}")


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 4173), Handler)
    print("Northstar Terminal: http://127.0.0.1:4173", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
