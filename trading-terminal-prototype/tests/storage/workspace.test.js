import test from "node:test";
import assert from "node:assert/strict";
import {
  CORRUPT_BACKUP_KEY,
  STAGED_KEY,
  WORKSPACE_KEY,
  createDefaultWorkspace,
  loadWorkspace,
  normalizeWorkspace,
  saveWorkspace,
} from "../../src/storage/index.js";
import { createMemoryStorage } from "./memory-storage.js";

const fixedNow = () => Date.UTC(2026, 9, 26);
const envelope = (workspace, revision = 1, version = 1) => JSON.stringify({ schema: "northstar.workspace", version, revision, writtenAt: null, workspace });

test("save then load round-trips a normalized workspace", () => {
  const storage = createMemoryStorage();
  const workspace = createDefaultWorkspace();
  workspace.charts[2].symbol = "BTC-USD";
  workspace.charts[2].drawings.push({ id: "drawing-1", type: "horizontal", p1: { time: 1, price: 2 }, p2: { time: 3, price: 2 } });
  workspace.nextDrawingId = 2;
  const saved = saveWorkspace(storage, workspace, { now: fixedNow });
  assert.equal(saved.ok, true);
  assert.equal(saved.revision, 1);
  assert.equal(storage.map.has(STAGED_KEY), false);
  const stored = JSON.parse(storage.map.get(WORKSPACE_KEY));
  assert.equal(stored.version, 1);
  assert.equal(stored.writtenAt, "2026-10-26T00:00:00.000Z");

  const loaded = loadWorkspace(storage);
  assert.equal(loaded.source, "canonical");
  assert.deepEqual(loaded.warnings, []);
  assert.deepEqual(loaded.workspace, workspace);
  assert.equal(saveWorkspace(storage, loaded.workspace).revision, 2);
});

test("writes go to the staged key before the canonical key", () => {
  const storage = createMemoryStorage();
  saveWorkspace(storage, createDefaultWorkspace());
  assert.deepEqual(storage.writes, [STAGED_KEY, WORKSPACE_KEY]);
});

test("failed canonical write leaves the previous canonical value intact", () => {
  let failCanonical = false;
  const storage = createMemoryStorage({}, { failSet: (key) => failCanonical && key === WORKSPACE_KEY });
  const original = createDefaultWorkspace();
  assert.equal(saveWorkspace(storage, original).ok, true);
  const before = storage.map.get(WORKSPACE_KEY);

  failCanonical = true;
  const changed = createDefaultWorkspace();
  changed.preferences.theme = "light";
  const result = saveWorkspace(storage, changed);
  assert.equal(result.ok, false);
  assert.match(result.error, /canonical write failed/);
  assert.equal(storage.map.get(WORKSPACE_KEY), before);
  assert.equal(storage.map.has(STAGED_KEY), false);
  assert.equal(loadWorkspace(storage).workspace.preferences.theme, "dark");
});

test("failed staged write never touches the canonical key", () => {
  const storage = createMemoryStorage({}, { failSet: (key) => key === STAGED_KEY });
  const result = saveWorkspace(storage, createDefaultWorkspace());
  assert.equal(result.ok, false);
  assert.match(result.error, /staged write failed/);
  assert.equal(storage.map.has(WORKSPACE_KEY), false);
});

test("interrupted write: newer staged copy is recovered and promoted", () => {
  const older = createDefaultWorkspace();
  const newer = createDefaultWorkspace();
  newer.layout.chartLayout = "split-v";
  const storage = createMemoryStorage({ [WORKSPACE_KEY]: envelope(older, 3), [STAGED_KEY]: envelope(newer, 4) });
  const result = loadWorkspace(storage);
  assert.equal(result.source, "staged");
  assert.equal(result.workspace.layout.chartLayout, "split-v");
  assert.ok(result.warnings.some((item) => item.includes("recovered interrupted write")));
  assert.equal(storage.map.has(STAGED_KEY), false);
  assert.equal(JSON.parse(storage.map.get(WORKSPACE_KEY)).revision, 5);
});

test("stale staged copy (not newer than canonical) is discarded", () => {
  const current = createDefaultWorkspace();
  current.preferences.theme = "light";
  const storage = createMemoryStorage({ [WORKSPACE_KEY]: envelope(current, 4), [STAGED_KEY]: envelope(createDefaultWorkspace(), 4) });
  const result = loadWorkspace(storage);
  assert.equal(result.source, "canonical");
  assert.equal(result.workspace.preferences.theme, "light");
  assert.equal(storage.map.has(STAGED_KEY), false);
});

test("corrupt canonical value is backed up, then legacy keys are used", () => {
  const storage = createMemoryStorage({ [WORKSPACE_KEY]: "{not json", "northstar.symbol": "META" });
  const result = loadWorkspace(storage);
  assert.equal(result.source, "legacy");
  assert.equal(result.workspace.charts[0].symbol, "META");
  assert.equal(storage.map.get(CORRUPT_BACKUP_KEY), "{not json");
  assert.ok(result.warnings.some((item) => item.includes("malformed JSON")));
  assert.equal(loadWorkspace(storage).source, "canonical");
});

test("corrupt canonical without fallbacks yields defaults", () => {
  for (const raw of ["null", "[]", "42", JSON.stringify({ schema: "other", version: 1, workspace: {} }), JSON.stringify({ schema: "northstar.workspace", version: 0, workspace: {} }), JSON.stringify({ schema: "northstar.workspace", version: 1, workspace: [] })]) {
    const result = loadWorkspace(createMemoryStorage({ [WORKSPACE_KEY]: raw }));
    assert.equal(result.source, "default", raw);
    assert.deepEqual(result.workspace, createDefaultWorkspace());
    assert.ok(result.warnings.length > 0, raw);
  }
});

test("one malformed v1 field falls back without discarding valid siblings", () => {
  const workspace = createDefaultWorkspace();
  workspace.preferences.theme = "neon";
  workspace.preferences.activeRange = "1y";
  workspace.charts[1] = "garbage";
  workspace.charts[2].timeframe = "1h";
  workspace.charts[2].priceScale = Number.NaN;
  workspace.charts[3].indicators = ["RSI", 5, "RSI"];
  workspace.charts[3].indicatorSettings = { RSI: { length: 14 }, BAD: "x" };
  workspace.charts[3].subPaneWeights = { RSI: 2, VOL: -1, MACD: "3" };
  workspace.scriptAlertLog = [{ key: "a" }, 7];
  const { workspace: out, warnings } = normalizeWorkspace(JSON.parse(JSON.stringify(workspace)));
  assert.equal(out.preferences.theme, "dark");
  assert.equal(out.preferences.activeRange, "1y");
  assert.deepEqual(out.charts[1], createDefaultWorkspace().charts[1]);
  assert.equal(out.charts[2].timeframe, "1h");
  assert.equal(out.charts[2].priceScale, 1);
  assert.deepEqual(out.charts[3].indicators, ["RSI"]);
  assert.deepEqual(out.charts[3].indicatorSettings, { RSI: { length: 14 } });
  assert.deepEqual(out.charts[3].subPaneWeights, { RSI: 2 });
  assert.deepEqual(out.scriptAlertLog, [{ key: "a" }]);
  for (const path of ["preferences.theme", "charts[1]", "charts[2].priceScale", "charts[3].indicators[1]", "charts[3].indicatorSettings.BAD", "charts[3].subPaneWeights.VOL", "charts[3].subPaneWeights.MACD", "scriptAlertLog[1]"]) {
    assert.ok(warnings.some((item) => item.startsWith(path)), path);
  }
});

test("unknown JSON-safe fields round-trip at every level", () => {
  const workspace = createDefaultWorkspace();
  workspace.futureTopLevel = { a: [1, 2, { b: true }] };
  workspace.preferences.futurePref = "x";
  workspace.layout.futureLayout = 3;
  workspace.charts[1].futureChart = { compare: ["SPY"] };
  workspace.charts[1].indicatorSettings = { MA20: { length: 20, futureStyle: { dash: [2, 2] } } };
  const storage = createMemoryStorage();
  assert.equal(saveWorkspace(storage, workspace).ok, true);
  const loaded = loadWorkspace(storage).workspace;
  assert.deepEqual(loaded.futureTopLevel, { a: [1, 2, { b: true }] });
  assert.equal(loaded.preferences.futurePref, "x");
  assert.equal(loaded.layout.futureLayout, 3);
  assert.deepEqual(loaded.charts[1].futureChart, { compare: ["SPY"] });
  assert.deepEqual(loaded.charts[1].indicatorSettings.MA20.futureStyle, { dash: [2, 2] });
});

test("unsafe keys and non-JSON values are dropped without prototype pollution", () => {
  const raw = `{"schema":"northstar.workspace","version":1,"revision":1,"workspace":{"__proto__":{"polluted":true},"preferences":{"__proto__":{"polluted":true}},"charts":[{"indicatorSettings":{"__proto__":{"polluted":true}}}]}}`;
  const result = loadWorkspace(createMemoryStorage({ [WORKSPACE_KEY]: raw }));
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(result.workspace), Object.prototype);
  assert.equal(result.workspace.polluted, undefined);
  assert.equal(result.workspace.preferences.polluted, undefined);

  const cyclic = createDefaultWorkspace();
  cyclic.self = cyclic;
  cyclic.fn = () => 1;
  cyclic.big = 10n;
  const saved = saveWorkspace(createMemoryStorage(), cyclic);
  assert.equal(saved.ok, true);
  assert.ok(saved.warnings.some((item) => item.startsWith("workspace.self")));
  assert.ok(saved.warnings.some((item) => item.startsWith("workspace.fn")));
  assert.ok(saved.warnings.some((item) => item.startsWith("workspace.big")));
});

test("newer schema is loaded read-only and never overwritten by default", () => {
  const future = createDefaultWorkspace();
  future.preferences.theme = "light";
  const raw = envelope(future, 9, 2);
  const storage = createMemoryStorage({ [WORKSPACE_KEY]: raw });
  const result = loadWorkspace(storage);
  assert.equal(result.version, 1);
  assert.equal(result.workspace.preferences.theme, "light");
  assert.ok(result.warnings.some((item) => item.includes("newer than 1")));
  const saved = saveWorkspace(storage, result.workspace);
  assert.equal(saved.ok, false);
  assert.equal(storage.map.get(WORKSPACE_KEY), raw);
  assert.equal(saveWorkspace(storage, result.workspace, { allowDowngrade: true }).ok, true);
});

test("loadWorkspace never throws for hostile or missing storage", () => {
  const throwing = new Proxy({}, { get() { throw new Error("boom"); } });
  const allThrow = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
  const weird = { getItem: () => 42, setItem() {}, removeItem() {} };
  const hostileGetter = createMemoryStorage({
    [WORKSPACE_KEY]: envelope({ charts: [{ drawings: [{ id: "drawing-1", p1: { time: 1, price: 1 }, p2: { time: 2, price: 2 }, points: "x" }] }] }),
  });
  for (const storage of [undefined, null, 0, "x", {}, throwing, allThrow, weird, hostileGetter]) {
    let result;
    assert.doesNotThrow(() => { result = loadWorkspace(storage); });
    assert.equal(result.version, 1);
    assert.ok(Array.isArray(result.warnings));
    assert.equal(result.workspace.charts.length, 4);
  }
});

test("saveWorkspace never throws and reports errors explicitly", () => {
  const allThrow = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } };
  for (const storage of [undefined, {}, allThrow]) {
    let result;
    assert.doesNotThrow(() => { result = saveWorkspace(storage, createDefaultWorkspace()); });
    assert.equal(result.ok, false);
    assert.equal(typeof result.error, "string");
  }
});

test("slot state stays isolated after load", () => {
  const storage = createMemoryStorage();
  saveWorkspace(storage, createDefaultWorkspace());
  const { workspace } = loadWorkspace(storage);
  workspace.charts[1].drawings.push({ id: "drawing-1" });
  workspace.charts[1].indicatorSettings.X = {};
  assert.deepEqual(workspace.charts[2].drawings, []);
  assert.deepEqual(workspace.charts[2].indicatorSettings, {});
  assert.notEqual(workspace.charts[1].view, workspace.charts[2].view);
});

const ma = (id, period, subPane, extra = {}) => ({ id, definitionId: "MA", name: `MA ${period}`, settings: { period, color: "#f3b23f", visible: true, pane: subPane ? "sub" : "main", ...(subPane ? { subPane } : {}), ...extra } });
const collection = (...instances) => ({ version: 1, instances });

test("two MA instances with different ids, periods and panes round-trip in one slot", () => {
  const workspace = createDefaultWorkspace();
  workspace.charts[1].indicatorInstances = collection(ma("i-a", 10), ma("i-b", 50, "pane-x", { futureStyle: { dash: [2, 2] } }), ma("i-c", 20));
  delete workspace.charts[1].indicators;
  delete workspace.charts[1].indicatorSettings;
  const storage = createMemoryStorage();
  assert.equal(saveWorkspace(storage, workspace).ok, true);
  const loaded = loadWorkspace(storage);
  assert.deepEqual(loaded.warnings, []);
  const chart = loaded.workspace.charts[1];
  assert.deepEqual(chart.indicatorInstances, workspace.charts[1].indicatorInstances);
  assert.deepEqual(chart.indicatorInstances.instances.map((item) => item.id), ["i-a", "i-b", "i-c"]);
  assert.deepEqual(chart.indicatorInstances.instances.map((item) => item.definitionId), ["MA", "MA", "MA"]);
  assert.deepEqual(chart.indicatorInstances.instances[1].settings.futureStyle, { dash: [2, 2] });
  assert.equal("indicators" in chart, false);
  assert.equal("indicatorSettings" in chart, false);
});

test("valid instances win over coexisting legacy fields with deterministic warnings", () => {
  const workspace = createDefaultWorkspace();
  workspace.charts[0].indicatorInstances = collection(ma("i-a", 10));
  const first = normalizeWorkspace(JSON.parse(JSON.stringify(workspace)));
  const second = normalizeWorkspace(JSON.parse(JSON.stringify(workspace)));
  const chart = first.workspace.charts[0];
  assert.equal("indicators" in chart, false);
  assert.equal("indicatorSettings" in chart, false);
  assert.deepEqual(chart.indicatorInstances.instances.map((item) => item.id), ["i-a"]);
  assert.deepEqual(first.warnings, [
    "charts[0].indicators: legacy field ignored, charts[0].indicatorInstances takes precedence",
    "charts[0].indicatorSettings: legacy field ignored, charts[0].indicatorInstances takes precedence",
  ]);
  assert.deepEqual(second, first);
});

test("corrupt indicatorInstances fails alone and falls back to legacy fields", () => {
  const corrupt = [
    collection(ma("dup", 10), ma("dup", 20)),
    { version: 2, instances: [] },
    { version: 1, instances: [{ id: "x", definitionId: "MA", name: "", settings: {} }] },
    "nope",
    null,
  ];
  for (const bad of corrupt) {
    const workspace = createDefaultWorkspace();
    workspace.charts[2].symbol = "BTC-USD";
    workspace.charts[2].timeframe = "1h";
    workspace.charts[2].futureChart = { keep: true };
    workspace.charts[2].indicators = ["RSI"];
    workspace.charts[2].indicatorSettings = { RSI: { length: 14 } };
    workspace.charts[2].indicatorInstances = bad;
    const { workspace: out, warnings } = normalizeWorkspace(JSON.parse(JSON.stringify(workspace)));
    const chart = out.charts[2];
    assert.equal("indicatorInstances" in chart, false);
    assert.deepEqual(chart.indicators, ["RSI"]);
    assert.deepEqual(chart.indicatorSettings, { RSI: { length: 14 } });
    assert.deepEqual([chart.symbol, chart.timeframe, chart.futureChart], ["BTC-USD", "1h", { keep: true }]);
    assert.ok(warnings.some((item) => item.startsWith("charts[2].indicatorInstances: invalid indicator instances")), JSON.stringify(bad));
    assert.deepEqual(out.charts[3], createDefaultWorkspace().charts[3]);
  }
  const noLegacy = createDefaultWorkspace();
  noLegacy.charts[1].indicatorInstances = "bad";
  delete noLegacy.charts[1].indicators;
  assert.deepEqual(normalizeWorkspace(noLegacy).workspace.charts[1].indicators, []);
});

test("four chart slots never share instance or settings references", () => {
  const shared = collection(ma("i-a", 10), ma("i-b", 20));
  const workspace = createDefaultWorkspace();
  for (const chart of workspace.charts) chart.indicatorInstances = shared;
  const { workspace: out } = normalizeWorkspace(workspace);
  out.charts[0].indicatorInstances.instances[0].settings.period = 99;
  out.charts[0].indicatorInstances.instances.pop();
  assert.equal(shared.instances[0].settings.period, 10);
  assert.equal(shared.instances.length, 2);
  for (let slot = 1; slot < 4; slot++) {
    assert.equal(out.charts[slot].indicatorInstances.instances.length, 2);
    assert.equal(out.charts[slot].indicatorInstances.instances[0].settings.period, 10);
    assert.notEqual(out.charts[slot].indicatorInstances, out.charts[0].indicatorInstances);
    assert.notEqual(out.charts[slot].indicatorInstances.instances[0].settings, out.charts[1 + (slot % 3)].indicatorInstances.instances[0].settings);
  }
});

test("normalization does not mutate frozen input and never collapses repeated definitions or duplicate ids", () => {
  const input = JSON.parse(JSON.stringify(createDefaultWorkspace()));
  input.charts[1].indicatorInstances = collection(ma("i-a", 10), ma("i-b", 10));
  const deepFreeze = (value) => { if (value && typeof value === "object") { Object.freeze(value); Object.values(value).forEach(deepFreeze); } return value; };
  const before = JSON.stringify(input);
  const { workspace } = normalizeWorkspace(deepFreeze(input));
  assert.equal(JSON.stringify(input), before);
  assert.equal(workspace.charts[1].indicatorInstances.instances.length, 2);

  const dup = normalizeWorkspace({ charts: [{}, {}, { indicatorInstances: collection(ma("same", 10), ma("same", 20)) }] });
  assert.equal("indicatorInstances" in dup.workspace.charts[2], false);
  assert.ok(dup.warnings.some((item) => item.includes("DUPLICATE_ID")));
});

test("legacy-only workspaces keep their original shape with no instance field", () => {
  const { workspace, warnings } = normalizeWorkspace(JSON.parse(JSON.stringify(createDefaultWorkspace())));
  assert.deepEqual(warnings, []);
  assert.deepEqual(workspace.charts[0].indicators, ["MA20", "MA50", "VOL", "RSI"]);
  for (const chart of workspace.charts) assert.equal("indicatorInstances" in chart, false);
});

test("staged recovery carries indicator instances through promotion", () => {
  const older = createDefaultWorkspace();
  const newer = createDefaultWorkspace();
  newer.charts[3].indicatorInstances = collection(ma("i-a", 10), ma("i-b", 30, "pane-1"));
  delete newer.charts[3].indicators;
  delete newer.charts[3].indicatorSettings;
  const storage = createMemoryStorage({ [WORKSPACE_KEY]: envelope(older, 3), [STAGED_KEY]: envelope(newer, 4) });
  const result = loadWorkspace(storage);
  assert.equal(result.source, "staged");
  assert.deepEqual(result.workspace.charts[3].indicatorInstances, newer.charts[3].indicatorInstances);
  assert.deepEqual(JSON.parse(storage.map.get(WORKSPACE_KEY)).workspace.charts[3].indicatorInstances, newer.charts[3].indicatorInstances);
});
