/**
 * Northstar main-chart price alerts.
 *
 * 把 alert-registry.js 中 kind="price" 的告警实例连接到价格条件：来源引用编码/解析、
 * 规则构建、重复检测、规则视图/状态/筛选、评估样本选择与条件计算，以及条件/目标价编辑。
 * 纯逻辑：无 DOM、存储、时钟、随机数、网络或控制台访问；id 与时间全部由调用方提供。
 *
 * 来源引用（sourceRef）：`price:v1:<condition>:<canonical-target>`
 * - condition ∈ crossing_up / crossing_down / above / below
 * - target 是 (0, 1e9] 内、最多 6 位小数的有限数；规范十进制写法无指数、无前导加号、
 *   无多余前导零，也无末尾零（例如 "123.45"、"0.5"、"100"）。解析只接受规范写法。
 *
 * 条件（evaluated close 为当前评估 K 线收盘价，previous close 为其前一根）：
 * - above          current > target（电平条件，等于目标价不算高于）
 * - below          current < target
 * - crossing_up    previous < target && current >= target
 * - crossing_down  previous > target && current <= target
 * 穿越必须有真实的跨越；新建时已位于一侧不会仅因此触发。
 *
 * 样本（不读取未来 K 线）：
 * - immediate  current = 最后一根，previous = 倒数第二根
 * - bar_close  current = 倒数第二根（已收盘），previous = 倒数第三根
 * K 线不足、收盘价非有限或时间非法时返回 null，调用方跳过本次评估。
 */

import { ALERT_FREQUENCIES, ALERT_CONFIRMATIONS, ALERT_LIMITS } from "./alert-policy.js";
import { ALERT_REGISTRY_FIELD_LIMITS, ALERT_REGISTRY_VERSION, addAlert, listAlerts, normalizeAlertDefinition, normalizeAlertRegistry } from "./alert-registry.js";

export const PRICE_ALERT_SOURCE_PREFIX = "price:v1:";
export const PRICE_ALERT_CONDITIONS = Object.freeze(["crossing_up", "crossing_down", "above", "below"]);
export const PRICE_ALERT_CONDITION_LABELS = Object.freeze({ crossing_up: "向上穿越", crossing_down: "向下穿越", above: "高于", below: "低于" });
export const PRICE_ALERT_MAX_TARGET = 1e9;
export const PRICE_ALERT_MAX_DECIMALS = 6;
export const PRICE_ALERT_INDICATOR_LABEL = "价格";

/** 状态值与脚本规则一致（见 alert-manager.js），source_missing 表示来源引用无法解析。 */
export const PRICE_ALERT_STATUSES = Object.freeze({
  EXPIRED: "expired",
  PAUSED: "paused",
  SOURCE_MISSING: "source_missing",
  WAITING_SERIES: "waiting_series",
  WAITING_DATA: "waiting_data",
  ACTIVE: "active",
});

export const PRICE_ALERT_STATUS_LABELS = Object.freeze({
  expired: "已到期",
  paused: "已暂停",
  source_missing: "价格条件无效",
  waiting_series: "等待对应图表",
  waiting_data: "等待行情",
  active: "监控中",
});

/**
 * Codes:
 * - INVALID_INPUT  参数不是普通对象、含访问器/未知字段或取值非法
 * - DUPLICATE      同品种、周期、条件与目标价的价格规则已存在
 * - NOT_FOUND      指定 id 不存在
 * - NOT_PRICE      指定规则不是可解析的价格规则
 */
export class PriceAlertError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "PriceAlertError";
    Object.defineProperty(this, "code", { value: code, enumerable: true });
    Object.defineProperty(this, "details", { value: Object.freeze({ ...details }), enumerable: true });
  }
}

const L = ALERT_REGISTRY_FIELD_LIMITS;
const CONTROL_CHARS_GLOBAL = /[\u0000-\u001f\u007f]/g;
const SOURCE_REF_PATTERN = /^price:v1:(crossing_up|crossing_down|above|below):((?:0|[1-9][0-9]{0,9})(?:\.[0-9]{0,5}[1-9])?)$/;
const INPUT_PATTERN = /^([0-9]{1,10})(?:\.([0-9]{1,12}))?$/;
const RULE_KEYS = ["id", "symbol", "timeframe", "condition", "target", "title", "message", "frequency", "confirmation", "enabled", "expiresAt", "now"];
const EDIT_KEYS = ["condition", "target", "title", "message", "frequency", "confirmation", "enabled", "expiresAt"];
const SOURCE_KEYS = ["condition", "target"];
const SERIES_KEYS = ["symbol", "timeframe", "condition", "target"];
const CONTEXT_KEYS = ["asOf", "symbol", "timeframe", "dataReady"];

const fail = (code, message, details) => { throw new PriceAlertError(code, message, details); };

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * 读取普通对象中允许的自有数据属性；未知键、symbol 键与访问器直接拒绝，
 * 因此恶意 getter 永远不会执行。缺失字段为 undefined。
 */
function readObject(value, keys, label) {
  if (!isPlainObject(value)) fail("INVALID_INPUT", `${label}必须是普通对象`, { field: label });
  const out = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string" || !keys.includes(key)) fail("INVALID_INPUT", `${label}包含不支持的字段`, { field: typeof key === "string" ? key : "<symbol>" });
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!Object.hasOwn(descriptor, "value")) fail("INVALID_INPUT", `${label}.${key} 必须是数据属性`, { field: key });
    out[key] = descriptor.value;
  }
  return out;
}

/** 安全读取对象自有数据属性；访问器或缺失返回 undefined，不调用 getter，从不抛错。 */
function peekOwn(value, key) {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined;
  let descriptor;
  try { descriptor = Object.getOwnPropertyDescriptor(value, key); } catch { return undefined; }
  return descriptor && Object.hasOwn(descriptor, "value") ? descriptor.value : undefined;
}

const isCondition = (value) => typeof value === "string" && PRICE_ALERT_CONDITIONS.includes(value);

/**
 * 返回目标价的规范十进制字符串；不是 (0, 1e9] 内且最多 6 位小数的有限数时返回 null。
 * 从不抛错。0.1 + 0.2 这类浮点误差值超过 6 位小数，同样返回 null。
 */
export function canonicalPriceTarget(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > PRICE_ALERT_MAX_TARGET) return null;
  const fixed = value.toFixed(PRICE_ALERT_MAX_DECIMALS);
  if (Number(fixed) !== value) return null;
  return fixed.replace(/\.?0+$/, "");
}

/** 把数值按 decimals（0～6）位小数四舍五入为合法目标价；结果非法时返回 null，从不抛错。 */
export function roundPriceTarget(value, decimals) {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > PRICE_ALERT_MAX_DECIMALS) return null;
  const rounded = Number(value.toFixed(decimals));
  return canonicalPriceTarget(rounded) === null ? null : rounded;
}

/**
 * 解析用户输入的目标价文本（允许首尾空白与末尾零，例如 "123.4500"）。
 * 不接受符号、指数、千分位或超过 6 位有效小数；非法时返回 null，从不抛错。
 */
export function parsePriceTargetInput(text) {
  if (typeof text !== "string" || text.length > 40) return null;
  const match = INPUT_PATTERN.exec(text.trim());
  if (!match) return null;
  const fraction = (match[2] || "").replace(/0+$/, "");
  if (fraction.length > PRICE_ALERT_MAX_DECIMALS) return null;
  const value = Number(fraction ? `${match[1]}.${fraction}` : match[1]);
  return canonicalPriceTarget(value) === null ? null : value;
}

/** 编码来源引用 { condition, target }；非法时抛出 PriceAlertError。 */
export function encodePriceAlertSourceRef(input) {
  const raw = readObject(input, SOURCE_KEYS, "source");
  if (!isCondition(raw.condition)) fail("INVALID_INPUT", `condition 必须是 ${PRICE_ALERT_CONDITIONS.join(" / ")} 之一`, { field: "condition" });
  const canonical = canonicalPriceTarget(raw.target);
  if (canonical === null) fail("INVALID_INPUT", `目标价必须大于 0、不超过 ${PRICE_ALERT_MAX_TARGET} 且最多 ${PRICE_ALERT_MAX_DECIMALS} 位小数`, { field: "target" });
  return `${PRICE_ALERT_SOURCE_PREFIX}${raw.condition}:${canonical}`;
}

/** 解析来源引用；只接受规范写法，任何非法输入返回 null，从不抛错。 */
export function parsePriceAlertSourceRef(sourceRef) {
  if (typeof sourceRef !== "string" || sourceRef.length > L.sourceRef) return null;
  const match = SOURCE_REF_PATTERN.exec(sourceRef);
  if (!match) return null;
  const target = Number(match[2]);
  if (canonicalPriceTarget(target) !== match[2]) return null;
  return Object.freeze({ condition: match[1], target, canonicalTarget: match[2] });
}

const cleanText = (value, max, pattern) => (typeof value === "string" ? value.replace(pattern, " ").trim().slice(0, max).trim() : "");

/** 默认标题，例如 “NVDA 向上穿越 123.45”。 */
export function defaultPriceAlertTitle(symbol, condition, target) {
  const canonical = canonicalPriceTarget(target);
  const label = isCondition(condition) ? PRICE_ALERT_CONDITION_LABELS[condition] : "";
  return `${typeof symbol === "string" ? symbol : ""} ${label} ${canonical ?? ""}`.replace(/\s+/g, " ").trim().slice(0, L.title);
}

/**
 * 构建一个新的价格告警定义（未加入 registry）。
 * input = { id, symbol, timeframe, condition, target, title?, message?, frequency, confirmation,
 *           enabled, expiresAt, now }；title 为空时使用默认标题。
 * 完整字段校验由 normalizeAlertDefinition 完成；失败抛出 PriceAlertError 或 AlertRegistryError。
 */
export function buildPriceAlertRule(input) {
  const raw = readObject(input, RULE_KEYS, "rule");
  if (!Number.isSafeInteger(raw.now) || raw.now < 0 || raw.now > ALERT_LIMITS.maxEpochMs) fail("INVALID_INPUT", "now 必须是非负安全整数毫秒时间戳", { field: "now" });
  if (!ALERT_FREQUENCIES.includes(raw.frequency)) fail("INVALID_INPUT", "频率无效", { field: "frequency" });
  if (!ALERT_CONFIRMATIONS.includes(raw.confirmation)) fail("INVALID_INPUT", "确认方式无效", { field: "confirmation" });
  const sourceRef = encodePriceAlertSourceRef({ condition: raw.condition, target: raw.target });
  const title = cleanText(raw.title, L.title, CONTROL_CHARS_GLOBAL) || defaultPriceAlertTitle(raw.symbol, raw.condition, raw.target);
  return normalizeAlertDefinition({
    id: raw.id,
    kind: "price",
    sourceRef,
    symbol: raw.symbol,
    timeframe: raw.timeframe,
    title,
    message: raw.message === undefined ? "" : raw.message,
    enabled: raw.enabled,
    frequency: raw.frequency,
    confirmation: raw.confirmation,
    expiresAt: raw.expiresAt,
    createdAt: raw.now,
    updatedAt: raw.now,
  });
}

/**
 * 查找与 { symbol, timeframe, condition, target } 完全相同的价格规则（含暂停与到期），
 * 可用 excludeId 排除正在编辑的规则本身。找不到返回 null。
 */
export function findDuplicatePriceAlert(registry, query, excludeId = null) {
  const raw = readObject(query, SERIES_KEYS, "query");
  const sourceRef = encodePriceAlertSourceRef({ condition: raw.condition, target: raw.target });
  const { alerts } = normalizeAlertRegistry(registry);
  return alerts.find((alert) => alert.kind === "price" && alert.id !== excludeId && alert.symbol === raw.symbol && alert.timeframe === raw.timeframe && alert.sourceRef === sourceRef) || null;
}

/** 追加价格规则；完全相同的规则已存在时抛出 DUPLICATE。返回新 registry，从不修改参数。 */
export function addPriceAlert(registry, rule) {
  const definition = normalizeAlertDefinition(rule);
  const source = definition.kind === "price" ? parsePriceAlertSourceRef(definition.sourceRef) : null;
  if (!source) fail("NOT_PRICE", "规则不是有效的价格告警", { field: "sourceRef" });
  const duplicate = findDuplicatePriceAlert(registry, { symbol: definition.symbol, timeframe: definition.timeframe, condition: source.condition, target: source.target });
  if (duplicate) fail("DUPLICATE", `已存在相同的价格告警：${duplicate.title}`, { id: duplicate.id });
  return addAlert(registry, definition);
}

/**
 * 价格条件/目标价与通用字段编辑。form = { condition, target, title, message, frequency,
 * confirmation, enabled, expiresAt }。在新建的 registry 中恰好替换一个定义（保留 id 与位置），
 * 再交给 normalizeAlertRegistry 完整校验。没有变化时返回 null。
 * 条件或目标价改变后若与另一条规则完全重复，抛出 DUPLICATE。
 * @returns {{ registry, sourceChanged: boolean } | null}
 */
export function editPriceAlertRule(registry, id, form, updatedAt) {
  const { alerts } = normalizeAlertRegistry(registry);
  const raw = readObject(form, EDIT_KEYS, "form");
  if (!Number.isSafeInteger(updatedAt) || updatedAt < 0 || updatedAt > ALERT_LIMITS.maxEpochMs) fail("INVALID_INPUT", "updatedAt 必须是非负安全整数毫秒时间戳", { field: "updatedAt" });
  const index = alerts.findIndex((alert) => alert.id === id);
  if (index < 0) fail("NOT_FOUND", `告警“${String(id)}”不存在`, { field: "id" });
  const current = alerts[index];
  if (current.kind !== "price" || !parsePriceAlertSourceRef(current.sourceRef)) fail("NOT_PRICE", "规则不是有效的价格告警", { field: "sourceRef" });
  const sourceRef = encodePriceAlertSourceRef({ condition: raw.condition, target: raw.target });
  const title = typeof raw.title === "string" ? raw.title.trim() : raw.title;
  const next = { ...current, sourceRef, title, message: raw.message, frequency: raw.frequency, confirmation: raw.confirmation, enabled: raw.enabled, expiresAt: raw.expiresAt };
  const keys = ["sourceRef", "title", "message", "frequency", "confirmation", "enabled", "expiresAt"];
  if (keys.every((key) => next[key] === current[key])) return null;
  const sourceChanged = sourceRef !== current.sourceRef;
  if (sourceChanged) {
    const duplicate = findDuplicatePriceAlert({ version: ALERT_REGISTRY_VERSION, alerts: alerts.slice() }, { symbol: current.symbol, timeframe: current.timeframe, condition: raw.condition, target: raw.target }, current.id);
    if (duplicate) fail("DUPLICATE", `已存在相同的价格告警：${duplicate.title}`, { id: duplicate.id });
  }
  if (sourceChanged) {
    // 条件/目标价变化必须严格推进 updatedAt，保证修订/历史键随之改变（即使时钟处于同一毫秒）。
    if (current.updatedAt >= ALERT_LIMITS.maxEpochMs) fail("INVALID_INPUT", "updatedAt 已达上限，无法为条件或目标价变更推进修订时间", { field: "updatedAt" });
    next.updatedAt = Math.max(updatedAt, current.updatedAt + 1);
  } else {
    next.updatedAt = Math.max(updatedAt, current.updatedAt);
  }
  const list = alerts.slice();
  list[index] = next;
  return Object.freeze({ registry: normalizeAlertRegistry({ version: ALERT_REGISTRY_VERSION, alerts: list }), sourceChanged });
}

/** 规则卡片视图：{ condition, target, canonicalTarget, conditionLabel, description }；无法解析返回 null。 */
export function priceAlertRuleView(alert) {
  const kind = peekOwn(alert, "kind"), sourceRef = peekOwn(alert, "sourceRef");
  const source = kind === "price" ? parsePriceAlertSourceRef(sourceRef) : null;
  if (!source) return null;
  const conditionLabel = PRICE_ALERT_CONDITION_LABELS[source.condition];
  return Object.freeze({ ...source, conditionLabel, description: `${conditionLabel} ${source.canonicalTarget}` });
}

/**
 * context = { asOf, symbol, timeframe, dataReady }，symbol/timeframe 为主图当前序列。
 * 优先级：expired → paused → source_missing → waiting_series → waiting_data → active。
 */
export function priceAlertRuleStatus(alert, context) {
  const raw = readObject(context, CONTEXT_KEYS, "context");
  if (!Number.isSafeInteger(raw.asOf) || raw.asOf < 0) fail("INVALID_INPUT", "asOf 必须是非负安全整数毫秒时间戳", { field: "asOf" });
  const definition = normalizeAlertDefinition(alert);
  const S = PRICE_ALERT_STATUSES;
  if (definition.expiresAt !== null && raw.asOf >= definition.expiresAt) return S.EXPIRED;
  if (!definition.enabled) return S.PAUSED;
  if (!priceAlertRuleView(definition)) return S.SOURCE_MISSING;
  if (definition.symbol !== raw.symbol || definition.timeframe !== raw.timeframe) return S.WAITING_SERIES;
  if (raw.dataReady !== true) return S.WAITING_DATA;
  return S.ACTIVE;
}

/**
 * 返回本次应评估的价格规则：已启用、未到期（registry 语义）、品种与周期匹配且来源引用可解析。
 * 每项为 { alert, source }，保持 registry 顺序。
 */
export function selectEvaluablePriceAlerts(registry, { asOf, symbol, timeframe }) {
  if (typeof symbol !== "string" || typeof timeframe !== "string" || !symbol || !timeframe) return Object.freeze([]);
  const out = [];
  for (const alert of listAlerts(registry, { kind: "price", enabled: true, asOf })) {
    if (alert.symbol !== symbol || alert.timeframe !== timeframe) continue;
    const source = parsePriceAlertSourceRef(alert.sourceRef);
    if (source) out.push(Object.freeze({ alert, source }));
  }
  return Object.freeze(out);
}

/**
 * 主图价格线：已启用且品种/周期匹配的价格规则 { id, target, condition, expiresAt }（不含到期过滤，
 * 由调用方按当前时间判定，便于按 registry 缓存）。
 */
export function listPriceAlertLines(registry, { symbol, timeframe }) {
  if (typeof symbol !== "string" || typeof timeframe !== "string" || !symbol || !timeframe) return Object.freeze([]);
  const out = [];
  for (const alert of listAlerts(registry, { kind: "price", enabled: true, includeExpired: true })) {
    if (alert.symbol !== symbol || alert.timeframe !== timeframe) continue;
    const source = parsePriceAlertSourceRef(alert.sourceRef);
    if (source) out.push(Object.freeze({ id: alert.id, target: source.target, condition: source.condition, expiresAt: alert.expiresAt }));
  }
  return Object.freeze(out);
}

function barTimeOf(value) {
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0 && value <= ALERT_LIMITS.maxEpochMs ? value : null;
  if (value === null || typeof value !== "object") return null;
  let time;
  try { time = Date.prototype.getTime.call(value); } catch { return null; }
  return Number.isSafeInteger(time) && time >= 0 && time <= ALERT_LIMITS.maxEpochMs ? time : null;
}

function readBar(bars, index) {
  const bar = peekOwn(bars, String(index));
  if (bar === null || typeof bar !== "object") return null;
  const close = peekOwn(bar, "close"), time = barTimeOf(peekOwn(bar, "time"));
  if (typeof close !== "number" || !Number.isFinite(close) || time === null) return null;
  return { close, time };
}

/**
 * 选择评估样本，只读取 previous 与 current 两根 K 线。
 * bars 为按时间升序的 K 线数组（{ time: Date | epoch-ms, close }），只读取自有数据属性。
 * @returns {{ currentIndex, previousIndex, currentClose, previousClose, barTime } | null}
 */
export function selectPriceAlertSample(bars, confirmation) {
  if (!Array.isArray(bars) || !ALERT_CONFIRMATIONS.includes(confirmation)) return null;
  const length = bars.length;
  const currentIndex = confirmation === "bar_close" ? length - 2 : length - 1;
  const previousIndex = currentIndex - 1;
  if (previousIndex < 0) return null;
  const current = readBar(bars, currentIndex), previous = readBar(bars, previousIndex);
  if (!current || !previous || previous.time >= current.time) return null;
  return Object.freeze({ currentIndex, previousIndex, currentClose: current.close, previousClose: previous.close, barTime: current.time });
}

/** 计算条件；任一价格非有限或条件非法时返回 null（evaluateAlert 视为条件不成立）。 */
export function computePriceAlertCondition(condition, target, previousClose, currentClose) {
  if (!isCondition(condition) || canonicalPriceTarget(target) === null) return null;
  if (typeof currentClose !== "number" || !Number.isFinite(currentClose)) return null;
  if (condition === "above") return currentClose > target;
  if (condition === "below") return currentClose < target;
  if (typeof previousClose !== "number" || !Number.isFinite(previousClose)) return null;
  if (condition === "crossing_up") return previousClose < target && currentClose >= target;
  return previousClose > target && currentClose <= target;
}

/**
 * 为一条价格规则构建 evaluateAlert 样本：{ sample, barTime, currentClose, previousClose }。
 * 规则来源无效或 K 线不足时返回 null。
 */
export function buildPriceAlertSample(alert, bars, evaluatedAt) {
  const definition = normalizeAlertDefinition(alert);
  const source = priceAlertRuleView(definition);
  if (!source) return null;
  const picked = selectPriceAlertSample(bars, definition.confirmation);
  if (!picked) return null;
  const condition = computePriceAlertCondition(source.condition, source.target, picked.previousClose, picked.currentClose);
  return Object.freeze({
    sample: Object.freeze({ condition, barTime: picked.barTime, evaluatedAt, barClosed: definition.confirmation === "bar_close" }),
    barTime: picked.barTime,
    currentClose: picked.currentClose,
    previousClose: picked.previousClose,
  });
}
