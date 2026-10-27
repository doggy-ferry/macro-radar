/**
 * Pure, deterministic line-oriented diff for script source versions.
 *
 * `diffScriptSources(before, after)` compares two source strings after
 * normalizing CRLF/CR line endings to LF. Inputs are never mutated; the
 * returned result and every row are frozen.
 *
 * Result shape:
 *   {
 *     identical,              // true when normalized sources are equal
 *     added, removed, unchanged, // full line counts, independent of render caps
 *     beforeLines, afterLines,
 *     approximate,            // true when the changed region was too large for
 *                             // LCS and is reported as remove-all + add-all
 *     truncated,              // true when rows were cut at `maxRows`
 *     clippedLines,           // number of rendered rows whose text was cut
 *     rows: [
 *       { type: "same" | "add" | "remove", text, oldLine, newLine, clipped },
 *       { type: "skip", count, oldLine, newLine } // collapsed unchanged lines
 *     ]
 *   }
 * Line numbers are 1-based; `oldLine` is null for added rows and `newLine` is
 * null for removed rows.
 */

export const DIFF_DEFAULTS = Object.freeze({
  context: 3,
  maxRows: 400,
  maxLineLength: 400,
  maxCells: 1_000_000,
});

function limit(value, fallback, min) {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(min, Math.floor(value)) : fallback;
}

/** Splits normalized source into lines. "" has no lines; a single trailing newline adds no empty line. */
export function splitSourceLines(source) {
  if (typeof source !== "string") throw new TypeError("Script source must be a string.");
  if (!source) return [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Edit script over the middle region using suffix LCS; removals precede additions within a change. */
function lcsOps(a, b, out) {
  const n = a.length, m = b.length, width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j]
        ? table[(i + 1) * width + j + 1] + 1
        : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    }
  }
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push(0); i++; j++; }
    else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) { out.push(-1); i++; }
    else { out.push(1); j++; }
  }
  while (i < n) { out.push(-1); i++; }
  while (j < m) { out.push(1); j++; }
}

/** Returns ops (0 same, -1 remove, 1 add) for the full inputs plus an `approximate` flag. */
function editOps(a, b, maxCells) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const ops = new Array(start).fill(0);
  const midA = a.slice(start, endA), midB = b.slice(start, endB);
  let approximate = false;
  if ((midA.length + 1) * (midB.length + 1) <= maxCells) lcsOps(midA, midB, ops);
  else {
    approximate = true;
    for (let k = 0; k < midA.length; k++) ops.push(-1);
    for (let k = 0; k < midB.length; k++) ops.push(1);
  }
  for (let k = endA; k < a.length; k++) ops.push(0);
  return { ops, approximate };
}

export function diffScriptSources(before, after, options = {}) {
  const a = splitSourceLines(before), b = splitSourceLines(after);
  const context = limit(options.context, DIFF_DEFAULTS.context, 0);
  const maxRows = limit(options.maxRows, DIFF_DEFAULTS.maxRows, 1);
  const maxLineLength = limit(options.maxLineLength, DIFF_DEFAULTS.maxLineLength, 1);
  const maxCells = limit(options.maxCells, DIFF_DEFAULTS.maxCells, 1);
  const { ops, approximate } = editOps(a, b, maxCells);

  let added = 0, removed = 0, unchanged = 0;
  for (const op of ops) { if (op === 1) added++; else if (op === -1) removed++; else unchanged++; }

  // Keep unchanged lines only within `context` of a change; collapse the rest.
  const keep = new Uint8Array(ops.length);
  let lastChange = -Infinity;
  for (let k = 0; k < ops.length; k++) { if (ops[k] !== 0) lastChange = k; if (k - lastChange <= context) keep[k] = 1; }
  lastChange = Infinity;
  for (let k = ops.length - 1; k >= 0; k--) { if (ops[k] !== 0) lastChange = k; if (lastChange - k <= context) keep[k] = 1; }

  const rows = [];
  let truncated = false, clippedLines = 0, oldLine = 1, newLine = 1, skip = null;
  // Returns false when the row cap is reached; skip markers count toward the cap.
  const flushSkip = () => {
    if (!skip) return true;
    if (rows.length >= maxRows) return false;
    rows.push(Object.freeze(skip)); skip = null;
    return true;
  };
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k];
    if (op === 0 && !keep[k]) {
      if (!skip) skip = { type: "skip", count: 0, oldLine, newLine };
      skip.count++; oldLine++; newLine++;
      continue;
    }
    if (!flushSkip() || rows.length >= maxRows) { truncated = true; break; }
    const raw = op === 1 ? b[newLine - 1] : a[oldLine - 1];
    const clipped = raw.length > maxLineLength;
    if (clipped) clippedLines++;
    rows.push(Object.freeze({
      type: op === 1 ? "add" : op === -1 ? "remove" : "same",
      text: clipped ? raw.slice(0, maxLineLength) : raw,
      oldLine: op === 1 ? null : oldLine,
      newLine: op === -1 ? null : newLine,
      clipped,
    }));
    if (op !== 1) oldLine++;
    if (op !== -1) newLine++;
  }
  if (!truncated && !flushSkip()) truncated = true;

  return Object.freeze({
    identical: added === 0 && removed === 0,
    added, removed, unchanged,
    beforeLines: a.length, afterLines: b.length,
    approximate, truncated, clippedLines,
    rows: Object.freeze(rows),
  });
}
