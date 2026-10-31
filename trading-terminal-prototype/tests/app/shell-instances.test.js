// Drives the real app.js against a DOM stub (no browser, no server). The module source is copied to a temp
// file with a test export appended, so the shipped file is exercised unmodified apart from that export.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WORKSPACE_KEY } from "../../src/storage/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const store = new Map();
const recorded = new Map();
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
      if (key === "value" || key === "textContent" || key === "innerHTML") return "";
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
Object.assign(globalThis, {
  document: new Proxy({}, { get: (_, key) => (key === "addEventListener" ? noop : key === "hidden" ? false : key === "querySelectorAll" ? () => [] : key === "querySelector" ? (selector) => stub(selector) : stub()), set: () => true }),
  localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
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
    + "\nglobalThis.__t = { state, miniCharts, drawMiniChart, indicatorPane, indicatorPlots, indicatorSetting, commitIndicatorInstances, patchedInstances, addIndicatorInstanceToSlot, duplicateIndicatorInstanceInSlot, renameIndicatorInstanceInSlot, removeIndicatorInstanceFromSlot, toggleIndicatorVisibility, setIndicatorPane, applySavedIndicatorTemplate, promoteMiniChart };\n";
  const file = path.join(tmp, `app-${bootCount += 1}.mjs`);
  fs.writeFileSync(file, source);
  await import(pathToFileURL(file).href);
  await new Promise((resolve) => realSetTimeout(resolve, 100));
  return globalThis.__t;
}
const snapshot = (collection) => JSON.stringify(collection);

test("shell cutover: mini-chart render, instance edits, canonical persistence and slot isolation", async (t) => {
  t.after(() => { console.warn = realWarn; fs.rmSync(tmp, { recursive: true, force: true }); });
  const legacy = { "northstar.indicators": JSON.stringify(["MA20", "VOL", "RSI"]), "northstar.indicatorSettings": JSON.stringify({ MA20: { period: 33 }, RSI: { pane: "sub", subPane: "pane-RSI" } }), "northstar.symbol": "AMD", "northstar.secondaryIndicators": JSON.stringify([["MA50", "RSI"], [], []]) };
  for (const [key, value] of Object.entries(legacy)) store.set(key, value);

  let app = await boot();
  assert.deepEqual(app.state.indicatorInstances[0].instances.map((i) => i.id), ["legacy:MA20", "legacy:VOL", "legacy:RSI"]);
  assert.equal(store.has(WORKSPACE_KEY), false, "no write before the first edit");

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
