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
