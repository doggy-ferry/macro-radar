import test from "node:test";
import assert from "node:assert/strict";
import { ALERT_LIMITS, evaluateAlert } from "../../src/scripts/alert-policy.js";
import { AlertRegistryError, addAlert, cloneAlert, createAlertRegistry, normalizeAlertRegistry, setAlertEnabled, updateAlert } from "../../src/scripts/alert-registry.js";
import { buildScriptAlertRule, selectEvaluableScriptAlerts } from "../../src/scripts/alert-manager.js";
import {
  PRICE_ALERT_STATUSES as S, PriceAlertError, addPriceAlert, buildPriceAlertRule, buildPriceAlertSample, canonicalPriceTarget,
  computePriceAlertCondition, defaultPriceAlertTitle, editPriceAlertRule, encodePriceAlertSourceRef, findDuplicatePriceAlert,
  listPriceAlertLines, parsePriceAlertSourceRef, parsePriceTargetInput, priceAlertRuleStatus, priceAlertRuleView, roundPriceTarget,
  selectEvaluablePriceAlerts, selectPriceAlertSample,
} from "../../src/scripts/price-alerts.js";

const T0 = 1_793_000_000_000;
const HOUR = 3_600_000;
const ruleInput = (overrides = {}) => ({
  id: "price:a", symbol: "NVDA", timeframe: "1h", condition: "crossing_up", target: 100, title: "", message: "",
  frequency: "once_per_bar", confirmation: "immediate", enabled: true, expiresAt: null, now: T0, ...overrides,
});
const bars = (closes, start = T0) => closes.map((close, index) => ({ time: new Date(start + index * HOUR), open: close, high: close, low: close, close, volume: 1 }));
const throwsCode = (fn, code) => assert.throws(fn, (error) => error instanceof PriceAlertError && error.code === code);
const deepFrozen = (value) => {
  if (value === null || typeof value !== "object") return true;
  return Object.isFrozen(value) && Object.values(value).every(deepFrozen);
};

test("sourceRef canonical round-trip", () => {
  for (const [condition, target, expected] of [
    ["crossing_up", 100, "price:v1:crossing_up:100"], ["crossing_down", 123.45, "price:v1:crossing_down:123.45"],
    ["above", 0.5, "price:v1:above:0.5"], ["below", 0.000001, "price:v1:below:0.000001"], ["above", 1e9, "price:v1:above:1000000000"],
    ["below", 999999999.999999, "price:v1:below:999999999.999999"], ["above", 0.000123, "price:v1:above:0.000123"],
  ]) {
    const ref = encodePriceAlertSourceRef({ condition, target });
    assert.equal(ref, expected);
    const parsed = parsePriceAlertSourceRef(ref);
    assert.deepEqual({ ...parsed }, { condition, target, canonicalTarget: expected.split(":").at(-1) });
    assert.ok(Object.isFrozen(parsed));
    assert.equal(encodePriceAlertSourceRef({ condition: parsed.condition, target: parsed.target }), ref);
  }
  assert.equal(canonicalPriceTarget(1.5e-6 * 2), "0.000003");
  assert.equal(canonicalPriceTarget(10.5), "10.5");
});

test("sourceRef parser rejects non-canonical and malformed input without throwing", () => {
  const values = [undefined, null, 1, {}, [], "", "price:v1:", "price:v1:above:", "price:v1:above", "price:v2:above:1", "script:v1:0:0:X",
    "price:v1:over:1", "price:v1:ABOVE:1", "price:v1:above:+1", "price:v1:above:1e3", "price:v1:above:1E3", "price:v1:above:1.50",
    "price:v1:above:1.", "price:v1:above:.5", "price:v1:above:01", "price:v1:above:00.5", "price:v1:above:0", "price:v1:above:0.0",
    "price:v1:above:-1", "price:v1:above:1.0000001", "price:v1:above:1000000000.5", "price:v1:above:1000000001", "price:v1:above:1,000",
    "price:v1:above: 1", "price:v1:above:1 ", "price:v1:above:1\n", "price:v1:above:Infinity", "price:v1:above:NaN", "price:v1:above:0x10",
    `price:v1:above:1${"0".repeat(300)}`, "price:v1:above:1:2"];
  for (const value of values) assert.equal(parsePriceAlertSourceRef(value), null, String(value));
  const hostile = { toString() { throw new Error("must not coerce"); } };
  assert.equal(parsePriceAlertSourceRef(hostile), null);
});

test("encoding and target helpers validate ranges and decimals", () => {
  for (const target of [0, -1, NaN, Infinity, 1e9 + 1, 0.1 + 0.2, 1.0000001, 1e-7, "100", null, undefined, 10n]) {
    assert.equal(canonicalPriceTarget(target), null, String(target));
    throwsCode(() => encodePriceAlertSourceRef({ condition: "above", target }), "INVALID_INPUT");
  }
  throwsCode(() => encodePriceAlertSourceRef({ condition: "sideways", target: 1 }), "INVALID_INPUT");
  throwsCode(() => encodePriceAlertSourceRef({ condition: "above", target: 1, extra: 1 }), "INVALID_INPUT");
  assert.equal(parsePriceTargetInput(" 123.4500 "), 123.45);
  assert.equal(parsePriceTargetInput("100"), 100);
  assert.equal(parsePriceTargetInput("0.0000010"), 0.000001);
  for (const text of ["", " ", "+1", "-1", "1e3", "1,000", "0", "0.0000001", "1.2.3", ".5", "abc", "1000000001", null, 5]) assert.equal(parsePriceTargetInput(text), null, String(text));
  assert.equal(roundPriceTarget(123.456789, 2), 123.46);
  assert.equal(roundPriceTarget(12345.67, 1), 12345.7);
  assert.equal(roundPriceTarget(0.001, 2), null);
  assert.equal(roundPriceTarget(1, 7), null);
});

test("all four conditions including equality boundaries", () => {
  const c = computePriceAlertCondition;
  assert.equal(c("above", 100, 0, 100.01), true);
  assert.equal(c("above", 100, 0, 100), false);
  assert.equal(c("above", 100, 0, 99.99), false);
  assert.equal(c("below", 100, 0, 99.99), true);
  assert.equal(c("below", 100, 0, 100), false);
  assert.equal(c("below", 100, 0, 100.01), false);
  assert.equal(c("crossing_up", 100, 99.99, 100), true);
  assert.equal(c("crossing_up", 100, 99, 101), true);
  assert.equal(c("crossing_up", 100, 100, 101), false, "previous equal to target is not a transition");
  assert.equal(c("crossing_up", 100, 101, 102), false, "already above");
  assert.equal(c("crossing_up", 100, 98, 99), false);
  assert.equal(c("crossing_down", 100, 100.01, 100), true);
  assert.equal(c("crossing_down", 100, 101, 99), true);
  assert.equal(c("crossing_down", 100, 100, 99), false);
  assert.equal(c("crossing_down", 100, 99, 98), false, "already below");
  assert.equal(c("crossing_down", 100, 102, 101), false);
  assert.equal(c("crossing_up", 100, NaN, 101), null);
  assert.equal(c("above", 100, NaN, 101), true, "level conditions only need the evaluated close");
  assert.equal(c("above", 100, 99, Infinity), null);
  assert.equal(c("unknown", 100, 99, 101), null);
  assert.equal(c("above", 0, 99, 101), null);
});

test("immediate samples use the last and preceding bars", () => {
  const series = bars([90, 95, 99, 101]);
  const picked = selectPriceAlertSample(series, "immediate");
  assert.equal(picked.currentIndex, 3);
  assert.equal(picked.previousIndex, 2);
  assert.equal(picked.currentClose, 101);
  assert.equal(picked.previousClose, 99);
  assert.equal(picked.barTime, T0 + 3 * HOUR);
  assert.equal(selectPriceAlertSample(bars([101]), "immediate"), null);
});

test("bar_close samples use second-last/third-last and never read the forming bar", () => {
  const series = bars([90, 99, 101, 50]);
  // 最后一根 K 线是未收盘（未来）数据：将它设为访问器，读取即失败。
  let touched = false;
  Object.defineProperty(series, "3", { get() { touched = true; throw new Error("future bar read"); }, configurable: true, enumerable: true });
  const picked = selectPriceAlertSample(series, "bar_close");
  assert.equal(touched, false);
  assert.equal(picked.currentIndex, 2);
  assert.equal(picked.previousIndex, 1);
  assert.equal(picked.currentClose, 101);
  assert.equal(picked.previousClose, 99);
  assert.equal(picked.barTime, T0 + 2 * HOUR);
  assert.equal(selectPriceAlertSample(bars([99, 101]), "bar_close"), null);
  const rule = buildPriceAlertRule(ruleInput({ confirmation: "bar_close" }));
  const built = buildPriceAlertSample(rule, series, T0 + 10 * HOUR);
  assert.deepEqual({ ...built.sample }, { condition: true, barTime: T0 + 2 * HOUR, evaluatedAt: T0 + 10 * HOUR, barClosed: true });
});

test("insufficient or malformed series are skipped safely", () => {
  const malformed = [undefined, null, {}, "bars", [], bars([1]), [null, { time: T0, close: 1 }], [{ time: T0, close: 1 }, { time: T0 + 1, close: NaN }],
    [{ time: T0, close: 1 }, { time: T0 + 1, close: "2" }], [{ time: "x", close: 1 }, { time: T0 + 1, close: 2 }], [{ time: T0, close: 1 }, { time: new Date(NaN), close: 2 }],
    [{ time: T0, close: 1 }, { time: -5, close: 2 }], [{ time: T0 + 5, close: 1 }, { time: T0, close: 2 }], [{ time: T0, close: 1 }, { time: 1.5, close: 2 }],
    [{ time: T0, close: 1 }, { time: Object.create(Date.prototype), close: 2 }]];
  malformed.forEach((series, index) => assert.equal(selectPriceAlertSample(series, "immediate"), null, `case ${index}`));
  assert.equal(selectPriceAlertSample(bars([1, 2, 3]), "later"), null);
  const sparse = bars([1, 2, 3]); delete sparse[1];
  assert.equal(selectPriceAlertSample(sparse, "immediate"), null);
  const accessor = bars([1, 2]); Object.defineProperty(accessor[1], "close", { get() { throw new Error("getter"); } });
  assert.equal(selectPriceAlertSample(accessor, "immediate"), null);
  const rule = buildPriceAlertRule(ruleInput());
  assert.equal(buildPriceAlertSample(rule, bars([100]), T0), null);
});

test("rule construction, view, default title and hostile inputs", () => {
  const rule = buildPriceAlertRule(ruleInput({ target: 123.45, condition: "below", message: "注意" }));
  assert.equal(rule.kind, "price");
  assert.equal(rule.sourceRef, "price:v1:below:123.45");
  assert.equal(rule.title, "NVDA 低于 123.45");
  assert.equal(rule.title, defaultPriceAlertTitle("NVDA", "below", 123.45));
  assert.equal(rule.createdAt, T0);
  assert.ok(deepFrozen(rule));
  assert.equal(buildPriceAlertRule(ruleInput({ title: "  我的提醒 " })).title, "我的提醒");
  assert.deepEqual({ ...priceAlertRuleView(rule) }, { condition: "below", target: 123.45, canonicalTarget: "123.45", conditionLabel: "低于", description: "低于 123.45" });
  assert.equal(priceAlertRuleView({ kind: "script", sourceRef: "price:v1:above:1" }), null);
  assert.equal(priceAlertRuleView(null), null);
  let called = false;
  const getterView = { kind: "price" }; Object.defineProperty(getterView, "sourceRef", { get() { called = true; return "price:v1:above:1"; } });
  assert.equal(priceAlertRuleView(getterView), null);
  assert.equal(called, false);

  throwsCode(() => buildPriceAlertRule(ruleInput({ target: 0 })), "INVALID_INPUT");
  throwsCode(() => buildPriceAlertRule(ruleInput({ condition: "cross" })), "INVALID_INPUT");
  throwsCode(() => buildPriceAlertRule(ruleInput({ frequency: "always" })), "INVALID_INPUT");
  throwsCode(() => buildPriceAlertRule(ruleInput({ now: -1 })), "INVALID_INPUT");
  throwsCode(() => buildPriceAlertRule(ruleInput({ extra: true })), "INVALID_INPUT");
  throwsCode(() => buildPriceAlertRule(Object.assign(Object.create({ evil: true }), ruleInput())), "INVALID_INPUT");
  throwsCode(() => buildPriceAlertRule([ruleInput()]), "INVALID_INPUT");
  const hostile = ruleInput();
  Object.defineProperty(hostile, "target", { get() { called = true; return 1; }, enumerable: true });
  throwsCode(() => buildPriceAlertRule(hostile), "INVALID_INPUT");
  assert.equal(called, false);
  const symbolKey = ruleInput(); symbolKey[Symbol("x")] = 1;
  throwsCode(() => buildPriceAlertRule(symbolKey), "INVALID_INPUT");
  assert.throws(() => buildPriceAlertRule(ruleInput({ id: "" })), AlertRegistryError);
  assert.throws(() => buildPriceAlertRule(ruleInput({ message: "a\u0000b" })), AlertRegistryError);
  throwsCode(() => editPriceAlertRule(createAlertRegistry(), "x", Object.defineProperty({}, "target", { get() { called = true; } }), T0), "INVALID_INPUT");
  throwsCode(() => findDuplicatePriceAlert(createAlertRegistry(), Object.defineProperty({}, "symbol", { get() { called = true; } })), "INVALID_INPUT");
  assert.equal(called, false);
});

test("duplicate creation is rejected; generic clones stay independent", () => {
  let registry = addPriceAlert(createAlertRegistry(), buildPriceAlertRule(ruleInput()));
  throwsCode(() => addPriceAlert(registry, buildPriceAlertRule(ruleInput({ id: "price:b", title: "不同标题" }))), "DUPLICATE");
  // 暂停的规则仍算重复。
  const paused = setAlertEnabled(registry, "price:a", false, T0 + 1);
  throwsCode(() => addPriceAlert(paused, buildPriceAlertRule(ruleInput({ id: "price:b" }))), "DUPLICATE");
  for (const overrides of [{ symbol: "AAPL" }, { timeframe: "1D" }, { condition: "above" }, { target: 100.01 }]) {
    assert.equal(addPriceAlert(registry, buildPriceAlertRule(ruleInput({ id: "price:b", ...overrides }))).alerts.length, 2);
  }
  assert.equal(findDuplicatePriceAlert(registry, { symbol: "NVDA", timeframe: "1h", condition: "crossing_up", target: 100 }).id, "price:a");
  assert.equal(findDuplicatePriceAlert(registry, { symbol: "NVDA", timeframe: "1h", condition: "crossing_up", target: 100 }, "price:a"), null);
  registry = cloneAlert(registry, "price:a", { id: "clone:1", createdAt: T0 + 2, updatedAt: T0 + 2 });
  assert.equal(registry.alerts.length, 2);
  assert.equal(registry.alerts[1].sourceRef, registry.alerts[0].sourceRef);
  assert.equal(registry.alerts[1].enabled, false);
  throwsCode(() => addPriceAlert(registry, buildPriceAlertRule(ruleInput({ id: "price:c" }))), "DUPLICATE");
  throwsCode(() => addPriceAlert(createAlertRegistry(), { ...buildPriceAlertRule(ruleInput()), kind: "script" }), "NOT_PRICE");
});

test("sourceRef stays immutable through updateAlert", () => {
  const registry = addPriceAlert(createAlertRegistry(), buildPriceAlertRule(ruleInput()));
  assert.throws(() => updateAlert(registry, "price:a", { sourceRef: "price:v1:above:1", updatedAt: T0 + 1 }), (error) => error instanceof AlertRegistryError && error.code === "INVALID_PATCH");
});

test("editing replaces exactly one definition, preserving id, order and inputs", () => {
  let registry = createAlertRegistry();
  registry = addAlert(registry, buildScriptAlertRule({ scriptId: "CUSTOM_X", slot: 0, declarationIndex: 0, symbol: "NVDA", timeframe: "1h", declaration: { title: "脚本", message: "", frequency: "once_per_bar", confirmation: "immediate" } }, T0));
  registry = addPriceAlert(registry, buildPriceAlertRule(ruleInput()));
  registry = addPriceAlert(registry, buildPriceAlertRule(ruleInput({ id: "price:z", target: 200 })));
  const before = JSON.stringify(registry);
  const form = { condition: "below", target: 95.5, title: "新标题", message: "m", frequency: "every_trigger", confirmation: "bar_close", enabled: true, expiresAt: T0 + 10 * HOUR };
  const result = editPriceAlertRule(registry, "price:a", form, T0 + 5);
  assert.equal(JSON.stringify(registry), before, "input registry is not mutated");
  assert.equal(result.sourceChanged, true);
  assert.deepEqual(result.registry.alerts.map((item) => item.id), registry.alerts.map((item) => item.id));
  const edited = result.registry.alerts[1];
  assert.equal(edited.id, "price:a");
  assert.equal(edited.sourceRef, "price:v1:below:95.5");
  assert.equal(edited.title, "新标题");
  assert.equal(edited.frequency, "every_trigger");
  assert.equal(edited.createdAt, T0);
  assert.equal(edited.updatedAt, T0 + 5);
  assert.deepEqual(result.registry.alerts[0], registry.alerts[0]);
  assert.deepEqual(result.registry.alerts[2], registry.alerts[2]);
  assert.ok(deepFrozen(result.registry));
  assert.deepEqual(normalizeAlertRegistry(JSON.parse(JSON.stringify(result.registry))), result.registry);

  // 仅通用字段变化：sourceChanged=false；没有变化：null；updatedAt 不倒退。
  const current = registry.alerts[1];
  const same = { condition: "crossing_up", target: 100, title: current.title, message: current.message, frequency: current.frequency, confirmation: current.confirmation, enabled: true, expiresAt: null };
  assert.equal(editPriceAlertRule(registry, "price:a", same, T0 + 5), null);
  const titleOnly = editPriceAlertRule(registry, "price:a", { ...same, title: "改名" }, T0 - 100);
  assert.equal(titleOnly.sourceChanged, false);
  assert.equal(titleOnly.registry.alerts[1].updatedAt, T0);

  throwsCode(() => editPriceAlertRule(registry, "price:a", { ...same, target: 200 }, T0 + 5), "DUPLICATE");
  throwsCode(() => editPriceAlertRule(registry, "nope", same, T0 + 5), "NOT_FOUND");
  throwsCode(() => editPriceAlertRule(registry, registry.alerts[0].id, same, T0 + 5), "NOT_PRICE");
  throwsCode(() => editPriceAlertRule(registry, "price:a", { ...same, target: -1 }, T0 + 5), "INVALID_INPUT");
  throwsCode(() => editPriceAlertRule(registry, "price:a", same, -1), "INVALID_INPUT");
  assert.throws(() => editPriceAlertRule(registry, "price:a", { ...same, title: "   " }, T0 + 5), AlertRegistryError);
  assert.throws(() => editPriceAlertRule(registry, "price:a", { ...same, frequency: "always" }, T0 + 5), AlertRegistryError);
  assert.equal(JSON.stringify(registry), before);
});

test("source edits strictly advance updatedAt; generic edits stay non-decreasing", () => {
  const registry = addPriceAlert(createAlertRegistry(), buildPriceAlertRule(ruleInput()));
  const current = registry.alerts[0];
  const same = { condition: "crossing_up", target: 100, title: current.title, message: current.message, frequency: current.frequency, confirmation: current.confirmation, enabled: true, expiresAt: null };
  // 同一毫秒内修改目标价 / 条件：updatedAt 必须严格大于原值。
  const sameMsTarget = editPriceAlertRule(registry, "price:a", { ...same, target: 101 }, T0);
  assert.equal(sameMsTarget.sourceChanged, true);
  assert.equal(sameMsTarget.registry.alerts[0].updatedAt, T0 + 1);
  const sameMsCondition = editPriceAlertRule(registry, "price:a", { ...same, condition: "above" }, T0);
  assert.equal(sameMsCondition.registry.alerts[0].updatedAt, T0 + 1);
  // 时钟倒退时同样严格推进；时钟领先时采用调用方时间。
  assert.equal(editPriceAlertRule(registry, "price:a", { ...same, target: 101 }, T0 - 100).registry.alerts[0].updatedAt, T0 + 1);
  assert.equal(editPriceAlertRule(registry, "price:a", { ...same, target: 101 }, T0 + 50).registry.alerts[0].updatedAt, T0 + 50);
  // 仅通用字段：同一毫秒保持原值，不强制推进。
  assert.equal(editPriceAlertRule(registry, "price:a", { ...same, title: "改名" }, T0).registry.alerts[0].updatedAt, T0);

  // updatedAt 已在上限：源变更无法严格推进 → 明确报错且不修改输入；通用字段编辑仍可进行。
  const max = ALERT_LIMITS.maxEpochMs;
  const capped = addPriceAlert(createAlertRegistry(), buildPriceAlertRule(ruleInput({ now: max })));
  const cappedBefore = JSON.stringify(capped);
  throwsCode(() => editPriceAlertRule(capped, "price:a", { ...same, target: 101 }, max), "INVALID_INPUT");
  throwsCode(() => editPriceAlertRule(capped, "price:a", { ...same, condition: "below" }, max - 1), "INVALID_INPUT");
  assert.equal(JSON.stringify(capped), cappedBefore);
  assert.equal(editPriceAlertRule(capped, "price:a", { ...same, title: "改名" }, max).registry.alerts[0].updatedAt, max);
});

test("status, expiry and symbol/timeframe filtering", () => {
  const ctx = (overrides = {}) => ({ asOf: T0 + 1, symbol: "NVDA", timeframe: "1h", dataReady: true, ...overrides });
  const rule = buildPriceAlertRule(ruleInput({ expiresAt: T0 + HOUR }));
  assert.equal(priceAlertRuleStatus(rule, ctx()), S.ACTIVE);
  assert.equal(priceAlertRuleStatus(rule, ctx({ dataReady: false })), S.WAITING_DATA);
  assert.equal(priceAlertRuleStatus(rule, ctx({ symbol: "AAPL" })), S.WAITING_SERIES);
  assert.equal(priceAlertRuleStatus(rule, ctx({ timeframe: "1D" })), S.WAITING_SERIES);
  assert.equal(priceAlertRuleStatus({ ...rule, enabled: false }, ctx()), S.PAUSED);
  assert.equal(priceAlertRuleStatus(rule, ctx({ asOf: T0 + HOUR })), S.EXPIRED, "expiry boundary is inclusive");
  assert.equal(priceAlertRuleStatus({ ...rule, sourceRef: "price:v1:above:1.50" }, ctx()), S.SOURCE_MISSING);
  throwsCode(() => priceAlertRuleStatus(rule, ctx({ extra: 1 })), "INVALID_INPUT");

  let registry = createAlertRegistry();
  registry = addPriceAlert(registry, rule);
  registry = addPriceAlert(registry, buildPriceAlertRule(ruleInput({ id: "price:aapl", symbol: "AAPL" })));
  registry = addPriceAlert(registry, buildPriceAlertRule(ruleInput({ id: "price:1d", timeframe: "1D" })));
  registry = addPriceAlert(registry, buildPriceAlertRule(ruleInput({ id: "price:off", target: 101, enabled: false })));
  registry = addPriceAlert(registry, buildPriceAlertRule(ruleInput({ id: "price:b", target: 102 })));
  registry = addAlert(registry, { ...buildPriceAlertRule(ruleInput({ id: "price:bad", target: 103 })), sourceRef: "price:v1:above:01" });
  registry = addAlert(registry, buildScriptAlertRule({ scriptId: "CUSTOM_X", slot: 0, declarationIndex: 0, symbol: "NVDA", timeframe: "1h", declaration: { title: "脚本" } }, T0));
  const ids = (asOf) => selectEvaluablePriceAlerts(registry, { asOf, symbol: "NVDA", timeframe: "1h" }).map((item) => item.alert.id);
  assert.deepEqual(ids(T0 + 1), ["price:a", "price:b"]);
  assert.deepEqual(ids(T0 + HOUR), ["price:b"]);
  assert.deepEqual(selectEvaluablePriceAlerts(registry, { asOf: T0, symbol: "", timeframe: "1h" }), []);
  // 脚本规则选择不受价格规则影响。
  assert.deepEqual(selectEvaluableScriptAlerts(registry, { asOf: T0 + 1, symbol: "NVDA", timeframe: "1h" }).map((item) => item.alert.kind), ["script"]);
  assert.deepEqual(listPriceAlertLines(registry, { symbol: "NVDA", timeframe: "1h" }).map((item) => [item.id, item.target, item.expiresAt]), [["price:a", 100, T0 + HOUR], ["price:b", 102, null]]);
  assert.deepEqual(listPriceAlertLines(registry, { symbol: "MSFT", timeframe: "1h" }), []);
});

test("combined create → evaluate → edit → evaluate flow with persisted edge state", () => {
  const now = T0 + 100 * HOUR;
  let registry = addPriceAlert(createAlertRegistry(), buildPriceAlertRule(ruleInput({ frequency: "every_trigger", now })));
  const runtime = new Map();
  const log = new Set();
  const run = (series, evaluatedAt) => {
    const events = [];
    for (const { alert } of selectEvaluablePriceAlerts(registry, { asOf: evaluatedAt, symbol: "NVDA", timeframe: "1h" })) {
      const built = buildPriceAlertSample(alert, series, evaluatedAt);
      if (!built) continue;
      const outcome = evaluateAlert({ id: alert.id, enabled: alert.enabled, frequency: alert.frequency, confirmation: alert.confirmation, expiresAt: alert.expiresAt }, built.sample, runtime.get(alert.id));
      runtime.set(alert.id, outcome.state);
      const key = outcome.event && `${outcome.event.key}@${alert.createdAt}:${alert.updatedAt}`;
      if (key && !log.has(key)) { log.add(key); events.push(key); }
    }
    return events;
  };
  // 新建时已经在目标价上方：穿越条件不会因此触发。
  assert.deepEqual(run(bars([105, 106]), now), []);
  assert.deepEqual(run(bars([105, 106, 107]), now + 1), []);
  // 回落再上穿才触发；同一根 K 线重复评估不会重复触发。
  assert.deepEqual(run(bars([105, 106, 107, 98]), now + 2), []);
  assert.equal(run(bars([105, 106, 107, 98, 101]), now + 3).length, 1);
  assert.deepEqual(run(bars([105, 106, 107, 98, 101]), now + 4), []);
  assert.deepEqual(run(bars([105, 106, 107, 98, 101, 103]), now + 5), []);

  // 编辑条件/目标价：保存后清除该规则运行状态；新的 updatedAt 让历史去重不阻挡修订后的规则。
  const current = registry.alerts[0];
  const edited = editPriceAlertRule(registry, current.id, { condition: "below", target: 102, title: current.title, message: "", frequency: "once", confirmation: "bar_close", enabled: true, expiresAt: null }, now + 6);
  assert.equal(edited.sourceChanged, true);
  registry = edited.registry;
  runtime.delete(current.id);
  // bar_close：评估倒数第二根（101 < 102），最后一根 200 为未收盘数据，不参与。
  const fired = run(bars([105, 106, 107, 98, 101, 200]), now + 7);
  assert.equal(fired.length, 1);
  assert.match(fired[0], /^price:a:once@/);
  assert.deepEqual(run(bars([105, 106, 107, 98, 101, 200, 90]), now + 8), [], "closed bar 200 re-arms the edge");
  assert.deepEqual(run(bars([105, 106, 107, 98, 101, 200, 90, 80]), now + 9), [], "once never repeats");
  // 暂停后不评估。
  registry = setAlertEnabled(registry, current.id, false, now + 10);
  assert.deepEqual(selectEvaluablePriceAlerts(registry, { asOf: now + 10, symbol: "NVDA", timeframe: "1h" }), []);
});
