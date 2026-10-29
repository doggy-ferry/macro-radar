import test from "node:test";
import assert from "node:assert/strict";
import { evaluateAlert } from "../../src/scripts/alert-policy.js";
import { ALERT_REGISTRY_LIMIT, addAlert, cloneAlert, createAlertRegistry, removeAlert, setAlertEnabled, updateAlert } from "../../src/scripts/alert-registry.js";
import {
  AlertManagerError, SCRIPT_ALERT_STATUSES as S, buildAlertEditPatch, buildScriptAlertRule, encodeScriptAlertSourceRef,
  parseScriptAlertSourceRef, reconcileScriptAlertImport, scriptAlertRuleId, scriptAlertRuleStatus,
  selectEvaluableScriptAlerts, shouldBootstrapScriptAlerts,
} from "../../src/scripts/alert-manager.js";

const T0 = 1_793_000_000_000;
const decl = (overrides = {}) => ({ title: "金叉", message: "价格上穿均线", frequency: "once_per_bar", confirmation: "bar_close", values: [false, true], ...overrides });
const candidate = (overrides = {}) => ({ scriptId: "CUSTOM_ABC", slot: 0, declarationIndex: 0, symbol: "NVDA", timeframe: "1h", declaration: decl(), ...overrides });
const throwsManager = (fn) => assert.throws(fn, (error) => error instanceof AlertManagerError && error.code === "INVALID_INPUT");

test("source refs round-trip and do not depend on titles", () => {
  const ref = encodeScriptAlertSourceRef({ scriptId: "CUSTOM_ABC", slot: 2, declarationIndex: 7 });
  assert.equal(ref, "script:v1:2:7:CUSTOM_ABC");
  assert.deepEqual({ ...parseScriptAlertSourceRef(ref) }, { slot: 2, declarationIndex: 7, scriptId: "CUSTOM_ABC" });
  assert.ok(Object.isFrozen(parseScriptAlertSourceRef(ref)));
  // scriptId 位于末尾，可以包含冒号。
  assert.equal(parseScriptAlertSourceRef("script:v1:0:0:a:b:c").scriptId, "a:b:c");
  const a = buildScriptAlertRule(candidate({ declaration: decl({ title: "A" }) }), T0);
  const b = buildScriptAlertRule(candidate({ declaration: decl({ title: "B" }) }), T0 + 5);
  assert.equal(a.id, b.id);
  assert.equal(a.sourceRef, b.sourceRef);
});

test("parseScriptAlertSourceRef rejects malformed input without throwing", () => {
  for (const value of [undefined, null, 1, {}, "", "script:v1:", "script:v1:4:0:X", "script:v1:0:01:X", "script:v1:0:-1:X",
    "script:v2:0:0:X", "script:v1:0:0:", "script:v1:0:0:   ", "script:v1:0:0:a\u0000b", "script:v1:0:0:\ud800", `script:v1:0:0:${"x".repeat(300)}`]) {
    assert.equal(parseScriptAlertSourceRef(value), null, String(value));
  }
});

test("stable rule ids reuse the legacy runtime key format and stay within limits", () => {
  assert.equal(scriptAlertRuleId({ scriptId: "CUSTOM_ABC", symbol: "CL=F", timeframe: "1D", declarationIndex: 3 }), "CUSTOM_ABC|CL=F|1D|3");
  const piped = scriptAlertRuleId({ scriptId: "A|B", symbol: "X", timeframe: "1h", declarationIndex: 0 });
  assert.match(piped, /^sa:[0-9a-f]{16}$/);
  assert.equal(piped, scriptAlertRuleId({ scriptId: "A|B", symbol: "X", timeframe: "1h", declarationIndex: 0 }));
  assert.notEqual(piped, scriptAlertRuleId({ scriptId: "A", symbol: "B|X", timeframe: "1h", declarationIndex: 0 }));
  const long = scriptAlertRuleId({ scriptId: "S".repeat(200), symbol: "Y".repeat(64), timeframe: "1h", declarationIndex: 999 });
  assert.ok(long.length <= 160);
  assert.match(long, /^sa:/);
  // 不同声明、品种或周期得到不同 id。
  const base = { scriptId: "CUSTOM_ABC", symbol: "NVDA", timeframe: "1h", declarationIndex: 0 };
  const variants = [base, { ...base, declarationIndex: 1 }, { ...base, symbol: "QQQ" }, { ...base, timeframe: "1D" }, { ...base, scriptId: "CUSTOM_XYZ" }];
  assert.equal(new Set(variants.map(scriptAlertRuleId)).size, variants.length);
});

test("invalid identity inputs are rejected", () => {
  throwsManager(() => scriptAlertRuleId(null));
  throwsManager(() => scriptAlertRuleId({ scriptId: "", symbol: "X", timeframe: "1h", declarationIndex: 0 }));
  throwsManager(() => scriptAlertRuleId({ scriptId: "A", symbol: "X\n", timeframe: "1h", declarationIndex: 0 }));
  throwsManager(() => scriptAlertRuleId({ scriptId: "A", symbol: "X", timeframe: "1h", declarationIndex: 1.5 }));
  throwsManager(() => scriptAlertRuleId({ scriptId: "A", symbol: "X", timeframe: "1h", declarationIndex: 1000 }));
  throwsManager(() => scriptAlertRuleId({ scriptId: "A", symbol: "X".repeat(65), timeframe: "1h", declarationIndex: 0 }));
  throwsManager(() => encodeScriptAlertSourceRef({ scriptId: "A", slot: 4, declarationIndex: 0 }));
  throwsManager(() => buildScriptAlertRule(candidate({ declaration: decl({ frequency: "always" }) }), T0));
  throwsManager(() => buildScriptAlertRule(candidate(), -1));
});

test("hostile prototypes and accessors are rejected without running getters", () => {
  let called = false;
  const withGetter = candidate();
  Object.defineProperty(withGetter, "symbol", { enumerable: true, get() { called = true; return "NVDA"; } });
  throwsManager(() => buildScriptAlertRule(withGetter, T0));
  throwsManager(() => buildScriptAlertRule(Object.assign(Object.create({ evil: 1 }), candidate()), T0));
  throwsManager(() => scriptAlertRuleId(new (class { constructor() { this.scriptId = "A"; } })()));
  assert.equal(called, false);
  // __proto__ / constructor 作为数据字符串是惰性的。
  const rule = buildScriptAlertRule(candidate({ scriptId: "__proto__", symbol: "constructor" }), T0);
  assert.equal(rule.id, "__proto__|constructor|1h|0");
  assert.equal(parseScriptAlertSourceRef(rule.sourceRef).scriptId, "__proto__");
  assert.equal(Object.prototype.polluted, undefined);
});

test("buildScriptAlertRule sanitizes text and copies declaration policy", () => {
  const rule = buildScriptAlertRule(candidate({ declaration: decl({ title: "  a\tb  ", message: "line1\nline2\u0001" }) }), T0);
  assert.equal(rule.title, "a b");
  assert.equal(rule.message, "line1\nline2 ");
  assert.equal(rule.frequency, "once_per_bar");
  assert.equal(rule.confirmation, "bar_close");
  assert.equal(rule.enabled, true);
  assert.equal(rule.expiresAt, null);
  assert.ok(Object.isFrozen(rule));
  assert.equal(buildScriptAlertRule(candidate({ declaration: decl({ title: "   " }) }), T0).title, "脚本告警");
  assert.equal(Object.hasOwn(rule, "values"), false);
});

test("reconcile is idempotent and never overwrites edited rules", () => {
  const candidates = [candidate(), candidate({ declarationIndex: 1, declaration: decl({ title: "死叉" }) })];
  const first = reconcileScriptAlertImport(createAlertRegistry(), candidates, T0);
  assert.deepEqual([...first.added], ["CUSTOM_ABC|NVDA|1h|0", "CUSTOM_ABC|NVDA|1h|1"]);
  const edited = updateAlert(first.registry, "CUSTOM_ABC|NVDA|1h|0", { title: "改名", enabled: false, updatedAt: T0 + 1 });
  const second = reconcileScriptAlertImport(edited, candidates, T0 + 2);
  assert.deepEqual([...second.added], []);
  assert.deepEqual([...second.existing], ["CUSTOM_ABC|NVDA|1h|0", "CUSTOM_ABC|NVDA|1h|1"]);
  assert.deepEqual(second.registry, edited);
  assert.equal(second.registry.alerts[0].title, "改名");
  assert.equal(second.registry.alerts[0].enabled, false);
});

test("deleted rules return only through an explicit import", () => {
  const imported = reconcileScriptAlertImport(createAlertRegistry(), [candidate()], T0).registry;
  const deleted = removeAlert(imported, "CUSTOM_ABC|NVDA|1h|0");
  assert.equal(deleted.alerts.length, 0);
  // 已保存过（revision > 0）的空注册表不允许自动引导。
  assert.equal(shouldBootstrapScriptAlerts({ revision: 3, source: "canonical", warnings: [] }), false);
  const again = reconcileScriptAlertImport(deleted, [candidate()], T0 + 10);
  assert.deepEqual([...again.added], ["CUSTOM_ABC|NVDA|1h|0"]);
  assert.equal(again.registry.alerts[0].createdAt, T0 + 10);
});

test("reconcile reports invalid candidates individually and respects capacity", () => {
  const holey = [candidate(), , candidate({ declarationIndex: 2 })]; // eslint-disable-line no-sparse-arrays
  const result = reconcileScriptAlertImport(createAlertRegistry(), [candidate({ symbol: "" }), ...holey], T0);
  assert.deepEqual([...result.added], ["CUSTOM_ABC|NVDA|1h|0", "CUSTOM_ABC|NVDA|1h|2"]);
  assert.deepEqual(result.rejected.map((item) => item.index), [0, 2]);
  throwsManager(() => reconcileScriptAlertImport(createAlertRegistry(), "nope", T0));

  let full = createAlertRegistry();
  for (let index = 0; index < ALERT_REGISTRY_LIMIT; index += 1) {
    full = addAlert(full, { ...buildScriptAlertRule(candidate({ declarationIndex: index % 1000, symbol: `S${Math.floor(index / 1000)}`, timeframe: `t${index}` }), T0) });
  }
  const capped = reconcileScriptAlertImport(full, [candidate({ symbol: "NEW" })], T0);
  assert.equal(capped.capacityReached, true);
  assert.equal(capped.registry.alerts.length, ALERT_REGISTRY_LIMIT);
});

test("reconcile never mutates its arguments and replays deterministically", () => {
  const registry = createAlertRegistry();
  const candidates = [candidate(), candidate({ slot: 2, symbol: "QQQ", timeframe: "1D" })];
  const snapshot = JSON.stringify(candidates);
  const a = reconcileScriptAlertImport(registry, candidates, T0);
  const b = reconcileScriptAlertImport(registry, candidates, T0);
  assert.equal(JSON.stringify(candidates), snapshot);
  assert.equal(registry.alerts.length, 0);
  assert.deepEqual(a, b);
  assert.equal(a.registry.alerts[1].sourceRef, "script:v1:2:0:CUSTOM_ABC");
  assert.ok(Object.isFrozen(a.registry.alerts[0]));
});

test("bootstrap only on a never-saved, warning-free registry", () => {
  assert.equal(shouldBootstrapScriptAlerts({ revision: 0, source: "default", warnings: [] }), true);
  assert.equal(shouldBootstrapScriptAlerts({ revision: 0, source: "default", warnings: [{ code: "MALFORMED_JSON" }] }), false);
  assert.equal(shouldBootstrapScriptAlerts({ revision: 1, source: "canonical", warnings: [] }), false);
  assert.equal(shouldBootstrapScriptAlerts({ revision: 1, source: "staged", warnings: [] }), false);
  assert.equal(shouldBootstrapScriptAlerts(null), false);
  const hostile = { source: "default", warnings: [] };
  Object.defineProperty(hostile, "revision", { get() { throw new Error("getter ran"); } });
  assert.equal(shouldBootstrapScriptAlerts(hostile), false);
});

test("status follows registry expiry boundary and series matching", () => {
  const rule = { ...buildScriptAlertRule(candidate(), T0), expiresAt: T0 + 1000 };
  const ctx = (overrides = {}) => ({ asOf: T0 + 999, symbol: "NVDA", timeframe: "1h", dataReady: true, sourceAvailable: true, ...overrides });
  assert.equal(scriptAlertRuleStatus(rule, ctx()), S.ACTIVE);
  assert.equal(scriptAlertRuleStatus(rule, ctx({ asOf: T0 + 1000 })), S.EXPIRED);
  assert.equal(scriptAlertRuleStatus({ ...rule, enabled: false }, ctx()), S.PAUSED);
  assert.equal(scriptAlertRuleStatus({ ...rule, enabled: false }, ctx({ asOf: T0 + 1000 })), S.EXPIRED);
  assert.equal(scriptAlertRuleStatus(rule, ctx({ sourceAvailable: false })), S.SOURCE_MISSING);
  assert.equal(scriptAlertRuleStatus(rule, ctx({ timeframe: "1D" })), S.WAITING_SERIES);
  assert.equal(scriptAlertRuleStatus(rule, ctx({ symbol: "QQQ" })), S.WAITING_SERIES);
  assert.equal(scriptAlertRuleStatus(rule, ctx({ dataReady: false })), S.WAITING_DATA);
  assert.equal(scriptAlertRuleStatus({ ...rule, sourceRef: "bogus" }, ctx()), S.SOURCE_MISSING);
  throwsManager(() => scriptAlertRuleStatus(rule, ctx({ asOf: -1 })));
});

test("selectEvaluableScriptAlerts filters disabled, expired, other series and bad refs", () => {
  let registry = reconcileScriptAlertImport(createAlertRegistry(), [
    candidate(), candidate({ declarationIndex: 1 }), candidate({ declarationIndex: 2 }), candidate({ symbol: "QQQ" }), candidate({ timeframe: "1D" }),
  ], T0).registry;
  registry = setAlertEnabled(registry, "CUSTOM_ABC|NVDA|1h|1", false, T0 + 1);
  registry = updateAlert(registry, "CUSTOM_ABC|NVDA|1h|2", { expiresAt: T0 + 500, updatedAt: T0 + 1 });
  registry = addAlert(registry, { ...buildScriptAlertRule(candidate({ declarationIndex: 3 }), T0), sourceRef: "legacy:ref" });
  const at = (asOf) => selectEvaluableScriptAlerts(registry, { asOf, symbol: "NVDA", timeframe: "1h" }).map((item) => item.alert.id);
  assert.deepEqual(at(T0 + 499), ["CUSTOM_ABC|NVDA|1h|0", "CUSTOM_ABC|NVDA|1h|2"]);
  assert.deepEqual(at(T0 + 500), ["CUSTOM_ABC|NVDA|1h|0"]);
  assert.deepEqual(selectEvaluableScriptAlerts(registry, { asOf: T0, symbol: "", timeframe: "1h" }), []);
  const [first] = selectEvaluableScriptAlerts(registry, { asOf: T0, symbol: "NVDA", timeframe: "1h" });
  assert.deepEqual({ ...first.source }, { slot: 0, declarationIndex: 0, scriptId: "CUSTOM_ABC" });
});

test("clones start fresh: distinct id, disabled, isolated runtime state", () => {
  const imported = reconcileScriptAlertImport(createAlertRegistry(), [candidate({ declaration: decl({ confirmation: "immediate", frequency: "once" }) })], T0).registry;
  const id = imported.alerts[0].id;
  const cloned = cloneAlert(imported, id, { id: "clone:abc", createdAt: T0 + 1, updatedAt: T0 + 1 });
  const clone = cloned.alerts[1];
  assert.equal(clone.enabled, false);
  assert.equal(clone.sourceRef, imported.alerts[0].sourceRef);
  // 运行状态按实例 id 隔离：原规则已触发 once，克隆的首次评估仍从新状态开始。
  const runtime = new Map();
  const sample = { condition: true, barTime: T0, evaluatedAt: T0, barClosed: false };
  const original = evaluateAlert({ id, frequency: "once" }, sample);
  runtime.set(id, original.state);
  assert.ok(original.event);
  const enabled = setAlertEnabled(cloned, "clone:abc", true, T0 + 2);
  const selected = selectEvaluableScriptAlerts(enabled, { asOf: T0 + 3, symbol: "NVDA", timeframe: "1h" }).map((item) => item.alert.id);
  assert.deepEqual(selected, [id, "clone:abc"]);
  const cloneOutcome = evaluateAlert({ id: "clone:abc", frequency: "once" }, sample, runtime.get("clone:abc"));
  assert.equal(cloneOutcome.event.key, "clone:abc:once");
});

test("buildAlertEditPatch only includes changed fields and never lowers updatedAt", () => {
  const rule = buildScriptAlertRule(candidate(), T0 + 100);
  const form = { title: rule.title, message: rule.message, frequency: rule.frequency, confirmation: rule.confirmation, enabled: rule.enabled, expiresAt: rule.expiresAt };
  assert.equal(buildAlertEditPatch(rule, form, T0 + 200), null);
  assert.equal(buildAlertEditPatch(rule, { ...form, title: `  ${rule.title}  ` }, T0 + 200), null);
  assert.deepEqual(buildAlertEditPatch(rule, { ...form, enabled: false, expiresAt: T0 + 9000 }, T0 + 200), { enabled: false, expiresAt: T0 + 9000, updatedAt: T0 + 200 });
  assert.deepEqual(buildAlertEditPatch(rule, { ...form, frequency: "once" }, T0), { frequency: "once", updatedAt: T0 + 100 });
  // 非法值留给 updateAlert 拒绝，且不会部分修改 registry。
  const registry = addAlert(createAlertRegistry(), rule);
  const patch = buildAlertEditPatch(rule, { ...form, title: "", message: "ok" }, T0 + 200);
  assert.throws(() => updateAlert(registry, rule.id, patch));
  assert.equal(registry.alerts[0].title, rule.title);
  throwsManager(() => buildAlertEditPatch(rule, null, T0));
});
