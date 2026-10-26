"""Deterministic tests for /api/chart older-history pagination (no network).

Run from trading-terminal-prototype/:
    python -m unittest discover -s tests/server -v
"""
from __future__ import annotations

import io
import json
import sys
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

import server  # noqa: E402

DAY = server.DAY_MS
NOW = 1_793_000_000_000  # fixed clock, epoch ms


def yahoo_payload(timestamps, *, first_trade=None, events=None, closes=None):
    count = len(timestamps)
    closes = closes or [100.0 + index for index in range(count)]
    meta = {
        "symbol": "NVDA",
        "currency": "USD",
        "fullExchangeName": "NasdaqGS",
        "exchangeTimezoneName": "America/New_York",
        "timezone": "EST",
        "priceHint": 2,
        "regularMarketPrice": 140.5,
        "regularMarketPreviousClose": 139.0,
        "currentTradingPeriod": {
            "pre": {"start": 1_792_990_800, "end": 1_793_010_600, "gmtoffset": -18000, "timezone": "EST"},
            "regular": {"start": 1_793_010_600, "end": 1_793_034_000, "gmtoffset": -18000, "timezone": "EST"},
            "post": {"start": 1_793_034_000, "end": 1_793_048_400, "gmtoffset": -18000, "timezone": "EST"},
        },
    }
    if first_trade is not None:
        meta["firstTradeDate"] = first_trade
    result = {
        "meta": meta,
        "timestamp": list(timestamps),
        "indicators": {"quote": [{
            "open": list(closes),
            "high": [value + 1 for value in closes],
            "low": [value - 1 for value in closes],
            "close": list(closes),
            "volume": [1000] * count,
        }]},
    }
    if events:
        result["events"] = events
    return {"chart": {"result": [result], "error": None}}


class RecordingHandler(server.Handler):
    """Handler driven without a socket; captures status, headers and body."""

    def __init__(self):  # noqa: D401 - bypass BaseRequestHandler socket setup
        self.wfile = io.BytesIO()
        self.status = None
        self.headers_out = {}

    def send_response(self, code, message=None):
        self.status = code

    def send_header(self, keyword, value):
        self.headers_out[keyword] = value

    def end_headers(self):
        pass

    def body(self):
        return json.loads(self.wfile.getvalue().decode("utf-8"))


def request(query_string, upstream=None):
    """Run handle_chart with a fixed clock; return (handler, fetched_urls)."""
    fetched = []

    def fake_fetch(url):
        fetched.append(url)
        if upstream is None:
            raise AssertionError("unexpected upstream fetch")
        return upstream(url) if callable(upstream) else upstream

    handler = RecordingHandler()
    with mock.patch.object(server, "fetch_json", fake_fetch), mock.patch.object(server, "now_ms", lambda: NOW):
        handler.handle_chart(server.parse_chart_query(query_string))
    return handler, fetched


def url_params(url):
    return {key: values[0] for key, values in urllib.parse.parse_qs(urllib.parse.urlparse(url).query).items()}


class BaseCase(unittest.TestCase):
    def setUp(self):
        server.CACHE.clear()

    def tearDown(self):
        server.CACHE.clear()


class InitialBehaviorTests(BaseCase):
    def test_initial_url_uses_range(self):
        for timeframe, (interval, range_name) in server.INTERVALS.items():
            params = url_params(server.build_chart_url("NVDA", timeframe, False))
            self.assertEqual(params["interval"], interval)
            self.assertEqual(params["range"], range_name)
            self.assertNotIn("period1", params)
            self.assertEqual(params["events"], "div,splits")
            self.assertEqual(params["includePrePost"], "false")

    def test_refresh_url_uses_short_range(self):
        params = url_params(server.build_chart_url("NVDA", "1m", True, refresh=True))
        self.assertEqual(params["range"], "1d")
        self.assertEqual(params["includePrePost"], "true")

    def test_initial_request_has_no_pagination_and_legacy_cache_key(self):
        stamps = [1_792_000_000 + 86_400 * index for index in range(3)]
        handler, fetched = request("symbol=NVDA&timeframe=1D", yahoo_payload(stamps))
        self.assertEqual(handler.status, 200)
        body = handler.body()
        self.assertNotIn("pagination", body)
        self.assertEqual(len(body["bars"]), 3)
        self.assertEqual(body["source"], "Yahoo Finance")
        self.assertTrue(body["delayed"])
        self.assertEqual(body["dataStatus"], "delayed")
        self.assertEqual(body["previousClose"], 101.0)
        self.assertEqual(url_params(fetched[0])["range"], "5y")
        self.assertIn("chart:NVDA:1D:regular:history", server.CACHE)

    def test_blank_parameters_keep_parse_qs_semantics(self):
        query = server.parse_chart_query("symbol=NVDA&timeframe=&session=&refresh=")
        self.assertEqual(query, {"symbol": ["NVDA"]})
        self.assertEqual(server.parse_chart_query("symbol=NVDA&before=")["before"], [""])


class BeforeValidationTests(BaseCase):
    def test_valid_before(self):
        self.assertIsNone(server.parse_before(None, NOW))
        self.assertEqual(server.parse_before(["1792000000000"], NOW), 1_792_000_000_000)
        self.assertEqual(server.parse_before([str(NOW + DAY)], NOW), NOW + DAY)

    def test_invalid_before_values(self):
        invalid = ["", " 1", "1 ", "+1", "-1", "0", "00", "1.5", "1e12", "abc", "１２３", "12345678901234567", str(NOW + DAY + 1)]
        for raw in invalid:
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                server.parse_before([raw], NOW)
        with self.assertRaises(ValueError):
            server.parse_before(["1", "2"], NOW)

    def test_handler_rejects_invalid_before_with_400(self):
        for query in (
            "symbol=NVDA&timeframe=1D&before=",
            "symbol=NVDA&timeframe=1D&before=abc",
            "symbol=NVDA&timeframe=1D&before=-5",
            "symbol=NVDA&timeframe=1D&before=1&before=2",
            f"symbol=NVDA&timeframe=1D&before={NOW + 2 * DAY}",
            "symbol=NVDA&timeframe=1D&before=1792000000000&refresh=1",
        ):
            with self.subTest(query=query):
                handler, fetched = request(query)
                self.assertEqual(handler.status, 400)
                self.assertIn("before", handler.body()["error"])
                self.assertEqual(fetched, [])

    def test_symbol_and_timeframe_still_validated_first(self):
        handler, _ = request("timeframe=1D&before=1792000000000")
        self.assertEqual(handler.status, 400)
        handler, _ = request("symbol=NVDA&timeframe=2h&before=1792000000000")
        self.assertEqual(handler.status, 400)


class WindowPlanTests(unittest.TestCase):
    def test_spans_per_timeframe_without_retention_clamp(self):
        before = NOW - DAY  # recent cursor, inside every retention window
        expected_span_days = {"1m": 7, "5m": 30, "15m": 30, "1h": 180, "1D": 1825, "1W": 3650}
        for timeframe, days in expected_span_days.items():
            with self.subTest(timeframe=timeframe):
                plan = server.plan_history_window(timeframe, before, NOW)
                self.assertFalse(plan["exhausted"])
                self.assertIsNone(plan["limitReason"])
                self.assertEqual(plan["period2"], before // 1000)
                self.assertEqual(plan["period1"], (before - days * DAY) // 1000)
                self.assertEqual(plan["windowStart"], plan["period1"] * 1000)
                self.assertEqual(plan["interval"], server.INTERVALS[timeframe][0])

    def test_period2_rounds_up_for_unaligned_before(self):
        plan = server.plan_history_window("1D", 1_792_000_000_500, NOW)
        self.assertEqual(plan["period2"], 1_792_000_001)

    def test_intraday_retention_clamps_period1(self):
        for timeframe, days in {"1m": 29, "5m": 59, "15m": 59, "1h": 729}.items():
            with self.subTest(timeframe=timeframe):
                before = NOW - (days - 1) * DAY - DAY // 2
                plan = server.plan_history_window(timeframe, before, NOW)
                retention_start = NOW - days * DAY
                self.assertEqual(plan["retentionStart"], retention_start)
                self.assertEqual(plan["limitReason"], "retention_limit")
                self.assertEqual(plan["period1"], retention_start // 1000)
                self.assertGreaterEqual(plan["windowStart"], retention_start)

    def test_cursor_beyond_retention_is_exhausted(self):
        for timeframe in ("1m", "5m", "15m", "1h"):
            with self.subTest(timeframe=timeframe):
                before = NOW - server.INTRADAY_RETENTION_MS[timeframe]
                plan = server.plan_history_window(timeframe, before, NOW)
                self.assertTrue(plan["exhausted"])
                self.assertIsNone(plan["period1"])

    def test_daily_weekly_have_no_retention(self):
        for timeframe in ("1D", "1W"):
            plan = server.plan_history_window(timeframe, 946_684_800_000, NOW)  # 2000-01-01
            self.assertIsNone(plan["retentionStart"])
            self.assertIsNone(plan["limitReason"])

    def test_epoch_floor(self):
        plan = server.plan_history_window("1W", 100 * DAY, NOW)
        self.assertEqual(plan["period1"], 0)
        self.assertEqual(plan["limitReason"], "epoch_floor")

    def test_history_url_uses_periods_and_keeps_session_and_events(self):
        plan = server.plan_history_window("5m", NOW - DAY, NOW)
        params = url_params(server.build_chart_url("BRK.B", "5m", True, plan=plan))
        self.assertEqual(params["period1"], str(plan["period1"]))
        self.assertEqual(params["period2"], str(plan["period2"]))
        self.assertNotIn("range", params)
        self.assertEqual(params["interval"], "5m")
        self.assertEqual(params["includePrePost"], "true")
        self.assertEqual(params["events"], "div,splits")


class CacheKeyTests(BaseCase):
    def test_keys_are_distinct(self):
        keys = {
            server.chart_cache_key("NVDA", "1D", "regular", False, None),
            server.chart_cache_key("NVDA", "1D", "regular", True, None),
            server.chart_cache_key("NVDA", "1D", "regular", False, 1_792_000_000_000),
            server.chart_cache_key("NVDA", "1D", "regular", False, 1_791_000_000_000),
            server.chart_cache_key("NVDA", "1D", "extended", False, 1_792_000_000_000),
        }
        self.assertEqual(len(keys), 5)
        self.assertEqual(server.chart_cache_key("NVDA", "1D", "regular", False, None), "chart:NVDA:1D:regular:history")
        self.assertEqual(server.chart_cache_key("NVDA", "1D", "regular", True, None), "chart:NVDA:1D:regular:refresh")

    def test_pages_do_not_collide_in_handler(self):
        def upstream(url):
            period2 = int(url_params(url)["period2"])
            return yahoo_payload([period2 - 2 * 86_400, period2 - 86_400], first_trade=0)

        first, fetched_a = request("symbol=NVDA&timeframe=1D&before=1792000000000", upstream)
        second, fetched_b = request("symbol=NVDA&timeframe=1D&before=1700000000000", upstream)
        again, fetched_c = request("symbol=NVDA&timeframe=1D&before=1792000000000", upstream)
        self.assertEqual(len(fetched_a) + len(fetched_b), 2)
        self.assertEqual(fetched_c, [])  # served from the cache entry for that cursor
        self.assertNotEqual(first.body()["bars"], second.body()["bars"])
        self.assertEqual(first.body(), again.body())
        self.assertIn("chart:NVDA:1D:regular:before=1792000000000", server.CACHE)
        self.assertIn("chart:NVDA:1D:regular:before=1700000000000", server.CACHE)


class CutoffAndPaginationTests(BaseCase):
    def test_bars_and_events_strictly_older_than_before(self):
        before = 1_792_000_000_000
        stamps = [1_791_900_000, 1_791_950_000, 1_792_000_000, 1_792_050_000]
        events = {
            "dividends": {"a": {"date": 1_791_950_000, "amount": 0.1}, "b": {"date": 1_792_000_000, "amount": 0.1}},
            "splits": {"c": {"date": 1_792_050_000, "numerator": 10, "denominator": 1, "splitRatio": "10:1"}},
        }
        page = server.normalize_chart_payload(yahoo_payload(stamps, events=events), "NVDA", "1D", False, before)
        self.assertEqual([bar["time"] for bar in page["bars"]], [1_791_900_000_000, 1_791_950_000_000])
        self.assertTrue(all(bar["time"] < before for bar in page["bars"]))
        self.assertEqual([event["time"] for event in page["events"]], [1_791_950_000_000])

    def test_unaligned_before_keeps_bar_in_same_second(self):
        page = server.normalize_chart_payload(yahoo_payload([1_792_000_000]), "NVDA", "1D", False, 1_792_000_000_001)
        self.assertEqual(len(page["bars"]), 1)

    def test_handler_page_metadata(self):
        before = 1_792_000_000_000
        stamps = [1_791_800_000, 1_791_900_000, 1_792_000_000]
        handler, fetched = request(f"symbol=NVDA&timeframe=1D&before={before}", yahoo_payload(stamps, first_trade=345_479_400))
        self.assertEqual(handler.status, 200)
        body = handler.body()
        plan = server.plan_history_window("1D", before, NOW)
        self.assertEqual(url_params(fetched[0])["period2"], str(before // 1000))
        self.assertEqual(body["source"], "Yahoo Finance")
        self.assertTrue(body["delayed"])
        self.assertEqual(body["dataStatus"], "delayed")
        self.assertEqual(body["exchange"], "NasdaqGS")
        self.assertEqual(body["previousClose"], 100.0)
        self.assertEqual(body["pagination"], {
            "requestedBefore": before,
            "windowStart": plan["windowStart"],
            "oldestTime": 1_791_800_000_000,
            "count": 2,
            "mayHaveMore": True,
            "nextBefore": 1_791_800_000_000,
            "endReason": None,
            "retentionStart": None,
        })

    def test_first_trade_date_ends_pagination(self):
        before = 1_792_000_000_000
        first_trade = (before - 100 * DAY) // 1000
        handler, _ = request(f"symbol=NVDA&timeframe=1D&before={before}", yahoo_payload([first_trade], first_trade=first_trade))
        pagination = handler.body()["pagination"]
        self.assertFalse(pagination["mayHaveMore"])
        self.assertIsNone(pagination["nextBefore"])
        self.assertEqual(pagination["endReason"], "first_trade_date")

    def test_empty_window_without_listing_date_stops(self):
        handler, _ = request("symbol=NVDA&timeframe=1D&before=1792000000000", yahoo_payload([]))
        pagination = handler.body()["pagination"]
        self.assertIsNone(pagination["oldestTime"])
        self.assertFalse(pagination["mayHaveMore"])
        self.assertEqual(pagination["endReason"], "empty_window")

    def test_empty_window_with_older_listing_may_continue_from_window_start(self):
        handler, _ = request("symbol=NVDA&timeframe=1D&before=1792000000000", yahoo_payload([], first_trade=0))
        pagination = handler.body()["pagination"]
        self.assertTrue(pagination["mayHaveMore"])
        self.assertEqual(pagination["nextBefore"], pagination["windowStart"])

    def test_retention_clamped_page_reports_no_more(self):
        before = NOW - 25 * DAY
        stamps = [(before - DAY) // 1000]
        handler, fetched = request(f"symbol=NVDA&timeframe=1m&session=extended&before={before}", yahoo_payload(stamps))
        body = handler.body()
        params = url_params(fetched[0])
        self.assertEqual(params["period1"], str((NOW - 29 * DAY) // 1000))
        self.assertEqual(params["includePrePost"], "true")
        self.assertEqual(body["sessionMode"], "extended")
        self.assertEqual(len(body["bars"]), 1)
        self.assertFalse(body["pagination"]["mayHaveMore"])
        self.assertEqual(body["pagination"]["endReason"], "retention_limit")

    def test_cursor_beyond_retention_skips_upstream(self):
        before = NOW - 40 * DAY
        handler, fetched = request(f"symbol=NVDA&timeframe=1m&before={before}")
        self.assertEqual(fetched, [])
        self.assertEqual(handler.status, 200)
        body = handler.body()
        self.assertEqual(body["bars"], [])
        self.assertTrue(body["delayed"])
        self.assertEqual(body["source"], "Yahoo Finance")
        self.assertEqual(body["pagination"]["requestedBefore"], before)
        self.assertFalse(body["pagination"]["mayHaveMore"])
        self.assertEqual(body["pagination"]["endReason"], "retention_limit")

    def test_upstream_error_returns_502(self):
        payload = {"chart": {"result": None, "error": {"description": "Data doesn't exist"}}}
        handler, _ = request("symbol=NVDA&timeframe=1D&before=1792000000000", payload)
        self.assertEqual(handler.status, 502)
        self.assertNotIn("chart:NVDA:1D:regular:before=1792000000000", server.CACHE)


if __name__ == "__main__":
    unittest.main()
