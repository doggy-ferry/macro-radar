/**
 * Browser-shell adapter for indicator instances.
 *
 * app.js 把图表指标从“definition id 即对象身份”切换为“instance id 即对象身份”。
 * 本模块承载其中不依赖 DOM 的部分，使其可以在 Node 中确定性测试：
 * 启动解析（规范工作区 chart.indicatorInstances > 旧 indicators + indicatorSettings 一次性内存迁移）、
 * 新实例 id 分配、实例操作、规范工作区持久化，以及 v2 模板库的增删改。
 *
 * 模块无 DOM、window、全局 localStorage、时钟或随机数访问；存储与 randomUUID 由调用方注入。
 *
 * 持久化：只有一个规范来源。保存时读取最新的 loadWorkspace(storage, { persistMigration: false }) 结果，
 * 把 4 个图表槽的 indicatorInstances 补丁进 charts（同时去掉竞争的 indicators / indicatorSettings），
 * 保留其余全部工作区字段，再用 saveWorkspace 写回。旧的 northstar.* 键从不被改写或删除，以便回滚。
 */

import {
  addIndicatorInstance, createIndicatorInstance, createIndicatorInstanceCollection, duplicateIndicatorInstance,
  getIndicatorInstance, migrateLegacyIndicatorState, normalizeIndicatorInstanceCollection, replaceIndicatorInstanceSettings,
  serializeIndicatorInstanceCollection,
} from "./indicator-instances.js";
import {
  applyInstanceTemplate, captureInstanceSnapshots, normalizeInstanceTemplateLibrary,
} from "./indicator-template-instances.js";
import { updateCanonicalWorkspace } from "../storage/write-through.js";

export const SHELL_SLOT_COUNT = 4;
const LEGACY_SCRIPTS_KEY = "northstar.customIndicatorScripts";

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
 * 优先级：chart.indicatorInstances（规范工作区）> 旧 indicators + indicatorSettings。
 * 旧状态只在内存中迁移一次，id 为确定性的 `legacy:<definitionId>`。
 */
export function resolveSlotCollection({ chart = {}, catalog }) {
  const warnings = [];
  if (chart?.indicatorInstances !== null && chart?.indicatorInstances !== undefined) {
    try { return { collection: dropUnavailable(normalizeIndicatorInstanceCollection(chart.indicatorInstances), catalog, warnings), source: "canonical", warnings }; } catch (error) {
      warnings.push(warn("INVALID_INSTANCES", `canonical 指标实例无效（${error?.code ?? "UNKNOWN"}），已回退到旧指标字段`));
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

/** 四个图表槽各自独立解析；一个槽损坏不影响其他槽。 */
export function resolveShellInstanceSlots(charts, catalog) {
  const warnings = [], sources = [], collections = [];
  for (let slot = 0; slot < SHELL_SLOT_COUNT; slot += 1) {
    const resolved = resolveSlotCollection({ chart: charts[slot] ?? {}, catalog });
    collections.push(resolved.collection); sources.push(resolved.source);
    warnings.push(...resolved.warnings.map((item) => ({ ...item, slot })));
  }
  return { collections, sources, warnings };
}

/** 返回补丁了 indicatorInstances 的工作区副本；其余字段（含每个 chart 的无关字段）原样保留。 */
export function patchWorkspaceInstances(workspace, collections) {
  const next = { ...workspace };
  const charts = Array.isArray(workspace?.charts) ? workspace.charts : [];
  next.charts = Array.from({ length: SHELL_SLOT_COUNT }, (_, slot) => {
    const { indicators: _legacyIds, indicatorSettings: _legacySettings, ...rest } = charts[slot] ?? {};
    return { ...rest, indicatorInstances: JSON.parse(serializeIndicatorInstanceCollection(collections[slot])) };
  });
  return next;
}

/**
 * 把 4 个槽位的实例集合持久化进规范工作区（与其余字段共用 write-through）。从不抛错；失败时返回 ok:false。
 * 首次保存（只有旧键时）会创建规范工作区；旧 northstar.* 键保持不变。
 */
export function saveShellInstances(storage, collections) {
  if (!Array.isArray(collections) || collections.length !== SHELL_SLOT_COUNT) return { ok: false, error: "需要 4 个图表槽的实例集合" };
  try {
    const result = updateCanonicalWorkspace(storage, (workspace) => { Object.assign(workspace, patchWorkspaceInstances(workspace, collections)); });
    return result.ok ? { ok: true, error: null } : { ok: false, error: result.error };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

/**
 * 自定义脚本列表与 4 个槽位的实例集合在同一次规范工作区更新中成功或失败。
 * 规范写入成功后，旧的 northstar.customIndicatorScripts 镜像仅尽力而为（失败不影响结果）。
 * 失败时不写任何内容：规范工作区、脚本列表与实例全部保持原样，也不写镜像。
 * @returns {{ ok: boolean, changed: boolean, error: string|null, mirrored: boolean }}
 */
export function saveScriptsAndInstances(storage, scripts, collections) {
  if (!Array.isArray(scripts)) return { ok: false, changed: false, error: "scripts 必须是数组", mirrored: false };
  if (!Array.isArray(collections) || collections.length !== SHELL_SLOT_COUNT) return { ok: false, changed: false, error: "需要 4 个图表槽的实例集合", mirrored: false };
  let text;
  try { text = JSON.stringify(scripts); } catch (error) { return { ok: false, changed: false, error: String(error?.message ?? error), mirrored: false }; }
  const result = updateCanonicalWorkspace(storage, (workspace) => {
    workspace.customIndicatorScripts = JSON.parse(text);
    Object.assign(workspace, patchWorkspaceInstances(workspace, collections));
  });
  if (!result.ok) return { ok: false, changed: false, error: result.error, mirrored: false };
  let mirrored = true;
  try { storage.setItem(LEGACY_SCRIPTS_KEY, text); } catch { mirrored = false; }
  return { ok: true, changed: result.changed, error: null, mirrored };
}
/**
 * 脚本告警来源：新导入规则的 sourceRef.scriptId 始终是所选指标实例的 id，包括迁移实例
 * （`legacy:<definitionId>`）。规则因此绑定到具体实例，复制或重排后不会改指向。
 * 升级前已导入的、以 definitionId 为 scriptId 的旧规则只通过 resolveScriptAlertInstance 的回退兼容，
 * 新规则从不生成 definitionId 引用。
 */
export function scriptAlertSourceId(instance) {
  return instance.id;
}
/**
 * 解析脚本告警来源：先按实例 id（ref.slot 优先，其次其余槽位，因为主 / 副图交换会移动实例），
 * 再回退到旧的 definitionId 引用（ref.slot 中第一个该定义的实例）。找不到返回 null。
 * @returns {{ slot: number, instance: object, via: "instance"|"definition" } | null}
 */
export function resolveScriptAlertInstance(collections, ref) {
  if (!ref) return null;
  const order = [ref.slot, ...collections.map((_, slot) => slot).filter((slot) => slot !== ref.slot)];
  for (const slot of order) {
    const instance = collections[slot]?.instances.find((item) => item.id === ref.scriptId);
    if (instance) return { slot, instance, via: "instance" };
  }
  const instance = collections[ref.slot]?.instances.find((item) => item.definitionId === ref.scriptId);
  return instance ? { slot: ref.slot, instance, via: "definition" } : null;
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
