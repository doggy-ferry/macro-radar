import test from "node:test";
import assert from "node:assert/strict";
import { LEGACY_KEYS, loadWorkspace, saveWorkspace } from "../../src/storage/index.js";
import { WORKSPACE_KEY, STAGED_KEY } from "../../src/storage/schema.js";
import { WRITE_THROUGH_KEYS, updateCanonicalWorkspace, writeThroughWorkspace } from "../../src/storage/write-through.js";
import { createMemoryStorage } from "./memory-storage.js";

const INDICATOR_KEYS = ["northstar.indicators", "northstar.indicatorSettings", "northstar.secondaryIndicators", "northstar.secondaryIndicatorSettings"];
const canonical = (storage) => loadWorkspace(storage, { persistMigration: false });
const drawing = (id) => ({ id, type: "trend", p1: { time: 1, price: 2 }, p2: { time: 3, price: 4 } });

test("every legacy workspace key is routed through write-through; indicator keys are replaced by indicatorInstances", () => {
  const unrouted = LEGACY_KEYS.filter((key) => !WRITE_THROUGH_KEYS.includes(key) && !INDICATOR_KEYS.includes(key));
  assert.deepEqual(unrouted, []);
  assert.deepEqual(WRITE_THROUGH_KEYS.filter((key) => !LEGACY_KEYS.includes(key)), []);
});

const CASES = [
  ["northstar.symbol", "AMD", (ws) => ws.charts[0].symbol, "AMD"],
  ["northstar.timeframe", "1h", (ws) => ws.charts[0].timeframe, "1h"],
  ["northstar.chartType", "line", (ws) => ws.charts[0].chartType, "line"],
  ["northstar.secondarySymbols", JSON.stringify(["IWM", "DIA", "NVDA"]), (ws) => ws.charts.slice(1).map((c) => c.symbol), ["IWM", "DIA", "NVDA"]],
  ["northstar.secondaryTimeframes", JSON.stringify(["5m", "1W", "1D"]), (ws) => ws.charts.slice(1).map((c) => c.timeframe), ["5m", "1W", "1D"]],
  ["northstar.secondaryChartTypes", JSON.stringify(["area", "hollow", "line"]), (ws) => ws.charts.slice(1).map((c) => c.chartType), ["area", "hollow", "line"]],
  ["northstar.drawings", JSON.stringify([drawing("d1")]), (ws) => ws.charts[0].drawings.map((d) => d.id), ["d1"]],
  ["northstar.secondaryDrawings", JSON.stringify([[drawing("a")], [], [drawing("c")]]), (ws) => ws.charts.slice(1).map((c) => c.drawings.map((d) => d.id)), [["a"], [], ["c"]]],
  ["northstar.nextDrawingId", "42", (ws) => ws.nextDrawingId, 42],
  ["northstar.subPaneWeights", JSON.stringify([{ "pane-RSI": 2 }, {}, { x: 3 }, {}]), (ws) => ws.charts.map((c) => c.subPaneWeights), [{ "pane-RSI": 2 }, {}, { x: 3 }, {}]],
  ["northstar.secondaryViews", JSON.stringify([{ start: 10, end: 90 }, { start: 20, end: 100 }, { start: 30, end: 110 }]), (ws) => ws.charts.slice(1).map((c) => c.view), [{ start: 10, end: 90 }, { start: 20, end: 100 }, { start: 30, end: 110 }]],
  ["northstar.secondaryPriceScales", JSON.stringify([2, 3, 4]), (ws) => ws.charts.slice(1).map((c) => c.priceScale), [2, 3, 4]],
  ["northstar.secondaryPriceOffsets", JSON.stringify([.1, .2, .3]), (ws) => ws.charts.slice(1).map((c) => c.priceOffset), [.1, .2, .3]],
  ["northstar.chartLayout", "grid", (ws) => ws.layout.chartLayout, "grid"],
  ["northstar.chartsLinked", "false", (ws) => ws.layout.chartsLinked, false],
  ["northstar.activeChartSlot", "2", (ws) => ws.layout.activeChartSlot, 2],
  ["northstar.theme", "light", (ws) => ws.preferences.theme, "light"],
  ["northstar.sessionMode", "extended", (ws) => ws.preferences.sessionMode, "extended"],
  ["northstar.activeRange", "1y", (ws) => ws.preferences.activeRange, "1y"],
  ["northstar.corporateEvents", JSON.stringify({ dividend: false, split: true }), (ws) => ws.preferences.corporateEvents, { dividend: false, split: true }],
  ["northstar.magnet", "true", (ws) => ws.preferences.magnet, true],
  ["northstar.keepDrawing", "true", (ws) => ws.preferences.keepDrawing, true],
  ["northstar.drawingFavorites", JSON.stringify(["trend"]), (ws) => ws.preferences.drawingFavorites, ["trend"]],
  ["northstar.panelClosed", "true", (ws) => ws.preferences.panelClosed, true],
  ["northstar.subchartHeight", "200", (ws) => ws.preferences.subchartHeight, 200],
  ["northstar.customIndicatorScripts", JSON.stringify([{ id: "s1", title: "T", source: "indicator(\"T\")" }]), (ws) => ws.customIndicatorScripts.map((s) => s.id), ["s1"]],
  ["northstar.scriptAlertLog", "[]", (ws) => ws.scriptAlertLog, []],
  ["northstar.savedAt", "2026-01-02T03:04:05.000Z", (ws) => ws.savedAt, "2026-01-02T03:04:05.000Z"],
];

test("a write on a legacy-only profile creates the canonical workspace; later reads ignore legacy keys; every mapped key round-trips", () => {
  assert.deepEqual(CASES.map(([key]) => key).sort(), [...WRITE_THROUGH_KEYS].sort(), "case table covers every routed key");
  const legacy = { "northstar.symbol": "QQQ", "northstar.indicators": '["MA20"]', "northstar.theme": "dark" };
  const storage = createMemoryStorage({ ...legacy });
  for (const [key, text, read, expected] of CASES) {
    const result = writeThroughWorkspace(storage, key, text);
    assert.equal(result.ok, true, `${key}: ${result.error}`);
    assert.equal(storage.getItem(key), text, `${key} mirrored`);
    assert.deepEqual(read(canonical(storage).workspace), expected, key);
  }
  assert.equal(canonical(storage).source, "canonical");
  assert.equal(storage.getItem("northstar.indicators"), legacy["northstar.indicators"], "indicator legacy key never touched");
});

test("canonical wins: a stale legacy mirror is never read back or used to refresh canonical", () => {
  const storage = createMemoryStorage({ "northstar.symbol": "QQQ", "northstar.timeframe": "1D" });
  assert.equal(writeThroughWorkspace(storage, "northstar.symbol", "AMD").ok, true);
  storage.setItem("northstar.symbol", "STALE"); storage.setItem("northstar.timeframe", "1W"); // diverged legacy mirrors
  assert.equal(writeThroughWorkspace(storage, "northstar.chartLayout", "grid").ok, true);
  const { workspace, source } = canonical(storage);
  assert.equal(source, "canonical");
  assert.deepEqual([workspace.charts[0].symbol, workspace.charts[0].timeframe, workspace.layout.chartLayout], ["AMD", "1D", "grid"]);
});

test("unrelated workspace and chart fields survive a write; slots and unknown fields are preserved", () => {
  const storage = createMemoryStorage();
  const base = canonical(createMemoryStorage()).workspace;
  base.charts[2].symbol = "SPY"; base.charts[2].drawings = [drawing("keep")]; base.charts[3].priceScale = 3;
  base.customIndicatorScripts = [{ id: "s", title: "T", source: "x" }]; base.futureField = { keep: true };
  base.charts[1].futureChartField = 7;
  assert.equal(saveWorkspace(storage, base).ok, true);
  assert.equal(writeThroughWorkspace(storage, "northstar.theme", "light").ok, true);
  const { workspace } = canonical(storage);
  assert.deepEqual([workspace.charts[2].symbol, workspace.charts[2].drawings.length, workspace.charts[3].priceScale], ["SPY", 1, 3]);
  assert.deepEqual([workspace.customIndicatorScripts.length, workspace.futureField, workspace.charts[1].futureChartField], [1, { keep: true }, 7]);
  assert.equal(workspace.preferences.theme, "light");
});

test("failures are returned, not thrown; legacy mirror is skipped when the canonical write fails", () => {
  const failing = createMemoryStorage({}, { failSet: (key) => key === WORKSPACE_KEY || key === STAGED_KEY });
  const result = writeThroughWorkspace(failing, "northstar.symbol", "AMD");
  assert.equal(result.ok, false);
  assert.equal(failing.map.has("northstar.symbol"), false, "no mirror after a failed canonical write");
  assert.equal(writeThroughWorkspace(createMemoryStorage(), "northstar.unknown", "x").ok, false);
  assert.equal(writeThroughWorkspace(createMemoryStorage(), "northstar.drawings", "{not json").ok, false);
  const mirrorFails = createMemoryStorage({}, { failSet: (key) => key.startsWith("northstar.") && !key.includes("workspace") });
  assert.deepEqual(writeThroughWorkspace(mirrorFails, "northstar.symbol", "AMD"), { ok: true, error: null, mirrored: false });
  assert.equal(canonical(mirrorFails).workspace.charts[0].symbol, "AMD");
  assert.equal(updateCanonicalWorkspace(createMemoryStorage(), () => { throw new Error("boom"); }).ok, false);
});
