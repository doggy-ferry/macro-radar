import test from "node:test";
import assert from "node:assert/strict";
import {
  addInstanceTemplate, appendDefinitionInstance, applyTemplateToCollection, buildDefinitionCatalog,
  calculationCacheKey, createInstanceIdFactory, defaultSubPaneKey, duplicateInstance, getInstanceTemplate,
  removeInstanceTemplate, renameInstanceTemplate, reorderInstances, replaceInstanceTemplateSnapshots, resolveShellInstanceSlots,
  resolveScriptAlertInstance, resolveSlotCollection, saveScriptsAndInstances, saveShellInstances, scriptAlertSourceId, snapshotsFromCollection,
} from "../../src/indicators/instance-shell.js";
import {
  createIndicatorInstanceCollection, getIndicatorInstance, removeIndicatorInstance, replaceIndicatorInstanceSettings,
  serializeIndicatorInstanceCollection,
} from "../../src/indicators/indicator-instances.js";
import { captureInstanceTemplate, createInstanceTemplateLibrary, migrateIndicatorTemplateLibraryV1 } from "../../src/indicators/indicator-template-instances.js";
import { createIndicatorTemplateLibrary } from "../../src/indicators/indicator-templates.js";
import { createMemoryStorage } from "../storage/memory-storage.js";
import { WORKSPACE_KEY, STAGED_KEY, loadWorkspace, saveWorkspace } from "../../src/storage/index.js";

const DEFINITIONS = [
  { id: "MA20", name: "移动平均线", shortName: "MA", overlay: true, defaults: { visible: true, period: 20, color: "#f0b95a", width: 1.4 } },
  { id: "MA50", name: "移动平均线", shortName: "MA", overlay: true, defaults: { visible: true, period: 50, color: "#6d8dff", width: 1.5 } },
  { id: "RSI", name: "相对强弱指数", shortName: "RSI", overlay: false, defaults: { visible: true, period: 14, upper: 70, lower: 30, color: "#a88bff", width: 1.4 } },
  { id: "VOL", name: "成交量", shortName: "Volume", overlay: true, defaults: { visible: true, maPeriod: 20, color: "#7d8797", width: 1 } },
];
const catalog = buildDefinitionCatalog(DEFINITIONS);
const byId = (id) => DEFINITIONS.find((item) => item.id === id);
const sequence = (prefix = "t") => { let n = 0; return () => `${prefix}-${++n}`; };
const idsOf = (collection) => collection.instances.map((instance) => instance.id);

test("legacy state migrates once in memory with deterministic ids and unchanged visible settings", () => {
  const chart = { indicators: ["MA20", "VOL", "RSI", "MA20", "GHOST"], indicatorSettings: { MA20: { period: 33, color: "#111111" }, RSI: { pane: "sub", subPane: "pane-RSI" } } };
  const first = resolveSlotCollection({ chart, catalog }), second = resolveSlotCollection({ chart, catalog });
  assert.equal(first.source, "legacy");
  assert.deepEqual(idsOf(first.collection), ["legacy:MA20", "legacy:VOL", "legacy:RSI"]);
  assert.equal(serializeIndicatorInstanceCollection(first.collection), serializeIndicatorInstanceCollection(second.collection));
  const ma = getIndicatorInstance(first.collection, "legacy:MA20");
  assert.deepEqual(ma.settings, { visible: true, period: 33, color: "#111111", width: 1.4 });
  assert.equal(ma.name, "MA");
  assert.deepEqual(getIndicatorInstance(first.collection, "legacy:RSI").settings, { visible: true, period: 14, upper: 70, lower: 30, color: "#a88bff", width: 1.4, pane: "sub", subPane: "pane-RSI" });
  assert.deepEqual(first.warnings.map((item) => [item.code, item.definitionId]), [["UNAVAILABLE_DEFINITION", "GHOST"]]);
  assert.deepEqual(chart.indicators, ["MA20", "VOL", "RSI", "MA20", "GHOST"], "input is not mutated");
});

test("startup: canonical indicatorInstances win over legacy fields; corrupt canonical falls back to legacy", () => {
  const canonical = JSON.parse(serializeCollection([{ id: "c1", definitionId: "RSI", name: "canon", settings: { visible: true } }]));
  const chart = { indicatorInstances: canonical, indicators: ["MA20"], indicatorSettings: {} };
  const resolved = resolveSlotCollection({ chart, catalog });
  assert.deepEqual([resolved.source, ...idsOf(resolved.collection)], ["canonical", "c1"]);
  const corrupt = resolveSlotCollection({ chart: { indicatorInstances: { version: 1, instances: "nope" }, indicators: ["MA20"], indicatorSettings: {} }, catalog });
  assert.equal(corrupt.source, "legacy");
  assert.deepEqual(idsOf(corrupt.collection), ["legacy:MA20"]);
  assert.ok(corrupt.warnings.some((item) => item.code === "INVALID_INSTANCES"));
});

test("repeated definitions survive resolution; unavailable stored definitions are reported not fabricated", () => {
  const stored = JSON.parse(serializeCollection([
    { id: "a", definitionId: "MA20", name: "fast", settings: { period: 10 } },
    { id: "b", definitionId: "MA20", name: "mid", settings: { period: 20 } },
    { id: "c", definitionId: "MA20", name: "slow", settings: { period: 50 } },
    { id: "d", definitionId: "SCRIPT-GONE", name: "gone", settings: {} },
  ]));
  const resolved = resolveSlotCollection({ chart: { indicatorInstances: stored }, catalog });
  assert.deepEqual(idsOf(resolved.collection), ["a", "b", "c"]);
  assert.deepEqual(resolved.warnings.map((item) => item.definitionId), ["SCRIPT-GONE"]);
});

function serializeCollection(instances) { return serializeIndicatorInstanceCollection(createIndicatorInstanceCollection(instances)); }

test("add always creates a fresh instance and independent edits do not touch siblings", () => {
  const nextId = sequence();
  let collection = createIndicatorInstanceCollection([]);
  for (let index = 0; index < 3; index += 1) collection = appendDefinitionInstance(collection, byId("MA20"), nextId());
  assert.deepEqual(idsOf(collection), ["t-1", "t-2", "t-3"]);
  collection = replaceIndicatorInstanceSettings(collection, "t-1", { ...getIndicatorInstance(collection, "t-1").settings, period: 10, color: "#ff0000", pane: "main" });
  collection = replaceIndicatorInstanceSettings(collection, "t-3", { ...getIndicatorInstance(collection, "t-3").settings, period: 50, visible: false, pane: "sub", subPane: "pane-t-3" });
  assert.deepEqual(collection.instances.map((item) => item.settings.period), [10, 20, 50]);
  const afterDelete = removeIndicatorInstance(collection, "t-2");
  assert.deepEqual(afterDelete.instances.map((item) => [item.id, item.settings.period]), [["t-1", 10], ["t-3", 50]]);
  assert.equal(getIndicatorInstance(afterDelete, "t-3").settings.visible, false);
  assert.equal(getIndicatorInstance(afterDelete, "t-1").settings.visible, true);
});

test("duplicate copies settings, inserts after the source, and gets its own default sub-pane", () => {
  const base = createIndicatorInstanceCollection([
    { id: "legacy:RSI", definitionId: "RSI", name: "RSI", settings: { period: 14, pane: "sub", subPane: "pane-RSI" } },
    { id: "legacy:VOL", definitionId: "VOL", name: "Volume", settings: { maPeriod: 20 } },
  ]);
  const copy = duplicateInstance(base, "legacy:RSI", "ind-new");
  assert.deepEqual(idsOf(copy), ["legacy:RSI", "ind-new", "legacy:VOL"]);
  const duplicated = getIndicatorInstance(copy, "ind-new");
  assert.equal(duplicated.name, "RSI 副本");
  assert.deepEqual(duplicated.settings, { period: 14, pane: "sub" });
  assert.equal(defaultSubPaneKey(duplicated), "pane-ind-new");
  assert.equal(defaultSubPaneKey(getIndicatorInstance(copy, "legacy:RSI")), "pane-RSI");
  assert.notEqual(duplicated.settings, getIndicatorInstance(copy, "legacy:RSI").settings);
  assert.throws(() => duplicateInstance(base, "missing", "x"), /不存在/);
});

test("duplicate names stay within the 80 code unit limit", () => {
  const name = "名".repeat(80);
  const base = createIndicatorInstanceCollection([{ id: "a", definitionId: "RSI", name, settings: {} }]);
  const copy = duplicateInstance(base, "a", "b");
  assert.ok(getIndicatorInstance(copy, "b").name.length <= 80);
});

test("reorder uses instance ids and rejects partial or foreign orders", () => {
  let collection = createIndicatorInstanceCollection([]);
  const nextId = sequence();
  for (const definition of ["MA20", "MA20", "RSI"]) collection = appendDefinitionInstance(collection, byId(definition), nextId());
  assert.deepEqual(idsOf(reorderInstances(collection, ["t-3", "t-1", "t-2"])), ["t-3", "t-1", "t-2"]);
  assert.throws(() => reorderInstances(collection, ["t-1", "t-2"]), RangeError);
  assert.throws(() => reorderInstances(collection, ["t-1", "t-1", "t-2"]), RangeError);
  assert.throws(() => reorderInstances(collection, ["t-1", "t-2", "zzz"]), RangeError);
});

test("id factory prefers randomUUID, checks collisions, and falls back safely", () => {
  const taken = new Set(["ind-u1"]);
  const uuids = ["u1", "u1", "u2"];
  const factory = createInstanceIdFactory({ randomUUID: () => uuids.shift(), isTaken: (id) => taken.has(id) });
  assert.equal(factory(), "ind-u2", "taken and repeated uuids are skipped");
  const fallback = createInstanceIdFactory({ randomUUID: undefined, isTaken: (id) => id === "ind-local-1" });
  assert.deepEqual([fallback(), fallback()], ["ind-local-2", "ind-local-3"]);
  const throwing = createInstanceIdFactory({ randomUUID: () => { throw new Error("no crypto"); } });
  assert.equal(throwing(), "ind-local-1");
  assert.ok(![factory(), fallback(), throwing()].some((id) => id.startsWith("legacy:")));
});

const LEGACY_KEYS = {
  "northstar.symbol": "AMD", "northstar.indicators": '["MA20","RSI"]', "northstar.indicatorSettings": '{"MA20":{"period":9}}',
  "northstar.secondarySymbols": '["QQQ","SPY","TSLA"]', "northstar.secondaryIndicators": '[["VOL"],[],["MA50"]]',
};
const slotsFor = (prefix) => [0, 1, 2, 3].map((slot) => createIndicatorInstanceCollection(slot === 2 ? [] : [{ id: `${prefix}${slot}-a`, definitionId: "MA20", name: `n${slot}`, settings: { period: slot + 1, visible: slot !== 1 } }]));

test("first edit on a legacy-only profile creates the canonical workspace and leaves legacy keys untouched", () => {
  const storage = createMemoryStorage({ ...LEGACY_KEYS });
  const loaded = loadWorkspace(storage, { persistMigration: false });
  assert.equal(loaded.source, "legacy");
  assert.equal(storage.map.has(WORKSPACE_KEY), false);
  const startup = resolveShellInstanceSlots(loaded.workspace.charts, catalog);
  assert.deepEqual(startup.sources, ["legacy", "legacy", "legacy", "legacy"]);
  assert.deepEqual(idsOf(startup.collections[1]), ["legacy:VOL"]);
  assert.deepEqual(idsOf(startup.collections[2]), []);
  assert.deepEqual(idsOf(startup.collections[3]), ["legacy:MA50"]);
  assert.deepEqual(saveShellInstances(storage, startup.collections), { ok: true, error: null });
  assert.equal(storage.map.has(WORKSPACE_KEY), true);
  for (const [key, value] of Object.entries(LEGACY_KEYS)) assert.equal(storage.getItem(key), value, `${key} unchanged`);
  assert.ok(storage.writes.every((key) => [WORKSPACE_KEY, STAGED_KEY].includes(key)), `only workspace keys written: ${storage.writes}`);
  const reloaded = loadWorkspace(storage, { persistMigration: false });
  assert.equal(reloaded.source, "canonical");
  assert.equal(reloaded.workspace.charts[0].symbol, "AMD");
  reloaded.workspace.charts.forEach((chart) => assert.equal("indicators" in chart || "indicatorSettings" in chart, false, "no competing legacy fields"));
});

test("edits persist through canonical reload; canonical wins over legacy keys; four slots stay isolated", () => {
  const storage = createMemoryStorage({ ...LEGACY_KEYS });
  const first = slotsFor("s");
  assert.equal(saveShellInstances(storage, first).ok, true);
  const reload = () => resolveShellInstanceSlots(loadWorkspace(storage, { persistMigration: false }).workspace.charts, catalog);
  let startup = reload();
  assert.deepEqual(startup.sources, ["canonical", "canonical", "canonical", "canonical"]);
  startup.collections.forEach((collection, slot) => assert.equal(serializeIndicatorInstanceCollection(collection), serializeIndicatorInstanceCollection(first[slot])));
  assert.deepEqual(idsOf(startup.collections[2]), [], "an emptied slot stays empty instead of re-migrating legacy ids");
  const edited = [...startup.collections];
  edited[3] = replaceIndicatorInstanceSettings(edited[3], "s3-a", { period: 99 });
  assert.equal(saveShellInstances(storage, edited).ok, true);
  startup = reload();
  assert.deepEqual(startup.collections.map((c) => c.instances.map((i) => i.settings.period ?? null)), [[1], [2], [], [99]]);
  assert.equal(storage.getItem("northstar.indicators"), LEGACY_KEYS["northstar.indicators"]);
});

test("saving preserves unrelated workspace fields, unknown fields and other chart state", () => {
  const storage = createMemoryStorage();
  const drawing = { id: "d1", type: "trend", p1: { time: 1, price: 2 }, p2: { time: 3, price: 4 } };
  const base = loadWorkspace(createMemoryStorage(), { persistMigration: false }).workspace;
  base.preferences.theme = "light";
  base.layout.chartLayout = "grid";
  base.charts[0].symbol = "AMD"; base.charts[0].drawings = [drawing]; base.charts[0].subPaneWeights = { "pane-RSI": 2 };
  base.charts[1].timeframe = "1h"; base.charts[1].priceScale = 2;
  base.customIndicatorScripts = [{ id: "script-1", title: "T", source: "indicator(\"T\")" }];
  base.nextDrawingId = 7;
  base.futureField = { keep: true };
  assert.equal(saveWorkspace(storage, base).ok, true);
  assert.equal(saveShellInstances(storage, slotsFor("p")).ok, true);
  const after = loadWorkspace(storage, { persistMigration: false }).workspace;
  assert.equal(after.preferences.theme, "light");
  assert.equal(after.layout.chartLayout, "grid");
  assert.deepEqual([after.charts[0].symbol, after.charts[0].drawings.length, after.charts[0].subPaneWeights], ["AMD", 1, { "pane-RSI": 2 }]);
  assert.deepEqual([after.charts[1].timeframe, after.charts[1].priceScale], ["1h", 2]);
  assert.deepEqual(after.customIndicatorScripts.map((s) => s.id), ["script-1"]);
  assert.equal(after.nextDrawingId, 7);
  assert.deepEqual(after.futureField, { keep: true });
  assert.deepEqual(idsOf(createIndicatorInstanceCollection(after.charts[1].indicatorInstances.instances)), ["p1-a"]);
});

test("save failures and bad input are reported, never thrown", () => {
  const failing = createMemoryStorage({}, { failSet: () => true });
  assert.equal(saveShellInstances(failing, slotsFor("f")).ok, false);
  assert.equal(saveShellInstances(createMemoryStorage(), []).ok, false);
  const unreadable = createMemoryStorage({}, { failGet: () => true });
  assert.doesNotThrow(() => saveShellInstances(unreadable, slotsFor("u")));
});

test("slot exchange swaps whole collections; instances never leak between slots", () => {
  const nextId = sequence("x");
  let main = appendDefinitionInstance(createIndicatorInstanceCollection([]), byId("MA20"), nextId());
  let sub = appendDefinitionInstance(appendDefinitionInstance(createIndicatorInstanceCollection([]), byId("RSI"), nextId()), byId("RSI"), nextId());
  [main, sub] = [sub, main];
  assert.deepEqual([idsOf(main), idsOf(sub)], [["x-2", "x-3"], ["x-1"]]);
  main = replaceIndicatorInstanceSettings(main, "x-2", { period: 2 });
  assert.equal(getIndicatorInstance(sub, "x-1").settings.period, 20);
  assert.equal(getIndicatorInstance(main, "x-1"), null);
});

test("template round-trip: repeated MA copies apply to another slot as fresh detached instances", () => {
  const nextId = sequence("src");
  let source = createIndicatorInstanceCollection([]);
  for (const period of [10, 20, 50]) {
    const id = nextId();
    source = appendDefinitionInstance(source, byId("MA20"), id);
    source = replaceIndicatorInstanceSettings(source, id, { ...getIndicatorInstance(source, id).settings, period, pane: period === 50 ? "sub" : "main", subPane: "pane-shared" });
  }
  const captured = captureInstanceTemplate({ id: "tpl-1", name: "triple", now: 5, snapshots: snapshotsFromCollection(source) });
  const library = addInstanceTemplate(createInstanceTemplateLibrary([]), captured);
  const template = getInstanceTemplate(library, "tpl-1");
  const dst = sequence("dst");
  const once = applyTemplateToCollection(template, catalog, () => dst());
  const twice = applyTemplateToCollection(template, catalog, () => dst());
  assert.deepEqual(idsOf(once.collection), ["dst-1", "dst-2", "dst-3"]);
  assert.deepEqual(idsOf(twice.collection), ["dst-4", "dst-5", "dst-6"]);
  assert.deepEqual(once.collection.instances.map((item) => [item.definitionId, item.settings.period]), [["MA20", 10], ["MA20", 20], ["MA20", 50]]);
  assert.deepEqual(once.collection.instances.map((item) => item.settings.pane), ["main", "main", "sub"]);
  assert.ok(once.collection.instances.every((item) => !idsOf(source).includes(item.id)));
  assert.deepEqual(once.warnings, []);
});

test("applying a template skips unavailable definitions with warnings and can yield an empty result", () => {
  const library = addInstanceTemplate(createInstanceTemplateLibrary([]), captureInstanceTemplate({
    id: "t", name: "mix", now: 1,
    snapshots: [{ definitionId: "RSI", name: "r", settings: {} }, { definitionId: "script-9", name: "s", settings: {} }],
  }));
  const applied = applyTemplateToCollection(getInstanceTemplate(library, "t"), catalog, sequence("n"));
  assert.deepEqual(idsOf(applied.collection), ["n-1"]);
  assert.deepEqual(applied.warnings.map((item) => item.definitionId), ["script-9"]);
  const none = applyTemplateToCollection(getInstanceTemplate(library, "t"), { VOL: catalog.VOL }, sequence("n"));
  assert.deepEqual([none.collection.instances.length, none.warnings.length], [0, 2]);
});

test("a v1 template library upgrades and applies; chart context fields never reach instances", () => {
  const v1 = createIndicatorTemplateLibrary([{
    id: "old", name: "old", createdAt: 1, updatedAt: 1,
    indicators: [{ definitionId: "MA20", settings: { period: 7, symbol: "AAPL", timeframe: "1D", pane: "main" } }],
  }]);
  const upgraded = migrateIndicatorTemplateLibraryV1(v1);
  const applied = applyTemplateToCollection(getInstanceTemplate(upgraded, "old"), catalog, sequence("a"));
  const [instance] = applied.collection.instances;
  assert.deepEqual([instance.id, instance.definitionId, instance.name], ["a-1", "MA20", "MA20"]);
  assert.deepEqual(instance.settings, { period: 7, pane: "main" });
});

test("template library mutators rename, replace, remove and keep order", () => {
  let library = createInstanceTemplateLibrary([]);
  for (const id of ["a", "b"]) library = addInstanceTemplate(library, captureInstanceTemplate({ id, name: id, now: 10, snapshots: [{ definitionId: "RSI", name: "r", settings: { period: 14 } }] }));
  library = renameInstanceTemplate(library, "a", "alpha", 20);
  assert.deepEqual(library.templates.map((item) => [item.id, item.name, item.updatedAt]), [["a", "alpha", 20], ["b", "b", 10]]);
  library = replaceInstanceTemplateSnapshots(library, "b", [{ definitionId: "MA20", name: "m", settings: { period: 3 } }, { definitionId: "MA20", name: "n", settings: { period: 4 } }], 30);
  assert.deepEqual(getInstanceTemplate(library, "b").indicators.map((item) => item.name), ["m", "n"]);
  assert.throws(() => addInstanceTemplate(library, getInstanceTemplate(library, "a")), (error) => error.code === "DUPLICATE_ID");
  assert.throws(() => renameInstanceTemplate(library, "zzz", "x", 40), RangeError);
  library = removeInstanceTemplate(library, "a");
  assert.deepEqual(library.templates.map((item) => item.id), ["b"]);
  assert.throws(() => removeInstanceTemplate(library, "a"), RangeError);
});

test("calculation cache key ignores display names and instance identity", () => {
  const params = { length: 20, source: "close" };
  assert.equal(calculationCacheKey("SMA", params), calculationCacheKey("SMA", { length: 20, source: "close" }));
  assert.notEqual(calculationCacheKey("SMA", params), calculationCacheKey("SMA", { length: 21, source: "close" }));
  assert.notEqual(calculationCacheKey("SMA", params), calculationCacheKey("EMA", params));
});

test("script alert sources: every new ref carries the instance id, migrated `legacy:` ids included", () => {
  const slot0 = createIndicatorInstanceCollection([
    { id: "legacy:script-1", definitionId: "script-1", name: "S", settings: { input_len: 5 } },
    { id: "ind-copy", definitionId: "script-1", name: "S2", settings: { input_len: 9 } },
  ]);
  assert.deepEqual(slot0.instances.map(scriptAlertSourceId), ["legacy:script-1", "ind-copy"]);
  assert.ok(slot0.instances.every((instance) => scriptAlertSourceId(instance) !== instance.definitionId), "never a definition-bound ref");
});

test("script alert resolver: instance id first, other slots next, then legacy definition id; unknown refs are null", () => {
  const collections = [
    createIndicatorInstanceCollection([
      { id: "legacy:script-1", definitionId: "script-1", name: "S", settings: { input_len: 5 } },
      { id: "ind-copy", definitionId: "script-1", name: "S2", settings: { input_len: 9 } },
    ]),
    createIndicatorInstanceCollection([{ id: "ind-moved", definitionId: "script-1", name: "S3", settings: { input_len: 20 } }]),
    createIndicatorInstanceCollection([]),
    createIndicatorInstanceCollection([]),
  ];
  const settings = (ref) => { const hit = resolveScriptAlertInstance(collections, ref); return hit && [hit.via, hit.slot, hit.instance.settings.input_len]; };
  assert.deepEqual(settings({ slot: 0, scriptId: "ind-copy" }), ["instance", 0, 9], "distinct copies resolve to their own settings");
  assert.deepEqual(settings({ slot: 0, scriptId: "legacy:script-1" }), ["instance", 0, 5]);
  assert.deepEqual(settings({ slot: 0, scriptId: "script-1" }), ["definition", 0, 5], "legacy definition-id ref uses the slot's first copy");
  assert.deepEqual(settings({ slot: 0, scriptId: "ind-moved" }), ["instance", 1, 20], "instance moved by a slot exchange is still found");
  assert.deepEqual(settings({ slot: 2, scriptId: "script-1" }), null, "definition fallback never crosses slots");
  assert.equal(resolveScriptAlertInstance(collections, { slot: 0, scriptId: "ind-gone" }), null);
  assert.equal(resolveScriptAlertInstance(collections, null), null);
});

test("a newly imported alert on a migrated instance stays bound through duplicate and reorder; an old definition-id ref falls back", () => {
  let slot0 = createIndicatorInstanceCollection([{ id: "legacy:script-1", definitionId: "script-1", name: "S", settings: { input_len: 5 } }]);
  const newRef = { slot: 0, scriptId: scriptAlertSourceId(slot0.instances[0]) }, oldRef = { slot: 0, scriptId: "script-1" };
  assert.equal(newRef.scriptId, "legacy:script-1");
  slot0 = duplicateInstance(slot0, "legacy:script-1", "ind-copy");
  slot0 = replaceIndicatorInstanceSettings(slot0, "ind-copy", { input_len: 13 });
  slot0 = reorderInstances(slot0, ["ind-copy", "legacy:script-1"]);
  const len = (ref) => { const hit = resolveScriptAlertInstance([slot0, slot0, slot0, slot0], ref); return hit && [hit.via, hit.instance.id, hit.instance.settings.input_len]; };
  assert.deepEqual(len(newRef), ["instance", "legacy:script-1", 5], "new rule still targets the instance it was imported on");
  // Old pre-cutover ref: resolved only by the definition fallback (first copy of that definition in the slot).
  assert.deepEqual(len(oldRef), ["definition", "ind-copy", 13]);
  assert.equal(resolveScriptAlertInstance([createIndicatorInstanceCollection([]), slot0, slot0, slot0], oldRef), null);
});
const scriptRecord = (id, source = "indicator(\"T\")") => ({ id, title: "T", source });
const workspaceOf = (storage) => loadWorkspace(storage, { persistMigration: false }).workspace;
const revisionNow = (storage) => JSON.parse(storage.getItem(WORKSPACE_KEY)).revision;

test("script list and four instance collections change in the same canonical revision", () => {
  const storage = createMemoryStorage({ "northstar.customIndicatorScripts": "[]", "northstar.indicators": '["MA20"]' });
  assert.equal(saveShellInstances(storage, slotsFor("a")).ok, true);
  const before = revisionNow(storage);
  const collections = slotsFor("b");
  const result = saveScriptsAndInstances(storage, [scriptRecord("script-1")], collections);
  assert.deepEqual([result.ok, result.changed, result.mirrored], [true, true, true]);
  assert.equal(revisionNow(storage), before + 1, "exactly one canonical revision for both changes");
  const workspace = workspaceOf(storage);
  assert.deepEqual(workspace.customIndicatorScripts.map((s) => s.id), ["script-1"]);
  workspace.charts.forEach((chart, slot) => assert.equal(serializeIndicatorInstanceCollection(chart.indicatorInstances), serializeIndicatorInstanceCollection(collections[slot])));
  assert.equal(storage.getItem("northstar.customIndicatorScripts"), JSON.stringify([scriptRecord("script-1")]), "legacy mirror follows");
  assert.equal(storage.getItem("northstar.indicators"), '["MA20"]', "legacy indicator keys untouched");
});

test("a failed script + instance save changes nothing: canonical, legacy mirror and revision stay", () => {
  let failing = false;
  const storage = createMemoryStorage({ "northstar.customIndicatorScripts": "[]" }, { failSet: () => failing });
  assert.equal(saveScriptsAndInstances(storage, [scriptRecord("old")], slotsFor("a")).ok, true);
  const canonicalBefore = storage.getItem(WORKSPACE_KEY), mirrorBefore = storage.getItem("northstar.customIndicatorScripts");
  failing = true;
  const result = saveScriptsAndInstances(storage, [scriptRecord("old"), scriptRecord("new")], slotsFor("b"));
  assert.deepEqual([result.ok, result.mirrored], [false, false]);
  failing = false;
  assert.equal(storage.getItem(WORKSPACE_KEY), canonicalBefore);
  assert.equal(storage.getItem("northstar.customIndicatorScripts"), mirrorBefore, "no mirror after a failed canonical write");
  assert.equal(storage.map.has(STAGED_KEY), false, "no stray staged copy");
  assert.equal(saveScriptsAndInstances(storage, "nope", slotsFor("c")).ok, false);
  assert.equal(saveScriptsAndInstances(storage, [], []).ok, false);
  assert.equal(storage.getItem(WORKSPACE_KEY), canonicalBefore);
});

test("legacy mirror failure never fails the canonical script + instance transaction", () => {
  const storage = createMemoryStorage({}, { failSet: (key) => key === "northstar.customIndicatorScripts" });
  const result = saveScriptsAndInstances(storage, [scriptRecord("s")], slotsFor("m"));
  assert.deepEqual([result.ok, result.mirrored], [true, false]);
  assert.deepEqual(workspaceOf(storage).customIndicatorScripts.map((s) => s.id), ["s"]);
});