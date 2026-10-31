// Drives the real app.js against a DOM stub (no browser, no server). The module source is copied to a temp
// file with a test export appended, so the shipped file is exercised unmodified apart from that export.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WORKSPACE_KEY } from "../../src/storage/index.js";
import { encodeScriptAlertSourceRef } from "../../src/scripts/alert-manager.js";
import { reorderInstances } from "../../src/indicators/instance-shell.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const store = new Map();
const recorded = new Map();
const fieldValues = new Map(); // value of form controls by selector (e.g. the script editor)
const errors = [];
const noop = () => {};
// The app starts refresh timers at import; unref them so the test process can exit. Test sleeps keep the real timer.
const realSetTimeout = globalThis.setTimeout, realSetInterval = globalThis.setInterval;
globalThis.setTimeout = (...args) => realSetTimeout(...args).unref?.() ?? 0;
globalThis.setInterval = (...args) => realSetInterval(...args).unref?.() ?? 0;

function stub(selector = "") {
  return new Proxy(function () {}, {
    get(_, key) {
      if (key === Symbol.toPrimitive) return () => "";
      if (key === "then") return undefined;
      if (key === "length") return 0;
      if (key === Symbol.iterator) return function* () {};
      if (key === "dataset") return {};
      if (key === "classList") return { add: noop, remove: noop, toggle: noop, contains: () => false };
      if (key === "getBoundingClientRect") return () => ({ width: 800, height: 400, left: 0, top: 0, right: 800, bottom: 400 });
      if (key === "querySelectorAll") return () => [];
      if (key === "hidden") return false;
      if (key === "value") return fieldValues.has(selector) ? fieldValues.get(selector) : "";
      if (key === "textContent" || key === "innerHTML") return "";
      if (key === "clientHeight" || key === "clientWidth") return 400;
      return stub();
    },
    set(_, key, value) { if (key === "textContent" && selector) recorded.set(selector, value); return true; },
    apply() { return stub(); },
  });
}

// Deterministic daily bars so chart rendering (not only the empty-data state) is exercised.
function syntheticBars(count = 400) {
  const start = Date.UTC(2024, 0, 1);
  return Array.from({ length: count }, (_, i) => { const close = 100 + Math.sin(i / 9) * 8 + i * .05; return { time: start + i * 86400000, open: close - .4, high: close + 1.2, low: close - 1.3, close, volume: 1000 + (i % 17) * 50 }; });
}

let promptAnswer = null;
let failWrites = false; // simulates a full / unavailable localStorage
Object.assign(globalThis, {
  document: new Proxy({}, { get: (_, key) => (key === "addEventListener" ? noop : key === "hidden" ? false : key === "querySelectorAll" ? () => [] : key === "querySelector" ? (selector) => stub(selector) : stub()), set: () => true }),
  localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { if (failWrites) throw new Error("QuotaExceededError"); store.set(k, String(v)); }, removeItem: (k) => store.delete(k) },
  window: new Proxy(globalThis, { get: (t, k) => (k === "prompt" ? () => promptAnswer : k === "confirm" ? () => true : k === "addEventListener" ? noop : k === "devicePixelRatio" ? 1 : t[k]) }),
  location: { search: "", href: "http://x/", hash: "", origin: "http://x" },
  getComputedStyle: () => ({ getPropertyValue: () => "#fff" }),
  requestAnimationFrame: (cb) => setTimeout(cb, 0), cancelAnimationFrame: noop,
  fetch: () => Promise.resolve({ ok: true, status: 200, json: async () => ({ bars: syntheticBars(), events: [] }) }),
  ResizeObserver: class { observe() {} disconnect() {} }, IntersectionObserver: class { observe() {} disconnect() {} },
  matchMedia: () => ({ matches: false, addEventListener: noop }),
  confirm: () => true, prompt: () => promptAnswer, alert: noop, Image: class {},
});
Object.defineProperty(globalThis, "navigator", { value: { clipboard: {}, userAgent: "node" }, configurable: true });
process.on("unhandledRejection", (e) => errors.push(`unhandledRejection: ${e?.stack}`));
process.on("uncaughtException", (e) => errors.push(`uncaught: ${e?.stack}`));
const realWarn = console.warn;
console.warn = (...args) => { const text = args.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "); if (!/workspace recovery/.test(text)) errors.push(`warn: ${text.slice(0, 300)}`); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "northstar-shell-"));
let bootCount = 0;
async function boot() {
  const source = fs.readFileSync(path.join(root, "app.js"), "utf8").replaceAll('from "./src/', `from "${pathToFileURL(root).href}/src/`)
    + "\nglobalThis.__t = { state, miniCharts, drawMiniChart, indicatorPane, indicatorPlots, indicatorSetting, commitIndicatorInstances, patchedInstances, addIndicatorInstanceToSlot, duplicateIndicatorInstanceInSlot, renameIndicatorInstanceInSlot, removeIndicatorInstanceFromSlot, toggleIndicatorVisibility, setIndicatorPane, applySavedIndicatorTemplate, promoteMiniChart, indicators, customIndicatorScripts, saveScriptEditor, commitIndicatorOrder, deleteScriptEditor, selectSymbol, selectTimeframe, setChartLayout, setChartType, persistDrawings, scriptAlertCandidatesForSlot, scriptAlertSource };\n";
  const file = path.join(tmp, `app-${bootCount += 1}.mjs`);
  fs.writeFileSync(file, source);
  await import(pathToFileURL(file).href);
  await new Promise((resolve) => realSetTimeout(resolve, 100));
  return globalThis.__t;
}
const snapshot = (collection) => JSON.stringify(collection);

test.after(() => { console.warn = realWarn; fs.rmSync(tmp, { recursive: true, force: true }); });

test("shell cutover: mini-chart render, instance edits, canonical persistence and slot isolation", async () => {
  const legacy = { "northstar.indicators": JSON.stringify(["MA20", "VOL", "RSI"]), "northstar.indicatorSettings": JSON.stringify({ MA20: { period: 33 }, RSI: { pane: "sub", subPane: "pane-RSI" } }), "northstar.symbol": "AMD", "northstar.secondaryIndicators": JSON.stringify([["MA50", "RSI"], [], []]) };
  for (const [key, value] of Object.entries(legacy)) store.set(key, value);

  let app = await boot();
  assert.deepEqual(app.state.indicatorInstances[0].instances.map((i) => i.id), ["legacy:MA20", "legacy:VOL", "legacy:RSI"]);
  assert.equal(app.state.indicatorInstances[0].instances.length, 3, "legacy state migrated in memory");
  assert.ok(!store.has(WORKSPACE_KEY) || JSON.parse(store.get(WORKSPACE_KEY)).workspace.charts.every((chart) => !chart.indicatorInstances), "startup (e.g. view resets) never fabricates instance state before the first edit");

  // Regression: the mini-chart summary path (previously read a removed `.active` field) must render.
  recorded.clear();
  app.drawMiniChart(app.miniCharts[0]);
  assert.equal(recorded.get('[data-mini-timeframe="1"]'), "1D · MA · RSI", "slot 1 renders its instance summary");
  app.commitIndicatorInstances(1, app.patchedInstances(1, [["legacy:RSI", { visible: false }]]));
  recorded.clear();
  app.drawMiniChart(app.miniCharts[0]);
  assert.equal(recorded.get('[data-mini-timeframe="1"]'), "1D · MA", "hidden instances drop out of the summary");

  // Three MA copies with independent names / periods / panes.
  app.addIndicatorInstanceToSlot("MA20", 0); app.addIndicatorInstanceToSlot("MA20", 0);
  const ids = app.state.indicatorInstances[0].instances.map((i) => i.id);
  assert.equal(new Set(ids).size, 5);
  const [a, b, c] = [ids[0], ids[3], ids[4]];
  promptAnswer = "快线"; app.renameIndicatorInstanceInSlot(b, 0);
  promptAnswer = "慢线"; app.renameIndicatorInstanceInSlot(c, 0);
  app.commitIndicatorInstances(0, app.patchedInstances(0, [[a, { period: 10 }], [b, { period: 20 }], [c, { period: 50 }]]));
  app.setIndicatorPane(c, "sub", 0);
  app.toggleIndicatorVisibility(b, 0);
  app.duplicateIndicatorInstanceInSlot(c, 0);
  const copy = app.state.indicatorInstances[0].instances.find((i) => i.name === "慢线 副本");
  app.removeIndicatorInstanceFromSlot(copy.id, 0);
  const mas = () => app.state.indicatorInstances[0].instances.filter((i) => i.definitionId === "MA20").map((i) => [i.name, i.settings.period, i.settings.visible, i.settings.pane ?? null]);
  assert.deepEqual(mas(), [["MA", 10, true, null], ["快线", 20, false, null], ["慢线", 50, true, "sub"]]);

  // Canonical persistence: workspace written, legacy keys untouched, no competing shell key.
  assert.equal(store.has(WORKSPACE_KEY), true);
  assert.equal(store.has("northstar.indicatorInstances.v1"), false);
  for (const [key, value] of Object.entries(legacy)) assert.equal(store.get(key), value, `${key} untouched`);
  const saved = JSON.parse(store.get(WORKSPACE_KEY)).workspace;
  assert.equal(saved.charts[0].symbol, "AMD", "unrelated chart state carried into the canonical workspace");
  saved.charts.forEach((chart) => assert.equal("indicators" in chart || "indicatorSettings" in chart, false));

  // Reload: canonical wins and preserves ids / order / settings; slots stay isolated.
  const before = app.state.indicatorInstances.map(snapshot);
  app = await boot();
  assert.deepEqual(app.state.indicatorInstances.map(snapshot), before);
  assert.deepEqual(app.state.indicatorInstances[2].instances, []);

  // Template to another slot, then edits there do not leak back.
  const { captureInstanceTemplate } = await import(`${pathToFileURL(root).href}/src/indicators/indicator-template-instances.js`);
  const { snapshotsFromCollection, addInstanceTemplate } = await import(`${pathToFileURL(root).href}/src/indicators/instance-shell.js`);
  app.state.indicatorTemplates = addInstanceTemplate(app.state.indicatorTemplates, captureInstanceTemplate({ id: "tpl-test", name: "三均线", now: 1, snapshots: snapshotsFromCollection(app.state.indicatorInstances[0]) }));
  app.state.activeChartSlot = 2;
  app.applySavedIndicatorTemplate("tpl-test");
  const main = app.state.indicatorInstances[0].instances, slot2 = app.state.indicatorInstances[2].instances;
  assert.deepEqual(slot2.map((i) => [i.name, i.definitionId, i.settings.period]), main.map((i) => [i.name, i.definitionId, i.settings.period]));
  assert.equal(slot2.some((i) => main.some((o) => o.id === i.id && !o.id.startsWith("legacy:"))), false, "fresh ids");
  const mainBefore = snapshot(app.state.indicatorInstances[0]);
  app.toggleIndicatorVisibility(slot2[3].id, 2);
  assert.equal(snapshot(app.state.indicatorInstances[0]), mainBefore);

  // Slot exchange persists through the canonical workspace.
  const exchangeMain = snapshot(app.state.indicatorInstances[0]), exchangeSlot = snapshot(app.state.indicatorInstances[2]);
  app.promoteMiniChart(2);
  app = await boot();
  assert.equal(snapshot(app.state.indicatorInstances[0]), exchangeSlot);
  assert.equal(snapshot(app.state.indicatorInstances[2]), exchangeMain);
  // Slot exchange rewrites non-indicator legacy keys (symbol, timeframe...) by design; the indicator keys must stay frozen.
  for (const key of ["northstar.indicators", "northstar.indicatorSettings", "northstar.secondaryIndicators"]) assert.equal(store.get(key), legacy[key], `${key} still untouched`);

  assert.deepEqual(errors.filter((e) => !e.includes("template skipped")), []);
});

test("settings changed after an indicator edit write through to the canonical workspace and survive reload", async () => {
  store.clear(); errors.length = 0;
  store.set("northstar.symbol", "NVDA"); store.set("northstar.timeframe", "1D"); store.set("northstar.chartLayout", "single");
  store.set("northstar.indicators", JSON.stringify(["MA20"])); store.set("northstar.indicatorSettings", "{}");
  let app = await boot();
  assert.equal(app.state.symbol, "NVDA");
  app.addIndicatorInstanceToSlot("MA50", 0); // first edit creates the canonical workspace
  assert.equal(store.has(WORKSPACE_KEY), true);

  app.selectSymbol("TSLA");
  app.selectTimeframe("1W");
  app.setChartLayout("grid");
  app.setChartType("line");
  app.state.drawings.push({ id: "d1", type: "trend", p1: { time: 1700000000000, price: 100 }, p2: { time: 1700500000000, price: 110 }, symbol: "TSLA", timeframe: "1W" });
  app.persistDrawings(0);
  const instances = JSON.stringify(app.state.indicatorInstances[0]);

  // Tamper with the legacy mirrors: canonical must win and never be refreshed from them.
  store.set("northstar.symbol", "SPY"); store.set("northstar.timeframe", "1m"); store.set("northstar.chartLayout", "single");
  store.set("northstar.drawings", "[]");
  app = await boot();
  assert.deepEqual([app.state.symbol, app.state.timeframe, app.state.chartLayout, app.state.chartType], ["TSLA", "1W", "grid", "line"]);
  assert.deepEqual(app.state.drawings.map((d) => d.id), ["d1"]);
  assert.equal(JSON.stringify(app.state.indicatorInstances[0]), instances);
  const persisted = JSON.parse(store.get(WORKSPACE_KEY)).workspace;
  assert.deepEqual([persisted.charts[0].symbol, persisted.charts[0].timeframe, persisted.layout.chartLayout, persisted.charts[0].drawings.length], ["TSLA", "1W", "grid", 1], "tampered legacy mirrors never refresh canonical");

  // Launch-time no-op suppression: relaunching with no user change must not bump the canonical revision.
  const revision = () => JSON.parse(store.get(WORKSPACE_KEY)).revision;
  const settledRevision = revision();
  app = await boot();
  assert.equal(revision(), settledRevision, "an unchanged relaunch does not rewrite canonical");

  // A later indicator edit must not revert the earlier non-indicator changes either.
  app.addIndicatorInstanceToSlot("RSI", 0);
  app = await boot();
  assert.deepEqual([app.state.symbol, app.state.timeframe, app.state.chartLayout, app.state.drawings.length], ["TSLA", "1W", "grid", 1]);
  assert.deepEqual(errors.filter((e) => !e.includes("template skipped")), []);
});

test("script alerts: copies of one custom script resolve to their own instance settings; legacy definition refs still work", async () => {
  store.clear(); errors.length = 0;
  const source = 'indicator("T", overlay=true)\nlen = input("周期", 5, min=1, max=100)\nfast = ema(close, len)\nplot(fast, "#ffffff", 1.5, "line")\nalertcondition(crossover(close, fast), "上穿", "m")';
  store.set("northstar.customIndicatorScripts", JSON.stringify([{ id: "script-1", title: "T", source }]));
  store.set("northstar.indicators", JSON.stringify(["script-1"])); store.set("northstar.indicatorSettings", "{}");
  const app = await boot();
  const inputKey = "input_len";
  assert.equal(app.state.indicatorInstances[0].instances[0].id, "legacy:script-1");
  app.commitIndicatorInstances(0, app.patchedInstances(0, [["legacy:script-1", { [inputKey]: 5 }]]));
  app.duplicateIndicatorInstanceInSlot("legacy:script-1", 0);
  const original = app.state.indicatorInstances[0].instances[0], copy = app.state.indicatorInstances[0].instances[1];
  assert.equal(copy.settings[inputKey], 5, "duplicate copies the complete settings");
  app.commitIndicatorInstances(0, app.patchedInstances(0, [[copy.id, { [inputKey]: 13 }]]));

  const scan = app.scriptAlertCandidatesForSlot(0);
  assert.equal(scan.failed, 0);
  assert.deepEqual(scan.candidates.map((c) => c.scriptId), ["legacy:script-1", copy.id], "every new rule carries its instance id, migrated ids included");
  const resolve = (scriptId) => { const hit = app.scriptAlertSource({ sourceRef: encodeScriptAlertSourceRef({ scriptId, slot: 0, declarationIndex: 0 }) }); return hit.definition && hit.settings[inputKey]; };
  assert.equal(resolve(copy.id), 13, "instance ref uses that copy's settings");
  assert.equal(resolve("legacy:script-1"), 5);

  // A newly imported alert on the migrated instance stays bound after reorder; an old definition-id ref only falls back.
  app.commitIndicatorInstances(0, reorderInstances(app.state.indicatorInstances[0], [copy.id, "legacy:script-1"]));
  assert.equal(resolve("legacy:script-1"), 5, "new rule did not retarget after reorder");
  assert.equal(resolve("script-1"), 13, "pre-cutover definition-id ref falls back to the slot's first copy");
  app.commitIndicatorInstances(0, reorderInstances(app.state.indicatorInstances[0], ["legacy:script-1", copy.id]));
  assert.equal(resolve("script-1"), 5);
  assert.equal(resolve("ind-missing"), null, "deleted instances report a missing source");
  app.removeIndicatorInstanceFromSlot(copy.id, 0);
  assert.equal(resolve(copy.id), null);
  assert.equal(resolve("script-1"), 5, "removing a copy leaves legacy refs working");
  assert.deepEqual(errors.filter((e) => !e.includes("template skipped")), []);
});
test("a failed save leaves state and slot collections untouched for every instance write path", async () => {
  store.clear(); errors.length = 0;
  const source = 'indicator("T", overlay=true)\nlen = input("周期", 5, min=1, max=100)\nfast = ema(close, len)\nplot(fast, "#ffffff", 1.5, "line")';
  store.set("northstar.customIndicatorScripts", JSON.stringify([{ id: "script-1", title: "T", source }]));
  store.set("northstar.indicators", JSON.stringify(["MA20", "RSI", "script-1"]));
  store.set("northstar.indicatorSettings", "{}");
  store.set("northstar.secondaryIndicators", JSON.stringify([["VOL"], [], []]));
  const app = await boot();
  const { captureInstanceTemplate } = await import(`${pathToFileURL(root).href}/src/indicators/indicator-template-instances.js`);
  const { snapshotsFromCollection, addInstanceTemplate } = await import(`${pathToFileURL(root).href}/src/indicators/instance-shell.js`);
  app.state.indicatorTemplates = addInstanceTemplate(app.state.indicatorTemplates, captureInstanceTemplate({ id: "tpl-x", name: "x", now: 1, snapshots: snapshotsFromCollection(app.state.indicatorInstances[0]) }));

  const slotsBefore = app.state.indicatorInstances, perSlotBefore = [...slotsBefore], jsonBefore = JSON.stringify(slotsBefore);
  const symbolBefore = [app.state.symbol, [...app.state.secondarySymbols]];
  const assertUntouched = (label) => {
    assert.equal(app.state.indicatorInstances, slotsBefore, `${label}: state array replaced`);
    app.state.indicatorInstances.forEach((collection, slot) => assert.equal(collection, perSlotBefore[slot], `${label}: slot ${slot} replaced`));
    assert.equal(JSON.stringify(app.state.indicatorInstances), jsonBefore, `${label}: content changed`);
  };

  failWrites = true;
  errors.length = 0;
  const attempts = [
    ["add", () => app.addIndicatorInstanceToSlot("MA20", 0)],
    ["duplicate", () => app.duplicateIndicatorInstanceInSlot("legacy:MA20", 0)],
    ["rename", () => { promptAnswer = "新名称"; app.renameIndicatorInstanceInSlot("legacy:MA20", 0); }],
    ["remove", () => app.removeIndicatorInstanceFromSlot("legacy:MA20", 0)],
    ["visibility", () => app.toggleIndicatorVisibility("legacy:MA20", 0)],
    ["pane move", () => app.setIndicatorPane("legacy:MA20", "sub", 0)],
    ["settings", () => assert.equal(app.commitIndicatorInstances(0, app.patchedInstances(0, [["legacy:MA20", { period: 7 }]])), false)],
    ["reorder", () => assert.equal(app.commitIndicatorOrder(0, ["script-1", "legacy:RSI", "legacy:MA20"].map((id) => (id === "script-1" ? "legacy:script-1" : id))), false)],
    ["template apply", () => { app.state.activeChartSlot = 1; app.applySavedIndicatorTemplate("tpl-x"); app.state.activeChartSlot = 0; }],
    ["slot exchange", () => app.promoteMiniChart(1)],
    ["script delete", () => { app.state.scriptTargetId = "script-1"; app.deleteScriptEditor(); }],
  ];
  for (const [label, run] of attempts) {
    run();
    assertUntouched(label);
  }
  assert.deepEqual([app.state.symbol, [...app.state.secondarySymbols]], symbolBefore, "a failed exchange aborts before touching other state");
  assert.ok(app.indicators.some((item) => item.id === "script-1"), "a failed script delete keeps the definition");
  assert.ok(errors.filter((e) => e.includes("instance save failed")).length >= 8, "failures were reported");
  assert.equal(errors.some((e) => e.startsWith("uncaught") || e.startsWith("unhandledRejection")), false);

  // Control: once storage works again the same operation commits and persists.
  failWrites = false; errors.length = 0;
  app.addIndicatorInstanceToSlot("MA20", 0);
  assert.notEqual(app.state.indicatorInstances, slotsBefore);
  assert.equal(app.state.indicatorInstances[0].instances.length, 4);
  assert.equal(JSON.parse(store.get(WORKSPACE_KEY)).workspace.charts[0].indicatorInstances.instances.length, 4);
  app.promoteMiniChart(1);
  assert.deepEqual(app.state.indicatorInstances[1].instances.map((i) => i.definitionId), ["MA20", "RSI", "script-1", "MA20"], "exchange commits once storage recovers");
});
test("script save and delete are one canonical transaction with the four instance collections", async () => {
  store.clear(); errors.length = 0; fieldValues.clear();
  const v1 = 'indicator("T", overlay=true)\nlen = input("周期", 5, min=1, max=100)\nfast = ema(close, len)\nplot(fast, "#ffffff", 1.5, "line")';
  const v2 = 'indicator("T2", overlay=true)\nlen = input("周期", 5, min=1, max=100)\nmult = input("倍数", 2, min=1, max=10)\nfast = ema(close, len)\nplot(fast, "#ffffff", 1.5, "line")';
  const brandNew = 'indicator("N", overlay=true)\nlen = input("周期", 7, min=1, max=100)\nfast = ema(close, len)\nplot(fast, "#00ff00", 1.5, "line")';
  store.set("northstar.customIndicatorScripts", JSON.stringify([{ id: "script-1", title: "T", source: v1 }]));
  store.set("northstar.indicators", JSON.stringify(["script-1"])); store.set("northstar.indicatorSettings", "{}");
  const app = await boot();
  app.addIndicatorInstanceToSlot("RSI", 0); // creates the canonical workspace
  const canonicalWs = () => JSON.parse(store.get(WORKSPACE_KEY)).workspace, revision = () => JSON.parse(store.get(WORKSPACE_KEY)).revision;
  const world = () => JSON.stringify({
    canonical: store.get(WORKSPACE_KEY), mirror: store.get("northstar.customIndicatorScripts"), scripts: app.customIndicatorScripts,
    definitions: app.indicators.filter((d) => d.custom).map((d) => [d.id, d.name, d.source, d.defaults]), instances: app.state.indicatorInstances, target: app.state.scriptTargetId,
  });
  const instancesRef = () => app.state.indicatorInstances;

  // --- edit an existing script: failure changes nothing --------------------------------------------------------
  fieldValues.set("#scriptSource", v2); app.state.scriptTargetId = "script-1";
  let before = world(), ref = instancesRef();
  failWrites = true; errors.length = 0;
  app.saveScriptEditor();
  failWrites = false;
  assert.equal(world(), before, "failed edit: canonical, mirror, scripts, definitions, instances unchanged");
  assert.equal(instancesRef(), ref);
  assert.ok(errors.some((e) => e.includes("script + instance save failed")));
  // --- success: script and instances land in the same revision -------------------------------------------------
  const revBefore = revision();
  app.saveScriptEditor();
  assert.equal(revision(), revBefore + 1, "one canonical revision for script + instances");
  assert.match(canonicalWs().customIndicatorScripts[0].source, /mult/);
  const migrated = canonicalWs().charts[0].indicatorInstances.instances.find((i) => i.id === "legacy:script-1");
  assert.equal(migrated.settings.input_mult, 2, "existing copy gained the new input in the same revision");
  assert.match(app.indicators.find((d) => d.id === "script-1").source, /mult/);
  assert.equal(JSON.parse(store.get("northstar.customIndicatorScripts"))[0].source, v2.trim(), "legacy mirror follows canonical");

  // --- create a new script: failure leaves no definition, script or instance ----------------------------------------
  fieldValues.set("#scriptSource", brandNew); app.state.scriptTargetId = null;
  before = world(); ref = instancesRef();
  failWrites = true; errors.length = 0;
  app.saveScriptEditor();
  failWrites = false;
  assert.equal(world(), before, "failed create: nothing changed");
  assert.equal(instancesRef(), ref);
  assert.equal(app.state.scriptTargetId, null);
  const rev2 = revision();
  app.saveScriptEditor();
  assert.equal(revision(), rev2 + 1);
  const created = canonicalWs().customIndicatorScripts.find((s) => s.id !== "script-1");
  assert.ok(created, "new script persisted");
  assert.ok(canonicalWs().charts[0].indicatorInstances.instances.some((i) => i.definitionId === created.id), "its instance persisted in the same revision");
  assert.ok(app.indicators.some((d) => d.id === created.id) && app.customIndicatorScripts.some((s) => s.id === created.id));
  assert.equal(app.state.scriptTargetId, created.id);

  // --- delete: failure changes nothing; success removes script and every instance in one revision ------------
  app.state.scriptTargetId = "script-1";
  before = world(); ref = instancesRef();
  failWrites = true; errors.length = 0;
  app.deleteScriptEditor();
  failWrites = false;
  assert.equal(world(), before, "failed delete: nothing changed");
  assert.equal(instancesRef(), ref);
  const rev3 = revision();
  app.deleteScriptEditor();
  assert.equal(revision(), rev3 + 1);
  assert.deepEqual(canonicalWs().customIndicatorScripts.map((s) => s.id), [created.id]);
  assert.equal(canonicalWs().charts.some((chart) => chart.indicatorInstances.instances.some((i) => i.definitionId === "script-1")), false);
  assert.equal(app.indicators.some((d) => d.id === "script-1"), false);
  assert.deepEqual(JSON.parse(store.get("northstar.customIndicatorScripts")).map((s) => s.id), [created.id]);
  assert.equal(errors.some((e) => e.startsWith("uncaught") || e.startsWith("unhandledRejection")), false);
});