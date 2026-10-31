/**
 * Canonical workspace write-through.
 *
 * 规范工作区（northstar.workspace.v1）是唯一的事实来源。壳层的每一次状态变更都经由
 * writeThroughWorkspace：读取最新的规范工作区（loadWorkspace，persistMigration:false），
 * 只改动被变更的字段，其余字段原样保留，再用 saveWorkspace 写回。只有规范写入成功后，
 * 才会把同样的值镜像到旧的 northstar.* 键（仅为回滚兼容，从不被读回、从不用于刷新规范工作区）。
 *
 * 首次变更发生在只有旧键的档案上时，loadWorkspace 返回的是旧键迁移出的工作区（与启动时
 * 内存里看到的相同），本次写入因此创建规范工作区；此后旧键不再参与读取。
 *
 * 模块无 DOM、window、全局 localStorage、时钟或随机数访问；storage 由调用方注入。从不抛错。
 */

import { loadWorkspace, saveWorkspace } from "./workspace.js";

const SECONDARY = [1, 2, 3];

const flag = (text) => text === "true";
const json = (text) => JSON.parse(text);
const plain = (text) => text;
const number = (text) => Number(text);

/** 每个旧键：如何解析壳层写入的字符串，以及如何把值补丁进工作区。 */
const FIELD_WRITERS = Object.freeze({
  "northstar.symbol": [plain, (ws, v) => { ws.charts[0].symbol = v; }],
  "northstar.timeframe": [plain, (ws, v) => { ws.charts[0].timeframe = v; }],
  "northstar.chartType": [plain, (ws, v) => { ws.charts[0].chartType = v; }],
  "northstar.secondarySymbols": [json, (ws, v) => perSecondary(ws, v, "symbol")],
  "northstar.secondaryTimeframes": [json, (ws, v) => perSecondary(ws, v, "timeframe")],
  "northstar.secondaryChartTypes": [json, (ws, v) => perSecondary(ws, v, "chartType")],
  "northstar.drawings": [json, (ws, v) => { ws.charts[0].drawings = v; }],
  "northstar.secondaryDrawings": [json, (ws, v) => perSecondary(ws, v, "drawings")],
  "northstar.nextDrawingId": [number, (ws, v) => { ws.nextDrawingId = v; }],
  "northstar.subPaneWeights": [json, (ws, v) => { v.forEach((weights, slot) => { if (ws.charts[slot]) ws.charts[slot].subPaneWeights = weights; }); }],
  "northstar.secondaryViews": [json, (ws, v) => perSecondary(ws, v, "view")],
  "northstar.secondaryPriceScales": [json, (ws, v) => perSecondary(ws, v, "priceScale")],
  "northstar.secondaryPriceOffsets": [json, (ws, v) => perSecondary(ws, v, "priceOffset")],
  "northstar.chartLayout": [plain, (ws, v) => { ws.layout.chartLayout = v; }],
  "northstar.chartsLinked": [flag, (ws, v) => { ws.layout.chartsLinked = v; }],
  "northstar.activeChartSlot": [number, (ws, v) => { ws.layout.activeChartSlot = v; }],
  "northstar.theme": [plain, (ws, v) => { ws.preferences.theme = v; }],
  "northstar.sessionMode": [plain, (ws, v) => { ws.preferences.sessionMode = v; }],
  "northstar.activeRange": [plain, (ws, v) => { ws.preferences.activeRange = v; }],
  "northstar.corporateEvents": [json, (ws, v) => { ws.preferences.corporateEvents = v; }],
  "northstar.magnet": [flag, (ws, v) => { ws.preferences.magnet = v; }],
  "northstar.keepDrawing": [flag, (ws, v) => { ws.preferences.keepDrawing = v; }],
  "northstar.drawingFavorites": [json, (ws, v) => { ws.preferences.drawingFavorites = v; }],
  "northstar.panelClosed": [flag, (ws, v) => { ws.preferences.panelClosed = v; }],
  "northstar.subchartHeight": [number, (ws, v) => { ws.preferences.subchartHeight = v; }],
  "northstar.customIndicatorScripts": [json, (ws, v) => { ws.customIndicatorScripts = v; }],
  "northstar.scriptAlertLog": [json, (ws, v) => { ws.scriptAlertLog = v; }],
  "northstar.savedAt": [plain, (ws, v) => { ws.savedAt = v; }],
});

function perSecondary(ws, values, field) {
  if (!Array.isArray(values)) throw new TypeError(`${field} 需要按图表槽排列的数组`);
  SECONDARY.forEach((slot, index) => { if (index < values.length && ws.charts[slot]) ws.charts[slot][field] = values[index]; });
}

/** 壳层可写入的旧键（含义与 LEGACY_KEYS 中的工作区字段一一对应；指标键由 indicatorInstances 取代）。 */
export const WRITE_THROUGH_KEYS = Object.freeze(Object.keys(FIELD_WRITERS));

/** 键序无关的稳定序列化，用于比较变更前后的工作区内容。 */
function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
}

/**
 * 读取最新规范工作区，应用 mutate(workspace)，再保存。mutate 直接修改传入的副本。
 * 变更前后内容相同则不保存（不增加 revision、不重写存储），changed 为 false。
 * @returns {{ ok: boolean, changed: boolean, error: string|null, warnings: string[] }}
 */
export function updateCanonicalWorkspace(storage, mutate) {
  try {
    const loaded = loadWorkspace(storage, { persistMigration: false });
    const before = stableStringify(loaded.workspace);
    mutate(loaded.workspace);
    if (stableStringify(loaded.workspace) === before) return { ok: true, changed: false, error: null, warnings: [...loaded.warnings] };
    const saved = saveWorkspace(storage, loaded.workspace);
    return { ok: saved.ok, changed: saved.ok, error: saved.error, warnings: [...loaded.warnings, ...saved.warnings] };
  } catch (error) {
    return { ok: false, changed: false, error: String(error?.message ?? error), warnings: [] };
  }
}
/**
 * 与旧 localStorage.setItem(key, text) 同形的写入：text 是壳层原本写入旧键的字符串。
 * 先写规范工作区（内容未变化时跳过保存）；成功后再把 text 镜像到旧键（尽力而为，失败不影响结果），
 * 因此兼容镜像在无变更时依然保持最新。
 * @returns {{ ok: boolean, changed: boolean, error: string|null, mirrored: boolean }}
 */
export function writeThroughWorkspace(storage, key, text) {
  const writer = FIELD_WRITERS[key];
  if (!writer) return { ok: false, changed: false, error: `未映射的工作区键 ${String(key)}`, mirrored: false };
  const [parse, apply] = writer;
  let value;
  try { value = parse(String(text)); } catch (error) { return { ok: false, changed: false, error: `值无法解析：${String(error?.message ?? error)}`, mirrored: false }; }
  const result = updateCanonicalWorkspace(storage, (workspace) => apply(workspace, value));
  if (!result.ok) return { ok: false, changed: false, error: result.error, mirrored: false };
  let mirrored = true;
  try { storage.setItem(key, String(text)); } catch { mirrored = false; }
  return { ok: true, changed: result.changed, error: null, mirrored };
}
