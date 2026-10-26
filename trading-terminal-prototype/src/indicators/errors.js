/**
 * Explicit error type for indicator failures. Callers should branch on `code`
 * instead of parsing messages.
 *
 * Codes:
 * - UNKNOWN_TYPE   indicator type is not registered
 * - INVALID_PARAM  a parameter is missing, unknown, mistyped, or out of range
 * - INVALID_BARS   bars are not an array of finite, strictly ascending bars
 * - INVALID_AS_OF  asOf is present but not a finite epoch-millisecond number
 */
export class IndicatorError extends Error {
  /**
   * @param {"UNKNOWN_TYPE"|"INVALID_PARAM"|"INVALID_BARS"|"INVALID_AS_OF"} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "IndicatorError";
    this.code = code;
    this.details = details;
  }
}
