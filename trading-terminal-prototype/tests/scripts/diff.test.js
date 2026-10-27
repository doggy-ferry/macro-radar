import test from "node:test";
import assert from "node:assert/strict";
import { DIFF_DEFAULTS, diffScriptSources, splitSourceLines } from "../../src/scripts/diff.js";

const lines = (...items) => items.join("\n");
const shape = (result) => result.rows.map((row) => row.type === "skip" ? `~${row.count}` : `${{ add: "+", remove: "-", same: " " }[row.type]}${row.text}`);

test("splitSourceLines normalizes CRLF/CR and ignores one trailing newline", () => {
  assert.deepEqual(splitSourceLines(""), []);
  assert.deepEqual(splitSourceLines("a"), ["a"]);
  assert.deepEqual(splitSourceLines("a\n"), ["a"]);
  assert.deepEqual(splitSourceLines("a\n\n"), ["a", ""]);
  assert.deepEqual(splitSourceLines("a\r\nb\rc\n"), ["a", "b", "c"]);
  assert.deepEqual(splitSourceLines("\n"), [""]);
  assert.throws(() => splitSourceLines(null), TypeError);
  assert.throws(() => splitSourceLines(42), TypeError);
});

test("identical sources produce no changes and collapse into a skip row", () => {
  const source = lines("a", "b", "c", "d", "e");
  const result = diffScriptSources(source, source);
  assert.equal(result.identical, true);
  assert.equal(result.added, 0);
  assert.equal(result.removed, 0);
  assert.equal(result.unchanged, 5);
  assert.deepEqual(shape(result), ["~5"]);
  assert.equal(result.truncated, false);
});

test("CRLF and LF versions of the same source are identical", () => {
  const result = diffScriptSources("x = 1\r\ny = 2\r\n", "x = 1\ny = 2");
  assert.equal(result.identical, true);
  assert.equal(result.unchanged, 2);
});

test("both empty sources diff cleanly", () => {
  const result = diffScriptSources("", "");
  assert.equal(result.identical, true);
  assert.deepEqual(result.rows, []);
  assert.equal(result.beforeLines, 0);
  assert.equal(result.afterLines, 0);
});

test("empty before reports every line as added with new line numbers", () => {
  const result = diffScriptSources("", lines("a", "b"));
  assert.equal(result.added, 2);
  assert.equal(result.removed, 0);
  assert.deepEqual(result.rows.map((row) => [row.type, row.oldLine, row.newLine]), [["add", null, 1], ["add", null, 2]]);
});

test("empty after reports every line as removed with old line numbers", () => {
  const result = diffScriptSources(lines("a", "b"), "");
  assert.equal(result.removed, 2);
  assert.equal(result.added, 0);
  assert.deepEqual(result.rows.map((row) => [row.type, row.oldLine, row.newLine]), [["remove", 1, null], ["remove", 2, null]]);
});

test("replaced line shows removal before addition with correct line numbers", () => {
  const result = diffScriptSources(lines("a", "b", "c"), lines("a", "B", "c"));
  assert.deepEqual(shape(result), [" a", "-b", "+B", " c"]);
  assert.deepEqual(result.rows.map((row) => [row.oldLine, row.newLine]), [[1, 1], [2, null], [null, 2], [3, 3]]);
  assert.equal(result.added, 1);
  assert.equal(result.removed, 1);
  assert.equal(result.unchanged, 2);
  assert.equal(result.identical, false);
});

test("insertions and deletions in the middle use a minimal LCS edit", () => {
  const result = diffScriptSources(lines("a", "b", "c", "d", "e"), lines("a", "c", "x", "d", "e", "f"));
  assert.deepEqual(shape(result), [" a", "-b", " c", "+x", " d", " e", "+f"]);
  assert.equal(result.added, 2);
  assert.equal(result.removed, 1);
  assert.equal(result.unchanged, 4);
});

test("unchanged runs beyond the context window are collapsed with accurate positions", () => {
  const before = Array.from({ length: 20 }, (_, i) => `line${i + 1}`);
  const after = before.slice(); after[9] = "changed";
  const result = diffScriptSources(before.join("\n"), after.join("\n"), { context: 2 });
  assert.deepEqual(shape(result), ["~7", " line8", " line9", "-line10", "+changed", " line11", " line12", "~8"]);
  const [head, , , , , , , tail] = result.rows;
  assert.deepEqual([head.oldLine, head.newLine], [1, 1]);
  assert.deepEqual([tail.oldLine, tail.newLine], [13, 13]);
  assert.equal(result.unchanged, 19);
});

test("context 0 shows only changed lines", () => {
  const result = diffScriptSources(lines("a", "b", "c"), lines("a", "x", "c"), { context: 0 });
  assert.deepEqual(shape(result), ["~1", "-b", "+x", "~1"]);
});

test("output is deterministic and frozen; inputs are untouched", () => {
  const before = lines("p", "q", "r", "q", "p"), after = lines("q", "p", "r", "p", "q");
  const first = diffScriptSources(before, after), second = diffScriptSources(before, after);
  assert.deepEqual(first, second);
  assert.equal(before, lines("p", "q", "r", "q", "p"));
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.rows));
  assert.ok(first.rows.every((row) => Object.isFrozen(row)));
  assert.throws(() => { "use strict"; first.rows.push({}); }, TypeError);
});

test("non-string inputs throw instead of producing a fake diff", () => {
  assert.throws(() => diffScriptSources(undefined, "a"), TypeError);
  assert.throws(() => diffScriptSources("a", { source: "a" }), TypeError);
});

test("row cap sets truncated while counts still cover the full diff", () => {
  const before = Array.from({ length: 1000 }, (_, i) => `old${i}`).join("\n");
  const after = Array.from({ length: 1000 }, (_, i) => `new${i}`).join("\n");
  const result = diffScriptSources(before, after, { maxRows: 50 });
  assert.equal(result.truncated, true);
  assert.equal(result.rows.length, 50);
  assert.equal(result.added, 1000);
  assert.equal(result.removed, 1000);
});

test("skip markers count toward the row cap", () => {
  const before = lines("a", "b", "c", "d", "e", "f"), after = lines("a", "b", "c", "d", "e", "F");
  const result = diffScriptSources(before, after, { context: 0, maxRows: 1 });
  assert.deepEqual(shape(result), ["~5"]);
  assert.equal(result.truncated, true);
  assert.equal(result.removed, 1);
  assert.equal(result.added, 1);
});

test("small diffs are not marked truncated or approximate", () => {
  const result = diffScriptSources(lines("a", "b"), lines("a", "c"));
  assert.equal(result.truncated, false);
  assert.equal(result.approximate, false);
  assert.equal(result.clippedLines, 0);
});

test("long lines are clipped for rendering and reported", () => {
  const long = "x".repeat(50);
  const result = diffScriptSources("a", long, { maxLineLength: 10 });
  const addRow = result.rows.find((row) => row.type === "add");
  assert.equal(addRow.text, "x".repeat(10));
  assert.equal(addRow.clipped, true);
  assert.equal(result.clippedLines, 1);
});

test("oversized change regions fall back to an approximate remove/add diff", () => {
  const before = Array.from({ length: 300 }, (_, i) => `a${i}`);
  const after = before.slice().reverse();
  const result = diffScriptSources(["head", ...before, "tail"].join("\n"), ["head", ...after, "tail"].join("\n"), { maxCells: 1000, maxRows: 10_000 });
  assert.equal(result.approximate, true);
  assert.equal(result.removed, 300);
  assert.equal(result.added, 300);
  assert.equal(result.unchanged, 2);
  assert.equal(result.rows[0].text, "head");
  assert.equal(result.rows.at(-1).text, "tail");
});

test("pathological input with default caps stays bounded", () => {
  const before = Array.from({ length: 20_000 }, (_, i) => String(i % 7)).join("\n");
  const after = Array.from({ length: 20_000 }, (_, i) => String((i * 3) % 11)).join("\r\n");
  const result = diffScriptSources(before, after);
  assert.equal(result.approximate, true);
  assert.equal(result.truncated, true);
  assert.ok(result.rows.length <= DIFF_DEFAULTS.maxRows);
  assert.equal(result.added + result.unchanged, 20_000);
  assert.equal(result.removed + result.unchanged, 20_000);
});

test("invalid option values fall back to safe defaults", () => {
  const result = diffScriptSources(lines("a", "b"), lines("a", "c"), { context: Number.NaN, maxRows: -5, maxLineLength: "x" });
  assert.deepEqual(shape(result), [" a"]);
  assert.equal(result.truncated, true);
});
