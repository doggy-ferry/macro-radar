/**
 * Northstar instance-based indicator template domain (schema version 2).
 *
 * 保存有序指标实例快照的纯领域逻辑。模块无 DOM、window、存储、时钟、随机数、网络或
 * 控制台访问；时间戳与实例 id 由调用方提供。v1 模板（indicator-templates.js）保持不变，
 * 通过显式 migrate API 升级。
 *
 * Library v2:  { version: 2, templates: Template[] }
 * Template:    { id, name, createdAt, updatedAt, indicators: [{ definitionId, name, settings }] }
 *
 * 规则：
 * - 快照按顺序保存，同一 definitionId 可重复；模板从不保存运行中的实例 id。
 * - settings 的校验、深冻结、规范排序与顶层图表上下文字段剔除（symbol、timeframe、bars、
 *   drawings、alerts、viewport 等）复用 v1 模板的同一套规则；字段名未知则拒绝。
 * - applyInstanceTemplate 每次调用都通过调用方的 createInstanceId(snapshot, index) 为每个
 *   可用快照生成新 id，结果由 createIndicatorInstance 构造，因此与模板及其他结果
 *   完全无共享引用，且一定是合法的实例。index 是快照在模板中的位置（含被跳过的）。
 * - 迁移 v1 只读取数据：不生成 id，缺失的 name 取 definitionId（超长时截断到名称上限）。
 * - 错误使用 IndicatorTemplateError 显式抛出，错误码沿用 INDICATOR_TEMPLATE_ERRORS。
 */

import { createIndicatorInstance } from "./indicator-instances.js";
import {
  INDICATOR_TEMPLATE_ERRORS, INDICATOR_TEMPLATE_LIMITS, INDICATOR_TEMPLATE_WARNINGS, IndicatorTemplateError,
  normalizeIndicatorTemplate, normalizeIndicatorTemplateLibrary,
} from "./indicator-templates.js";

export const INDICATOR_INSTANCE_TEMPLATE_VERSION = 2;

const E = INDICATOR_TEMPLATE_ERRORS;
const L = INDICATOR_TEMPLATE_LIMITS;
const LIBRARY_FIELDS = ["version", "templates"];
const TEMPLATE_FIELDS = ["id", "name", "createdAt", "updatedAt", "indicators"];
const SNAPSHOT_FIELDS = ["definitionId", "name", "settings"];
const CAPTURE_FIELDS = ["id", "name", "now", "snapshots"];
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CONTROL_CHARS = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

const fail = (code, message, details) => { throw new IndicatorTemplateError(code, message, details); };

function guarded(fn, code, message) {
  try { return fn(); } catch (error) {
    let own = false;
    try { own = error instanceof IndicatorTemplateError; } catch {}
    if (own) throw error;
    throw new IndicatorTemplateError(code, message);
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 读取全部自有数据属性到 null 原型对象；不调用访问器。 */
function readFields(value, code, label) {
  if (!isPlainObject(value)) fail(code, `${label}必须是普通对象`, { field: label });
  const fields = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") fail(code, `${label}不能包含 symbol 键`, { field: "<symbol>" });
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, "value") || !descriptor.enumerable) fail(code, `${label}字段必须是可枚举数据属性`, { field: key });
    fields[key] = descriptor.value;
  }
  return fields;
}

function rejectUnknownFields(fields, allowed, code, label) {
  for (const key of Object.keys(fields)) if (!allowed.includes(key)) fail(code, `${label}包含未知字段 ${key}`, { field: key });
}

/** 读取无空洞、无额外属性的普通数组；超过上限时在读取元素前拒绝。 */
function readArray(value, label, code, limit, limitCode) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fail(code, `${label}必须是数组`, { field: label });
  const { length } = value;
  if (length > limit) fail(limitCode, `${label}数量超过上限 ${limit}`, { field: label });
  if (Reflect.ownKeys(value).length !== length + 1) fail(code, `${label}不能包含空洞或额外属性`, { field: label });
  const items = new Array(length);
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, "value") || !descriptor.enumerable) fail(code, `${label}元素必须是可枚举数据属性`, { field: label, index });
    items[index] = descriptor.value;
  }
  return items;
}

/** 所有访问器都已被拒绝后调用：Proxy 不可结构化克隆，这里不会执行 getter。 */
function rejectProxies(value, code, label) {
  try { structuredClone(value); } catch { fail(code, `${label}包含 Proxy 或不可克隆的值`, { field: label }); }
}

function checkChars(value, code, details) {
  if (CONTROL_CHARS.test(value)) fail(code, "文本不能包含控制字符", details);
  if (LONE_SURROGATE.test(value)) fail(code, "文本不能包含孤立代理项", details);
}

function checkId(value, field, code) {
  if (typeof value !== "string" || !value) fail(code, `${field} 必须是非空字符串`, { field });
  if (value !== value.trim()) fail(code, `${field} 首尾不能有空白`, { field });
  if (value.length > L.idLength) fail(code, `${field} 不能超过 ${L.idLength} 个字符`, { field });
  checkChars(value, code, { field });
  if (UNSAFE_KEYS.has(value)) fail(code, `${field} 不能使用保留名称`, { field });
  return value;
}

function checkName(value, code) {
  if (typeof value !== "string") fail(code, "name 必须是字符串", { field: "name" });
  const name = value.trim();
  if (!name) fail(code, "name 不能为空", { field: "name" });
  if (name.length > L.nameLength) fail(code, `name 不能超过 ${L.nameLength} 个字符`, { field: "name" });
  checkChars(name, code, { field: "name" });
  return name;
}

function checkTimestamp(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) fail(E.INVALID_TIMESTAMP, `${field} 必须是非负安全整数毫秒时间戳`, { field });
  return value;
}

/**
 * 借用 v1 的 settings 校验：把快照放进一个单指标 v1 模板，得到深冻结、键已排序、
 * 顶层图表上下文已剔除的副本。v1 会探测 Proxy，且只读描述符。
 */
function copySettings(definitionId, settings) {
  const wrapper = { id: "t", name: "t", createdAt: 0, updatedAt: 0, indicators: [{ definitionId, settings }] };
  return normalizeIndicatorTemplate(wrapper).indicators[0].settings;
}

function buildSnapshot(value, code, label) {
  const raw = readFields(value, code, label);
  rejectUnknownFields(raw, SNAPSHOT_FIELDS, code, label);
  const definitionId = checkId(raw.definitionId, "definitionId", code);
  const name = checkName(raw.name, code);
  return Object.freeze({ definitionId, name, settings: copySettings(definitionId, raw.settings) });
}

/** budget 是跨整个库共享的剩余序列化字符数。 */
function buildSnapshots(value, code, budget) {
  const items = readArray(value, "indicators", code, L.indicators, E.CAPACITY_EXCEEDED);
  if (items.length === 0) fail(E.EMPTY_TEMPLATE, "模板至少需要一个指标", { field: "indicators" });
  return Object.freeze(items.map((item, index) => {
    const snapshot = buildSnapshot(item, code, `第 ${index + 1} 个指标`);
    budget.remaining -= serializeSnapshot(snapshot).length;
    if (budget.remaining < 0) fail(E.PAYLOAD_TOO_LARGE, `模板库序列化后超过 ${L.serializedChars} 个字符`, { field: "indicators" });
    return snapshot;
  }));
}

function buildTemplate(value, budget, label) {
  const raw = readFields(value, E.INVALID_TEMPLATE, label);
  rejectUnknownFields(raw, TEMPLATE_FIELDS, E.INVALID_TEMPLATE, label);
  const id = checkId(raw.id, "id", E.INVALID_TEMPLATE);
  const name = checkName(raw.name, E.INVALID_TEMPLATE);
  const createdAt = checkTimestamp(raw.createdAt, "createdAt");
  const updatedAt = checkTimestamp(raw.updatedAt, "updatedAt");
  if (updatedAt < createdAt) fail(E.INVALID_TIMESTAMP, "updatedAt 不能早于 createdAt", { field: "updatedAt", id });
  return Object.freeze({ id, name, createdAt, updatedAt, indicators: buildSnapshots(raw.indicators, E.INVALID_TEMPLATE, budget) });
}

function serializeValue(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => serializeValue(item)).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${serializeValue(value[key])}`).join(",")}}`;
}

function serializeSnapshot(item) {
  return `{"definitionId":${JSON.stringify(item.definitionId)},"name":${JSON.stringify(item.name)},"settings":${serializeValue(item.settings)}}`;
}

function serializeLibrary(library) {
  const templates = library.templates.map((template) =>
    `{"id":${JSON.stringify(template.id)},"name":${JSON.stringify(template.name)},"createdAt":${template.createdAt},"updatedAt":${template.updatedAt},"indicators":[${template.indicators.map(serializeSnapshot).join(",")}]}`);
  return `{"version":${library.version},"templates":[${templates.join(",")}]}`;
}

function buildLibrary(templates) {
  const library = Object.freeze({ version: INDICATOR_INSTANCE_TEMPLATE_VERSION, templates: Object.freeze(templates) });
  if (serializeLibrary(library).length > L.serializedChars) fail(E.PAYLOAD_TOO_LARGE, `模板库序列化后超过 ${L.serializedChars} 个字符`, { field: "templates" });
  return library;
}

const createBudget = () => ({ remaining: L.serializedChars });

function buildTemplates(items) {
  const budget = createBudget();
  const seen = new Set();
  return items.map((item, index) => {
    const template = buildTemplate(item, budget, `第 ${index + 1} 个模板`);
    if (seen.has(template.id)) fail(E.DUPLICATE_ID, `模板 id“${template.id}”重复`, { field: "id", index, id: template.id });
    seen.add(template.id);
    return template;
  });
}

/** 严格校验并返回深冻结的规范 v2 模板库。v1 库抛出 UNSUPPORTED_VERSION，需先迁移。 */
export function normalizeInstanceTemplateLibrary(value) {
  return guarded(() => {
    const raw = readFields(value, E.INVALID_LIBRARY, "library ");
    if (raw.version !== INDICATOR_INSTANCE_TEMPLATE_VERSION) {
      if (Number.isSafeInteger(raw.version)) fail(E.UNSUPPORTED_VERSION, `不支持的模板库版本 ${raw.version}`, { field: "version" });
      fail(E.INVALID_LIBRARY, "library.version 必须是整数 2", { field: "version" });
    }
    rejectUnknownFields(raw, LIBRARY_FIELDS, E.INVALID_LIBRARY, "library ");
    const items = readArray(raw.templates, "templates", E.INVALID_LIBRARY, L.templates, E.CAPACITY_EXCEEDED);
    const templates = buildTemplates(items);
    rejectProxies(value, E.INVALID_LIBRARY, "library ");
    return buildLibrary(templates);
  }, E.INVALID_LIBRARY, "library 无法读取");
}

/** 严格校验单个 v2 模板。 */
export function normalizeInstanceTemplate(value) {
  return guarded(() => {
    const template = buildTemplate(value, createBudget(), "模板");
    rejectProxies(value, E.INVALID_TEMPLATE, "模板");
    return template;
  }, E.INVALID_TEMPLATE, "模板无法读取");
}

/** 由模板数组创建 v2 模板库；默认空库。 */
export function createInstanceTemplateLibrary(templates = []) {
  return normalizeInstanceTemplateLibrary({ version: INDICATOR_INSTANCE_TEMPLATE_VERSION, templates });
}

/**
 * 捕获有序快照 [{ definitionId, name, settings }]。允许重复 definitionId。
 * 快照里不得携带实例 id（未知字段拒绝）。
 */
export function captureInstanceSnapshots(snapshots) {
  return guarded(() => {
    const result = buildSnapshots(snapshots, E.INVALID_ARGUMENT, createBudget());
    rejectProxies(snapshots, E.INVALID_ARGUMENT, "snapshots ");
    return result;
  }, E.INVALID_ARGUMENT, "快照参数无法读取");
}

/** 捕获新 v2 模板；createdAt 与 updatedAt 都取 now。 */
export function captureInstanceTemplate(input) {
  return guarded(() => {
    const raw = readFields(input, E.INVALID_ARGUMENT, "input ");
    rejectUnknownFields(raw, CAPTURE_FIELDS, E.INVALID_ARGUMENT, "input ");
    const id = checkId(raw.id, "id", E.INVALID_ARGUMENT);
    const name = checkName(raw.name, E.INVALID_ARGUMENT);
    const now = checkTimestamp(raw.now, "now");
    return Object.freeze({ id, name, createdAt: now, updatedAt: now, indicators: captureInstanceSnapshots(raw.snapshots) });
  }, E.INVALID_ARGUMENT, "模板参数无法读取");
}

function migratedName(definitionId) {
  let name = definitionId.slice(0, L.nameLength);
  if (/[\ud800-\udbff]$/.test(name)) name = name.slice(0, -1);
  return name.trim();
}

function upgradeTemplate(v1) {
  return {
    id: v1.id, name: v1.name, createdAt: v1.createdAt, updatedAt: v1.updatedAt,
    indicators: v1.indicators.map((item) => ({ definitionId: item.definitionId, name: migratedName(item.definitionId), settings: item.settings })),
  };
}

/** 把单个 v1 模板升级为 v2 模板；不生成任何实例 id。 */
export function migrateIndicatorTemplateV1(template) {
  return guarded(() => normalizeInstanceTemplate(upgradeTemplate(normalizeIndicatorTemplate(template))), E.INVALID_TEMPLATE, "v1 模板无法读取");
}

/** 把 v1 模板库升级为 v2 模板库；模板 id、名称、时间戳与顺序保持不变。 */
export function migrateIndicatorTemplateLibraryV1(library) {
  return guarded(() => normalizeInstanceTemplateLibrary({
    version: INDICATOR_INSTANCE_TEMPLATE_VERSION,
    templates: normalizeIndicatorTemplateLibrary(library).templates.map(upgradeTemplate),
  }), E.INVALID_LIBRARY, "v1 模板库无法读取");
}

/**
 * 把 v2 模板应用到当前可用定义上。
 * @param {unknown} template
 * @param {readonly string[]} availableDefinitions
 * @param {(snapshot: Readonly<{ definitionId: string, name: string, settings: object }>, index: number) => string} createInstanceId
 *   纯确定性的 id 分配器；每个可用快照调用一次，index 为快照在模板中的位置。
 * @returns {Readonly<{ templateId: string, instances: readonly object[], warnings: readonly object[] }>}
 */
export function applyInstanceTemplate(template, availableDefinitions, createInstanceId) {
  return guarded(() => {
    const snapshot = normalizeInstanceTemplate(template);
    if (typeof createInstanceId !== "function") fail(E.INVALID_ARGUMENT, "createInstanceId 必须是函数", { field: "createInstanceId" });
    const ids = readArray(availableDefinitions, "availableDefinitions", E.INVALID_ARGUMENT, L.availableDefinitions, E.CAPACITY_EXCEEDED);
    const available = new Set(ids.map((id) => checkId(id, "availableDefinitions", E.INVALID_ARGUMENT)));
    rejectProxies(availableDefinitions, E.INVALID_ARGUMENT, "availableDefinitions ");
    const instances = [];
    const warnings = [];
    const usedIds = new Set();
    snapshot.indicators.forEach((item, index) => {
      if (!available.has(item.definitionId)) {
        warnings.push(Object.freeze({
          code: INDICATOR_TEMPLATE_WARNINGS.DEFINITION_UNAVAILABLE,
          definitionId: item.definitionId,
          index,
          message: `指标“${item.definitionId}”当前不可用，已跳过`,
        }));
        return;
      }
      const id = createInstanceId(item, index);
      let instance;
      try { instance = createIndicatorInstance({ id, definitionId: item.definitionId, name: item.name, settings: item.settings }); } catch {
        fail(E.INVALID_ARGUMENT, "createInstanceId 返回了不合法的实例 id", { field: "createInstanceId", index });
      }
      if (usedIds.has(instance.id)) fail(E.DUPLICATE_ID, `实例 id“${instance.id}”重复`, { field: "createInstanceId", index, id: instance.id });
      usedIds.add(instance.id);
      instances.push(instance);
    });
    return Object.freeze({ templateId: snapshot.id, instances: Object.freeze(instances), warnings: Object.freeze(warnings) });
  }, E.INVALID_ARGUMENT, "应用参数无法读取");
}

/** 规范序列化：同一内容总是产生相同字节，与输入的键顺序无关。 */
export function serializeInstanceTemplateLibrary(library) {
  return serializeLibrary(normalizeInstanceTemplateLibrary(library));
}

for (const fn of [
  normalizeInstanceTemplateLibrary, normalizeInstanceTemplate, createInstanceTemplateLibrary, captureInstanceSnapshots,
  captureInstanceTemplate, migrateIndicatorTemplateV1, migrateIndicatorTemplateLibraryV1, applyInstanceTemplate,
  serializeInstanceTemplateLibrary,
]) Object.freeze(fn);
