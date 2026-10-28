import test from "node:test";
import assert from "node:assert/strict";
import {
  SCRIPT_PACKAGE_ERRORS as E, SCRIPT_PACKAGE_FORMAT, SCRIPT_PACKAGE_LIMITS as L, SCRIPT_PACKAGE_SCHEMA_VERSION,
  ScriptPackageError, createScriptPackage, parseScriptPackage, scriptPackageFilename, serializeScriptPackage,
} from "../../src/scripts/package.js";

const NOW = Date.UTC(2026, 9, 28, 8, 30, 0, 123);
const ISO = "2026-10-28T08:30:00.123Z";
const SOURCE = 'indicator("Trend", overlay=true)\nlen = input("Length", 20, min=1, max=200, step=1)\nshow = input.bool("Show", true)\nc = input.color("Color", "#ff8800")\nplot(sma(close, len), c, 2, "dashed")\nplot(ema(close, 9))\n';

function compiled(overrides = {}) {
  return {
    meta: {
      title: "Trend", overlay: true,
      inputs: [
        { key: "len", label: "Length", type: "number", defaultValue: 20, min: 1, max: 200, step: 1, value: 55 },
        { key: "show", label: "Show", type: "bool", defaultValue: true, value: false },
        { key: "c", label: "Color", type: "color", defaultValue: "#ff8800", value: "#000000" },
      ],
      ...overrides.meta,
    },
    plots: overrides.plots ?? [
      { label: "sma(close, len)", values: [1, 2, 3], color: "#ff8800", width: 2, style: "dashed" },
      { label: "ema(close, 9)", values: [null, 4], color: "#f0b95a", width: 1.5, style: "line" },
    ],
    signals: [], alerts: [],
  };
}

const make = (overrides = {}, source = SOURCE) => createScriptPackage({ source, compiled: compiled(overrides), exportedAt: NOW });
const docOf = (mutate) => { const doc = JSON.parse(serializeScriptPackage(make())); mutate(doc); return JSON.stringify(doc); };
function rejects(fn, code) {
  assert.throws(fn, (error) => { assert.ok(error instanceof ScriptPackageError, `expected ScriptPackageError, got ${error}`); assert.equal(error.code, code, error.message); assert.ok(error.message.length > 0); return true; });
}

test("createScriptPackage carries source and compile-derived metadata only", () => {
  const pkg = make();
  assert.equal(pkg.format, SCRIPT_PACKAGE_FORMAT);
  assert.equal(pkg.schemaVersion, 1);
  assert.equal(SCRIPT_PACKAGE_SCHEMA_VERSION, 1);
  assert.equal(pkg.exportedAt, ISO);
  assert.equal(pkg.source, SOURCE);
  assert.deepEqual(pkg.metadata, {
    title: "Trend", overlay: true,
    inputs: [
      { key: "len", label: "Length", type: "number", defaultValue: 20, min: 1, max: 200, step: 1 },
      { key: "show", label: "Show", type: "bool", defaultValue: true },
      { key: "c", label: "Color", type: "color", defaultValue: "#ff8800" },
    ],
    plots: [
      { index: 0, title: "sma(close, len)", color: "#ff8800", width: 2, style: "dashed" },
      { index: 1, title: "ema(close, 9)", color: "#f0b95a", width: 1.5, style: "line" },
    ],
  });
  assert.ok(!JSON.stringify(pkg).includes('"values"'), "series values must never be exported");
  assert.ok(!JSON.stringify(pkg).includes('"value"'), "runtime input values must never be exported");
});

test("exportedAt accepts Date and rejects invalid times", () => {
  assert.equal(createScriptPackage({ source: SOURCE, compiled: compiled(), exportedAt: new Date(NOW) }).exportedAt, ISO);
  for (const exportedAt of [undefined, NaN, Infinity, "2026-10-28", 8.64e15 + 1, new Date(NaN)]) rejects(() => createScriptPackage({ source: SOURCE, compiled: compiled(), exportedAt }), E.INVALID_TIMESTAMP);
});

test("round trip preserves source and metadata exactly", () => {
  const pkg = make(), text = serializeScriptPackage(pkg), parsed = parseScriptPackage(text);
  assert.equal(parsed.kind, "package");
  assert.equal(parsed.legacy, false);
  assert.equal(parsed.source, SOURCE);
  assert.deepEqual(parsed.package, pkg);
  assert.equal(serializeScriptPackage(parsed.package), text);
});

test("serialization is deterministic with fixed key order and trailing newline", () => {
  const a = serializeScriptPackage(make()), b = serializeScriptPackage(make());
  assert.equal(a, b);
  assert.ok(a.endsWith("}\n"));
  assert.deepEqual(Object.keys(JSON.parse(a)), ["format", "schemaVersion", "exportedAt", "source", "metadata"]);
  // Key order of a parsed document with shuffled keys is canonicalised.
  const shuffled = JSON.parse(a), reordered = { metadata: shuffled.metadata, source: shuffled.source, exportedAt: shuffled.exportedAt, schemaVersion: 1, format: SCRIPT_PACKAGE_FORMAT };
  assert.equal(serializeScriptPackage(parseScriptPackage(JSON.stringify(reordered)).package), a);
  // Only the injected time changes the output.
  const later = serializeScriptPackage(createScriptPackage({ source: SOURCE, compiled: compiled(), exportedAt: NOW + 1000 }));
  assert.notEqual(later, a);
  assert.equal(later.replace("08:30:01.123Z", "08:30:00.123Z"), a);
});

test("packages are deeply frozen and detached from caller inputs", () => {
  const input = compiled(), pkg = createScriptPackage({ source: SOURCE, compiled: input, exportedAt: NOW });
  for (const value of [pkg, pkg.metadata, pkg.metadata.inputs, pkg.metadata.inputs[0], pkg.metadata.plots, pkg.metadata.plots[1]]) assert.ok(Object.isFrozen(value));
  input.meta.title = "Changed"; input.meta.inputs[0].defaultValue = 99; input.plots[0].color = "#000000"; input.meta.inputs.push({ key: "x", label: "x", type: "bool", defaultValue: false });
  assert.equal(pkg.metadata.title, "Trend");
  assert.equal(pkg.metadata.inputs[0].defaultValue, 20);
  assert.equal(pkg.metadata.inputs.length, 3);
  assert.equal(pkg.metadata.plots[0].color, "#ff8800");
  assert.throws(() => { "use strict"; pkg.metadata.plots[0].width = 4; }, TypeError);
  const parsed = parseScriptPackage(serializeScriptPackage(pkg));
  for (const value of [parsed, parsed.package, parsed.package.metadata, parsed.package.metadata.inputs[2]]) assert.ok(Object.isFrozen(value));
});

test("LF, CRLF and Unicode sources survive byte-for-byte", () => {
  for (const source of [
    'indicator("A")\nplot(close)\n',
    'indicator("A")\r\nplot(close)\r\n',
    'indicator("中文 指标 📈")\r\n// 注释 — ünïcödé 𝔘\nplot(close)',
    'indicator("tab")\n\tplot(close) ',
  ]) {
    const parsed = parseScriptPackage(serializeScriptPackage(make({ meta: { title: "中文 📈" } }, source)));
    assert.equal(parsed.source, source);
    assert.equal(parsed.package.metadata.title, "中文 📈");
  }
});

test("legacy plain source is returned verbatim and clearly marked", () => {
  for (const source of [SOURCE, 'indicator("A")\r\nplot(close)\r\n', "", "   \n", "// only a comment {\nplot(close)", "plot(close) // {\"format\":\"northstar.script-package\"}"]) {
    const parsed = parseScriptPackage(source);
    assert.equal(parsed.kind, "legacy");
    assert.equal(parsed.legacy, true);
    assert.equal(parsed.package, null);
    assert.equal(parsed.source, source);
    assert.ok(Object.isFrozen(parsed));
  }
  assert.equal(parseScriptPackage("﻿plot(close)").source, "plot(close)", "UTF-8 BOM is stripped");
});

test("parsing never evaluates the imported source", () => {
  globalThis.__northstarPwned = false;
  const hostile = 'globalThis.__northstarPwned = true;\nplot(close)';
  parseScriptPackage(hostile);
  parseScriptPackage(serializeScriptPackage(make({}, hostile)));
  assert.equal(globalThis.__northstarPwned, false);
  delete globalThis.__northstarPwned;
});

test("BOM-prefixed packages parse", () => {
  assert.equal(parseScriptPackage(`﻿${serializeScriptPackage(make())}`).kind, "package");
});

test("malformed JSON that looks like a package fails visibly", () => {
  const good = serializeScriptPackage(make());
  for (const text of [good.slice(0, -5), "{", "  {\"format\": \"northstar.script-package\",}", "[1,2", "{'format':'northstar.script-package'}"]) rejects(() => parseScriptPackage(text), E.INVALID_JSON);
});

test("arbitrary JSON is rejected instead of becoming source", () => {
  for (const text of ["{}", "[]", '["plot(close)"]', '{"source":"plot(close)"}', '{"format":"other","schemaVersion":1}', '{"format":"Northstar.Script-Package"}', "[" + JSON.stringify(JSON.parse(serializeScriptPackage(make()))) + "]"]) rejects(() => parseScriptPackage(text), E.NOT_A_PACKAGE);
});

test("future and invalid schema versions are rejected", () => {
  rejects(() => parseScriptPackage(docOf((doc) => { doc.schemaVersion = 2; doc.newField = true; })), E.UNSUPPORTED_SCHEMA);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.schemaVersion = 99; })), E.UNSUPPORTED_SCHEMA);
  for (const version of [0, -1, 1.5, "1", null]) rejects(() => parseScriptPackage(docOf((doc) => { doc.schemaVersion = version; })), E.INVALID_FIELD);
  rejects(() => parseScriptPackage(docOf((doc) => { delete doc.schemaVersion; })), E.INVALID_FIELD);
});

test("missing or empty source is rejected", () => {
  rejects(() => parseScriptPackage(docOf((doc) => { delete doc.source; })), E.MISSING_SOURCE);
  for (const source of ["", "  \n\t", 42, null, ["plot(close)"]]) rejects(() => parseScriptPackage(docOf((doc) => { doc.source = source; })), E.MISSING_SOURCE);
  for (const source of ["", "   ", undefined, 7]) rejects(() => createScriptPackage({ source, compiled: compiled(), exportedAt: NOW }), E.MISSING_SOURCE);
});

test("prototype-pollution keys are rejected at any depth", () => {
  const good = serializeScriptPackage(make());
  const cases = [
    good.replace('"format"', '"__proto__": {"polluted": true},\n  "format"'),
    good.replace('"title": "Trend"', '"constructor": {"prototype": {"x": 1}}, "title": "Trend"'),
    good.replace('"key": "len"', '"prototype": 1, "key": "len"'),
    good.replace('"index": 0', '"__proto__": null, "index": 0'),
  ];
  for (const text of cases) rejects(() => parseScriptPackage(text), E.FORBIDDEN_KEY);
  assert.equal(({}).polluted, undefined);
  rejects(() => parseScriptPackage('{"__proto__":{"format":"northstar.script-package"}}'), E.FORBIDDEN_KEY);
});

test("unknown fields are rejected at every level", () => {
  rejects(() => parseScriptPackage(docOf((doc) => { doc.extra = 1; })), E.UNKNOWN_FIELD);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.extra = 1; })), E.UNKNOWN_FIELD);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.inputs[0].value = 1; })), E.UNKNOWN_FIELD);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.inputs[1].min = 1; })), E.UNKNOWN_FIELD);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.plots[0].values = [1]; })), E.UNKNOWN_FIELD);
});

test("structurally invalid metadata is rejected", () => {
  const cases = [
    (doc) => { delete doc.metadata; },
    (doc) => { doc.metadata = []; },
    (doc) => { doc.metadata = null; },
    (doc) => { delete doc.metadata.title; },
    (doc) => { doc.metadata.title = ""; },
    (doc) => { doc.metadata.title = 5; },
    (doc) => { doc.metadata.overlay = "true"; },
    (doc) => { doc.metadata.inputs = {}; },
    (doc) => { doc.metadata.plots = "x"; },
    (doc) => { doc.metadata.plots = []; },
    (doc) => { doc.metadata.inputs[0] = "len"; },
    (doc) => { doc.metadata.inputs[0].key = "1len"; },
    (doc) => { doc.metadata.inputs[0].key = "a-b"; },
    (doc) => { doc.metadata.inputs[0].key = ""; },
    (doc) => { doc.metadata.inputs[0].label = 3; },
    (doc) => { doc.metadata.inputs[0].defaultValue = "20"; },
    (doc) => { delete doc.metadata.inputs[0].step; },
    (doc) => { doc.metadata.inputs[1].defaultValue = "true"; },
    (doc) => { doc.metadata.inputs[2].defaultValue = "red"; },
    (doc) => { doc.metadata.inputs[2].defaultValue = "#fff"; },
    (doc) => { doc.metadata.plots[0].index = 1; },
    (doc) => { doc.metadata.plots[0].color = "blue"; },
    (doc) => { doc.metadata.plots[0].width = "2"; },
    (doc) => { doc.metadata.plots[0].title = null; },
    (doc) => { doc.metadata.plots[0] = null; },
  ];
  cases.forEach((mutate, index) => assert.throws(() => parseScriptPackage(docOf(mutate)), (error) => error instanceof ScriptPackageError && error.code === E.INVALID_FIELD, `case ${index}`));
});

test("unsupported input types and plot styles are rejected", () => {
  for (const type of ["string", "source", "", null]) rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.inputs[1].type = type; })), E.UNSUPPORTED_INPUT_TYPE);
  for (const style of ["circles", "LINE", "", 1]) rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.plots[0].style = style; })), E.UNSUPPORTED_PLOT_STYLE);
  rejects(() => make({ meta: { inputs: [{ key: "s", label: "s", type: "string", defaultValue: "x" }] } }), E.UNSUPPORTED_INPUT_TYPE);
  rejects(() => make({ plots: [{ label: "x", color: "#ffffff", width: 1, style: "cross" }] }), E.UNSUPPORTED_PLOT_STYLE);
});

test("duplicate input keys are rejected", () => {
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.inputs[1].key = "len"; })), E.DUPLICATE_INPUT_KEY);
});

test("numbers must be finite and within bounds", () => {
  rejects(() => parseScriptPackage(serializeScriptPackage(make()).replace('"defaultValue": 20', '"defaultValue": 1e400')), E.NON_FINITE_NUMBER);
  rejects(() => parseScriptPackage(serializeScriptPackage(make()).replace('"min": 1', '"min": -1e999')), E.NON_FINITE_NUMBER);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.inputs[0].max = L.maxAbsNumber * 10; })), E.NUMBER_OUT_OF_RANGE);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.plots[0].width = 0.1; })), E.NUMBER_OUT_OF_RANGE);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.plots[0].width = 6; })), E.NUMBER_OUT_OF_RANGE);
  for (const bad of [NaN, Infinity, -Infinity]) rejects(() => make({ meta: { inputs: [{ key: "n", label: "n", type: "number", defaultValue: bad, min: 0, max: 1, step: 1 }] } }), E.NON_FINITE_NUMBER);
  rejects(() => make({ plots: [{ label: "x", color: "#ffffff", width: NaN, style: "line" }] }), E.NON_FINITE_NUMBER);
  // Boundary values are accepted.
  const edge = make({ meta: { inputs: [{ key: "n", label: "n", type: "number", defaultValue: -L.maxAbsNumber, min: -L.maxAbsNumber, max: L.maxAbsNumber, step: 0.001 }] }, plots: [{ label: "x", color: "#ABCDEF", width: 0.5, style: "histogram" }, { label: "y", color: "#000000", width: 5, style: "area" }] });
  assert.deepEqual(parseScriptPackage(serializeScriptPackage(edge)).package, edge);
});

test("timestamps must be canonical ISO UTC strings", () => {
  for (const exportedAt of ["2026-10-28", "2026-10-28T08:30:00Z", "2026-02-30T00:00:00.000Z", "yesterday", 1761640200123, null]) rejects(() => parseScriptPackage(docOf((doc) => { doc.exportedAt = exportedAt; })), E.INVALID_TIMESTAMP);
});

test("string length limits are enforced on parse and truncated only for presentational labels on create", () => {
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.title = "x".repeat(L.maxTitleLength + 1); })), E.STRING_TOO_LONG);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.inputs[0].label = "x".repeat(L.maxInputLabelLength + 1); })), E.STRING_TOO_LONG);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.inputs[0].key = "k".repeat(L.maxInputKeyLength + 1); })), E.STRING_TOO_LONG);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.plots[0].title = "x".repeat(L.maxPlotTitleLength + 1); })), E.STRING_TOO_LONG);
  rejects(() => make({ meta: { title: "x".repeat(L.maxTitleLength + 1) } }), E.STRING_TOO_LONG);
  const pkg = make({ meta: { inputs: [{ key: "a", label: "L".repeat(500), type: "bool", defaultValue: false }] }, plots: [{ label: "p".repeat(500), color: "#123456", width: 1, style: "line" }] });
  assert.equal(pkg.metadata.inputs[0].label.length, L.maxInputLabelLength);
  assert.equal(pkg.metadata.plots[0].title.length, L.maxPlotTitleLength);
});

test("input and plot counts are capped", () => {
  const inputs = Array.from({ length: L.maxInputs + 1 }, (_, i) => ({ key: `k${i}`, label: "", type: "bool", defaultValue: false }));
  const plots = Array.from({ length: L.maxPlots + 1 }, (_, i) => ({ label: `p${i}`, color: "#111111", width: 1, style: "line" }));
  rejects(() => make({ meta: { inputs } }), E.TOO_MANY_INPUTS);
  rejects(() => make({ plots }), E.TOO_MANY_PLOTS);
  assert.equal(make({ meta: { inputs: inputs.slice(0, L.maxInputs) }, plots: plots.slice(0, L.maxPlots) }).metadata.plots.length, L.maxPlots);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.inputs = Array.from({ length: L.maxInputs + 1 }, (_, i) => ({ key: `k${i}`, label: "", type: "bool", defaultValue: true })); })), E.TOO_MANY_INPUTS);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.metadata.plots = Array.from({ length: L.maxPlots + 1 }, (_, index) => ({ index, title: "", color: "#111111", width: 1, style: "line" })); })), E.TOO_MANY_PLOTS);
});

test("oversized sources and documents are rejected before parsing", () => {
  const big = `plot(close)\n// ${"x".repeat(L.maxSourceBytes)}`;
  rejects(() => make({}, big), E.SOURCE_TOO_LARGE);
  rejects(() => parseScriptPackage(docOf((doc) => { doc.source = `plot(close)\n// ${"中".repeat(Math.ceil(L.maxSourceBytes / 3) + 1)}`; })), E.SOURCE_TOO_LARGE);
  rejects(() => parseScriptPackage("x".repeat(L.maxDocumentBytes + 1)), E.DOCUMENT_TOO_LARGE);
  rejects(() => parseScriptPackage(`{${" ".repeat(L.maxDocumentBytes)}}`), E.DOCUMENT_TOO_LARGE);
  // Escaping can push a within-limit source over the document limit; creation reports it.
  const quotes = `plot(close)\n//${'"'.repeat(L.maxSourceBytes - 20)}`;
  rejects(() => make({}, quotes), E.DOCUMENT_TOO_LARGE);
  // Exactly at the limit is fine for legacy text.
  assert.equal(parseScriptPackage("p".repeat(L.maxDocumentBytes)).kind, "legacy");
});

test("serializeScriptPackage re-validates hand-built objects", () => {
  const pkg = make();
  rejects(() => serializeScriptPackage({ ...pkg, extra: 1 }), E.UNKNOWN_FIELD);
  rejects(() => serializeScriptPackage({ ...pkg, schemaVersion: 2 }), E.UNSUPPORTED_SCHEMA);
  rejects(() => serializeScriptPackage({ ...pkg, format: "x" }), E.NOT_A_PACKAGE);
  rejects(() => serializeScriptPackage({ ...pkg, metadata: { ...pkg.metadata, overlay: 1 } }), E.INVALID_FIELD);
  rejects(() => serializeScriptPackage(null), E.INVALID_FIELD);
});

test("invalid arguments fail explicitly", () => {
  rejects(() => parseScriptPackage(undefined), E.INVALID_ARGUMENT);
  rejects(() => parseScriptPackage(Buffer.from("plot(close)")), E.INVALID_ARGUMENT);
  rejects(() => createScriptPackage({ source: SOURCE, compiled: null, exportedAt: NOW }), E.INVALID_ARGUMENT);
  rejects(() => createScriptPackage({ source: SOURCE, compiled: { meta: {} }, exportedAt: NOW }), E.INVALID_ARGUMENT);
  rejects(() => createScriptPackage(), E.MISSING_SOURCE);
});

test("scriptPackageFilename produces a safe .nss.json name", () => {
  assert.equal(scriptPackageFilename("Trend"), "Trend.nss.json");
  assert.equal(scriptPackageFilename('a/b\\c:d*e?f"g<h>i|j'), "a-b-c-d-e-f-g-h-i-j.nss.json");
  assert.equal(scriptPackageFilename("中文 📈"), "中文 📈.nss.json");
  assert.equal(scriptPackageFilename("..hidden"), "hidden.nss.json");
  for (const title of ["", "   ", "...", null, undefined]) assert.equal(scriptPackageFilename(title), "northstar-indicator.nss.json");
});
