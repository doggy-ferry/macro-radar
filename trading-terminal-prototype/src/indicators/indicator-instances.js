/**
 * Northstar indicator instance domain (schema version 1).
 *
 * 图表上指标实例的纯领域逻辑：校验、规范化、规范序列化，以及不可变的新增 / 复制 /
 * 重命名 / 替换设置 / 删除 / 移动。模块无 DOM、window、存储、时钟、随机数、网络或
 * 控制台访问；实例 id 由调用方提供。
 *
 * Collection v1: { version: 1, instances: Instance[] }
 * Instance:      { id, definitionId, name, settings }
 *
 * 规则：
 * - id 是对象身份，definitionId 选择计算定义，name 是用户标签。id 唯一；
 *   definitionId 与 name 都允许重复。
 * - settings 是不透明的 JSON 安全对象，未知字段原样保留。输出统一为普通对象，
 *   -0 归一为 0，因此规范内容经 JSON 往返后保持深度相等、字节相同。
 * - `legacy:` 前缀保留给旧状态迁移：这类 id 必须恰好是 `legacy:<definitionId>`。
 * - collection / instance 结构是固定字段，未知字段拒绝；未来字段通过升级 schema
 *   版本引入，不静默丢弃。
 * - 输入必须是普通对象 / 普通数组的自有、可枚举数据属性。访问器、symbol 键、
 *   非普通原型、Proxy、数组空洞或额外属性、循环引用、undefined、bigint、函数、
 *   非有限数、孤立代理项与不安全键（__proto__、constructor、prototype）一律拒绝。
 *   校验只读描述符，不调用 getter。id、name 与 settings 的键还拒绝控制字符；
 *   settings 的字符串值是 JSON 安全的用户内容，允许换行等控制字符。
 * - 每个操作都会完整校验参数，从不修改参数，返回深冻结、与调用方无共享引用的新值。
 *   错误使用 IndicatorInstanceError 显式抛出。
 * - 旧状态迁移只读取三个参数，结果是 { collection, warnings }。不可用的定义跳过并
 *   写入 warnings，绝不伪造实例。
 */

export const INDICATOR_INSTANCE_VERSION = 1;

const LEGACY_ID_PREFIX = "legacy:";

/**
 * 长度单位是 UTF-16 code unit。definitionIdLength 与模板模块的 id 上限一致；
 * idLength 比它多出 `legacy:` 前缀，保证任何合法 definitionId 都有对应的保留 id。
 * serializedChars 同时约束校验预算与规范序列化结果。
 */
export const INDICATOR_INSTANCE_LIMITS = Object.freeze({
  instances: 100,
  idLength: 128 + LEGACY_ID_PREFIX.length,
  definitionIdLength: 128,
  nameLength: 80,
  keyLength: 128,
  stringLength: 4096,
  depth: 16,
  serializedChars: 1_000_000,
});

/**
 * Codes:
 * - INVALID_COLLECTION   collection 不是合法的 v1 结构
 * - UNSUPPORTED_VERSION  collection.version 是整数但不是 1
 * - INVALID_INSTANCE     实例字段缺失、未知、访问器或取值非法
 * - INVALID_SETTINGS     settings 含不受支持的值、不安全键、循环等
 * - INVALID_ARGUMENT     id、name、index 等独立参数不合法
 * - DUPLICATE_ID         实例 id 已存在
 * - NOT_FOUND            指定实例不存在
 * - CAPACITY_EXCEEDED    实例数量超过上限
 * - PAYLOAD_TOO_LARGE    内容超过长度、深度或序列化上限
 */
export const INDICATOR_INSTANCE_ERRORS = Object.freeze({
  INVALID_COLLECTION: "INVALID_COLLECTION",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  INVALID_INSTANCE: "INVALID_INSTANCE",
  INVALID_SETTINGS: "INVALID_SETTINGS",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  DUPLICATE_ID: "DUPLICATE_ID",
  NOT_FOUND: "NOT_FOUND",
  CAPACITY_EXCEEDED: "CAPACITY_EXCEEDED",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
});

/** 只有本模块构造的错误才会原样透传；WeakSet 查询不触发 Proxy 陷阱，也无法被原型伪造。 */
const issuedErrors = new WeakSet();

export class IndicatorInstanceError extends Error {
  /**
   * @param {keyof typeof INDICATOR_INSTANCE_ERRORS} code
   * @param {string} message
   * @param {{ field?: string, index?: number, id?: string, path?: string }} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "IndicatorInstanceError";
    Object.defineProperty(this, "code", { value: code, enumerable: true });
    Object.defineProperty(this, "details", { value: Object.freeze({ ...details }), enumerable: true });
    issuedErrors.add(this);
  }
}

const E = INDICATOR_INSTANCE_ERRORS;
const L = INDICATOR_INSTANCE_LIMITS;
const COLLECTION_FIELDS = ["version", "instances"];
const INSTANCE_FIELDS = ["id", "definitionId", "name", "settings"];
const DUPLICATE_FIELDS = ["id", "name", "index"];
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const CONTROL_CHARS = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
// 模块加载时捕获，之后对 Map.prototype 或其迭代器的污染无法介入目录读取。
const mapSize = Object.getOwnPropertyDescriptor(Map.prototype, "size").get;
const mapForEach = Map.prototype.forEach;

const fail = (code, message, details) => { throw new IndicatorInstanceError(code, message, details); };

/** 把 Proxy 陷阱等抛出的外部错误统一为显式错误，不读取其内容。 */
function guarded(fn, code, message) {
  try { return fn(); } catch (error) {
    if (issuedErrors.has(error)) throw error;
    throw new IndicatorInstanceError(code, message);
  }
}

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * 一次校验的预算、祖先链与访问过的全部对象。
 * 每个 JSON 值至少消耗 1，字符串与键再按长度消耗。
 */
const createContext = () => ({ remaining: L.serializedChars, ancestors: new Set(), nodes: [] });

function spend(context, amount, path) {
  context.remaining -= amount;
  if (context.remaining < 0) fail(E.PAYLOAD_TOO_LARGE, "实例内容过大", { path });
}

/**
 * Proxy 不可结构化克隆，而且克隆在读取其属性前就失败。JavaScript 无法在不触发陷阱的
 * 前提下提前识别 Proxy，所以遍历只读描述符、结果只来自快照，最后在这里统一拒绝。
 * 探测的是访问过的对象列表而不是根对象，陷阱把自己从父对象上摘掉也逃不过。
 * 运行时没有 structuredClone 时 ReferenceError 同样走拒绝分支，不会放行。
 */
function rejectProxies(context, code) {
  try { structuredClone(context.nodes); } catch { fail(code, "输入包含 Proxy 或不可克隆的值"); }
}

/** 读取全部自有数据属性到 null 原型对象；不调用访问器。 */
function readFields(value, code, label, context) {
  if (!isPlainObject(value)) fail(code, `${label} 必须是普通对象`, { field: label });
  context.nodes.push(value);
  const fields = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") fail(code, `${label} 不能包含 symbol 键`, { field: "<symbol>" });
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, "value") || !descriptor.enumerable) fail(code, `${label} 字段必须是可枚举数据属性`, { field: key });
    fields[key] = descriptor.value;
  }
  return fields;
}

function rejectUnknownFields(fields, allowed, code, label) {
  for (const key of Object.keys(fields)) if (!allowed.includes(key)) fail(code, `${label} 包含未知字段 ${key}`, { field: key });
}

/**
 * 读取无空洞、无额外属性的普通数组。长度取自描述符，避免触发 Proxy 的 get 陷阱；
 * 超过上限时在枚举键和读取元素之前拒绝。
 */
function readArray(value, label, code, limit, limitCode, context) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fail(code, `${label} 必须是数组`, { field: label });
  context.nodes.push(value);
  const length = Object.getOwnPropertyDescriptor(value, "length").value;
  if (length > limit) fail(limitCode, `${label} 数量超过上限 ${limit}`, { field: label });
  if (Reflect.ownKeys(value).length !== length + 1) fail(code, `${label} 不能包含空洞或额外属性`, { field: label });
  const items = new Array(length);
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, "value") || !descriptor.enumerable) fail(code, `${label} 元素必须是可枚举数据属性`, { field: label, index });
    items[index] = descriptor.value;
  }
  return items;
}

function checkLabelChars(value, code, details) {
  if (CONTROL_CHARS.test(value)) fail(code, "文本不能包含控制字符", details);
  if (LONE_SURROGATE.test(value)) fail(code, "文本不能包含孤立代理项", details);
}

/** id 是调用方提供的稳定字符串：原样比较，不做修剪，也不能作为不安全键。 */
function checkId(value, field, code, limit = L.idLength) {
  if (typeof value !== "string" || !value) fail(code, `${field} 必须是非空字符串`, { field });
  if (value.length > limit) fail(code, `${field} 不能超过 ${limit} 个字符`, { field });
  if (value !== value.trim()) fail(code, `${field} 首尾不能有空白`, { field });
  checkLabelChars(value, code, { field });
  if (UNSAFE_KEYS.has(value)) fail(code, `${field} 不能使用保留名称`, { field });
  return value;
}

function checkReservedId(id, definitionId, code) {
  if (id.startsWith(LEGACY_ID_PREFIX) && id !== `${LEGACY_ID_PREFIX}${definitionId}`) {
    fail(code, `${LEGACY_ID_PREFIX} 前缀只能用于对应 definitionId 的迁移实例`, { field: "id", id });
  }
}

function checkName(value, code) {
  if (typeof value !== "string") fail(code, "name 必须是字符串", { field: "name" });
  const name = value.trim();
  if (!name) fail(code, "name 不能为空", { field: "name" });
  if (name.length > L.nameLength) fail(code, `name 不能超过 ${L.nameLength} 个字符`, { field: "name" });
  checkLabelChars(name, code, { field: "name" });
  return name;
}

/** `max` 是允许的最大下标（含）。 */
function checkIndex(value, max, field) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) fail(E.INVALID_ARGUMENT, `${field} 必须是 0 到 ${max} 之间的整数`, { field });
  return value;
}

function checkJsonString(value, path, context) {
  spend(context, value.length, path);
  if (value.length > L.stringLength) fail(E.PAYLOAD_TOO_LARGE, `字符串不能超过 ${L.stringLength} 个字符`, { path });
  if (LONE_SURROGATE.test(value)) fail(E.INVALID_SETTINGS, "文本不能包含孤立代理项", { path });
  return value;
}

function checkJsonKey(key, path, context) {
  if (typeof key !== "string") fail(E.INVALID_SETTINGS, "不能包含 symbol 键", { path });
  spend(context, key.length + 1, path);
  if (key.length > L.keyLength) fail(E.PAYLOAD_TOO_LARGE, `键不能超过 ${L.keyLength} 个字符`, { path });
  checkLabelChars(key, E.INVALID_SETTINGS, { path });
  if (UNSAFE_KEYS.has(key)) fail(E.INVALID_SETTINGS, `不安全的键 ${key}`, { path });
}

function copyJsonArray(value, path, depth, context) {
  const items = readArray(value, path, E.INVALID_SETTINGS, Math.max(context.remaining, 0), E.PAYLOAD_TOO_LARGE, context);
  return Object.freeze(items.map((item, index) => copyJson(item, `${path}[${index}]`, depth + 1, context)));
}

function copyJsonObject(value, path, depth, context) {
  if (!isPlainObject(value)) fail(E.INVALID_SETTINGS, "只支持普通对象和普通数组", { path });
  context.nodes.push(value);
  const keys = Reflect.ownKeys(value);
  if (keys.length > context.remaining) fail(E.PAYLOAD_TOO_LARGE, "实例内容过大", { path });
  for (const key of keys) checkJsonKey(key, path, context);
  const copy = {};
  for (const key of keys.sort()) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    const childPath = `${path}.${key}`;
    if (!Object.hasOwn(descriptor, "value") || !descriptor.enumerable) fail(E.INVALID_SETTINGS, "字段必须是可枚举数据属性", { path: childPath });
    // defineProperty 不经过原型上可能被污染的 setter。
    Object.defineProperty(copy, key, { value: copyJson(descriptor.value, childPath, depth + 1, context), enumerable: true, writable: true, configurable: true });
  }
  return Object.freeze(copy);
}

/** 校验 JSON 安全值并返回深冻结的独立副本。 */
function copyJson(value, path, depth, context) {
  spend(context, 1, path);
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return checkJsonString(value, path, context);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail(E.INVALID_SETTINGS, "数字必须是有限值", { path });
    return value === 0 ? 0 : value;
  }
  if (typeof value !== "object") fail(E.INVALID_SETTINGS, `不支持的值类型 ${typeof value}`, { path });
  if (context.ancestors.has(value)) fail(E.INVALID_SETTINGS, "不能包含循环引用", { path });
  if (depth >= L.depth) fail(E.PAYLOAD_TOO_LARGE, `嵌套不能超过 ${L.depth} 层`, { path });
  context.ancestors.add(value);
  const copy = Array.isArray(value) ? copyJsonArray(value, path, depth, context) : copyJsonObject(value, path, depth, context);
  context.ancestors.delete(value);
  return copy;
}

function copySettings(value, context) {
  if (!isPlainObject(value)) fail(E.INVALID_SETTINGS, "settings 必须是普通对象", { path: "settings" });
  return copyJson(value, "settings", 0, context);
}

function buildInstance(value, context, label) {
  const raw = readFields(value, E.INVALID_INSTANCE, label, context);
  rejectUnknownFields(raw, INSTANCE_FIELDS, E.INVALID_INSTANCE, label);
  const id = checkId(raw.id, "id", E.INVALID_INSTANCE);
  const definitionId = checkId(raw.definitionId, "definitionId", E.INVALID_INSTANCE, L.definitionIdLength);
  checkReservedId(id, definitionId, E.INVALID_INSTANCE);
  const name = checkName(raw.name, E.INVALID_INSTANCE);
  return Object.freeze({ id, definitionId, name, settings: copySettings(raw.settings, context) });
}

/** 键按 UTF-16 code unit 重新排序，因为对象自身总把整数样式的键排在最前。 */
function serializeValue(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => serializeValue(item)).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${serializeValue(value[key])}`).join(",")}}`;
}

/**
 * 按固定字段顺序拼接规范 JSON；输入必须是本模块的规范值。
 * 只对原始值调用 JSON.stringify，不受原型上 toJSON 污染影响。
 */
function serializeInstance(instance) {
  return `{"id":${JSON.stringify(instance.id)},"definitionId":${JSON.stringify(instance.definitionId)},"name":${JSON.stringify(instance.name)},"settings":${serializeValue(instance.settings)}}`;
}

function serializeCollection(collection) {
  return `{"version":${collection.version},"instances":[${collection.instances.map(serializeInstance).join(",")}]}`;
}

/** `instances` 必须是本模块新建的规范实例数组。 */
function buildCollection(instances) {
  const collection = Object.freeze({ version: INDICATOR_INSTANCE_VERSION, instances: Object.freeze(instances) });
  if (serializeCollection(collection).length > L.serializedChars) fail(E.PAYLOAD_TOO_LARGE, `实例集合序列化后超过 ${L.serializedChars} 个字符`, { field: "instances" });
  return collection;
}

/**
 * 严格校验单个实例，返回深冻结的规范实例。
 * @param {unknown} value
 * @returns {Readonly<{ id: string, definitionId: string, name: string, settings: Readonly<object> }>}
 */
export function normalizeIndicatorInstance(value) {
  return guarded(() => {
    const context = createContext();
    const instance = buildInstance(value, context, "instance");
    rejectProxies(context, E.INVALID_INSTANCE);
    if (serializeInstance(instance).length > L.serializedChars) fail(E.PAYLOAD_TOO_LARGE, `实例序列化后超过 ${L.serializedChars} 个字符`, { id: instance.id });
    return instance;
  }, E.INVALID_INSTANCE, "实例无法读取");
}

/**
 * 由 { id, definitionId, name, settings } 创建实例；id 由调用方生成。
 * @param {{ id: string, definitionId: string, name: string, settings: object }} input
 */
export function createIndicatorInstance(input) {
  return normalizeIndicatorInstance(input);
}

/**
 * 严格校验并返回深冻结的规范集合。容量在遍历 instances 之前检查。
 * @param {unknown} value
 * @returns {Readonly<{ version: 1, instances: readonly Readonly<object>[] }>}
 */
export function normalizeIndicatorInstanceCollection(value) {
  return guarded(() => {
    const context = createContext();
    const raw = readFields(value, E.INVALID_COLLECTION, "collection", context);
    if (raw.version !== INDICATOR_INSTANCE_VERSION) {
      if (Number.isSafeInteger(raw.version)) fail(E.UNSUPPORTED_VERSION, `不支持的实例集合版本 ${raw.version}`, { field: "version" });
      fail(E.INVALID_COLLECTION, "collection.version 必须是整数 1", { field: "version" });
    }
    rejectUnknownFields(raw, COLLECTION_FIELDS, E.INVALID_COLLECTION, "collection");
    const items = readArray(raw.instances, "instances", E.INVALID_COLLECTION, L.instances, E.CAPACITY_EXCEEDED, context);
    const seen = new Set();
    const instances = items.map((item, index) => {
      const instance = buildInstance(item, context, `instances[${index}]`);
      if (seen.has(instance.id)) fail(E.DUPLICATE_ID, `实例 id“${instance.id}”重复`, { field: "id", index, id: instance.id });
      seen.add(instance.id);
      return instance;
    });
    rejectProxies(context, E.INVALID_COLLECTION);
    return buildCollection(instances);
  }, E.INVALID_COLLECTION, "collection 无法读取");
}

/** 由实例数组创建集合；默认空集合。 */
export function createIndicatorInstanceCollection(instances = []) {
  return normalizeIndicatorInstanceCollection({ version: INDICATOR_INSTANCE_VERSION, instances });
}

function indexOfInstance(instances, id) {
  for (let index = 0; index < instances.length; index += 1) if (instances[index].id === id) return index;
  return -1;
}

function requireIndex(instances, id) {
  const index = indexOfInstance(instances, id);
  if (index === -1) fail(E.NOT_FOUND, `实例“${id}”不存在`, { field: "id", id });
  return index;
}

function assertInsertable(instances, id) {
  if (indexOfInstance(instances, id) !== -1) fail(E.DUPLICATE_ID, `实例 id“${id}”已存在`, { field: "id", id });
  if (instances.length >= L.instances) fail(E.CAPACITY_EXCEEDED, `每张图表最多 ${L.instances} 个指标实例`, { field: "instances" });
}

function insertedAt(instances, index, instance) {
  return [...instances.slice(0, index), instance, ...instances.slice(index)];
}

/** 探测会克隆 input 的所有字段值，因此必须先确认它们都是原始值，否则其中的 getter 会被执行。 */
function readDuplicateInput(input) {
  return guarded(() => {
    const context = createContext();
    const raw = readFields(input, E.INVALID_ARGUMENT, "input", context);
    rejectUnknownFields(raw, DUPLICATE_FIELDS, E.INVALID_ARGUMENT, "input");
    const id = checkId(raw.id, "id", E.INVALID_ARGUMENT);
    const name = raw.name === undefined ? undefined : checkName(raw.name, E.INVALID_ARGUMENT);
    if (raw.index !== undefined && typeof raw.index !== "number") fail(E.INVALID_ARGUMENT, "index 必须是整数", { field: "index" });
    rejectProxies(context, E.INVALID_ARGUMENT);
    return { id, name, index: raw.index };
  }, E.INVALID_ARGUMENT, "input 无法读取");
}

/** 在末尾追加实例。id 重复抛出 DUPLICATE_ID；已满抛出 CAPACITY_EXCEEDED。 */
export function addIndicatorInstance(collection, instance) {
  const current = normalizeIndicatorInstanceCollection(collection);
  const next = normalizeIndicatorInstance(instance);
  assertInsertable(current.instances, next.id);
  return buildCollection([...current.instances, next]);
}

/**
 * 复制实例：新 id 由调用方提供，完整复制 settings，name 默认沿用来源。
 * 默认插入到来源之后；input.index 是结果中的位置，范围 0 到原实例数。
 * @param {unknown} collection
 * @param {string} sourceId
 * @param {{ id: string, name?: string, index?: number }} input
 */
export function duplicateIndicatorInstance(collection, sourceId, input) {
  const current = normalizeIndicatorInstanceCollection(collection);
  const sourceIndex = requireIndex(current.instances, checkId(sourceId, "sourceId", E.INVALID_ARGUMENT));
  const { id, name, index } = readDuplicateInput(input);
  assertInsertable(current.instances, id);
  const source = current.instances[sourceIndex];
  checkReservedId(id, source.definitionId, E.INVALID_ARGUMENT);
  const target = index === undefined ? sourceIndex + 1 : checkIndex(index, current.instances.length, "index");
  const copy = Object.freeze({ id, definitionId: source.definitionId, name: name ?? source.name, settings: copySettings(source.settings, createContext()) });
  return buildCollection(insertedAt(current.instances, target, copy));
}

/** 重命名实例。名称允许重复，id 才是身份。 */
export function renameIndicatorInstance(collection, id, name) {
  const current = normalizeIndicatorInstanceCollection(collection);
  const index = requireIndex(current.instances, checkId(id, "id", E.INVALID_ARGUMENT));
  const next = Object.freeze({ ...current.instances[index], name: checkName(name, E.INVALID_ARGUMENT) });
  return buildCollection(current.instances.map((item, itemIndex) => (itemIndex === index ? next : item)));
}

/** 完整替换实例 settings；不做合并，id、definitionId、name 与位置不变。 */
export function replaceIndicatorInstanceSettings(collection, id, settings) {
  const current = normalizeIndicatorInstanceCollection(collection);
  const index = requireIndex(current.instances, checkId(id, "id", E.INVALID_ARGUMENT));
  const replacement = guarded(() => {
    const context = createContext();
    const copy = copySettings(settings, context);
    rejectProxies(context, E.INVALID_SETTINGS);
    return copy;
  }, E.INVALID_SETTINGS, "settings 无法读取");
  const next = Object.freeze({ ...current.instances[index], settings: replacement });
  return buildCollection(current.instances.map((item, itemIndex) => (itemIndex === index ? next : item)));
}

/** 删除指定实例；不存在时抛出 NOT_FOUND。其余实例的 id、顺序与设置不变。 */
export function removeIndicatorInstance(collection, id) {
  const current = normalizeIndicatorInstanceCollection(collection);
  const index = requireIndex(current.instances, checkId(id, "id", E.INVALID_ARGUMENT));
  return buildCollection(current.instances.filter((_, itemIndex) => itemIndex !== index));
}

/** 把实例移动到 toIndex；toIndex 是结果中的位置，范围 0 到实例数减一。 */
export function moveIndicatorInstance(collection, id, toIndex) {
  const current = normalizeIndicatorInstanceCollection(collection);
  const index = requireIndex(current.instances, checkId(id, "id", E.INVALID_ARGUMENT));
  const target = checkIndex(toIndex, current.instances.length - 1, "toIndex");
  const rest = current.instances.filter((_, itemIndex) => itemIndex !== index);
  return buildCollection(insertedAt(rest, target, current.instances[index]));
}

/** 返回指定实例；不存在时返回 null。 */
export function getIndicatorInstance(collection, id) {
  const current = normalizeIndicatorInstanceCollection(collection);
  const index = indexOfInstance(current.instances, checkId(id, "id", E.INVALID_ARGUMENT));
  return index === -1 ? null : current.instances[index];
}

/** 按集合顺序返回实例，这也是图表上的绘制与列表顺序。 */
export function listIndicatorInstances(collection) {
  return normalizeIndicatorInstanceCollection(collection).instances;
}

/** activeIds 只含字符串，因此可以安全地交给 Proxy 探测。 */
function readActiveIds(value, context) {
  const ids = readArray(value, "activeIds", E.INVALID_ARGUMENT, L.instances, E.CAPACITY_EXCEEDED, context);
  const seen = new Set();
  ids.forEach((id, index) => {
    checkId(id, "activeIds", E.INVALID_ARGUMENT, L.definitionIdLength);
    if (seen.has(id)) fail(E.DUPLICATE_ID, `definitionId“${id}”重复`, { field: "activeIds", index, id });
    seen.add(id);
  });
  return ids;
}

/**
 * 未激活的条目同样完整校验：Proxy 探测会克隆整个容器，任何未走过的值都可能触发 getter。
 * 这些条目不进入结果。
 */
function readLegacySettings(value, context) {
  const entries = readFields(value, E.INVALID_ARGUMENT, "settingsByDefinitionId", context);
  const settings = Object.create(null);
  for (const key of Object.keys(entries)) {
    checkId(key, "settingsByDefinitionId", E.INVALID_ARGUMENT, L.definitionIdLength);
    spend(context, key.length + 1, "settingsByDefinitionId");
    settings[key] = copySettings(entries[key], context);
  }
  return settings;
}

/**
 * 只有 defaults 与标签字段进入结果，其余字段只校验是否为普通数据。字符串不计入预算，
 * 因为自定义指标的 source 是脚本正文，不受 settings 字符串上限约束，也不会被保留。
 */
function readDefinition(value, key, context) {
  const raw = readFields(value, E.INVALID_ARGUMENT, "definition", context);
  if (raw.id !== key) fail(E.INVALID_ARGUMENT, `定义 id 必须与键“${key}”一致`, { field: "id", id: key });
  for (const field of Object.keys(raw)) {
    checkJsonKey(field, "definition", context);
    if (field !== "defaults" && typeof raw[field] !== "string") copyJson(raw[field], `definition.${field}`, 0, context);
  }
  for (const field of ["shortName", "name"]) {
    if (raw[field] !== undefined && raw[field] !== null && typeof raw[field] !== "string") fail(E.INVALID_ARGUMENT, `定义的 ${field} 必须是字符串`, { field, id: key });
  }
  return { shortName: raw.shortName, name: raw.name, defaults: copySettings(raw.defaults, context) };
}

/** 读取普通对象或原生 Map 目录。Map 的品牌检查会拒绝伪装成 Map 的 Proxy，不访问其内容。 */
function readCatalogEntries(value, context) {
  if (value === null || typeof value !== "object" || Object.getPrototypeOf(value) !== Map.prototype) {
    return Object.entries(readFields(value, E.INVALID_ARGUMENT, "definitionsById", context));
  }
  const size = mapSize.call(value);
  if (size > context.remaining) fail(E.PAYLOAD_TOO_LARGE, "定义目录过大", { field: "definitionsById" });
  if (Reflect.ownKeys(value).length) fail(E.INVALID_ARGUMENT, "定义目录不能包含额外属性", { field: "definitionsById" });
  const entries = [];
  mapForEach.call(value, (definition, key) => { entries.push([key, definition]); });
  return entries;
}

function readDefinitionCatalog(value, context) {
  const catalog = Object.create(null);
  for (const [key, definition] of readCatalogEntries(value, context)) {
    checkId(key, "definitionsById", E.INVALID_ARGUMENT, L.definitionIdLength);
    spend(context, key.length + 1, "definitionsById");
    catalog[key] = readDefinition(definition, key, context);
  }
  return catalog;
}

/** 空白标签视为缺失；非空但违反命名规则的标签由 buildInstance 显式拒绝，不静默换名。 */
function legacyName(definition, definitionId) {
  return [definition.shortName, definition.name].find((label) => label?.trim()) ?? definitionId;
}

/**
 * 把 schema 0 的 activeIds + settingsByDefinitionId 迁移为 v1 集合。
 * 与 app.js 现有恢复逻辑一致，settings 是顶层浅合并，旧值整体覆盖同名默认值。
 * 没有旧设置条目的定义直接使用默认值。
 * @param {readonly string[]} activeIds
 * @param {Record<string, object>} settingsByDefinitionId
 * @param {Record<string, object> | Map<string, object>} definitionsById
 * @returns {Readonly<{ collection: object, warnings: readonly Readonly<{ code: "UNAVAILABLE_DEFINITION", definitionId: string, message: string }>[] }>}
 */
export function migrateLegacyIndicatorState(activeIds, settingsByDefinitionId, definitionsById) {
  return guarded(() => {
    const context = createContext();
    const ids = readActiveIds(activeIds, context);
    const legacySettings = readLegacySettings(settingsByDefinitionId, context);
    const catalog = readDefinitionCatalog(definitionsById, context);
    rejectProxies(context, E.INVALID_ARGUMENT);
    const instances = [];
    const warnings = [];
    for (const definitionId of ids) {
      const definition = catalog[definitionId];
      if (!definition) {
        warnings.push(Object.freeze({ code: "UNAVAILABLE_DEFINITION", definitionId, message: `指标定义“${definitionId}”不可用，已跳过` }));
        continue;
      }
      instances.push(buildInstance({
        id: `${LEGACY_ID_PREFIX}${definitionId}`,
        definitionId,
        name: legacyName(definition, definitionId),
        settings: { ...definition.defaults, ...legacySettings[definitionId] },
      }, createContext(), `instances[${instances.length}]`));
    }
    return Object.freeze({ collection: buildCollection(instances), warnings: Object.freeze(warnings) });
  }, E.INVALID_ARGUMENT, "旧指标状态无法读取");
}

/** 规范序列化：相同逻辑内容总是产生相同字节，与输入的键顺序无关。 */
export function serializeIndicatorInstanceCollection(collection) {
  return serializeCollection(normalizeIndicatorInstanceCollection(collection));
}

for (const fn of [
  normalizeIndicatorInstance, createIndicatorInstance, normalizeIndicatorInstanceCollection, createIndicatorInstanceCollection,
  addIndicatorInstance, duplicateIndicatorInstance, renameIndicatorInstance, replaceIndicatorInstanceSettings,
  removeIndicatorInstance, moveIndicatorInstance, getIndicatorInstance, listIndicatorInstances,
  migrateLegacyIndicatorState, serializeIndicatorInstanceCollection,
]) Object.freeze(fn);
