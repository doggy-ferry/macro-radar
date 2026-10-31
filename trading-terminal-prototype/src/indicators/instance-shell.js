/**
 * Browser-shell adapter for indicator instances.
 *
 * app.js 把图表指标从“definition id 即对象身份”切换为“instance id 即对象身份”。
 * 本模块承载其中不依赖 DOM 的部分，使其可以在 Node 中确定性测试：
 * 启动解析（已保存实例 > 规范工作区 indicatorInstances > 旧状态一次性内存迁移）、
 * 新实例 id 分配、每个图表槽的实例持久化、实例操作，以及 v2 模板库的增删改。
 *
 * 模块无 DOM、window、全局 localStorage、时钟或随机数访问；存储与 randomUUID 由调用方注入。
 *
 * 持久化：实例集合写入独立键 SHELL_INSTANCE_STORAGE_KEY（4 个图表槽各一个 v1 集合），
 * 旧的 northstar.indicators / northstar.indicatorSettings 键保持原样不被改写或删除，
 * 以便回滚。壳层从不写规范工作区信封，因此不存在两个竞争的指标表示。
 */

import {
  addIndicatorInstance, createIndicatorInstance, createIndicatorInstanceCollection, duplicateIndicatorInstance,
  getIndicatorInstance, migrateLegacyIndicatorState, normalizeIndicatorInstanceCollection, replaceIndicatorInstanceSettings,
  serializeIndicatorInstanceCollection,
} from "./indicator-instances.js";
import {
  applyInstanceTemplate, captureInstanceSnapshots, normalizeInstanceTemplateLibrary,
} from "./indicator-template-instances.js";

export const SHELL_INSTANCE_STORAGE_KEY = "northstar.indicatorInstances.v1";
export const SHELL_INSTANCE_STORAGE_SCHEMA = "northstar.indicatorInstances";
export const SHELL_INSTANCE_STORAGE_VERSION = 1;
export const SHELL_SLOT_COUNT = 4;

const NAME_LIMIT = 80;
const DUPLICATE_SUFFIX = " 副本";
const LEGACY_PREFIX = "legacy:";

/** 目录只保留迁移需要的字段，避免把自定义脚本源码交给校验。 */
export function buildDefinitionCatalog(definitions) {
  const catalog = Object.create(null);
  for (const item of definitions) {
    catalog[item.id] = { id: item.id, name: item.name, shortName: item.shortName, defaults: item.defaults };
  }
  return catalog;
}

function warn(code, message, extra = {}) { return Object.freeze({ code, message, ...extra }); }

function clipName(value, fallback) {
  const source = typeof value === "string" && value.trim() ? value.trim() : fallback;
  const chars = [...source];
  while (chars.join("").length > NAME_LIMIT) chars.pop();
  return chars.join("").trim() || fallback.slice(0, NAME_LIMIT);
}

/**
 * 新实例 id 工厂。优先使用注入的 randomUUID；缺失或产生冲突时回退到带计数器的
 * 候选，并始终用 isTaken 做冲突检查。返回的 id 永不以保留的 `legacy:` 前缀开头。
 */
export function createInstanceIdFactory({ randomUUID, isTaken = () => false } = {}) {
  let counter = 0;
  const issued = new Set();
  const free = (candidate) => !issued.has(candidate) && !isTaken(candidate);
  return function nextInstanceId() {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let uuid = null;
      try { uuid = typeof randomUUID === "function" ? randomUUID() : null; } catch { uuid = null; }
      if (typeof uuid !== "string" || !uuid) break;
      const candidate = `ind-${uuid}`;
      if (free(candidate)) { issued.add(candidate); return candidate; }
    }
    for (;;) {
      counter += 1;
      const candidate = `ind-local-${counter}`;
      if (free(candidate)) { issued.add(candidate); return candidate; }
    }
  };
}

/** 实例默认的副图窗格键。旧状态迁移实例沿用 `pane-<definitionId>`，保留已保存的窗格权重。 */
export function defaultSubPaneKey(instance) {
  return `pane-${instance.id.startsWith(LEGACY_PREFIX) ? instance.definitionId : instance.id}`;
}

export function createInstanceFromDefinition(definition, id) {
  return createIndicatorInstance({
    id,
    definitionId: definition.id,
    name: clipName(definition.shortName, clipName(definition.name, definition.id)),
    settings: structuredClone(definition.defaults),
  });
}

function dropUnavailable(collection, catalog, warnings) {
  const kept = collection.instances.filter((instance) => {
    if (catalog[instance.definitionId]) return true;
    warnings.push(warn("UNAVAILABLE_DEFINITION", `指标定义“${instance.definitionId}”不可用，已跳过`, { definitionId: instance.definitionId, instanceId: instance.id }));
    return false;
  });
  return kept.length === collection.instances.length ? collection : createIndicatorInstanceCollection(kept);
}

/** 旧去重只在迁移之前执行，且只作用于 activeIds 本身。 */
function legacyActiveIds(value) {
  return Array.isArray(value) ? [...new Set(value.filter((id) => typeof id === "string"))] : [];
}

/**
 * 解析一个图表槽的实例集合。
 * 优先级：saved（壳层自己最近的写入）> chart.indicatorInstances（规范工作区）> 旧 indicators + indicatorSettings。
 * 旧状态只在内存中迁移一次，id 为确定性的 `legacy:<definitionId>`。
 */
export function resolveSlotCollection({ saved = null, chart = {}, catalog }) {
  const warnings = [];
  for (const [source, candidate] of [["saved", saved], ["canonical", chart?.indicatorInstances]]) {
    if (candidate === null || candidate === undefined) continue;
    try { return { collection: dropUnavailable(normalizeIndicatorInstanceCollection(candidate), catalog, warnings), source, warnings }; } catch (error) {
      warnings.push(warn("INVALID_INSTANCES", `${source} 指标实例无效（${error?.code ?? "UNKNOWN"}），已回退到下一来源`));
    }
  }
  try {
    const migrated = migrateLegacyIndicatorState(legacyActiveIds(chart?.indicators), chart?.indicatorSettings ?? {}, catalog);
    warnings.push(...migrated.warnings);
    return { collection: migrated.collection, source: "legacy", warnings };
  } catch (error) {
    warnings.push(warn("MIGRATION_FAILED", `旧指标状态无法迁移（${error?.code ?? "UNKNOWN"}），该图表使用空指标列表`));
    return { collection: createIndicatorInstanceCollection([]), source: "empty", warnings };
  }
}

function readSavedSlots(storage, warnings) {
  let raw = null;
  try { raw = storage.getItem(SHELL_INSTANCE_STORAGE_KEY); } catch {
    warnings.push(warn("READ_FAILED", `${SHELL_INSTANCE_STORAGE_KEY} 读取失败`));
    return [];
  }
  if (raw === null || raw === undefined) return [];
  let parsed;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  if (!parsed || typeof parsed !== "object" || parsed.schema !== SHELL_INSTANCE_STORAGE_SCHEMA || !Array.isArray(parsed.slots)) {
    warnings.push(warn("INVALID_STORED_INSTANCES", `${SHELL_INSTANCE_STORAGE_KEY} 结构无效，已回退到工作区 / 旧状态`));
    return [];
  }
  if (parsed.version !== SHELL_INSTANCE_STORAGE_VERSION) {
    warnings.push(warn("UNSUPPORTED_VERSION", `${SHELL_INSTANCE_STORAGE_KEY} 版本 ${String(parsed.version)} 不受支持，已回退到工作区 / 旧状态`));
    return [];
  }
  return parsed.slots;
}

/** 四个图表槽各自独立解析；一个槽损坏不影响其他槽。 */
export function loadShellInstanceSlots(storage, charts, catalog) {
  const warnings = [];
  const savedSlots = readSavedSlots(storage, warnings);
  const sources = [], collections = [];
  for (let slot = 0; slot < SHELL_SLOT_COUNT; slot += 1) {
    const resolved = resolveSlotCollection({ saved: savedSlots[slot] ?? null, chart: charts[slot] ?? {}, catalog });
    collections.push(resolved.collection); sources.push(resolved.source);
    warnings.push(...resolved.warnings.map((item) => ({ ...item, slot })));
  }
  return { collections, sources, warnings };
}

/** 写入全部槽位。从不抛错；失败时返回 ok:false 并保持旧值不变。 */
export function saveShellInstanceSlots(storage, collections) {
  try {
    if (!Array.isArray(collections) || collections.length !== SHELL_SLOT_COUNT) return { ok: false, error: "需要 4 个图表槽的实例集合" };
    const slots = collections.map((collection) => serializeIndicatorInstanceCollection(collection));
    storage.setItem(SHELL_INSTANCE_STORAGE_KEY, `{"schema":${JSON.stringify(SHELL_INSTANCE_STORAGE_SCHEMA)},"version":${SHELL_INSTANCE_STORAGE_VERSION},"slots":[${slots.join(",")}]}`);
    return { ok: true, error: null };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

/** 复制：新 id、完整复制 settings，副本不继承来源的显式副图窗格键，因此默认拥有独立窗格。 */
export function duplicateInstance(collection, sourceId, newId) {
  const source = getIndicatorInstance(collection, sourceId);
  if (!source) return duplicateIndicatorInstance(collection, sourceId, { id: newId });
  const duplicated = duplicateIndicatorInstance(collection, sourceId, { id: newId, name: clipName(`${source.name}${DUPLICATE_SUFFIX}`, source.name) });
  const { subPane: _omitted, ...settings } = getIndicatorInstance(duplicated, newId).settings;
  return replaceIndicatorInstanceSettings(duplicated, newId, settings);
}

/** 末尾追加一个全新实例（即使该定义已存在）。 */
export function appendDefinitionInstance(collection, definition, id) {
  return addIndicatorInstance(collection, createInstanceFromDefinition(definition, id));
}

/** 用顺序 ids 重排；ids 必须恰好是集合中的全部实例 id。 */
export function reorderInstances(collection, orderedIds) {
  const byId = new Map(collection.instances.map((instance) => [instance.id, instance]));
  if (orderedIds.length !== byId.size || new Set(orderedIds).size !== byId.size || orderedIds.some((id) => !byId.has(id))) {
    throw new RangeError("orderedIds 必须恰好列出全部实例 id");
  }
  return createIndicatorInstanceCollection(orderedIds.map((id) => byId.get(id)));
}

export function snapshotsFromCollection(collection) {
  return captureInstanceSnapshots(collection.instances.map(({ definitionId, name, settings }) => ({ definitionId, name, settings })));
}

/** 把 v1 / v2 模板应用成全新的、与模板和其他槽位无共享身份的实例集合。 */
export function applyTemplateToCollection(template, catalog, createId) {
  const applied = applyInstanceTemplate(template, Object.keys(catalog), (snapshot, index) => createId(snapshot, index));
  return { collection: createIndicatorInstanceCollection(applied.instances), warnings: applied.warnings, templateId: applied.templateId };
}

/* v2 模板库的纯变更函数（领域模块只提供读取 / 捕获 / 应用）。 */

function templateIndex(library, id) { return library.templates.findIndex((template) => template.id === id); }

function updateTemplates(library, mutate) {
  const current = normalizeInstanceTemplateLibrary(library);
  return normalizeInstanceTemplateLibrary({ version: current.version, templates: mutate([...current.templates]) });
}

export function getInstanceTemplate(library, id) {
  const index = templateIndex(library, id);
  return index === -1 ? null : library.templates[index];
}

export function addInstanceTemplate(library, template) {
  return updateTemplates(library, (templates) => [...templates, template]);
}

export function renameInstanceTemplate(library, id, name, now) {
  return updateTemplates(library, (templates) => {
    const index = templateIndex({ templates }, id);
    if (index === -1) throw new RangeError(`模板“${id}”不存在`);
    templates[index] = { ...templates[index], name, updatedAt: now };
    return templates;
  });
}

export function replaceInstanceTemplateSnapshots(library, id, snapshots, now) {
  return updateTemplates(library, (templates) => {
    const index = templateIndex({ templates }, id);
    if (index === -1) throw new RangeError(`模板“${id}”不存在`);
    templates[index] = { ...templates[index], indicators: captureInstanceSnapshots(snapshots), updatedAt: now };
    return templates;
  });
}

export function removeInstanceTemplate(library, id) {
  return updateTemplates(library, (templates) => {
    const index = templateIndex({ templates }, id);
    if (index === -1) throw new RangeError(`模板“${id}”不存在`);
    templates.splice(index, 1);
    return templates;
  });
}

/** 内置指标计算缓存键：定义 + 归一化参数。从不包含显示名称或实例 id，数据版本由调用方的 WeakMap 承担。 */
export function calculationCacheKey(definitionId, params) {
  return `${definitionId}|${JSON.stringify(params)}`;
}
