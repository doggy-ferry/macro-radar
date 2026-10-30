/**
 * Northstar indicator template domain (schema version 1).
 *
 * 命名指标模板的纯领域逻辑：捕获、校验、规范化、应用，以及不可变的新增 / 重命名 /
 * 替换快照 / 删除。模块无 DOM、window、存储、时钟、随机数、网络或控制台访问；
 * 时间戳与 id 都由调用方提供。
 *
 * Library v1:  { version: 1, templates: Template[] }
 * Template:    { id, name, createdAt, updatedAt, indicators: [{ definitionId, settings }] }
 *
 * 规则：
 * - settings 保存完整的 JSON 安全设置（visible、pane、subPane、内置参数、脚本输入、
 *   样式以及未来的未知字段）。对象键按 UTF-16 code unit 排序、-0 归一为 0，因此
 *   相同内容总是产生相同字节；数组顺序保持不变。
 * - 模板不保存图表上下文：settings 顶层的 INDICATOR_TEMPLATE_FORBIDDEN_SETTINGS
 *   字段在校验后丢弃。只匹配顶层，脚本输入（如 settings.inputs.symbol）属于用户参数。
 * - 普通对象保持普通对象，null 原型 map 保持 null 原型；JSON 没有原型概念，
 *   经过持久化后两者都读回普通对象，字节保持一致。
 * - 输入必须是普通对象 / 普通数组的自有、可枚举数据属性。访问器、symbol 键、
 *   非普通原型、Proxy、数组空洞或额外属性、循环引用、undefined、bigint、函数、
 *   非有限数、控制字符、孤立代理项与不安全键（__proto__、constructor、prototype）
 *   一律拒绝。校验只读描述符，不调用 getter；确认没有访问器后再用 structuredClone
 *   探测 Proxy（可传入 Proxy 的唯一跨运行时手段）。
 * - library / template / indicator 结构是固定字段，未知字段拒绝；未来字段通过升级
 *   schema 版本引入，不静默丢弃。
 * - 重复的 template id、重复的 definitionId 拒绝，不做静默去重。
 * - 每个操作都会完整校验参数，从不修改参数，返回深冻结、与调用方无共享引用的新值。
 *   错误使用 IndicatorTemplateError 显式抛出。
 */

export const INDICATOR_TEMPLATE_VERSION = 1;

/**
 * 长度单位是 UTF-16 code unit。serializedChars 同时约束校验预算与规范序列化结果，
 * 存储层的上限在此基础上留出封装余量，所以合法模板库总能写入。
 */
export const INDICATOR_TEMPLATE_LIMITS = Object.freeze({
  templates: 50,
  indicators: 64,
  availableDefinitions: 4096,
  idLength: 128,
  nameLength: 80,
  keyLength: 128,
  stringLength: 4096,
  depth: 16,
  serializedChars: 1_000_000,
});

/** 模板绝不捕获的 settings 顶层字段（图表 / 行情 / 对象 / 视口 / DOM 状态）。 */
export const INDICATOR_TEMPLATE_FORBIDDEN_SETTINGS = Object.freeze([
  "symbol", "timeframe", "bars", "quote", "quotes", "drawings", "alerts", "viewport", "dom",
]);

/**
 * Codes:
 * - INVALID_LIBRARY       library 不是合法的 v1 结构
 * - UNSUPPORTED_VERSION   library.version 是整数但不是 1
 * - INVALID_TEMPLATE      模板字段缺失、未知、访问器或取值非法
 * - INVALID_SETTINGS      settings 含不受支持的值、不安全键、循环等
 * - INVALID_ARGUMENT      id、name、activeIds 等独立参数不合法
 * - INVALID_TIMESTAMP     时间戳不是非负安全整数，或 updatedAt < createdAt
 * - EMPTY_TEMPLATE        模板至少需要一个指标
 * - MISSING_SETTINGS      活动指标没有对应的 settings
 * - DUPLICATE_ID          模板 id 已存在
 * - DUPLICATE_DEFINITION  同一快照内 definitionId 重复
 * - NOT_FOUND             指定模板不存在
 * - CAPACITY_EXCEEDED     模板或指标数量超过上限
 * - PAYLOAD_TOO_LARGE     内容超过长度、深度或序列化上限
 */
export const INDICATOR_TEMPLATE_ERRORS = Object.freeze({
  INVALID_LIBRARY: "INVALID_LIBRARY",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  INVALID_TEMPLATE: "INVALID_TEMPLATE",
  INVALID_SETTINGS: "INVALID_SETTINGS",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  INVALID_TIMESTAMP: "INVALID_TIMESTAMP",
  EMPTY_TEMPLATE: "EMPTY_TEMPLATE",
  MISSING_SETTINGS: "MISSING_SETTINGS",
  DUPLICATE_ID: "DUPLICATE_ID",
  DUPLICATE_DEFINITION: "DUPLICATE_DEFINITION",
  NOT_FOUND: "NOT_FOUND",
  CAPACITY_EXCEEDED: "CAPACITY_EXCEEDED",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
});

/** applyIndicatorTemplate 的 warnings[].code；警告只在运行时返回，从不持久化。 */
export const INDICATOR_TEMPLATE_WARNINGS = Object.freeze({
  DEFINITION_UNAVAILABLE: "DEFINITION_UNAVAILABLE",
});

export class IndicatorTemplateError extends Error {
  /**
   * @param {keyof typeof INDICATOR_TEMPLATE_ERRORS} code
   * @param {string} message
   * @param {{ field?: string, index?: number, id?: string, path?: string }} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "IndicatorTemplateError";
    Object.defineProperty(this, "code", { value: code, enumerable: true });
    Object.defineProperty(this, "details", { value: Object.freeze({ ...details }), enumerable: true });
  }
}

const E = INDICATOR_TEMPLATE_ERRORS;
const L = INDICATOR_TEMPLATE_LIMITS;
const LIBRARY_FIELDS = ["version", "templates"];
const TEMPLATE_FIELDS = ["id", "name", "createdAt", "updatedAt", "indicators"];
const INDICATOR_FIELDS = ["definitionId", "settings"];
const FORBIDDEN_SETTINGS = new Set(INDICATOR_TEMPLATE_FORBIDDEN_SETTINGS);
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const cloneProbe = typeof structuredClone === "function" ? structuredClone : null;

const fail = (code, message, details) => { throw new IndicatorTemplateError(code, message, details); };

function isTemplateError(error) {
  try { return error instanceof IndicatorTemplateError; } catch { return false; }
}

/** 把 Proxy 陷阱等抛出的非 IndicatorTemplateError 统一为显式错误，不读取其内容。 */
function guarded(fn, code, message) {
  try { return fn(); } catch (error) {
    if (isTemplateError(error)) throw error;
    throw new IndicatorTemplateError(code, message);
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 一次校验的预算与祖先链；每个 JSON 值至少消耗 1，字符串与键再按长度消耗。 */
const createContext = () => ({ remaining: L.serializedChars, ancestors: new Set() });

function spend(context, amount, path) {
  context.remaining -= amount;
  if (context.remaining < 0) fail(E.PAYLOAD_TOO_LARGE, "模板内容过大", { path });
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
  // 数组的 length 始终是自有数据属性，读取它不会触发访问器。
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
  if (!cloneProbe) return;
  try { cloneProbe(value); } catch { fail(code, `${label}包含 Proxy 或不可克隆的值`, { field: label }); }
}

function checkChars(value, code, details) {
  if (CONTROL_CHARS.test(value)) fail(code, "文本不能包含控制字符", details);
  if (LONE_SURROGATE.test(value)) fail(code, "文本不能包含孤立代理项", details);
}

/** id 是调用方提供的稳定字符串：原样比较，不做修剪，也不能作为不安全键。 */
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

function checkJsonString(value, path, context) {
  spend(context, value.length, path);
  if (value.length > L.stringLength) fail(E.PAYLOAD_TOO_LARGE, `字符串不能超过 ${L.stringLength} 个字符`, { path });
  checkChars(value, E.INVALID_SETTINGS, { path });
  return value;
}

function checkJsonKey(key, path, context) {
  if (typeof key !== "string") fail(E.INVALID_SETTINGS, "不能包含 symbol 键", { path });
  spend(context, key.length + 1, path);
  if (key.length > L.keyLength) fail(E.PAYLOAD_TOO_LARGE, `键不能超过 ${L.keyLength} 个字符`, { path });
  checkChars(key, E.INVALID_SETTINGS, { path });
  if (UNSAFE_KEYS.has(key)) fail(E.INVALID_SETTINGS, `不安全的键 ${key}`, { path });
}

function copyJsonArray(value, path, depth, context) {
  const items = readArray(value, path, E.INVALID_SETTINGS, Math.max(context.remaining, 0), E.PAYLOAD_TOO_LARGE);
  return Object.freeze(items.map((item, index) => copyJson(item, `${path}[${index}]`, depth + 1, context)));
}

function copyJsonObject(value, path, depth, context, omit) {
  if (!isPlainObject(value)) fail(E.INVALID_SETTINGS, "只支持普通对象和普通数组", { path });
  const keys = Reflect.ownKeys(value);
  if (keys.length > context.remaining) fail(E.PAYLOAD_TOO_LARGE, "模板内容过大", { path });
  for (const key of keys) checkJsonKey(key, path, context);
  const copy = Object.getPrototypeOf(value) === null ? Object.create(null) : {};
  for (const key of keys.sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    const childPath = `${path}.${key}`;
    if (!Object.hasOwn(descriptor, "value") || !descriptor.enumerable) fail(E.INVALID_SETTINGS, "字段必须是可枚举数据属性", { path: childPath });
    const child = copyJson(descriptor.value, childPath, depth + 1, context);
    // defineProperty 不经过原型上可能被污染的 setter。
    if (!omit?.has(key)) Object.defineProperty(copy, key, { value: child, enumerable: true, writable: true, configurable: true });
  }
  return Object.freeze(copy);
}

/** 校验 JSON 安全值并返回深冻结的独立副本。 */
function copyJson(value, path, depth, context, omit) {
  spend(context, 1, path);
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return checkJsonString(value, path, context);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(E.INVALID_SETTINGS, "数字必须是有限值", { path });
    return value === 0 ? 0 : value;
  }
  if (typeof value !== "object") fail(E.INVALID_SETTINGS, `不支持的值类型 ${typeof value}`, { path });
  if (depth >= L.depth) fail(E.PAYLOAD_TOO_LARGE, `嵌套不能超过 ${L.depth} 层`, { path });
  if (context.ancestors.has(value)) fail(E.INVALID_SETTINGS, "不能包含循环引用", { path });
  context.ancestors.add(value);
  const copy = Array.isArray(value) ? copyJsonArray(value, path, depth, context) : copyJsonObject(value, path, depth, context, omit);
  context.ancestors.delete(value);
  return copy;
}

function copySettings(value, definitionId, context) {
  const path = `settings[${definitionId}]`;
  if (!isPlainObject(value)) fail(E.INVALID_SETTINGS, "settings 必须是普通对象", { path });
  return copyJson(value, path, 0, context, FORBIDDEN_SETTINGS);
}

/**
 * 未激活的指标不进入模板，也就不受 JSON 取值规则约束；这里只确认其中没有访问器，
 * 使随后的 Proxy 探测不会执行 getter。
 */
function assertNoAccessors(value, seen, context) {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  for (const key of Reflect.ownKeys(value)) {
    spend(context, 1, "settingsById");
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, "value")) fail(E.INVALID_ARGUMENT, "settingsById 不能包含访问器", { field: "settingsById" });
    assertNoAccessors(descriptor.value, seen, context);
  }
}

function buildIndicators(value, context, code) {
  const items = readArray(value, "indicators", code, L.indicators, E.CAPACITY_EXCEEDED);
  if (items.length === 0) fail(E.EMPTY_TEMPLATE, "模板至少需要一个指标", { field: "indicators" });
  const seen = new Set();
  return Object.freeze(items.map((item, index) => {
    const label = `第 ${index + 1} 个指标`;
    const raw = readFields(item, code, label);
    rejectUnknownFields(raw, INDICATOR_FIELDS, code, label);
    const definitionId = checkId(raw.definitionId, "definitionId", code);
    if (seen.has(definitionId)) fail(E.DUPLICATE_DEFINITION, `指标“${definitionId}”重复`, { field: "definitionId", index, id: definitionId });
    seen.add(definitionId);
    return Object.freeze({ definitionId, settings: copySettings(raw.settings, definitionId, context) });
  }));
}

function buildTemplate(value, context, label) {
  const raw = readFields(value, E.INVALID_TEMPLATE, label);
  rejectUnknownFields(raw, TEMPLATE_FIELDS, E.INVALID_TEMPLATE, label);
  const id = checkId(raw.id, "id", E.INVALID_TEMPLATE);
  const name = checkName(raw.name, E.INVALID_TEMPLATE);
  const createdAt = checkTimestamp(raw.createdAt, "createdAt");
  const updatedAt = checkTimestamp(raw.updatedAt, "updatedAt");
  if (updatedAt < createdAt) fail(E.INVALID_TIMESTAMP, "updatedAt 不能早于 createdAt", { field: "updatedAt", id });
  return Object.freeze({ id, name, createdAt, updatedAt, indicators: buildIndicators(raw.indicators, context, E.INVALID_TEMPLATE) });
}

function serializeValue(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => serializeValue(item)).join(",")}]`;
  return `{${Object.keys(value).map((key) => `${JSON.stringify(key)}:${serializeValue(value[key])}`).join(",")}}`;
}

/**
 * 按固定字段顺序拼接规范 JSON；输入必须是本模块的规范值。
 * 只对原始值调用 JSON.stringify，不受原型上 toJSON 污染影响。
 */
function serializeLibrary(library) {
  const templates = library.templates.map((template) => {
    const indicators = template.indicators.map((item) => `{"definitionId":${JSON.stringify(item.definitionId)},"settings":${serializeValue(item.settings)}}`);
    return `{"id":${JSON.stringify(template.id)},"name":${JSON.stringify(template.name)},"createdAt":${template.createdAt},"updatedAt":${template.updatedAt},"indicators":[${indicators.join(",")}]}`;
  });
  return `{"version":${library.version},"templates":[${templates.join(",")}]}`;
}

/** `templates` 必须是本模块新建的规范模板数组。 */
function buildLibrary(templates) {
  const library = Object.freeze({ version: INDICATOR_TEMPLATE_VERSION, templates: Object.freeze(templates) });
  if (serializeLibrary(library).length > L.serializedChars) fail(E.PAYLOAD_TOO_LARGE, `模板库序列化后超过 ${L.serializedChars} 个字符`, { field: "templates" });
  return library;
}

/**
 * 严格校验并返回深冻结的规范模板库。
 * @param {unknown} value
 * @returns {Readonly<{ version: 1, templates: readonly Readonly<object>[] }>}
 */
export function normalizeIndicatorTemplateLibrary(value) {
  return guarded(() => {
    const raw = readFields(value, E.INVALID_LIBRARY, "library ");
    if (raw.version !== INDICATOR_TEMPLATE_VERSION) {
      if (Number.isSafeInteger(raw.version)) fail(E.UNSUPPORTED_VERSION, `不支持的模板库版本 ${raw.version}`, { field: "version" });
      fail(E.INVALID_LIBRARY, "library.version 必须是整数 1", { field: "version" });
    }
    rejectUnknownFields(raw, LIBRARY_FIELDS, E.INVALID_LIBRARY, "library ");
    const items = readArray(raw.templates, "templates", E.INVALID_LIBRARY, L.templates, E.CAPACITY_EXCEEDED);
    const context = createContext();
    const seen = new Set();
    const templates = items.map((item, index) => {
      const template = buildTemplate(item, context, `第 ${index + 1} 个模板`);
      if (seen.has(template.id)) fail(E.DUPLICATE_ID, `模板 id“${template.id}”重复`, { field: "id", index, id: template.id });
      seen.add(template.id);
      return template;
    });
    rejectProxies(value, E.INVALID_LIBRARY, "library ");
    return buildLibrary(templates);
  }, E.INVALID_LIBRARY, "library 无法读取");
}

/** 严格校验单个模板，返回深冻结的规范模板。 */
export function normalizeIndicatorTemplate(value) {
  return guarded(() => {
    const template = buildTemplate(value, createContext(), "模板");
    rejectProxies(value, E.INVALID_TEMPLATE, "模板");
    return template;
  }, E.INVALID_TEMPLATE, "模板无法读取");
}

/** 由模板数组创建模板库；默认空库。 */
export function createIndicatorTemplateLibrary(templates = []) {
  return normalizeIndicatorTemplateLibrary({ version: INDICATOR_TEMPLATE_VERSION, templates });
}

/**
 * 从图表的 activeIds + settingsById 捕获有序快照。
 * 只读取这两个参数；settingsById 中未激活的条目不进入结果。
 * @param {readonly string[]} activeIds
 * @param {Readonly<Record<string, object>>} settingsById
 * @returns {readonly Readonly<{ definitionId: string, settings: object }>[]}
 */
export function captureIndicatorSnapshot(activeIds, settingsById) {
  return guarded(() => {
    const context = createContext();
    const ids = readArray(activeIds, "activeIds", E.INVALID_ARGUMENT, L.indicators, E.CAPACITY_EXCEEDED);
    if (ids.length === 0) fail(E.EMPTY_TEMPLATE, "模板至少需要一个指标", { field: "activeIds" });
    const settings = readFields(settingsById, E.INVALID_ARGUMENT, "settingsById ");
    for (const key of Object.keys(settings)) if (UNSAFE_KEYS.has(key)) fail(E.INVALID_ARGUMENT, `不安全的键 ${key}`, { field: "settingsById" });
    const active = new Set();
    const indicators = ids.map((raw, index) => {
      const definitionId = checkId(raw, "activeIds", E.INVALID_ARGUMENT);
      if (active.has(definitionId)) fail(E.DUPLICATE_DEFINITION, `指标“${definitionId}”重复`, { field: "activeIds", index, id: definitionId });
      active.add(definitionId);
      if (!Object.hasOwn(settings, definitionId)) fail(E.MISSING_SETTINGS, `指标“${definitionId}”缺少设置`, { field: "settingsById", index, id: definitionId });
      return Object.freeze({ definitionId, settings: copySettings(settings[definitionId], definitionId, context) });
    });
    for (const key of Object.keys(settings)) if (!active.has(key)) assertNoAccessors(settings[key], new Set(), context);
    rejectProxies(activeIds, E.INVALID_ARGUMENT, "activeIds ");
    rejectProxies(settingsById, E.INVALID_ARGUMENT, "settingsById ");
    return Object.freeze(indicators);
  }, E.INVALID_ARGUMENT, "快照参数无法读取");
}

/**
 * 捕获新模板。createdAt 与 updatedAt 都取 now。
 * @param {{ id: string, name: string, now: number, activeIds: readonly string[], settingsById: Readonly<Record<string, object>> }} input
 */
export function captureIndicatorTemplate(input) {
  return guarded(() => {
    const raw = readFields(input, E.INVALID_ARGUMENT, "input ");
    rejectUnknownFields(raw, ["id", "name", "now", "activeIds", "settingsById"], E.INVALID_ARGUMENT, "input ");
    const id = checkId(raw.id, "id", E.INVALID_ARGUMENT);
    const name = checkName(raw.name, E.INVALID_ARGUMENT);
    const now = checkTimestamp(raw.now, "now");
    return Object.freeze({ id, name, createdAt: now, updatedAt: now, indicators: captureIndicatorSnapshot(raw.activeIds, raw.settingsById) });
  }, E.INVALID_ARGUMENT, "模板参数无法读取");
}

/**
 * 把模板应用到当前可用定义上。不可用的定义被跳过并产生警告，不会伪造，也不算失败；
 * 全部不可用时返回空结果。结果与模板无共享引用，模板本身不变。
 * settingsById 是 null 原型 map，缺失的 id 不会命中 Object.prototype 上的名称。
 * @param {unknown} template
 * @param {readonly string[]} availableDefinitionIds
 * @returns {Readonly<{ templateId: string, activeIds: readonly string[], settingsById: Readonly<Record<string, object>>,
 *   warnings: readonly Readonly<{ code: string, definitionId: string, message: string }>[] }>}
 */
export function applyIndicatorTemplate(template, availableDefinitionIds) {
  return guarded(() => {
    const snapshot = normalizeIndicatorTemplate(template);
    const ids = readArray(availableDefinitionIds, "availableDefinitionIds", E.INVALID_ARGUMENT, L.availableDefinitions, E.CAPACITY_EXCEEDED);
    const available = new Set(ids.map((id) => checkId(id, "availableDefinitionIds", E.INVALID_ARGUMENT)));
    rejectProxies(availableDefinitionIds, E.INVALID_ARGUMENT, "availableDefinitionIds ");
    const activeIds = [];
    const settingsById = Object.create(null);
    const warnings = [];
    for (const { definitionId, settings } of snapshot.indicators) {
      if (available.has(definitionId)) {
        activeIds.push(definitionId);
        settingsById[definitionId] = settings;
      } else {
        warnings.push(Object.freeze({
          code: INDICATOR_TEMPLATE_WARNINGS.DEFINITION_UNAVAILABLE,
          definitionId,
          message: `指标“${definitionId}”当前不可用，已跳过`,
        }));
      }
    }
    return Object.freeze({ templateId: snapshot.id, activeIds: Object.freeze(activeIds), settingsById: Object.freeze(settingsById), warnings: Object.freeze(warnings) });
  }, E.INVALID_ARGUMENT, "应用参数无法读取");
}

function indexOfTemplate(templates, id) {
  for (let index = 0; index < templates.length; index += 1) if (templates[index].id === id) return index;
  return -1;
}

function checkTemplateId(id) {
  return guarded(() => checkId(id, "id", E.INVALID_ARGUMENT), E.INVALID_ARGUMENT, "id 参数不合法");
}

/** 替换指定模板；createdAt 不变，updatedAt 取 now，位置不变。 */
function updateTemplate(library, id, now, build) {
  const current = normalizeIndicatorTemplateLibrary(library);
  const target = checkTemplateId(id);
  const index = indexOfTemplate(current.templates, target);
  if (index === -1) fail(E.NOT_FOUND, `模板“${target}”不存在`, { field: "id", id: target });
  const template = current.templates[index];
  const updatedAt = checkTimestamp(now, "now");
  if (updatedAt < template.createdAt) fail(E.INVALID_TIMESTAMP, "更新时间不能早于 createdAt", { field: "now", id: target });
  const next = Object.freeze({ ...template, ...build(), updatedAt });
  return buildLibrary(current.templates.map((item, itemIndex) => (itemIndex === index ? next : item)));
}

/** 在末尾追加模板。id 重复抛出 DUPLICATE_ID；已满抛出 CAPACITY_EXCEEDED。 */
export function addIndicatorTemplate(library, template) {
  const current = normalizeIndicatorTemplateLibrary(library);
  const next = normalizeIndicatorTemplate(template);
  if (indexOfTemplate(current.templates, next.id) !== -1) fail(E.DUPLICATE_ID, `模板 id“${next.id}”已存在`, { field: "id", id: next.id });
  if (current.templates.length >= L.templates) fail(E.CAPACITY_EXCEEDED, `最多保存 ${L.templates} 个模板`, { field: "templates" });
  return buildLibrary([...current.templates, next]);
}

/** 重命名模板。名称允许重复，id 才是身份。 */
export function renameIndicatorTemplate(library, id, name, now) {
  return updateTemplate(library, id, now, () => ({ name: checkName(name, E.INVALID_ARGUMENT) }));
}

/** 用新的快照（captureIndicatorSnapshot 的结果）替换模板内容，名称不变。 */
export function replaceIndicatorTemplateSnapshot(library, id, indicators, now) {
  return updateTemplate(library, id, now, () => guarded(() => {
    const next = buildIndicators(indicators, createContext(), E.INVALID_ARGUMENT);
    rejectProxies(indicators, E.INVALID_ARGUMENT, "indicators ");
    return { indicators: next };
  }, E.INVALID_ARGUMENT, "indicators 无法读取"));
}

/** 删除指定模板；不存在时抛出 NOT_FOUND。 */
export function removeIndicatorTemplate(library, id) {
  const current = normalizeIndicatorTemplateLibrary(library);
  const target = checkTemplateId(id);
  const index = indexOfTemplate(current.templates, target);
  if (index === -1) fail(E.NOT_FOUND, `模板“${target}”不存在`, { field: "id", id: target });
  return buildLibrary(current.templates.filter((_, itemIndex) => itemIndex !== index));
}

/** 返回指定模板；不存在时返回 null。 */
export function getIndicatorTemplate(library, id) {
  const current = normalizeIndicatorTemplateLibrary(library);
  const index = indexOfTemplate(current.templates, checkTemplateId(id));
  return index === -1 ? null : current.templates[index];
}

/** 按稳定的库顺序返回模板（新增在末尾，重命名与替换不改变位置）。 */
export function listIndicatorTemplates(library) {
  return normalizeIndicatorTemplateLibrary(library).templates;
}

/** 规范序列化：同一内容总是产生相同字节，与输入的键顺序无关。 */
export function serializeIndicatorTemplateLibrary(library) {
  return serializeLibrary(normalizeIndicatorTemplateLibrary(library));
}

for (const fn of [
  normalizeIndicatorTemplateLibrary, normalizeIndicatorTemplate, createIndicatorTemplateLibrary, captureIndicatorSnapshot,
  captureIndicatorTemplate, applyIndicatorTemplate, addIndicatorTemplate, renameIndicatorTemplate,
  replaceIndicatorTemplateSnapshot, removeIndicatorTemplate, getIndicatorTemplate, listIndicatorTemplates,
  serializeIndicatorTemplateLibrary,
]) Object.freeze(fn);
