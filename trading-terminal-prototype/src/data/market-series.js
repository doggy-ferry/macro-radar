import { BarStore } from "./bar-store.js";
import { MarketSeriesError } from "./errors.js";
import { normalizeTimeframeMs } from "./gaps.js";
import { seriesKey } from "./series-key.js";

/**
 * @typedef {import("../model/types.js").Bar} Bar
 * @typedef {import("./gaps.js").GapReport} GapReport
 * @typedef {import("./bar-store.js").MergeResult} MergeResult
 *
 * @typedef {Object} SeriesIdentity
 * @property {string} symbol
 * @property {string|number} timeframe
 * @property {string} session
 * @property {string} adjust
 * @property {string|number} dataVersion
 *
 * @typedef {Object} MarketEvent Corporate event (split, dividend, ...). Extra
 *   JSON-compatible fields are kept verbatim.
 * @property {string} type
 * @property {number} time Integer epoch milliseconds.
 * @property {string} [id] Stable provider id; identity is `id` when present, else `type` + `time`.
 *
 * @typedef {Object} RequestToken Opaque, frozen. Only tokens issued by the same registry are accepted.
 * @property {string} key
 * @property {string} mode
 * @property {number} generation Per-series, per-mode counter, starting at 1.
 *
 * @typedef {Object} SeriesPayload
 * @property {"history"|"refresh"|"prepend"} mode
 * @property {ReadonlyArray<unknown>} bars
 * @property {ReadonlyArray<unknown>} [events]
 * @property {Record<string, unknown>} [metadata] Shallow-merged into stored metadata.
 */

/**
 * Merge modes. All modes merge through BarStore (equal timestamps are replaced
 * by the newest valid bar); the mode names the request lifecycle and is the
 * channel used for request generations.
 * - history  initial load
 * - refresh  overlapping reload of recent bars (also used after reconnect)
 * - prepend  older page loaded at the history edge
 */
export const MERGE_MODES = Object.freeze(["history", "refresh", "prepend"]);

/**
 * Rejection reasons for individual events, reported (not thrown) like bars.
 * - NOT_OBJECT     the entry is not a non-null, non-array object
 * - INVALID_TYPE   type is not a non-empty string
 * - INVALID_TIME   time is not a safe integer epoch-millisecond value
 * - INVALID_ID     id is present but not a non-empty string
 * - INVALID_FIELD  another field is not JSON-compatible (see `field`)
 */
export const EVENT_REJECT_REASONS = Object.freeze([
  "NOT_OBJECT",
  "INVALID_TYPE",
  "INVALID_TIME",
  "INVALID_ID",
  "INVALID_FIELD",
]);

const IDENTITY_PARTS = ["symbol", "timeframe", "session", "adjust", "dataVersion"];

const isPlainObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/**
 * Deep-frozen copy of a JSON-compatible value, or undefined when not compatible.
 * @param {unknown} value
 * @param {number} depth
 */
function cloneJson(value, depth = 0) {
  if (depth > 32) return undefined;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      const copy = cloneJson(item, depth + 1);
      if (copy === undefined) return undefined;
      out.push(copy);
    }
    return Object.freeze(out);
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const key of Object.keys(value)) {
      const copy = cloneJson(value[key], depth + 1);
      if (copy === undefined) return undefined;
      Object.defineProperty(out, key, { value: copy, enumerable: true, writable: true, configurable: true });
    }
    return Object.freeze(out);
  }
  return undefined;
}

/** Key-order-independent serialization of a cloneJson result. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * @param {unknown} raw
 * @returns {{ ok: true, event: Readonly<MarketEvent>, identity: string } | { ok: false, reason: string, field?: string }}
 */
function validateEvent(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "NOT_OBJECT" };
  const copy = {};
  for (const key of Object.keys(raw)) {
    const value = cloneJson(raw[key]);
    if (value === undefined) {
      if (key === "type") return { ok: false, reason: "INVALID_TYPE", field: key };
      if (key === "time") return { ok: false, reason: "INVALID_TIME", field: key };
      if (key === "id") return { ok: false, reason: "INVALID_ID", field: key };
      return { ok: false, reason: "INVALID_FIELD", field: key };
    }
    Object.defineProperty(copy, key, { value, enumerable: true, writable: true, configurable: true });
  }
  if (typeof copy.type !== "string" || copy.type.length === 0) return { ok: false, reason: "INVALID_TYPE", field: "type" };
  if (!Number.isSafeInteger(copy.time)) return { ok: false, reason: "INVALID_TIME", field: "time" };
  if ("id" in copy && (typeof copy.id !== "string" || copy.id.length === 0)) {
    return { ok: false, reason: "INVALID_ID", field: "id" };
  }
  const identity = "id" in copy ? `id:${copy.id}` : `tt:${copy.type}|${copy.time}`;
  return { ok: true, event: Object.freeze(copy), identity };
}

/** Ascending time, then type, then identity, so ordering never depends on arrival. */
function compareEvents(a, b) {
  if (a.event.time !== b.event.time) return a.event.time - b.event.time;
  if (a.event.type !== b.event.type) return a.event.type < b.event.type ? -1 : 1;
  return a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0;
}

/** Window bound already validated by BarStore; null/undefined means unbounded. */
const bound = (value, fallback) => (value === undefined || value === null ? fallback : value);

/**
 * Pure, DOM-free registry owning one BarStore per stable market series
 * (`symbol|timeframe|session|adjust|dataVersion`). Bars, metadata, and
 * corporate events are stored separately. The registry performs no I/O: an
 * adapter calls `beginRequest`, fetches, then hands the response to
 * `applyResponse`, which rejects superseded responses without mutation.
 */
export class MarketSeriesRegistry {
  /** @type {Map<string, SeriesEntry>} */
  #series = new Map();
  /** @type {WeakMap<object, { entry: SeriesEntry, state: "pending"|"superseded"|"settled"|"invalidated" }>} */
  #tokens = new WeakMap();

  /**
   * Returns the key of the series for `identity`, creating it when absent.
   * `timeframeMs` is required and must match an existing series exactly.
   *
   * @param {SeriesIdentity} identity
   * @param {{ timeframeMs: number }} options
   * @returns {string}
   */
  ensureSeries(identity, options) {
    if (identity === null || typeof identity !== "object") {
      throw new MarketSeriesError("INVALID_IDENTITY", "identity must be an object");
    }
    if (options === null || typeof options !== "object") {
      throw new MarketSeriesError("INVALID_PAYLOAD", "options must be an object with timeframeMs");
    }
    const parts = IDENTITY_PARTS.map((name) => identity[name]);
    const key = seriesKey(...parts);
    const timeframeMs = normalizeTimeframeMs(options.timeframeMs);
    const existing = this.#series.get(key);
    if (existing) {
      if (existing.timeframeMs !== timeframeMs) {
        throw new MarketSeriesError("TIMEFRAME_MISMATCH", `series ${key} uses timeframeMs ${existing.timeframeMs}`, {
          key, expected: existing.timeframeMs, received: timeframeMs,
        });
      }
      return key;
    }
    const frozenIdentity = Object.freeze(Object.fromEntries(IDENTITY_PARTS.map((name, index) => [name, parts[index]])));
    this.#series.set(key, new SeriesEntry(key, frozenIdentity, timeframeMs));
    return key;
  }

  /** @param {string} key */
  has(key) {
    return this.#series.has(key);
  }

  /** @returns {string[]} Registered keys, sorted. */
  keys() {
    return [...this.#series.keys()].sort();
  }

  /**
   * Drops a series and all its data. Outstanding tokens become stale.
   * @param {string} key
   * @returns {boolean} Whether a series was removed.
   */
  remove(key) {
    const entry = this.#series.get(key);
    if (!entry) return false;
    this.#invalidate(entry);
    this.#series.delete(key);
    return true;
  }

  /**
   * Starts a request on one mode channel of a series. Any earlier pending
   * request on the same channel is superseded; other channels are untouched,
   * so a prepend page can be in flight while a refresh runs.
   *
   * @param {string} key
   * @param {"history"|"refresh"|"prepend"} mode
   * @returns {Readonly<RequestToken>}
   */
  beginRequest(key, mode) {
    const entry = this.#entry(key);
    assertMode(mode);
    const previous = entry.pending.get(mode);
    if (previous) this.#tokens.get(previous).state = "superseded";
    const generation = (entry.generations.get(mode) ?? 0) + 1;
    entry.generations.set(mode, generation);
    const token = Object.freeze({ key, mode, generation });
    entry.pending.set(mode, token);
    this.#tokens.set(token, { entry, state: "pending" });
    return token;
  }

  /**
   * Marks every pending request of a series as stale (for example on
   * reconnect or source change). Stored data is not changed.
   * @param {string} key
   * @returns {number} Number of requests invalidated.
   */
  invalidateRequests(key) {
    return this.#invalidate(this.#entry(key));
  }

  /**
   * Whether `token` is still the pending request of its channel.
   * @param {Readonly<RequestToken>} token
   */
  isCurrent(token) {
    return this.#tokenStatus(token) === null;
  }

  /**
   * Applies a fetched response. A superseded, invalidated, already-applied,
   * or removed-series token returns `{ accepted: false, reason }` and leaves
   * the series untouched. A current token is settled and the payload merged.
   *
   * @param {Readonly<RequestToken>} token
   * @param {SeriesPayload} payload
   */
  applyResponse(token, payload) {
    const reason = this.#tokenStatus(token);
    if (payload !== null && typeof payload === "object" && payload.mode !== token.mode) {
      throw new MarketSeriesError("INVALID_TOKEN", "payload mode does not match the token mode", {
        tokenMode: token.mode, payloadMode: payload.mode,
      });
    }
    if (reason !== null) {
      return Object.freeze({ accepted: false, reason, key: token.key, mode: token.mode, generation: token.generation });
    }
    const info = this.#tokens.get(token);
    const prepared = prepare(payload);
    info.state = "settled";
    info.entry.pending.delete(token.mode);
    return Object.freeze({ accepted: true, generation: token.generation, ...info.entry.apply(prepared) });
  }

  /**
   * Merges data without a request token (e.g. a locally supplied fixture).
   * Uses the same validation and merge rules as `applyResponse`.
   *
   * @param {string} key
   * @param {SeriesPayload} payload
   */
  merge(key, payload) {
    const entry = this.#entry(key);
    return Object.freeze({ accepted: true, ...entry.apply(prepare(payload)) });
  }

  /**
   * Read-only view of one series. Bars and events are limited to
   * from <= time <= min(to, asOf); nothing after `asOf` is exposed, including
   * through `range` and `gaps`. Everything returned is frozen and detached.
   *
   * @param {string} key
   * @param {{ from?: number|null, to?: number|null, asOf?: number|null }} [options]
   */
  snapshot(key, options = {}) {
    return this.#entry(key).snapshot(options);
  }

  /** @param {string} key */
  #entry(key) {
    const entry = typeof key === "string" ? this.#series.get(key) : undefined;
    if (!entry) throw new MarketSeriesError("UNKNOWN_SERIES", `no series registered for ${String(key)}`, { key });
    return entry;
  }

  /** @param {SeriesEntry} entry */
  #invalidate(entry) {
    let count = 0;
    for (const token of entry.pending.values()) {
      this.#tokens.get(token).state = "invalidated";
      count++;
    }
    entry.pending.clear();
    return count;
  }

  /**
   * @param {unknown} token
   * @returns {null|"SUPERSEDED"|"INVALIDATED"|"SETTLED"|"SERIES_REMOVED"} null when current.
   */
  #tokenStatus(token) {
    const info = token !== null && typeof token === "object" ? this.#tokens.get(token) : undefined;
    if (!info) throw new MarketSeriesError("INVALID_TOKEN", "token was not issued by this registry");
    if (this.#series.get(info.entry.key) !== info.entry) return "SERIES_REMOVED";
    if (info.state === "pending") return null;
    return /** @type {"SUPERSEDED"|"INVALIDATED"|"SETTLED"} */ (info.state.toUpperCase());
  }
}

/** @param {unknown} mode */
function assertMode(mode) {
  if (!MERGE_MODES.includes(/** @type {string} */ (mode))) {
    throw new MarketSeriesError("INVALID_MODE", `mode must be one of ${MERGE_MODES.join(", ")}`, { mode });
  }
}

/**
 * Validates the payload shape and copies metadata before any mutation, so a
 * thrown error never leaves a series partially updated.
 * @param {unknown} payload
 */
function prepare(payload) {
  if (payload === null || typeof payload !== "object") {
    throw new MarketSeriesError("INVALID_PAYLOAD", "payload must be an object");
  }
  assertMode(payload.mode);
  const { bars, events, metadata } = payload;
  if (!Array.isArray(bars)) throw new MarketSeriesError("INVALID_PAYLOAD", "payload.bars must be an array");
  if (events !== undefined && !Array.isArray(events)) {
    throw new MarketSeriesError("INVALID_PAYLOAD", "payload.events must be an array when present");
  }
  let metadataCopy;
  if (metadata !== undefined) {
    metadataCopy = isPlainObject(metadata) ? cloneJson(metadata) : undefined;
    if (metadataCopy === undefined) {
      throw new MarketSeriesError("INVALID_PAYLOAD", "payload.metadata must be a plain JSON-compatible object");
    }
  }
  return { mode: payload.mode, bars, events: events ?? [], metadata: metadataCopy };
}

class SeriesEntry {
  /**
   * @param {string} key
   * @param {Readonly<SeriesIdentity>} identity
   * @param {number} timeframeMs
   */
  constructor(key, identity, timeframeMs) {
    this.key = key;
    this.identity = identity;
    this.timeframeMs = timeframeMs;
    this.store = new BarStore({ timeframeMs });
    /** @type {Map<string, { event: Readonly<MarketEvent>, identity: string }>} */
    this.events = new Map();
    /** @type {{ event: Readonly<MarketEvent>, identity: string }[]} Sorted view of `events`. */
    this.sortedEvents = [];
    /** @type {Readonly<Record<string, unknown>>} */
    this.metadata = Object.freeze({});
    this.version = 0;
    /** @type {Map<string, Readonly<RequestToken>>} */
    this.pending = new Map();
    /** @type {Map<string, number>} */
    this.generations = new Map();
  }

  /** @param {ReturnType<typeof prepare>} prepared */
  apply({ mode, bars, events, metadata }) {
    const barResult = this.store.merge(bars);
    const eventResult = this.#mergeEvents(events);
    const metadataChanged = metadata !== undefined && this.#mergeMetadata(metadata);
    const changed = barResult.added > 0 || barResult.replaced > 0
      || eventResult.added > 0 || eventResult.replaced > 0 || metadataChanged;
    if (changed) this.version++;
    return { key: this.key, mode, version: this.version, changed, bars: barResult, events: eventResult, metadataChanged };
  }

  /** @param {ReadonlyArray<unknown>} raw */
  #mergeEvents(raw) {
    const rejected = [];
    /** @type {Map<string, { event: Readonly<MarketEvent>, identity: string }>} */
    const incoming = new Map();
    let duplicates = 0;
    for (let index = 0; index < raw.length; index++) {
      const result = validateEvent(raw[index]);
      if (!result.ok) {
        const report = { index, reason: result.reason };
        if (result.field !== undefined) report.field = result.field;
        rejected.push(Object.freeze(report));
        continue;
      }
      if (incoming.has(result.identity)) duplicates++;
      incoming.set(result.identity, { event: result.event, identity: result.identity });
    }
    let added = 0;
    let replaced = 0;
    let unchanged = 0;
    for (const [identity, item] of incoming) {
      const stored = this.events.get(identity);
      if (!stored) added++;
      else if (canonical(stored.event) === canonical(item.event)) {
        unchanged++;
        continue;
      } else replaced++;
      this.events.set(identity, item);
    }
    if (added > 0 || replaced > 0) this.sortedEvents = [...this.events.values()].sort(compareEvents);
    return Object.freeze({ added, replaced, unchanged, duplicates, rejected: Object.freeze(rejected) });
  }

  /** @param {Readonly<Record<string, unknown>>} metadata */
  #mergeMetadata(metadata) {
    const next = Object.freeze({ ...this.metadata, ...metadata });
    if (canonical(next) === canonical(this.metadata)) return false;
    this.metadata = next;
    return true;
  }

  /** @param {{ from?: number|null, to?: number|null, asOf?: number|null }} options */
  snapshot(options) {
    // BarStore validates the window and throws INVALID_OPTION / INVALID_RANGE.
    const bars = Object.freeze(this.store.slice(options));
    const gaps = Object.freeze(this.store.gaps(options));
    const from = bound(options.from, -Infinity);
    const upper = Math.min(bound(options.to, Infinity), bound(options.asOf, Infinity));
    const events = Object.freeze(this.sortedEvents
      .filter(({ event }) => event.time >= from && event.time <= upper)
      .map(({ event }) => event));
    const range = bars.length === 0 ? null : Object.freeze({ from: bars[0].time, to: bars[bars.length - 1].time });
    return Object.freeze({
      key: this.key,
      identity: this.identity,
      timeframeMs: this.timeframeMs,
      version: this.version,
      barsVersion: this.store.version,
      bars,
      range,
      gaps,
      metadata: this.metadata,
      events,
    });
  }
}
