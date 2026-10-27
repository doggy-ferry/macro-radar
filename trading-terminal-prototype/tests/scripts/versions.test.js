import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_SCRIPT_VERSIONS,
  clearDraft,
  commitScriptSave,
  createScriptRecord,
  draftStorageKey,
  findVersion,
  isMaterialChange,
  listVersions,
  normalizeVersions,
  parseDraft,
  readDraft,
  serializeDraft,
  shouldRestoreDraft,
  writeDraft,
} from "../../src/scripts/versions.js";
import { normalizeWorkspace } from "../../src/storage/validate.js";
import { createMemoryStorage } from "../storage/memory-storage.js";

const legacy = () => ({ id: "custom-1", title: "Mine", overlay: true, source: "plot(close)", color: "#6d8dff", updatedAt: 1000 });
const fields = (overrides = {}) => ({ title: "Mine", overlay: true, source: "plot(close)", color: "#6d8dff", ...overrides });

test("createScriptRecord stores a single frozen v1 version", () => {
  const record = createScriptRecord({ id: "CUSTOM_A", ...fields() }, { now: 5000, label: "  first  " });
  assert.equal(record.updatedAt, 5000);
  assert.deepEqual(record.versions, [{ id: "v1", source: "plot(close)", title: "Mine", overlay: true, color: "#6d8dff", createdAt: 5000, label: "first" }]);
  assert.ok(Object.isFrozen(record.versions));
  assert.ok(Object.isFrozen(record.versions[0]));
  assert.deepEqual(JSON.parse(JSON.stringify(record)), record);
});

test("legacy record gains baseline plus new version on first changed save", () => {
  const before = legacy();
  const snapshot = JSON.stringify(before);
  const { record, created, version } = commitScriptSave(before, fields({ source: "plot(open)" }), { now: 2000 });
  assert.equal(JSON.stringify(before), snapshot, "input must not be mutated");
  assert.equal(created, true);
  assert.equal(version.id, "v2");
  assert.equal(record.source, "plot(open)");
  assert.equal(record.updatedAt, 2000);
  assert.deepEqual(record.versions.map((item) => [item.id, item.source, item.createdAt]), [["v1", "plot(close)", 1000], ["v2", "plot(open)", 2000]]);
});

test("unchanged save does not create a version and keeps updatedAt", () => {
  const first = commitScriptSave(legacy(), fields(), { now: 2000 });
  assert.equal(first.created, false);
  assert.equal(first.record.versions.length, 1, "baseline is still recorded for legacy entries");
  assert.equal(first.record.updatedAt, 1000);
  const second = commitScriptSave(first.record, fields(), { now: 3000, label: "ignored" });
  assert.equal(second.created, false);
  assert.equal(second.record.versions.length, 1);
});

test("metadata-only changes (title, overlay, color) create versions", () => {
  for (const change of [{ title: "Other" }, { overlay: false }, { color: "#ffffff" }]) {
    const { created, record } = commitScriptSave(legacy(), fields(change), { now: 2000 });
    assert.equal(created, true, JSON.stringify(change));
    assert.equal(record.versions.length, 2);
  }
  assert.equal(isMaterialChange(fields(), fields()), false);
});

test("history is capped at the newest 30 versions with stable increasing ids", () => {
  let record = createScriptRecord({ id: "CUSTOM_A", ...fields({ source: "s0" }) }, { now: 0 });
  for (let i = 1; i <= 40; i++) record = commitScriptSave(record, fields({ source: `s${i}` }), { now: i }).record;
  assert.equal(record.versions.length, MAX_SCRIPT_VERSIONS);
  assert.equal(record.versions[0].id, "v12");
  assert.equal(record.versions.at(-1).id, "v41");
  assert.equal(record.versions.at(-2).source, "s39", "previously saved source is kept");
  const next = commitScriptSave(record, fields({ source: "s41" }), { now: 41 }).record;
  assert.equal(next.versions.at(-1).id, "v42");
});

test("unknown fields on the record are preserved", () => {
  const { record } = commitScriptSave({ ...legacy(), extra: { keep: true } }, fields({ source: "x" }), { now: 2 });
  assert.deepEqual(record.extra, { keep: true });
  assert.equal(record.id, "custom-1");
});

test("returned versions cannot be modified by callers", () => {
  const { record } = commitScriptSave(legacy(), fields({ source: "x" }), { now: 2 });
  assert.throws(() => { record.versions.push({}); }, TypeError);
  assert.throws(() => { record.versions[0].source = "hacked"; }, TypeError);
  const listed = listVersions(record);
  assert.throws(() => { listed[0].source = "hacked"; }, TypeError);
  assert.equal(findVersion(record, "v1").source, "plot(close)");
});

test("listVersions is newest first; findVersion returns null for unknown ids", () => {
  const { record } = commitScriptSave(legacy(), fields({ source: "x" }), { now: 2 });
  assert.deepEqual(listVersions(record).map((item) => item.id), ["v2", "v1"]);
  assert.equal(findVersion(record, "v9"), null);
  assert.deepEqual(listVersions(legacy()), []);
  assert.deepEqual(listVersions(null), []);
});

test("normalizeVersions drops corrupt entries without throwing", () => {
  const versions = normalizeVersions([null, 5, { id: "v1", source: "" }, { id: "bad", source: "a" }, { id: "v2", source: "ok", createdAt: "x", label: 7 }, { id: "v2", source: "dup" }]);
  assert.deepEqual(versions, [{ id: "v2", source: "ok", title: "", overlay: true, color: "", createdAt: 0 }]);
  assert.deepEqual(normalizeVersions("garbage"), []);
  const { record } = commitScriptSave({ ...legacy(), versions: "garbage" }, fields({ source: "x" }), { now: 2 });
  assert.deepEqual(record.versions.map((item) => item.id), ["v1", "v2"]);
});

test("records with versions survive workspace normalization unchanged", () => {
  const { record } = commitScriptSave(legacy(), fields({ source: "x" }), { now: 2 });
  const { workspace, warnings } = normalizeWorkspace({ customIndicatorScripts: [JSON.parse(JSON.stringify(record))] });
  assert.deepEqual(warnings, []);
  assert.deepEqual(workspace.customIndicatorScripts[0], JSON.parse(JSON.stringify(record)));
});

test("draft keys are isolated per script and for new scripts", () => {
  assert.equal(draftStorageKey(null), "northstar.scriptDraft.v1.__new__");
  assert.equal(draftStorageKey("CUSTOM_A"), "northstar.scriptDraft.v1.CUSTOM_A");
  const storage = createMemoryStorage();
  assert.equal(writeDraft(storage, null, "new draft", { now: 10 }), true);
  assert.equal(writeDraft(storage, "CUSTOM_A", "a draft", { now: 11 }), true);
  assert.equal(readDraft(storage, null).source, "new draft");
  assert.equal(readDraft(storage, "CUSTOM_A").source, "a draft");
  clearDraft(storage, "CUSTOM_A");
  assert.equal(readDraft(storage, "CUSTOM_A"), null);
  assert.equal(readDraft(storage, null).savedAt, 10);
});

test("corrupt or failing draft storage never throws", () => {
  for (const raw of ["{", "null", "[]", '{"v":2,"source":"a","savedAt":1}', '{"v":1,"source":5,"savedAt":1}', '{"v":1,"source":"a"}']) assert.equal(parseDraft(raw), null, raw);
  assert.equal(parseDraft(null), null);
  const failing = createMemoryStorage({}, { failGet: () => true, failSet: () => true });
  failing.removeItem = () => { throw new Error("nope"); };
  assert.equal(readDraft(failing, "x"), null);
  assert.equal(writeDraft(failing, "x", "s", { now: 1 }), false);
  assert.equal(clearDraft(failing, "x"), false);
  assert.deepEqual(parseDraft(serializeDraft("abc", { now: 3 })), { v: 1, source: "abc", savedAt: 3 });
});

test("shouldRestoreDraft requires non-empty, different, newer content", () => {
  const draft = (source, savedAt) => parseDraft(serializeDraft(source, { now: savedAt }));
  assert.equal(shouldRestoreDraft(draft("plot(open)", 2000), { savedSource: "plot(close)", savedUpdatedAt: 1000 }), true);
  assert.equal(shouldRestoreDraft(draft("   ", 2000), { savedSource: "plot(close)", savedUpdatedAt: 1000 }), false);
  assert.equal(shouldRestoreDraft(draft("plot(close)\n", 2000), { savedSource: "plot(close)", savedUpdatedAt: 1000 }), false);
  assert.equal(shouldRestoreDraft(draft("plot(open)", 500), { savedSource: "plot(close)", savedUpdatedAt: 1000 }), false);
  assert.equal(shouldRestoreDraft(null, {}), false);
  assert.equal(shouldRestoreDraft(draft("plot(open)", 1), { savedSource: "default" }), true);
});
