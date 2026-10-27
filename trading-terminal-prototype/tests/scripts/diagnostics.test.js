import test from "node:test";
import assert from "node:assert/strict";
import { clampLine, countSourceLines, lineRange, locateDiagnostic, parseDiagnosticLine } from "../../src/scripts/diagnostics.js";

const slice = (source, range) => source.slice(range.start, range.end);

test("parseDiagnosticLine reads the leading compiler line prefix", () => {
  assert.equal(parseDiagnosticLine("第 12 行：未知变量 foo"), 12);
  assert.equal(parseDiagnosticLine("第1行：x"), 1);
  assert.equal(parseDiagnosticLine("第 3 行:half-width colon"), 3);
  assert.equal(parseDiagnosticLine("  第 7 行 ： spaced"), 7);
  assert.equal(parseDiagnosticLine("第 2 行：第 9 行：nested keeps the outer line"), 2);
});

test("parseDiagnosticLine rejects malformed or line-less messages", () => {
  for (const message of [
    "脚本至少需要一条 plot(...) 语句",
    "",
    "第 0 行：zero is not a line",
    "第 -1 行：negative",
    "第 1.5 行：fraction",
    "第 abc 行：not a number",
    "第 12 行 missing colon",
    "错误：第 12 行：not at the start",
    "第 9999999999 行：too many digits",
    "Line 12: english",
  ]) assert.equal(parseDiagnosticLine(message), null, message);
  for (const value of [null, undefined, 12, {}, ["第 1 行：x"]]) assert.equal(parseDiagnosticLine(value), null);
});

test("countSourceLines matches the compiler split for LF, CRLF and empty sources", () => {
  assert.equal(countSourceLines(""), 1);
  assert.equal(countSourceLines("a"), 1);
  assert.equal(countSourceLines("a\nb"), 2);
  assert.equal(countSourceLines("a\n"), 2);
  assert.equal(countSourceLines("a\r\nb\r\n"), 3);
  assert.equal(countSourceLines("a\rb"), 1);
  assert.equal(countSourceLines("\n\n"), 3);
  for (const source of ["", "x", "a\r\nb\nc\r\n", "\n\n"]) assert.equal(countSourceLines(source), source.split(/\r?\n/).length);
  assert.throws(() => countSourceLines(null), TypeError);
});

test("clampLine keeps lines inside the source and rejects non-numbers", () => {
  assert.equal(clampLine(3, 5), 3);
  assert.equal(clampLine(0, 5), 1);
  assert.equal(clampLine(-4, 5), 1);
  assert.equal(clampLine(99, 5), 5);
  assert.equal(clampLine(2.9, 5), 2);
  assert.equal(clampLine(Infinity, 5), 5);
  assert.equal(clampLine(-Infinity, 5), 1);
  assert.equal(clampLine(4, 0), 1);
  assert.equal(clampLine(4, Number.NaN), 1);
  assert.equal(clampLine(Number.NaN, 5), null);
  assert.equal(clampLine("3", 5), null);
  assert.equal(clampLine(null, 5), null);
});

test("lineRange covers first, middle and last LF lines", () => {
  const source = "alpha\nbeta\ngamma";
  assert.deepEqual(lineRange(source, 1), { line: 1, start: 0, end: 5 });
  assert.equal(slice(source, lineRange(source, 2)), "beta");
  assert.deepEqual(lineRange(source, 3), { line: 3, start: 11, end: 16 });
  assert.equal(slice(source, lineRange(source, 3)), "gamma");
});

test("lineRange excludes CR from CRLF line endings", () => {
  const source = "alpha\r\nbeta\r\ngamma\r\n";
  assert.deepEqual(lineRange(source, 1), { line: 1, start: 0, end: 5 });
  assert.deepEqual(lineRange(source, 2), { line: 2, start: 7, end: 11 });
  assert.equal(slice(source, lineRange(source, 3)), "gamma");
  assert.deepEqual(lineRange(source, 4), { line: 4, start: 20, end: 20 });
  assert.equal(lineRange(source, 5), null);
});

test("lineRange keeps a lone CR inside the line like the compiler does", () => {
  const source = "a\rb\nc\r";
  assert.equal(slice(source, lineRange(source, 1)), "a\rb");
  assert.equal(slice(source, lineRange(source, 2)), "c\r");
});

test("lineRange handles empty sources and blank lines", () => {
  assert.deepEqual(lineRange("", 1), { line: 1, start: 0, end: 0 });
  assert.equal(lineRange("", 2), null);
  assert.deepEqual(lineRange("a\n\nb", 2), { line: 2, start: 2, end: 2 });
  assert.deepEqual(lineRange("a\n", 2), { line: 2, start: 2, end: 2 });
});

test("lineRange returns null for out-of-range or invalid lines instead of guessing", () => {
  const source = "a\nb";
  for (const line of [0, -1, 3, 1.5, Number.NaN, Infinity, "1", null]) assert.equal(lineRange(source, line), null, String(line));
  assert.throws(() => lineRange(undefined, 1), TypeError);
});

test("locateDiagnostic resolves compiler messages against their source", () => {
  const source = "indicator(\"x\")\r\nfoo = bar(\r\nplot(close)";
  const location = locateDiagnostic(source, "第 2 行：括号不匹配");
  assert.deepEqual(location, { line: 2, start: 16, end: 26 });
  assert.equal(slice(source, location), "foo = bar(");
  assert.equal(locateDiagnostic(source, "第 4 行：stale message"), null);
  assert.equal(locateDiagnostic(source, "脚本至少需要一条 plot(...) 语句"), null);
  assert.equal(locateDiagnostic("", "第 1 行：empty").start, 0);
});

test("results are deterministic, frozen and leave inputs untouched", () => {
  const source = "x = 1\r\ny = 2";
  const first = lineRange(source, 2), second = lineRange(source, 2);
  assert.deepEqual(first, second);
  assert.ok(Object.isFrozen(first));
  assert.equal(source, "x = 1\r\ny = 2");
});

test("long sources resolve the last line exactly", () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `v${i} = close`);
  const source = lines.join("\r\n");
  assert.equal(countSourceLines(source), 5000);
  assert.equal(slice(source, lineRange(source, 5000)), "v4999 = close");
  assert.equal(lineRange(source, 5001), null);
});
