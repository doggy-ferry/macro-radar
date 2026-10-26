/**
 * Explicit error type for data-layer misuse. Callers should branch on `code`
 * instead of parsing messages. Individual invalid bars passed to
 * `BarStore.merge` are reported in its result, not thrown.
 *
 * Codes:
 * - INVALID_OPTION     a constructor or method option is mistyped or out of range
 * - INVALID_BARS       bars is not an array, or is not strictly ascending
 * - INVALID_RANGE      from / to / asOf is present but not a finite number
 * - INVALID_TIMEFRAME  timeframeMs is not a positive safe integer
 * - MISSING_TIMEFRAME  gap detection requested without an explicit timeframeMs
 * - INVALID_KEY_PART   a seriesKey component is empty or mistyped
 */
export class BarStoreError extends Error {
  /**
   * @param {"INVALID_OPTION"|"INVALID_BARS"|"INVALID_RANGE"|"INVALID_TIMEFRAME"|"MISSING_TIMEFRAME"|"INVALID_KEY_PART"} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "BarStoreError";
    this.code = code;
    this.details = details;
  }
}

/**
 * Explicit error type for MarketSeriesRegistry misuse. Stale responses are not
 * errors; they are reported by `applyResponse` with `accepted: false`.
 *
 * Codes:
 * - INVALID_IDENTITY    identity is not an object (key parts throw BarStoreError INVALID_KEY_PART)
 * - TIMEFRAME_MISMATCH  an existing series was requested with a different timeframeMs
 * - UNKNOWN_SERIES      no series is registered for the key
 * - INVALID_MODE        mode is not one of MERGE_MODES
 * - INVALID_PAYLOAD     payload, bars, events, or metadata has the wrong shape
 * - INVALID_TOKEN       the token was not issued by this registry, or its mode differs from the payload
 */
export class MarketSeriesError extends Error {
  /**
   * @param {"INVALID_IDENTITY"|"TIMEFRAME_MISMATCH"|"UNKNOWN_SERIES"|"INVALID_MODE"|"INVALID_PAYLOAD"|"INVALID_TOKEN"} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "MarketSeriesError";
    this.code = code;
    this.details = details;
  }
}
