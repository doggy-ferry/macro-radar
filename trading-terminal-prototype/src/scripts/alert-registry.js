/**
 * Northstar alert instance registry (schema version 1).
 *
 * 将 alertcondition 声明之上的“告警实例”作为可管理的纯数据集合：新增、更新、
 * 启停、复制、删除与筛选列出。模块是纯领域逻辑：无 DOM、存储、时钟、随机数、
 * 网络或控制台访问；id 与时间戳全部由调用方提供。
 *
 * Registry v1:  { version: 1, alerts: AlertDefinition[] }
 * Definition:   { id, kind, sourceRef, symbol, timeframe, title, message, enabled,
 *                 frequency, confirmation, expiresAt, createdAt, updatedAt }
 *
 * 规则：
 * - 输入必须是只含文档字段的普通对象（自有数据属性）；未知字段、symbol 键、
 *   访问器与非普通原型一律拒绝，且不会调用任何 getter。
 * - 每个操作都会完整校验传入的 registry（O(n)），从不修改参数，返回深冻结、
 *   与调用方无共享引用的新值。
 * - 错误使用 AlertRegistryError 显式抛出，从不静默修复数据。
 * - 过期判定：expiresAt !== null && asOf >= expiresAt。已过期的实例仍是合法历史数据。
 */

import { ALERT_FREQUENCIES, ALERT_CONFIRMATIONS, ALERT_LIMITS } from "./alert-policy.js";

export { ALERT_FREQUENCIES, ALERT_CONFIRMATIONS };

export const ALERT_REGISTRY_VERSION = 1;
export const ALERT_REGISTRY_LIMIT = 500;
export const ALERT_KINDS = Object.freeze(["script", "price", "indicator", "drawing"]);

/** 字符串字段的最大长度（UTF-16 code units）。 */
export const ALERT_REGISTRY_FIELD_LIMITS = Object.freeze({
  id: ALERT_LIMITS.maxIdLength,
  sourceRef: 256,
  symbol: 64,
  timeframe: 16,
  title: 120,
  message: 1000,
});

/** 复制实例时默认标题追加的后缀。 */
export const ALERT_CLONE_TITLE_SUFFIX = "（副本）";

/**
 * Codes:
 * - INVALID_REGISTRY     registry 不是合法的 v1 结构（字段、数组形态）
 * - UNSUPPORTED_VERSION  registry.version 是整数但不是 1
 * - INVALID_DEFINITION   告警定义字段缺失、未知、访问器或取值非法
 * - INVALID_PATCH        更新补丁为空、含未知/不可变字段、访问器或取值非法
 * - INVALID_IDENTITY     复制所需的 identity 不合法
 * - INVALID_FILTER       listAlerts 筛选条件不合法
 * - INVALID_ARGUMENT     id 等独立参数不合法
 * - DUPLICATE_ID         id 已存在
 * - NOT_FOUND            指定 id 不存在
 * - CAPACITY_EXCEEDED    告警数量超过 ALERT_REGISTRY_LIMIT
 */
export const ALERT_REGISTRY_ERRORS = Object.freeze({
  INVALID_REGISTRY: "INVALID_REGISTRY",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  INVALID_DEFINITION: "INVALID_DEFINITION",
  INVALID_PATCH: "INVALID_PATCH",
  INVALID_IDENTITY: "INVALID_IDENTITY",
  INVALID_FILTER: "INVALID_FILTER",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  DUPLICATE_ID: "DUPLICATE_ID",
  NOT_FOUND: "NOT_FOUND",
  CAPACITY_EXCEEDED: "CAPACITY_EXCEEDED",
});

export class AlertRegistryError extends Error {
  /**
   * @param {keyof typeof ALERT_REGISTRY_ERRORS} code
   * @param {string} message
   * @param {{ field?: string, expected?: string, index?: number, id?: string }} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AlertRegistryError";
    Object.defineProperty(this, "code", { value: code, enumerable: true });
    Object.defineProperty(this, "details", { value: Object.freeze({ ...details }), enumerable: true });
  }
}

const E = ALERT_REGISTRY_ERRORS;
const L = ALERT_REGISTRY_FIELD_LIMITS;
const DEFINITION_KEYS = ["id", "kind", "sourceRef", "symbol", "timeframe", "title", "message", "enabled", "frequency", "confirmation", "expiresAt", "createdAt", "updatedAt"];
const REQUIRED_DEFINITION_KEYS = DEFINITION_KEYS.filter((key) => key !== "message");
const PATCH_KEYS = ["title", "message", "enabled", "frequency", "confirmation", "expiresAt", "updatedAt"];
const IDENTITY_KEYS = ["id", "createdAt", "updatedAt", "title"];
const FILTER_KEYS = ["kind", "symbol", "enabled", "includeExpired", "asOf"];
const REGISTRY_KEYS = ["version", "alerts"];
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
// message 允许换行与制表符，其余控制字符仍拒绝。
const MESSAGE_CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const fail = (code, message, details) => { throw new AlertRegistryError(code, message, details); };

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * 只读取允许的自有数据属性各一次；未知键、symbol 键与访问器直接拒绝，
 * 因此恶意 getter 永远不会执行。`undefined` 值视为未提供。
 */
function readFields(value, allowed, code, label) {
  if (!isPlainObject(value)) fail(code, `${label}必须是普通对象`, { field: label });
  const fields = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !allowed.includes(key)) fail(code, `${label}包含不支持的字段`, { field: typeof key === "string" ? key : "<symbol>" });
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, "value")) fail(code, `${label}字段必须是数据属性`, { field: key });
    if (descriptor.value !== undefined) fields[key] = descriptor.value;
  }
  return fields;
}

/** 读取无空洞、无额外属性的普通数组，返回元素副本；不调用访问器。 */
function readArray(value, code, label, limit) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fail(code, `${label}必须是数组`, { field: label });
  // 数组的 length 始终是自有数据属性，读取它不会触发访问器。
  const { length } = value;
  if (length > limit) fail(E.CAPACITY_EXCEEDED, `告警数量不能超过 ${limit}`, { field: label, expected: `<=${limit}` });
  if (Reflect.ownKeys(value).length !== length + 1) fail(code, `${label}不能包含空洞或额外属性`, { field: label });
  const items = new Array(length);
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, "value")) fail(code, `${label}元素必须是数据属性`, { field: label, index });
    items[index] = descriptor.value;
  }
  return items;
}

function checkText(value, field, code, { allowEmpty = false, multiline = false } = {}) {
  const max = L[field];
  const pattern = multiline ? MESSAGE_CONTROL_CHARS : CONTROL_CHARS;
  if (typeof value !== "string" || value.length > max || (!allowEmpty && !value.trim()) || pattern.test(value)) {
    fail(code, `${field} 必须是${allowEmpty ? "" : "非空"}且不超过 ${max} 个字符、不含控制字符的字符串`, { field, expected: `string<=${max}` });
  }
  return value;
}

function checkEpoch(value, field, code, { nullable = false } = {}) {
  if (nullable && value === null) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > ALERT_LIMITS.maxEpochMs) {
    fail(code, `${field} 必须是非负安全整数毫秒时间戳${nullable ? "或 null" : ""}`, { field, expected: nullable ? "epoch-ms|null" : "epoch-ms" });
  }
  return value;
}

function checkEnum(value, allowed, field, code) {
  if (typeof value !== "string" || !allowed.includes(value)) fail(code, `${field} 必须是 ${allowed.join(" / ")} 之一`, { field, expected: allowed.join("|") });
  return value;
}

function checkBoolean(value, field, code) {
  if (typeof value !== "boolean") fail(code, `${field} 必须是布尔值`, { field, expected: "boolean" });
  return value;
}

/** 校验一组已读出的定义字段并构建冻结定义；`code` 决定错误归属（定义或补丁）。 */
function buildDefinition(raw, code) {
  for (const key of REQUIRED_DEFINITION_KEYS) if (!(key in raw)) fail(code, `缺少字段“${key}”`, { field: key });
  const createdAt = checkEpoch(raw.createdAt, "createdAt", code);
  const updatedAt = checkEpoch(raw.updatedAt, "updatedAt", code);
  if (updatedAt < createdAt) fail(code, "updatedAt 不能早于 createdAt", { field: "updatedAt", expected: ">=createdAt" });
  return Object.freeze({
    id: checkText(raw.id, "id", code),
    kind: checkEnum(raw.kind, ALERT_KINDS, "kind", code),
    sourceRef: checkText(raw.sourceRef, "sourceRef", code),
    symbol: checkText(raw.symbol, "symbol", code),
    timeframe: checkText(raw.timeframe, "timeframe", code),
    title: checkText(raw.title, "title", code),
    message: raw.message === undefined ? "" : checkText(raw.message, "message", code, { allowEmpty: true, multiline: true }),
    enabled: checkBoolean(raw.enabled, "enabled", code),
    frequency: checkEnum(raw.frequency, ALERT_FREQUENCIES, "frequency", code),
    confirmation: checkEnum(raw.confirmation, ALERT_CONFIRMATIONS, "confirmation", code),
    expiresAt: checkEpoch(raw.expiresAt, "expiresAt", code, { nullable: true }),
    createdAt,
    updatedAt,
  });
}

/** 构建冻结 registry；`alerts` 必须已是规范化定义且由本模块新建。 */
const buildRegistry = (alerts) => Object.freeze({ version: ALERT_REGISTRY_VERSION, alerts: Object.freeze(alerts) });

function checkId(id) {
  if (typeof id !== "string" || !id.trim() || id.length > L.id || CONTROL_CHARS.test(id)) fail(E.INVALID_ARGUMENT, "id 参数必须是合法的非空字符串", { field: "id" });
  return id;
}

function indexOfId(alerts, id) {
  for (let index = 0; index < alerts.length; index += 1) if (alerts[index].id === id) return index;
  fail(E.NOT_FOUND, `告警“${id}”不存在`, { field: "id", id });
}

function assertNoDuplicate(alerts, id) {
  for (const alert of alerts) if (alert.id === id) fail(E.DUPLICATE_ID, `告警 id“${id}”已存在`, { field: "id", id });
}

function assertCapacity(alerts) {
  if (alerts.length >= ALERT_REGISTRY_LIMIT) fail(E.CAPACITY_EXCEEDED, `告警数量不能超过 ${ALERT_REGISTRY_LIMIT}`, { field: "alerts", expected: `<=${ALERT_REGISTRY_LIMIT}` });
}

/** 返回空的冻结 v1 registry。 */
export function createAlertRegistry() {
  return buildRegistry([]);
}

/** 校验单个告警定义并返回深冻结副本。`message` 可省略（视为空字符串），其余字段必填。 */
export function normalizeAlertDefinition(input) {
  return buildDefinition(readFields(input, DEFINITION_KEYS, E.INVALID_DEFINITION, "definition"), E.INVALID_DEFINITION);
}

/**
 * 校验持久化的 registry（例如 `JSON.parse` 结果）并返回深冻结副本。
 * 版本必须严格为 1；任何非法定义、重复 id 或超限都会抛错，不做修复。
 */
export function normalizeAlertRegistry(input) {
  const raw = readFields(input, REGISTRY_KEYS, E.INVALID_REGISTRY, "registry");
  for (const key of REGISTRY_KEYS) if (!(key in raw)) fail(E.INVALID_REGISTRY, `registry 缺少字段“${key}”`, { field: key });
  if (raw.version !== ALERT_REGISTRY_VERSION) {
    fail(Number.isSafeInteger(raw.version) ? E.UNSUPPORTED_VERSION : E.INVALID_REGISTRY, `仅支持告警注册表版本 ${ALERT_REGISTRY_VERSION}`, { field: "version", expected: String(ALERT_REGISTRY_VERSION) });
  }
  const items = readArray(raw.alerts, E.INVALID_REGISTRY, "alerts", ALERT_REGISTRY_LIMIT);
  const seen = new Set();
  const alerts = items.map((item, index) => {
    let definition;
    try {
      definition = normalizeAlertDefinition(item);
    } catch (error) {
      if (!(error instanceof AlertRegistryError)) throw error;
      fail(error.code, `alerts[${index}]：${error.message}`, { ...error.details, index });
    }
    if (seen.has(definition.id)) fail(E.DUPLICATE_ID, `告警 id“${definition.id}”重复`, { field: "id", id: definition.id, index });
    seen.add(definition.id);
    return definition;
  });
  return buildRegistry(alerts);
}

/** 在末尾追加一个告警；重复 id 或超限时抛错。 */
export function addAlert(registry, definition) {
  const { alerts } = normalizeAlertRegistry(registry);
  const next = normalizeAlertDefinition(definition);
  assertNoDuplicate(alerts, next.id);
  assertCapacity(alerts);
  return buildRegistry([...alerts, next]);
}

/**
 * 更新指定告警的可变字段，保留其数组位置。补丁必须包含 `updatedAt`
 * （不早于现有 updatedAt）以及至少一个其他可变字段。
 */
export function updateAlert(registry, id, patch) {
  const { alerts } = normalizeAlertRegistry(registry);
  checkId(id);
  const raw = readFields(patch, PATCH_KEYS, E.INVALID_PATCH, "patch");
  const keys = Object.keys(raw);
  if (keys.length === 0) fail(E.INVALID_PATCH, "patch 不能为空", { field: "patch" });
  if (!("updatedAt" in raw)) fail(E.INVALID_PATCH, "patch 必须包含 updatedAt", { field: "updatedAt" });
  if (keys.length === 1) fail(E.INVALID_PATCH, "patch 除 updatedAt 外至少需要一个字段", { field: "patch" });
  const index = indexOfId(alerts, id);
  const current = alerts[index];
  const updatedAt = checkEpoch(raw.updatedAt, "updatedAt", E.INVALID_PATCH);
  if (updatedAt < current.updatedAt) fail(E.INVALID_PATCH, "updatedAt 不能早于现有 updatedAt", { field: "updatedAt", expected: `>=${current.updatedAt}` });
  const merged = buildDefinition({ ...current, ...raw }, E.INVALID_PATCH);
  const next = alerts.slice();
  next[index] = merged;
  return buildRegistry(next);
}

/** 启用/停用告警的便捷方法，遵循 updateAlert 的全部规则。 */
export function setAlertEnabled(registry, id, enabled, updatedAt) {
  return updateAlert(registry, id, { enabled, updatedAt });
}

/**
 * 复制告警到末尾。identity 为 { id, createdAt, updatedAt, title? }；
 * 新实例默认停用，标题默认为原标题加 ALERT_CLONE_TITLE_SUFFIX。
 */
export function cloneAlert(registry, sourceId, identity) {
  const { alerts } = normalizeAlertRegistry(registry);
  checkId(sourceId);
  const raw = readFields(identity, IDENTITY_KEYS, E.INVALID_IDENTITY, "identity");
  const source = alerts[indexOfId(alerts, sourceId)];
  const title = "title" in raw ? raw.title : `${source.title}${ALERT_CLONE_TITLE_SUFFIX}`;
  const clone = buildDefinition({
    ...source,
    id: raw.id,
    title,
    enabled: false,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  }, E.INVALID_IDENTITY);
  assertNoDuplicate(alerts, clone.id);
  assertCapacity(alerts);
  return buildRegistry([...alerts, clone]);
}

/** 删除指定告警；不存在时抛出 NOT_FOUND。 */
export function removeAlert(registry, id) {
  const { alerts } = normalizeAlertRegistry(registry);
  checkId(id);
  const index = indexOfId(alerts, id);
  return buildRegistry([...alerts.slice(0, index), ...alerts.slice(index + 1)]);
}

/**
 * 按 registry 顺序列出告警。filters = { kind?, symbol?, enabled?, includeExpired = false, asOf? }。
 * includeExpired 为 false 时必须提供 asOf，模块不会读取时钟。
 */
export function listAlerts(registry, filters) {
  const { alerts } = normalizeAlertRegistry(registry);
  const raw = filters === undefined ? Object.create(null) : readFields(filters, FILTER_KEYS, E.INVALID_FILTER, "filters");
  const kind = raw.kind === undefined ? undefined : checkEnum(raw.kind, ALERT_KINDS, "kind", E.INVALID_FILTER);
  const symbol = raw.symbol === undefined ? undefined : checkText(raw.symbol, "symbol", E.INVALID_FILTER);
  const enabled = raw.enabled === undefined ? undefined : checkBoolean(raw.enabled, "enabled", E.INVALID_FILTER);
  const includeExpired = raw.includeExpired === undefined ? false : checkBoolean(raw.includeExpired, "includeExpired", E.INVALID_FILTER);
  const asOf = raw.asOf === undefined ? undefined : checkEpoch(raw.asOf, "asOf", E.INVALID_FILTER);
  if (!includeExpired && asOf === undefined) fail(E.INVALID_FILTER, "includeExpired 为 false 时必须提供 asOf", { field: "asOf", expected: "epoch-ms" });
  return Object.freeze(alerts.filter((alert) => (
    (kind === undefined || alert.kind === kind)
    && (symbol === undefined || alert.symbol === symbol)
    && (enabled === undefined || alert.enabled === enabled)
    && (includeExpired || alert.expiresAt === null || asOf < alert.expiresAt)
  )));
}
