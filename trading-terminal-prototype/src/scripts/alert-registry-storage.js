/**
 * Northstar alert registry storage adapter (envelope schema version 1).
 *
 * 为 alert-registry.js 的纯告警实例注册表提供带版本与修订号的持久化。模块是纯
 * 逻辑：无 DOM、全局 localStorage、时钟、随机数、网络或控制台访问；调用方注入
 * 任意实现 getItem / setItem / removeItem 的 Web Storage 风格对象（方法可位于
 * 原型上）。两个导出函数都从不抛错，失败以数据形式返回。
 *
 * 规范封装（canonical 与 staged 两个键内容格式相同）：
 *
 *   {"schema":"northstar.alert-registry","version":1,"revision":<n>,"registry":<registry v1>}
 *
 * - 封装必须恰好包含 schema / version / revision / registry 四个自有字段；
 *   revision 为正安全整数；registry 必须通过 normalizeAlertRegistry 严格校验。
 *   不做任何静默修复，也没有旧格式（这是新存储）。
 * - 序列化逐字段按固定顺序拼接，只对原始字符串调用 JSON.stringify，因此同一状态
 *   总是产生相同字节，且不受原型上 toJSON 污染影响。
 * - 读取时先检查长度再 JSON.parse；写入前再检查序列化长度。
 *
 * 写入协议（saveAlertRegistry）：
 *   1. 严格规范化 registry；非法则不写任何内容。
 *   2. 读取 canonical 与 staged，取其中合法副本的最大 revision + 1（损坏副本仅警告）。
 *      任一键读取抛错时拒绝保存，因为无法保证 revision 单调。
 *   3. 写 staged → 写 canonical → 尽力删除 staged。
 *      staged 写失败时绝不触碰 canonical；canonical 写失败时保留 staged，
 *      下次加载会恢复；删除失败仅产生警告。
 *
 * 加载协议（loadAlertRegistry）：
 *   独立读取两个副本，选择 revision 较大的合法副本，相同时 canonical 优先。
 *   选中 staged 时把其原始字节提升为 canonical 后删除 staged；选中 canonical 时
 *   尽力删除过期（合法但不更新）的 staged。损坏的 staged 原样保留，交给下次保存覆盖。
 *   两者都不可用时返回 createAlertRegistry()、revision 0、source "default"。
 */

import { AlertRegistryError, createAlertRegistry, normalizeAlertRegistry } from "./alert-registry.js";

export const ALERT_REGISTRY_STORAGE_SCHEMA = "northstar.alert-registry";
export const ALERT_REGISTRY_STORAGE_VERSION = 1;
export const ALERT_REGISTRY_STORAGE_KEY = "northstar.alertRegistry.v1";
export const ALERT_REGISTRY_STORAGE_STAGED_KEY = "northstar.alertRegistry.v1.staged";
/**
 * 读写时允许的最大序列化长度（UTF-16 code units）。
 *
 * 最坏情况：500 条定义，每个字符串字段都取上限且全部由孤立代理项组成
 * （JSON.stringify 会把每个转义为 6 个字符的 \uXXXX），三个时间戳都取 8.64e15，
 * 枚举取最长值。单条约 9,950 个字符，整份封装约 4.98M 个字符；6M 留出约 20% 余量。
 * 常见告警单条只有几百字符，500 条约 0.2M。
 */
export const ALERT_REGISTRY_STORAGE_MAX_CHARS = 6_000_000;

/**
 * 错误码（saveAlertRegistry 的 result.error.code）与警告码（warnings[].code）：
 * - STORAGE_UNAVAILABLE     storage 缺少可调用的 getItem / setItem / removeItem 数据方法
 * - READ_FAILED             getItem 抛错
 * - NON_STRING_VALUE        getItem 返回了非字符串值
 * - PAYLOAD_TOO_LARGE       存储内容或序列化结果超过 ALERT_REGISTRY_STORAGE_MAX_CHARS
 * - MALFORMED_JSON          存储内容不是合法 JSON
 * - INVALID_ENVELOPE        封装不是对象、缺少或包含未知字段、version 不是整数
 * - UNKNOWN_SCHEMA          schema 不是 ALERT_REGISTRY_STORAGE_SCHEMA
 * - UNSUPPORTED_VERSION     version 是整数但不是 1
 * - INVALID_REVISION        revision 不是正安全整数
 * - INVALID_REGISTRY        registry 未通过 normalizeAlertRegistry
 * - REVISION_OVERFLOW       下一个 revision 会超过 Number.MAX_SAFE_INTEGER
 * - SERIALIZE_FAILED        序列化失败
 * - STAGED_WRITE_FAILED     写 staged 失败（canonical 未被触碰）
 * - CANONICAL_WRITE_FAILED  写 canonical 失败（staged 已保留，下次加载恢复）
 * - STAGED_RECOVERED        （警告）加载时从 staged 恢复了中断的写入
 * - PROMOTE_FAILED          （警告）staged 未能提升为 canonical
 * - CLEANUP_FAILED          （警告）删除 staged 失败
 * - UNEXPECTED_ERROR        未预期的内部错误
 */
export const ALERT_REGISTRY_STORAGE_ERRORS = Object.freeze({
  STORAGE_UNAVAILABLE: "STORAGE_UNAVAILABLE",
  READ_FAILED: "READ_FAILED",
  NON_STRING_VALUE: "NON_STRING_VALUE",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  MALFORMED_JSON: "MALFORMED_JSON",
  INVALID_ENVELOPE: "INVALID_ENVELOPE",
  UNKNOWN_SCHEMA: "UNKNOWN_SCHEMA",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  INVALID_REVISION: "INVALID_REVISION",
  INVALID_REGISTRY: "INVALID_REGISTRY",
  REVISION_OVERFLOW: "REVISION_OVERFLOW",
  SERIALIZE_FAILED: "SERIALIZE_FAILED",
  STAGED_WRITE_FAILED: "STAGED_WRITE_FAILED",
  CANONICAL_WRITE_FAILED: "CANONICAL_WRITE_FAILED",
  STAGED_RECOVERED: "STAGED_RECOVERED",
  PROMOTE_FAILED: "PROMOTE_FAILED",
  CLEANUP_FAILED: "CLEANUP_FAILED",
  UNEXPECTED_ERROR: "UNEXPECTED_ERROR",
});

const E = ALERT_REGISTRY_STORAGE_ERRORS;
const SCHEMA = ALERT_REGISTRY_STORAGE_SCHEMA;
const VERSION = ALERT_REGISTRY_STORAGE_VERSION;
const KEY = ALERT_REGISTRY_STORAGE_KEY;
const STAGED_KEY = ALERT_REGISTRY_STORAGE_STAGED_KEY;
const MAX_CHARS = ALERT_REGISTRY_STORAGE_MAX_CHARS;
const ENVELOPE_KEYS = ["schema", "version", "revision", "registry"];
const MAX_PROTO_DEPTH = 32;

const notice = (code, key, message) => Object.freeze({ code, key, message });
const failure = (code, message) => Object.freeze({ code, message });

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** 读取自有数据属性，不调用访问器。 */
function ownData(target, key) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (!descriptor) return { found: false, ok: true, value: undefined };
  if (!Object.hasOwn(descriptor, "value")) return { found: true, ok: false, value: undefined };
  return { found: true, ok: true, value: descriptor.value };
}

/**
 * 沿原型链按描述符解析方法，访问器方法直接拒绝且不会执行。
 * Proxy 陷阱抛出的任何值都被吞掉并视为不可用。
 */
function resolveMethod(target, name) {
  try {
    if (target === null || (typeof target !== "object" && typeof target !== "function")) return null;
    let current = target;
    for (let depth = 0; current !== null && depth < MAX_PROTO_DEPTH; depth += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(current, name);
      if (descriptor) {
        if (!Object.hasOwn(descriptor, "value")) return null;
        return typeof descriptor.value === "function" ? descriptor.value : null;
      }
      current = Object.getPrototypeOf(current);
    }
  } catch {}
  return null;
}

function resolveStorage(storage) {
  return {
    getItem: resolveMethod(storage, "getItem"),
    setItem: resolveMethod(storage, "setItem"),
    removeItem: resolveMethod(storage, "removeItem"),
  };
}

/** 调用存储方法；返回 true 表示成功。从不读取被抛出的错误对象。 */
function invoke(method, storage, args) {
  if (!method) return false;
  try { Reflect.apply(method, storage, args); return true; } catch { return false; }
}

const isRevision = (value) => Number.isSafeInteger(value) && value > 0;

/** 提取 AlertRegistryError 的消息；对恶意错误对象不调用任何 getter。 */
function registryErrorMessage(error) {
  try {
    if (error instanceof AlertRegistryError) {
      const message = ownData(error, "message");
      if (message.ok && typeof message.value === "string") return `registry 无效：${message.value}`;
    }
  } catch {}
  return "registry 无效";
}

/** 校验 JSON.parse 结果；返回 { revision, registry } 或 { code, message }。 */
function checkEnvelope(parsed) {
  if (!isPlainObject(parsed)) return { code: E.INVALID_ENVELOPE, message: "封装必须是 JSON 对象" };
  const schema = ownData(parsed, "schema");
  if (!schema.found) return { code: E.INVALID_ENVELOPE, message: "封装缺少 schema 字段" };
  if (schema.value !== SCHEMA) return { code: E.UNKNOWN_SCHEMA, message: "未知的封装 schema" };
  const version = ownData(parsed, "version").value;
  if (version !== VERSION) {
    return Number.isSafeInteger(version)
      ? { code: E.UNSUPPORTED_VERSION, message: `不支持的存储版本 ${version}` }
      : { code: E.INVALID_ENVELOPE, message: "存储版本必须是整数" };
  }
  const keys = Reflect.ownKeys(parsed);
  if (keys.length !== ENVELOPE_KEYS.length || !ENVELOPE_KEYS.every((key) => keys.includes(key))) {
    return { code: E.INVALID_ENVELOPE, message: "封装只能包含 schema、version、revision、registry" };
  }
  const revision = ownData(parsed, "revision").value;
  if (!isRevision(revision)) return { code: E.INVALID_REVISION, message: "revision 必须是正安全整数" };
  try {
    return { revision, registry: normalizeAlertRegistry(ownData(parsed, "registry").value) };
  } catch (error) {
    return { code: E.INVALID_REGISTRY, message: registryErrorMessage(error) };
  }
}

/**
 * 读取一个副本。status：
 * - "missing"     getItem 返回 null / undefined
 * - "unreadable"  getItem 抛错
 * - "invalid"     内容不可用（附 warning）
 * - "ok"          合法副本 { raw, revision, registry }
 */
function readCopy(storage, getItem, key) {
  let raw;
  try { raw = Reflect.apply(getItem, storage, [key]); } catch {
    return { status: "unreadable", warning: notice(E.READ_FAILED, key, `${key}：读取失败`) };
  }
  if (raw === null || raw === undefined) return { status: "missing" };
  const invalid = (code, message) => ({ status: "invalid", warning: notice(code, key, `${key}：${message}，已忽略`) });
  if (typeof raw !== "string") return invalid(E.NON_STRING_VALUE, "存储返回了非字符串数据");
  if (raw.length > MAX_CHARS) return invalid(E.PAYLOAD_TOO_LARGE, `数据超过 ${MAX_CHARS} 个字符`);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return invalid(E.MALFORMED_JSON, "不是有效 JSON"); }
  const checked = checkEnvelope(parsed);
  if (checked.code) return invalid(checked.code, checked.message);
  return { status: "ok", raw, revision: checked.revision, registry: checked.registry };
}

const quote = (text) => JSON.stringify(text);
const epoch = (value) => (value === null ? "null" : String(value));

/** 按固定字段顺序拼接规范 JSON；输入必须是 normalizeAlertRegistry 的结果。 */
function serializeEnvelope(registry, revision) {
  const { alerts } = registry;
  let body = "";
  for (let index = 0; index < alerts.length; index += 1) {
    const a = alerts[index];
    if (index > 0) body += ",";
    body += `{"id":${quote(a.id)},"kind":${quote(a.kind)},"sourceRef":${quote(a.sourceRef)},"symbol":${quote(a.symbol)}`
      + `,"timeframe":${quote(a.timeframe)},"title":${quote(a.title)},"message":${quote(a.message)}`
      + `,"enabled":${a.enabled ? "true" : "false"},"frequency":${quote(a.frequency)},"confirmation":${quote(a.confirmation)}`
      + `,"expiresAt":${epoch(a.expiresAt)},"createdAt":${epoch(a.createdAt)},"updatedAt":${epoch(a.updatedAt)}}`;
  }
  return `{"schema":${quote(SCHEMA)},"version":${VERSION},"revision":${revision}`
    + `,"registry":{"version":${registry.version},"alerts":[${body}]}}`;
}

const loadResult = (registry, revision, source, warnings) => Object.freeze({ registry, revision, source, warnings: Object.freeze(warnings) });

/**
 * 加载告警注册表。从不抛错。
 * @param {{ getItem(key: string): string | null, setItem?(key: string, value: string): void, removeItem?(key: string): void }} storage
 * @returns {Readonly<{ registry: Readonly<{ version: 1, alerts: readonly object[] }>, revision: number,
 *   source: "canonical" | "staged" | "default", warnings: readonly Readonly<{ code: string, key: string | null, message: string }>[] }>}
 */
export function loadAlertRegistry(storage) {
  const warnings = [];
  try {
    const methods = resolveStorage(storage);
    if (!methods.getItem) {
      warnings.push(notice(E.STORAGE_UNAVAILABLE, null, "告警注册表存储不可用（缺少 getItem 方法），已使用空注册表"));
      return loadResult(createAlertRegistry(), 0, "default", warnings);
    }
    const canonical = readCopy(storage, methods.getItem, KEY);
    const staged = readCopy(storage, methods.getItem, STAGED_KEY);
    if (canonical.warning) warnings.push(canonical.warning);
    if (staged.warning) warnings.push(staged.warning);

    const useStaged = staged.status === "ok" && (canonical.status !== "ok" || staged.revision > canonical.revision);
    if (useStaged) {
      warnings.push(notice(E.STAGED_RECOVERED, STAGED_KEY, `已从 ${STAGED_KEY} 恢复中断的写入（revision ${staged.revision}）`));
      if (canonical.status === "unreadable") {
        warnings.push(notice(E.PROMOTE_FAILED, KEY, `${KEY} 无法读取，未提升 staged 副本`));
      } else if (!invoke(methods.setItem, storage, [KEY, staged.raw])) {
        warnings.push(notice(E.PROMOTE_FAILED, KEY, `staged 副本未能写入 ${KEY}，已保留 staged`));
      } else if (!invoke(methods.removeItem, storage, [STAGED_KEY])) {
        warnings.push(notice(E.CLEANUP_FAILED, STAGED_KEY, `${STAGED_KEY}：删除失败`));
      }
      return loadResult(staged.registry, staged.revision, "staged", warnings);
    }
    if (canonical.status === "ok") {
      if (staged.status === "ok" && !invoke(methods.removeItem, storage, [STAGED_KEY])) {
        warnings.push(notice(E.CLEANUP_FAILED, STAGED_KEY, `${STAGED_KEY}：过期副本删除失败`));
      }
      return loadResult(canonical.registry, canonical.revision, "canonical", warnings);
    }
    return loadResult(createAlertRegistry(), 0, "default", warnings);
  } catch {
    warnings.push(notice(E.UNEXPECTED_ERROR, null, "加载告警注册表时发生未预期错误，已使用空注册表"));
    return loadResult(createAlertRegistry(), 0, "default", warnings);
  }
}

const ERROR_MESSAGES = Object.freeze({
  [E.STORAGE_UNAVAILABLE]: "告警注册表存储不可用（需要 getItem、setItem、removeItem 方法）",
  [E.READ_FAILED]: "读取现有告警注册表失败，无法确定 revision，未写入",
  [E.REVISION_OVERFLOW]: "revision 已达上限，未写入",
  [E.SERIALIZE_FAILED]: "告警注册表序列化失败，未写入",
  [E.PAYLOAD_TOO_LARGE]: `告警注册表序列化后超过 ${MAX_CHARS} 个字符，未写入`,
  [E.STAGED_WRITE_FAILED]: "写入暂存副本失败（可能超出存储配额），正式副本未改动",
  [E.CANONICAL_WRITE_FAILED]: "写入正式副本失败，暂存副本已保留，下次加载时恢复",
  [E.UNEXPECTED_ERROR]: "保存告警注册表时发生未预期错误",
});

const saveResult = (ok, revision, error, warnings) => Object.freeze({ ok, revision, error, warnings: Object.freeze(warnings) });
const saveFailure = (code, warnings, message = ERROR_MESSAGES[code]) => saveResult(false, null, failure(code, message), warnings);

/**
 * 校验并保存告警注册表。从不抛错，从不修改 registry；任何校验失败都不会写入。
 * @param {{ getItem(key: string): string | null, setItem(key: string, value: string): void, removeItem(key: string): void }} storage
 * @param {unknown} registry
 * @returns {Readonly<{ ok: boolean, revision: number | null, error: Readonly<{ code: string, message: string }> | null,
 *   warnings: readonly Readonly<{ code: string, key: string | null, message: string }>[] }>}
 */
export function saveAlertRegistry(storage, registry) {
  const warnings = [];
  try {
    const methods = resolveStorage(storage);
    if (!methods.getItem || !methods.setItem || !methods.removeItem) return saveFailure(E.STORAGE_UNAVAILABLE, warnings);

    let normalized;
    try { normalized = normalizeAlertRegistry(registry); } catch (error) {
      return saveFailure(E.INVALID_REGISTRY, warnings, `${registryErrorMessage(error)}，未写入`);
    }

    let current = 0;
    for (const key of [KEY, STAGED_KEY]) {
      const copy = readCopy(storage, methods.getItem, key);
      if (copy.status === "unreadable") return saveFailure(E.READ_FAILED, [...warnings, copy.warning]);
      if (copy.warning) warnings.push(copy.warning);
      if (copy.status === "ok" && copy.revision > current) current = copy.revision;
    }
    if (current >= Number.MAX_SAFE_INTEGER) return saveFailure(E.REVISION_OVERFLOW, warnings);
    const revision = current + 1;

    let payload;
    try { payload = serializeEnvelope(normalized, revision); } catch { return saveFailure(E.SERIALIZE_FAILED, warnings); }
    if (payload.length > MAX_CHARS) return saveFailure(E.PAYLOAD_TOO_LARGE, warnings);

    if (!invoke(methods.setItem, storage, [STAGED_KEY, payload])) return saveFailure(E.STAGED_WRITE_FAILED, warnings);
    if (!invoke(methods.setItem, storage, [KEY, payload])) return saveFailure(E.CANONICAL_WRITE_FAILED, warnings);
    if (!invoke(methods.removeItem, storage, [STAGED_KEY])) {
      warnings.push(notice(E.CLEANUP_FAILED, STAGED_KEY, `${STAGED_KEY}：删除失败，下次加载时清理`));
    }
    return saveResult(true, revision, null, warnings);
  } catch {
    return saveFailure(E.UNEXPECTED_ERROR, warnings);
  }
}

Object.freeze(loadAlertRegistry);
Object.freeze(saveAlertRegistry);
