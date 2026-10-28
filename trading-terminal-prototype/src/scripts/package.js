/**
 * Northstar Script package format (schemaVersion 1).
 *
 * A package is a JSON document carrying the script source plus metadata derived
 * from a successful compilation (title, overlay, input defaults, plot default
 * styles). Metadata is informational: importing loads only `source`, and
 * parsing never executes it.
 *
 * Document layout (key order is fixed so serialization is deterministic):
 *   { format, schemaVersion, exportedAt, source,
 *     metadata: { title, overlay, inputs: [...], plots: [...] } }
 *
 * Classification of imported text (see `parseScriptPackage`):
 * - First non-whitespace character `{` or `[` → treated as JSON. It must be a
 *   valid Northstar package; anything else (malformed JSON, arbitrary JSON,
 *   another format, a future schema) is rejected with a ScriptPackageError and
 *   is never reinterpreted as source text. Script syntax cannot start with
 *   either character, so no legacy script is affected.
 * - Otherwise → legacy plain source, returned verbatim with `legacy: true`.
 *
 * All results are frozen and detached from caller inputs. The module has no
 * dependencies and is safe to run in Node and browsers.
 */

export const SCRIPT_PACKAGE_FORMAT = "northstar.script-package";
export const SCRIPT_PACKAGE_SCHEMA_VERSION = 1;
export const SCRIPT_PACKAGE_EXTENSION = ".nss.json";
export const SCRIPT_PACKAGE_MIME = "application/json";

export const SCRIPT_PACKAGE_LIMITS = Object.freeze({
  maxDocumentBytes: 256 * 1024,
  maxSourceBytes: 192 * 1024,
  maxTitleLength: 40,
  maxInputKeyLength: 64,
  maxInputLabelLength: 80,
  maxPlotTitleLength: 120,
  maxInputs: 32,
  maxPlots: 32,
  maxAbsNumber: 1e12,
  minPlotWidth: 0.5,
  maxPlotWidth: 5,
});

export const SCRIPT_INPUT_TYPES = Object.freeze(["number", "bool", "color"]);
export const SCRIPT_PLOT_STYLES = Object.freeze(["line", "dashed", "stepline", "area", "histogram"]);

export const SCRIPT_PACKAGE_ERRORS = Object.freeze({
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  DOCUMENT_TOO_LARGE: "DOCUMENT_TOO_LARGE",
  SOURCE_TOO_LARGE: "SOURCE_TOO_LARGE",
  MISSING_SOURCE: "MISSING_SOURCE",
  INVALID_JSON: "INVALID_JSON",
  NOT_A_PACKAGE: "NOT_A_PACKAGE",
  UNSUPPORTED_SCHEMA: "UNSUPPORTED_SCHEMA",
  FORBIDDEN_KEY: "FORBIDDEN_KEY",
  UNKNOWN_FIELD: "UNKNOWN_FIELD",
  INVALID_FIELD: "INVALID_FIELD",
  STRING_TOO_LONG: "STRING_TOO_LONG",
  TOO_MANY_INPUTS: "TOO_MANY_INPUTS",
  TOO_MANY_PLOTS: "TOO_MANY_PLOTS",
  NON_FINITE_NUMBER: "NON_FINITE_NUMBER",
  NUMBER_OUT_OF_RANGE: "NUMBER_OUT_OF_RANGE",
  UNSUPPORTED_INPUT_TYPE: "UNSUPPORTED_INPUT_TYPE",
  UNSUPPORTED_PLOT_STYLE: "UNSUPPORTED_PLOT_STYLE",
  DUPLICATE_INPUT_KEY: "DUPLICATE_INPUT_KEY",
  INVALID_TIMESTAMP: "INVALID_TIMESTAMP",
});

export class ScriptPackageError extends Error {
  constructor(code, message, path = "") {
    super(path ? `${path}：${message}` : message);
    this.name = "ScriptPackageError";
    this.code = code;
    this.path = path;
  }
}

const E = SCRIPT_PACKAGE_ERRORS;
const L = SCRIPT_PACKAGE_LIMITS;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const INPUT_KEY = /^[a-z][a-z0-9_]*$/i;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const TOP_LEVEL_KEYS = ["format", "schemaVersion", "exportedAt", "source", "metadata"];
const METADATA_KEYS = ["title", "overlay", "inputs", "plots"];
const NUMBER_INPUT_KEYS = ["key", "label", "type", "defaultValue", "min", "max", "step"];
const SCALAR_INPUT_KEYS = ["key", "label", "type", "defaultValue"];
const PLOT_KEYS = ["index", "title", "color", "width", "style"];

const fail = (code, message, path) => { throw new ScriptPackageError(code, message, path); };

function utf8ByteLength(text) {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length && (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepFreeze(value) {
  if (value && typeof value === "object") { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}

function checkKeys(value, allowed, path) {
  if (!isPlainObject(value)) fail(E.INVALID_FIELD, "必须是对象", path);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) fail(E.FORBIDDEN_KEY, `禁止的字段名“${key}”`, path);
    if (!allowed.includes(key)) fail(E.UNKNOWN_FIELD, `不支持的字段“${key}”`, path);
  }
  for (const key of allowed) if (!Object.hasOwn(value, key)) fail(E.INVALID_FIELD, `缺少字段“${key}”`, path);
}

function checkString(value, maxLength, path, { allowEmpty = false } = {}) {
  if (typeof value !== "string") fail(E.INVALID_FIELD, "必须是字符串", path);
  if (!allowEmpty && !value.trim()) fail(E.INVALID_FIELD, "不能为空", path);
  if (value.length > maxLength) fail(E.STRING_TOO_LONG, `长度不能超过 ${maxLength} 个字符`, path);
  return value;
}

function checkNumber(value, path, min = -L.maxAbsNumber, max = L.maxAbsNumber) {
  if (typeof value !== "number") fail(E.INVALID_FIELD, "必须是数字", path);
  if (!Number.isFinite(value)) fail(E.NON_FINITE_NUMBER, "必须是有限数值", path);
  if (value < min || value > max) fail(E.NUMBER_OUT_OF_RANGE, `超出允许范围 [${min}, ${max}]`, path);
  return value;
}

function checkSource(source, path = "source") {
  if (typeof source !== "string" || !source.trim()) fail(E.MISSING_SOURCE, "缺少脚本源码", path);
  if (utf8ByteLength(source) > L.maxSourceBytes) fail(E.SOURCE_TOO_LARGE, `脚本源码不能超过 ${L.maxSourceBytes / 1024} KB`, path);
  return source;
}

function checkTimestamp(value, path = "exportedAt") {
  if (typeof value !== "string" || !ISO_TIMESTAMP.test(value)) fail(E.INVALID_TIMESTAMP, "必须是 ISO 8601 UTC 时间（YYYY-MM-DDTHH:mm:ss.sssZ）", path);
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) fail(E.INVALID_TIMESTAMP, "不是有效的日期时间", path);
  return value;
}

/** Validates a schema-1 input entry and returns a detached copy with canonical key order. */
function normalizeInput(input, path) {
  if (!isPlainObject(input)) fail(E.INVALID_FIELD, "必须是对象", path);
  if (!SCRIPT_INPUT_TYPES.includes(input.type)) fail(E.UNSUPPORTED_INPUT_TYPE, `不支持的参数类型“${String(input.type)}”`, `${path}.type`);
  checkKeys(input, input.type === "number" ? NUMBER_INPUT_KEYS : SCALAR_INPUT_KEYS, path);
  const key = checkString(input.key, L.maxInputKeyLength, `${path}.key`);
  if (!INPUT_KEY.test(key)) fail(E.INVALID_FIELD, "参数名只能包含字母、数字和下划线，且以字母开头", `${path}.key`);
  const label = checkString(input.label, L.maxInputLabelLength, `${path}.label`, { allowEmpty: true });
  if (input.type === "bool") {
    if (typeof input.defaultValue !== "boolean") fail(E.INVALID_FIELD, "布尔参数默认值必须是 true 或 false", `${path}.defaultValue`);
    return { key, label, type: "bool", defaultValue: input.defaultValue };
  }
  if (input.type === "color") {
    if (typeof input.defaultValue !== "string" || !HEX_COLOR.test(input.defaultValue)) fail(E.INVALID_FIELD, "颜色参数默认值必须是 #RRGGBB", `${path}.defaultValue`);
    return { key, label, type: "color", defaultValue: input.defaultValue };
  }
  return {
    key, label, type: "number",
    defaultValue: checkNumber(input.defaultValue, `${path}.defaultValue`),
    min: checkNumber(input.min, `${path}.min`),
    max: checkNumber(input.max, `${path}.max`),
    step: checkNumber(input.step, `${path}.step`),
  };
}

function normalizePlot(plot, index, path) {
  checkKeys(plot, PLOT_KEYS, path);
  if (plot.index !== index) fail(E.INVALID_FIELD, `序号必须为 ${index}`, `${path}.index`);
  const title = checkString(plot.title, L.maxPlotTitleLength, `${path}.title`, { allowEmpty: true });
  if (typeof plot.color !== "string" || !HEX_COLOR.test(plot.color)) fail(E.INVALID_FIELD, "颜色必须是 #RRGGBB", `${path}.color`);
  const width = checkNumber(plot.width, `${path}.width`, L.minPlotWidth, L.maxPlotWidth);
  if (!SCRIPT_PLOT_STYLES.includes(plot.style)) fail(E.UNSUPPORTED_PLOT_STYLE, `不支持的绘图样式“${String(plot.style)}”`, `${path}.style`);
  return { index, title, color: plot.color, width, style: plot.style };
}

function normalizeMetadata(metadata, path = "metadata") {
  checkKeys(metadata, METADATA_KEYS, path);
  const title = checkString(metadata.title, L.maxTitleLength, `${path}.title`);
  if (typeof metadata.overlay !== "boolean") fail(E.INVALID_FIELD, "必须是布尔值", `${path}.overlay`);
  if (!Array.isArray(metadata.inputs)) fail(E.INVALID_FIELD, "必须是数组", `${path}.inputs`);
  if (metadata.inputs.length > L.maxInputs) fail(E.TOO_MANY_INPUTS, `参数不能超过 ${L.maxInputs} 个`, `${path}.inputs`);
  if (!Array.isArray(metadata.plots)) fail(E.INVALID_FIELD, "必须是数组", `${path}.plots`);
  if (!metadata.plots.length) fail(E.INVALID_FIELD, "至少需要一条绘图", `${path}.plots`);
  if (metadata.plots.length > L.maxPlots) fail(E.TOO_MANY_PLOTS, `绘图不能超过 ${L.maxPlots} 条`, `${path}.plots`);
  const seen = new Set();
  const inputs = metadata.inputs.map((input, index) => {
    const normalized = normalizeInput(input, `${path}.inputs[${index}]`);
    if (seen.has(normalized.key)) fail(E.DUPLICATE_INPUT_KEY, `参数名“${normalized.key}”重复`, `${path}.inputs[${index}].key`);
    seen.add(normalized.key);
    return normalized;
  });
  const plots = metadata.plots.map((plot, index) => normalizePlot(plot, index, `${path}.plots[${index}]`));
  return { title, overlay: metadata.overlay, inputs, plots };
}

function buildPackage(source, exportedAt, metadata) {
  return deepFreeze({ format: SCRIPT_PACKAGE_FORMAT, schemaVersion: SCRIPT_PACKAGE_SCHEMA_VERSION, exportedAt, source, metadata });
}

function toTimestamp(exportedAt) {
  const time = exportedAt instanceof Date ? exportedAt.getTime() : exportedAt;
  if (typeof time !== "number" || !Number.isFinite(time)) fail(E.INVALID_TIMESTAMP, "导出时间必须是有限的毫秒时间戳或 Date", "exportedAt");
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) fail(E.INVALID_TIMESTAMP, "导出时间超出有效范围", "exportedAt");
  return checkTimestamp(date.toISOString());
}

/**
 * Builds a frozen package from source and a successful compile result
 * (`{ meta: { title, overlay, inputs }, plots }`). Only default/style fields are
 * copied — never runtime values or series. Presentational labels longer than the
 * limits are truncated; everything else must already satisfy the schema.
 */
export function createScriptPackage({ source, compiled, exportedAt } = {}) {
  checkSource(source);
  if (!compiled || typeof compiled !== "object" || !compiled.meta || typeof compiled.meta !== "object" || !Array.isArray(compiled.plots)) {
    fail(E.INVALID_ARGUMENT, "缺少有效的编译结果", "compiled");
  }
  const meta = compiled.meta;
  const inputs = Array.isArray(meta.inputs) ? meta.inputs : fail(E.INVALID_FIELD, "必须是数组", "metadata.inputs");
  const draft = {
    title: typeof meta.title === "string" ? meta.title.trim() : meta.title,
    overlay: meta.overlay,
    inputs: inputs.map((input) => {
      const base = { key: input?.key, label: typeof input?.label === "string" ? input.label.slice(0, L.maxInputLabelLength) : input?.label, type: input?.type, defaultValue: input?.defaultValue };
      return input?.type === "number" ? { ...base, min: input.min, max: input.max, step: input.step } : base;
    }),
    plots: compiled.plots.map((plot, index) => ({
      index,
      title: typeof plot?.label === "string" ? plot.label.trim().slice(0, L.maxPlotTitleLength) : "",
      color: plot?.color, width: plot?.width, style: plot?.style ?? "line",
    })),
  };
  const pkg = buildPackage(source, toTimestamp(exportedAt), normalizeMetadata(draft));
  serializeScriptPackage(pkg);
  return pkg;
}

/** Deterministic pretty JSON (2-space indent, trailing LF). Re-validates so hand-built objects cannot bypass limits. */
export function serializeScriptPackage(pkg) {
  checkKeys(pkg, TOP_LEVEL_KEYS, "package");
  if (pkg.format !== SCRIPT_PACKAGE_FORMAT) fail(E.NOT_A_PACKAGE, "不是 Northstar 脚本包", "format");
  if (pkg.schemaVersion !== SCRIPT_PACKAGE_SCHEMA_VERSION) fail(E.UNSUPPORTED_SCHEMA, `仅支持 schemaVersion ${SCRIPT_PACKAGE_SCHEMA_VERSION}`, "schemaVersion");
  const canonical = { format: SCRIPT_PACKAGE_FORMAT, schemaVersion: SCRIPT_PACKAGE_SCHEMA_VERSION, exportedAt: checkTimestamp(pkg.exportedAt), source: checkSource(pkg.source), metadata: normalizeMetadata(pkg.metadata) };
  const text = `${JSON.stringify(canonical, null, 2)}\n`;
  if (utf8ByteLength(text) > L.maxDocumentBytes) fail(E.DOCUMENT_TOO_LARGE, `脚本包不能超过 ${L.maxDocumentBytes / 1024} KB`, "package");
  return text;
}

function rejectForbiddenKeys(key, value) {
  if (FORBIDDEN_KEYS.has(key)) fail(E.FORBIDDEN_KEY, `禁止的字段名“${key}”`, "package");
  return value;
}

/**
 * Parses imported text. Returns a frozen `{ kind: "package", legacy: false, source, package }`
 * or `{ kind: "legacy", legacy: true, source, package: null }`. Throws ScriptPackageError
 * for anything JSON-shaped that is not a valid schema-1 package. Never evaluates source.
 */
export function parseScriptPackage(text) {
  if (typeof text !== "string") fail(E.INVALID_ARGUMENT, "导入内容必须是文本", "document");
  if (utf8ByteLength(text) > L.maxDocumentBytes) fail(E.DOCUMENT_TOO_LARGE, `文件不能超过 ${L.maxDocumentBytes / 1024} KB`, "document");
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const first = body.trimStart()[0];
  if (first !== "{" && first !== "[") return deepFreeze({ kind: "legacy", legacy: true, source: body, package: null });

  let data;
  try { data = JSON.parse(body, rejectForbiddenKeys); }
  catch (error) {
    if (error instanceof ScriptPackageError) throw error;
    fail(E.INVALID_JSON, "JSON 格式错误，无法解析为 Northstar 脚本包（不会当作源码载入）", "document");
  }
  if (!isPlainObject(data) || data.format !== SCRIPT_PACKAGE_FORMAT) {
    fail(E.NOT_A_PACKAGE, "这是 JSON 文档但不是 Northstar 脚本包（不会当作源码载入）", "document");
  }
  if (!Number.isSafeInteger(data.schemaVersion) || data.schemaVersion < 1) fail(E.INVALID_FIELD, "必须是正整数", "schemaVersion");
  if (data.schemaVersion > SCRIPT_PACKAGE_SCHEMA_VERSION) fail(E.UNSUPPORTED_SCHEMA, `脚本包版本 ${data.schemaVersion} 高于当前支持的 ${SCRIPT_PACKAGE_SCHEMA_VERSION}，请升级 Northstar 后再导入`, "schemaVersion");
  const source = checkSource(data.source);
  checkKeys(data, TOP_LEVEL_KEYS, "package");
  const pkg = buildPackage(source, checkTimestamp(data.exportedAt), normalizeMetadata(data.metadata));
  return deepFreeze({ kind: "package", legacy: false, source: pkg.source, package: pkg });
}

/** Safe download filename `<title>.nss.json`; reserved characters become `-`. */
export function scriptPackageFilename(title) {
  const base = String(title ?? "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-").trim().replace(/^\.+/, "").slice(0, L.maxTitleLength);
  return `${base || "northstar-indicator"}${SCRIPT_PACKAGE_EXTENSION}`;
}
