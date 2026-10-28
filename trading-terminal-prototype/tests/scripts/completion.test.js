import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_COMPLETION_LIMIT, MAX_COMPLETION_LIMIT, MAX_IDENTIFIER_LENGTH, MAX_SCAN_LINE_LENGTH, MAX_SCRIPT_VARIABLES,
  applyCompletion, collectScriptVariables, filterCompletions, findActiveCall, getCompletions, getIdentifierAtCaret, getSignatureHelp,
} from "../../src/scripts/completion.js";
import { SCRIPT_COMPLETION_CATALOG, findCallableEntry } from "../../src/scripts/catalog.js";

/** Splits a "|"-marked fixture into source and caret offset. */
function at(marked) {
  const caret = marked.indexOf("|");
  assert.notEqual(caret, -1, "fixture needs a caret marker");
  return { source: marked.slice(0, caret) + marked.slice(caret + 1), caret };
}
const labels = (result) => result.items.map((entry) => entry.label);
const entry = (label) => SCRIPT_COMPLETION_CATALOG.find((item) => item.label === label);

// ---------------------------------------------------------------- identifier

test("getIdentifierAtCaret returns prefix and whole-word replacement range", () => {
  const { source, caret } = at("x = sm|a(close)");
  assert.deepEqual({ ...getIdentifierAtCaret(source, caret) }, { prefix: "sm", start: 4, end: 7, word: "sma" });
  assert.deepEqual({ ...getIdentifierAtCaret("close", 5) }, { prefix: "close", start: 0, end: 5, word: "close" });
  assert.deepEqual({ ...getIdentifierAtCaret("x = input.b", 11) }, { prefix: "input.b", start: 4, end: 11, word: "input.b" });
  assert.deepEqual({ ...getIdentifierAtCaret("x = input.", 10) }, { prefix: "input.", start: 4, end: 10, word: "input." });
  assert.deepEqual({ ...getIdentifierAtCaret("(cl", 3) }, { prefix: "cl", start: 1, end: 3, word: "cl" });
});

test("getIdentifierAtCaret rejects non-identifier positions", () => {
  for (const marked of ["|", "x = |", "x = 12|", "x = 1.5|", "x = 1abc|", "x = .5|", "x = a.b.c|", "x = (|", 'x = "|', "x = cl |"]) {
    const { source, caret } = at(marked);
    assert.equal(getIdentifierAtCaret(source, caret), null, marked);
  }
  for (const caret of [-1, 4, 1.5, NaN, "1", null]) assert.equal(getIdentifierAtCaret("abc", caret), null, String(caret));
  for (const source of [null, undefined, 42, ["abc"]]) assert.equal(getIdentifierAtCaret(source, 0), null);
});

test("getIdentifierAtCaret handles Unicode neighbours and surrogate pairs", () => {
  assert.equal(getIdentifierAtCaret("价格cl", 4), null, "glued to CJK letters");
  assert.equal(getIdentifierAtCaret("𠮷cl", 4), null, "glued to an astral letter");
  assert.equal(getIdentifierAtCaret("éclose", 6), null, "glued to accented letter");
  assert.deepEqual({ ...getIdentifierAtCaret("“cl", 3) }, { prefix: "cl", start: 1, end: 3, word: "cl" }, "punctuation is a boundary");
  assert.deepEqual({ ...getIdentifierAtCaret("😀 cl", 5) }, { prefix: "cl", start: 3, end: 5, word: "cl" });
  assert.deepEqual({ ...getIdentifierAtCaret("x = cl价", 6) }, { prefix: "cl", start: 4, end: 6, word: "cl" }, "word stops before CJK");
});

test("getIdentifierAtCaret works across LF and CRLF lines", () => {
  const source = "a = 1\r\nb = cl\r\n";
  assert.deepEqual({ ...getIdentifierAtCaret(source, 13) }, { prefix: "cl", start: 11, end: 13, word: "cl" });
  assert.equal(getIdentifierAtCaret(source, 15), null, "start of empty last line");
  assert.equal(getIdentifierAtCaret("ab\ncd", 3), null, "caret at line start");
});

test("getIdentifierAtCaret bounds identifier length", () => {
  const long = "a".repeat(MAX_IDENTIFIER_LENGTH + 1);
  assert.equal(getIdentifierAtCaret(long, long.length), null);
  const max = "a".repeat(MAX_IDENTIFIER_LENGTH);
  assert.equal(getIdentifierAtCaret(max, max.length).prefix, max);
  const huge = "x".repeat(200000);
  assert.equal(getIdentifierAtCaret(huge, 100000), null);
});

// ---------------------------------------------------------------- filtering

test("filterCompletions ranks exact, prefix, boundary substring, substring", () => {
  const result = filterCompletions(SCRIPT_COMPLETION_CATALOG, "low", { limit: 10 });
  assert.deepEqual(result.map((item) => item.label), ["low", "lowest"]);
  assert.deepEqual(filterCompletions(SCRIPT_COMPLETION_CATALOG, "est", { limit: 10 }).map((item) => item.label), ["lowest", "highest"], "substring ties break on length");
  assert.deepEqual(filterCompletions(SCRIPT_COMPLETION_CATALOG, "bool").map((item) => item.label), ["input.bool"], "dot boundary substring");
  const mixed = [{ label: "xab", kind: "a" }, { label: "ab_x", kind: "a" }, { label: "x_ab", kind: "a" }, { label: "AB", kind: "a" }, { label: "abc", kind: "a" }];
  assert.deepEqual(filterCompletions(mixed, "ab", { limit: 10 }).map((item) => item.label), ["AB", "abc", "ab_x", "x_ab", "xab"]);
});

test("filterCompletions is case-insensitive and prefers matching case on ties", () => {
  const entries = [{ label: "Close", kind: "x" }, { label: "close", kind: "x" }, { label: "CLOSE2", kind: "x" }];
  assert.deepEqual(filterCompletions(entries, "CL", { limit: 5 }).map((item) => item.label), ["CLOSE2", "Close", "close"]);
  assert.deepEqual(filterCompletions(entries, "cl", { limit: 5 }).map((item) => item.label), ["close", "Close", "CLOSE2"]);
  assert.deepEqual(filterCompletions(entries, "CLOSE", { limit: 5 }).map((item) => item.label), ["Close", "close", "CLOSE2"], "exact tier beats case");
});

test("filterCompletions honours kindOrder, then length, then code units", () => {
  const entries = [{ label: "beta", kind: "fn" }, { label: "bb", kind: "var" }, { label: "ba", kind: "fn" }];
  assert.deepEqual(filterCompletions(entries, "b", { kindOrder: ["var", "fn"] }).map((item) => item.label), ["bb", "ba", "beta"]);
  assert.deepEqual(filterCompletions(entries, "b").map((item) => item.label), ["ba", "bb", "beta"]);
});

test("filterCompletions bounds the result count and validates input", () => {
  const many = Array.from({ length: 300 }, (_, index) => ({ label: `v${String(index).padStart(3, "0")}`, kind: "variable" }));
  assert.equal(filterCompletions(many, "v").length, DEFAULT_COMPLETION_LIMIT);
  assert.equal(filterCompletions(many, "v", { limit: 1000 }).length, MAX_COMPLETION_LIMIT);
  assert.equal(filterCompletions(many, "v", { limit: 0 }).length, 1);
  assert.equal(filterCompletions(many, "v", { limit: 3.9 }).length, 3);
  assert.equal(filterCompletions(many, "v", { limit: NaN }).length, DEFAULT_COMPLETION_LIMIT);
  assert.deepEqual(filterCompletions(many, "v", { limit: 3 }).map((item) => item.label), ["v000", "v001", "v002"]);
  assert.deepEqual(filterCompletions(null, "a"), []);
  assert.deepEqual(filterCompletions(many, null), []);
  assert.deepEqual(filterCompletions([null, {}, { label: "" }, { label: 3 }, { label: "ab" }], "a").map((item) => item.label), ["ab"]);
  assert.deepEqual(filterCompletions(many, "zz"), []);
  assert.deepEqual(filterCompletions(many, "0"), [], "single-char substring does not match");
});

test("filterCompletions does not mutate inputs and is deterministic", () => {
  const entries = [{ label: "b", kind: "x" }, { label: "a", kind: "x" }];
  const snapshot = JSON.stringify(entries);
  const first = filterCompletions(entries, "", { limit: 5 }), second = filterCompletions(entries, "", { limit: 5 });
  assert.deepEqual(first.map((item) => item.label), ["a", "b"]);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(entries), snapshot);
  assert.equal(first[0], entries[1], "returns the original entry objects");
});

// ---------------------------------------------------------------- active call

test("findActiveCall reports name and zero-based argument index", () => {
  const cases = [
    ["x = sma(|", "sma", 0], ["x = sma(close|", "sma", 0], ["x = sma(close, |", "sma", 1], ["x = sma (close,1|", "sma", 1],
    ["plot(fast, fastColor, 2, |", "plot", 3], ["x = input.bool(\"a\", |", "input.bool", 1],
    ["x = when(a > b, sma(close, 2), |", "when", 2], ["x = when(a, sma(close, |", "sma", 1],
    ["x = sma(close, (1 + 2|", "sma", 1], ["x = sma((a, b), |", "sma", 1], ["x = crossover(fast, slow)|", null, 0],
  ];
  for (const [marked, name, index] of cases) {
    const { source, caret } = at(marked), call = findActiveCall(source, caret);
    if (name === null) { assert.equal(call, null, marked); continue; }
    assert.equal(call?.name, name, marked);
    assert.equal(call.argumentIndex, index, marked);
  }
  const { source, caret } = at("x = sma(close, |");
  const call = findActiveCall(source, caret);
  assert.equal(call.openIndex, 7);
  assert.equal(call.nameStart, 4);
  assert.equal(call.argumentStart, 14);
});

test("findActiveCall ignores parentheses and commas inside strings", () => {
  for (const [marked, index] of [
    ['signal(buy, "a,(b", |', 2], ["signal(buy, 'x)', |", 2], ['signal(buy, "a\\"(,", |', 2], ['signal(buy, "say \\\\", |', 2],
  ]) {
    const { source, caret } = at(marked), call = findActiveCall(source, caret);
    assert.equal(call?.name, "signal", marked);
    assert.equal(call.argumentIndex, index, marked);
    assert.equal(call.inString, false, marked);
  }
  const inside = at('plot(x, "#ff|');
  const call = findActiveCall(inside.source, inside.caret);
  assert.equal(call.name, "plot"); assert.equal(call.argumentIndex, 1); assert.equal(call.inString, true);
});

test("findActiveCall detects named arguments", () => {
  for (const [marked, name] of [['indicator("a", overlay=|', "overlay"], ['indicator("a", overlay = tr|', "overlay"], ['x = input("a", 1, min=1, step=|', "step"]]) {
    const { source, caret } = at(marked);
    assert.equal(findActiveCall(source, caret).argumentName, name, marked);
  }
  for (const marked of ['indicator("a", overl|', "x = when(a == |", "x = when(a >= |"]) {
    const { source, caret } = at(marked);
    assert.equal(findActiveCall(source, caret).argumentName, null, marked);
  }
});

test("findActiveCall tolerates malformed parentheses and comments", () => {
  const cases = [
    ["x = a) + sma(|", "sma", 0], ["x = ))) sma(c, |", "sma", 1], ["x = sma(close, 2)) , |", null], ["x = (((|", null],
    ["x = sma(close, 2) // ema(|", null], ['x = sma("http://a", |', null], ["// plot(|", null],
  ];
  for (const [marked, name, index] of cases) {
    const { source, caret } = at(marked), call = findActiveCall(source, caret);
    if (name === null) { assert.equal(call, null, marked); continue; }
    assert.equal(call.name, name, marked); assert.equal(call.argumentIndex, index, marked);
  }
});

test("findActiveCall is line-local for LF and CRLF and rejects non-call names", () => {
  const crlf = "x = sma(close,\r\n|";
  const { source, caret } = at(crlf);
  assert.equal(findActiveCall(source, caret), null, "previous line's open call does not leak");
  const second = at("a = 1\r\nb = ema(close, |)\r\n");
  assert.equal(findActiveCall(second.source, second.caret).argumentIndex, 1);
  assert.equal(findActiveCall("价格(", 3), null, "non-ASCII callee");
  assert.equal(findActiveCall("x = 价格sma(", 10), null, "callee glued to CJK");
  assert.equal(findActiveCall("x = 1(", 6), null, "numeric callee");
  assert.equal(findActiveCall("", 0), null);
  assert.equal(findActiveCall("abc", 9), null);
  assert.equal(findActiveCall(null, 0), null);
});

test("findActiveCall bounds work on very long lines", () => {
  const longLine = `x = sma(${"a".repeat(MAX_SCAN_LINE_LENGTH)}, `;
  assert.equal(findActiveCall(longLine, longLine.length), null);
  const fits = `x = sma(${"(".repeat(500)}${")".repeat(500)}, `;
  assert.equal(findActiveCall(fits, fits.length).argumentIndex, 1);
  const manyLines = `${"plot(close)\n".repeat(50000)}x = ema(close, `;
  assert.equal(findActiveCall(manyLines, manyLines.length).name, "ema");
});

// ---------------------------------------------------------------- variables

test("collectScriptVariables lists earlier assignments with line numbers", () => {
  const source = "len = input(\"周期\", 14)\r\nfast = ema(close, len) // c\r\nfast = 2\r\nclose = 1\r\n x == y\r\nslow = sma(close, len)";
  const variables = collectScriptVariables(source, source.indexOf("slow"));
  assert.deepEqual(variables.map((item) => [item.label, item.line, item.doc]), [["len", 1, "第 1 行定义的参数输入"], ["fast", 2, "第 2 行定义的变量"]]);
  assert.ok(variables.every((item) => item.kind === "variable" && Object.isFrozen(item)));
  assert.deepEqual(collectScriptVariables(source).map((item) => item.label), ["len", "fast", "slow"]);
  assert.deepEqual(collectScriptVariables(""), []);
  assert.deepEqual(collectScriptVariables(null), []);
  const many = Array.from({ length: MAX_SCRIPT_VARIABLES + 50 }, (_, index) => `v${index} = 1`).join("\n");
  assert.equal(collectScriptVariables(many).length, MAX_SCRIPT_VARIABLES);
});

// ---------------------------------------------------------------- getCompletions

test("getCompletions offers statements only at line start", () => {
  const { source, caret } = at("a = 1\n  pl|");
  const result = getCompletions(source, caret);
  assert.equal(result.context, "statement");
  assert.deepEqual(labels(result), ["plot"]);
  assert.deepEqual(labels(getCompletions("al", 2)), ["alertcondition", "signal"], "prefix matches rank before lower-priority substrings");
  assert.deepEqual(labels(getCompletions("s", 1)), ["signal"], "series and functions are not statements");
  assert.deepEqual({ ...result.range }, { start: 8, end: 10 });
});

test("getCompletions offers input forms only directly after an assignment", () => {
  const assignment = getCompletions("x = in", 6);
  assert.equal(assignment.context, "assignment");
  assert.deepEqual(labels(assignment), ["input", "input.bool", "input.color", "barssince"]);
  assert.deepEqual(labels(getCompletions("x = input.", 10)), ["input.bool", "input.color"]);
  assert.deepEqual(labels(getCompletions("x = 1 + in", 10)), ["barssince"], "input forms stay unavailable while ordinary expression functions may match");
  assert.deepEqual(labels(getCompletions("plot(in", 7)), ["barssince"]);
});

test("getCompletions offers variables, series, functions and booleans in expressions", () => {
  const source = "fast = ema(close, 3)\nfastColor = input.color(\"c\", \"#ffffff\")\nplot(fa";
  const result = getCompletions(source, source.length);
  assert.equal(result.context, "expression");
  assert.deepEqual(labels(result), ["fast", "fastColor", "false"]);
  assert.deepEqual(labels(getCompletions("x = cro", 7)), ["crossover", "crossunder"]);
  assert.deepEqual(labels(getCompletions("x = tr", 6)), ["tr", "true", "atr"]);
  assert.deepEqual(labels(getCompletions("x = sm", 6)), ["sma"]);
  assert.deepEqual(labels(getCompletions("x = h", 5)).slice(0, 3), ["hl2", "high", "highest"], "series before functions, then length");
  const current = getCompletions("total = to", 10);
  assert.deepEqual(labels(current), [], "variable being defined on this line is not offered");
});

test("getCompletions offers plot styles only in plot's fourth argument", () => {
  const style = at('plot(fast, "#ffffff", 2, st|');
  const result = getCompletions(style.source, style.caret);
  assert.equal(result.context, "style");
  assert.deepEqual(labels(result), ["stepline", "histogram"], "prefix before substring; only styles");
  assert.equal(result.items[0].insertText, '"stepline"');
  const nested = at("plot(fast, c, 2, sma(close, li|");
  assert.notEqual(getCompletions(nested.source, nested.caret).context, "style");
  const third = at("plot(fast, c, li|");
  assert.deepEqual(labels(getCompletions(third.source, third.caret)), [], "styles are not offered for the width argument");
});

test("getCompletions offers alert policy literals in their exact arguments", () => {
  const frequency = at('alertcondition(close > open, "涨", "突破", on|');
  const frequencyResult = getCompletions(frequency.source, frequency.caret);
  assert.equal(frequencyResult.context, "frequency");
  assert.deepEqual(labels(frequencyResult), ["once", "once_per_bar"]);
  assert.equal(frequencyResult.items[0].insertText, '"once"');

  const confirmation = at('alertcondition(close > open, "涨", "突破", "once_per_bar", bar|');
  const confirmationResult = getCompletions(confirmation.source, confirmation.caret);
  assert.equal(confirmationResult.context, "confirmation");
  assert.deepEqual(labels(confirmationResult), ["bar_close"]);
  assert.equal(confirmationResult.items[0].insertText, '"bar_close"');

  const wrongArgument = at('alertcondition(close > open, on|');
  assert.notEqual(getCompletions(wrongArgument.source, wrongArgument.caret).context, "frequency");
  const nested = at('alertcondition(close > open, "涨", "突破", when(close > open, on|');
  assert.notEqual(getCompletions(nested.source, nested.caret).context, "frequency");
});

test("getCompletions offers named parameters where the runtime reads them", () => {
  const indicator = at('indicator("a", ov|');
  const overlay = getCompletions(indicator.source, indicator.caret);
  assert.deepEqual(labels(overlay), ["overlay", "crossover"], "named parameter first, substring function after");
  assert.equal(overlay.items[0].kind, "parameter");
  assert.equal(overlay.items[0].insertText, "overlay=");
  const input = at('x = input("a", 1, m|');
  assert.deepEqual(labels(getCompletions(input.source, input.caret)).slice(0, 2), ["max", "min"]);
  const tooEarly = at('x = input("a", m|');
  assert.ok(!labels(getCompletions(tooEarly.source, tooEarly.caret)).includes("min"), "min= is only read from the third argument on");
  const value = at('indicator("a", overlay=tr|');
  assert.deepEqual(labels(getCompletions(value.source, value.caret)), ["tr", "true", "atr"]);
});

test("getCompletions returns null in strings, comments and invalid positions", () => {
  for (const marked of ['signal(buy, "cl|', "x = 1 // cl|", "// pl|", "x = 12|", "|", "x = |"]) {
    const { source, caret } = at(marked);
    assert.equal(getCompletions(source, caret), null, marked);
  }
  const closed = at('signal(buy, "a\\"b", cl|');
  assert.deepEqual(labels(getCompletions(closed.source, closed.caret)), ["close"]);
});

test("getCompletions respects the limit option and freezes results", () => {
  const result = getCompletions("x = a", 5, { limit: 1 });
  assert.equal(result.items.length, 1);
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.items) && Object.isFrozen(result.range));
});

// ---------------------------------------------------------------- signature help

test("getSignatureHelp highlights the active positional parameter", () => {
  const help = getSignatureHelp("x = sma(close, ", 15);
  assert.equal(help.entry.label, "sma");
  assert.equal(help.entry.parameters[help.activeParameter].name, "length");
  assert.equal(help.note, "");
  const plot = at('plot(fast, "#fff", 2, "li|');
  const plotHelp = getSignatureHelp(plot.source, plot.caret);
  assert.equal(plotHelp.entry.parameters[plotHelp.activeParameter].name, "style");
  const upper = getSignatureHelp("x = SMA(close, ", 15);
  assert.equal(upper.entry.label, "sma", "function names are case-insensitive like the runtime");
});

test("getSignatureHelp maps named arguments and explains overflow", () => {
  const overlay = at('indicator("a", overlay=|');
  const overlayHelp = getSignatureHelp(overlay.source, overlay.caret);
  assert.equal(overlayHelp.entry.parameters[overlayHelp.activeParameter].name, "overlay");
  const step = at('x = input("a", 1, min=1, step=|');
  const stepHelp = getSignatureHelp(step.source, step.caret);
  assert.equal(stepHelp.entry.parameters[stepHelp.activeParameter].name, "step");
  const unknown = at('x = input("a", 1, foo=|');
  assert.equal(getSignatureHelp(unknown.source, unknown.caret).activeParameter, -1);
  assert.match(getSignatureHelp(unknown.source, unknown.caret).note, /未知命名参数 foo/);
  const namedOnFunction = at("x = sma(close, length=|");
  assert.match(getSignatureHelp(namedOnFunction.source, namedOnFunction.caret).note, /不接受命名参数/);
  const overflow = at("x = sma(close, 2, |");
  const overflowHelp = getSignatureHelp(overflow.source, overflow.caret);
  assert.equal(overflowHelp.activeParameter, -1);
  assert.match(overflowHelp.note, /参数过多/);
  const optionHint = at('x = input("a", 1, |');
  assert.match(getSignatureHelp(optionHint.source, optionHint.caret).note, /min= max= step=/);
});

test("getSignatureHelp hides for unsupported or misplaced calls", () => {
  for (const marked of [
    "x = foo(|", "x = plot(|", "sma(|", "x = 1 + input(|", "plot(close) // sma(|", "x = (|", 'x = "sma(|', "x = ta.sma(|", "x = math.abs(|", "x = input.int(|",
  ]) {
    const { source, caret } = at(marked);
    assert.equal(getSignatureHelp(source, caret), null, marked);
  }
  assert.equal(getSignatureHelp("plot(foo(|", 9), null, "innermost unknown call wins");
  assert.equal(getSignatureHelp("", 0), null);
  assert.equal(getSignatureHelp("plot(", 99), null);
});

// ---------------------------------------------------------------- applyCompletion

test("applyCompletion inserts snippets and places the caret", () => {
  const source = "x = sm";
  const result = applyCompletion(source, { start: 4, end: 6 }, entry("sma"));
  assert.deepEqual({ ...result, replacement: { ...result.replacement } }, { source: "x = sma()", selectionStart: 8, selectionEnd: 8, replacement: { start: 4, end: 6, text: "sma()" } });
  assert.equal(source, "x = sm");
  const indicator = applyCompletion("ind", { start: 0, end: 3 }, entry("indicator"));
  assert.equal(indicator.source, 'indicator("")');
  assert.equal(indicator.selectionStart, 11);
  const series = applyCompletion("plot(cl)", { start: 5, end: 7 }, entry("close"));
  assert.equal(series.source, "plot(close)");
  assert.equal(series.selectionStart, 10);
  const style = applyCompletion("plot(a, b, 1, st)", { start: 14, end: 16 }, entry("stepline"));
  assert.equal(style.source, 'plot(a, b, 1, "stepline")');
  const frequency = applyCompletion("alertcondition(x, a, b, on)", { start: 24, end: 26 }, entry("once"));
  assert.equal(frequency.source, 'alertcondition(x, a, b, "once")');
});

test("applyCompletion replaces the whole word and reuses an existing parenthesis", () => {
  const replaced = applyCompletion("x = sm(close, 2)", { start: 4, end: 6 }, entry("ema"));
  assert.equal(replaced.source, "x = ema(close, 2)");
  assert.equal(replaced.selectionStart, 8, "caret after the existing (");
  const spaced = applyCompletion("x = sm (close)", { start: 4, end: 6 }, entry("sma"));
  assert.equal(spaced.source, "x = sma() (close)", "only an immediately following ( is reused");
  const named = getCompletions('indicator("a", ov=true)', 17);
  const applied = applyCompletion('indicator("a", ov=true)', named.range, named.items[0]);
  assert.equal(applied.source, 'indicator("a", overlay=true)');
  assert.equal(applied.selectionStart, 23);
});

test("applyCompletion handles CRLF, Unicode and empty sources", () => {
  const source = "标题 = 1\r\nx = cl\r\nplot(x)";
  const { range, items } = getCompletions(source, 14);
  const result = applyCompletion(source, range, items[0]);
  assert.equal(result.source, "标题 = 1\r\nx = close\r\nplot(x)");
  assert.equal(result.selectionStart, 17);
  const empty = applyCompletion("", { start: 0, end: 0 }, entry("plot"));
  assert.equal(empty.source, "plot()");
  assert.equal(empty.selectionStart, 5);
});

test("applyCompletion validates inputs without mutating them", () => {
  const range = Object.freeze({ start: 0, end: 2 }), item = entry("close");
  assert.throws(() => applyCompletion(null, range, item), TypeError);
  assert.throws(() => applyCompletion("ab", { start: 1, end: 0 }, item), RangeError);
  assert.throws(() => applyCompletion("ab", { start: 0, end: 3 }, item), RangeError);
  assert.throws(() => applyCompletion("ab", { start: -1, end: 1 }, item), RangeError);
  assert.throws(() => applyCompletion("ab", { start: 0.5, end: 1 }, item), RangeError);
  assert.throws(() => applyCompletion("ab", null, item), RangeError);
  assert.throws(() => applyCompletion("ab", range, null), TypeError);
  assert.throws(() => applyCompletion("ab", range, { label: "x" }), TypeError);
  const custom = applyCompletion("ab", range, { label: "abc", insertText: "abc", caret: 99 });
  assert.equal(custom.selectionStart, 3, "caret is clamped into the inserted text");
  assert.ok(Object.isFrozen(custom) && Object.isFrozen(custom.replacement));
});

test("applyCompletion is consistent with getCompletions for every catalog entry", () => {
  for (const item of SCRIPT_COMPLETION_CATALOG) {
    const result = applyCompletion("", { start: 0, end: 0 }, item);
    assert.equal(result.source, item.insertText, item.label);
    assert.ok(result.selectionStart >= 0 && result.selectionStart <= result.source.length, item.label);
    if (item.callable) assert.equal(findCallableEntry(item.label), item);
  }
});
