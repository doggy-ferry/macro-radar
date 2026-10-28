/**
 * Northstar Script alert policy state machine (state schema version 1).
 *
 * `evaluateAlert(definition, sample, previousState?)` decides whether one alert
 * condition sample emits an event, and returns the next persisted edge state.
 * The module is pure: no DOM, storage, clock, randomness, or network access.
 * Each call is O(1), never mutates its arguments, and returns deeply frozen,
 * detached values.
 *
 * Definition: { id, enabled = true, frequency = "once_per_bar",
 *               confirmation = "immediate", expiresAt = null }
 * Sample:     { condition: boolean | null, barTime, evaluatedAt, barClosed }
 * State v1:   { version: 1, previousCondition, lastEvaluatedBarTime,
 *               lastTriggeredBarTime, triggeredOnce, sequence }
 *
 * Inputs must be plain objects with exactly the documented own data properties
 * (optional definition fields may be omitted or `undefined`). Anything else is
 * rejected with an AlertPolicyError; malformed state is never repaired.
 * `previousState` may be omitted (`undefined`) for a fresh alert; `null` is
 * rejected so a failed storage read cannot silently reset dedupe state.
 *
 * Evaluation order (first match wins; only the last two can change state):
 * 1. enabled === false                      → "disabled"
 * 2. expiresAt !== null && evaluatedAt >= expiresAt → "expired"
 * 3. confirmation bar_close && !barClosed   → "awaiting_close"
 * 4. barTime < lastEvaluatedBarTime         → "stale_bar"
 * 5. condition false/null                   → "condition_false" (re-arms the edge)
 *    condition true, previousCondition true → "already_true"
 * 6. rising edge:
 *    once, already triggered                → "already_triggered"
 *    once_per_bar, this barTime triggered   → "bar_already_triggered"
 *    otherwise                              → "triggered" with an event
 *
 * Event keys: once `${id}:once`; once_per_bar `${id}:${barTime}`;
 * every_trigger `${id}:${barTime}:${sequence}`. `sequence` increments only when
 * an event is emitted, so persisted state makes keys stable across refreshes.
 */

export const ALERT_STATE_VERSION = 1;

export const ALERT_FREQUENCIES = Object.freeze(["once", "every_trigger", "once_per_bar"]);
export const ALERT_CONFIRMATIONS = Object.freeze(["immediate", "bar_close"]);

export const ALERT_LIMITS = Object.freeze({
  maxIdLength: 160,
  // Largest millisecond value accepted by `Date` (±8.64e15); a safe integer.
  maxEpochMs: 8_640_000_000_000_000,
});

export const ALERT_REASONS = Object.freeze({
  TRIGGERED: "triggered",
  DISABLED: "disabled",
  EXPIRED: "expired",
  AWAITING_CLOSE: "awaiting_close",
  STALE_BAR: "stale_bar",
  CONDITION_FALSE: "condition_false",
  ALREADY_TRUE: "already_true",
  ALREADY_TRIGGERED: "already_triggered",
  BAR_ALREADY_TRIGGERED: "bar_already_triggered",
});

/**
 * Codes:
 * - INVALID_DEFINITION  definition is not a plain object, has unknown/accessor fields, or a bad id/enabled
 * - INVALID_SAMPLE      sample is not a plain object, has unknown/accessor fields, or a bad condition/barClosed
 * - INVALID_STATE       state is not a valid, internally consistent v1 state
 * - UNSUPPORTED_STATE_VERSION state.version is not 1
 * - INVALID_ENUM        frequency or confirmation is not one of the exported values
 * - INVALID_TIME        a time is not a nonnegative safe epoch-ms integer
 * - SEQUENCE_EXHAUSTED  emitting would push sequence past Number.MAX_SAFE_INTEGER
 */
export const ALERT_POLICY_ERRORS = Object.freeze({
  INVALID_DEFINITION: "INVALID_DEFINITION",
  INVALID_SAMPLE: "INVALID_SAMPLE",
  INVALID_STATE: "INVALID_STATE",
  UNSUPPORTED_STATE_VERSION: "UNSUPPORTED_STATE_VERSION",
  INVALID_ENUM: "INVALID_ENUM",
  INVALID_TIME: "INVALID_TIME",
  SEQUENCE_EXHAUSTED: "SEQUENCE_EXHAUSTED",
});

export class AlertPolicyError extends Error {
  /**
   * @param {keyof typeof ALERT_POLICY_ERRORS} code
   * @param {string} message
   * @param {{ field?: string, expected?: string }} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AlertPolicyError";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
}

const E = ALERT_POLICY_ERRORS;
const R = ALERT_REASONS;
const DEFINITION_KEYS = ["id", "enabled", "frequency", "confirmation", "expiresAt"];
const SAMPLE_KEYS = ["condition", "barTime", "evaluatedAt", "barClosed"];
const STATE_KEYS = ["version", "previousCondition", "lastEvaluatedBarTime", "lastTriggeredBarTime", "triggeredOnce", "sequence"];
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const fail = (code, message, details) => { throw new AlertPolicyError(code, message, details); };

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Reads the allowed own data properties exactly once. Unknown keys, symbol keys,
 * and accessors are rejected so hostile getters never run.
 */
function readFields(value, allowed, code, label) {
  if (!isPlainObject(value)) fail(code, `${label}必须是普通对象`, { field: label });
  const fields = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.includes(key)) fail(code, `${label}包含不支持的字段`, { field: typeof key === "string" ? key : "<symbol>" });
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, "value")) fail(code, `${label}字段必须是数据属性`, { field: key });
    fields[key] = descriptor.value;
  }
  return fields;
}

function checkEpoch(value, field, { nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > ALERT_LIMITS.maxEpochMs) {
    fail(E.INVALID_TIME, `${field} 必须是非负安全整数毫秒时间戳${nullable ? "或 null" : ""}`, { field, expected: nullable ? "epoch-ms|null" : "epoch-ms" });
  }
  return value;
}

function checkEnum(value, allowed, fallback, field) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !allowed.includes(value)) fail(E.INVALID_ENUM, `${field} 必须是 ${allowed.join(" / ")} 之一`, { field, expected: allowed.join("|") });
  return value;
}

function normalizeDefinition(input) {
  const raw = readFields(input, DEFINITION_KEYS, E.INVALID_DEFINITION, "definition");
  const { id } = raw;
  if (typeof id !== "string" || !id.trim() || id.length > ALERT_LIMITS.maxIdLength || CONTROL_CHARS.test(id)) {
    fail(E.INVALID_DEFINITION, `id 必须是 1～${ALERT_LIMITS.maxIdLength} 个字符且不含控制字符的非空字符串`, { field: "id" });
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") fail(E.INVALID_DEFINITION, "enabled 必须是布尔值", { field: "enabled" });
  return {
    id,
    enabled: raw.enabled ?? true,
    frequency: checkEnum(raw.frequency, ALERT_FREQUENCIES, "once_per_bar", "frequency"),
    confirmation: checkEnum(raw.confirmation, ALERT_CONFIRMATIONS, "immediate", "confirmation"),
    expiresAt: raw.expiresAt === undefined ? null : checkEpoch(raw.expiresAt, "expiresAt", { nullable: true }),
  };
}

function normalizeSample(input) {
  const raw = readFields(input, SAMPLE_KEYS, E.INVALID_SAMPLE, "sample");
  for (const key of SAMPLE_KEYS) if (!(key in raw)) fail(E.INVALID_SAMPLE, `sample 缺少字段“${key}”`, { field: key });
  if (raw.condition !== null && typeof raw.condition !== "boolean") fail(E.INVALID_SAMPLE, "condition 必须是布尔值或 null", { field: "condition" });
  if (typeof raw.barClosed !== "boolean") fail(E.INVALID_SAMPLE, "barClosed 必须是布尔值", { field: "barClosed" });
  return {
    condition: raw.condition === true,
    barTime: checkEpoch(raw.barTime, "barTime"),
    evaluatedAt: checkEpoch(raw.evaluatedAt, "evaluatedAt"),
    barClosed: raw.barClosed,
  };
}

function buildState(fields) {
  return Object.freeze({
    version: ALERT_STATE_VERSION,
    previousCondition: fields.previousCondition,
    lastEvaluatedBarTime: fields.lastEvaluatedBarTime,
    lastTriggeredBarTime: fields.lastTriggeredBarTime,
    triggeredOnce: fields.triggeredOnce,
    sequence: fields.sequence,
  });
}

/** Returns a fresh frozen v1 state for an alert that has never been evaluated. */
export function createAlertState() {
  return buildState({ previousCondition: false, lastEvaluatedBarTime: null, lastTriggeredBarTime: null, triggeredOnce: false, sequence: 0 });
}

/**
 * Validates a persisted state (for example `JSON.parse` output) and returns a
 * detached frozen copy. Throws AlertPolicyError for anything malformed or
 * internally inconsistent; it never invents defaults for missing fields.
 */
export function normalizeAlertState(input) {
  const raw = readFields(input, STATE_KEYS, E.INVALID_STATE, "state");
  for (const key of STATE_KEYS) if (!(key in raw)) fail(E.INVALID_STATE, `state 缺少字段“${key}”`, { field: key });
  if (raw.version !== ALERT_STATE_VERSION) {
    fail(Number.isSafeInteger(raw.version) ? E.UNSUPPORTED_STATE_VERSION : E.INVALID_STATE, `仅支持告警状态版本 ${ALERT_STATE_VERSION}`, { field: "version", expected: String(ALERT_STATE_VERSION) });
  }
  if (typeof raw.previousCondition !== "boolean") fail(E.INVALID_STATE, "previousCondition 必须是布尔值", { field: "previousCondition" });
  if (typeof raw.triggeredOnce !== "boolean") fail(E.INVALID_STATE, "triggeredOnce 必须是布尔值", { field: "triggeredOnce" });
  if (!Number.isSafeInteger(raw.sequence) || raw.sequence < 0) fail(E.INVALID_STATE, "sequence 必须是非负安全整数", { field: "sequence" });
  const lastEvaluatedBarTime = checkEpoch(raw.lastEvaluatedBarTime, "lastEvaluatedBarTime", { nullable: true });
  const lastTriggeredBarTime = checkEpoch(raw.lastTriggeredBarTime, "lastTriggeredBarTime", { nullable: true });
  // Consistency invariants that every state produced by evaluateAlert satisfies.
  if (lastEvaluatedBarTime === null && raw.previousCondition) fail(E.INVALID_STATE, "未评估过的状态不能记录 previousCondition=true", { field: "previousCondition" });
  if (raw.triggeredOnce !== (raw.sequence > 0) || raw.triggeredOnce !== (lastTriggeredBarTime !== null)) {
    fail(E.INVALID_STATE, "triggeredOnce、sequence 与 lastTriggeredBarTime 不一致", { field: "triggeredOnce" });
  }
  if (lastTriggeredBarTime !== null && (lastEvaluatedBarTime === null || lastTriggeredBarTime > lastEvaluatedBarTime)) {
    fail(E.INVALID_STATE, "lastTriggeredBarTime 不能晚于 lastEvaluatedBarTime", { field: "lastTriggeredBarTime" });
  }
  return buildState({ previousCondition: raw.previousCondition, lastEvaluatedBarTime, lastTriggeredBarTime, triggeredOnce: raw.triggeredOnce, sequence: raw.sequence });
}

function eventKey(definition, barTime, sequence) {
  if (definition.frequency === "once") return `${definition.id}:once`;
  if (definition.frequency === "once_per_bar") return `${definition.id}:${barTime}`;
  return `${definition.id}:${barTime}:${sequence}`;
}

const result = (state, reason, event = null) => Object.freeze({ state, event, reason });

/**
 * Evaluates one sample. Returns a deeply frozen `{ state, event, reason }` where
 * `event` is null unless `reason === "triggered"`. All arguments are validated
 * before any policy decision, so malformed input throws even when disabled.
 */
export function evaluateAlert(definition, sample, previousState) {
  const def = normalizeDefinition(definition);
  const input = normalizeSample(sample);
  const prev = previousState === undefined ? createAlertState() : normalizeAlertState(previousState);

  if (!def.enabled) return result(prev, R.DISABLED);
  if (def.expiresAt !== null && input.evaluatedAt >= def.expiresAt) return result(prev, R.EXPIRED);
  if (def.confirmation === "bar_close" && !input.barClosed) return result(prev, R.AWAITING_CLOSE);
  if (prev.lastEvaluatedBarTime !== null && input.barTime < prev.lastEvaluatedBarTime) return result(prev, R.STALE_BAR);

  const evaluated = { ...prev, lastEvaluatedBarTime: input.barTime };
  if (!input.condition) return result(buildState({ ...evaluated, previousCondition: false }), R.CONDITION_FALSE);
  if (prev.previousCondition) return result(buildState(evaluated), R.ALREADY_TRUE);

  const armed = { ...evaluated, previousCondition: true };
  if (def.frequency === "once" && prev.triggeredOnce) return result(buildState(armed), R.ALREADY_TRIGGERED);
  if (def.frequency === "once_per_bar" && prev.lastTriggeredBarTime === input.barTime) return result(buildState(armed), R.BAR_ALREADY_TRIGGERED);
  if (prev.sequence >= Number.MAX_SAFE_INTEGER) fail(E.SEQUENCE_EXHAUSTED, "告警序号已达上限", { field: "sequence" });

  const sequence = prev.sequence + 1;
  const state = buildState({ ...armed, lastTriggeredBarTime: input.barTime, triggeredOnce: true, sequence });
  const event = Object.freeze({
    key: eventKey(def, input.barTime, sequence),
    alertId: def.id,
    barTime: input.barTime,
    triggeredAt: input.evaluatedAt,
    frequency: def.frequency,
    confirmation: def.confirmation,
    sequence,
  });
  return result(state, R.TRIGGERED, event);
}
