/**
 * Northstar watchlist domain (schema version 1).
 *
 * 有序自选列表的纯领域逻辑：校验、规范化，以及不可变的新增 / 删除 / 移动。
 * 模块无 DOM、window、存储、时钟、随机数、网络或控制台访问。
 *
 * Watchlist v1:  { version: 1, entries: WatchlistEntry[] }
 * Entry:         { code, providerCode?, name, exchange, type?, aliases? }
 *
 * 规则：
 * - code 是区分大小写的服务端 / catalog 标识；只去掉首尾空白，不做任何代码转换，
 *   且内部不得含空白。providerCode 与 code 相同时省略。
 * - 所有文本字段先去掉首尾空白，再校验长度、控制字符与孤立代理项。
 *   可选字段（providerCode、type、aliases）去空白后为空串视为未提供。
 * - 只保存安全的品种元数据；报价（price、change 等）与其它未知字段一律丢弃，
 *   丢弃时不读取其值。未知字段若是访问器或 symbol 键则整体拒绝。
 * - 输入必须是普通对象 / 普通数组（自有数据属性）；访问器、symbol 键、非普通原型、
 *   数组空洞或额外属性一律拒绝，且不会调用任何 getter。数量上限在读取元素前检查。
 * - 重复 code 拒绝，不做静默去重。
 * - 每个操作都会完整校验传入的 watchlist，从不修改参数，返回深冻结、与调用方
 *   无共享引用的新值。错误使用 WatchlistError 显式抛出。
 */

export const WATCHLIST_VERSION = 1;
export const WATCHLIST_LIMIT = 100;

/** 文本字段最大长度（UTF-16 code units，去除首尾空白之后）。 */
export const WATCHLIST_FIELD_LIMITS = Object.freeze({
  code: 32,
  providerCode: 32,
  name: 120,
  exchange: 32,
  type: 32,
  aliases: 200,
});

/**
 * Codes:
 * - INVALID_WATCHLIST    watchlist 不是合法的 v1 结构
 * - UNSUPPORTED_VERSION  watchlist.version 是整数但不是 1
 * - INVALID_ENTRY        条目字段缺失、访问器或取值非法
 * - INVALID_ARGUMENT     code、目标位置等独立参数不合法
 * - DUPLICATE_CODE       code 已在列表中
 * - NOT_FOUND            指定 code 不在列表中
 * - OUT_OF_RANGE         移动目标超出列表边界
 * - CAPACITY_EXCEEDED    条目数量超过 WATCHLIST_LIMIT
 */
export const WATCHLIST_ERRORS = Object.freeze({
  INVALID_WATCHLIST: "INVALID_WATCHLIST",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  INVALID_ENTRY: "INVALID_ENTRY",
  INVALID_ARGUMENT: "INVALID_ARGUMENT",
  DUPLICATE_CODE: "DUPLICATE_CODE",
  NOT_FOUND: "NOT_FOUND",
  OUT_OF_RANGE: "OUT_OF_RANGE",
  CAPACITY_EXCEEDED: "CAPACITY_EXCEEDED",
});

export class WatchlistError extends Error {
  /**
   * @param {keyof typeof WATCHLIST_ERRORS} code
   * @param {string} message
   * @param {{ field?: string, index?: number, code?: string }} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = "WatchlistError";
    Object.defineProperty(this, "code", { value: code, enumerable: true });
    Object.defineProperty(this, "details", { value: Object.freeze({ ...details }), enumerable: true });
  }
}

const E = WATCHLIST_ERRORS;
const L = WATCHLIST_FIELD_LIMITS;
const ENTRY_FIELDS = ["code", "providerCode", "name", "exchange", "type", "aliases"];
const WATCHLIST_FIELDS = ["version", "entries"];
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const WHITESPACE = /\s/;

const fail = (code, message, details) => { throw new WatchlistError(code, message, details); };

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * 读取已知字段的自有数据属性；未知字符串键的数据属性被丢弃（不读取其值）。
 * symbol 键与任何访问器（包括未知键上的）直接拒绝，因此 getter 永远不会执行。
 */
function readFields(value, allowed, code, label) {
  if (!isPlainObject(value)) fail(code, `${label}必须是普通对象`, { field: label });
  const fields = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") fail(code, `${label}不能包含 symbol 键`, { field: "<symbol>" });
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, "value")) fail(code, `${label}字段必须是数据属性`, { field: key });
    if (allowed.includes(key) && descriptor.value !== undefined) fields[key] = descriptor.value;
  }
  return fields;
}

/** 读取无空洞、无额外属性的普通数组；超过上限时在读取元素前拒绝。 */
function readArray(value, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) fail(E.INVALID_WATCHLIST, `${label}必须是数组`, { field: label });
  // 数组的 length 始终是自有数据属性，读取它不会触发访问器。
  const { length } = value;
  if (length > WATCHLIST_LIMIT) fail(E.CAPACITY_EXCEEDED, `自选列表最多 ${WATCHLIST_LIMIT} 个品种`, { field: label });
  if (Reflect.ownKeys(value).length !== length + 1) fail(E.INVALID_WATCHLIST, `${label}不能包含空洞或额外属性`, { field: label });
  const items = new Array(length);
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, "value")) fail(E.INVALID_WATCHLIST, `${label}元素必须是数据属性`, { field: label, index });
    items[index] = descriptor.value;
  }
  return items;
}

/** 去除首尾空白并校验；返回规范文本，`optional` 时空串返回 undefined。 */
function checkText(value, field, code, { optional = false, identifier = false } = {}) {
  const max = L[field];
  if (typeof value !== "string") fail(code, `${field} 必须是字符串`, { field });
  const text = value.trim();
  if (!text) {
    if (optional) return undefined;
    fail(code, `${field} 不能为空`, { field });
  }
  if (text.length > max) fail(code, `${field} 不能超过 ${max} 个字符`, { field });
  if (CONTROL_CHARS.test(text)) fail(code, `${field} 不能包含控制字符`, { field });
  if (LONE_SURROGATE.test(text)) fail(code, `${field} 不能包含孤立代理项`, { field });
  if (identifier && WHITESPACE.test(text)) fail(code, `${field} 不能包含空白`, { field });
  return text;
}

function buildEntry(value, index) {
  const label = index === undefined ? "条目" : `第 ${index + 1} 个条目`;
  const raw = readFields(value, ENTRY_FIELDS, E.INVALID_ENTRY, label);
  if (!("code" in raw)) fail(E.INVALID_ENTRY, `${label}缺少 code`, { field: "code", index });
  if (!("name" in raw)) fail(E.INVALID_ENTRY, `${label}缺少 name`, { field: "name", index });
  if (!("exchange" in raw)) fail(E.INVALID_ENTRY, `${label}缺少 exchange`, { field: "exchange", index });
  const code = checkText(raw.code, "code", E.INVALID_ENTRY, { identifier: true });
  const providerCode = "providerCode" in raw ? checkText(raw.providerCode, "providerCode", E.INVALID_ENTRY, { optional: true, identifier: true }) : undefined;
  const name = checkText(raw.name, "name", E.INVALID_ENTRY);
  const exchange = checkText(raw.exchange, "exchange", E.INVALID_ENTRY);
  const type = "type" in raw ? checkText(raw.type, "type", E.INVALID_ENTRY, { optional: true }) : undefined;
  const aliases = "aliases" in raw ? checkText(raw.aliases, "aliases", E.INVALID_ENTRY, { optional: true }) : undefined;
  // 固定字段顺序，可选字段缺失时不出现。
  const entry = { code };
  if (providerCode !== undefined && providerCode !== code) entry.providerCode = providerCode;
  entry.name = name;
  entry.exchange = exchange;
  if (type !== undefined) entry.type = type;
  if (aliases !== undefined) entry.aliases = aliases;
  return Object.freeze(entry);
}

/** `entries` 必须是本模块新建的规范条目数组。 */
const buildWatchlist = (entries) => Object.freeze({ version: WATCHLIST_VERSION, entries: Object.freeze(entries) });

/** 把 Proxy 陷阱等抛出的非 WatchlistError 统一为显式错误，不读取其内容。 */
function guarded(fn, code, message) {
  try { return fn(); } catch (error) {
    if (error instanceof WatchlistError) throw error;
    throw new WatchlistError(code, message);
  }
}

function normalizeEntries(items) {
  const entries = new Array(items.length);
  const seen = new Set();
  for (let index = 0; index < items.length; index += 1) {
    const entry = buildEntry(items[index], index);
    if (seen.has(entry.code)) fail(E.DUPLICATE_CODE, `品种“${entry.code}”重复`, { field: "code", index, code: entry.code });
    seen.add(entry.code);
    entries[index] = entry;
  }
  return entries;
}

/**
 * 严格校验并返回深冻结的规范 watchlist。
 * @param {unknown} value
 * @returns {Readonly<{ version: 1, entries: readonly Readonly<object>[] }>}
 */
export function normalizeWatchlist(value) {
  return guarded(() => {
    const raw = readFields(value, WATCHLIST_FIELDS, E.INVALID_WATCHLIST, "watchlist ");
    if (raw.version !== WATCHLIST_VERSION) {
      if (Number.isSafeInteger(raw.version)) fail(E.UNSUPPORTED_VERSION, `不支持的自选列表版本 ${raw.version}`, { field: "version" });
      fail(E.INVALID_WATCHLIST, "watchlist.version 必须是整数 1", { field: "version" });
    }
    if (!("entries" in raw)) fail(E.INVALID_WATCHLIST, "watchlist 缺少 entries", { field: "entries" });
    return buildWatchlist(normalizeEntries(readArray(raw.entries, "entries")));
  }, E.INVALID_WATCHLIST, "watchlist 无法读取");
}

/**
 * 校验单个条目（例如来自品种 catalog 或搜索结果），返回深冻结的规范条目。
 * 报价与其它未知字段会被丢弃。
 */
export function normalizeWatchlistEntry(value) {
  return guarded(() => buildEntry(value), E.INVALID_ENTRY, "条目无法读取");
}

/** 由条目数组创建 watchlist；默认空列表。 */
export function createWatchlist(entries = []) {
  return guarded(() => buildWatchlist(normalizeEntries(readArray(entries, "entries"))), E.INVALID_WATCHLIST, "entries 无法读取");
}

/** 首次运行的默认列表：保持原有 10 个品种、顺序与元数据。 */
export const DEFAULT_WATCHLIST = createWatchlist([
  { code: "NVDA", name: "NVIDIA Corporation", exchange: "NASDAQ", type: "股票" },
  { code: "QQQ", name: "Invesco QQQ Trust", exchange: "NASDAQ", type: "ETF" },
  { code: "SPY", name: "SPDR S&P 500 ETF", exchange: "NYSE ARCA", type: "ETF" },
  { code: "TSLA", name: "Tesla, Inc.", exchange: "NASDAQ", type: "股票" },
  { code: "AAPL", name: "Apple Inc.", exchange: "NASDAQ", type: "股票" },
  { code: "CL=F", name: "WTI Crude Oil Futures", exchange: "NYMEX", type: "商品期货", aliases: "原油 石油 美油 WTI crude oil" },
  { code: "BZ=F", name: "Brent Crude Oil Futures", exchange: "NYMEX", type: "商品期货", aliases: "布伦特原油 Brent oil" },
  { code: "GC=F", name: "Gold Futures", exchange: "COMEX", type: "商品期货", aliases: "黄金 金 Gold" },
  { code: "SI=F", name: "Silver Futures", exchange: "COMEX", type: "商品期货", aliases: "白银 Silver" },
  { code: "NG=F", name: "Natural Gas Futures", exchange: "NYMEX", type: "商品期货", aliases: "天然气 Natural Gas" },
]);

/** 返回默认列表（已深冻结，可安全共享）。 */
export function createDefaultWatchlist() {
  return DEFAULT_WATCHLIST;
}

function checkCode(code) {
  return guarded(() => checkText(code, "code", E.INVALID_ARGUMENT, { identifier: true }), E.INVALID_ARGUMENT, "code 参数不合法");
}

function indexOfCode(entries, code) {
  for (let index = 0; index < entries.length; index += 1) if (entries[index].code === code) return index;
  return -1;
}

/** 列表中的 code（按顺序，冻结数组）。 */
export function watchlistCodes(watchlist) {
  return Object.freeze(normalizeWatchlist(watchlist).entries.map((entry) => entry.code));
}

/** code 是否已在列表中（区分大小写，只去首尾空白）。 */
export function hasWatchlistEntry(watchlist, code) {
  return indexOfCode(normalizeWatchlist(watchlist).entries, checkCode(code)) !== -1;
}

/**
 * 在末尾追加条目。已存在相同 code 时抛出 DUPLICATE_CODE（列表不变）；
 * 已满时抛出 CAPACITY_EXCEEDED。
 */
export function addWatchlistEntry(watchlist, entry) {
  const current = normalizeWatchlist(watchlist);
  const next = normalizeWatchlistEntry(entry);
  if (indexOfCode(current.entries, next.code) !== -1) fail(E.DUPLICATE_CODE, `“${next.code}”已在自选列表中`, { field: "code", code: next.code });
  if (current.entries.length >= WATCHLIST_LIMIT) fail(E.CAPACITY_EXCEEDED, `自选列表最多 ${WATCHLIST_LIMIT} 个品种`, { field: "entries" });
  return buildWatchlist([...current.entries, next]);
}

/** 删除指定 code；不存在时抛出 NOT_FOUND。 */
export function removeWatchlistEntry(watchlist, code) {
  const current = normalizeWatchlist(watchlist);
  const target = checkCode(code);
  const index = indexOfCode(current.entries, target);
  if (index === -1) fail(E.NOT_FOUND, `“${target}”不在自选列表中`, { field: "code", code: target });
  return buildWatchlist(current.entries.filter((_, itemIndex) => itemIndex !== index));
}

/**
 * 把指定 code 移动到 toIndex（0 ≤ toIndex < length）。
 * 越界抛出 OUT_OF_RANGE；toIndex 等于当前位置时返回等价的新规范值。
 */
export function moveWatchlistEntry(watchlist, code, toIndex) {
  const current = normalizeWatchlist(watchlist);
  const target = checkCode(code);
  if (!Number.isSafeInteger(toIndex)) fail(E.INVALID_ARGUMENT, "toIndex 必须是整数", { field: "toIndex" });
  const from = indexOfCode(current.entries, target);
  if (from === -1) fail(E.NOT_FOUND, `“${target}”不在自选列表中`, { field: "code", code: target });
  if (toIndex < 0 || toIndex >= current.entries.length) fail(E.OUT_OF_RANGE, "已到达列表边界", { field: "toIndex", index: toIndex });
  const entries = [...current.entries];
  const [moved] = entries.splice(from, 1);
  entries.splice(toIndex, 0, moved);
  return buildWatchlist(entries);
}

for (const fn of [normalizeWatchlist, normalizeWatchlistEntry, createWatchlist, createDefaultWatchlist, watchlistCodes, hasWatchlistEntry, addWatchlistEntry, removeWatchlistEntry, moveWatchlistEntry]) Object.freeze(fn);
