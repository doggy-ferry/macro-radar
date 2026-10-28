/**
 * Pure, dependency-free editor helpers for Northstar Script completion and
 * call-parameter hints. Offsets are UTF-16 string indices usable with
 * `HTMLTextAreaElement.setSelectionRange`. Inputs are never mutated and all
 * returned objects are frozen.
 *
 * Lexical rules mirror the runtime in app.js: statements are single lines
 * (LF or CRLF), identifiers are ASCII `[A-Za-z][A-Za-z0-9_]*` (plus the
 * `input.bool` / `input.color` dotted forms), `//` starts a comment anywhere
 * on the line, and strings use matching single or double quotes. Inside a
 * string a backslash escapes the next character so `\"` does not end it.
 */
import { COMPLETION_KINDS, SCRIPT_ALERT_CONFIRMATIONS, SCRIPT_ALERT_FREQUENCIES, SCRIPT_BOOLEANS, SCRIPT_COMPLETION_CATALOG, SCRIPT_FUNCTIONS, SCRIPT_INPUTS, SCRIPT_PLOT_STYLES, SCRIPT_SERIES, SCRIPT_STATEMENTS, findCallableEntry } from "./catalog.js";

export const MAX_IDENTIFIER_LENGTH = 64;
/** Lines longer than this before the caret are not analysed (keeps per-keystroke work bounded). */
export const MAX_SCAN_LINE_LENGTH = 4000;
export const DEFAULT_COMPLETION_LIMIT = 8;
export const MAX_COMPLETION_LIMIT = 50;
export const MAX_SCRIPT_VARIABLES = 200;

const IDENTIFIER_TOKEN = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]*)?$/;
const CALL_NAME = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)?$/;
const UNICODE_WORD = /^[\p{L}\p{N}\p{M}_]$/u;
const ASSIGNMENT_HEAD = /^\s*[A-Za-z][A-Za-z0-9_]*\s*=\s*$/;
const NAMED_ARGUMENT = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/;
const VARIABLE_LINE = /^\s*([A-Za-z][A-Za-z0-9_]*)\s*=(?!=)\s*(\S.*)$/;

const KIND_ORDER = Object.freeze({
  statement: [COMPLETION_KINDS.statement],
  assignment: [COMPLETION_KINDS.input, COMPLETION_KINDS.variable, COMPLETION_KINDS.series, COMPLETION_KINDS.function, COMPLETION_KINDS.boolean],
  expression: [COMPLETION_KINDS.parameter, COMPLETION_KINDS.variable, COMPLETION_KINDS.series, COMPLETION_KINDS.function, COMPLETION_KINDS.boolean],
  style: [COMPLETION_KINDS.style],
  frequency: [COMPLETION_KINDS.frequency],
  confirmation: [COMPLETION_KINDS.confirmation],
});

const isAsciiWord = (code) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
const isBlank = (text) => text.trim() === "";
const validCaret = (source, caret) => typeof source === "string" && Number.isSafeInteger(caret) && caret >= 0 && caret <= source.length;

/** The full code point ending at `index` (handles surrogate pairs), or "" at the start. */
function codePointBefore(source, index) {
  if (index <= 0) return "";
  const low = source.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = source.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) return source.slice(index - 2, index);
  }
  return source[index - 1];
}

/**
 * Identifier being typed at the caret: `{ prefix, start, end, word }`, where
 * `prefix` is the text from the identifier start to the caret and
 * `[start, end)` covers the whole identifier (including word characters right
 * of the caret) so accepting a completion replaces it. Null when the caret is
 * not right after an ASCII identifier, the identifier is glued to non-ASCII
 * letters/digits, starts with a digit, or exceeds MAX_IDENTIFIER_LENGTH.
 */
export function getIdentifierAtCaret(source, caret) {
  if (!validCaret(source, caret)) return null;
  let start = caret;
  while (start > 0 && caret - start <= MAX_IDENTIFIER_LENGTH) {
    const code = source.charCodeAt(start - 1);
    if (isAsciiWord(code) || code === 46) start--; else break;
  }
  if (start === caret || caret - start > MAX_IDENTIFIER_LENGTH) return null;
  const prefix = source.slice(start, caret);
  if (!IDENTIFIER_TOKEN.test(prefix) || UNICODE_WORD.test(codePointBefore(source, start))) return null;
  let end = caret;
  while (end < source.length && end - start < MAX_IDENTIFIER_LENGTH && isAsciiWord(source.charCodeAt(end))) end++;
  return Object.freeze({ prefix, start, end, word: source.slice(start, end) });
}

/** Call name immediately before `text[parenIndex]` (whitespace allowed), with its offset; null for grouping parentheses. */
function callNameBefore(text, parenIndex) {
  let end = parenIndex;
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  let start = end;
  while (start > 0 && end - start <= MAX_IDENTIFIER_LENGTH) {
    const code = text.charCodeAt(start - 1);
    if (isAsciiWord(code) || code === 46) start--; else break;
  }
  const name = text.slice(start, end);
  if (!CALL_NAME.test(name) || UNICODE_WORD.test(codePointBefore(text, start))) return null;
  return { name, start };
}

/**
 * Forward scan of the caret's line up to the caret. Tracks quotes, the first
 * `//` comment and a stack of open parentheses with their argument index.
 * Unbalanced `)` are ignored. Null when the line prefix is too long.
 */
function scanLine(source, caret) {
  const lineStart = caret === 0 ? 0 : source.lastIndexOf("\n", caret - 1) + 1;
  if (caret - lineStart > MAX_SCAN_LINE_LENGTH) return null;
  const text = source.slice(lineStart, caret);
  // The runtime strips `//.*$` before parsing, even inside quotes; mirror it.
  if (text.includes("//")) return { lineStart, text, inComment: true, inString: false, frames: [] };
  const frames = [];
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "(") { const callee = callNameBefore(text, i); frames.push({ name: callee?.name ?? null, nameStart: callee ? lineStart + callee.start : -1, openIndex: lineStart + i, argumentIndex: 0, argumentStart: i + 1 }); }
    else if (char === ")") frames.pop();
    else if (char === "," && frames.length) { const top = frames[frames.length - 1]; top.argumentIndex++; top.argumentStart = i + 1; }
  }
  return { lineStart, text, inComment: false, inString: quote !== null, frames };
}

function activeCallFromScan(scan) {
  for (let index = scan.frames.length - 1; index >= 0; index--) {
    const frame = scan.frames[index];
    if (!frame.name) continue;
    const argumentText = scan.text.slice(frame.argumentStart);
    const named = argumentText.match(NAMED_ARGUMENT);
    return Object.freeze({
      name: frame.name, nameStart: frame.nameStart, openIndex: frame.openIndex,
      argumentIndex: frame.argumentIndex, argumentName: named ? named[1] : null,
      argumentStart: scan.lineStart + frame.argumentStart, inString: scan.inString,
    });
  }
  return null;
}

/**
 * Innermost named call enclosing the caret on its line:
 * `{ name, nameStart, openIndex, argumentIndex, argumentName, argumentStart, inString }`.
 * `argumentIndex` is zero-based; `argumentName` is set for `name=value`
 * arguments. Parentheses and commas inside strings are ignored; grouping
 * parentheses are skipped in favour of the enclosing call. Null when there is
 * no call, the caret is in a comment, or the input is invalid.
 */
export function findActiveCall(source, caret) {
  if (!validCaret(source, caret)) return null;
  const scan = scanLine(source, caret);
  if (!scan || scan.inComment) return null;
  return activeCallFromScan(scan);
}

/**
 * Variables assigned on lines before `beforeIndex` (the runtime only sees
 * earlier assignments). Built-in labels are not repeated. Bounded by
 * MAX_SCRIPT_VARIABLES; first definition wins.
 */
export function collectScriptVariables(source, beforeIndex = typeof source === "string" ? source.length : 0) {
  if (typeof source !== "string") return [];
  const limit = Math.max(0, Math.min(source.length, Number.isSafeInteger(beforeIndex) ? beforeIndex : source.length));
  const builtins = new Set(SCRIPT_COMPLETION_CATALOG.map((entry) => entry.label));
  const seen = new Set(), variables = [];
  for (let start = 0, line = 1; start < limit && variables.length < MAX_SCRIPT_VARIABLES; line++) {
    const newline = source.indexOf("\n", start);
    let end = Math.min(limit, newline === -1 ? source.length : newline);
    if (end > start && source[end - 1] === "\r") end--;
    const text = source.slice(start, Math.min(end, start + MAX_SCAN_LINE_LENGTH)).replace(/\/\/.*$/, "");
    const match = text.match(VARIABLE_LINE);
    if (match && !seen.has(match[1]) && !builtins.has(match[1])) {
      seen.add(match[1]);
      const isInput = /^input(?:\.(?:bool|color))?\s*\(/i.test(match[2]);
      variables.push(Object.freeze({ label: match[1], kind: COMPLETION_KINDS.variable, insertText: match[1], caret: match[1].length, signature: match[1], doc: `第 ${line} 行定义的${isInput ? "参数输入" : "变量"}`, parameters: Object.freeze([]), callable: false, line }));
    }
    if (newline === -1) break;
    start = newline + 1;
  }
  return variables;
}

function clampLimit(limit) {
  if (typeof limit !== "number" || Number.isNaN(limit)) return DEFAULT_COMPLETION_LIMIT;
  return Math.max(1, Math.min(MAX_COMPLETION_LIMIT, Math.floor(limit)));
}

/**
 * Case-insensitive ranking: exact label, then prefix, then (for prefixes of
 * two or more characters) substring matches, word-boundary ones first. Ties
 * break on case-sensitive prefix, `kindOrder`, label length, label code
 * units, then input order — fully deterministic. Returns at most `limit`
 * entries (clamped to [1, MAX_COMPLETION_LIMIT]).
 */
export function filterCompletions(entries, prefix, options = {}) {
  if (!Array.isArray(entries) || typeof prefix !== "string") return [];
  const limit = clampLimit(options.limit), kindOrder = Array.isArray(options.kindOrder) ? options.kindOrder : [], needle = prefix.toLowerCase();
  const ranked = [];
  entries.forEach((entry, order) => {
    if (!entry || typeof entry.label !== "string" || !entry.label) return;
    const label = entry.label.toLowerCase();
    let tier;
    if (!needle || label === needle) tier = needle ? 0 : 1;
    else if (label.startsWith(needle)) tier = 1;
    else if (needle.length >= 2) {
      const at = label.indexOf(needle);
      if (at === -1) return;
      tier = label[at - 1] === "." || label[at - 1] === "_" ? 2 : 3;
    } else return;
    const kindIndex = kindOrder.indexOf(entry.kind);
    ranked.push({ entry, tier, exactCase: entry.label.startsWith(prefix) ? 0 : 1, kind: kindIndex === -1 ? kindOrder.length : kindIndex, order });
  });
  ranked.sort((a, b) => a.tier - b.tier || a.exactCase - b.exactCase || a.kind - b.kind || a.entry.label.length - b.entry.label.length || (a.entry.label < b.entry.label ? -1 : a.entry.label > b.entry.label ? 1 : 0) || a.order - b.order);
  return ranked.slice(0, limit).map((item) => item.entry);
}

function namedParameterEntries(callEntry) {
  return callEntry.parameters.filter((item) => item.named).map((item) => Object.freeze({
    label: item.name, kind: COMPLETION_KINDS.parameter, insertText: `${item.name}=`, caret: item.name.length + 1,
    signature: `${callEntry.label}(…, ${item.display})`, doc: item.doc, parameters: Object.freeze([]), callable: false,
  }));
}

/**
 * Context-aware completions at the caret:
 * `{ prefix, range: { start, end }, context, items }` or null when there is no
 * usable identifier or the caret is inside a string or comment.
 * - Line start: statements only.
 * - Directly after `name =`: input forms plus expression entries.
 * - plot's 4th argument: plot styles only.
 * - alertcondition's 4th/5th arguments: frequency/confirmation literals only.
 * - Otherwise: variables, series, functions, booleans, and named
 *   parameters of the enclosing call where the runtime reads them.
 */
export function getCompletions(source, caret, options = {}) {
  const identifier = getIdentifierAtCaret(source, caret);
  if (!identifier) return null;
  const scan = scanLine(source, caret);
  if (!scan || scan.inComment || scan.inString) return null;
  const before = source.slice(scan.lineStart, identifier.start);
  let context, candidates;
  if (isBlank(before)) { context = "statement"; candidates = SCRIPT_STATEMENTS; }
  else {
    const call = activeCallFromScan(scan), callEntry = call ? findCallableEntry(call.name) : null;
    const argumentHead = call ? source.slice(call.argumentStart, identifier.start) : "";
    if (callEntry?.label === "plot" && call.argumentIndex === 3 && isBlank(argumentHead)) { context = "style"; candidates = SCRIPT_PLOT_STYLES; }
    else if (callEntry?.label === "alertcondition" && call.argumentIndex === 3 && isBlank(argumentHead)) { context = "frequency"; candidates = SCRIPT_ALERT_FREQUENCIES; }
    else if (callEntry?.label === "alertcondition" && call.argumentIndex === 4 && isBlank(argumentHead)) { context = "confirmation"; candidates = SCRIPT_ALERT_CONFIRMATIONS; }
    else {
      const assignment = ASSIGNMENT_HEAD.test(before);
      context = assignment ? "assignment" : "expression";
      const positional = callEntry ? callEntry.parameters.filter((item) => !item.named).length : 0;
      const named = callEntry && !call.argumentName && call.argumentIndex >= positional && isBlank(argumentHead) ? namedParameterEntries(callEntry) : [];
      candidates = [...(assignment ? SCRIPT_INPUTS : []), ...named, ...collectScriptVariables(source, scan.lineStart), ...SCRIPT_SERIES, ...SCRIPT_FUNCTIONS, ...SCRIPT_BOOLEANS];
    }
  }
  const items = filterCompletions(candidates, identifier.prefix, { limit: options.limit ?? DEFAULT_COMPLETION_LIMIT, kindOrder: KIND_ORDER[context] });
  return Object.freeze({ prefix: identifier.prefix, range: Object.freeze({ start: identifier.start, end: identifier.end }), context, items: Object.freeze(items) });
}

/**
 * Parameter hint for the supported call around the caret:
 * `{ entry, name, argumentIndex, argumentName, activeParameter, note }`.
 * `activeParameter` indexes `entry.parameters` or is -1 with an explanatory
 * `note` (too many arguments, unknown named argument). Null when the call is
 * unknown, in a comment, or placed where the runtime would reject it
 * (statements not at line start, input forms outside `name = input(...)`,
 * functions used as a bare statement).
 */
export function getSignatureHelp(source, caret) {
  const call = findActiveCall(source, caret);
  if (!call) return null;
  const entry = findCallableEntry(call.name);
  if (!entry) return null;
  const lineStart = caret === 0 ? 0 : source.lastIndexOf("\n", caret - 1) + 1, before = source.slice(lineStart, call.nameStart);
  if (entry.kind === COMPLETION_KINDS.statement && !isBlank(before)) return null;
  if (entry.kind === COMPLETION_KINDS.input && !ASSIGNMENT_HEAD.test(before)) return null;
  if (entry.kind === COMPLETION_KINDS.function && isBlank(before)) return null;
  const positional = entry.parameters.filter((item) => !item.named), named = entry.parameters.filter((item) => item.named);
  let activeParameter = -1, note = "";
  if (call.argumentName) {
    activeParameter = entry.parameters.findIndex((item) => item.named && item.name.toLowerCase() === call.argumentName.toLowerCase());
    if (activeParameter === -1) note = named.length ? `未知命名参数 ${call.argumentName}；可用：${named.map((item) => `${item.name}=`).join(" ")}` : `${entry.label} 不接受命名参数`;
  } else if (call.argumentIndex < positional.length) activeParameter = entry.parameters.indexOf(positional[call.argumentIndex]);
  else note = named.length ? `可用命名参数：${named.map((item) => `${item.name}=`).join(" ")}` : `参数过多：${entry.label} 最多 ${positional.length} 个参数`;
  return Object.freeze({ entry, name: call.name, argumentIndex: call.argumentIndex, argumentName: call.argumentName, activeParameter, note });
}

/**
 * Applies a completion to `source` without mutating it. Returns
 * `{ source, selectionStart, selectionEnd, replacement: { start, end, text } }`.
 * When a callable is accepted right before an existing `(` (or a named
 * parameter before an existing `=`), only the name is inserted and the caret
 * lands after that existing character, avoiding `sma()(`.
 */
export function applyCompletion(source, range, entry) {
  if (typeof source !== "string") throw new TypeError("Script source must be a string.");
  if (!range || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end < range.start || range.end > source.length) throw new RangeError("Completion range is outside the source.");
  if (!entry || typeof entry.insertText !== "string" || typeof entry.label !== "string") throw new TypeError("Completion entry must have label and insertText.");
  let text = entry.insertText;
  let caret = Number.isSafeInteger(entry.caret) ? Math.max(0, Math.min(text.length, entry.caret)) : text.length;
  const next = source[range.end];
  if ((entry.callable && next === "(" && text.startsWith(`${entry.label}(`)) || (entry.kind === COMPLETION_KINDS.parameter && next === "=" && text === `${entry.label}=`)) {
    text = entry.label; caret = text.length + 1;
  }
  const result = source.slice(0, range.start) + text + source.slice(range.end);
  const position = range.start + caret;
  return Object.freeze({ source: result, selectionStart: position, selectionEnd: position, replacement: Object.freeze({ start: range.start, end: range.end, text }) });
}
