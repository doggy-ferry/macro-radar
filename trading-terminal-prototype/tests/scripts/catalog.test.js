import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COMPLETION_KINDS, SCRIPT_ALERT_CONFIRMATIONS, SCRIPT_ALERT_FREQUENCIES, SCRIPT_BOOLEANS, SCRIPT_COMPLETION_CATALOG, SCRIPT_FUNCTIONS, SCRIPT_INPUTS, SCRIPT_PLOT_STYLES, SCRIPT_SERIES, SCRIPT_STATEMENTS, findCallableEntry,
} from "../../src/scripts/catalog.js";
import { ALERT_CONFIRMATIONS, ALERT_FREQUENCIES } from "../../src/scripts/alert-policy.js";

// The runtime lives in app.js, which needs a DOM; read its source text instead
// so the catalog cannot silently drift from what the interpreter accepts.
const APP_SOURCE = readFileSync(new URL("../../app.js", import.meta.url), "utf8");

function functionBody(name) {
  const start = APP_SOURCE.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `${name} not found in app.js`);
  const end = APP_SOURCE.indexOf("\nfunction ", start + 1);
  return APP_SOURCE.slice(start, end === -1 ? undefined : end);
}
const quotedList = (text) => [...text.matchAll(/"([a-z0-9]+)"/g)].map((match) => match[1]);
const labelsOf = (entries) => new Set(entries.map((entry) => entry.label));

test("catalog functions match the names resolveScriptExpression dispatches on", () => {
  const body = functionBody("resolveScriptExpression"), runtime = new Set();
  for (const match of body.matchAll(/name === "([a-z0-9_]+)"/g)) runtime.add(match[1]);
  for (const match of body.matchAll(/\[((?:"[a-z0-9_]+",?\s*)+)\]\.includes\(name\)/g)) quotedList(match[1]).forEach((name) => runtime.add(name));
  assert.ok(runtime.size >= 10, "runtime function extraction found too few names");
  assert.deepEqual([...labelsOf(SCRIPT_FUNCTIONS)].sort(), [...runtime].sort());
});

test("catalog statements match compileCustomScript's statement forms", () => {
  const body = functionBody("compileCustomScript"), runtime = new Set();
  for (const match of body.matchAll(/\/\^([a-z]+)\\s\*\\\(/g)) runtime.add(match[1]);
  assert.deepEqual([...labelsOf(SCRIPT_STATEMENTS)].sort(), [...runtime].sort());
  const message = body.match(/仅支持([^"]+)语句/);
  assert.ok(message, "unsupported-statement message not found");
  for (const label of labelsOf(SCRIPT_STATEMENTS)) assert.ok(message[1].includes(label), label);
});

test("catalog input forms match the runtime input regex", () => {
  const body = functionBody("compileCustomScript"), match = body.match(/\^input\(\?:\\\.\(([a-z|]+)\)\)\?/);
  assert.ok(match, "input regex not found");
  assert.deepEqual([...labelsOf(SCRIPT_INPUTS)].sort(), ["input", ...match[1].split("|").map((suffix) => `input.${suffix}`)].sort());
  const numberInput = body.match(/options\.(min|max|step)/g).map((item) => item.slice("options.".length));
  assert.deepEqual(findCallableEntry("input").parameters.filter((item) => item.named).map((item) => item.name).sort(), [...new Set(numberInput)].sort());
});

test("catalog series match the built-in scope", () => {
  const body = functionBody("compileCustomScript"), runtime = new Set();
  for (const match of body.matchAll(/\b([a-z0-9]+): data\.map\(/g)) runtime.add(match[1]);
  for (const match of body.matchAll(/scope\.([a-z0-9]+) = /g)) runtime.add(match[1]);
  assert.deepEqual([...labelsOf(SCRIPT_SERIES)].sort(), [...runtime].sort());
});

test("catalog plot styles and booleans match the runtime", () => {
  const body = functionBody("compileCustomScript"), match = body.match(/\[((?:"[a-z]+",?\s*)+)\]\.includes\(requestedStyle\)/);
  assert.ok(match, "plot style list not found");
  assert.deepEqual([...labelsOf(SCRIPT_PLOT_STYLES)].sort(), quotedList(match[1]).sort());
  assert.ok(functionBody("resolveScriptExpression").includes("/^(true|false)$/i"));
  assert.deepEqual([...labelsOf(SCRIPT_BOOLEANS)].sort(), ["false", "true"]);
  assert.ok(functionBody("compileCustomScript").includes("overlay\\s*=\\s*(true|false)"), "indicator overlay named argument");
});

test("alertcondition catalog exposes every runtime policy argument", () => {
  const entry = findCallableEntry("alertcondition");
  assert.deepEqual(entry.parameters.map((item) => item.name), ["condition", "title", "message", "frequency", "confirmation"]);
  for (const value of ALERT_FREQUENCIES) assert.ok(entry.parameters[3].doc.includes(`"${value}"`), value);
  for (const value of ALERT_CONFIRMATIONS) assert.ok(entry.parameters[4].doc.includes(`"${value}"`), value);
  assert.deepEqual(SCRIPT_ALERT_FREQUENCIES.map((item) => item.label), ALERT_FREQUENCIES);
  assert.deepEqual(SCRIPT_ALERT_CONFIRMATIONS.map((item) => item.label), ALERT_CONFIRMATIONS);
  const body = functionBody("compileCustomScript");
  assert.ok(body.includes("ALERT_FREQUENCIES.includes(frequency)"));
  assert.ok(body.includes("ALERT_CONFIRMATIONS.includes(confirmation)"));
});

test("catalog entries carry complete deterministic metadata", () => {
  const kinds = new Set(Object.values(COMPLETION_KINDS)), seen = new Set();
  assert.ok(Object.isFrozen(SCRIPT_COMPLETION_CATALOG));
  for (const entry of SCRIPT_COMPLETION_CATALOG) {
    assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.parameters), entry.label);
    assert.match(entry.label, /^[a-z][a-z0-9_]*(\.[a-z]+)?$/, entry.label);
    assert.ok(!seen.has(entry.label), `duplicate label ${entry.label}`); seen.add(entry.label);
    assert.ok(kinds.has(entry.kind), entry.label);
    assert.ok(entry.insertText.includes(entry.label), entry.label);
    assert.ok(Number.isSafeInteger(entry.caret) && entry.caret >= 0 && entry.caret <= entry.insertText.length, entry.label);
    assert.ok(entry.signature.includes(entry.label), entry.label);
    assert.match(entry.doc, /[一-鿿]/, `${entry.label} needs Chinese documentation`);
    if (entry.callable) {
      assert.ok(entry.insertText.startsWith(`${entry.label}(`), entry.label);
      assert.ok(entry.signature.startsWith(`${entry.label}(`) && entry.signature.endsWith(")"), entry.label);
      for (const parameter of entry.parameters) {
        assert.ok(Object.isFrozen(parameter));
        assert.match(parameter.name, /^[a-z]+$/, `${entry.label}.${parameter.name}`);
        assert.match(parameter.doc, /[一-鿿]/, `${entry.label}.${parameter.name}`);
      }
      const named = entry.parameters.findIndex((item) => item.named);
      if (named !== -1) assert.ok(entry.parameters.slice(named).every((item) => item.named), `${entry.label}: named parameters must follow positional ones`);
    } else assert.equal(entry.parameters.length, 0, entry.label);
  }
});

test("findCallableEntry is case-insensitive and rejects unsupported names", () => {
  assert.equal(findCallableEntry("SMA").label, "sma");
  assert.equal(findCallableEntry("VALUEWHEN").label, "valuewhen");
  assert.equal(findCallableEntry("tr").parameters.length, 0);
  assert.equal(findCallableEntry("Input.Bool").label, "input.bool");
  for (const name of ["close", "true", "line", "ta.sma", "input.int", "plotshape", "", null, 3]) assert.equal(findCallableEntry(name), null, String(name));
});
