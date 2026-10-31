/**
 * Northstar instance indicator template storage adapter (envelope schema version 2).
 *
 * 为 indicator-template-instances.js 的 v2 模板库提供带版本与修订号的本地持久化，
 * 与 v1 存储（indicator-template-storage.js）使用完全独立的键。模块是纯逻辑：无 DOM、
 * window、全局 localStorage、时钟、随机数、网络或控制台访问；调用方注入实现
 * getItem / setItem / removeItem 的 Web Storage 风格对象。两个导出函数都从不抛错，
 * 失败以数据形式返回。运行时警告从不写入存储。
 *
 * 规范封装（primary 与 staged 两个键内容格式相同）：
 *
 *   {"schema":"northstar.indicatorTemplateInstances","version":2,"revision":<n>,"library":<library v2>}
 *
 * 写入协议（saveInstanceTemplates）：
 *   1. 严格规范化 library；非法则不写任何内容。
 *   2. 读取 primary 与 staged，取合法副本的最大 revision + 1。任一键读取抛错时拒绝保存。
 *   3. primary 损坏时先尽力备份原始字节到 .corrupt。
 *   4. 写 staged 并读回验证；失败则把 staged 恢复为写入前内容，primary 绝不被触碰。
 *   5. 写 primary 并读回验证；失败则把 primary 恢复为写入前内容并回滚 staged。
 *   6. 尽力删除 staged。
 *
 * 加载协议（loadInstanceTemplates）——只读，从不写入或删除任何键，保留用户的恢复机会：
 *   1. 独立解析两个 v2 副本。primary 有效时优先；仅当 staged 的 revision 严格更大
 *      （写入在 staged 完成后、primary 完成前被中断）才选用 staged。primary 无效时用有效的 staged。
 *   2. 没有有效 v2 副本时，只读解析 v1 模板键（canonical 与 staged，取 revision 较大者），
 *      用 migrateIndicatorTemplateLibraryV1 升级；迁移不产生实例 id，revision 为 0。
 *   3. 仍没有时返回空 v2 库、revision 0、source "empty"。
 */

import { migrateIndicatorTemplateLibraryV1, createInstanceTemplateLibrary, normalizeInstanceTemplateLibrary, serializeInstanceTemplateLibrary } from "./indicator-template-instances.js";
import { INDICATOR_TEMPLATE_LIMITS, IndicatorTemplateError, normalizeIndicatorTemplateLibrary } from "./indicator-templates.js";
import {
  INDICATOR_TEMPLATE_STORAGE_KEY, INDICATOR_TEMPLATE_STORAGE_SCHEMA, INDICATOR_TEMPLATE_STORAGE_STAGED_KEY,
  INDICATOR_TEMPLATE_STORAGE_VERSION,
} from "./indicator-template-storage.js";

export const INSTANCE_TEMPLATE_STORAGE_SCHEMA = "northstar.indicatorTemplateInstances";
export const INSTANCE_TEMPLATE_STORAGE_VERSION = 2;
export const INSTANCE_TEMPLATE_STORAGE_KEY = "northstar.indicatorTemplates.v2";
export const INSTANCE_TEMPLATE_STORAGE_STAGED_KEY = "northstar.indicatorTemplates.v2.staged";
export const INSTANCE_TEMPLATE_STORAGE_CORRUPT_KEY = "northstar.indicatorTemplates.v2.corrupt";
/** 模板库序列化上限加封装余量（UTF-16 code units）。 */
export const INSTANCE_TEMPLATE_STORAGE_MAX_CHARS = INDICATOR_TEMPLATE_LIMITS.serializedChars + 1024;

/**
 * 错误码（save 的 result.error.code）与警告码（warnings[].code）：
 * - STORAGE_UNAVAILABLE      storage 缺少可调用的 getItem / setItem / removeItem 数据方法
 * - READ_FAILED              getItem 抛错
 * - NON_STRING_VALUE         getItem 返回了非字符串值
 * - PAYLOAD_TOO_LARGE        存储内容或序列化结果超过上限
 * - MALFORMED_JSON           存储内容不是合法 JSON
 * - INVALID_ENVELOPE         封装不是对象、缺少或包含未知字段、version 不是整数
 * - UNKNOWN_SCHEMA           schema 不匹配
 * - UNSUPPORTED_VERSION      封装或库 version 是整数但不受支持
 * - INVALID_REVISION         revision 不是正安全整数
 * - INVALID_LIBRARY          library 未通过规范化
 * - REVISION_OVERFLOW        下一个 revision 会超过 Number.MAX_SAFE_INTEGER
 * - SERIALIZE_FAILED         序列化失败
 * - STAGED_WRITE_FAILED      写 staged 失败（primary 未被触碰）
 * - STAGED_VERIFY_FAILED     staged 读回与写入内容不一致（primary 未被触碰）
 * - CANONICAL_WRITE_FAILED   写 primary 失败（已回滚）
 * - CANONICAL_VERIFY_FAILED  primary 读回与写入内容不一致（已回滚）
 * - ROLLBACK_FAILED          （警告）失败后恢复写入前状态失败
 * - CORRUPT_BACKED_UP        （警告，仅 save）损坏的 primary 已备份
 * - BACKUP_FAILED            （警告，仅 save）损坏的 primary 备份失败
 * - STAGED_RECOVERED         （警告）加载时采用了 staged 副本
 * - V1_MIGRATED              （警告）加载时采用了 v1 模板并在内存中升级，未写回
 * - CLEANUP_FAILED           （警告）删除 staged 失败
 * - UNEXPECTED_ERROR         未预期的内部错误
 */
export const INSTANCE_TEMPLATE_STORAGE_ERRORS = Object.freeze({
  STORAGE_UNAVAILABLE: "STORAGE_UNAVAILABLE",
  READ_FAILED: "READ_FAILED",
  NON_STRING_VALUE: "NON_STRING_VALUE",
  PAYLOAD_TOO_LARGE: "PAYLOAD_TOO_LARGE",
  MALFORMED_JSON: "MALFORMED_JSON",
  INVALID_ENVELOPE: "INVALID_ENVELOPE",
  UNKNOWN_SCHEMA: "UNKNOWN_SCHEMA",
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  INVALID_REVISION: "INVALID_REVISION",
  INVALID_LIBRARY: "INVALID_LIBRARY",
  REVISION_OVERFLOW: "REVISION_OVERFLOW",
  SERIALIZE_FAILED: "SERIALIZE_FAILED",
  STAGED_WRITE_FAILED: "STAGED_WRITE_FAILED",
  STAGED_VERIFY_FAILED: "STAGED_VERIFY_FAILED",
  CANONICAL_WRITE_FAILED: "CANONICAL_WRITE_FAILED",
  CANONICAL_VERIFY_FAILED: "CANONICAL_VERIFY_FAILED",
  ROLLBACK_FAILED: "ROLLBACK_FAILED",
  CORRUPT_BACKED_UP: "CORRUPT_BACKED_UP",
  BACKUP_FAILED: "BACKUP_FAILED",
  STAGED_RECOVERED: "STAGED_RECOVERED",
  V1_MIGRATED: "V1_MIGRATED",
  CLEANUP_FAILED: "CLEANUP_FAILED",
  UNEXPECTED_ERROR: "UNEXPECTED_ERROR",
});

const E = INSTANCE_TEMPLATE_STORAGE_ERRORS;
const KEY = INSTANCE_TEMPLATE_STORAGE_KEY;
const STAGED_KEY = INSTANCE_TEMPLATE_STORAGE_STAGED_KEY;
const CORRUPT_KEY = INSTANCE_TEMPLATE_STORAGE_CORRUPT_KEY;
const MAX_CHARS = INSTANCE_TEMPLATE_STORAGE_MAX_CHARS;
const ENVELOPE_KEYS = ["schema", "version", "revision", "library"];
const MAX_PROTO_DEPTH = 32;

const notice = (code, key, message) => Object.freeze({ code, key, message });
const failure = (code, message) => Object.freeze({ code, message });
const isRevision = (value) => Number.isSafeInteger(value) && value > 0;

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

/** 沿原型链按描述符解析方法，访问器方法直接拒绝且不会执行；Proxy 陷阱的异常视为不可用。 */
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

/** 提取领域错误的分类与消息；对恶意错误对象不调用任何 getter。 */
function libraryError(error) {
  try {
    if (error instanceof IndicatorTemplateError) {
      const code = ownData(error, "code").value;
      const message = ownData(error, "message");
      return {
        code: code === "PAYLOAD_TOO_LARGE" ? E.PAYLOAD_TOO_LARGE : code === "UNSUPPORTED_VERSION" ? E.UNSUPPORTED_VERSION : E.INVALID_LIBRARY,
        message: message.ok && typeof message.value === "string" ? `模板库无效：${message.value}` : "模板库无效",
      };
    }
  } catch {}
  return { code: E.INVALID_LIBRARY, message: "模板库无效" };
}

/**
 * 校验 JSON.parse 结果；返回 { revision, library } 或 { code, message }。
 * `spec` 描述 schema、version 与库的规范化函数，v2 与 v1 共用同一套封装检查。
 */
function checkEnvelope(parsed, spec) {
  if (!isPlainObject(parsed)) return { code: E.INVALID_ENVELOPE, message: "封装必须是 JSON 对象" };
  const schema = ownData(parsed, "schema");
  if (!schema.found) return { code: E.INVALID_ENVELOPE, message: "封装缺少 schema 字段" };
  if (schema.value !== spec.schema) return { code: E.UNKNOWN_SCHEMA, message: "未知的封装 schema" };
  const version = ownData(parsed, "version").value;
  if (version !== spec.version) {
    return Number.isSafeInteger(version)
      ? { code: E.UNSUPPORTED_VERSION, message: `不支持的存储版本 ${version}` }
      : { code: E.INVALID_ENVELOPE, message: "存储版本必须是整数" };
  }
  const keys = Reflect.ownKeys(parsed);
  if (keys.length !== ENVELOPE_KEYS.length || !ENVELOPE_KEYS.every((key) => keys.includes(key))) {
    return { code: E.INVALID_ENVELOPE, message: "封装只能包含 schema、version、revision、library" };
  }
  const revision = ownData(parsed, "revision").value;
  if (!isRevision(revision)) return { code: E.INVALID_REVISION, message: "revision 必须是正安全整数" };
  try {
    return { revision, library: spec.library(ownData(parsed, "library").value) };
  } catch (error) {
    return libraryError(error);
  }
}

const V2_SPEC = Object.freeze({ schema: INSTANCE_TEMPLATE_STORAGE_SCHEMA, version: INSTANCE_TEMPLATE_STORAGE_VERSION, library: normalizeInstanceTemplateLibrary });
const V1_SPEC = Object.freeze({
  schema: INDICATOR_TEMPLATE_STORAGE_SCHEMA,
  version: INDICATOR_TEMPLATE_STORAGE_VERSION,
  library: (value) => migrateIndicatorTemplateLibraryV1(normalizeIndicatorTemplateLibrary(value)),
});

/**
 * 读取一个副本。status：missing / unreadable / invalid（附 warning；字符串内容附 raw）/ ok。
 */
function readCopy(storage, getItem, key, spec) {
  let raw;
  try { raw = Reflect.apply(getItem, storage, [key]); } catch {
    return { status: "unreadable", warning: notice(E.READ_FAILED, key, `${key}：读取失败`) };
  }
  if (raw === null || raw === undefined) return { status: "missing" };
  if (typeof raw !== "string") return { status: "invalid", warning: notice(E.NON_STRING_VALUE, key, `${key}：存储返回了非字符串数据，已忽略`) };
  const invalid = (code, message) => ({ status: "invalid", raw, warning: notice(code, key, `${key}：${message}，已忽略`) });
  if (raw.length > MAX_CHARS) return invalid(E.PAYLOAD_TOO_LARGE, `数据超过 ${MAX_CHARS} 个字符`);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return invalid(E.MALFORMED_JSON, "不是有效 JSON"); }
  const checked = checkEnvelope(parsed, spec);
  if (checked.code) return invalid(checked.code, checked.message);
  return { status: "ok", raw, revision: checked.revision, library: checked.library };
}

/** 按固定字段顺序拼接规范 JSON。 */
function serializeEnvelope(library, revision) {
  return `{"schema":${JSON.stringify(INSTANCE_TEMPLATE_STORAGE_SCHEMA)},"version":${INSTANCE_TEMPLATE_STORAGE_VERSION},"revision":${revision},"library":${serializeInstanceTemplateLibrary(library)}}`;
}

const loadResult = (library, revision, source, warnings) => Object.freeze({ library, revision, source, warnings: Object.freeze(warnings) });

const emptyLoad = (warnings) => loadResult(createInstanceTemplateLibrary(), 0, "empty", warnings);

/** 只读 v1 回退：两个 v1 副本取合法且 revision 较大者（相同时 canonical 优先）。 */
function readV1Fallback(storage, getItem, warnings) {
  const canonical = readCopy(storage, getItem, INDICATOR_TEMPLATE_STORAGE_KEY, V1_SPEC);
  const staged = readCopy(storage, getItem, INDICATOR_TEMPLATE_STORAGE_STAGED_KEY, V1_SPEC);
  for (const copy of [canonical, staged]) if (copy.warning) warnings.push(copy.warning);
  if (canonical.status === "ok" && !(staged.status === "ok" && staged.revision > canonical.revision)) return canonical;
  return staged.status === "ok" ? staged : null;
}

/**
 * 加载 v2 模板库。从不抛错，从不写入或删除任何键。
 * @param {{ getItem(key: string): string | null }} storage
 * @returns {Readonly<{ library: Readonly<{ version: 2, templates: readonly object[] }>, revision: number,
 *   source: "canonical" | "staged" | "v1" | "empty", warnings: readonly Readonly<{ code: string, key: string | null, message: string }>[] }>}
 */
export function loadInstanceTemplates(storage) {
  const warnings = [];
  try {
    const { getItem } = resolveStorage(storage);
    if (!getItem) {
      warnings.push(notice(E.STORAGE_UNAVAILABLE, null, "指标模板存储不可用（缺少 getItem 方法），已使用空模板库"));
      return emptyLoad(warnings);
    }
    const primary = readCopy(storage, getItem, KEY, V2_SPEC);
    const staged = readCopy(storage, getItem, STAGED_KEY, V2_SPEC);
    for (const copy of [primary, staged]) if (copy.warning) warnings.push(copy.warning);

    if (staged.status === "ok" && (primary.status !== "ok" || staged.revision > primary.revision)) {
      warnings.push(notice(E.STAGED_RECOVERED, STAGED_KEY, `已采用 ${STAGED_KEY}（revision ${staged.revision}），未写回，原始数据保持不变`));
      return loadResult(staged.library, staged.revision, "staged", warnings);
    }
    if (primary.status === "ok") return loadResult(primary.library, primary.revision, "canonical", warnings);

    const legacy = readV1Fallback(storage, getItem, warnings);
    if (legacy) {
      warnings.push(notice(E.V1_MIGRATED, INDICATOR_TEMPLATE_STORAGE_KEY, "已在内存中把 v1 指标模板升级为实例模板，未写回存储"));
      return loadResult(legacy.library, 0, "v1", warnings);
    }
    return emptyLoad(warnings);
  } catch {
    warnings.push(notice(E.UNEXPECTED_ERROR, null, "加载指标模板时发生未预期错误，已使用空模板库"));
    return emptyLoad(warnings);
  }
}

const ERROR_MESSAGES = Object.freeze({
  [E.STORAGE_UNAVAILABLE]: "指标模板存储不可用（需要 getItem、setItem、removeItem 方法）",
  [E.READ_FAILED]: "读取现有指标模板失败，无法确定 revision，未写入",
  [E.REVISION_OVERFLOW]: "revision 已达上限，未写入",
  [E.SERIALIZE_FAILED]: "指标模板序列化失败，未写入",
  [E.PAYLOAD_TOO_LARGE]: `指标模板序列化后超过 ${MAX_CHARS} 个字符，未写入`,
  [E.STAGED_WRITE_FAILED]: "写入暂存副本失败（可能超出存储配额），正式副本未改动",
  [E.STAGED_VERIFY_FAILED]: "暂存副本读回校验失败，正式副本未改动",
  [E.CANONICAL_WRITE_FAILED]: "写入正式副本失败（可能超出存储配额），已撤销暂存副本，模板库未改动",
  [E.CANONICAL_VERIFY_FAILED]: "正式副本读回校验失败，已恢复写入前内容，模板库未改动",
  [E.UNEXPECTED_ERROR]: "保存指标模板时发生未预期错误",
});
const ROLLBACK_FAILED_MESSAGE = "写入失败，且撤销写入前状态失败；刷新页面后可能恢复此次更改";

const saveResult = (ok, revision, library, error, warnings) => Object.freeze({ ok, revision, library, error, warnings: Object.freeze(warnings) });
const saveFailure = (code, warnings, message = ERROR_MESSAGES[code]) => saveResult(false, null, null, failure(code, message), warnings);

/** 读回存储的值并与期望字节比较；读取抛错视为不一致。 */
function readsBack(storage, getItem, key, expected) {
  try { return Reflect.apply(getItem, storage, [key]) === expected; } catch { return false; }
}

/** 把键恢复为写入前的内容（原本不存在则删除）。 */
function restore(storage, methods, key, previous) {
  return previous === null ? invoke(methods.removeItem, storage, [key]) : invoke(methods.setItem, storage, [key, previous]);
}

/**
 * 校验并保存 v2 模板库。从不抛错，从不修改 library；任何校验失败都不会写入。
 * 成功时 result.library 是实际写入的规范值，调用方应以它替换内存状态。
 * 保存从不读取或改动 v1 键。
 * @returns {Readonly<{ ok: boolean, revision: number | null, library: object | null,
 *   error: Readonly<{ code: string, message: string }> | null,
 *   warnings: readonly Readonly<{ code: string, key: string | null, message: string }>[] }>}
 */
export function saveInstanceTemplates(storage, library) {
  const warnings = [];
  try {
    const methods = resolveStorage(storage);
    if (!methods.getItem || !methods.setItem || !methods.removeItem) return saveFailure(E.STORAGE_UNAVAILABLE, warnings);

    let normalized;
    try { normalized = normalizeInstanceTemplateLibrary(library); } catch (error) {
      const { code, message } = libraryError(error);
      return saveFailure(code === E.PAYLOAD_TOO_LARGE ? E.PAYLOAD_TOO_LARGE : E.INVALID_LIBRARY, warnings, `${message}，未写入`);
    }

    const primary = readCopy(storage, methods.getItem, KEY, V2_SPEC);
    if (primary.status === "unreadable") return saveFailure(E.READ_FAILED, [...warnings, primary.warning]);
    const staged = readCopy(storage, methods.getItem, STAGED_KEY, V2_SPEC);
    if (staged.status === "unreadable") return saveFailure(E.READ_FAILED, [...warnings, staged.warning]);
    if (primary.warning) warnings.push(primary.warning);
    if (staged.warning) warnings.push(staged.warning);
    const current = Math.max(primary.status === "ok" ? primary.revision : 0, staged.status === "ok" ? staged.revision : 0);
    if (current >= Number.MAX_SAFE_INTEGER) return saveFailure(E.REVISION_OVERFLOW, warnings);
    const revision = current + 1;
    const previousPrimary = typeof primary.raw === "string" ? primary.raw : null;
    const previousStaged = typeof staged.raw === "string" ? staged.raw : null;

    let payload;
    try { payload = serializeEnvelope(normalized, revision); } catch { return saveFailure(E.SERIALIZE_FAILED, warnings); }
    if (payload.length > MAX_CHARS) return saveFailure(E.PAYLOAD_TOO_LARGE, warnings);

    if (primary.status === "invalid" && typeof primary.raw === "string") {
      if (invoke(methods.setItem, storage, [CORRUPT_KEY, primary.raw])) warnings.push(notice(E.CORRUPT_BACKED_UP, CORRUPT_KEY, `${KEY} 已损坏，原始内容已备份到 ${CORRUPT_KEY}`));
      else warnings.push(notice(E.BACKUP_FAILED, CORRUPT_KEY, `${KEY} 已损坏，备份到 ${CORRUPT_KEY} 失败`));
    }

    const abort = (code, extra) => {
      const ok = restore(storage, methods, STAGED_KEY, previousStaged) && (extra ? extra() : true);
      if (ok) return saveFailure(code, warnings);
      warnings.push(notice(E.ROLLBACK_FAILED, STAGED_KEY, "撤销写入前状态失败"));
      return saveFailure(code, warnings, ROLLBACK_FAILED_MESSAGE);
    };

    if (!invoke(methods.setItem, storage, [STAGED_KEY, payload])) return abort(E.STAGED_WRITE_FAILED);
    if (!readsBack(storage, methods.getItem, STAGED_KEY, payload)) return abort(E.STAGED_VERIFY_FAILED);
    if (!invoke(methods.setItem, storage, [KEY, payload])) return abort(E.CANONICAL_WRITE_FAILED);
    if (!readsBack(storage, methods.getItem, KEY, payload)) return abort(E.CANONICAL_VERIFY_FAILED, () => restore(storage, methods, KEY, previousPrimary));
    if (!invoke(methods.removeItem, storage, [STAGED_KEY])) {
      warnings.push(notice(E.CLEANUP_FAILED, STAGED_KEY, `${STAGED_KEY}：删除失败，下次保存时覆盖`));
    }
    return saveResult(true, revision, normalized, null, warnings);
  } catch {
    return saveFailure(E.UNEXPECTED_ERROR, warnings);
  }
}

Object.freeze(loadInstanceTemplates);
Object.freeze(saveInstanceTemplates);
