const PRICE_FIELDS = ["open", "high", "low", "close"];

/**
 * Rejection reasons reported by `validateBar`.
 * - NOT_OBJECT        the entry is not a non-null object
 * - INVALID_TIME      time is not a finite integer epoch-millisecond value
 * - INVALID_PRICE     an OHLC field is not a finite number (see `field`)
 * - INVALID_VOLUME    volume is not a finite number >= 0
 * - INCONSISTENT_OHLC high/low do not bound open and close, or high < low
 */
export const REJECT_REASONS = Object.freeze([
  "NOT_OBJECT",
  "INVALID_TIME",
  "INVALID_PRICE",
  "INVALID_VOLUME",
  "INCONSISTENT_OHLC",
]);

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

/**
 * Validates one raw bar and returns a frozen copy holding only OHLCV fields.
 * Each field is read exactly once, so getters cannot change between check and copy.
 *
 * @param {unknown} raw
 * @returns {{ ok: true, bar: Readonly<import("../model/types.js").Bar> } | { ok: false, reason: string, field?: string, time?: number }}
 */
export function validateBar(raw) {
  if (raw === null || typeof raw !== "object") return { ok: false, reason: "NOT_OBJECT" };
  const time = raw.time;
  if (!isFiniteNumber(time) || !Number.isInteger(time)) return { ok: false, reason: "INVALID_TIME", field: "time" };
  const values = {};
  for (const field of PRICE_FIELDS) {
    const value = raw[field];
    if (!isFiniteNumber(value)) return { ok: false, reason: "INVALID_PRICE", field, time };
    values[field] = value;
  }
  const volume = raw.volume;
  if (!isFiniteNumber(volume) || volume < 0) return { ok: false, reason: "INVALID_VOLUME", field: "volume", time };
  const { open, high, low, close } = values;
  if (high < low || high < open || high < close || low > open || low > close) {
    return { ok: false, reason: "INCONSISTENT_OHLC", time };
  }
  return { ok: true, bar: Object.freeze({ time, open, high, low, close, volume }) };
}

/**
 * @param {import("../model/types.js").Bar} a
 * @param {import("../model/types.js").Bar} b
 */
export function sameBar(a, b) {
  return a.time === b.time && a.open === b.open && a.high === b.high
    && a.low === b.low && a.close === b.close && a.volume === b.volume;
}
