import test from "node:test";
import assert from "node:assert/strict";
import { LEGACY_KEYS, WORKSPACE_KEY, loadWorkspace } from "../../src/storage/index.js";
import { createMemoryStorage } from "./memory-storage.js";

const point = (time, price) => ({ time, price });
const drawing = (id, extra = {}) => ({ id, symbol: "NVDA", timeframe: "1D", type: "trend", p1: point(1000, 10), p2: point(2000, 12), color: "#8aa3ff", width: 1.5, locked: false, hidden: false, ...extra });

function legacyFixture() {
  return {
    "northstar.symbol": "AMD",
    "northstar.timeframe": "1h",
    "northstar.theme": "light",
    "northstar.chartType": "hollow",
    "northstar.nextDrawingId": "7",
    "northstar.magnet": "true",
    "northstar.keepDrawing": "false",
    "northstar.sessionMode": "extended",
    "northstar.activeRange": "1y",
    "northstar.subchartHeight": "200",
    "northstar.panelClosed": "true",
    "northstar.chartLayout": "grid",
    "northstar.chartsLinked": "false",
    "northstar.activeChartSlot": "2",
    "northstar.savedAt": "2026-10-01T10:00:00.000Z",
    "northstar.indicators": JSON.stringify(["MA20", "RSI", "MA20"]),
    "northstar.indicatorSettings": JSON.stringify({ MA20: { visible: true, color: "#f00", length: 20 } }),
    "northstar.secondaryIndicators": JSON.stringify([["VOL"], [], ["MACD"]]),
    "northstar.secondaryIndicatorSettings": JSON.stringify([{ VOL: { visible: false } }, {}, {}]),
    "northstar.drawings": JSON.stringify([drawing("drawing-3"), drawing("drawing-6", { points: [point(1000, 10), point(1500, 11), point(2000, 12)] })]),
    "northstar.secondaryDrawings": JSON.stringify([[drawing("drawing-4", { symbol: "QQQ" })], [], []]),
    "northstar.secondaryChartTypes": JSON.stringify(["line", "area", "candles"]),
    "northstar.secondarySymbols": JSON.stringify(["QQQ", "SPY", "MSFT"]),
    "northstar.secondaryTimeframes": JSON.stringify(["5m", "1D", "1W"]),
    "northstar.secondaryViews": JSON.stringify([{ start: 10, end: 90 }, { start: 608, end: 728 }, { start: 1, end: 2 }]),
    "northstar.secondaryPriceScales": JSON.stringify([2, 1, 0.5]),
    "northstar.secondaryPriceOffsets": JSON.stringify([3, 0, -1]),
    "northstar.subPaneWeights": JSON.stringify([{ RSI: 80, VOL: 40 }, {}, { MACD: 1 }, {}]),
    "northstar.drawingFavorites": JSON.stringify(["trend", "fib"]),
    "northstar.corporateEvents": JSON.stringify({ dividend: false }),
    "northstar.customIndicatorScripts": JSON.stringify([{ id: "custom-1", title: "Mine", source: "plot(close)", overlay: false }]),
    "northstar.scriptAlertLog": JSON.stringify([{ key: "a1", message: "cross", time: 1 }]),
  };
}

test("fixture covers every schema-0 key read by app.js", () => {
  assert.deepEqual(Object.keys(legacyFixture()).sort(), [...LEGACY_KEYS].sort());
});

test("migrates every northstar.* key into an isolated per-slot v1 workspace", () => {
  const storage = createMemoryStorage(legacyFixture());
  const result = loadWorkspace(storage, { now: () => 0 });
  assert.equal(result.version, 1);
  assert.equal(result.source, "legacy");
  const { workspace } = result;

  assert.deepEqual(workspace.preferences, {
    theme: "light", sessionMode: "extended", activeRange: "1y",
    corporateEvents: { dividend: false, split: true },
    magnet: true, keepDrawing: false, drawingFavorites: ["trend", "fib"],
    panelClosed: true, subchartHeight: 200,
  });
  assert.deepEqual(workspace.layout, { chartLayout: "grid", chartsLinked: false, activeChartSlot: 2 });
  assert.equal(workspace.savedAt, "2026-10-01T10:00:00.000Z");
  assert.equal(workspace.nextDrawingId, 7);

  const [main, s1, s2, s3] = workspace.charts;
  assert.equal(workspace.charts.length, 4);
  assert.deepEqual([main.symbol, main.timeframe, main.chartType], ["AMD", "1h", "hollow"]);
  assert.deepEqual(main.indicators, ["MA20", "RSI"]);
  assert.deepEqual(main.indicatorSettings, { MA20: { visible: true, color: "#f00", length: 20 } });
  assert.deepEqual(main.drawings.map((item) => item.id), ["drawing-3", "drawing-6"]);
  assert.equal(main.drawings[1].points.length, 3);
  assert.deepEqual(main.subPaneWeights, { RSI: 80, VOL: 40 });
  assert.equal(main.view, null);

  assert.deepEqual([s1.symbol, s1.timeframe, s1.chartType, s1.priceScale, s1.priceOffset], ["QQQ", "5m", "line", 2, 3]);
  assert.deepEqual(s1.indicators, ["VOL"]);
  assert.deepEqual(s1.indicatorSettings, { VOL: { visible: false } });
  assert.deepEqual(s1.view, { start: 10, end: 90 });
  assert.deepEqual(s1.drawings.map((item) => item.id), ["drawing-4"]);
  assert.deepEqual(s2.drawings, []);
  assert.deepEqual(s2.subPaneWeights, { MACD: 1 });
  assert.deepEqual([s3.symbol, s3.timeframe, s3.indicators], ["MSFT", "1W", ["MACD"]]);

  assert.deepEqual(workspace.customIndicatorScripts, [{ id: "custom-1", title: "Mine", source: "plot(close)", overlay: false }]);
  assert.deepEqual(workspace.scriptAlertLog, [{ key: "a1", message: "cross", time: 1 }]);
  assert.ok(result.warnings.some((item) => item.includes("migrated from schema 0")));
});

test("migration persists once and legacy keys are left untouched", () => {
  const fixture = legacyFixture();
  const storage = createMemoryStorage(fixture);
  const first = loadWorkspace(storage);
  assert.equal(first.source, "legacy");
  assert.ok(storage.map.has(WORKSPACE_KEY));
  for (const [key, value] of Object.entries(fixture)) assert.equal(storage.map.get(key), value, key);

  const second = loadWorkspace(storage);
  assert.equal(second.source, "canonical");
  assert.deepEqual(second.workspace, first.workspace);
  assert.equal(second.warnings.length, 0);
});

test("persistMigration:false migrates in memory without writing", () => {
  const storage = createMemoryStorage(legacyFixture());
  const result = loadWorkspace(storage, { persistMigration: false });
  assert.equal(result.source, "legacy");
  assert.equal(storage.writes.length, 0);
});

test("one malformed legacy key falls back without discarding other keys", () => {
  const fixture = legacyFixture();
  fixture["northstar.drawings"] = "[{bad json";
  fixture["northstar.secondaryTimeframes"] = JSON.stringify(["5m", "7h", "1W"]);
  fixture["northstar.subchartHeight"] = "huge";
  fixture["northstar.magnet"] = "yes";
  const result = loadWorkspace(createMemoryStorage(fixture));
  const { workspace, warnings } = result;
  assert.deepEqual(workspace.charts[0].drawings, []);
  assert.deepEqual(workspace.charts[1].drawings.map((item) => item.id), ["drawing-4"]);
  assert.deepEqual(workspace.charts.slice(1).map((chart) => chart.timeframe), ["5m", "1D", "1W"]);
  assert.equal(workspace.preferences.subchartHeight, 128);
  assert.equal(workspace.preferences.magnet, false);
  assert.equal(workspace.charts[0].symbol, "AMD");
  assert.equal(workspace.preferences.theme, "light");
  assert.ok(warnings.some((item) => item.startsWith("northstar.drawings: malformed JSON")));
  assert.ok(warnings.some((item) => item.startsWith("charts[2].timeframe")));
  assert.ok(warnings.some((item) => item.startsWith("northstar.subchartHeight")));
  assert.ok(warnings.some((item) => item.startsWith("northstar.magnet")));
});

test("legacy numeric quirks match app.js fallbacks", () => {
  const result = loadWorkspace(createMemoryStorage({
    "northstar.subchartHeight": "0",
    "northstar.activeChartSlot": "9",
    "northstar.nextDrawingId": "0",
    "northstar.chartsLinked": "true",
    "northstar.secondaryPriceScales": JSON.stringify([50, "x", null]),
  }), { persistMigration: false });
  assert.equal(result.workspace.preferences.subchartHeight, 128);
  assert.equal(result.workspace.layout.activeChartSlot, 0);
  assert.equal(result.workspace.nextDrawingId, 1);
  assert.equal(result.workspace.layout.chartsLinked, true);
  assert.deepEqual(result.workspace.charts.slice(1).map((chart) => chart.priceScale), [8, 1, 1]);
});

test("drops invalid drawings individually and repairs id collisions", () => {
  const result = loadWorkspace(createMemoryStorage({
    "northstar.nextDrawingId": "2",
    "northstar.drawings": JSON.stringify([drawing("drawing-5"), { id: "drawing-9", p1: point(1, 1) }, drawing("drawing-5"), drawing(undefined)]),
    "northstar.secondaryDrawings": JSON.stringify([[drawing("drawing-5")], "nope", [null]]),
  }), { persistMigration: false });
  const ids = result.workspace.charts.flatMap((chart) => chart.drawings.map((item) => item.id));
  assert.deepEqual(ids, ["drawing-5", "drawing-6", "drawing-7", "drawing-8"]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(result.workspace.nextDrawingId, 9);
  assert.deepEqual(result.workspace.charts[2].drawings, []);
  assert.deepEqual(result.workspace.charts[3].drawings, []);
});

test("no legacy keys and no workspace yields defaults without writing", () => {
  const storage = createMemoryStorage({ unrelated: "x" });
  const result = loadWorkspace(storage);
  assert.equal(result.source, "default");
  assert.deepEqual(result.warnings, []);
  assert.equal(storage.writes.length, 0);
  assert.equal(result.workspace.charts[0].symbol, "NVDA");
  assert.deepEqual(result.workspace.charts.slice(1).map((chart) => chart.symbol), ["QQQ", "SPY", "TSLA"]);
});

test("schema-0 migration keeps legacy indicator fields and invents no instances", () => {
  const fixture = legacyFixture();
  const storage = createMemoryStorage(fixture);
  const { workspace } = loadWorkspace(storage);
  for (const chart of workspace.charts) assert.equal("indicatorInstances" in chart, false);
  assert.deepEqual(workspace.charts[0].indicators, ["MA20", "RSI"]);
  assert.deepEqual(workspace.charts[1].indicators, ["VOL"]);
  assert.deepEqual(workspace.charts[2].indicators, []);
  assert.deepEqual(workspace.charts[3].indicators, ["MACD"]);
  workspace.charts[1].indicatorSettings.VOL.visible = true;
  assert.deepEqual(workspace.charts[2].indicatorSettings, {});
  assert.equal(JSON.parse(storage.map.get("northstar.secondaryIndicatorSettings"))[0].VOL.visible, false);
  assert.equal(storage.map.has("northstar.indicatorInstances"), false);
  for (const [key, value] of Object.entries(fixture)) assert.equal(storage.map.get(key), value, key);
});
