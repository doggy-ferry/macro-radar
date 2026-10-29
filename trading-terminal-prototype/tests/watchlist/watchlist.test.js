import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_WATCHLIST, WATCHLIST_ERRORS, WATCHLIST_FIELD_LIMITS, WATCHLIST_LIMIT, WATCHLIST_VERSION, WatchlistError,
  addWatchlistEntry, createDefaultWatchlist, createWatchlist, hasWatchlistEntry, moveWatchlistEntry,
  normalizeWatchlist, normalizeWatchlistEntry, removeWatchlistEntry, watchlistCodes,
} from "../../src/watchlist/watchlist.js";

const E = WATCHLIST_ERRORS;
const DEFAULT_CODES = ["NVDA", "QQQ", "SPY", "TSLA", "AAPL", "CL=F", "BZ=F", "GC=F", "SI=F", "NG=F"];
const entry = (code, extra = {}) => ({ code, name: `${code} Inc.`, exchange: "NASDAQ", ...extra });
const listOf = (...codes) => createWatchlist(codes.map((code) => entry(code)));
const codesOf = (watchlist) => watchlist.entries.map((item) => item.code);

function assertDeepFrozen(value, path = "value") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is not frozen`);
  for (const [key, child] of Object.entries(value)) assertDeepFrozen(child, `${path}.${key}`);
}
const throwsCode = (fn, code) => assert.throws(fn, (error) => error instanceof WatchlistError && error.code === code);
const trap = () => { throw new Error("getter must not run"); };

test("default watchlist preserves the original 10 codes, order and metadata", () => {
  const watchlist = createDefaultWatchlist();
  assert.equal(watchlist, DEFAULT_WATCHLIST);
  assert.equal(watchlist.version, WATCHLIST_VERSION);
  assert.deepEqual(codesOf(watchlist), DEFAULT_CODES);
  assert.deepEqual(watchlist.entries[0], { code: "NVDA", name: "NVIDIA Corporation", exchange: "NASDAQ", type: "股票" });
  assert.deepEqual(watchlist.entries[5], { code: "CL=F", name: "WTI Crude Oil Futures", exchange: "NYMEX", type: "商品期货", aliases: "原油 石油 美油 WTI crude oil" });
  for (const item of watchlist.entries) {
    assert.equal(item.providerCode, undefined);
    assert.equal("price" in item, false);
    assert.equal("change" in item, false);
  }
  assertDeepFrozen(watchlist);
  assert.deepEqual(normalizeWatchlist(JSON.parse(JSON.stringify(watchlist))), watchlist);
});

test("default metadata matches the app symbol catalog", () => {
  const source = readFileSync(new URL("../../app.js", import.meta.url), "utf8");
  for (const item of DEFAULT_WATCHLIST.entries) {
    const line = source.split("\n").find((text) => text.includes(`{ code: ${JSON.stringify(item.code)},`));
    assert.ok(line, `catalog entry for ${item.code}`);
    assert.ok(line.includes(`name: ${JSON.stringify(item.name)}`), `${item.code} name`);
    assert.ok(line.includes(`exchange: ${JSON.stringify(item.exchange)}`), `${item.code} exchange`);
    assert.ok(line.includes(`type: ${JSON.stringify(item.type)}`), `${item.code} type`);
    if (item.aliases) assert.ok(line.includes(`aliases: ${JSON.stringify(item.aliases)}`), `${item.code} aliases`);
  }
});

test("dynamic metadata round-trips and quote fields are dropped", () => {
  const remote = { code: " BTCUSD ", providerCode: "BTC-USD", name: " Bitcoin / U.S. Dollar ", exchange: "CRYPTO", type: "加密货币", aliases: "比特币", price: 107842.6, change: 2.18, quoteUpdatedAt: 1 };
  const normalized = normalizeWatchlistEntry(remote);
  assert.deepEqual(normalized, { code: "BTCUSD", providerCode: "BTC-USD", name: "Bitcoin / U.S. Dollar", exchange: "CRYPTO", type: "加密货币", aliases: "比特币" });
  assert.deepEqual(Object.keys(normalized), ["code", "providerCode", "name", "exchange", "type", "aliases"]);
  const watchlist = addWatchlistEntry(createWatchlist(), remote);
  assert.deepEqual(normalizeWatchlist(JSON.parse(JSON.stringify(watchlist))), watchlist);
  assert.equal(remote.code, " BTCUSD ");
});

test("providerCode equal to code and empty optional fields are omitted", () => {
  const normalized = normalizeWatchlistEntry({ code: "MSFT", providerCode: "MSFT", name: "Microsoft", exchange: "NASDAQ", type: "  ", aliases: "" });
  assert.deepEqual(normalized, { code: "MSFT", name: "Microsoft", exchange: "NASDAQ" });
});

test("codes are case-sensitive and never transformed", () => {
  const watchlist = createWatchlist([entry("abc"), entry("ABC"), entry("^GSPC"), entry("BRK-B")]);
  assert.deepEqual(codesOf(watchlist), ["abc", "ABC", "^GSPC", "BRK-B"]);
  assert.equal(hasWatchlistEntry(watchlist, "Abc"), false);
  assert.equal(hasWatchlistEntry(watchlist, " abc "), true);
});

test("add appends, rejects duplicates without change, and is non-mutating", () => {
  const base = listOf("NVDA", "QQQ");
  const next = addWatchlistEntry(base, entry("MSFT"));
  assert.deepEqual(codesOf(next), ["NVDA", "QQQ", "MSFT"]);
  assert.deepEqual(codesOf(base), ["NVDA", "QQQ"]);
  assertDeepFrozen(next);
  throwsCode(() => addWatchlistEntry(next, entry("QQQ", { name: "Other" })), E.DUPLICATE_CODE);
  throwsCode(() => addWatchlistEntry(next, entry(" MSFT ")), E.DUPLICATE_CODE);
  assert.equal(next.entries[1].name, "QQQ Inc.");
});

test("remove deletes only membership and reports missing codes", () => {
  const base = listOf("NVDA", "QQQ", "SPY");
  const next = removeWatchlistEntry(base, "QQQ");
  assert.deepEqual(codesOf(next), ["NVDA", "SPY"]);
  assert.deepEqual(codesOf(base), ["NVDA", "QQQ", "SPY"]);
  assertDeepFrozen(next);
  throwsCode(() => removeWatchlistEntry(next, "QQQ"), E.NOT_FOUND);
  throwsCode(() => removeWatchlistEntry(next, "qqq"), E.NOT_FOUND);
  throwsCode(() => removeWatchlistEntry(next, ""), E.INVALID_ARGUMENT);
  throwsCode(() => removeWatchlistEntry(next, 1), E.INVALID_ARGUMENT);
});

test("move reorders and enforces boundaries", () => {
  const base = listOf("A", "B", "C", "D");
  assert.deepEqual(codesOf(moveWatchlistEntry(base, "C", 1)), ["A", "C", "B", "D"]);
  assert.deepEqual(codesOf(moveWatchlistEntry(base, "B", 2)), ["A", "C", "B", "D"]);
  assert.deepEqual(codesOf(moveWatchlistEntry(base, "A", 3)), ["B", "C", "D", "A"]);
  assert.deepEqual(codesOf(moveWatchlistEntry(base, "D", 0)), ["D", "A", "B", "C"]);
  assert.deepEqual(codesOf(moveWatchlistEntry(base, "B", 1)), ["A", "B", "C", "D"]);
  assert.deepEqual(codesOf(base), ["A", "B", "C", "D"]);
  assertDeepFrozen(moveWatchlistEntry(base, "C", 1));
  throwsCode(() => moveWatchlistEntry(base, "A", -1), E.OUT_OF_RANGE);
  throwsCode(() => moveWatchlistEntry(base, "D", 4), E.OUT_OF_RANGE);
  throwsCode(() => moveWatchlistEntry(base, "Z", 0), E.NOT_FOUND);
  throwsCode(() => moveWatchlistEntry(base, "A", 1.5), E.INVALID_ARGUMENT);
  throwsCode(() => moveWatchlistEntry(base, "A", "1"), E.INVALID_ARGUMENT);
});

test("empty list is valid for every operation", () => {
  const empty = removeWatchlistEntry(listOf("A"), "A");
  assert.deepEqual(empty, { version: 1, entries: [] });
  assertDeepFrozen(empty);
  assert.deepEqual(watchlistCodes(empty), []);
  assert.equal(hasWatchlistEntry(empty, "A"), false);
  throwsCode(() => moveWatchlistEntry(empty, "A", 0), E.NOT_FOUND);
  assert.deepEqual(codesOf(addWatchlistEntry(empty, entry("A"))), ["A"]);
  assert.deepEqual(normalizeWatchlist({ version: 1, entries: [] }), empty);
});

test("capacity is limited to 100 and checked before reading elements", () => {
  const codes = Array.from({ length: WATCHLIST_LIMIT }, (_, index) => `S${index}`);
  const full = listOf(...codes);
  assert.equal(full.entries.length, 100);
  throwsCode(() => addWatchlistEntry(full, entry("EXTRA")), E.CAPACITY_EXCEEDED);
  throwsCode(() => addWatchlistEntry(full, entry("S0")), E.DUPLICATE_CODE);
  const oversized = new Array(WATCHLIST_LIMIT + 1);
  for (let index = 0; index <= WATCHLIST_LIMIT; index += 1) Object.defineProperty(oversized, index, { get: trap, enumerable: true });
  throwsCode(() => normalizeWatchlist({ version: 1, entries: oversized }), E.CAPACITY_EXCEEDED);
  throwsCode(() => normalizeWatchlist({ version: 1, entries: { length: 1e9 } }), E.INVALID_WATCHLIST);
});

test("duplicate codes in stored data are rejected rather than deduplicated", () => {
  throwsCode(() => normalizeWatchlist({ version: 1, entries: [entry("A"), entry(" A ")] }), E.DUPLICATE_CODE);
});

test("version and shape are validated", () => {
  throwsCode(() => normalizeWatchlist({ version: 2, entries: [] }), E.UNSUPPORTED_VERSION);
  throwsCode(() => normalizeWatchlist({ version: "1", entries: [] }), E.INVALID_WATCHLIST);
  throwsCode(() => normalizeWatchlist({ entries: [] }), E.INVALID_WATCHLIST);
  throwsCode(() => normalizeWatchlist({ version: 1 }), E.INVALID_WATCHLIST);
  throwsCode(() => normalizeWatchlist(null), E.INVALID_WATCHLIST);
  throwsCode(() => normalizeWatchlist([]), E.INVALID_WATCHLIST);
  throwsCode(() => normalizeWatchlist({ version: 1, entries: "NVDA" }), E.INVALID_WATCHLIST);
  throwsCode(() => normalizeWatchlist({ version: 1, entries: [null] }), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlist({ version: 1, entries: ["NVDA"] }), E.INVALID_ENTRY);
  // eslint-disable-next-line no-sparse-arrays
  throwsCode(() => normalizeWatchlist({ version: 1, entries: [entry("A"), , entry("B")] }), E.INVALID_WATCHLIST);
  const extra = [entry("A")]; extra.foo = 1;
  throwsCode(() => normalizeWatchlist({ version: 1, entries: extra }), E.INVALID_WATCHLIST);
  class Fake extends Array {}
  throwsCode(() => normalizeWatchlist({ version: 1, entries: Fake.from([entry("A")]) }), E.INVALID_WATCHLIST);
});

test("unknown data fields are dropped consistently at both levels", () => {
  const normalized = normalizeWatchlist({ version: 1, entries: [entry("A", { color: "#fff", nested: { deep: true } })], future: { x: 1 } });
  assert.deepEqual(normalized, { version: 1, entries: [{ code: "A", name: "A Inc.", exchange: "NASDAQ" }] });
  assert.deepEqual(Object.keys(normalized), ["version", "entries"]);
});

test("required fields and text constraints are enforced", () => {
  throwsCode(() => normalizeWatchlistEntry({ name: "x", exchange: "y" }), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry({ code: "A", exchange: "y" }), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry({ code: "A", name: "x" }), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry(entry("   ")), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry(entry("A B")), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry(entry("A", { providerCode: "A B" })), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry(entry(42)), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry(entry("A", { name: 5 })), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry(entry("A", { type: null })), E.INVALID_ENTRY);
  for (const [field, max] of Object.entries(WATCHLIST_FIELD_LIMITS)) {
    const ok = field === "code" ? entry("X".repeat(max)) : entry("A", { [field]: "X".repeat(max) });
    assert.doesNotThrow(() => normalizeWatchlistEntry(ok), field);
    const tooLong = field === "code" ? entry("X".repeat(max + 1)) : entry("A", { [field]: "X".repeat(max + 1) });
    throwsCode(() => normalizeWatchlistEntry(tooLong), E.INVALID_ENTRY);
  }
  // Surrounding whitespace does not count toward the limit.
  assert.equal(normalizeWatchlistEntry(entry("A", { name: `  ${"N".repeat(120)}  ` })).name.length, 120);
});

test("control characters and lone surrogates are rejected; valid pairs accepted", () => {
  for (const bad of ["a\u0000b", "a\nb", "a\u001fb", "a\u007fb", "a\u0085b", "a b", "a b", "\ud800", "x\udc00y", "\udc00\ud800"]) {
    throwsCode(() => normalizeWatchlistEntry(entry("A", { name: bad })), E.INVALID_ENTRY);
    throwsCode(() => normalizeWatchlistEntry(entry("A", { aliases: bad })), E.INVALID_ENTRY);
  }
  throwsCode(() => normalizeWatchlistEntry(entry("A\ud800")), E.INVALID_ENTRY);
  assert.equal(normalizeWatchlistEntry(entry("A", { name: "比特币 🚀" })).name, "比特币 🚀");
  throwsCode(() => hasWatchlistEntry(listOf("A"), "A\u0000"), E.INVALID_ARGUMENT);
});

test("hostile inputs: accessors, symbols and prototypes are rejected without invoking getters", () => {
  const getterEntry = Object.defineProperty({ name: "x", exchange: "y" }, "code", { get: trap, enumerable: true });
  throwsCode(() => normalizeWatchlistEntry(getterEntry), E.INVALID_ENTRY);
  const unknownGetter = Object.defineProperty(entry("A"), "price", { get: trap, enumerable: true });
  throwsCode(() => normalizeWatchlistEntry(unknownGetter), E.INVALID_ENTRY);
  const hiddenGetter = Object.defineProperty(entry("A"), "secret", { get: trap, enumerable: false });
  throwsCode(() => normalizeWatchlistEntry(hiddenGetter), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry({ ...entry("A"), [Symbol("x")]: 1 }), E.INVALID_ENTRY);
  const watchlistGetter = Object.defineProperty({ version: 1 }, "entries", { get: trap, enumerable: true });
  throwsCode(() => normalizeWatchlist(watchlistGetter), E.INVALID_WATCHLIST);
  const elementGetter = [entry("A")];
  Object.defineProperty(elementGetter, 0, { get: trap });
  throwsCode(() => normalizeWatchlist({ version: 1, entries: elementGetter }), E.INVALID_WATCHLIST);
  throwsCode(() => normalizeWatchlistEntry(Object.create(entry("A"))), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry(new (class { constructor() { Object.assign(this, entry("A")); } })()), E.INVALID_ENTRY);
  throwsCode(() => normalizeWatchlistEntry(new Map()), E.INVALID_ENTRY);
  // Null-prototype objects are plain data.
  assert.equal(normalizeWatchlistEntry(Object.assign(Object.create(null), entry("A"))).code, "A");
});

test("prototype pollution keys are dropped and never reach the output prototype", () => {
  const parsed = JSON.parse('{"version":1,"entries":[{"code":"A","name":"n","exchange":"e","__proto__":{"polluted":true},"constructor":{"prototype":{"x":1}}}],"__proto__":{"bad":1}}');
  const normalized = normalizeWatchlist(parsed);
  assert.equal(Object.getPrototypeOf(normalized.entries[0]), Object.prototype);
  assert.equal(normalized.entries[0].polluted, undefined);
  assert.equal(Object.hasOwn(normalized.entries[0], "constructor"), false);
  assert.equal(normalized.bad, undefined);
  assert.equal({}.polluted, undefined);
});

test("proxy traps that throw are converted to explicit WatchlistError", () => {
  const hostile = new Proxy({}, { ownKeys: () => { throw new Error("trap"); }, getPrototypeOf: () => Object.prototype });
  throwsCode(() => normalizeWatchlist(hostile), E.INVALID_WATCHLIST);
  throwsCode(() => normalizeWatchlistEntry(hostile), E.INVALID_ENTRY);
  throwsCode(() => addWatchlistEntry(createWatchlist(), hostile), E.INVALID_ENTRY);
});

test("operations validate their watchlist argument", () => {
  const forged = { version: 1, entries: [entry("A"), entry("A")] };
  throwsCode(() => addWatchlistEntry(forged, entry("B")), E.DUPLICATE_CODE);
  throwsCode(() => removeWatchlistEntry({ version: 9, entries: [] }, "A"), E.UNSUPPORTED_VERSION);
  throwsCode(() => watchlistCodes(null), E.INVALID_WATCHLIST);
});

test("outputs share no references with inputs", () => {
  const input = { version: 1, entries: [entry("A"), entry("B")] };
  const normalized = normalizeWatchlist(input);
  assert.notEqual(normalized.entries, input.entries);
  assert.notEqual(normalized.entries[0], input.entries[0]);
  input.entries[0].name = "changed";
  input.entries.push(entry("C"));
  assert.equal(normalized.entries[0].name, "A Inc.");
  assert.equal(normalized.entries.length, 2);
  const codes = watchlistCodes(normalized);
  assert.ok(Object.isFrozen(codes));
});
