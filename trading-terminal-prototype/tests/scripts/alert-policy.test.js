import test from "node:test";
import assert from "node:assert/strict";
import {
  ALERT_FREQUENCIES, ALERT_CONFIRMATIONS, ALERT_REASONS, ALERT_POLICY_ERRORS, ALERT_STATE_VERSION, ALERT_LIMITS,
  AlertPolicyError, createAlertState, normalizeAlertState, evaluateAlert,
} from "../../src/scripts/alert-policy.js";

const throwsCode = (fn, code, field) => assert.throws(fn, (error) => {
  assert.ok(error instanceof AlertPolicyError, `expected AlertPolicyError, got ${error}`);
  assert.equal(error.code, code);
  if (field !== undefined) assert.equal(error.details.field, field);
  return true;
});

const T0 = 1_793_000_000_000;
const MIN = 60_000;
const bar = (n) => T0 + n * MIN;
const sample = (condition, n, { at = bar(n) + 1, closed = false } = {}) => ({ condition, barTime: bar(n), evaluatedAt: at, barClosed: closed });

/** Feeds samples through evaluateAlert, threading state; returns every result. */
function run(definition, samples, state) {
  const results = [];
  for (const item of samples) {
    const out = evaluateAlert(definition, item, state);
    state = out.state;
    results.push(out);
  }
  return results;
}
const reasons = (results) => results.map((r) => r.reason);
const keys = (results) => results.filter((r) => r.event).map((r) => r.event.key);

function assertDeepFrozen(value, path = "value") {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value), `${path} is not frozen`);
  for (const [key, child] of Object.entries(value)) assertDeepFrozen(child, `${path}.${key}`);
}

test("exported enums and constants are frozen with exact values", () => {
  assert.deepEqual(ALERT_FREQUENCIES, ["once", "every_trigger", "once_per_bar"]);
  assert.deepEqual(ALERT_CONFIRMATIONS, ["immediate", "bar_close"]);
  for (const value of [ALERT_FREQUENCIES, ALERT_CONFIRMATIONS, ALERT_REASONS, ALERT_POLICY_ERRORS, ALERT_LIMITS]) assert.ok(Object.isFrozen(value));
  assert.equal(ALERT_STATE_VERSION, 1);
  assert.equal(ALERT_LIMITS.maxIdLength, 160);
  assert.throws(() => { ALERT_FREQUENCIES.push("x"); }, TypeError);
});

test("createAlertState returns a fresh frozen v1 state each call", () => {
  const a = createAlertState(), b = createAlertState();
  assert.deepEqual(a, { version: 1, previousCondition: false, lastEvaluatedBarTime: null, lastTriggeredBarTime: null, triggeredOnce: false, sequence: 0 });
  assert.notEqual(a, b);
  assert.ok(Object.isFrozen(a));
});

test("defaults: enabled, once_per_bar, immediate, no expiry", () => {
  const out = evaluateAlert({ id: "a" }, sample(true, 0));
  assert.equal(out.reason, "triggered");
  assert.deepEqual(out.event, { key: `a:${bar(0)}`, alertId: "a", barTime: bar(0), triggeredAt: bar(0) + 1, frequency: "once_per_bar", confirmation: "immediate", sequence: 1 });
  assert.deepEqual(out.state, { version: 1, previousCondition: true, lastEvaluatedBarTime: bar(0), lastTriggeredBarTime: bar(0), triggeredOnce: true, sequence: 1 });
  // undefined optional fields behave like omitted fields.
  const explicit = evaluateAlert({ id: "a", enabled: undefined, frequency: undefined, confirmation: undefined, expiresAt: undefined }, sample(true, 0));
  assert.deepEqual(explicit, out);
});

test("once: only the first rising edge ever emits", () => {
  const def = { id: "o", frequency: "once" };
  const results = run(def, [sample(true, 0), sample(false, 0), sample(true, 0), sample(false, 1), sample(true, 2), sample(true, 3)]);
  assert.deepEqual(reasons(results), ["triggered", "condition_false", "already_triggered", "condition_false", "already_triggered", "already_true"]);
  assert.deepEqual(keys(results), ["o:once"]);
  assert.equal(results.at(-1).state.sequence, 1);
  assert.equal(results.at(-1).state.lastTriggeredBarTime, bar(0));
  assert.equal(results.at(-1).state.lastEvaluatedBarTime, bar(3));
});

test("once_per_bar: at most one event per barTime despite false/true flicker; later bars emit", () => {
  const def = { id: "p", frequency: "once_per_bar" };
  const results = run(def, [
    sample(true, 0), sample(false, 0), sample(true, 0), sample(null, 0), sample(true, 0),
    sample(true, 1), sample(false, 1), sample(true, 1),
    sample(false, 2), sample(true, 2),
  ]);
  assert.deepEqual(reasons(results), [
    "triggered", "condition_false", "bar_already_triggered", "condition_false", "bar_already_triggered",
    "already_true", "condition_false", "triggered",
    "condition_false", "triggered",
  ]);
  assert.deepEqual(keys(results), [`p:${bar(0)}`, `p:${bar(1)}`, `p:${bar(2)}`]);
  assert.deepEqual(results.filter((r) => r.event).map((r) => r.event.sequence), [1, 2, 3]);
});

test("once_per_bar: staying true across a bar boundary is not a new edge", () => {
  const results = run({ id: "p" }, [sample(true, 0), sample(true, 1), sample(true, 2)]);
  assert.deepEqual(reasons(results), ["triggered", "already_true", "already_true"]);
});

test("every_trigger: every rising edge emits, including several within one bar", () => {
  const def = { id: "e", frequency: "every_trigger" };
  const results = run(def, [sample(true, 0), sample(true, 0), sample(false, 0), sample(true, 0), sample(null, 0), sample(true, 0), sample(true, 1), sample(false, 1), sample(true, 2)]);
  assert.deepEqual(reasons(results), ["triggered", "already_true", "condition_false", "triggered", "condition_false", "triggered", "already_true", "condition_false", "triggered"]);
  assert.deepEqual(keys(results), [`e:${bar(0)}:1`, `e:${bar(0)}:2`, `e:${bar(0)}:3`, `e:${bar(2)}:4`]);
  assert.equal(new Set(keys(results)).size, 4);
});

test("null condition acts as false: re-arms the edge and records the bar", () => {
  const def = { id: "n", frequency: "every_trigger" };
  const first = evaluateAlert(def, sample(null, 0));
  assert.equal(first.reason, "condition_false");
  assert.equal(first.event, null);
  assert.deepEqual(first.state, { ...createAlertState(), lastEvaluatedBarTime: bar(0) });
  const results = run(def, [sample(true, 1), sample(null, 1), sample(true, 1)]);
  assert.deepEqual(reasons(results), ["triggered", "condition_false", "triggered"]);
});

test("bar_close: unclosed samples are ignored entirely and do not touch edge state", () => {
  const def = { id: "c", frequency: "every_trigger", confirmation: "bar_close" };
  const s0 = createAlertState();
  for (const condition of [true, false, null]) {
    const out = evaluateAlert(def, sample(condition, 0, { closed: false }), s0);
    assert.equal(out.reason, "awaiting_close");
    assert.equal(out.event, null);
    assert.deepEqual(out.state, s0);
  }
  // Intrabar true then false then true must not create edges; only the close counts.
  const results = run(def, [
    sample(true, 0), sample(false, 0), sample(true, 0), sample(true, 0, { closed: true }),
    sample(false, 1), sample(true, 1), sample(true, 1, { closed: true }),
    sample(false, 2, { closed: true }), sample(true, 3), sample(true, 3, { closed: true }),
  ]);
  assert.deepEqual(reasons(results), [
    "awaiting_close", "awaiting_close", "awaiting_close", "triggered",
    "awaiting_close", "awaiting_close", "already_true",
    "condition_false", "awaiting_close", "triggered",
  ]);
  assert.deepEqual(keys(results), [`c:${bar(0)}:1`, `c:${bar(3)}:2`]);
  assert.equal(results[3].event.confirmation, "bar_close");
});

test("immediate confirmation evaluates unclosed and closed samples alike", () => {
  const results = run({ id: "i", frequency: "every_trigger" }, [sample(true, 0), sample(false, 0, { closed: true }), sample(true, 1, { closed: true })]);
  assert.deepEqual(reasons(results), ["triggered", "condition_false", "triggered"]);
});

test("expiry: evaluatedAt >= expiresAt is expired and leaves state unchanged", () => {
  const def = { id: "x", frequency: "every_trigger", expiresAt: bar(5) };
  const before = evaluateAlert(def, sample(true, 4, { at: bar(5) - 1 }));
  assert.equal(before.reason, "triggered");
  const armed = evaluateAlert(def, sample(false, 4, { at: bar(5) - 1 }), before.state);
  const atBoundary = evaluateAlert(def, sample(true, 5, { at: bar(5) }), armed.state);
  assert.equal(atBoundary.reason, "expired");
  assert.equal(atBoundary.event, null);
  assert.deepEqual(atBoundary.state, armed.state);
  assert.equal(evaluateAlert(def, sample(true, 6, { at: bar(6) }), armed.state).reason, "expired");
  // Expiry uses evaluatedAt, not barTime.
  assert.equal(evaluateAlert(def, sample(true, 9, { at: bar(5) - 1 }), armed.state).reason, "triggered");
  // expiresAt 0 expires everything; null never expires.
  assert.equal(evaluateAlert({ id: "x", expiresAt: 0 }, sample(true, 0, { at: 0 })).reason, "expired");
  assert.equal(evaluateAlert({ id: "x", expiresAt: null }, sample(true, 0, { at: ALERT_LIMITS.maxEpochMs })).reason, "triggered");
});

test("disabled: returns disabled without changing state, takes precedence over expiry", () => {
  const armed = evaluateAlert({ id: "d" }, sample(false, 0)).state;
  for (const def of [{ id: "d", enabled: false }, { id: "d", enabled: false, expiresAt: 0 }]) {
    const out = evaluateAlert(def, sample(true, 1), armed);
    assert.equal(out.reason, "disabled");
    assert.equal(out.event, null);
    assert.deepEqual(out.state, armed);
  }
  // Re-enabling resumes from the preserved edge state.
  assert.equal(evaluateAlert({ id: "d" }, sample(true, 1), armed).reason, "triggered");
});

test("stale bars are rejected; equal barTime updates are allowed; new bars advance", () => {
  const def = { id: "s", frequency: "every_trigger" };
  const at2 = run(def, [sample(false, 1), sample(false, 2)]).at(-1).state;
  const stale = evaluateAlert(def, sample(true, 1), at2);
  assert.equal(stale.reason, "stale_bar");
  assert.equal(stale.event, null);
  assert.deepEqual(stale.state, at2);
  const equal = evaluateAlert(def, sample(true, 2), at2);
  assert.equal(equal.reason, "triggered");
  assert.equal(equal.state.lastEvaluatedBarTime, bar(2));
  const newer = evaluateAlert(def, sample(false, 3), equal.state);
  assert.equal(newer.reason, "condition_false");
  assert.equal(newer.state.lastEvaluatedBarTime, bar(3));
  assert.equal(newer.state.lastTriggeredBarTime, bar(2));
  // Stale false samples cannot re-arm either.
  const staleFalse = evaluateAlert(def, sample(false, 1), equal.state);
  assert.equal(staleFalse.reason, "stale_bar");
  assert.equal(staleFalse.state.previousCondition, true);
});

test("already_true advances lastEvaluatedBarTime without emitting", () => {
  const first = evaluateAlert({ id: "t", frequency: "every_trigger" }, sample(true, 0));
  const second = evaluateAlert({ id: "t", frequency: "every_trigger" }, sample(true, 4), first.state);
  assert.equal(second.reason, "already_true");
  assert.equal(second.event, null);
  assert.deepEqual(second.state, { ...first.state, lastEvaluatedBarTime: bar(4) });
});

test("refresh: serialized/parsed state never re-emits a closed-bar event", () => {
  for (const frequency of ALERT_FREQUENCIES) {
    const def = { id: `r-${frequency}`, frequency, confirmation: "bar_close" };
    const closed = sample(true, 7, { closed: true });
    const fired = evaluateAlert(def, closed);
    assert.equal(fired.reason, "triggered");
    const stored = JSON.stringify(fired.state);
    // Page reload: state comes back from storage and the same closed bar is re-evaluated, repeatedly.
    let restored = normalizeAlertState(JSON.parse(stored));
    assert.deepEqual(restored, fired.state);
    for (let i = 0; i < 3; i++) {
      const again = evaluateAlert(def, { ...closed, evaluatedAt: closed.evaluatedAt + 1000 * (i + 1) }, JSON.parse(JSON.stringify(restored)));
      assert.equal(again.event, null, frequency);
      assert.equal(again.reason, "already_true");
      restored = again.state;
    }
    // A reconnect that replays an older closed bar is stale.
    assert.equal(evaluateAlert(def, sample(true, 6, { closed: true }), restored).reason, "stale_bar");
  }
});

test("refresh: once_per_bar dedupe survives a flicker on the same bar after reload", () => {
  const def = { id: "rf" };
  const fired = evaluateAlert(def, sample(true, 3));
  const reloaded = JSON.parse(JSON.stringify(fired.state));
  const results = run(def, [sample(false, 3), sample(true, 3)], reloaded);
  assert.deepEqual(reasons(results), ["condition_false", "bar_already_triggered"]);
});

test("keys and sequences are deterministic across identical runs", () => {
  const samples = [sample(true, 0), sample(false, 0), sample(true, 0), sample(false, 1), sample(true, 1), sample(true, 2)];
  for (const frequency of ALERT_FREQUENCIES) {
    const a = run({ id: "k", frequency }, samples), b = run({ id: "k", frequency }, samples);
    assert.deepEqual(a, b);
  }
  assert.deepEqual(keys(run({ id: "k", frequency: "once" }, samples)), ["k:once"]);
  assert.deepEqual(keys(run({ id: "k", frequency: "once_per_bar" }, samples)), [`k:${bar(0)}`, `k:${bar(1)}`]);
  assert.deepEqual(keys(run({ id: "k", frequency: "every_trigger" }, samples)), [`k:${bar(0)}:1`, `k:${bar(0)}:2`, `k:${bar(1)}:3`]);
});

test("sequence increments only on emission and continues from restored state", () => {
  const def = { id: "q", frequency: "every_trigger" };
  const results = run(def, [sample(false, 0), sample(true, 0), sample(true, 0), sample(false, 1), sample(null, 1)]);
  assert.deepEqual(results.map((r) => r.state.sequence), [0, 1, 1, 1, 1]);
  const resumed = evaluateAlert(def, sample(true, 2), { version: 1, previousCondition: false, lastEvaluatedBarTime: bar(1), lastTriggeredBarTime: bar(0), triggeredOnce: true, sequence: 41 });
  assert.equal(resumed.event.sequence, 42);
  assert.equal(resumed.event.key, `q:${bar(2)}:42`);
});

test("sequence exhaustion throws instead of producing an unsafe integer", () => {
  const state = { version: 1, previousCondition: false, lastEvaluatedBarTime: bar(0), lastTriggeredBarTime: bar(0), triggeredOnce: true, sequence: Number.MAX_SAFE_INTEGER };
  throwsCode(() => evaluateAlert({ id: "z", frequency: "every_trigger" }, sample(true, 1), state), "SEQUENCE_EXHAUSTED");
  // Non-emitting evaluations of the same state still work.
  assert.equal(evaluateAlert({ id: "z", frequency: "every_trigger" }, sample(false, 1), state).reason, "condition_false");
});

test("results are deeply frozen and detached from inputs", () => {
  const def = { id: "f", frequency: "every_trigger" };
  const prev = { version: 1, previousCondition: false, lastEvaluatedBarTime: null, lastTriggeredBarTime: null, triggeredOnce: false, sequence: 0 };
  const outcomes = [evaluateAlert(def, sample(true, 0), prev), evaluateAlert({ ...def, enabled: false }, sample(true, 0), prev), evaluateAlert(def, sample(false, 0))];
  for (const out of outcomes) {
    assertDeepFrozen(out);
    assert.notEqual(out.state, prev);
    assert.deepEqual(Object.keys(out), ["state", "event", "reason"]);
  }
  assert.deepEqual(Object.keys(outcomes[0].event), ["key", "alertId", "barTime", "triggeredAt", "frequency", "confirmation", "sequence"]);
  assert.deepEqual(Object.keys(outcomes[0].state), ["version", "previousCondition", "lastEvaluatedBarTime", "lastTriggeredBarTime", "triggeredOnce", "sequence"]);
  assert.throws(() => { outcomes[0].state.sequence = 9; }, TypeError);
  const normalized = normalizeAlertState(prev);
  assert.ok(Object.isFrozen(normalized));
  assert.notEqual(normalized, prev);
  // Unchanged-state results are still detached copies, not the caller's object.
  const unchanged = evaluateAlert({ id: "f", enabled: false }, sample(true, 0), normalized).state;
  assert.notEqual(unchanged, prev);
  assert.deepEqual(unchanged, normalized);
});

test("inputs are never mutated, including frozen inputs", () => {
  const def = { id: "m", frequency: "once" };
  const smp = sample(true, 0);
  const prev = createAlertState();
  const snapshot = JSON.stringify([def, smp, prev]);
  evaluateAlert(def, smp, prev);
  evaluateAlert(Object.freeze({ ...def }), Object.freeze({ ...smp }), prev);
  assert.equal(JSON.stringify([def, smp, prev]), snapshot);
  assert.ok(!Object.isFrozen(def) && !Object.isFrozen(smp));
});

test("normalizeAlertState round-trips valid states and accepts null-prototype objects", () => {
  const states = run({ id: "rt", frequency: "every_trigger" }, [sample(false, 0), sample(true, 0), sample(false, 1), sample(true, 2)]).map((r) => r.state);
  for (const state of [createAlertState(), ...states]) {
    assert.deepEqual(normalizeAlertState(JSON.parse(JSON.stringify(state))), state);
    assert.deepEqual(normalizeAlertState(Object.assign(Object.create(null), state)), state);
  }
});

test("normalizeAlertState rejects malformed or inconsistent state without repairing it", () => {
  const valid = { version: 1, previousCondition: true, lastEvaluatedBarTime: bar(2), lastTriggeredBarTime: bar(1), triggeredOnce: true, sequence: 2 };
  assert.deepEqual(normalizeAlertState(valid), valid);
  const cases = [
    [null, "INVALID_STATE"], [undefined, "INVALID_STATE"], [[], "INVALID_STATE"], ["{}", "INVALID_STATE"], [42, "INVALID_STATE"],
    [{}, "INVALID_STATE"],
    [new (class Fake {})(), "INVALID_STATE"],
    [{ ...valid, version: 2 }, "UNSUPPORTED_STATE_VERSION"],
    [{ ...valid, version: 0 }, "UNSUPPORTED_STATE_VERSION"],
    [{ ...valid, version: "1" }, "INVALID_STATE"],
    [{ ...valid, extra: 1 }, "INVALID_STATE"],
    [(({ sequence, ...rest }) => rest)(valid), "INVALID_STATE"],
    [{ ...valid, previousCondition: "true" }, "INVALID_STATE"],
    [{ ...valid, triggeredOnce: 1 }, "INVALID_STATE"],
    [{ ...valid, sequence: -1 }, "INVALID_STATE"],
    [{ ...valid, sequence: 1.5 }, "INVALID_STATE"],
    [{ ...valid, sequence: Number.MAX_SAFE_INTEGER + 1 }, "INVALID_STATE"],
    [{ ...valid, lastEvaluatedBarTime: -1 }, "INVALID_TIME"],
    [{ ...valid, lastEvaluatedBarTime: "1793000000000" }, "INVALID_TIME"],
    [{ ...valid, lastEvaluatedBarTime: Number.NaN }, "INVALID_TIME"],
    [{ ...valid, lastTriggeredBarTime: ALERT_LIMITS.maxEpochMs + 1 }, "INVALID_TIME"],
    [{ ...valid, lastTriggeredBarTime: bar(3) }, "INVALID_STATE"],
    [{ ...valid, triggeredOnce: false }, "INVALID_STATE"],
    [{ ...valid, sequence: 0 }, "INVALID_STATE"],
    [{ ...valid, lastTriggeredBarTime: null }, "INVALID_STATE"],
    [{ ...createAlertState(), previousCondition: true }, "INVALID_STATE"],
  ];
  for (const [input, code] of cases) throwsCode(() => normalizeAlertState(input), code);
});

test("evaluateAlert rejects null previousState instead of resetting dedupe", () => {
  throwsCode(() => evaluateAlert({ id: "a" }, sample(true, 0), null), "INVALID_STATE");
});

test("definition validation: id, enabled, enums, expiresAt, shape", () => {
  const ok = sample(true, 0);
  const longId = "x".repeat(ALERT_LIMITS.maxIdLength);
  assert.equal(evaluateAlert({ id: longId }, ok).event.alertId, longId);
  const cases = [
    [null, "INVALID_DEFINITION"], [undefined, "INVALID_DEFINITION"], ["a", "INVALID_DEFINITION"], [[{ id: "a" }], "INVALID_DEFINITION"],
    [{}, "INVALID_DEFINITION", "id"], [{ id: "" }, "INVALID_DEFINITION", "id"], [{ id: "   " }, "INVALID_DEFINITION", "id"],
    [{ id: 7 }, "INVALID_DEFINITION", "id"], [{ id: longId + "x" }, "INVALID_DEFINITION", "id"], [{ id: "a\nb" }, "INVALID_DEFINITION", "id"],
    [{ id: "a", enabled: "false" }, "INVALID_DEFINITION", "enabled"], [{ id: "a", enabled: null }, "INVALID_DEFINITION", "enabled"],
    [{ id: "a", frequency: "always" }, "INVALID_ENUM", "frequency"], [{ id: "a", frequency: null }, "INVALID_ENUM", "frequency"],
    [{ id: "a", frequency: "ONCE" }, "INVALID_ENUM", "frequency"],
    [{ id: "a", confirmation: "close" }, "INVALID_ENUM", "confirmation"], [{ id: "a", confirmation: 1 }, "INVALID_ENUM", "confirmation"],
    [{ id: "a", expiresAt: -1 }, "INVALID_TIME", "expiresAt"], [{ id: "a", expiresAt: 1.5 }, "INVALID_TIME", "expiresAt"],
    [{ id: "a", expiresAt: Infinity }, "INVALID_TIME", "expiresAt"], [{ id: "a", expiresAt: "2026-01-01" }, "INVALID_TIME", "expiresAt"],
    [{ id: "a", expiresAt: new Date(0) }, "INVALID_TIME", "expiresAt"],
    [{ id: "a", title: "extra" }, "INVALID_DEFINITION", "title"],
  ];
  for (const [def, code, field] of cases) throwsCode(() => evaluateAlert(def, ok), code, field);
});

test("sample validation: condition, times, barClosed, missing fields, shape", () => {
  const def = { id: "a" };
  const ok = sample(true, 0);
  const cases = [
    [null, "INVALID_SAMPLE"], [[], "INVALID_SAMPLE"], [true, "INVALID_SAMPLE"],
    [{ ...ok, condition: 1 }, "INVALID_SAMPLE", "condition"], [{ ...ok, condition: "true" }, "INVALID_SAMPLE", "condition"],
    [{ ...ok, condition: undefined }, "INVALID_SAMPLE", "condition"],
    [(({ condition, ...rest }) => rest)(ok), "INVALID_SAMPLE", "condition"],
    [(({ barClosed, ...rest }) => rest)(ok), "INVALID_SAMPLE", "barClosed"],
    [{ ...ok, barClosed: 0 }, "INVALID_SAMPLE", "barClosed"],
    [{ ...ok, barTime: -1 }, "INVALID_TIME", "barTime"], [{ ...ok, barTime: 0.5 }, "INVALID_TIME", "barTime"],
    [{ ...ok, barTime: Number.MAX_SAFE_INTEGER }, "INVALID_TIME", "barTime"], [{ ...ok, barTime: null }, "INVALID_TIME", "barTime"],
    [{ ...ok, evaluatedAt: Number.NaN }, "INVALID_TIME", "evaluatedAt"], [{ ...ok, evaluatedAt: 10n }, "INVALID_TIME", "evaluatedAt"],
    [{ ...ok, time: 1 }, "INVALID_SAMPLE", "time"],
  ];
  for (const [smp, code, field] of cases) throwsCode(() => evaluateAlert(def, smp), code, field);
  // Boundary times are accepted.
  assert.equal(evaluateAlert(def, { condition: true, barTime: 0, evaluatedAt: 0, barClosed: true }).reason, "triggered");
  assert.equal(evaluateAlert(def, { condition: true, barTime: ALERT_LIMITS.maxEpochMs, evaluatedAt: ALERT_LIMITS.maxEpochMs, barClosed: true }).reason, "triggered");
});

test("malformed input throws even when the alert is disabled or expired", () => {
  throwsCode(() => evaluateAlert({ id: "a", enabled: false }, { ...sample(true, 0), condition: "yes" }), "INVALID_SAMPLE");
  throwsCode(() => evaluateAlert({ id: "a", expiresAt: 0 }, sample(true, 0), { bogus: true }), "INVALID_STATE");
});

test("hostile inputs: getters never run; symbols, proxies of arrays, and polluted prototypes are rejected", () => {
  let touched = 0;
  const getterDef = { get id() { touched++; return "a"; } };
  throwsCode(() => evaluateAlert(getterDef, sample(true, 0)), "INVALID_DEFINITION", "id");
  const getterSample = { ...sample(true, 0) };
  Object.defineProperty(getterSample, "condition", { enumerable: true, get() { touched++; return true; } });
  throwsCode(() => evaluateAlert({ id: "a" }, getterSample), "INVALID_SAMPLE", "condition");
  const getterState = { ...createAlertState() };
  Object.defineProperty(getterState, "sequence", { enumerable: false, get() { touched++; return 0; } });
  throwsCode(() => normalizeAlertState(getterState), "INVALID_STATE", "sequence");
  assert.equal(touched, 0);

  throwsCode(() => evaluateAlert({ id: "a", [Symbol("x")]: 1 }, sample(true, 0)), "INVALID_DEFINITION", "<symbol>");
  const hidden = { id: "a" };
  Object.defineProperty(hidden, "secret", { value: 1, enumerable: false });
  throwsCode(() => evaluateAlert(hidden, sample(true, 0)), "INVALID_DEFINITION", "secret");
  throwsCode(() => evaluateAlert(JSON.parse('{"id":"a","__proto__":{"enabled":false}}'), sample(true, 0)), "INVALID_DEFINITION", "__proto__");
  throwsCode(() => normalizeAlertState(JSON.parse(`{"version":1,"previousCondition":false,"lastEvaluatedBarTime":null,"lastTriggeredBarTime":null,"triggeredOnce":false,"sequence":0,"__proto__":{}}`)), "INVALID_STATE", "__proto__");
  throwsCode(() => evaluateAlert(Object.create({ id: "a" }), sample(true, 0)), "INVALID_DEFINITION");
  throwsCode(() => evaluateAlert(new Proxy([], {}), sample(true, 0)), "INVALID_DEFINITION");
  throwsCode(() => evaluateAlert(new Map([["id", "a"]]), sample(true, 0)), "INVALID_DEFINITION");

  // Inherited Object.prototype pollution cannot inject defaults.
  Object.prototype.enabled = false;
  try { assert.equal(evaluateAlert({ id: "a" }, sample(true, 0)).reason, "triggered"); }
  finally { delete Object.prototype.enabled; }
});

test("errors carry stable codes and frozen details", () => {
  try { evaluateAlert({ id: "a", frequency: "bad" }, sample(true, 0)); assert.fail("expected throw"); }
  catch (error) {
    assert.ok(error instanceof AlertPolicyError && error instanceof Error);
    assert.equal(error.name, "AlertPolicyError");
    assert.equal(error.code, ALERT_POLICY_ERRORS.INVALID_ENUM);
    assert.deepEqual(error.details, { field: "frequency", expected: "once|every_trigger|once_per_bar" });
    assert.ok(Object.isFrozen(error.details));
  }
  assert.deepEqual(Object.keys(ALERT_POLICY_ERRORS).sort(), ["INVALID_DEFINITION", "INVALID_ENUM", "INVALID_SAMPLE", "INVALID_STATE", "INVALID_TIME", "SEQUENCE_EXHAUSTED", "UNSUPPORTED_STATE_VERSION"]);
});

test("fixed replay produces exact trigger counts per frequency and confirmation", () => {
  // Deterministic LCG fixture: 200 bars x 4 intrabar ticks, last tick closes the bar.
  let seed = 11;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const samples = [];
  for (let b = 0; b < 200; b++) for (let t = 0; t < 4; t++) {
    const roll = next();
    samples.push({ condition: roll < 0.1 ? null : roll < 0.5, barTime: bar(b), evaluatedAt: bar(b) + t * 1000, barClosed: t === 3 });
  }
  // Reference counts computed independently of the state machine.
  const expected = (frequency, confirmation) => {
    let prevCond = false, count = 0, lastBar = null, fired = false;
    for (const s of samples) {
      if (confirmation === "bar_close" && !s.barClosed) continue;
      const c = s.condition === true;
      if (c && !prevCond) {
        if (frequency === "every_trigger") count++;
        else if (frequency === "once" && !fired) { count++; fired = true; }
        else if (frequency === "once_per_bar" && lastBar !== s.barTime) { count++; lastBar = s.barTime; }
      }
      prevCond = c;
    }
    return count;
  };
  for (const frequency of ALERT_FREQUENCIES) for (const confirmation of ALERT_CONFIRMATIONS) {
    const results = run({ id: "replay", frequency, confirmation }, samples);
    const emitted = keys(results);
    assert.equal(emitted.length, expected(frequency, confirmation), `${frequency}/${confirmation}`);
    assert.equal(new Set(emitted).size, emitted.length, `unique keys ${frequency}/${confirmation}`);
    if (frequency === "once") assert.equal(emitted.length, 1);
  }
  assert.ok(expected("every_trigger", "immediate") > expected("once_per_bar", "immediate"));
  assert.ok(expected("once_per_bar", "immediate") > expected("once_per_bar", "bar_close"));
});
