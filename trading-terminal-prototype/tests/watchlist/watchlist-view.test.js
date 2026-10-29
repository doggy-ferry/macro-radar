import test from "node:test";
import assert from "node:assert/strict";
import {
  escapeWatchlistHtml, selectWatchlistQuotes, watchlistEntryFromSymbol, watchlistQuoteRequest, watchlistRowHtml,
} from "../../src/watchlist/watchlist-view.js";
import { WATCHLIST_STORAGE_KEY, loadWatchlist, saveWatchlist } from "../../src/watchlist/watchlist-storage.js";
import { WatchlistError, addWatchlistEntry, createWatchlist, removeWatchlistEntry } from "../../src/watchlist/watchlist.js";

const entry = (code, extra = {}) => ({ code, name: `${code} name`, exchange: "NASDAQ", ...extra });
const listOf = (...codes) => createWatchlist(codes.map((code) => entry(code)));
const identity = (code) => code;
const formatPrice = (value) => value.toFixed(2);

class MemoryStorage {
  constructor(faults = {}) { this.map = new Map(); this.faults = faults; }
  getItem(key) { return this.map.has(key) ? this.map.get(key) : null; }
  setItem(key, value) { if (this.faults.set?.(key)) throw new Error("quota"); this.map.set(key, String(value)); }
  removeItem(key) { this.map.delete(key); }
}

test("escapeWatchlistHtml escapes markup and attribute delimiters", () => {
  assert.equal(escapeWatchlistHtml(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
  assert.equal(escapeWatchlistHtml(undefined), "");
});

test("watchlistEntryFromSymbol keeps metadata and drops price/change", () => {
  const result = watchlistEntryFromSymbol({ code: "MSFT", name: "Microsoft", exchange: "NASDAQ", type: "EQUITY", price: 410.5, change: 1.2, previousClose: 400, quoteUpdatedAt: 1, quotePlaceholder: false });
  assert.deepEqual({ ...result }, { code: "MSFT", name: "Microsoft", exchange: "NASDAQ", type: "EQUITY" });
  assert.ok(Object.isFrozen(result));
});

test("watchlistEntryFromSymbol keeps providerCode and aliases, falls back for missing name/exchange", () => {
  assert.deepEqual({ ...watchlistEntryFromSymbol({ code: "OIL", providerCode: "CL=F", aliases: "原油", type: "" }) },
    { code: "OIL", providerCode: "CL=F", name: "OIL", exchange: "US", aliases: "原油" });
});

test("watchlistEntryFromSymbol rejects invalid metadata explicitly", () => {
  assert.throws(() => watchlistEntryFromSymbol({ code: "BAD CODE", name: "x", exchange: "y" }), WatchlistError);
  assert.throws(() => watchlistEntryFromSymbol({ name: "no code" }), WatchlistError);
  assert.throws(() => watchlistEntryFromSymbol({ code: "X", name: "a\u0000b", exchange: "y" }), WatchlistError);
});

test("dynamic metadata round-trips through storage without any quote fields", () => {
  const storage = new MemoryStorage();
  const added = addWatchlistEntry(listOf("NVDA"), watchlistEntryFromSymbol({ code: "RKLB", name: "Rocket Lab USA, Inc.", exchange: "NasdaqCM", type: "EQUITY", price: 23.4, change: -3.1 }));
  assert.equal(saveWatchlist(storage, added).ok, true);
  const raw = storage.getItem(WATCHLIST_STORAGE_KEY);
  assert.doesNotMatch(raw, /"price"\s*:|"change"\s*:|23\.4/);
  const loaded = loadWatchlist(storage);
  assert.equal(loaded.source, "canonical");
  assert.deepEqual(loaded.watchlist.entries.map((item) => ({ ...item })), [
    { code: "NVDA", name: "NVDA name", exchange: "NASDAQ" },
    { code: "RKLB", name: "Rocket Lab USA, Inc.", exchange: "NasdaqCM", type: "EQUITY" },
  ]);
});

test("save-first: a failed save leaves persisted membership unchanged", () => {
  const storage = new MemoryStorage();
  assert.equal(saveWatchlist(storage, listOf("A", "B")).ok, true);
  storage.faults.set = () => true;
  const result = saveWatchlist(storage, removeWatchlistEntry(listOf("A", "B"), "A"));
  assert.equal(result.ok, false);
  assert.equal(result.watchlist, null);
  storage.faults.set = undefined;
  assert.deepEqual(loadWatchlist(storage).watchlist.entries.map((item) => item.code), ["A", "B"]);
});

test("an empty saved watchlist stays empty and produces no quote request", () => {
  const storage = new MemoryStorage();
  assert.equal(saveWatchlist(storage, createWatchlist([])).ok, true);
  const loaded = loadWatchlist(storage);
  assert.equal(loaded.watchlist.entries.length, 0);
  let calls = 0;
  assert.equal(watchlistQuoteRequest(loaded.watchlist, () => { calls += 1; return "X"; }), null);
  assert.equal(calls, 0);
});

test("watchlistQuoteRequest maps to provider codes in order without duplicates", () => {
  const watchlist = createWatchlist([entry("A"), entry("OIL", { providerCode: "CL=F" }), entry("B")]);
  const providers = { A: "A", OIL: "CL=F", B: "A" };
  assert.deepEqual(watchlistQuoteRequest(watchlist, (code) => providers[code]), ["A", "CL=F"]);
});

test("selectWatchlistQuotes drops quotes for symbols removed while the request was in flight", () => {
  const requestedWith = listOf("A", "B", "C");
  assert.deepEqual(watchlistQuoteRequest(requestedWith, identity), ["A", "B", "C"]);
  const atResponse = removeWatchlistEntry(requestedWith, "B");
  const quotes = [{ symbol: "A", price: 1 }, { symbol: "B", price: 2 }, { symbol: "C", price: 3 }];
  assert.deepEqual(selectWatchlistQuotes(atResponse, quotes, identity).map((item) => item.code), ["A", "C"]);
  assert.deepEqual(selectWatchlistQuotes(createWatchlist([]), quotes, identity), []);
});

test("selectWatchlistQuotes maps provider symbols back to watchlist codes and ignores malformed quotes", () => {
  const watchlist = createWatchlist([entry("OIL", { providerCode: "CL=F" })]);
  const provider = (code) => (code === "OIL" ? "CL=F" : code);
  const accepted = selectWatchlistQuotes(watchlist, [null, { price: 1 }, { symbol: "CL=F", price: 80 }, { symbol: "ZZ", price: 5 }], provider);
  assert.deepEqual(accepted.map(({ code, quote }) => [code, quote.price]), [["OIL", 80]]);
  assert.deepEqual(selectWatchlistQuotes(watchlist, undefined, provider), []);
});

test("watchlistRowHtml escapes remote metadata in text and attributes", () => {
  const html = watchlistRowHtml({ code: `X"><b>`, name: `<script>alert(1)</script>`, price: 1, change: 0 }, { index: 0, count: 1, active: false, editing: false, formatPrice });
  assert.doesNotMatch(html, /<script>|<b>|"><b>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /data-symbol="X&quot;&gt;&lt;b&gt;"/);
  const editing = watchlistRowHtml({ code: `<i>`, name: "n" }, { index: 0, count: 1, active: false, editing: true, formatPrice });
  assert.doesNotMatch(editing, /<i>/);
});

test("watchlistRowHtml shows placeholders instead of fabricated prices", () => {
  const html = watchlistRowHtml({ code: "RKLB", name: "Rocket Lab", price: 100, change: 0, quotePlaceholder: true }, { index: 0, count: 1, active: false, editing: false, formatPrice });
  assert.doesNotMatch(html, /100\.00|0\.00%/);
  assert.equal((html.match(/—/g) || []).length, 2);
  const quoted = watchlistRowHtml({ code: "A", name: "A", price: 12.5, change: -1.234 }, { index: 0, count: 1, active: true, editing: false, formatPrice });
  assert.match(quoted, /12\.50/);
  assert.match(quoted, /class="negative">-1\.23%/);
  assert.match(quoted, /aria-current="true"/);
});

test("watchlistRowHtml edit mode renders labelled controls disabled at the boundaries", () => {
  const row = (index, count) => watchlistRowHtml({ code: "A", name: "A" }, { index, count, active: false, editing: true, formatPrice });
  const first = row(0, 3), middle = row(1, 3), last = row(2, 3), only = row(0, 1);
  assert.match(first, /data-watchlist-action="up"[^>]*disabled/);
  assert.doesNotMatch(first, /data-watchlist-action="down"[^>]*disabled/);
  assert.doesNotMatch(middle, /disabled/);
  assert.match(last, /data-watchlist-action="down"[^>]*disabled/);
  assert.match(only, /data-watchlist-action="up"[^>]*disabled/);
  assert.match(only, /data-watchlist-action="down"[^>]*disabled/);
  assert.match(first, /aria-label="从自选列表移除 A"/);
  assert.doesNotMatch(first, /<button[^>]*class="watchlist-row/, "edit rows must not nest buttons inside a button");
});
