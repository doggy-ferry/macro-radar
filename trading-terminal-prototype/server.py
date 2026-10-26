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
            self.handle_chart(urllib.parse.parse_qs(parsed.query))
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
        interval, range_name = INTERVALS[timeframe]
        refresh = query.get("refresh", ["0"])[0] == "1"
        if refresh:
            range_name = {"1m": "1d", "5m": "5d", "15m": "5d", "1h": "1mo", "1D": "1mo", "1W": "6mo"}[timeframe]
        encoded = urllib.parse.quote(symbol, safe="")
        include_pre_post = session_mode == "extended" and timeframe in INTRADAY_TIMEFRAMES
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}?interval={interval}&range={range_name}&events=div%2Csplits&includePrePost={'true' if include_pre_post else 'false'}"

        def load() -> dict:
            payload = fetch_json(url)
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
                    events.append({
                        "type": "dividend" if event_type == "dividends" else "split",
                        "time": int(event.get("date") or 0) * 1000,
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

        # The browser refreshes the active chart every 12 seconds.  Keep just
        # enough upstream caching to avoid duplicate bursts while still letting
        # the forming candle move during an open market.
        ttl = 8 if timeframe in {"1m", "5m", "15m", "1h"} else 15
        self.send_cached(f"chart:{symbol}:{timeframe}:{session_mode}:{'refresh' if refresh else 'history'}", ttl, load)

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
