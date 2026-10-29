/**
 * Northstar script alert manager helpers.
 *
 * 连接 alertcondition 声明与 alert-registry.js 告警实例的纯逻辑：来源引用编码/解析、
 * 稳定规则 id、显式导入的幂等对账、规则状态、当前序列匹配和编辑补丁构建。
 * 无 DOM、存储、时钟、随机数、网络或控制台访问；时间全部由调用方提供。
 *
 * 来源引用（sourceRef）：`script:v1:<slot>:<declarationIndex>:<scriptId>`
 * - slot 是导入时的图表槽位（0～3），declarationIndex 是脚本中第几条 alertcondition；
 *   scriptId 放在末尾，因此可以包含冒号。规则不依赖可编辑的标题。
 *
 * 稳定规则 id：同一 scriptId / symbol / timeframe / declarationIndex 总是得到同一 id。
 * - 各分量不含 “|”、控制字符或孤立代理项且总长不超过 160 时，使用旧版运行状态键
 *   `${scriptId}|${symbol}|${timeframe}|${declarationIndex}`，从而沿用升级前持久化的
 *   边沿状态，刷新后不会重复触发。
 * - 否则使用确定性哈希 `sa:<16 位十六进制>`（不含 “|”，不会与前一种格式冲突）。
 */

import { ALERT_FREQUENCIES, ALERT_CONFIRMATIONS, ALERT_LIMITS } from "./alert-policy.js";
import { ALERT_REGISTRY_FIELD_LIMITS, ALERT_REGISTRY_LIMIT, addAlert, listAlerts, normalizeAlertRegistry } from "./alert-registry.js";

export const SCRIPT_ALERT_SOURCE_PREFIX = "script:v1:";
export const SCRIPT_ALERT_MAX_SLOT = 3;
export const SCRIPT_ALERT_MAX_DECLARATIONS = 1000;
export const SCRIPT_ALERT_MAX_SCRIPT_ID_LENGTH = 200;
export const SCRIPT_ALERT_DEFAULT_TITLE = "脚本告警";

export const ALERT_FREQUENCY_LABELS = Object.freeze({ once: "仅一次", every_trigger: "每次触发", once_per_bar: "每根 K 线一次" });
export const ALERT_CONFIRMATION_LABELS = Object.freeze({ immediate: "立即触发", bar_close: "收盘确认" });

/**
 * 规则状态（按优先级）：
 * - expired         已到期（asOf >= expiresAt，与 registry 语义一致）
 * - paused          已暂停
 * - source_missing  引用的脚本或 alertcondition 声明不存在
 * - waiting_series  规则的品种/周期不是当前评估中的图表
 * - waiting_data    品种/周期匹配，但行情尚未载入
 * - active          正在评估
 */
export const SCRIPT_ALERT_STATUSES = Object.freeze({
  EXPIRED: "expired",
  PAUSED: "paused",
  SOURCE_MISSING: "source_missing",
  WAITING_SERIES: "waiting_series",
  WAITING_DATA: "waiting_data",
  ACTIVE: "active",
});

export const SCRIPT_ALERT_STATUS_LABELS = Object.freeze({
  expired: "已到期",
  paused: "已暂停",
  source_missing: "脚本或声明不存在",
  waiting_series: "等待对应图表",
  waiting_data: "等待行情",
  active: "监控中",
});

export class AlertManagerError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "AlertManagerError";
    Object.defineProperty(this, "code", { value: code, enumerable: true });
    Object.defineProperty(this, "details", { value: Object.freeze({ ...details }), enumerable: true });
  }
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const CONTROL_CHARS_GLOBAL = /[\u0000-\u001f\u007f]/g;
const MESSAGE_CONTROL_CHARS_GLOBAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const SOURCE_REF_PATTERN = /^script:v1:([0-3]):(0|[1-9][0-9]{0,3}):([\s\S]+)$/;
const L = ALERT_REGISTRY_FIELD_LIMITS;

const fail = (code, message, details) => { throw new AlertManagerError(code, message, details); };

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 读取普通对象的自有数据属性；访问器直接拒绝且不会执行，缺失返回 undefined。 */
function readOwn(value, key, label) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  if (!Object.hasOwn(descriptor, "value")) fail("INVALID_INPUT", `${label}.${key} 必须是数据属性`, { field: key });
  return descriptor.value;
}

function readObject(value, keys, label) {
  if (!isPlainObject(value)) fail("INVALID_INPUT", `${label}必须是普通对象`, { field: label });
  const out = Object.create(null);
  for (const key of keys) out[key] = readOwn(value, key, label);
  return out;
}

const isCleanText = (value, max) => typeof value === "string" && value.trim() !== "" && value.length <= max && !CONTROL_CHARS.test(value) && !LONE_SURROGATE.test(value);

function checkScriptId(value) {
  if (!isCleanText(value, SCRIPT_ALERT_MAX_SCRIPT_ID_LENGTH)) fail("INVALID_INPUT", `scriptId 必须是 1～${SCRIPT_ALERT_MAX_SCRIPT_ID_LENGTH} 个字符且不含控制字符的字符串`, { field: "scriptId" });
  return value;
}
function checkSlot(value) {
  if (!Number.isInteger(value) || value < 0 || value > SCRIPT_ALERT_MAX_SLOT) fail("INVALID_INPUT", `slot 必须是 0～${SCRIPT_ALERT_MAX_SLOT} 的整数`, { field: "slot" });
  return value;
}
function checkIndex(value) {
  if (!Number.isInteger(value) || value < 0 || value >= SCRIPT_ALERT_MAX_DECLARATIONS) fail("INVALID_INPUT", `declarationIndex 必须是 0～${SCRIPT_ALERT_MAX_DECLARATIONS - 1} 的整数`, { field: "declarationIndex" });
  return value;
}
function checkSeriesField(value, field) {
  if (!isCleanText(value, L[field])) fail("INVALID_INPUT", `${field} 必须是 1～${L[field]} 个字符且不含控制字符的字符串`, { field });
  return value;
}

/** 编码来源引用；输入非法时抛出 AlertManagerError。 */
export function encodeScriptAlertSourceRef(input) {
  const raw = readObject(input, ["scriptId", "slot", "declarationIndex"], "sourceRef");
  return `${SCRIPT_ALERT_SOURCE_PREFIX}${checkSlot(raw.slot)}:${checkIndex(raw.declarationIndex)}:${checkScriptId(raw.scriptId)}`;
}

/** 解析来源引用；任何非法输入返回 null，从不抛错。 */
export function parseScriptAlertSourceRef(sourceRef) {
  if (typeof sourceRef !== "string" || sourceRef.length > L.sourceRef) return null;
  const match = SOURCE_REF_PATTERN.exec(sourceRef);
  if (!match || !isCleanText(match[3], SCRIPT_ALERT_MAX_SCRIPT_ID_LENGTH)) return null;
  return Object.freeze({ slot: Number(match[1]), declarationIndex: Number(match[2]), scriptId: match[3] });
}

/** 两条不同种子的 FNV-1a 32 位哈希，按 UTF-16 code unit 计算，结果确定。 */
function stableHash(text) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x01000193) >>> 0;
    b = (b ^ (b >>> 13)) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** 计算稳定规则 id（见文件头说明）；输入非法时抛出 AlertManagerError。 */
export function scriptAlertRuleId(input) {
  const raw = readObject(input, ["scriptId", "symbol", "timeframe", "declarationIndex"], "identity");
  const scriptId = checkScriptId(raw.scriptId), symbol = checkSeriesField(raw.symbol, "symbol"), timeframe = checkSeriesField(raw.timeframe, "timeframe"), index = checkIndex(raw.declarationIndex);
  const legacy = `${scriptId}|${symbol}|${timeframe}|${index}`;
  if (![scriptId, symbol, timeframe].some((part) => part.includes("|")) && legacy.length <= ALERT_LIMITS.maxIdLength) return legacy;
  // 长度前缀消除拼接歧义。
  return `sa:${stableHash([scriptId, symbol, timeframe, String(index)].map((part) => `${part.length}:${part}`).join(""))}`;
}

const cleanTitle = (value) => {
  const text = typeof value === "string" ? value.replace(CONTROL_CHARS_GLOBAL, " ").trim().slice(0, L.title).trim() : "";
  return text && !LONE_SURROGATE.test(text) ? text : SCRIPT_ALERT_DEFAULT_TITLE;
};
const cleanMessage = (value) => {
  const text = typeof value === "string" ? value.replace(MESSAGE_CONTROL_CHARS_GLOBAL, " ").slice(0, L.message) : "";
  return LONE_SURROGATE.test(text) ? "" : text;
};

/**
 * 由一条已编译的 alertcondition 声明构建告警定义。
 * candidate = { scriptId, slot, declarationIndex, symbol, timeframe,
 *               declaration: { title, message, frequency, confirmation } }
 * 声明中的其它字段（如 values）被忽略。
 */
export function buildScriptAlertRule(candidate, now) {
  const raw = readObject(candidate, ["scriptId", "slot", "declarationIndex", "symbol", "timeframe", "declaration"], "candidate");
  const declaration = readObject(raw.declaration, ["title", "message", "frequency", "confirmation"], "declaration");
  if (!Number.isSafeInteger(now) || now < 0 || now > ALERT_LIMITS.maxEpochMs) fail("INVALID_INPUT", "now 必须是非负安全整数毫秒时间戳", { field: "now" });
  const frequency = declaration.frequency === undefined ? "once_per_bar" : declaration.frequency;
  const confirmation = declaration.confirmation === undefined ? "immediate" : declaration.confirmation;
  if (!ALERT_FREQUENCIES.includes(frequency)) fail("INVALID_INPUT", "声明频率无效", { field: "frequency" });
  if (!ALERT_CONFIRMATIONS.includes(confirmation)) fail("INVALID_INPUT", "声明确认方式无效", { field: "confirmation" });
  const identity = { scriptId: raw.scriptId, symbol: raw.symbol, timeframe: raw.timeframe, declarationIndex: raw.declarationIndex };
  return Object.freeze({
    id: scriptAlertRuleId(identity),
    kind: "script",
    sourceRef: encodeScriptAlertSourceRef({ scriptId: raw.scriptId, slot: raw.slot, declarationIndex: raw.declarationIndex }),
    symbol: raw.symbol,
    timeframe: raw.timeframe,
    title: cleanTitle(declaration.title),
    message: cleanMessage(declaration.message),
    enabled: true,
    frequency,
    confirmation,
    expiresAt: null,
    createdAt: now,
    updatedAt: now,
  });
}

/**
 * 显式导入：只追加 registry 中尚不存在的稳定 id，已存在（含已编辑、已暂停）的规则保持原样。
 * 重复调用幂等；之前被删除的规则会因显式导入重新加入。从不修改参数。
 * @returns {{ registry, added: string[], existing: string[], rejected: { index: number, reason: string }[], capacityReached: boolean }}
 */
export function reconcileScriptAlertImport(registry, candidates, now) {
  let next = normalizeAlertRegistry(registry);
  if (!Array.isArray(candidates)) fail("INVALID_INPUT", "candidates 必须是数组", { field: "candidates" });
  const added = [], existing = [], rejected = [];
  let capacityReached = false;
  const ids = new Set(next.alerts.map((alert) => alert.id));
  for (let index = 0; index < candidates.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(candidates, String(index));
    let rule;
    try {
      if (!descriptor || !Object.hasOwn(descriptor, "value")) fail("INVALID_INPUT", "候选项必须是数据元素", { index });
      rule = buildScriptAlertRule(descriptor.value, now);
    } catch (error) {
      if (!(error instanceof AlertManagerError)) throw error;
      rejected.push(Object.freeze({ index, reason: error.message }));
      continue;
    }
    if (ids.has(rule.id)) { existing.push(rule.id); continue; }
    if (next.alerts.length >= ALERT_REGISTRY_LIMIT) { capacityReached = true; break; }
    next = addAlert(next, rule);
    ids.add(rule.id);
    added.push(rule.id);
  }
  return Object.freeze({ registry: next, added: Object.freeze(added), existing: Object.freeze(existing), rejected: Object.freeze(rejected), capacityReached });
}

/**
 * 首次迁移判定：仅当存储中从未保存过注册表（revision 0、source "default"、没有恢复/损坏警告）
 * 时才允许从当前图表脚本声明自动引导。保存过一次（即便是空表）后永不再引导。
 */
export function shouldBootstrapScriptAlerts(loadState) {
  if (!isPlainObject(loadState)) return false;
  const revision = Object.getOwnPropertyDescriptor(loadState, "revision");
  const source = Object.getOwnPropertyDescriptor(loadState, "source");
  const warnings = Object.getOwnPropertyDescriptor(loadState, "warnings");
  if (!revision || !source || !warnings || ![revision, source, warnings].every((item) => Object.hasOwn(item, "value"))) return false;
  return revision.value === 0 && source.value === "default" && Array.isArray(warnings.value) && warnings.value.length === 0;
}

export const isAlertExpired = (alert, asOf) => alert.expiresAt !== null && asOf >= alert.expiresAt;
export const matchesAlertSeries = (alert, symbol, timeframe) => alert.symbol === symbol && alert.timeframe === timeframe;

/**
 * context = { asOf, symbol, timeframe, dataReady, sourceAvailable }
 * symbol/timeframe 是当前被评估图表（主图）的序列；sourceAvailable 表示脚本与声明均存在。
 */
export function scriptAlertRuleStatus(alert, context) {
  const raw = readObject(context, ["asOf", "symbol", "timeframe", "dataReady", "sourceAvailable"], "context");
  if (!Number.isSafeInteger(raw.asOf) || raw.asOf < 0) fail("INVALID_INPUT", "asOf 必须是非负安全整数毫秒时间戳", { field: "asOf" });
  const S = SCRIPT_ALERT_STATUSES;
  if (isAlertExpired(alert, raw.asOf)) return S.EXPIRED;
  if (!alert.enabled) return S.PAUSED;
  if (raw.sourceAvailable !== true || parseScriptAlertSourceRef(alert.sourceRef) === null) return S.SOURCE_MISSING;
  if (!matchesAlertSeries(alert, raw.symbol, raw.timeframe)) return S.WAITING_SERIES;
  if (raw.dataReady !== true) return S.WAITING_DATA;
  return S.ACTIVE;
}

/**
 * 返回本次应评估的脚本规则：已启用、未到期（registry 语义）、品种与周期匹配且来源引用可解析。
 * 每项为 { alert, source }，保持 registry 顺序。
 */
export function selectEvaluableScriptAlerts(registry, { asOf, symbol, timeframe }) {
  if (typeof symbol !== "string" || typeof timeframe !== "string" || !symbol || !timeframe) return Object.freeze([]);
  const alerts = listAlerts(registry, { kind: "script", enabled: true, asOf });
  const out = [];
  for (const alert of alerts) {
    if (!matchesAlertSeries(alert, symbol, timeframe)) continue;
    const source = parseScriptAlertSourceRef(alert.sourceRef);
    if (source) out.push(Object.freeze({ alert, source }));
  }
  return Object.freeze(out);
}

/**
 * 构建 updateAlert 补丁：只包含与当前定义不同的可变字段，外加 updatedAt。
 * form = { title, message, frequency, confirmation, enabled, expiresAt }；标题首尾空白会被去除。
 * 没有变化时返回 null。字段合法性由 updateAlert 统一校验。
 */
export function buildAlertEditPatch(current, form, updatedAt) {
  const raw = readObject(form, ["title", "message", "frequency", "confirmation", "enabled", "expiresAt"], "form");
  const patch = {};
  const title = typeof raw.title === "string" ? raw.title.trim() : raw.title;
  if (title !== current.title) patch.title = title;
  if (raw.message !== current.message) patch.message = raw.message;
  for (const key of ["frequency", "confirmation", "enabled", "expiresAt"]) if (raw[key] !== current[key]) patch[key] = raw[key];
  if (!Object.keys(patch).length) return null;
  patch.updatedAt = Math.max(updatedAt, current.updatedAt);
  return patch;
}
