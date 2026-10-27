/**
 * Pure helpers that map compiler diagnostics onto editor source positions.
 *
 * Line splitting matches the script compiler (`source.split(/\r?\n/)`): LF and
 * CRLF are line breaks, a lone CR is not. A trailing newline therefore yields a
 * final empty line, which is also where a textarea caret can sit. Line numbers
 * are 1-based; character offsets are UTF-16 string indices suitable for
 * `HTMLTextAreaElement.setSelectionRange`. Inputs are never mutated.
 */

const LINE_PREFIX = /^\s*第\s*(\d{1,9})\s*行\s*[：:]/;

/** Leading "第 N 行：" line number of a compiler message, or null when absent or malformed. */
export function parseDiagnosticLine(message) {
  if (typeof message !== "string") return null;
  const match = message.match(LINE_PREFIX);
  if (!match) return null;
  const line = Number(match[1]);
  return Number.isSafeInteger(line) && line >= 1 ? line : null;
}

/** Number of editor lines; an empty source still has one (empty) line. */
export function countSourceLines(source) {
  if (typeof source !== "string") throw new TypeError("Script source must be a string.");
  let count = 1;
  for (let index = source.indexOf("\n"); index !== -1; index = source.indexOf("\n", index + 1)) count++;
  return count;
}

/** Clamps `line` into [1, lineCount]; non-numeric input yields null. Fractions truncate toward the start. */
export function clampLine(line, lineCount) {
  if (typeof line !== "number" || Number.isNaN(line)) return null;
  const max = typeof lineCount === "number" && Number.isFinite(lineCount) ? Math.max(1, Math.floor(lineCount)) : 1;
  if (line === Infinity) return max;
  if (line === -Infinity) return 1;
  return Math.min(max, Math.max(1, Math.floor(line)));
}

/**
 * `{ line, start, end }` for a 1-based line, where `end` excludes the line
 * terminator (including the CR of a CRLF). Returns null for lines outside the
 * source so callers never fake a position.
 */
export function lineRange(source, line) {
  if (typeof source !== "string") throw new TypeError("Script source must be a string.");
  if (!Number.isSafeInteger(line) || line < 1) return null;
  let start = 0;
  for (let current = 1; current < line; current++) {
    const next = source.indexOf("\n", start);
    if (next === -1) return null;
    start = next + 1;
  }
  const newline = source.indexOf("\n", start);
  let end = newline === -1 ? source.length : newline;
  if (end > start && source[end - 1] === "\r" && newline !== -1) end--;
  return Object.freeze({ line, start, end });
}

/** Resolves a compiler message against the source it was produced from; null when it carries no usable line. */
export function locateDiagnostic(source, message) {
  const line = parseDiagnosticLine(message);
  return line === null ? null : lineRange(source, line);
}
