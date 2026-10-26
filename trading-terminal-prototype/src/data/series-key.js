import { BarStoreError } from "./errors.js";

const PART_NAMES = ["symbol", "timeframe", "session", "adjust", "dataVersion"];

/** Escapes the separator so distinct tuples can never collide. */
const escapePart = (text) => text.replace(/%/g, "%25").replace(/\|/g, "%7C");

function partText(name, value) {
  if (typeof value === "string") {
    if (value.length === 0) throw new BarStoreError("INVALID_KEY_PART", `${name} must not be empty`, { part: name });
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  throw new BarStoreError("INVALID_KEY_PART", `${name} must be a non-empty string or a non-negative integer`, { part: name });
}

/**
 * Stable cache identity `symbol|timeframe|session|adjust|dataVersion`.
 * Components are used verbatim (case-sensitive, untrimmed); `%` and `|` are
 * percent-escaped so the mapping is injective.
 *
 * @param {string} symbol
 * @param {string|number} timeframe
 * @param {string} session
 * @param {string} adjust
 * @param {string|number} dataVersion
 * @returns {string}
 */
export function seriesKey(symbol, timeframe, session, adjust, dataVersion) {
  const values = [symbol, timeframe, session, adjust, dataVersion];
  return values.map((value, index) => escapePart(partText(PART_NAMES[index], value))).join("|");
}
