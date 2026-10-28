/**
 * Northstar Script alert runtime storage adapter (storage format version 1).
 *
 * Persists the per-alert edge states produced by `evaluateAlert` (see
 * alert-policy.js) in a Web Storage–like object. The module is pure: no DOM,
 * `localStorage` global, clock, randomness, network, or console access. The
 * caller passes any object with `getItem(key)` / `setItem(key, value)`.
 * Neither function ever throws; failures are reported as data.
 *
 * Canonical serialized format (key `northstar.scriptAlertRuntime.v1`):
 *
 *   {"version":1,"entries":[["<alertId>",<state v1>],...]}
 *
 * - The envelope has exactly the own keys `version` and `entries`, in that order.
 * - `entries` is ordered oldest → newest insertion order; each entry is a
 *   two-element `[alertId, state]` array. Keys never become object properties,
 *   so ids such as `__proto__` or `constructor` are inert data.
 * - `alertId` is a non-blank string of at most 160 UTF-16 code units with no
 *   control characters or lone surrogates; keys are unique.
 * - `state` is serialized with the field order of `normalizeAlertState`, so
 *   the same Map always produces byte-identical output.
 * - At most ALERT_RUNTIME_STORAGE_LIMIT entries and
 *   ALERT_RUNTIME_STORAGE_MAX_CHARS characters are ever written or parsed.
 *
 * Legacy format (written by earlier app.js builds) is a plain object
 * `{ "<alertId>": <state v1>, ... }`. It is still read (`source: "legacy"`) and
 * is rewritten in the canonical format by the next save. Note that JavaScript
 * enumerates integer-like legacy keys first, so their original order is lost.
 *
 * Load sources: "missing" (getItem returned null/undefined), "v1" (canonical envelope),
 * "legacy" (plain object), "invalid" (unusable storage, read failure, oversized
 * data, bad JSON, unknown shape, or unsupported version — no states returned).
 *
 * Entry rules (load and save): invalid keys or states are dropped individually
 * with a warning; duplicate keys keep the last valid occurrence at its newest
 * position; only the newest `limit` valid entries are kept.
 */

import { normalizeAlertState, AlertPolicyError, ALERT_LIMITS } from "./alert-policy.js";

export const ALERT_RUNTIME_STORAGE_KEY = "northstar.scriptAlertRuntime.v1";
export const ALERT_RUNTIME_STORAGE_VERSION = 1;
/** Hard cap on persisted states; `options.limit` may only lower it. */
export const ALERT_RUNTIME_STORAGE_LIMIT = 1000;
/**
 * Maximum serialized length in UTF-16 code units, read or written. A full
 * worst-case canonical payload (1000 entries, 160-char keys that need escaping,
 * maximal timestamps) is about 0.5M characters, so this leaves 2× headroom.
 */
export const ALERT_RUNTIME_STORAGE_MAX_CHARS = 1_000_000;
/** Maximum entries consumed from a non-Map, non-Array iterable passed to save. */
export const ALERT_RUNTIME_STORAGE_MAX_INPUT = 100_000;
/** Detailed warnings kept per call; the rest are summarized in one line. */
export const ALERT_RUNTIME_STORAGE_MAX_WARNINGS = 20;

/**
 * Save error codes (`result.error.code`):
 * - STORAGE_UNAVAILABLE  storage is not an object with a callable setItem data method
 * - INVALID_STATES       states is not a Map or a readable iterable, or iteration threw
 * - INPUT_TOO_LARGE      a generic iterable yielded more than ALERT_RUNTIME_STORAGE_MAX_INPUT entries
 * - SERIALIZE_FAILED     JSON serialization failed
 * - PAYLOAD_TOO_LARGE    serialized payload exceeds ALERT_RUNTIME_STORAGE_MAX_CHARS
 * - WRITE_FAILED         storage.setItem threw (for example a quota error)
 */
export const ALERT_RUNTIME_STORAGE_ERRORS = Object.freeze({
  STORAGE_UNAVAILABLE: "STORAGE_UNAVAILABLE",
  INVALID_STATES: "INVALID_STATES",
  INPUT_TOO_LARGE: "INPUT_TOO_LARGE",
  SERIALIZE_FAILED: "SERIALIZE_FAILED",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  WRITE_FAILED: "WRITE_FAILED",
});

const E = ALERT_RUNTIME_STORAGE_ERRORS;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const MAX_PROTO_DEPTH = 32;

/** Collects at most MAX_WARNINGS detailed warnings, counting the overflow. */
function createWarnings() {
  const list = [];
  let omitted = 0;
  return {
    add(message) {
      if (list.length < ALERT_RUNTIME_STORAGE_MAX_WARNINGS) list.push(message);
      else omitted += 1;
    },
    freeze() {
      if (omitted > 0) list.push(`另有 ${omitted} 条警告已省略`);
      return Object.freeze(list);
    },
  };
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Reads an own data property without invoking accessors. */
function ownData(target, key) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor) return { found: false, ok: true, value: undefined };
  if (!Object.hasOwn(descriptor, "value")) return { found: true, ok: false, value: undefined };
  return { found: true, ok: true, value: descriptor.value };
}

/**
 * Resolves a method through the prototype chain by descriptor, so accessor
 * methods are rejected without running. Returns the function or null.
 */
function resolveMethod(target, name) {
  try {
    if (target === null || (typeof target !== "object" && typeof target !== "function")) return null;
    let current = target;
    for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(current, name);
      if (descriptor) {
        if (!Object.hasOwn(descriptor, "value")) return null;
        return typeof descriptor.value === "function" ? descriptor.value : null;
      }
      current = Object.getPrototypeOf(current);
    }
  } catch {}
  return null;
}

function isValidKey(key) {
  return typeof key === "string" && key.trim() !== "" && key.length <= ALERT_LIMITS.maxIdLength
    && !CONTROL_CHARS.test(key) && !LONE_SURROGATE.test(key);
}

/** Resolves options.limit to an integer in [0, LIMIT]; anything invalid falls back to LIMIT. */
function resolveLimit(options, warnings) {
  if (options === undefined) return ALERT_RUNTIME_STORAGE_LIMIT;
  let limit;
  try {
    if (!isPlainObject(options)) { warnings.add("options 必须是普通对象，已使用默认上限"); return ALERT_RUNTIME_STORAGE_LIMIT; }
    const read = ownData(options, "limit");
    if (!read.ok) { warnings.add("options.limit 必须是数据属性，已使用默认上限"); return ALERT_RUNTIME_STORAGE_LIMIT; }
    limit = read.value;
  } catch {
    warnings.add("options 无法读取，已使用默认上限");
    return ALERT_RUNTIME_STORAGE_LIMIT;
  }
  if (limit === undefined) return ALERT_RUNTIME_STORAGE_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 0) { warnings.add("options.limit 必须是非负整数，已使用默认上限"); return ALERT_RUNTIME_STORAGE_LIMIT; }
  if (limit > ALERT_RUNTIME_STORAGE_LIMIT) { warnings.add(`options.limit 不能超过 ${ALERT_RUNTIME_STORAGE_LIMIT}，已按上限处理`); return ALERT_RUNTIME_STORAGE_LIMIT; }
  return limit;
}

/**
 * Accumulates validated entries. Duplicates move to the newest position; the
 * Map keeps this O(1) per entry. `label` describes the entry for warnings.
 */
function createCollector(warnings) {
  const states = new Map();
  let invalid = 0;
  return {
    states,
    get invalid() { return invalid; },
    reject(label, reason) { invalid += 1; warnings.add(`${label}${reason}，已丢弃`); },
    accept(label, key, value) {
      if (!isValidKey(key)) { this.reject(label, `的键无效（须为 1～${ALERT_LIMITS.maxIdLength} 个字符且不含控制字符的非空字符串）`); return; }
      let state;
      try { state = normalizeAlertState(value); } catch (error) {
        this.reject(`告警状态 ${JSON.stringify(key)}`, ` 无效（${error instanceof AlertPolicyError ? error.message : "状态格式错误"}）`);
        return;
      }
      if (states.has(key)) {
        invalid += 1;
        warnings.add(`告警状态 ${JSON.stringify(key)} 重复，已保留最后一条`);
        states.delete(key);
      }
      states.set(key, state);
    },
  };
}

/** Removes the oldest entries beyond `limit`; returns a fresh Map and the trimmed count. */
function trimOldest(states, limit, warnings) {
  const excess = states.size - limit;
  if (excess <= 0) return { states, trimmed: 0 };
  const kept = new Map();
  let index = 0;
  for (const [key, state] of states) {
    if (index >= excess) kept.set(key, state);
    index += 1;
  }
  warnings.add(`告警状态超过上限 ${limit}，已丢弃 ${excess} 条较旧的记录`);
  return { states: kept, trimmed: excess };
}

const loadResult = (states, warnings, source, dropped) => Object.freeze({ states, warnings: warnings.freeze(), source, dropped });

function invalidLoad(warnings, message) {
  warnings.add(message);
  return loadResult(new Map(), warnings, "invalid", 0);
}

function isEnvelope(parsed) {
  const version = ownData(parsed, "version");
  if (version.found && (version.value === null || typeof version.value !== "object")) return true;
  const entries = ownData(parsed, "entries");
  return entries.found && Array.isArray(entries.value);
}

function collectEnvelope(parsed, collector) {
  const keys = Reflect.ownKeys(parsed);
  if (keys.length !== 2 || !keys.includes("version") || !keys.includes("entries")) return "告警状态数据格式无效（应只包含 version 与 entries），已忽略";
  const version = ownData(parsed, "version").value;
  if (version !== ALERT_RUNTIME_STORAGE_VERSION) {
    return Number.isSafeInteger(version)
      ? `不支持的告警状态存储版本 ${version}，已忽略`
      : "告警状态存储版本无效，已忽略";
  }
  const entries = ownData(parsed, "entries").value;
  if (!Array.isArray(entries)) return "告警状态 entries 必须是数组，已忽略";
  for (let index = 0; index < entries.length; index += 1) {
    const label = `第 ${index + 1} 条告警状态`;
    const entry = entries[index];
    if (!Array.isArray(entry) || entry.length !== 2) { collector.reject(label, "必须是 [键, 状态] 数组"); continue; }
    collector.accept(label, entry[0], entry[1]);
  }
  return null;
}

function collectLegacy(parsed, collector) {
  // JSON.parse output holds only own enumerable string-keyed data properties.
  const keys = Object.keys(parsed);
  for (let index = 0; index < keys.length; index += 1) {
    collector.accept(`第 ${index + 1} 个告警状态`, keys[index], ownData(parsed, keys[index]).value);
  }
}

/**
 * Loads persisted alert runtime states. Never throws.
 * @param {{ getItem(key: string): string | null }} storage
 * @param {{ limit?: number }} [options]
 * @returns {Readonly<{ states: Map<string, object>, warnings: readonly string[],
 *   source: "missing" | "v1" | "legacy" | "invalid", dropped: number }>}
 */
export function loadAlertRuntime(storage, options) {
  const warnings = createWarnings();
  const limit = resolveLimit(options, warnings);
  const getItem = resolveMethod(storage, "getItem");
  if (!getItem) return invalidLoad(warnings, "告警状态存储不可用（缺少 getItem 方法），已忽略");

  let raw;
  try { raw = Reflect.apply(getItem, storage, [ALERT_RUNTIME_STORAGE_KEY]); } catch {
    return invalidLoad(warnings, "读取告警状态失败，已忽略");
  }
  if (raw === null || raw === undefined) return loadResult(new Map(), warnings, "missing", 0);
  if (typeof raw !== "string") return invalidLoad(warnings, "告警状态存储返回了非字符串数据，已忽略");
  if (raw.length > ALERT_RUNTIME_STORAGE_MAX_CHARS) return invalidLoad(warnings, `告警状态数据超过 ${ALERT_RUNTIME_STORAGE_MAX_CHARS} 个字符，已忽略`);

  let parsed;
  try { parsed = JSON.parse(raw); } catch {
    return invalidLoad(warnings, "告警状态数据不是有效 JSON，已忽略");
  }
  if (!isPlainObject(parsed)) return invalidLoad(warnings, "告警状态数据格式无效，已忽略");

  const collector = createCollector(warnings);
  let source;
  if (isEnvelope(parsed)) {
    const failure = collectEnvelope(parsed, collector);
    if (failure) return invalidLoad(warnings, failure);
    source = "v1";
  } else {
    collectLegacy(parsed, collector);
    source = "legacy";
  }
  const { states, trimmed } = trimOldest(collector.states, limit, warnings);
  return loadResult(states, warnings, source, collector.invalid + trimmed);
}

/** Feeds `states` into the collector; returns an error code or null. */
function collectInput(states, collector) {
  if (states instanceof Map) {
    let index = 0;
    for (const [key, value] of Map.prototype.entries.call(states)) {
      index += 1;
      collector.accept(`第 ${index} 条告警状态`, key, value);
    }
    return null;
  }
  if (Array.isArray(states)) {
    const length = ownData(states, "length").value;
    if (!Number.isSafeInteger(length) || length > ALERT_RUNTIME_STORAGE_MAX_INPUT) return E.INPUT_TOO_LARGE;
    for (let index = 0; index < length; index += 1) {
      const pair = ownData(states, String(index));
      collectPair(collector, index, pair.ok ? pair.value : undefined, pair.ok);
    }
    return null;
  }
  const iteratorMethod = resolveMethod(states, Symbol.iterator);
  if (!iteratorMethod) return E.INVALID_STATES;
  const iterator = Reflect.apply(iteratorMethod, states, []);
  const next = resolveMethod(iterator, "next");
  if (!next) return E.INVALID_STATES;
  for (let index = 0; ; index += 1) {
    const step = Reflect.apply(next, iterator, []);
    if (step === null || typeof step !== "object") return E.INVALID_STATES;
    const done = ownData(step, "done");
    if (!done.ok) return E.INVALID_STATES;
    if (done.value) return null;
    if (index >= ALERT_RUNTIME_STORAGE_MAX_INPUT) return E.INPUT_TOO_LARGE;
    const value = ownData(step, "value");
    collectPair(collector, index, value.ok ? value.value : undefined, value.ok);
  }
}

function collectPair(collector, index, pair, readable) {
  const label = `第 ${index + 1} 条告警状态`;
  if (!readable) { collector.reject(label, "必须是数据属性"); return; }
  if (!Array.isArray(pair)) { collector.reject(label, "必须是 [键, 状态] 数组"); return; }
  const length = ownData(pair, "length").value;
  const key = ownData(pair, "0");
  const value = ownData(pair, "1");
  if (length !== 2 || !key.ok || !value.ok) { collector.reject(label, "必须是仅含数据元素的 [键, 状态] 数组"); return; }
  collector.accept(label, key.value, value.value);
}

const ERROR_MESSAGES = Object.freeze({
  [E.STORAGE_UNAVAILABLE]: "告警状态存储不可用（缺少 setItem 方法）",
  [E.INVALID_STATES]: "告警状态必须是 Map 或 [键, 状态] 可迭代对象",
  [E.INPUT_TOO_LARGE]: `告警状态输入超过 ${ALERT_RUNTIME_STORAGE_MAX_INPUT} 条`,
  [E.SERIALIZE_FAILED]: "告警状态序列化失败",
  [E.PAYLOAD_TOO_LARGE]: `告警状态数据超过 ${ALERT_RUNTIME_STORAGE_MAX_CHARS} 个字符`,
  [E.WRITE_FAILED]: "写入告警状态失败（可能超出存储配额）",
});

const saveResult = (ok, count, dropped, code, warnings) => Object.freeze({
  ok,
  count,
  dropped,
  error: code ? Object.freeze({ code, message: ERROR_MESSAGES[code] }) : null,
  warnings: warnings.freeze(),
});

/**
 * Validates and writes alert runtime states in the canonical v1 format.
 * Never throws and never mutates `states`. Nothing is written unless the
 * whole payload is valid, serializable, and within size limits.
 * @param {{ setItem(key: string, value: string): void }} storage
 * @param {Map<string, object> | Iterable<[string, object]>} states
 * @param {{ limit?: number }} [options]
 * @returns {Readonly<{ ok: boolean, count: number, dropped: number,
 *   error: Readonly<{ code: string, message: string }> | null, warnings: readonly string[] }>}
 *   `count` is the number of states written (0 on failure); `dropped` counts
 *   invalid, duplicate, and trimmed entries (0 if the input could not be read).
 */
export function saveAlertRuntime(storage, states, options) {
  const warnings = createWarnings();
  const limit = resolveLimit(options, warnings);
  const setItem = resolveMethod(storage, "setItem");
  if (!setItem) return saveResult(false, 0, 0, E.STORAGE_UNAVAILABLE, warnings);

  const collector = createCollector(warnings);
  try {
    const failure = collectInput(states, collector);
    if (failure) return saveResult(false, 0, 0, failure, warnings);
  } catch {
    return saveResult(false, 0, 0, E.INVALID_STATES, warnings);
  }
  const { states: kept, trimmed } = trimOldest(collector.states, limit, warnings);
  const dropped = collector.invalid + trimmed;

  let payload;
  try {
    payload = JSON.stringify({ version: ALERT_RUNTIME_STORAGE_VERSION, entries: [...kept] });
  } catch {
    return saveResult(false, 0, dropped, E.SERIALIZE_FAILED, warnings);
  }
  if (typeof payload !== "string") return saveResult(false, 0, dropped, E.SERIALIZE_FAILED, warnings);
  if (payload.length > ALERT_RUNTIME_STORAGE_MAX_CHARS) return saveResult(false, 0, dropped, E.PAYLOAD_TOO_LARGE, warnings);

  try { Reflect.apply(setItem, storage, [ALERT_RUNTIME_STORAGE_KEY, payload]); } catch {
    return saveResult(false, 0, dropped, E.WRITE_FAILED, warnings);
  }
  return saveResult(true, kept.size, dropped, null, warnings);
}

Object.freeze(loadAlertRuntime);
Object.freeze(saveAlertRuntime);
