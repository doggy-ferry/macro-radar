import { loadWorkspace } from "./src/storage/index.js";
import { computeIndicator } from "./src/indicators/index.js";
import { MarketSeriesRegistry, RefreshScheduler } from "./src/data/index.js";
import { captureViewportAnchor, restoreViewportAnchor } from "./src/chart/viewport-anchor.js";
import { MAX_SCRIPT_VERSIONS, clearDraft, commitScriptSave, createScriptRecord, listVersions, readDraft, shouldRestoreDraft, writeDraft } from "./src/scripts/versions.js";
import { diffScriptSources } from "./src/scripts/diff.js";
import { countSourceLines, locateDiagnostic } from "./src/scripts/diagnostics.js";
import { applyCompletion, getCompletions, getSignatureHelp } from "./src/scripts/completion.js";
import { SCRIPT_PACKAGE_LIMITS, SCRIPT_PACKAGE_MIME, createScriptPackage, parseScriptPackage, scriptPackageFilename, serializeScriptPackage } from "./src/scripts/package.js";
import {
  atr as scriptAtr, barsSince as scriptBarsSince, mom as scriptMom, nz as scriptNz,
  rma as scriptRma, roc as scriptRoc, sum as scriptSum, trueRange as scriptTrueRange,
  valueWhen as scriptValueWhen, variance as scriptVariance, wma as scriptWma,
} from "./src/scripts/series-functions.js";
import { ALERT_CONFIRMATIONS, ALERT_FREQUENCIES, evaluateAlert } from "./src/scripts/alert-policy.js";
import { loadAlertRuntime, saveAlertRuntime } from "./src/scripts/alert-runtime-storage.js";
import { cloneAlert, removeAlert, setAlertEnabled, updateAlert } from "./src/scripts/alert-registry.js";
import { loadAlertRegistry, saveAlertRegistry } from "./src/scripts/alert-registry-storage.js";
import {
  ALERT_CONFIRMATION_LABELS, ALERT_FREQUENCY_LABELS, SCRIPT_ALERT_STATUS_LABELS, buildAlertEditPatch, parseScriptAlertSourceRef,
  reconcileScriptAlertImport, scriptAlertRuleStatus, selectEvaluableScriptAlerts, shouldBootstrapScriptAlerts,
} from "./src/scripts/alert-manager.js";
import {
  PRICE_ALERT_CONDITION_LABELS, PRICE_ALERT_INDICATOR_LABEL, PRICE_ALERT_STATUS_LABELS, addPriceAlert, buildPriceAlertRule, buildPriceAlertSample,
  canonicalPriceTarget, editPriceAlertRule, listPriceAlertLines, parsePriceTargetInput, priceAlertRuleStatus, priceAlertRuleView,
  roundPriceTarget, selectEvaluablePriceAlerts,
} from "./src/scripts/price-alerts.js";
import { addWatchlistEntry, moveWatchlistEntry, removeWatchlistEntry } from "./src/watchlist/watchlist.js";
import { loadWatchlist, saveWatchlist } from "./src/watchlist/watchlist-storage.js";
import { escapeWatchlistHtml, selectWatchlistQuotes, watchlistEntryFromSymbol, watchlistQuoteRequest, watchlistRowHtml } from "./src/watchlist/watchlist-view.js";
import { captureInstanceTemplate } from "./src/indicators/indicator-template-instances.js";
import { loadInstanceTemplates, saveInstanceTemplates } from "./src/indicators/indicator-template-instance-storage.js";
import {
  createIndicatorInstanceCollection, removeIndicatorInstance, renameIndicatorInstance, replaceIndicatorInstanceSettings,
} from "./src/indicators/indicator-instances.js";
import {
  addInstanceTemplate, appendDefinitionInstance, applyTemplateToCollection, buildDefinitionCatalog, calculationCacheKey,
  createInstanceIdFactory, defaultSubPaneKey, duplicateInstance, getInstanceTemplate, removeInstanceTemplate,
  renameInstanceTemplate, reorderInstances, replaceInstanceTemplateSnapshots, resolveScriptAlertInstance, resolveShellInstanceSlots, saveShellInstances, scriptAlertSourceId, snapshotsFromCollection,
} from "./src/indicators/instance-shell.js";
import { writeThroughWorkspace } from "./src/storage/write-through.js";

function sameScriptAlertState(left, right) {
  return Boolean(left && right) && left.version === right.version && left.previousCondition === right.previousCondition
    && left.lastEvaluatedBarTime === right.lastEvaluatedBarTime && left.lastTriggeredBarTime === right.lastTriggeredBarTime
    && left.triggeredOnce === right.triggeredOnce && left.sequence === right.sequence;
}

const DEBUG_MODE = new URLSearchParams(window.location.search).has("debug");
if (DEBUG_MODE) {
  window.addEventListener("error", (event) => { document.title = `Northstar Error · ${event.message}`; });
  window.addEventListener("unhandledrejection", (event) => { document.title = `Northstar Rejection · ${event.reason?.message || event.reason}`; });
}

const symbols = [
  { code: "NVDA", name: "NVIDIA Corporation", exchange: "NASDAQ", price: 187.62, change: 1.85, type: "股票" },
  { code: "QQQ", name: "Invesco QQQ Trust", exchange: "NASDAQ", price: 621.48, change: .74, type: "ETF" },
  { code: "SPY", name: "SPDR S&P 500 ETF", exchange: "NYSE ARCA", price: 683.21, change: .31, type: "ETF" },
  { code: "TSLA", name: "Tesla, Inc.", exchange: "NASDAQ", price: 439.74, change: -1.42, type: "股票" },
  { code: "AAPL", name: "Apple Inc.", exchange: "NASDAQ", price: 262.13, change: .56, type: "股票" },
  { code: "MSFT", name: "Microsoft Corporation", exchange: "NASDAQ", price: 520, change: 0, type: "股票" },
  { code: "AMZN", name: "Amazon.com, Inc.", exchange: "NASDAQ", price: 220, change: 0, type: "股票" },
  { code: "META", name: "Meta Platforms, Inc.", exchange: "NASDAQ", price: 620, change: 0, type: "股票" },
  { code: "BTCUSD", providerCode: "BTC-USD", name: "Bitcoin / U.S. Dollar", exchange: "CRYPTO", price: 107842.6, change: 2.18, type: "加密货币", aliases: "比特币" },
  { code: "USDJPY", providerCode: "JPY=X", name: "U.S. Dollar / Japanese Yen", exchange: "FX", price: 150.32, change: .12, type: "外汇", aliases: "美元 日元" },
  { code: "CL=F", name: "WTI Crude Oil Futures", exchange: "NYMEX", price: 90, change: 0, type: "商品期货", aliases: "原油 石油 美油 WTI crude oil" },
  { code: "BZ=F", name: "Brent Crude Oil Futures", exchange: "NYMEX", price: 94, change: 0, type: "商品期货", aliases: "布伦特原油 Brent oil" },
  { code: "GC=F", name: "Gold Futures", exchange: "COMEX", price: 4100, change: 0, type: "商品期货", aliases: "黄金 金 Gold" },
  { code: "SI=F", name: "Silver Futures", exchange: "COMEX", price: 50, change: 0, type: "商品期货", aliases: "白银 Silver" },
  { code: "NG=F", name: "Natural Gas Futures", exchange: "NYMEX", price: 3, change: 0, type: "商品期货", aliases: "天然气 Natural Gas" },
  { code: "HG=F", name: "Copper Futures", exchange: "COMEX", price: 6, change: 0, type: "商品期货", aliases: "铜 Copper" },
  { code: "ZC=F", name: "Corn Futures", exchange: "CBOT", price: 470, change: 0, type: "商品期货", aliases: "玉米 Corn" },
  { code: "ZW=F", name: "Wheat Futures", exchange: "CBOT", price: 560, change: 0, type: "商品期货", aliases: "小麦 Wheat" },
];
const REALTIME_MARGIN_BARS = 8;
const MAX_FUTURE_BARS = 200;
const LIVE_REFRESH_MS = 12000;
const LIVE_REFRESH_MAX_MS = 60000;
const WATCHLIST_REFRESH_MS = 30000;
const timeframeStepMs = (timeframe = state?.timeframe) => ({ "1m": 60000, "5m": 300000, "15m": 900000, "1h": 3600000, "1D": 86400000, "1W": 604800000 })[timeframe] || 86400000;

const indicators = [
  { id: "MA20", name: "移动平均线", shortName: "MA", overlay: true, defaults: { visible: true, period: 20, color: "#f0b95a", width: 1.4 } },
  { id: "MA50", name: "移动平均线", shortName: "MA", overlay: true, defaults: { visible: true, period: 50, color: "#6d8dff", width: 1.5 } },
  { id: "EMA12", name: "指数移动平均线", shortName: "EMA", overlay: true, defaults: { visible: true, period: 12, color: "#e971b8", width: 1.4 } },
  { id: "BB", name: "布林带", shortName: "BB", overlay: true, defaults: { visible: true, period: 20, multiplier: 2, color: "#8aa3ff", width: 1 } },
  { id: "VWAP", name: "成交量加权均价", shortName: "VWAP", overlay: true, defaults: { visible: true, anchor: "session", source: "hlc3", color: "#37b9d8", width: 1.2 } },
  { id: "RSI", name: "相对强弱指数", shortName: "RSI", overlay: false, defaults: { visible: true, period: 14, upper: 70, lower: 30, color: "#a88bff", width: 1.4 } },
  { id: "MACD", name: "指数平滑异同移动平均线", shortName: "MACD", overlay: false, defaults: { visible: true, fast: 12, slow: 26, signal: 9, color: "#1fc7a0", width: 1.1 } },
  { id: "VOL", name: "成交量", shortName: "Volume", overlay: true, defaults: { visible: true, maPeriod: 20, color: "#7d8797", width: 1 } },
];

const drawingFamilies = {
  trend: {
    title: "趋势工具",
    sections: [
      { title: "线条", tools: [
        { id: "trend", name: "趋势线", glyph: "╱", shortcut: "Alt+T" },
        { id: "ray", name: "射线", glyph: "↗" },
        { id: "info-line", name: "信息线", glyph: "↗" },
        { id: "extended", name: "延长线", glyph: "⟋" },
        { id: "angle", name: "趋势角度", glyph: "∠" },
        { id: "horizontal", name: "水平线", glyph: "―", shortcut: "Alt+H" },
        { id: "horizontal-ray", name: "水平射线", glyph: "→", shortcut: "Alt+J" },
        { id: "vertical", name: "垂直线", glyph: "│", shortcut: "Alt+V" },
        { id: "crossline", name: "十字线", glyph: "＋", shortcut: "Alt+C" },
      ] },
      { title: "通道", tools: [
        { id: "parallel", name: "平行通道", glyph: "∥" },
        { id: "regression", name: "回归趋势", glyph: "≋" },
        { id: "flat-channel", name: "平顶 / 平底", glyph: "⊏" },
        { id: "disjoint", name: "不相交通道", glyph: "⋰" },
      ] },
      { title: "分叉线", tools: [
        { id: "pitchfork", name: "分叉线", glyph: "⑂" },
        { id: "schiff", name: "希夫分叉线", glyph: "⑂" },
        { id: "modified-schiff", name: "调整希夫分叉线", glyph: "⑂" },
        { id: "inside-pitchfork", name: "内部分叉线", glyph: "⑂" },
      ] },
    ],
  },
  fib: { title: "江恩和斐波那契", sections: [{ title: "斐波那契", tools: [
    { id: "fib", name: "斐波那契回撤", glyph: "≡" }, { id: "fib-extension", name: "趋势扩展", glyph: "≣" },
    { id: "fib-channel", name: "斐波那契通道", glyph: "∥" }, { id: "fib-time", name: "斐波那契时间", glyph: "⋮" },
  ] }, { title: "江恩", tools: [{ id: "gann-box", name: "江恩箱", glyph: "▦" }, { id: "gann-fan", name: "江恩扇", glyph: "≋" }] }] },
  pattern: { title: "形态", sections: [{ title: "图表形态", tools: [
    { id: "pattern", name: "XABCD 形态", glyph: "◇" }, { id: "cypher", name: "赛福形态", glyph: "⌁" },
    { id: "head-shoulders", name: "头肩形态", glyph: "♒" }, { id: "triangle", name: "三角形态", glyph: "△" },
  ] }, { title: "艾略特波浪", tools: [{ id: "elliott-impulse", name: "艾略特脉冲波", glyph: "〽" }, { id: "elliott-correction", name: "艾略特修正浪", glyph: "⌁" }] }] },
  forecast: { title: "预测和测量", sections: [{ title: "预测", tools: [
    { id: "measure", name: "多头仓位", glyph: "↔" }, { id: "short-position", name: "空头仓位", glyph: "↔" },
    { id: "price-range", name: "价格范围", glyph: "↕" }, { id: "date-range", name: "日期范围", glyph: "↔" },
  ] }, { title: "基于成交量", tools: [{ id: "anchored-vwap", name: "锚定 VWAP", glyph: "⌗" }, { id: "volume-profile", name: "固定范围成交量分布", glyph: "▤" }] }] },
  shape: { title: "画笔和图形", sections: [{ title: "笔刷", tools: [{ id: "brush", name: "画笔", glyph: "⌁" }, { id: "highlighter", name: "荧光笔", glyph: "▰" }] }, { title: "形状", tools: [
    { id: "rectangle", name: "矩形", glyph: "□" }, { id: "circle", name: "圆", glyph: "○" }, { id: "polyline", name: "折线", glyph: "⌁" }, { id: "curve", name: "曲线", glyph: "⌒" },
  ] }] },
  annotation: { title: "文字和注释", sections: [{ title: "文字和笔记", tools: [
    { id: "note", name: "文字", glyph: "T" }, { id: "price-note", name: "价格笔记", glyph: "▣" },
    { id: "callout", name: "标注", glyph: "▱" }, { id: "comment", name: "评论", glyph: "◯" }, { id: "flag", name: "旗标", glyph: "⚑" },
  ] }] },
};
const multiPointRequirements = { pattern: 5, cypher: 5, "head-shoulders": 5, triangle: 3, "elliott-impulse": 6, "elliott-correction": 4, polyline: 4 };

/** The canonical workspace is the only source of truth: every persisted setting is patched into it first, then mirrored to the legacy northstar.* key for rollback only. */
function writeWorkspaceKey(key, text) {
  const result = writeThroughWorkspace(localStorage, key, text);
  if (!result.ok) console.warn("Northstar workspace write failed:", key, result.error);
  else if (!result.mirrored) console.warn("Northstar legacy mirror write failed:", key);
  return result.ok;
}

const initialWorkspaceResult = loadWorkspace(localStorage, { persistMigration: false });
const initialWorkspace = initialWorkspaceResult.workspace;
const initialCharts = initialWorkspace.charts;
const initialScriptAlertRuntime = loadAlertRuntime(localStorage);
const initialAlertRegistry = loadAlertRegistry(localStorage);
const initialWatchlist = loadWatchlist(localStorage);
const initialIndicatorTemplates = loadInstanceTemplates(localStorage);
if (initialWatchlist.warnings.length) console.warn("Northstar watchlist recovery:", initialWatchlist.warnings);
if (initialIndicatorTemplates.warnings.length) console.warn("Northstar indicator template recovery:", initialIndicatorTemplates.warnings);
if (initialWorkspaceResult.warnings.length) console.warn("Northstar workspace recovery:", initialWorkspaceResult.warnings);
if (initialScriptAlertRuntime.warnings.length) console.warn("Northstar script alert state recovery:", initialScriptAlertRuntime.warnings);
if (initialAlertRegistry.warnings.length) console.warn("Northstar alert registry recovery:", initialAlertRegistry.warnings);
if (DEBUG_MODE) document.title = `Northstar Debug · ${initialWorkspaceResult.source} · ${initialCharts[0].indicators?.length ?? initialCharts[0].indicatorInstances?.instances.length ?? 0} indicators`;

const customIndicatorScripts = initialWorkspace.customIndicatorScripts.filter((item) => item?.id && item?.source);
customIndicatorScripts.forEach((item) => indicators.push({
  id: item.id,
  name: item.title || "自定义指标",
  shortName: item.title || "自定义",
  overlay: item.overlay !== false,
  custom: true,
  source: item.source,
  defaults: { visible: true, pane: item.overlay === false ? "sub" : "main", color: item.color || "#6d8dff", width: 1.5 },
}));

// Indicator identity is the instance id; definitionId only selects the calculation. Legacy indicators + indicatorSettings
// are migrated once in memory (deterministic `legacy:<definitionId>` ids) and the legacy localStorage keys are never rewritten.
const initialIndicatorInstances = resolveShellInstanceSlots(initialCharts, buildDefinitionCatalog(indicators));
if (initialIndicatorInstances.warnings.length) console.warn("Northstar indicator instance recovery:", initialIndicatorInstances.warnings);

const state = {
  symbol: initialCharts[0].symbol,
  timeframe: initialCharts[0].timeframe,
  // One frozen indicator-instance collection per chart slot (index 0 = main chart); replaced, never mutated.
  indicatorInstances: initialIndicatorInstances.collections,
  indicatorPointerDrag: null,
  settingsTarget: null,
  settingsTargetSlot: 0,
  scriptTargetId: null,
  scriptAlertLog: initialWorkspace.scriptAlertLog,
  scriptAlertSeen: new Set(),
  scriptAlertRuntime: initialScriptAlertRuntime.states,
  alertRegistry: initialAlertRegistry.registry,
  // revision/source/warnings distinguish a never-saved registry (one-time migration) from a user-emptied one.
  alertRegistryStorage: { revision: initialAlertRegistry.revision, source: initialAlertRegistry.source, warnings: initialAlertRegistry.warnings },
  alertManagerView: "rules",
  alertEditorId: null,
  // Unsaved price-alert creation form ({ symbol, timeframe }); null when no creation is in progress.
  priceAlertDraft: null,
  // Main-plot price captured by the last right-click, consumed by the "create price alert" menu action.
  contextPriceAlert: null,
  theme: initialWorkspace.preferences.theme,
  chartType: initialCharts[0].chartType,
  secondaryChartTypes: initialCharts.slice(1).map((chartState) => chartState.chartType),
  tool: "cursor",
  drawings: initialCharts[0].drawings,
  secondaryDrawings: initialCharts.slice(1).map((chartState) => chartState.drawings),
  selectedDrawingId: null,
  drawingInteraction: null,
  drawingHistories: Array.from({ length: 4 }, () => ({ undo: [], redo: [] })),
  nextDrawingId: initialWorkspace.nextDrawingId,
  drawingFamily: null,
  drawingFavorites: initialWorkspace.preferences.drawingFavorites,
  magnet: initialWorkspace.preferences.magnet,
  keepDrawing: initialWorkspace.preferences.keepDrawing,
  drawingsLocked: false,
  drawingsHidden: false,
  pendingPoint: null,
  pendingPoints: [],
  data: [],
  dataSource: "模拟数据",
  dataError: null,
  sessionMode: initialWorkspace.preferences.sessionMode,
  corporateEvents: initialWorkspace.preferences.corporateEvents,
  activeRange: initialWorkspace.preferences.activeRange,
  lastMarketUpdate: 0,
  // Ordered, persisted watchlist membership (src/watchlist); replaced only after a successful save.
  watchlist: initialWatchlist.watchlist,
  indicatorTemplates: initialIndicatorTemplates.library,
  indicatorTemplateStorage: { revision: initialIndicatorTemplates.revision, source: initialIndicatorTemplates.source, warnings: initialIndicatorTemplates.warnings },
  indicatorTemplateEditingId: null,
  watchlistEditing: false,
  watchlistSaveError: null,
  // "switch" changes the active chart; "watchlist-add" only adds to the watchlist.
  symbolModalMode: "switch",
  watchlistUpdatedAt: 0,
  watchlistError: null,
  hoverIndex: null,
  hoverPoint: null,
  viewStart: 30,
  viewEnd: 150,
  isPanning: false,
  panOrigin: null,
  axisInteraction: null,
  priceScale: 1,
  priceOffset: 0,
  secondaryPriceScales: initialCharts.slice(1).map((chartState) => chartState.priceScale),
  secondaryPriceOffsets: initialCharts.slice(1).map((chartState) => chartState.priceOffset),
  subchartHeight: initialWorkspace.preferences.subchartHeight,
  subchartResize: null,
  subPaneWeights: initialCharts.map((chartState) => chartState.subPaneWeights),
  subPaneResize: null,
  panelClosed: initialWorkspace.preferences.panelClosed,
  chartLayout: initialWorkspace.layout.chartLayout,
  chartsLinked: initialWorkspace.layout.chartsLinked,
  secondarySymbols: initialCharts.slice(1).map((chartState) => chartState.symbol),
  secondaryTimeframes: initialCharts.slice(1).map((chartState) => chartState.timeframe),
  secondaryViews: initialCharts.slice(1).map((chartState) => chartState.view),
  activeChartSlot: initialWorkspace.layout.activeChartSlot,
  linkedHoverIndex: null,
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
state.scriptAlertLog = Array.isArray(state.scriptAlertLog) ? state.scriptAlertLog.slice(0, 50) : [];
state.scriptAlertSeen = new Set(state.scriptAlertLog.map((item) => item?.key).filter(Boolean));
const chart = $("#chartCanvas");
const subchart = $("#subchartCanvas");
const chartCtx = chart.getContext("2d");
const subCtx = subchart.getContext("2d");
const miniCharts = [1, 2, 3].map((slot) => { const canvas = $(`#miniChart${slot}`); return { slot, canvas, context: canvas.getContext("2d") }; });
let resizeTimer;
let liveRefreshScheduler;
let liveRefreshState = { failures: 0, nextDelayMs: LIVE_REFRESH_MS, lastError: null };
let watchlistRefreshTimer;
let watchlistRefreshInFlight = false;
let watchlistRefreshQueued = false;
let symbolSearchSequence = 0;
let lastSymbolResultItems = { items: [], loading: false };
const marketSeriesRegistry = new MarketSeriesRegistry();
const marketDataViewCache = new Map();
const marketDataRequests = new Map();
const marketSeriesStatus = new Map();
const watchlistFlashes = new Map();
state.watchlist.entries.forEach(registerWatchlistSymbol);

function symbolDefinition(code) { return symbols.find((item) => item.code === code) || { code, name: code, exchange: "US", price: 100, change: 0, type: "股票", quotePlaceholder: true }; }
function providerSymbol(code) { const item = symbolDefinition(code); return item.providerCode || item.code; }
function sessionForTimeframe(timeframe) { return ["1m", "5m", "15m", "1h"].includes(timeframe) ? state.sessionMode : "regular"; }
function marketCacheKey(code, timeframe) {
  return marketSeriesRegistry.ensureSeries({ symbol: providerSymbol(code), timeframe, session: sessionForTimeframe(timeframe), adjust: "none", dataVersion: "yahoo-v1" }, { timeframeMs: timeframeStepMs(timeframe) });
}
function marketSnapshot(code, timeframe, options) { return marketSeriesRegistry.snapshot(marketCacheKey(code, timeframe), options); }
function marketMetaForSymbol(code, timeframe) { const snapshot = marketSnapshot(code, timeframe); return { ...snapshot.metadata, events: snapshot.events }; }
function dataForSymbol(code, timeframe) {
  const key = marketCacheKey(code, timeframe), snapshot = marketSeriesRegistry.snapshot(key);
  if (!snapshot.bars.length) return [];
  const cached = marketDataViewCache.get(key);
  if (cached?.version === snapshot.barsVersion) return cached.data;
  const data = snapshot.bars.map((bar) => ({ ...bar, time: new Date(bar.time) }));
  marketDataViewCache.set(key, { version: snapshot.barsVersion, data });
  return data;
}
function upsertSymbol(definition) {
  const existing = symbols.find((item) => item.code === definition.code); if (existing) { Object.assign(existing, definition); return existing; }
  // quotePlaceholder marks the numeric fallback price so the watchlist shows "—" until a real quote arrives.
  const item = { price: 100, change: 0, type: "股票", ...definition, quotePlaceholder: definition.quotePlaceholder ?? !Number.isFinite(definition.price) }; symbols.push(item); return item;
}
// Persisted watchlist metadata seeds the catalog after reload; built-in catalog entries stay authoritative.
function registerWatchlistSymbol(entry) {
  if (!symbols.some((item) => item.code === entry.code)) upsertSymbol({ ...entry });
}
function updateSymbolQuote(code, meta, data) {
  const item = upsertSymbol({ code, name: symbolDefinition(code).name || code, exchange: meta.exchange || symbolDefinition(code).exchange }); const last = data.at(-1)?.close, previous = meta.regularMarketPreviousClose || item.previousClose;
  if (Number.isFinite(meta.regularMarketPreviousClose)) item.previousClose = meta.regularMarketPreviousClose;
  if (Number.isFinite(last)) { item.price = last; item.quotePlaceholder = false; } if (Number.isFinite(last) && Number.isFinite(previous) && previous !== 0) item.change = (last - previous) / previous * 100;
}
async function fetchMarketData(code, timeframe, options = {}) {
  const key = marketCacheKey(code, timeframe), mode = options.prepend ? "prepend" : options.refresh ? "refresh" : "history", requestKey = `${key}|${mode}`; if (marketDataRequests.has(requestKey)) return marketDataRequests.get(requestKey);
  const session = sessionForTimeframe(timeframe);
  const token = marketSeriesRegistry.beginRequest(key, mode);
  if (mode === "history") marketSeriesStatus.set(key, { state: "loading", error: null });
  const query = new URLSearchParams({ symbol: providerSymbol(code), timeframe, session });
  if (options.refresh) query.set("refresh", "1");
  if (options.prepend && Number.isFinite(options.before)) query.set("before", String(Math.trunc(options.before)));
  const request = fetch(`/api/chart?${query}`, { cache: "no-store" }).then(async (response) => {
    const payload = await response.json();
    if (!response.ok || payload.error) throw new Error(payload.error || `HTTP ${response.status}`);
    const { bars = [], events = [], ...metadata } = payload;
    const previousData = dataForSymbol(code, timeframe);
    const result = marketSeriesRegistry.applyResponse(token, { mode, bars, events, metadata });
    const snapshot = marketSeriesRegistry.snapshot(key);
    if (snapshot.bars.length < 2) throw new Error("返回的有效 K 线数量不足");
    const data = dataForSymbol(code, timeframe), meta = { ...snapshot.metadata, events: snapshot.events };
    if (result.accepted) { marketSeriesStatus.set(key, { state: "ready", error: null }); updateSymbolQuote(code, meta, data); }
    return { data, previousData, meta, accepted: result.accepted, changed: Boolean(result.changed), barsChanged: Boolean(result.bars?.added || result.bars?.replaced), key };
  }).catch((error) => {
    if (mode === "history" || !marketSeriesRegistry.snapshot(key).bars.length) marketSeriesStatus.set(key, { state: "error", error: error.message });
    throw error;
  }).finally(() => marketDataRequests.delete(requestKey));
  marketDataRequests.set(requestKey, request); return request;
}
function flashMarketTick(previous, latest) {
  if (!Number.isFinite(previous) || !Number.isFinite(latest) || previous === latest) return;
  const price = $("#lastPrice"); if (!price) return; price.classList.remove("tick-up", "tick-down"); void price.offsetWidth; price.classList.add(latest > previous ? "tick-up" : "tick-down");
  setTimeout(() => price.classList.remove("tick-up", "tick-down"), 650);
}
async function loadMarketDataForSlot(slot = state.activeChartSlot, resetView = true, options = {}) {
  const code = slot === 0 ? state.symbol : state.secondarySymbols[slot - 1], timeframe = slot === 0 ? state.timeframe : (state.chartsLinked ? state.timeframe : state.secondaryTimeframes[slot - 1]); if (!code) return;
  const requestedKey = marketCacheKey(code, timeframe);
  if (slot === 0 && !options.refresh && !options.prepend) { state.dataError = null; state.dataSource = "正在载入行情"; updateFeedStatus(); }
  try {
    const previousClose = (slot === 0 ? state.data : dataForSymbol(code, timeframe)).at(-1)?.close;
    const { data, previousData, meta, accepted, barsChanged } = await fetchMarketData(code, timeframe, options);
    const currentCode = slot === 0 ? state.symbol : state.secondarySymbols[slot - 1], currentTimeframe = slot === 0 ? state.timeframe : (state.chartsLinked ? state.timeframe : state.secondaryTimeframes[slot - 1]);
    if (marketCacheKey(currentCode, currentTimeframe) !== requestedKey || !accepted) return false;
    const currentData = previousData, currentView = slot === 0 ? { start: state.viewStart, end: state.viewEnd } : miniView(slot), currentTotal = currentData.length, wasRealtime = Math.abs(currentView.end - (currentTotal + REALTIME_MARGIN_BARS)) < 1.5, viewportAnchor = captureViewportAnchor(currentData, currentView);
    state.lastMarketUpdate = Date.now();
    if (slot === 0) {
      state.data = data; state.dataSource = meta.source || "市场数据"; state.dataError = null;
      if (resetView) resetViewState();
      else if (barsChanged && wasRealtime) { const width = Math.max(12, currentView.end - currentView.start), end = data.length + REALTIME_MARGIN_BARS, next = clampView(end - width, end); state.viewStart = next.start; state.viewEnd = next.end; }
      else if (barsChanged) { const anchored = restoreViewportAnchor(data, viewportAnchor); if (anchored) { const next = clampView(anchored.start, anchored.end); state.viewStart = next.start; state.viewEnd = next.end; } }
      updateHeader(); renderWatchlist(); renderSymbolDetail(); redraw(); if (barsChanged) scheduleAlertEvaluation(); updateFeedStatus(); flashMarketTick(previousClose, data.at(-1)?.close);
    } else {
      const index = slot - 1, nextRange = resetView ? rangeViewForData(data) : null, anchored = restoreViewportAnchor(data, viewportAnchor), width = Math.max(12, currentView.end - currentView.start), end = data.length + REALTIME_MARGIN_BARS;
      if (nextRange) state.secondaryViews[index] = clampMiniView(nextRange.start, nextRange.end, data.length);
      else if (barsChanged && wasRealtime) state.secondaryViews[index] = clampMiniView(end - width, end, data.length);
      else if (barsChanged && anchored) state.secondaryViews[index] = clampMiniView(anchored.start, anchored.end, data.length);
      persistSecondaryViews(); drawMiniCharts(); renderSymbolDetail(); if (slot === state.activeChartSlot) { updateHeader(); renderWatchlist(); updateFeedStatus(); flashMarketTick(previousClose, data.at(-1)?.close); }
    }
    return true;
  } catch (error) {
    const currentCode = slot === 0 ? state.symbol : state.secondarySymbols[slot - 1], currentTimeframe = slot === 0 ? state.timeframe : (state.chartsLinked ? state.timeframe : state.secondaryTimeframes[slot - 1]);
    if (marketCacheKey(currentCode, currentTimeframe) !== requestedKey) return;
    if (options.prepend) { if (slot === 0) toast(`更早历史加载失败：${error.message}`); return false; }
    if (options.refresh) { if (slot === 0) { state.dataError = `自动刷新暂缓：${error.message}`; updateFeedStatus(); } return false; }
    if (slot === 0) { state.data = []; state.dataSource = "行情不可用"; state.dataError = error.message; resetViewState(); updateHeader(); redraw(); updateFeedStatus(); toast("行情暂不可用，未使用模拟 K 线"); }
    else drawMiniCharts();
    return false;
  }
}
function loadOlderHistoryForSlot(slot = state.activeChartSlot) {
  const code = slot === 0 ? state.symbol : state.secondarySymbols[slot - 1], timeframe = slot === 0 ? state.timeframe : (state.chartsLinked ? state.timeframe : state.secondaryTimeframes[slot - 1]);
  const data = slot === 0 ? state.data : dataForSymbol(code, timeframe); if (!data.length) return;
  const key = marketCacheKey(code, timeframe), pagination = marketMetaForSymbol(code, timeframe).pagination;
  if (pagination?.mayHaveMore === false || marketDataRequests.has(`${key}|prepend`)) return;
  loadMarketDataForSlot(slot, false, { prepend: true, before: data[0].time.getTime() });
}
function updateFeedStatus() {
  const feed = $("#feedStatus"), source = $("#marketSource"), marketState = $("#marketState"), sessionToggle = $("#sessionToggle"), timezone = $("#exchangeTimezone"), item = symbolDefinition(state.symbol); if (!feed || !source || !marketState) return;
  const meta = marketMetaForSymbol(state.symbol, state.timeframe);
  const updated = state.lastMarketUpdate ? new Date(state.lastMarketUpdate).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "";
  const phaseLabels = { pre: "盘前", regular: "盘中", post: "盘后", closed: "已收盘" }, phase = meta?.marketPhase || "closed";
  const retrySeconds = liveRefreshState.failures && Number.isFinite(liveRefreshState.nextDelayMs) ? Math.ceil(liveRefreshState.nextDelayMs / 1000) : 0;
  source.textContent = `${meta?.exchange || item.exchange} · ${state.dataSource === "Yahoo Finance" ? "Yahoo 延迟行情" : state.dataSource}`; feed.textContent = state.dataError ? (state.data.length ? `● 自动刷新暂缓${retrySeconds ? ` · 约${retrySeconds}秒后重试` : ""}` : "● 行情载入失败") : state.dataSource === "正在载入行情" ? "● 正在载入行情" : state.dataSource === "Yahoo Finance" ? `● 12秒轮询${updated ? ` · ${updated}` : ""}` : "● 行情数据正常"; feed.title = state.dataError || "当前适配器按订阅逻辑更新当前 K 线；Yahoo 数据本身可能延迟"; feed.classList.toggle("negative", Boolean(state.dataError)); marketState.innerHTML = `<i></i> ${phaseLabels[phase]} · ${state.dataSource === "Yahoo Finance" ? "延迟" : state.dataSource}`; marketState.dataset.phase = phase;
  if (timezone) { timezone.textContent = meta?.exchangeTimezoneShortName || meta?.timezone || "交易所时区"; timezone.title = meta?.timezone || "等待品种元数据"; }
  if (sessionToggle) { const intraday = ["1m", "5m", "15m", "1h"].includes(state.timeframe); sessionToggle.hidden = !(intraday && meta?.hasExtendedHours); sessionToggle.textContent = state.sessionMode === "extended" ? "ETH" : "RTH"; sessionToggle.classList.toggle("active", state.sessionMode === "extended"); sessionToggle.title = state.sessionMode === "extended" ? "当前显示盘前、常规与盘后；点击切换到常规时段" : "当前仅显示常规时段；点击加入盘前和盘后"; }
}
async function refreshActiveMarketData() {
  if (state.dataSource === "正在载入行情") return;
  const refreshed = await loadMarketDataForSlot(0, false, { refresh: true });
  // A symbol/timeframe switch can make an otherwise valid old response stale.
  // The registry rejects it deliberately; only a real feed error should back off.
  if (!refreshed && state.dataError) throw new Error(state.dataError);
}
function startLiveRefresh() {
  liveRefreshScheduler?.stop();
  liveRefreshScheduler = new RefreshScheduler({
    task: refreshActiveMarketData,
    intervalMs: LIVE_REFRESH_MS,
    maxIntervalMs: LIVE_REFRESH_MAX_MS,
    isPaused: () => document.hidden,
    onState: (snapshot) => { liveRefreshState = snapshot; updateFeedStatus(); },
    // Keep browser timers bound even if an older cached scheduler module is
    // still present during local development.
    setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
    clearTimer: (timer) => window.clearTimeout(timer),
  });
  liveRefreshScheduler.start();
}
// queue: membership changed, so run again after any in-flight request instead of skipping.
async function refreshWatchlistQuotes({ queue = false } = {}) {
  if (document.hidden) return;
  if (watchlistRefreshInFlight) { if (queue) watchlistRefreshQueued = true; return; }
  // An empty watchlist never issues a quote request.
  const providers = watchlistQuoteRequest(state.watchlist, providerSymbol);
  if (!providers) { state.watchlistError = null; renderWatchlist(); return; }
  watchlistRefreshInFlight = true;
  try {
    const response = await fetch(`/api/quotes?symbols=${encodeURIComponent(providers.join(","))}`, { cache: "no-store" }), payload = await response.json();
    if (!response.ok || payload.error) throw new Error(payload.error || `HTTP ${response.status}`);
    const now = Date.now();
    // Match against membership at response time so symbols removed mid-flight are not resurrected or re-quoted.
    selectWatchlistQuotes(state.watchlist, payload.quotes, providerSymbol).forEach(({ code, quote }) => {
      const current = symbolDefinition(code), previous = current.quotePlaceholder ? NaN : current.price;
      upsertSymbol({ code, name: current.name || quote.name || code, exchange: quote.exchange || current.exchange, price: quote.price, change: Number(quote.changePercent) || 0, previousClose: Number(quote.previousClose) || current.previousClose, quoteUpdatedAt: quote.marketTime || now, ...(Number.isFinite(quote.price) ? { quotePlaceholder: false } : {}) });
      if (Number.isFinite(previous) && Number.isFinite(quote.price) && previous !== quote.price) watchlistFlashes.set(code, { direction: quote.price > previous ? "up" : "down", until: now + 900 });
    });
    state.watchlistUpdatedAt = now; state.watchlistError = null; renderWatchlist();
    setTimeout(() => { if ([...watchlistFlashes.values()].some((item) => item.until <= Date.now())) renderWatchlist(); }, 950);
  } catch (error) {
    state.watchlistError = error.message; renderWatchlist();
  } finally {
    watchlistRefreshInFlight = false;
    if (watchlistRefreshQueued) { watchlistRefreshQueued = false; refreshWatchlistQuotes(); }
  }
}
function startWatchlistRefresh() {
  clearInterval(watchlistRefreshTimer); watchlistRefreshTimer = setInterval(() => refreshWatchlistQuotes(), WATCHLIST_REFRESH_MS);
}

function smaValues(values, period) {
  const length = Math.max(1, Math.round(Number(period) || 1)); let sum = 0;
  return values.map((value, index) => { sum += Number(value) || 0; if (index >= length) sum -= Number(values[index - length]) || 0; return index < length - 1 ? null : sum / length; });
}
function movingAverage(data, period) { return smaValues(data.map((bar) => bar.close), period); }
function emaValues(values, period) {
  if (!values.length) return []; const length = Math.max(1, Math.round(Number(period) || 1)), k = 2 / (length + 1); let value = Number(values[0]) || 0;
  return values.map((item, index) => { value = index ? (Number(item) || 0) * k + value * (1 - k) : value; return value; });
}
function ema(data, period) { return emaValues(data.map((bar) => bar.close), period); }
function rsiValues(values, period = 14) {
  const length = Math.max(2, Math.round(Number(period) || 14));
  return values.map((_, index) => {
    if (index < length) return 50; let gains = 0, losses = 0;
    for (let i = index - length + 1; i <= index; i++) { const change = values[i] - values[i - 1]; change >= 0 ? gains += change : losses -= change; }
    return losses === 0 ? 100 : 100 - 100 / (1 + gains / losses);
  });
}
function rsi(data, period = 14) { return rsiValues(data.map((bar) => bar.close), period); }

function splitScriptArgs(source) {
  const args = []; let current = "", depth = 0, quote = null;
  for (const char of source) {
    if (quote) { current += char; if (char === quote) quote = null; continue; }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    if (char === "(") depth++; else if (char === ")") depth--;
    if (char === "," && depth === 0) { args.push(current.trim()); current = ""; } else current += char;
  }
  if (current.trim()) args.push(current.trim()); return args;
}
function rollingValues(values, period, mode) {
  const length = Math.max(1, Math.round(Number(period) || 1));
  return values.map((_, index) => {
    if (index < length - 1) return null; const window = values.slice(index - length + 1, index + 1);
    if (mode === "highest") return Math.max(...window); if (mode === "lowest") return Math.min(...window);
    const average = window.reduce((sum, value) => sum + value, 0) / length;
    return Math.sqrt(window.reduce((sum, value) => sum + (value - average) ** 2, 0) / length);
  });
}
function stripOuterScriptParentheses(source) {
  let value = source.trim();
  while (value.startsWith("(") && value.endsWith(")")) {
    let depth = 0, wraps = true, quote = null;
    for (let i = 0; i < value.length; i++) { const char = value[i]; if (quote) { if (char === quote) quote = null; continue; } if (char === '"' || char === "'") { quote = char; continue; } if (char === "(") depth++; else if (char === ")") depth--; if (depth === 0 && i < value.length - 1) { wraps = false; break; } }
    if (!wraps) break; value = value.slice(1, -1).trim();
  }
  return value;
}
function findTopLevelScriptOperator(source, operators) {
  let depth = 0, quote = null;
  for (let i = source.length - 1; i >= 0; i--) {
    const char = source[i]; if (quote) { if (char === quote) quote = null; continue; } if (char === '"' || char === "'") { quote = char; continue; }
    if (char === ")") { depth++; continue; } if (char === "(") { depth--; continue; } if (depth) continue;
    for (const operator of operators) if (source.slice(i - operator.length + 1, i + 1) === operator) { const start = i - operator.length + 1, previous = source.slice(0, start).trim().at(-1); if ((operator === "+" || operator === "-") && (start === 0 || !previous || "+-*/(<>=!&|".includes(previous))) continue; return { operator, start }; }
  }
  return null;
}
function applyScriptOperator(left, right, operator) {
  return left.map((value, index) => { const other = right[index];
    if (operator === "+") return Number(value) + Number(other); if (operator === "-") return Number(value) - Number(other); if (operator === "*") return Number(value) * Number(other); if (operator === "/") return Number(other) === 0 ? null : Number(value) / Number(other);
    if (operator === ">") return value > other; if (operator === "<") return value < other; if (operator === ">=") return value >= other; if (operator === "<=") return value <= other; if (operator === "==") return value === other; if (operator === "!=") return value !== other;
    if (operator === "&&") return Boolean(value) && Boolean(other); if (operator === "||") return Boolean(value) || Boolean(other); return null;
  });
}
function scriptScalar(expression, scope, length) { const values = resolveScriptExpression(expression, scope, length), value = values.find((item) => Number.isFinite(Number(item))); return Number(value); }
function resolveScriptExpression(expression, scope, length) {
  const value = stripOuterScriptParentheses(expression); if (scope[value]) return scope[value]; if (/^-?\d+(\.\d+)?$/.test(value)) return Array(length).fill(Number(value)); if (/^(true|false)$/i.test(value)) return Array(length).fill(value.toLowerCase() === "true");
  for (const operators of [["||"], ["&&"], [">=", "<=", "==", "!=", ">", "<"], ["+", "-"], ["*", "/"]]) { const match = findTopLevelScriptOperator(value, operators); if (match) return applyScriptOperator(resolveScriptExpression(value.slice(0, match.start), scope, length), resolveScriptExpression(value.slice(match.start + match.operator.length), scope, length), match.operator); }
  if (value.startsWith("!")) return resolveScriptExpression(value.slice(1), scope, length).map((item) => !item);
  if (value.startsWith("-")) return resolveScriptExpression(value.slice(1), scope, length).map((item) => -Number(item));
  const call = value.match(/^([a-z][a-z0-9_]*)\s*\((.*)\)$/i); if (!call) throw new Error(`无法识别表达式“${value}”`);
  const name = call[1].toLowerCase(), args = splitScriptArgs(call[2]);
  if (["crossover", "crossunder"].includes(name)) { const left = resolveScriptExpression(args[0], scope, length), right = resolveScriptExpression(args[1], scope, length); return left.map((item, index) => index > 0 && (name === "crossover" ? item > right[index] && left[index - 1] <= right[index - 1] : item < right[index] && left[index - 1] >= right[index - 1])); }
  if (name === "when") { const condition = resolveScriptExpression(args[0], scope, length), yes = resolveScriptExpression(args[1], scope, length), no = args[2] ? resolveScriptExpression(args[2], scope, length) : Array(length).fill(null); return condition.map((item, index) => item ? yes[index] : no[index]); }
  if (name === "abs") return resolveScriptExpression(args[0], scope, length).map((item) => Math.abs(Number(item)));
  if (name === "tr") { if (args.length) throw new Error("tr 不接受参数"); return scriptTrueRange(scope.high, scope.low, scope.close); }
  if (name === "atr") { if (args.length !== 1) throw new Error("atr 需要周期参数"); const period = scriptScalar(args[0], scope, length); return scriptAtr(scope.high, scope.low, scope.close, period); }
  if (name === "barssince") { if (args.length !== 1) throw new Error("barssince 需要条件序列"); return scriptBarsSince(resolveScriptExpression(args[0], scope, length)); }
  if (name === "valuewhen") { if (args.length < 2 || args.length > 3) throw new Error("valuewhen 需要条件、数值序列和可选出现次数"); const occurrence = args[2] ? scriptScalar(args[2], scope, length) : 0; return scriptValueWhen(resolveScriptExpression(args[0], scope, length), resolveScriptExpression(args[1], scope, length), occurrence); }
  if (name === "nz") { if (args.length < 1 || args.length > 2) throw new Error("nz 需要数值序列和可选替代值"); const replacement = args[1] ? scriptScalar(args[1], scope, length) : 0; return scriptNz(resolveScriptExpression(args[0], scope, length), replacement); }
  const input = resolveScriptExpression(args[0] || "close", scope, length), period = args[1] ? scriptScalar(args[1], scope, length) : NaN;
  if (["sma", "ema", "rsi", "highest", "lowest", "stdev", "sum", "wma", "rma", "variance", "mom", "roc"].includes(name) && (!Number.isFinite(period) || period < 1)) throw new Error(`${name} 需要有效周期`);
  if (name === "sma") return smaValues(input, period); if (name === "ema") return emaValues(input, period); if (name === "rsi") return rsiValues(input, period);
  if (["highest", "lowest", "stdev"].includes(name)) return rollingValues(input, period, name);
  if (name === "sum") return scriptSum(input, period); if (name === "wma") return scriptWma(input, period); if (name === "rma") return scriptRma(input, period);
  if (name === "variance") return scriptVariance(input, period); if (name === "mom") return scriptMom(input, period); if (name === "roc") return scriptRoc(input, period);
  if (name === "change") return input.map((item, index) => index ? item - input[index - 1] : null);
  throw new Error(`暂不支持函数“${name}”`);
}
function scriptString(value, fallback = "") { const match = String(value || "").trim().match(/^["'](.*)["']$/); return match ? match[1] : fallback; }
function scriptTextValue(value, scope, fallback = "") { const literal = scriptString(value, ""); if (literal) return literal; const series = scope[String(value || "").trim()]; return series?.length ? String(series[0]) : fallback; }
function compileCustomScript(source, data, inputValues = {}) {
  const scope = {
    open: data.map((bar) => bar.open), high: data.map((bar) => bar.high), low: data.map((bar) => bar.low), close: data.map((bar) => bar.close), volume: data.map((bar) => bar.volume),
  };
  scope.hl2 = scope.high.map((value, index) => (value + scope.low[index]) / 2);
  scope.ohlc4 = scope.open.map((value, index) => (value + scope.high[index] + scope.low[index] + scope.close[index]) / 4);
  const meta = { title: "自定义指标", overlay: true, inputs: [] }; const plots = [], signals = [], alerts = [];
  source.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.replace(/\/\/.*$/, "").trim(); if (!line) return;
    try {
      if (/^indicator\s*\(/i.test(line)) {
        const title = line.match(/^indicator\s*\(\s*["']([^"']+)["']/i); if (title) meta.title = title[1].trim().slice(0, 40) || meta.title;
        const overlay = line.match(/overlay\s*=\s*(true|false)/i); if (overlay) meta.overlay = overlay[1].toLowerCase() === "true"; return;
      }
      const assignment = line.match(/^([a-z][a-z0-9_]*)\s*=\s*(.+)$/i);
      if (assignment) {
        const inputCall = assignment[2].match(/^input(?:\.(bool|color))?\s*\((.*)\)$/i);
        if (inputCall) { const type = inputCall[1]?.toLowerCase() || "number", args = splitScriptArgs(inputCall[2]), key = assignment[1], label = scriptString(args[0], key), savedValue = inputValues[`input_${key}`];
          if (type === "bool") { const defaultValue = /^(true|1)$/i.test(args[1] || ""), currentValue = typeof savedValue === "boolean" ? savedValue : String(savedValue) === "true" ? true : String(savedValue) === "false" ? false : defaultValue; meta.inputs.push({ key, label, type, defaultValue, value: currentValue }); scope[key] = Array(data.length).fill(currentValue); return; }
          if (type === "color") { const requestedDefault = scriptString(args[1], "#6d8dff"), defaultValue = /^#[0-9a-f]{6}$/i.test(requestedDefault) ? requestedDefault : "#6d8dff", currentValue = /^#[0-9a-f]{6}$/i.test(String(savedValue)) ? String(savedValue) : defaultValue; meta.inputs.push({ key, label, type, defaultValue, value: currentValue }); scope[key] = Array(data.length).fill(currentValue); return; }
          const defaultValue = Number(args[1]); if (!Number.isFinite(defaultValue)) throw new Error("input 默认值必须是数字"); const options = Object.fromEntries(args.slice(2).map((part) => part.split("=").map((item) => item.trim())).filter((pair) => pair.length === 2)); const min = Number.isFinite(Number(options.min)) ? Number(options.min) : -100000, max = Number.isFinite(Number(options.max)) ? Number(options.max) : 100000, step = Number.isFinite(Number(options.step)) ? Number(options.step) : 1, selected = Number(savedValue), currentValue = Math.max(min, Math.min(max, Number.isFinite(selected) ? selected : defaultValue)); meta.inputs.push({ key, label, type, defaultValue, min, max, step, value: currentValue }); scope[key] = Array(data.length).fill(currentValue); return; }
        scope[assignment[1]] = resolveScriptExpression(assignment[2], scope, data.length); return;
      }
      const plot = line.match(/^plot\s*\((.*)\)\s*$/i);
      if (plot) {
        const args = splitScriptArgs(plot[1]), values = resolveScriptExpression(args[0], scope, data.length);
        const colorValue = scriptTextValue(args[1], scope, ""), widthValue = args[2] ? scriptScalar(args[2], scope, data.length) : 1.5, width = Math.max(.5, Math.min(5, Number(widthValue) || 1.5)), requestedStyle = scriptString(args[3], "line").toLowerCase(), style = ["line", "dashed", "stepline", "area", "histogram"].includes(requestedStyle) ? requestedStyle : "line";
        plots.push({ label: args[0].trim(), values, color: /^#[0-9a-f]{6}$/i.test(colorValue) ? colorValue : ["#6d8dff", "#f0b95a", "#1fc7a0", "#e971b8"][plots.length % 4], width, style }); return;
      }
      const signal = line.match(/^signal\s*\((.*)\)\s*$/i);
      if (signal) { const args = splitScriptArgs(signal[1]), values = resolveScriptExpression(args[0], scope, data.length), label = scriptString(args[1], "信号").slice(0, 12), direction = scriptString(args[2], "up").toLowerCase() === "down" ? "down" : "up", color = scriptTextValue(args[3], scope, direction === "up" ? "#2dd4bf" : "#fb7185"); signals.push({ label, direction, color: /^#[0-9a-f]{6}$/i.test(color) ? color : (direction === "up" ? "#2dd4bf" : "#fb7185"), values }); return; }
      const alert = line.match(/^alertcondition\s*\((.*)\)\s*$/i);
      if (alert) {
        const args = splitScriptArgs(alert[1]);
        if (!args[0] || args.length > 5) throw new Error("alertcondition 需要条件，及最多四个可选参数");
        const values = resolveScriptExpression(args[0], scope, data.length), title = scriptString(args[1], "脚本告警").slice(0, 40), message = scriptString(args[2], title).slice(0, 120);
        const frequency = scriptString(args[3], "once_per_bar").toLowerCase(), confirmation = scriptString(args[4], "immediate").toLowerCase();
        if (!ALERT_FREQUENCIES.includes(frequency)) throw new Error(`告警频率必须是 ${ALERT_FREQUENCIES.join(" / ")}`);
        if (!ALERT_CONFIRMATIONS.includes(confirmation)) throw new Error(`告警确认方式必须是 ${ALERT_CONFIRMATIONS.join(" / ")}`);
        alerts.push({ title, message, frequency, confirmation, values }); return;
      }
      throw new Error("仅支持 indicator、变量赋值、plot、signal 和 alertcondition 语句");
    } catch (error) { throw new Error(`第 ${index + 1} 行：${error.message}`); }
  });
  if (!plots.length) throw new Error("脚本至少需要一条 plot(...) 语句");
  return { meta, plots, signals, alerts };
}

const customScriptCache = new WeakMap();
function customScriptCacheKey(source, inputValues) {
  const normalizedSettings = Object.fromEntries(Object.entries(inputValues || {}).sort(([left], [right]) => left.localeCompare(right)));
  return `${source}\u0000${JSON.stringify(normalizedSettings)}`;
}
function cachedCompileCustomScript(source, data, inputValues = {}) {
  if (!Array.isArray(data)) return compileCustomScript(source, data, inputValues);
  let entries = customScriptCache.get(data);
  if (!entries) { entries = new Map(); customScriptCache.set(data, entries); }
  const key = customScriptCacheKey(source, inputValues);
  if (entries.has(key)) return entries.get(key);
  const compiled = compileCustomScript(source, data, inputValues);
  entries.set(key, compiled);
  if (entries.size > 32) entries.delete(entries.keys().next().value);
  return compiled;
}

function fitCanvas(canvas, context) {
  const rect = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return rect;
}

function themeColor(variable) { return getComputedStyle(document.documentElement).getPropertyValue(variable).trim(); }
function formatPrice(value) { return value >= 10000 ? value.toLocaleString("en-US", { maximumFractionDigits: 1 }) : value.toFixed(value < 10 ? 4 : 2); }
/** Decimal places formatPrice shows for `value`; used to snap chart-derived prices to the displayed precision. */
function priceDisplayDecimals(value) { return value >= 10000 ? 1 : value < 10 ? 4 : 2; }
function definitionById(definitionId) { return indicators.find((item) => item.id === definitionId) || null; }
function indicatorInstance(id, slot = state.activeChartSlot) { return state.indicatorInstances[slot].instances.find((item) => item.id === id) || null; }
function indicatorDefinitionId(id, slot = state.activeChartSlot) { return indicatorInstance(id, slot)?.definitionId ?? null; }
function indicatorLabel(id, slot = state.activeChartSlot) { const instance = indicatorInstance(id, slot); return instance?.name || definitionById(instance?.definitionId)?.shortName || String(id); }
function indicatorStateForSlot(slot = state.activeChartSlot) { const instances = state.indicatorInstances[slot].instances; return { instances }; }
function indicatorSetting(id, slot = state.activeChartSlot) { return indicatorInstance(id, slot)?.settings || {}; }
function indicatorVisible(id, slot = state.activeChartSlot) { const instance = indicatorInstance(id, slot); return Boolean(instance) && instance.settings.visible !== false; }
function indicatorPane(id, slot = state.activeChartSlot) { const instance = indicatorInstance(id, slot); return instance?.settings.pane || (definitionById(instance?.definitionId)?.overlay ? "main" : "sub"); }
function indicatorSubPane(id, slot = state.activeChartSlot) { const instance = indicatorInstance(id, slot); return instance?.settings.subPane || (instance ? defaultSubPaneKey(instance) : `pane-${id}`); }
/** Visible instance ids of one chart slot on one pane whose definition passes `matches`, in chart order. */
function visibleIndicatorIds(slot, pane, matches = () => true) { return state.indicatorInstances[slot].instances.filter((item) => item.settings.visible !== false && indicatorPane(item.id, slot) === pane && matches(item.definitionId)).map((item) => item.id); }
function subPaneGroups(slot = state.activeChartSlot) {
  const groups = [];
  visibleIndicatorIds(slot, "sub").forEach((id) => { const key = indicatorSubPane(id, slot); let group = groups.find((item) => item.key === key); if (!group) { group = { key, ids: [] }; groups.push(group); } group.ids.push(id); });
  return groups;
}
function subPaneLayout(slot, height, top = 0) {
  const groups = subPaneGroups(slot), weights = state.subPaneWeights[slot] || {}, totalWeight = groups.reduce((sum, group) => sum + Math.max(.25, Number(weights[group.key]) || 1), 0) || 1; let cursor = top;
  return groups.map((group, index) => { const laneHeight = index === groups.length - 1 ? top + height - cursor : height * Math.max(.25, Number(weights[group.key]) || 1) / totalWeight; const lane = { ...group, top: cursor, height: laneHeight, bottom: cursor + laneHeight }; cursor += laneHeight; return lane; });
}
function persistSubPaneWeights() { writeWorkspaceKey("northstar.subPaneWeights", JSON.stringify(state.subPaneWeights)); }
function refreshIndicatorViews(slot) { renderIndicatorStack(); renderObjectTree(); redraw(); if (slot === 0) scheduleAlertEvaluation(); }
/** Applies `[instanceId, settingsPatch]` pairs to a collection and returns the new collection (nothing is stored). */
function patchCollection(collection, patches) {
  for (const [id, patch] of patches) { const instance = collection.instances.find((item) => item.id === id); if (instance) collection = replaceIndicatorInstanceSettings(collection, id, { ...instance.settings, ...patch }); }
  return collection;
}
function patchedInstances(slot, patches) { return patchCollection(state.indicatorInstances[slot], patches); }
/** Transaction: persist the candidate collections first; only a successful save replaces `state.indicatorInstances` (all slots at once). A failed save leaves state and UI untouched. */
function commitIndicatorSlots(candidate) {
  if (!saveIndicatorState(candidate)) return false;
  state.indicatorInstances = candidate; return true;
}
/** Builds a candidate for one slot from the current state (never mutating it) and commits it transactionally. */
function commitIndicatorInstances(slot, build) {
  let candidate;
  try {
    const next = typeof build === "function" ? build(state.indicatorInstances[slot]) : build;
    candidate = state.indicatorInstances.map((collection, index) => (index === slot ? next : collection));
  } catch (error) { console.warn("Northstar indicator change rejected:", error); toast(error?.message || "指标更改无效，已忽略"); return false; }
  return commitIndicatorSlots(candidate);
}
function commitIndicatorOrder(slot, orderedIds) { return commitIndicatorInstances(slot, (collection) => reorderInstances(collection, orderedIds)); }function splitIndicatorSubPane(id, slot = state.activeChartSlot) { const instance = indicatorInstance(id, slot); if (!instance) return; if (!commitIndicatorInstances(slot, patchedInstances(slot, [[id, { subPane: defaultSubPaneKey(instance) }]]))) return; refreshIndicatorViews(slot); toast(`${indicatorLabel(id, slot)} 已拆分为独立窗格`); }
function mergeIndicatorSubPane(id, slot = state.activeChartSlot) {
  const groups = subPaneGroups(slot), currentIndex = groups.findIndex((group) => group.ids.includes(id)); if (currentIndex <= 0) return; const current = groups[currentIndex], target = groups[currentIndex - 1];
  if (!commitIndicatorInstances(slot, patchedInstances(slot, current.ids.map((itemId) => [itemId, { subPane: target.key }])))) return; refreshIndicatorViews(slot); toast(`已与上方窗格合并`);
}
function closeIndicatorSubPane(id, slot = state.activeChartSlot) { const group = subPaneGroups(slot).find((item) => item.ids.includes(id)); if (!group) return; if (!commitIndicatorInstances(slot, patchedInstances(slot, group.ids.map((itemId) => [itemId, { visible: false }])))) return; refreshIndicatorViews(slot); toast("指标窗格已关闭，可在对象树中重新显示"); }
function indicatorPaneLabel(id, slot = state.activeChartSlot) { if (indicatorPane(id, slot) === "main") return "主图"; const paneIndex = subPaneGroups(slot).findIndex((group) => group.ids.includes(id)); return `副图 ${Math.max(1, paneIndex + 1)}`; }
function setIndicatorPane(id, pane, slot = state.activeChartSlot) {
  const instance = indicatorInstance(id, slot); if (!instance || !["main", "sub"].includes(pane)) return;
  const patch = { pane }; if (pane === "sub" && !instance.settings.subPane) patch.subPane = defaultSubPaneKey(instance);
  if (!commitIndicatorInstances(slot, patchedInstances(slot, [[id, patch]]))) return; refreshIndicatorViews(slot); toast(`${indicatorLabel(id, slot)} 已移动到${pane === "main" ? "主图" : "独立副图窗格"}`);
}
/** Persists all four slots into the canonical workspace (indicatorInstances only); legacy northstar.* keys are left untouched for rollback. */
function saveIndicatorState(candidate = state.indicatorInstances) {
  const result = saveShellInstances(localStorage, candidate);
  if (!result.ok) { console.warn("Northstar indicator instance save failed:", result.error); toast("指标布局保存失败：本地存储不可用或空间不足，刷新后可能丢失"); }
  return result.ok;
}
const nextIndicatorInstanceId = createInstanceIdFactory({
  randomUUID: () => globalThis.crypto?.randomUUID?.(),
  isTaken: (id) => state.indicatorInstances.some((collection) => collection.instances.some((item) => item.id === id)),
});
function addIndicatorInstanceToSlot(definitionId, slot = state.activeChartSlot) {
  const definition = definitionById(definitionId); if (!definition) return;
  if (!commitIndicatorInstances(slot, (collection) => appendDefinitionInstance(collection, definition, nextIndicatorInstanceId()))) return;
  refreshIndicatorViews(slot);
}
function removeIndicatorInstanceFromSlot(id, slot = state.activeChartSlot) {
  if (!indicatorInstance(id, slot) || !commitIndicatorInstances(slot, (collection) => removeIndicatorInstance(collection, id))) return;
  refreshIndicatorViews(slot);
}
function duplicateIndicatorInstanceInSlot(id, slot = state.activeChartSlot) {
  if (!indicatorInstance(id, slot) || !commitIndicatorInstances(slot, (collection) => duplicateInstance(collection, id, nextIndicatorInstanceId()))) return;
  refreshIndicatorViews(slot); toast("已复制指标，副本拥有独立参数");
}
function renameIndicatorInstanceInSlot(id, slot = state.activeChartSlot) {
  const instance = indicatorInstance(id, slot); if (!instance) return;
  const name = window.prompt("指标名称", instance.name); if (name === null || name.trim() === instance.name) return;
  if (!commitIndicatorInstances(slot, (collection) => renameIndicatorInstance(collection, id, name))) return;
  refreshIndicatorViews(slot);
}
function indicatorParams(id, slot = state.activeChartSlot) { return describeIndicatorParams(indicatorDefinitionId(id, slot), indicatorSetting(id, slot)); }
function describeIndicatorParams(definitionId, value) {
  const definition = definitionById(definitionId);
  if (definition?.custom) { try { const compiled = cachedCompileCustomScript(definition.source, dataForSymbol(activeChartSymbol(), activeChartTimeframe()), value), inputSummary = compiled.meta.inputs.filter((item) => item.type === "number").map((item) => item.value).join("/"); return `脚本${inputSummary ? ` ${inputSummary}` : ""} · ${compiled.plots.length} plots${compiled.signals.length ? ` · ${compiled.signals.length} signals` : ""}${compiled.alerts.length ? ` · ${compiled.alerts.length} alerts` : ""}`; } catch { return "脚本错误"; } }
  if (["MA20", "MA50", "EMA12"].includes(definitionId)) return `${value.period} close`;
  if (definitionId === "BB") return `${value.period} ${value.multiplier}`;
  if (definitionId === "VWAP") return `${value.anchor === "cumulative" ? "累计" : "会话"} ${String(value.source || "hlc3").toUpperCase()}`;
  if (definitionId === "RSI") return `${value.period} ${value.upper} ${value.lower}`;
  if (definitionId === "MACD") return `${value.fast} ${value.slow} ${value.signal}`;
  if (definitionId === "VOL") return `${value.maPeriod}`;
  return "";
}
function indicatorSeries(id, data, slot = state.activeChartSlot) {
  const s = indicatorSetting(id, slot);
  const definition = definitionById(indicatorDefinitionId(id, slot));
  if (definition?.custom) { try { return cachedCompileCustomScript(definition.source, data, s).plots[0].values; } catch { return data.map(() => null); } }
  try { return builtInIndicatorResult(id, data, slot).plots.find((plot) => plot.key !== "direction")?.values || data.map(() => null); }
  catch { return data.map(() => null); }
}
const indicatorBarCache = new WeakMap(), builtInIndicatorCache = new WeakMap();
function numericIndicatorBars(data) {
  if (!indicatorBarCache.has(data)) indicatorBarCache.set(data, data.map((bar) => ({ ...bar, time: bar.time instanceof Date ? bar.time.getTime() : Number(bar.time) })));
  return indicatorBarCache.get(data);
}
function builtInIndicatorRequest(id, slot) {
  const setting = indicatorSetting(id, slot), definitionId = indicatorDefinitionId(id, slot);
  if (["MA20", "MA50"].includes(definitionId)) return { type: "SMA", params: { length: setting.period, source: "close" } };
  if (definitionId === "EMA12") return { type: "EMA", params: { length: setting.period, source: "close" } };
  if (definitionId === "BB") return { type: "BB", params: { length: setting.period, multiplier: setting.multiplier, source: "close" } };
  if (definitionId === "RSI") return { type: "RSI", params: { length: setting.period, source: "close" } };
  if (definitionId === "MACD") return { type: "MACD", params: { fast: setting.fast, slow: setting.slow, signal: setting.signal, source: "close" } };
  if (definitionId === "VOL") return { type: "VOL", params: { maLength: setting.maPeriod } };
  if (definitionId === "VWAP") {
    const symbol = slot === 0 ? state.symbol : state.secondarySymbols[slot - 1], timeframe = slot === 0 ? state.timeframe : (state.chartsLinked ? state.timeframe : state.secondaryTimeframes[slot - 1]);
    const timezone = marketMetaForSymbol(symbol, timeframe)?.timezone || "UTC";
    return { type: "VWAP", params: { anchor: setting.anchor === "cumulative" ? "cumulative" : "session", source: ["open", "high", "low", "close", "hl2", "hlc3", "ohlc4"].includes(setting.source) ? setting.source : "hlc3", timeZone: timezone, sessionStartMinute: 0 } };
  }
  return null;
}
function builtInIndicatorResult(id, data, slot = state.activeChartSlot) {
  const request = builtInIndicatorRequest(id, slot); if (!request) return { plots: [] };
  // Calculations are keyed by definition + normalized params per series array; never by instance id or display name.
  let cache = builtInIndicatorCache.get(data); if (!cache) { cache = new Map(); builtInIndicatorCache.set(data, cache); }
  const key = calculationCacheKey(indicatorDefinitionId(id, slot), request.params);
  if (!cache.has(key)) cache.set(key, computeIndicator(request.type, request.params, numericIndicatorBars(data)));
  return cache.get(key);
}
function builtInPlotStyle(definitionId, key, setting) {
  if (definitionId === "BB") return { color: setting.color, width: setting.width, dash: key === "basis" ? [] : [3, 3] };
  if (definitionId === "MACD") {
    if (key === "histogram") return { color: "#7d8797", width: setting.width, style: "histogram" };
    return { color: key === "signal" ? "#f0b95a" : setting.color, width: setting.width, dash: key === "signal" ? [3, 2] : [] };
  }
  if (definitionId === "VOL") return { color: key === "ma" ? "#f0b95a" : setting.color, width: setting.width };
  return { color: setting.color, width: setting.width, dash: definitionId === "VWAP" ? [3, 2] : [] };
}
function builtInIndicatorPlots(id, data, slot) {
  const setting = indicatorSetting(id, slot), definitionId = indicatorDefinitionId(id, slot);
  return builtInIndicatorResult(id, data, slot).plots.filter((plot) => plot.key !== "direction").map((plot) => ({ label: `${indicatorLabel(id, slot)} ${plot.key}`, values: plot.values, ...builtInPlotStyle(definitionId, plot.key, setting) }));
}
function emptyIndicatorSeries(data) {
  return data.map(() => null);
}
function indicatorPlots(id, data, slot = state.activeChartSlot) {
  const definition = definitionById(indicatorDefinitionId(id, slot)), setting = indicatorSetting(id, slot);
  if (definition?.custom) { try { return cachedCompileCustomScript(definition.source, data, setting).plots; } catch { return []; } }
  try { return builtInIndicatorPlots(id, data, slot); }
  catch { return [{ label: indicatorLabel(id, slot), values: emptyIndicatorSeries(data), color: setting.color, width: setting.width }]; }
}
function drawCustomSignalMarkers(ctx, data, start, end, xFor, yFor, slot, plotTop, plotBottom) {
  ctx.save();
  state.indicatorInstances[slot].instances.filter((instance) => indicatorVisible(instance.id, slot) && definitionById(instance.definitionId)?.custom).forEach((instance) => {
    const definition = definitionById(instance.definitionId); let signals = [];
    try { signals = cachedCompileCustomScript(definition.source, data, instance.settings).signals; } catch { return; }
    signals.forEach((signal) => { const first = Math.max(0, Math.floor(start)), last = Math.min(data.length, Math.ceil(end));
      for (let absoluteIndex = first; absoluteIndex < last; absoluteIndex++) { if (!signal.values[absoluteIndex]) continue; const bar = data[absoluteIndex], x = xFor(absoluteIndex - start), anchor = signal.direction === "up" ? yFor(bar.low) + 9 : yFor(bar.high) - 9, y = Math.max(plotTop + 8, Math.min(plotBottom - 8, anchor)); ctx.fillStyle = signal.color; ctx.beginPath(); if (signal.direction === "up") { ctx.moveTo(x, y - 6); ctx.lineTo(x - 5, y + 3); ctx.lineTo(x + 5, y + 3); } else { ctx.moveTo(x, y + 6); ctx.lineTo(x - 5, y - 3); ctx.lineTo(x + 5, y - 3); } ctx.closePath(); ctx.fill(); ctx.font = "bold 8px ui-monospace, monospace"; ctx.textAlign = "center"; ctx.fillText(signal.label, x, signal.direction === "up" ? y + 13 : y - 8); }
    });
  });
  ctx.restore();
}
function sliceIndicatorValues(values, start, end, total) { return values.slice(Math.max(0, start), Math.min(total, end)); }
function clampView(start, end) {
  const total = state.data.length; const width = Math.max(12, Math.min(total + MAX_FUTURE_BARS, end - start));
  const maxStart = Math.max(0, Math.min(total - 12, total + MAX_FUTURE_BARS - width));
  let nextStart = Math.max(0, Math.min(maxStart, start));
  return { start: nextStart, end: nextStart + width };
}
function setView(start, end) {
  const next = clampView(start, end); state.viewStart = next.start; state.viewEnd = next.end; state.hoverIndex = null; state.hoverPoint = null; updateViewportStatus(); redraw();
}
function setVisibleBars(count) {
  const total = state.data.length; const bars = count === "all" ? total + REALTIME_MARGIN_BARS : Math.max(12, Math.min(total + REALTIME_MARGIN_BARS, Number(count)));
  setView(total + REALTIME_MARGIN_BARS - bars, total + REALTIME_MARGIN_BARS);
}
function setActiveVisibleBars(count) { if (state.activeChartSlot === 0 || state.chartsLinked) { setVisibleBars(count); return; } const total = dataForSymbol(activeChartSymbol(), activeChartTimeframe()).length, bars = count === "all" ? total + REALTIME_MARGIN_BARS : Math.max(12, Math.min(total + REALTIME_MARGIN_BARS, Number(count))); setMiniView(state.activeChartSlot, total + REALTIME_MARGIN_BARS - bars, total + REALTIME_MARGIN_BARS, true); }
function rangeCutoff(latest, range) {
  const day = 86400000, durations = { "1d": day, "5d": day * 7, "1mo": day * 31, "3mo": day * 93, "6mo": day * 186, "1y": day * 366 };
  if (range === "ytd") return new Date(latest.getFullYear(), 0, 1).getTime();
  return latest.getTime() - (durations[range] || durations["6mo"]);
}
function rangeViewForData(data, range = state.activeRange) {
  const end = data.length + REALTIME_MARGIN_BARS;
  if (!data.length || range === "all") return { start: 0, end };
  const cutoff = rangeCutoff(data.at(-1).time, range), first = data.findIndex((bar) => bar.time.getTime() >= cutoff), start = first < 0 ? 0 : first;
  return { start: Math.max(0, Math.min(start, data.length - 1)), end };
}
function setActiveVisibleRange(range) {
  state.activeRange = range; writeWorkspaceKey("northstar.activeRange", range);
  const data = dataForSymbol(activeChartSymbol(), activeChartTimeframe()), view = rangeViewForData(data, range);
  if (state.activeChartSlot === 0 || state.chartsLinked) setView(view.start, view.end);
  else setMiniView(state.activeChartSlot, view.start, view.end, true);
  $$('[data-range]').forEach((button) => button.classList.toggle("active", button.dataset.range === range));
}
function visibleData() { return state.data.slice(Math.max(0, state.viewStart), Math.min(state.data.length, state.viewEnd)); }
function timeAtDataIndex(index) {
  if (!state.data.length) return new Date(); if (index >= 0 && index < state.data.length) return state.data[index].time;
  if (index >= state.data.length) return new Date(state.data.at(-1).time.getTime() + (index - state.data.length + 1) * timeframeStepMs());
  return new Date(state.data[0].time.getTime() + index * timeframeStepMs());
}
function dataIndexForTime(time) {
  if (!state.data.length) return 0; const first = state.data[0].time.getTime(), last = state.data.at(-1).time.getTime(), step = timeframeStepMs();
  if (time > last) return state.data.length - 1 + (time - last) / step;
  if (time < first) return (time - first) / step;
  return closestDataIndexByTime(time);
}
function formatAxisTime(date) {
  if (["1m", "5m", "15m", "1h"].includes(state.timeframe)) return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function drawGrid(ctx, width, height, rows = 5, columns = 7) {
  ctx.strokeStyle = themeColor("--line-soft"); ctx.lineWidth = 1;
  for (let i = 1; i < rows; i++) { const y = Math.round(i * height / rows) + .5; ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke(); }
  for (let i = 1; i < columns; i++) { const x = Math.round(i * width / columns) + .5; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); }
}

function drawDataState(ctx, width, height, status, fallback = "暂无行情数据") {
  const loading = status?.state === "loading";
  ctx.save(); ctx.fillStyle = themeColor("--muted-2"); ctx.font = "12px system-ui"; ctx.textAlign = "center";
  ctx.fillText(loading ? "正在载入行情…" : status?.error ? "行情暂不可用" : fallback, width / 2, height / 2 - 4);
  if (status?.error) { ctx.font = "9px system-ui"; ctx.fillText(String(status.error).slice(0, 80), width / 2, height / 2 + 15); }
  ctx.restore();
}

function drawLineSeries(ctx, values, xFor, yFor, color, lineWidth = 1.4, dash = []) {
  ctx.strokeStyle = color; ctx.lineWidth = lineWidth; ctx.setLineDash(dash); ctx.beginPath();
  let started = false;
  values.forEach((value, i) => { if (value == null) return; const x = xFor(i), y = yFor(value); started ? ctx.lineTo(x, y) : ctx.moveTo(x, y); started = true; });
  ctx.stroke(); ctx.setLineDash([]);
}
function drawPlotSeries(ctx, plot, xFor, yFor, options = {}) {
  const style = plot.style || "line", values = plot.values || [], color = plot.color || "#6d8dff", width = plot.width || 1.4;
  if (style === "histogram") { const baseline = options.baselineY ?? options.plotBottom ?? 0, barWidth = values.length > 1 ? Math.max(1, Math.abs(xFor(1) - xFor(0)) * .68) : 3; ctx.fillStyle = color; ctx.globalAlpha = .72; values.forEach((value, index) => { if (!Number.isFinite(value)) return; const y = yFor(value), x = xFor(index); ctx.fillRect(x - barWidth / 2, Math.min(y, baseline), barWidth, Math.max(1, Math.abs(baseline - y))); }); ctx.globalAlpha = 1; return; }
  if (style === "area") { const finite = values.map((value, index) => Number.isFinite(value) ? { value, index } : null).filter(Boolean); if (!finite.length) return; const bottom = options.plotBottom ?? yFor(0); ctx.beginPath(); ctx.moveTo(xFor(finite[0].index), bottom); finite.forEach((point) => ctx.lineTo(xFor(point.index), yFor(point.value))); ctx.lineTo(xFor(finite.at(-1).index), bottom); ctx.closePath(); ctx.fillStyle = color; ctx.globalAlpha = .14; ctx.fill(); ctx.globalAlpha = 1; }
  if (style === "stepline") { ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = width; let previous = null; values.forEach((value, index) => { if (!Number.isFinite(value)) { previous = null; return; } const x = xFor(index), y = yFor(value); if (!previous) ctx.moveTo(x, y); else { ctx.lineTo(x, previous.y); ctx.lineTo(x, y); } previous = { x, y }; }); ctx.stroke(); return; }
  drawLineSeries(ctx, values, xFor, yFor, color, width, style === "dashed" ? [5, 4] : (plot.dash || []));
}

function corporateEventLabel(event) {
  if (event.type === "dividend") return `分红${Number.isFinite(Number(event.amount)) ? ` · ${formatPrice(Number(event.amount))}` : ""}`;
  const ratio = event.splitRatio || (event.numerator && event.denominator ? `${event.numerator}:${event.denominator}` : "");
  return `拆股${ratio ? ` · ${ratio}` : ""}`;
}
function activeCorporateEvents() {
  const meta = marketMetaForSymbol(state.symbol, state.timeframe);
  return (meta?.events || []).filter((event) => state.corporateEvents[event.type] !== false && Number.isFinite(Number(event.time)));
}
function drawCorporateEventMarkers(ctx, metrics) {
  chart._eventMarkers = [];
  const events = activeCorporateEvents(); if (!events.length) return;
  const markerY = metrics.height - metrics.pad.bottom - 10, stacks = new Map();
  ctx.save(); ctx.font = "bold 9px ui-monospace, monospace"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  events.forEach((event) => {
    const absoluteIndex = dataIndexForTimeInSeries(event.time, state.data, state.timeframe), localIndex = absoluteIndex - state.viewStart;
    if (localIndex < -.5 || localIndex > metrics.viewWidth - .5) return;
    const baseX = metrics.xFor(localIndex), stackKey = Math.round(baseX / 15), stack = stacks.get(stackKey) || 0, x = baseX + stack * 11; stacks.set(stackKey, stack + 1);
    const color = event.type === "dividend" ? "#18b89a" : "#6d8dff", glyph = event.type === "dividend" ? "D" : "S";
    ctx.beginPath(); ctx.fillStyle = themeColor("--panel"); ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.arc(x, markerY, 8, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.fillStyle = color; ctx.fillText(glyph, x, markerY + .5);
    chart._eventMarkers.push({ x, y: markerY, radius: 10, event });
  });
  ctx.restore();
}
function hitTestCorporateEvent(x, y) {
  return (chart._eventMarkers || []).find((marker) => Math.hypot(x - marker.x, y - marker.y) <= marker.radius) || null;
}
function updateCorporateEventsUI() {
  const meta = marketMetaForSymbol(state.symbol, state.timeframe), events = meta?.events || [], visibleCount = events.filter((event) => state.corporateEvents[event.type] !== false).length, button = $("#eventButton");
  if (button) { button.textContent = `事件${visibleCount ? ` ${visibleCount}` : ""}`; button.classList.toggle("active", visibleCount > 0); button.title = events.length ? `已载入 ${events.length} 个公司事件` : "当前历史范围没有公司事件"; }
  $$('[data-corporate-event]').forEach((input) => { input.checked = state.corporateEvents[input.dataset.corporateEvent] !== false; });
}

function drawingStoreForSlot(slot = state.activeChartSlot) { return slot === 0 ? state.drawings : state.secondaryDrawings[slot - 1]; }
function drawingHistoryForSlot(slot = state.activeChartSlot) { return state.drawingHistories[slot] || state.drawingHistories[0]; }
function drawingSnapshot(slot = state.activeChartSlot) { return drawingStoreForSlot(slot).map((item) => structuredClone(item)); }
function persistDrawings(slot = state.activeChartSlot) {
  if (slot === 0) writeWorkspaceKey("northstar.drawings", JSON.stringify(state.drawings)); else writeWorkspaceKey("northstar.secondaryDrawings", JSON.stringify(state.secondaryDrawings));
  writeWorkspaceKey("northstar.nextDrawingId", String(state.nextDrawingId));
}
function updateHistoryButtons() {
  const history = drawingHistoryForSlot();
  $("#undoDrawing").disabled = history.undo.length === 0;
  $("#redoDrawing").disabled = history.redo.length === 0;
}
function commitDrawingChange(before, slot = state.activeChartSlot) {
  const history = drawingHistoryForSlot(slot); history.undo.push(before); if (history.undo.length > 80) history.undo.shift(); history.redo = [];
  persistDrawings(slot); updateHistoryButtons(); renderObjectTree();
}
function restoreDrawingSnapshot(snapshot, slot = state.activeChartSlot) {
  const restored = snapshot.map((item) => structuredClone(item)); if (slot === 0) state.drawings = restored; else state.secondaryDrawings[slot - 1] = restored;
  if (!drawingStoreForSlot(slot).some((item) => item.id === state.selectedDrawingId)) state.selectedDrawingId = null;
  persistDrawings(slot); renderDrawingEditToolbar(); renderObjectTree(); redraw(); updateHistoryButtons();
}
function undoDrawings() {
  const slot = state.activeChartSlot, history = drawingHistoryForSlot(slot); if (!history.undo.length) return; history.redo.push(drawingSnapshot(slot)); restoreDrawingSnapshot(history.undo.pop(), slot); toast(`图表 ${slot + 1}：已撤销绘图操作`);
}
function redoDrawings() {
  const slot = state.activeChartSlot, history = drawingHistoryForSlot(slot); if (!history.redo.length) return; history.undo.push(drawingSnapshot(slot)); restoreDrawingSnapshot(history.redo.pop(), slot); toast(`图表 ${slot + 1}：已重做绘图操作`);
}
function drawingBelongsToCurrentChart(item) { return (!item.symbol || item.symbol === state.symbol) && (!item.timeframe || item.timeframe === state.timeframe); }
function selectedDrawing() { const drawing = drawingStoreForSlot().find((item) => item.id === state.selectedDrawingId); if (!drawing) return null; if (state.activeChartSlot === 0) return drawingBelongsToCurrentChart(drawing) ? drawing : null; return (!drawing.symbol || drawing.symbol === activeChartSymbol()) && (!drawing.timeframe || drawing.timeframe === activeChartTimeframe()) ? drawing : null; }
function setSelectedDrawing(id) { state.selectedDrawingId = id; renderDrawingEditToolbar(); renderObjectTree(); redraw(); }
function deleteSelectedDrawing() {
  if (!state.selectedDrawingId) return; const slot = state.activeChartSlot, before = drawingSnapshot(slot); if (slot === 0) state.drawings = state.drawings.filter((item) => item.id !== state.selectedDrawingId); else state.secondaryDrawings[slot - 1] = state.secondaryDrawings[slot - 1].filter((item) => item.id !== state.selectedDrawingId); state.selectedDrawingId = null; commitDrawingChange(before, slot); renderDrawingEditToolbar(); redraw(); toast("已删除绘图对象");
}
function renderDrawingEditToolbar() {
  const drawing = selectedDrawing(); const toolbar = $("#drawingEditToolbar"); toolbar.hidden = !drawing;
  if (!drawing) return;
  $("#drawingEditName").textContent = findDrawingTool(drawing.type)?.name || "绘图对象";
  $("#drawingColor").value = drawing.color || "#8aa3ff";
  $("#drawingWidth").value = String(drawing.width || 1.5);
  $("#toggleSelectedDrawingLock").classList.toggle("active", drawing.locked === true);
  $("#toggleSelectedDrawingLock").textContent = drawing.locked ? "▣" : "▢";
}
function closestDataIndexByTime(time) {
  let low = 0, high = state.data.length - 1;
  while (low < high) { const mid = Math.floor((low + high) / 2); if (state.data[mid].time.getTime() < time) low = mid + 1; else high = mid; }
  if (low > 0 && Math.abs(state.data[low - 1].time.getTime() - time) < Math.abs(state.data[low].time.getTime() - time)) return low - 1;
  return low;
}
function dataIndexForTimeInSeries(time, data, timeframe) {
  if (!data.length) return 0; const target = Number(time), first = data[0].time.getTime(), last = data.at(-1).time.getTime(), step = timeframeStepMs(timeframe);
  if (target > last) return data.length - 1 + (target - last) / step; if (target < first) return (target - first) / step;
  let low = 0, high = data.length - 1; while (low < high) { const mid = Math.floor((low + high) / 2); if (data[mid].time.getTime() < target) low = mid + 1; else high = mid; }
  if (low > 0 && Math.abs(data[low - 1].time.getTime() - target) < Math.abs(data[low].time.getTime() - target)) return low - 1; return low;
}
function timeAtIndexInSeries(index, data, timeframe) { if (!data.length) return new Date(); if (index >= 0 && index < data.length) return data[index].time; const step = timeframeStepMs(timeframe); return index >= data.length ? new Date(data.at(-1).time.getTime() + (index - data.length + 1) * step) : new Date(data[0].time.getTime() + index * step); }
function drawingPointToScreen(point, metrics) {
  const index = metrics.fullData ? dataIndexForTimeInSeries(point.time, metrics.fullData, metrics.timeframe) : dataIndexForTime(point.time); const localIndex = index - (metrics.visibleStart ?? state.viewStart);
  return { x: metrics.xFor(localIndex), y: metrics.yFor(point.price) };
}
function eventToDrawingPoint(event, snap = state.magnet) {
  const metrics = chart._metrics; const rect = chart.getBoundingClientRect();
  const x = Math.max(metrics.pad.left, Math.min(metrics.pad.left + metrics.plotWidth, event.clientX - rect.left));
  const y = Math.max(metrics.pad.top, Math.min(metrics.pad.top + metrics.plotHeight, event.clientY - rect.top));
  const localIndex = Math.max(0, Math.min(metrics.viewWidth - 1, Math.round((x - metrics.pad.left - metrics.slot / 2) / metrics.slot)));
  const index = state.viewStart + localIndex; const bar = state.data[index];
  let price = metrics.yMax - (y - metrics.pad.top) / metrics.plotHeight * (metrics.yMax - metrics.yMin);
  if (snap && bar) price = [bar.open, bar.high, bar.low, bar.close].reduce((best, value) => Math.abs(value - price) < Math.abs(best - price) ? value : best);
  return { time: (bar?.time || timeAtDataIndex(index)).getTime(), price };
}
function distanceToSegment(point, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y; if (!dx && !dy) return Math.hypot(point.x - a.x, point.y - a.y);
  const t = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
}
function drawingScreenGeometry(drawing, metrics) {
  const p1 = drawingPointToScreen(drawing.p1, metrics), p2 = drawingPointToScreen(drawing.p2, metrics);
  if (drawing.type === "horizontal") return { p1: { x: metrics.pad.left, y: p1.y }, p2: { x: metrics.pad.left + metrics.plotWidth, y: p1.y }, handle1: p1, handle2: p2 };
  if (["horizontal-ray", "anchored-vwap", "volume-profile"].includes(drawing.type)) return { p1, p2: { x: metrics.pad.left + metrics.plotWidth, y: p1.y }, handle1: p1, handle2: p2 };
  if (drawing.type === "vertical") return { p1: { x: p1.x, y: metrics.pad.top }, p2: { x: p1.x, y: metrics.pad.top + metrics.plotHeight }, handle1: p1, handle2: p2 };
  if (["ray", "extended"].includes(drawing.type)) {
    const dx = p2.x - p1.x || .001, dy = p2.y - p1.y;
    const startX = drawing.type === "extended" ? metrics.pad.left : p1.x, endX = metrics.pad.left + metrics.plotWidth;
    return { p1: { x: startX, y: p1.y + (startX - p1.x) * dy / dx }, p2: { x: endX, y: p1.y + (endX - p1.x) * dy / dx }, handle1: p1, handle2: p2 };
  }
  return { p1, p2, handle1: p1, handle2: p2 };
}
function interpolatePoint(a, b, ratio) { return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio }; }
function drawingBounds(geometry) {
  return { left: Math.min(geometry.handle1.x, geometry.handle2.x), right: Math.max(geometry.handle1.x, geometry.handle2.x), top: Math.min(geometry.handle1.y, geometry.handle2.y), bottom: Math.max(geometry.handle1.y, geometry.handle2.y) };
}
function drawingSegments(drawing, metrics) {
  const geometry = drawingScreenGeometry(drawing, metrics); const { p1, p2 } = geometry; const bounds = drawingBounds(geometry);
  if (drawing.points?.length > 1) {
    const points = drawing.points.map((point) => drawingPointToScreen(point, metrics)); const segments = points.slice(1).map((point, index) => [points[index], point]);
    if (drawing.type === "triangle" && points.length > 2) segments.push([points.at(-1), points[0]]); return segments;
  }
  if (["rectangle", "gann-box", "measure", "short-position", "price-range", "date-range"].includes(drawing.type)) {
    const a = { x: bounds.left, y: bounds.top }, b = { x: bounds.right, y: bounds.top }, c = { x: bounds.right, y: bounds.bottom }, d = { x: bounds.left, y: bounds.bottom };
    return [[a, b], [b, c], [c, d], [d, a]];
  }
  if (drawing.type === "circle") {
    const cx = (bounds.left + bounds.right) / 2, cy = (bounds.top + bounds.bottom) / 2, rx = Math.max(2, (bounds.right - bounds.left) / 2), ry = Math.max(2, (bounds.bottom - bounds.top) / 2); const points = [];
    for (let i = 0; i <= 32; i++) points.push({ x: cx + Math.cos(i / 32 * Math.PI * 2) * rx, y: cy + Math.sin(i / 32 * Math.PI * 2) * ry });
    return points.slice(1).map((point, index) => [points[index], point]);
  }
  if (["fib", "fib-extension"].includes(drawing.type)) return [0, .236, .382, .5, .618, .786, 1].map((ratio) => [{ x: p1.x, y: p1.y + (p2.y - p1.y) * ratio }, { x: p2.x, y: p1.y + (p2.y - p1.y) * ratio }]);
  if (drawing.type === "fib-time") return [0, .236, .382, .5, .618, .786, 1].map((ratio) => [{ x: p1.x + (p2.x - p1.x) * ratio, y: metrics.pad.top }, { x: p1.x + (p2.x - p1.x) * ratio, y: metrics.pad.top + metrics.plotHeight }]);
  if (drawing.type === "crossline") return [[{ x: metrics.pad.left, y: p1.y }, { x: metrics.pad.left + metrics.plotWidth, y: p1.y }], [{ x: p1.x, y: metrics.pad.top }, { x: p1.x, y: metrics.pad.top + metrics.plotHeight }]];
  if (["parallel", "regression", "flat-channel", "disjoint", "fib-channel"].includes(drawing.type)) {
    const dx = p2.x - p1.x, dy = p2.y - p1.y, length = Math.hypot(dx, dy) || 1; const offset = Math.max(16, Math.min(34, length * .16)); const ox = -dy / length * offset, oy = dx / length * offset;
    return [[p1, p2], [{ x: p1.x + ox, y: p1.y + oy }, { x: p2.x + ox, y: p2.y + oy }], [{ x: p1.x - ox, y: p1.y - oy }, { x: p2.x - ox, y: p2.y - oy }]];
  }
  if (["pitchfork", "schiff", "modified-schiff", "inside-pitchfork", "gann-fan"].includes(drawing.type)) {
    return [-.7, -.35, 0, .35, .7].map((ratio) => [p1, { x: p2.x, y: p2.y + (p2.y - p1.y || 70) * ratio }]);
  }
  if (["pattern", "cypher", "head-shoulders", "triangle", "elliott-impulse", "elliott-correction", "polyline"].includes(drawing.type)) {
    const ratios = drawing.type === "triangle" ? [[0, 1], [.5, 0], [1, 1], [0, 1]] : [[0, .65], [.2, .2], [.42, .82], [.65, .08], [.82, .55], [1, .18]];
    const points = ratios.map(([x, y]) => ({ x: p1.x + (p2.x - p1.x) * x, y: p1.y + (p2.y - p1.y) * y })); return points.slice(1).map((point, index) => [points[index], point]);
  }
  return [[geometry.p1, geometry.p2]];
}
function hitTestDrawing(x, y) {
  if (!chart._metrics || state.drawingsHidden) return null; const point = { x, y };
  for (let i = state.drawings.length - 1; i >= 0; i--) {
    const drawing = state.drawings[i]; if (drawing.hidden || !drawingBelongsToCurrentChart(drawing)) continue; const geometry = drawingScreenGeometry(drawing, chart._metrics);
    if (drawing.points?.length) { for (let pointIndex = 0; pointIndex < drawing.points.length; pointIndex++) { const handle = drawingPointToScreen(drawing.points[pointIndex], chart._metrics); if (Math.hypot(x - handle.x, y - handle.y) <= 9) return { drawing, part: `point:${pointIndex}` }; } }
    if (Math.hypot(x - geometry.handle1.x, y - geometry.handle1.y) <= 9) return { drawing, part: "p1" };
    if (Math.hypot(x - geometry.handle2.x, y - geometry.handle2.y) <= 9) return { drawing, part: "p2" };
    if (drawingSegments(drawing, chart._metrics).some(([a, b]) => distanceToSegment(point, a, b) <= 7)) return { drawing, part: "body" };
  }
  return null;
}
function drawDrawingObject(ctx, drawing, metrics) {
  if (drawing.hidden) return; const geometry = drawingScreenGeometry(drawing, metrics); const selected = drawing.id === state.selectedDrawingId; const bounds = drawingBounds(geometry); const color = drawing.color || "#8aa3ff";
  ctx.save(); ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = drawing.width || 1.5; ctx.setLineDash(drawing.locked ? [5, 3] : []);
  if (["rectangle", "gann-box"].includes(drawing.type)) { ctx.globalAlpha = .08; ctx.fillRect(bounds.left, bounds.top, bounds.right - bounds.left, bounds.bottom - bounds.top); ctx.globalAlpha = 1; }
  if (["measure", "short-position"].includes(drawing.type)) {
    const mid = (bounds.top + bounds.bottom) / 2; ctx.globalAlpha = .14; ctx.fillStyle = drawing.type === "measure" ? "#1fc7a0" : "#ef5b72"; ctx.fillRect(bounds.left, drawing.type === "measure" ? bounds.top : mid, bounds.right - bounds.left, (bounds.bottom - bounds.top) / 2); ctx.fillStyle = drawing.type === "measure" ? "#ef5b72" : "#1fc7a0"; ctx.fillRect(bounds.left, drawing.type === "measure" ? mid : bounds.top, bounds.right - bounds.left, (bounds.bottom - bounds.top) / 2); ctx.globalAlpha = 1;
  }
  const segments = drawingSegments(drawing, metrics); ctx.beginPath(); segments.forEach(([a, b]) => { ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); }); ctx.stroke(); ctx.setLineDash([]);
  if (["fib", "fib-extension"].includes(drawing.type)) {
    const ratios = [0, .236, .382, .5, .618, .786, 1]; ctx.font = "10px ui-monospace, monospace"; ctx.textAlign = "left"; ratios.forEach((ratio, index) => ctx.fillText(String(ratio), Math.min(segments[index][0].x, segments[index][1].x) + 4, segments[index][0].y - 3));
  }
  if (["info-line", "angle", "price-range", "date-range", "measure", "short-position"].includes(drawing.type)) {
    const priceChange = drawing.p2.price - drawing.p1.price; const percent = drawing.p1.price ? priceChange / drawing.p1.price * 100 : 0; const days = Math.round(Math.abs(drawing.p2.time - drawing.p1.time) / 86400000); const label = drawing.type === "date-range" ? `${days} 天` : `${priceChange >= 0 ? "+" : ""}${priceChange.toFixed(2)} (${percent.toFixed(2)}%)`;
    ctx.font = "10px ui-monospace, monospace"; ctx.textAlign = "center"; const tx = (geometry.handle1.x + geometry.handle2.x) / 2, ty = Math.min(geometry.handle1.y, geometry.handle2.y) - 8; ctx.globalAlpha = .9; ctx.fillText(label, tx, Math.max(metrics.pad.top + 10, ty)); ctx.globalAlpha = 1;
  }
  if (["note", "price-note", "callout", "comment", "flag"].includes(drawing.type)) {
    const glyph = { note: "T", "price-note": "$", callout: "▱", comment: "●", flag: "⚑" }[drawing.type]; ctx.font = "bold 16px system-ui"; ctx.textAlign = "center"; ctx.fillText(glyph, geometry.handle1.x, geometry.handle1.y - 8);
  }
  if (["brush", "highlighter", "curve"].includes(drawing.type)) {
    ctx.globalAlpha = drawing.type === "highlighter" ? .35 : 1; ctx.lineWidth = drawing.type === "highlighter" ? Math.max(8, drawing.width * 5) : drawing.width; ctx.beginPath(); ctx.moveTo(geometry.handle1.x, geometry.handle1.y); ctx.quadraticCurveTo((geometry.handle1.x + geometry.handle2.x) / 2, geometry.handle1.y - 38, geometry.handle2.x, geometry.handle2.y); ctx.stroke(); ctx.globalAlpha = 1;
  }
  if (selected) {
    const handles = drawing.points?.length ? drawing.points.map((point) => drawingPointToScreen(point, metrics)) : [geometry.handle1, geometry.handle2];
    handles.forEach((point, index) => { ctx.beginPath(); ctx.fillStyle = themeColor("--panel"); ctx.strokeStyle = drawing.color || "#8aa3ff"; ctx.lineWidth = 1.5; ctx.arc(point.x, point.y, 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); if (drawing.points?.length) { ctx.fillStyle = drawing.color || "#8aa3ff"; ctx.font = "8px ui-monospace, monospace"; ctx.textAlign = "center"; ctx.fillText(String(index + 1), point.x, point.y - 8); } });
  }
  ctx.restore();
}

// Price-alert lines are cached per registry object and main series; only the cheap expiry check runs per frame.
let priceAlertLineCache = { registry: null, symbol: null, timeframe: null, lines: [] };
function mainChartPriceAlertLines() {
  const cache = priceAlertLineCache;
  if (cache.registry !== state.alertRegistry || cache.symbol !== state.symbol || cache.timeframe !== state.timeframe) {
    let lines = [];
    try { lines = listPriceAlertLines(state.alertRegistry, { symbol: state.symbol, timeframe: state.timeframe }); } catch (error) { console.warn("Northstar price alert lines:", error); }
    priceAlertLineCache = { registry: state.alertRegistry, symbol: state.symbol, timeframe: state.timeframe, lines };
  }
  const now = Date.now();
  return priceAlertLineCache.lines.filter((line) => line.expiresAt === null || now < line.expiresAt);
}
function drawPriceAlertLines(ctx, metrics) {
  const lines = mainChartPriceAlertLines(); if (!lines.length) return;
  const { pad, plotHeight, width, yFor } = metrics, color = themeColor("--yellow");
  ctx.save(); ctx.font = "9px ui-monospace, monospace"; ctx.textAlign = "center";
  lines.forEach((line) => {
    const y = Math.round(yFor(line.target)) + .5; if (!(y >= pad.top && y <= pad.top + plotHeight)) return;
    ctx.strokeStyle = color; ctx.globalAlpha = .5; ctx.lineWidth = 1; ctx.setLineDash([6, 4]);
    ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(width - pad.right, y); ctx.stroke(); ctx.setLineDash([]);
    ctx.globalAlpha = 1; ctx.fillStyle = themeColor("--panel"); ctx.fillRect(width - pad.right + 1, y - 8, pad.right - 2, 16);
    ctx.strokeRect(width - pad.right + 1.5, y - 7.5, pad.right - 3, 15); ctx.fillStyle = color; ctx.fillText(formatPrice(line.target), width - pad.right / 2, y + 3);
  });
  ctx.restore();
}
function drawChart() {
  const rect = fitCanvas(chart, chartCtx); const width = rect.width; const height = rect.height;
  chartCtx.clearRect(0, 0, width, height); drawGrid(chartCtx, width, height);
  const data = visibleData(); if (!data.length) { drawDataState(chartCtx, width, height, marketSeriesStatus.get(marketCacheKey(state.symbol, state.timeframe))); return; } const viewWidth = state.viewEnd - state.viewStart;
  const pad = { top: 13, right: 61, bottom: 20, left: 8 };
  const hasMainVolume = visibleIndicatorIds(0, "main", (definitionId) => definitionId === "VOL").length > 0;
  const volumeHeight = hasMainVolume ? Math.min(62, height * .2) : 0;
  const plotHeight = height - pad.top - pad.bottom - volumeHeight;
  const min = Math.min(...data.map((d) => d.low)); const max = Math.max(...data.map((d) => d.high)); const pricePad = (max - min) * .08;
  const autoMin = min - pricePad, autoMax = max + pricePad, autoRange = autoMax - autoMin || 1; const priceRange = autoRange * state.priceScale; const priceCenter = (autoMin + autoMax) / 2 + state.priceOffset * autoRange;
  const yMin = priceCenter - priceRange / 2; const yMax = priceCenter + priceRange / 2;
  const plotWidth = width - pad.left - pad.right; const slot = plotWidth / viewWidth; const candleWidth = Math.max(2, Math.min(7, slot * .68));
  const xFor = (i) => pad.left + slot * i + slot / 2;
  const yFor = (price) => pad.top + (yMax - price) / (yMax - yMin) * plotHeight;

  chartCtx.font = "9px ui-monospace, monospace"; chartCtx.fillStyle = themeColor("--muted-2"); chartCtx.textAlign = "left";
  for (let i = 0; i <= 5; i++) { const value = yMax - (yMax - yMin) * i / 5; chartCtx.fillText(formatPrice(value), width - 55, pad.top + plotHeight * i / 5 + 3); }
  chartCtx.textAlign = "center";
  for (let i = 0; i <= 5; i++) { const localIndex = Math.round((viewWidth - 1) * i / 5), absoluteIndex = state.viewStart + localIndex; chartCtx.fillText(formatAxisTime(timeAtDataIndex(absoluteIndex)), xFor(localIndex), height - 5); }
  chartCtx.textAlign = "left";

  if (hasMainVolume) {
    const maxVolume = Math.max(...data.map((d) => d.volume));
    data.forEach((bar, i) => { const h = bar.volume / maxVolume * (volumeHeight - 7); chartCtx.fillStyle = bar.close >= bar.open ? "rgba(31,199,160,.28)" : "rgba(239,91,114,.28)"; chartCtx.fillRect(xFor(i) - candleWidth / 2, height - pad.bottom - h, candleWidth, h); });
  }

  if (["candles", "hollow"].includes(state.chartType)) data.forEach((bar, i) => {
    const rising = bar.close >= bar.open; const color = rising ? themeColor("--green") : themeColor("--red"); const x = xFor(i);
    chartCtx.strokeStyle = color; chartCtx.fillStyle = color; chartCtx.lineWidth = 1;
    chartCtx.beginPath(); chartCtx.moveTo(x + .5, yFor(bar.high)); chartCtx.lineTo(x + .5, yFor(bar.low)); chartCtx.stroke();
    const bodyTop = yFor(Math.max(bar.open, bar.close)); const bodyHeight = Math.max(1, Math.abs(yFor(bar.open) - yFor(bar.close)));
    if (state.chartType === "hollow" && rising) chartCtx.strokeRect(x - candleWidth / 2, bodyTop, candleWidth, bodyHeight); else chartCtx.fillRect(x - candleWidth / 2, bodyTop, candleWidth, bodyHeight);
  });
  if (["line", "area"].includes(state.chartType)) {
    const lineColor = themeColor("--accent-strong"); chartCtx.beginPath(); data.forEach((bar, i) => i ? chartCtx.lineTo(xFor(i), yFor(bar.close)) : chartCtx.moveTo(xFor(i), yFor(bar.close)));
    if (state.chartType === "area") { chartCtx.lineTo(xFor(data.length - 1), pad.top + plotHeight); chartCtx.lineTo(xFor(0), pad.top + plotHeight); chartCtx.closePath(); const gradient = chartCtx.createLinearGradient(0, pad.top, 0, pad.top + plotHeight); gradient.addColorStop(0, "rgba(109,141,255,.28)"); gradient.addColorStop(1, "rgba(109,141,255,.015)"); chartCtx.fillStyle = gradient; chartCtx.fill(); chartCtx.beginPath(); data.forEach((bar, i) => i ? chartCtx.lineTo(xFor(i), yFor(bar.close)) : chartCtx.moveTo(xFor(i), yFor(bar.close))); }
    chartCtx.strokeStyle = lineColor; chartCtx.lineWidth = 1.7; chartCtx.stroke();
  }

  visibleIndicatorIds(0, "main", (definitionId) => !["VOL", "BB", "RSI", "MACD"].includes(definitionId)).forEach((id) => {
    indicatorPlots(id, state.data, 0).forEach((plot) => drawPlotSeries(chartCtx, { ...plot, values: sliceIndicatorValues(plot.values, state.viewStart, state.viewEnd, state.data.length) }, xFor, yFor, { plotBottom: pad.top + plotHeight }));
  });
  visibleIndicatorIds(0, "main", (definitionId) => definitionId === "BB").forEach((id) => {
    indicatorPlots(id, state.data, 0).forEach((plot) => drawPlotSeries(chartCtx, { ...plot, values: sliceIndicatorValues(plot.values, state.viewStart, state.viewEnd, state.data.length) }, xFor, yFor, { plotBottom: pad.top + plotHeight }));
  });

  visibleIndicatorIds(0, "main", (definitionId) => definitionId === "RSI" || definitionId === "MACD").forEach((id, index) => {
    const definitionId = indicatorDefinitionId(id, 0);
    const values = sliceIndicatorValues(indicatorSeries(id, state.data, 0), state.viewStart, state.viewEnd, state.data.length); const finite = values.filter(Number.isFinite); if (!finite.length) return;
    const minValue = definitionId === "RSI" ? 0 : Math.min(...finite), maxValue = definitionId === "RSI" ? 100 : Math.max(...finite); const range = maxValue - minValue || 1;
    const bandTop = pad.top + plotHeight * (.70 + index * .04), bandHeight = Math.max(32, plotHeight * .22);
    const oscillatorY = (value) => bandTop + (maxValue - value) / range * bandHeight; const s = indicatorSetting(id, 0);
    drawLineSeries(chartCtx, values, xFor, oscillatorY, s.color, s.width, definitionId === "MACD" ? [3, 2] : []);
  });
  drawCustomSignalMarkers(chartCtx, state.data, state.viewStart, state.viewEnd, xFor, yFor, 0, pad.top, pad.top + plotHeight);

  const drawingMetrics = { pad, slot, xFor, yFor, plotWidth, plotHeight, yMin, yMax, autoMin, autoMax, autoRange, width, height, data, viewWidth };
  if (!state.drawingsHidden) state.drawings.filter(drawingBelongsToCurrentChart).forEach((drawing) => drawDrawingObject(chartCtx, drawing, drawingMetrics));
  drawCorporateEventMarkers(chartCtx, drawingMetrics);
  if (state.pendingPoints.length) {
    const pending = state.pendingPoints.map((point) => drawingPointToScreen(point, drawingMetrics)); chartCtx.save(); chartCtx.strokeStyle = themeColor("--accent-strong"); chartCtx.fillStyle = themeColor("--panel"); chartCtx.lineWidth = 1.5; chartCtx.setLineDash([4, 3]); chartCtx.beginPath(); pending.forEach((point, index) => index ? chartCtx.lineTo(point.x, point.y) : chartCtx.moveTo(point.x, point.y)); chartCtx.stroke(); chartCtx.setLineDash([]); pending.forEach((point, index) => { chartCtx.beginPath(); chartCtx.arc(point.x, point.y, 4.5, 0, Math.PI * 2); chartCtx.fill(); chartCtx.stroke(); chartCtx.fillStyle = themeColor("--accent-strong"); chartCtx.font = "8px ui-monospace, monospace"; chartCtx.textAlign = "center"; chartCtx.fillText(String(index + 1), point.x, point.y - 8); chartCtx.fillStyle = themeColor("--panel"); }); chartCtx.restore();
  }

  drawPriceAlertLines(chartCtx, drawingMetrics);

  const lastBar = state.data.at(-1), lastY = yFor(lastBar.close), risingNow = lastBar.close >= lastBar.open, liveColor = risingNow ? themeColor("--green") : themeColor("--red");
  if (lastY >= pad.top && lastY <= pad.top + plotHeight) { chartCtx.save(); chartCtx.strokeStyle = liveColor; chartCtx.globalAlpha = .55; chartCtx.setLineDash([2, 3]); chartCtx.beginPath(); chartCtx.moveTo(pad.left, lastY); chartCtx.lineTo(width - pad.right, lastY); chartCtx.stroke(); chartCtx.setLineDash([]); chartCtx.globalAlpha = 1; chartCtx.fillStyle = liveColor; chartCtx.fillRect(width - pad.right, lastY - 10, pad.right, 20); chartCtx.fillStyle = "#fff"; chartCtx.font = "bold 9px ui-monospace, monospace"; chartCtx.textAlign = "center"; chartCtx.fillText(formatPrice(lastBar.close), width - pad.right / 2, lastY + 3); chartCtx.restore(); }

  if (state.hoverIndex != null && state.hoverPoint) {
    const bar = state.data[state.hoverIndex], hoverTime = bar?.time || timeAtDataIndex(state.hoverIndex);
    const x = state.hoverPoint.x; const y = state.hoverPoint.y; const hoverPrice = yMax - (y - pad.top) / plotHeight * (yMax - yMin);
    chartCtx.strokeStyle = themeColor("--muted-2"); chartCtx.setLineDash([3, 3]); chartCtx.beginPath(); chartCtx.moveTo(x, 0); chartCtx.lineTo(x, height); chartCtx.moveTo(0, y); chartCtx.lineTo(width, y); chartCtx.stroke(); chartCtx.setLineDash([]);
    chartCtx.fillStyle = themeColor("--panel-3"); chartCtx.fillRect(width - pad.right, y - 9, pad.right, 18); chartCtx.fillRect(Math.max(0, Math.min(width - 78, x - 39)), height - pad.bottom, 78, pad.bottom); chartCtx.fillStyle = themeColor("--text"); chartCtx.font = "9px ui-monospace, monospace"; chartCtx.textAlign = "center"; chartCtx.fillText(formatPrice(hoverPrice), width - pad.right / 2, y + 3); chartCtx.fillText(formatAxisTime(hoverTime), Math.max(39, Math.min(width - 39, x)), height - 6); chartCtx.textAlign = "left";
  }
  if (state.chartsLinked && state.linkedHoverIndex != null && !state.hoverPoint) { const localIndex = state.linkedHoverIndex - state.viewStart; if (localIndex >= 0 && localIndex < viewWidth) { const linkedX = xFor(localIndex); chartCtx.strokeStyle = themeColor("--muted-2"); chartCtx.setLineDash([3, 3]); chartCtx.beginPath(); chartCtx.moveTo(linkedX, 0); chartCtx.lineTo(linkedX, height); chartCtx.stroke(); chartCtx.setLineDash([]); } }
  chart._metrics = { ...drawingMetrics, visibleStart: state.viewStart, visibleEnd: state.viewEnd };
}

function renderSubchartPaneControls(layout) {
  const controls = $("#subchartPaneControls"); controls.hidden = layout.length === 0;
  controls.innerHTML = layout.map((pane, paneIndex) => { const names = escapeHtml(pane.ids.map((id) => indicatorLabel(id, 0)).join(" + ")), color = indicatorSetting(pane.ids[0], 0).color || "#8aa3ff", split = pane.ids.length > 1 ? `<button data-subpane-split="${pane.ids.at(-1)}" title="拆分最后一个指标">拆</button>` : "", merge = paneIndex > 0 ? `<button data-subpane-merge="${pane.ids[0]}" title="与上方窗格合并">合</button>` : ""; return `<div class="subpane-toolbar" style="top:${Math.round(pane.top + 3)}px;--pane-color:${color}"><i></i><strong>${names}</strong><span class="subpane-actions">${split}${merge}<button data-subpane-close="${pane.ids[0]}" title="关闭窗格">×</button></span></div>${paneIndex ? `<div class="subpane-divider" data-subpane-divider="${paneIndex}" style="top:${Math.round(pane.top)}px" title="拖动调整上下窗格高度"></div>` : ""}`; }).join("");
}
function drawSubchart() {
  const rect = fitCanvas(subchart, subCtx), width = rect.width, height = rect.height; subCtx.clearRect(0, 0, width, height);
  const data = visibleData(), groups = subPaneGroups(0), layout = subPaneLayout(0, height); renderSubchartPaneControls(layout); const label = $("#subchartLabel"); label.hidden = groups.length > 0;
  if (!data.length) return; if (!groups.length) { label.innerHTML = "副图区域 <b>可从指标菜单移入</b>"; drawGrid(subCtx, width, height, 3, 7); subchart.setAttribute("aria-label", "副图区域：暂无指标"); return; }
  const pad = { right: 61, left: 8 }, innerWidth = width - pad.left - pad.right, viewWidth = state.viewEnd - state.viewStart, slot = innerWidth / viewWidth, xFor = (i) => pad.left + slot * i + slot / 2;
  layout.forEach((pane, paneIndex) => {
    const laneTop = pane.top, laneBottom = pane.bottom, plotTop = laneTop + 20, plotBottom = laneBottom - 6, plotHeight = Math.max(12, plotBottom - plotTop); subCtx.strokeStyle = themeColor("--line-soft"); subCtx.lineWidth = 1;
    if (paneIndex > 0) { subCtx.beginPath(); subCtx.moveTo(0, Math.round(laneTop) + .5); subCtx.lineTo(width, Math.round(laneTop) + .5); subCtx.stroke(); }
    for (let column = 1; column < 7; column++) { const x = Math.round(column * width / 7) + .5; subCtx.beginPath(); subCtx.moveTo(x, laneTop); subCtx.lineTo(x, laneBottom); subCtx.stroke(); }
    pane.ids.forEach((id) => {
      const definitionId = indicatorDefinitionId(id, 0), s = indicatorSetting(id, 0), plots = indicatorPlots(id, state.data, 0).map((plot) => ({ ...plot, values: sliceIndicatorValues(plot.values, state.viewStart, state.viewEnd, state.data.length) })), finite = plots.flatMap((plot) => plot.values.filter(Number.isFinite)); if (!finite.length) return; let minValue = Math.min(...finite), maxValue = Math.max(...finite);
      if (definitionId === "RSI") { minValue = 0; maxValue = 100; const yUpper = plotTop + (100 - s.upper) / 100 * plotHeight, yLower = plotTop + (100 - s.lower) / 100 * plotHeight; subCtx.fillStyle = "rgba(168,139,255,.05)"; subCtx.fillRect(0, yUpper, width, yLower - yUpper); }
      if (definitionId === "MACD") { const symmetric = Math.max(Math.abs(minValue), Math.abs(maxValue)) || 1; minValue = -symmetric; maxValue = symmetric; }
      const range = maxValue - minValue || 1, yFor = (value) => plotTop + (maxValue - value) / range * plotHeight;
      const primaryValues = plots[0]?.values || [];
      if (definitionId === "MACD" || definitionId === "VOL") primaryValues.forEach((value, index) => { if (!Number.isFinite(value)) return; const base = yFor(definitionId === "MACD" ? 0 : minValue), y = yFor(value); subCtx.fillStyle = value >= (definitionId === "MACD" ? 0 : minValue) ? "rgba(31,199,160,.3)" : "rgba(239,91,114,.3)"; subCtx.fillRect(xFor(index) - Math.max(1, slot * .18), Math.min(base, y), Math.max(2, slot * .36), Math.max(1, Math.abs(y - base))); });
      plots.forEach((plot) => drawPlotSeries(subCtx, plot, xFor, yFor, { plotBottom, baselineY: minValue <= 0 && maxValue >= 0 ? yFor(0) : plotBottom }));
    });
  });
  const activeSub = groups.flatMap((group) => group.ids); subchart.setAttribute("aria-label", `副图指标：${activeSub.map((id) => indicatorLabel(id, 0)).join("、")}；${groups.length} 个窗格`);
}

function activeChartSymbol() { return state.activeChartSlot === 0 ? state.symbol : state.secondarySymbols[state.activeChartSlot - 1]; }
function activeChartTimeframe() { return state.activeChartSlot === 0 ? state.timeframe : (state.chartsLinked ? state.timeframe : state.secondaryTimeframes[state.activeChartSlot - 1]); }
function chartTypeForSlot(slot = state.activeChartSlot) { return slot === 0 ? state.chartType : state.secondaryChartTypes[slot - 1]; }
function priceStateForSlot(slot = state.activeChartSlot) { return slot === 0 ? { scale: state.priceScale, offset: state.priceOffset } : { scale: state.secondaryPriceScales[slot - 1], offset: state.secondaryPriceOffsets[slot - 1] }; }
function setPriceStateForSlot(slot, scale, offset, persist = false) {
  if (slot === 0) { state.priceScale = scale; state.priceOffset = offset; }
  else { state.secondaryPriceScales[slot - 1] = scale; state.secondaryPriceOffsets[slot - 1] = offset; }
  if (persist && slot > 0) { writeWorkspaceKey("northstar.secondaryPriceScales", JSON.stringify(state.secondaryPriceScales)); writeWorkspaceKey("northstar.secondaryPriceOffsets", JSON.stringify(state.secondaryPriceOffsets)); }
}
function clampMiniView(start, end, total = 720) { const width = Math.max(12, Math.min(total + MAX_FUTURE_BARS, end - start)), maxStart = Math.max(0, Math.min(total - 12, total + MAX_FUTURE_BARS - width)), nextStart = Math.max(0, Math.min(maxStart, start)); return { start: nextStart, end: nextStart + width }; }
function persistSecondaryViews() { writeWorkspaceKey("northstar.secondaryViews", JSON.stringify(state.secondaryViews)); }
function miniView(slot) { return state.chartsLinked ? { start: state.viewStart, end: state.viewEnd } : state.secondaryViews[slot - 1]; }
function updateActiveChartControls() {
  const symbol = activeChartSymbol(), timeframe = activeChartTimeframe(), item = symbolDefinition(symbol); $("#activeSymbol").textContent = `${item.exchange}: ${item.code}`;
  $$('[data-timeframe]').forEach((button) => button.classList.toggle("active", button.dataset.timeframe === timeframe)); $$('[data-chart-slot]').forEach((panel) => panel.classList.toggle("active-chart", Number(panel.dataset.chartSlot) === state.activeChartSlot));
  updateChartTypeUI();
}
function setActiveChartSlot(slot) { const panel = $(`[data-chart-slot="${slot}"]`); if (!panel || panel.hidden) slot = 0; const changed = state.activeChartSlot !== slot; state.activeChartSlot = slot; if (changed) { state.pendingPoint = null; state.pendingPoints = []; state.selectedDrawingId = null; renderDrawingEditToolbar(); } writeWorkspaceKey("northstar.activeChartSlot", String(slot)); updateActiveChartControls(); updateViewportStatus(); updateHistoryButtons(); renderWatchlist(); renderSymbolDetail(); renderObjectTree(); }

function drawMiniChart(entry) {
  const index = entry.slot - 1, symbol = state.secondarySymbols[index] || symbols[(entry.slot) % symbols.length].code;
  const timeframe = state.chartsLinked ? state.timeframe : (state.secondaryTimeframes[index] || "1D"), data = dataForSymbol(symbol, timeframe), cacheKey = marketCacheKey(symbol, timeframe);
  const rect = fitCanvas(entry.canvas, entry.context), width = rect.width, height = rect.height, ctx = entry.context; ctx.clearRect(0, 0, width, height); drawGrid(ctx, width, height, 4, 5);
  const view = miniView(entry.slot), start = view.start, end = view.end;
  const visible = data.slice(start, Math.min(data.length, end)); if (!visible.length) { drawDataState(ctx, width, height, marketSeriesStatus.get(cacheKey)); entry.metrics = null; return; } const viewWidth = end - start; const pad = { top: 16, right: 54, bottom: 17, left: 7 }, plotWidth = width - pad.left - pad.right, subPanes = subPaneGroups(entry.slot), subAreaHeight = subPanes.length ? Math.min(height * .42, Math.max(42, subPanes.length * 38)) : 0, plotHeight = height - pad.top - pad.bottom - subAreaHeight;
  const low = Math.min(...visible.map((bar) => bar.low)), high = Math.max(...visible.map((bar) => bar.high)), pricePad = (high - low || 1) * .08, autoMin = low - pricePad, autoMax = high + pricePad, autoRange = autoMax - autoMin || 1, priceState = priceStateForSlot(entry.slot), priceRange = autoRange * priceState.scale, priceCenter = (autoMin + autoMax) / 2 + priceState.offset * autoRange, yMin = priceCenter - priceRange / 2, yMax = priceCenter + priceRange / 2; const slot = plotWidth / viewWidth, xFor = (i) => pad.left + i * slot + slot / 2, yFor = (price) => pad.top + (yMax - price) / (yMax - yMin) * plotHeight, candleWidth = Math.max(1, Math.min(5, slot * .62)), chartType = chartTypeForSlot(entry.slot);
  if (["candles", "hollow"].includes(chartType)) visible.forEach((bar, i) => { const rising = bar.close >= bar.open, color = rising ? themeColor("--green") : themeColor("--red"), x = xFor(i); ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(x + .5, yFor(bar.high)); ctx.lineTo(x + .5, yFor(bar.low)); ctx.stroke(); const top = yFor(Math.max(bar.open, bar.close)), bodyHeight = Math.max(1, Math.abs(yFor(bar.open) - yFor(bar.close))); if (chartType === "hollow" && rising) ctx.strokeRect(x - candleWidth / 2, top, candleWidth, bodyHeight); else ctx.fillRect(x - candleWidth / 2, top, candleWidth, bodyHeight); });
  if (["line", "area"].includes(chartType)) { ctx.beginPath(); visible.forEach((bar, i) => i ? ctx.lineTo(xFor(i), yFor(bar.close)) : ctx.moveTo(xFor(i), yFor(bar.close))); if (chartType === "area") { ctx.lineTo(xFor(visible.length - 1), pad.top + plotHeight); ctx.lineTo(xFor(0), pad.top + plotHeight); ctx.closePath(); const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotHeight); gradient.addColorStop(0, "rgba(109,141,255,.24)"); gradient.addColorStop(1, "rgba(109,141,255,.01)"); ctx.fillStyle = gradient; ctx.fill(); ctx.beginPath(); visible.forEach((bar, i) => i ? ctx.lineTo(xFor(i), yFor(bar.close)) : ctx.moveTo(xFor(i), yFor(bar.close))); } ctx.strokeStyle = themeColor("--accent-strong"); ctx.lineWidth = 1.6; ctx.stroke(); }
  if (visibleIndicatorIds(entry.slot, "main", (definitionId) => definitionId === "VOL").length) { const maxVolume = Math.max(...visible.map((bar) => bar.volume)); visible.forEach((bar, i) => { const barHeight = bar.volume / maxVolume * Math.min(48, plotHeight * .22); ctx.fillStyle = bar.close >= bar.open ? "rgba(31,199,160,.25)" : "rgba(239,91,114,.25)"; ctx.fillRect(xFor(i) - candleWidth / 2, pad.top + plotHeight - barHeight, candleWidth, barHeight); }); }
  visibleIndicatorIds(entry.slot, "main", (definitionId) => !["VOL", "BB", "RSI", "MACD"].includes(definitionId)).forEach((id) => indicatorPlots(id, data, entry.slot).forEach((plot) => drawPlotSeries(ctx, { ...plot, values: sliceIndicatorValues(plot.values, start, end, data.length) }, xFor, yFor, { plotBottom: pad.top + plotHeight })));
  visibleIndicatorIds(entry.slot, "main", (definitionId) => definitionId === "BB").forEach((id) => indicatorPlots(id, data, entry.slot).forEach((plot) => drawPlotSeries(ctx, { ...plot, values: sliceIndicatorValues(plot.values, start, end, data.length) }, xFor, yFor, { plotBottom: pad.top + plotHeight })));
  subPaneLayout(entry.slot, subAreaHeight, pad.top + plotHeight).forEach((pane) => { const laneTop = pane.top, laneHeight = pane.height; ctx.strokeStyle = themeColor("--line-soft"); ctx.beginPath(); ctx.moveTo(0, laneTop + .5); ctx.lineTo(width, laneTop + .5); ctx.stroke(); pane.ids.forEach((id, itemIndex) => { const definitionId = indicatorDefinitionId(id, entry.slot), setting = indicatorSetting(id, entry.slot), plots = indicatorPlots(id, data, entry.slot).map((plot) => ({ ...plot, values: sliceIndicatorValues(plot.values, start, end, data.length) })), finite = plots.flatMap((plot) => plot.values.filter(Number.isFinite)); if (!finite.length) return; let minValue = Math.min(...finite), maxValue = Math.max(...finite); if (definitionId === "RSI") { minValue = 0; maxValue = 100; } if (definitionId === "MACD") { const symmetric = Math.max(Math.abs(minValue), Math.abs(maxValue)) || 1; minValue = -symmetric; maxValue = symmetric; } const range = maxValue - minValue || 1, laneY = (value) => laneTop + 10 + (maxValue - value) / range * Math.max(12, laneHeight - 16), primaryValues = plots[0]?.values || [], laneBottom = laneTop + laneHeight - 6; if (definitionId === "VOL" || definitionId === "MACD") primaryValues.forEach((value, i) => { if (!Number.isFinite(value)) return; const base = laneY(definitionId === "MACD" ? 0 : minValue), valueY = laneY(value); ctx.fillStyle = value >= (definitionId === "MACD" ? 0 : minValue) ? "rgba(31,199,160,.3)" : "rgba(239,91,114,.3)"; ctx.fillRect(xFor(i) - Math.max(1, candleWidth * .35), Math.min(base, valueY), Math.max(1, candleWidth * .7), Math.max(1, Math.abs(valueY - base))); }); plots.forEach((plot) => drawPlotSeries(ctx, plot, xFor, laneY, { plotBottom: laneBottom, baselineY: minValue <= 0 && maxValue >= 0 ? laneY(0) : laneBottom })); ctx.fillStyle = plots[0]?.color || setting.color; ctx.font = "8px ui-monospace, monospace"; ctx.textAlign = "left"; ctx.fillText(`${indicatorLabel(id, entry.slot)} ${Number(finite.at(-1)).toFixed(1)}`, pad.left + 3 + itemIndex * 72, laneTop + 9); }); });
  drawCustomSignalMarkers(ctx, data, start, end, xFor, yFor, entry.slot, pad.top, pad.top + plotHeight);
  const drawingMetrics = { pad, slot, xFor, yFor, plotWidth, plotHeight, yMin, yMax, autoMin, autoMax, autoRange, width, height, data, fullData: data, timeframe, viewWidth, visibleStart: start, visibleEnd: end };
  if (!state.drawingsHidden) state.secondaryDrawings[index].filter((drawing) => (!drawing.symbol || drawing.symbol === symbol) && (!drawing.timeframe || drawing.timeframe === timeframe)).forEach((drawing) => drawDrawingObject(ctx, drawing, drawingMetrics));
  if (state.activeChartSlot === entry.slot && state.pendingPoints.length) { const pending = state.pendingPoints.map((point) => drawingPointToScreen(point, drawingMetrics)); ctx.save(); ctx.strokeStyle = themeColor("--accent-strong"); ctx.fillStyle = themeColor("--panel"); ctx.setLineDash([4, 3]); ctx.beginPath(); pending.forEach((point, pendingIndex) => pendingIndex ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y)); ctx.stroke(); ctx.setLineDash([]); pending.forEach((point) => { ctx.beginPath(); ctx.arc(point.x, point.y, 4, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }); ctx.restore(); }
  const last = data.at(-1), lastY = yFor(last.close); if (lastY >= pad.top && lastY <= pad.top + plotHeight) { ctx.strokeStyle = last.close >= last.open ? themeColor("--green") : themeColor("--red"); ctx.globalAlpha = .45; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(pad.left, lastY); ctx.lineTo(width - pad.right, lastY); ctx.stroke(); ctx.setLineDash([]); ctx.globalAlpha = 1; }
  if (state.chartsLinked && state.linkedHoverIndex != null) { const localIndex = state.linkedHoverIndex - start; if (localIndex >= 0 && localIndex < viewWidth) { const x = xFor(localIndex); ctx.strokeStyle = themeColor("--muted-2"); ctx.setLineDash([3, 3]); ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke(); ctx.setLineDash([]); } }
  ctx.fillStyle = themeColor("--muted-2"); ctx.font = "9px ui-monospace, monospace"; ctx.textAlign = "right"; ctx.fillText(formatPrice(yMax), width - 5, pad.top + 3); ctx.fillText(formatPrice(yMin), width - 5, pad.top + plotHeight); ctx.textAlign = "left";
  entry.metrics = drawingMetrics;
  const indicatorSummary = state.indicatorInstances[entry.slot].instances.filter((instance) => instance.settings.visible !== false).map((instance) => instance.name).join(" · "); $(`[data-mini-symbol="${entry.slot}"]`).textContent = symbol; $(`[data-mini-timeframe="${entry.slot}"]`).textContent = indicatorSummary ? `${timeframe} · ${indicatorSummary}` : timeframe;
}

function drawMiniCharts() { miniCharts.forEach((entry) => { if (!entry.canvas.closest(".mini-chart-panel").hidden) drawMiniChart(entry); }); }
function updateLayoutUI() {
  const glyphs = { single: "▣", "split-v": "▥", "split-h": "▤", grid: "▦" }; $("#layoutButton").textContent = glyphs[state.chartLayout] || "▣"; $("#chartGrid").dataset.layout = state.chartLayout;
  const visibleSlots = { single: 0, "split-v": 1, "split-h": 1, grid: 3 }[state.chartLayout] ?? 0; $$(".mini-chart-panel").forEach((panel) => { panel.hidden = Number(panel.dataset.chartSlot) > visibleSlots; });
  if (state.activeChartSlot > visibleSlots) { state.activeChartSlot = 0; writeWorkspaceKey("northstar.activeChartSlot", "0"); }
  $$('#layoutMenu [data-layout]').forEach((button) => button.classList.toggle("active", button.dataset.layout === state.chartLayout)); $("#linkChartsButton").classList.toggle("active", state.chartsLinked); $("#linkChartsButton").setAttribute("aria-pressed", String(state.chartsLinked));
  updateActiveChartControls();
}
function setChartLayout(layout) { if (!["single", "split-v", "split-h", "grid"].includes(layout)) return; state.chartLayout = layout; writeWorkspaceKey("northstar.chartLayout", layout); $("#layoutMenu").hidden = true; updateLayoutUI(); setTimeout(redraw, 40); toast(`图表布局：${$(`#layoutMenu [data-layout="${layout}"] b`)?.textContent || layout}`); }
function cycleMiniSymbol(slot) { const index = slot - 1, current = state.secondarySymbols[index], currentIndex = Math.max(0, symbols.findIndex((item) => item.code === current)), occupied = new Set([state.symbol, ...state.secondarySymbols.filter((_, itemIndex) => itemIndex !== index)]); let next = current; for (let offset = 1; offset <= symbols.length; offset++) { const candidate = symbols[(currentIndex + offset) % symbols.length].code; if (!occupied.has(candidate)) { next = candidate; break; } } state.secondarySymbols[index] = next; setPriceStateForSlot(slot, 1, 0, true); writeWorkspaceKey("northstar.secondarySymbols", JSON.stringify(state.secondarySymbols)); drawMiniCharts(); loadMarketDataForSlot(slot, true); toast(`图表 ${slot + 1}：${next}`); }
function promoteMiniChart(slot) {
  const index = slot - 1, targetSymbol = state.secondarySymbols[index]; if (!targetSymbol) return; if (!commitIndicatorSlots(state.indicatorInstances.map((collection, position) => (position === 0 ? state.indicatorInstances[slot] : position === slot ? state.indicatorInstances[0] : collection)))) return; const previousSymbol = state.symbol, previousTimeframe = state.timeframe, previousView = { start: state.viewStart, end: state.viewEnd }, previousChartType = state.chartType, previousPriceState = priceStateForSlot(0), previousDrawings = state.drawings, targetTimeframe = state.chartsLinked ? state.timeframe : (state.secondaryTimeframes[index] || "1D"), targetView = { ...miniView(slot) }, targetChartType = chartTypeForSlot(slot), targetPriceState = priceStateForSlot(slot), targetDrawings = state.secondaryDrawings[index];
  state.secondarySymbols[index] = previousSymbol; state.secondaryTimeframes[index] = previousTimeframe; state.symbol = targetSymbol; state.timeframe = targetTimeframe; state.data = dataForSymbol(state.symbol, state.timeframe); state.selectedDrawingId = null;
  state.chartType = targetChartType; state.secondaryChartTypes[index] = previousChartType; setPriceStateForSlot(0, targetPriceState.scale, targetPriceState.offset); setPriceStateForSlot(slot, previousPriceState.scale, previousPriceState.offset, true);
  [state.subPaneWeights[0], state.subPaneWeights[slot]] = [state.subPaneWeights[slot], state.subPaneWeights[0]]; persistSubPaneWeights();
  state.drawings = targetDrawings; state.secondaryDrawings[index] = previousDrawings; [state.drawingHistories[0], state.drawingHistories[slot]] = [state.drawingHistories[slot], state.drawingHistories[0]]; persistDrawings(0); persistDrawings(slot);
  if (state.chartsLinked) { const sharedScale = targetPriceState.scale, sharedOffset = targetPriceState.offset; resetViewState(); setPriceStateForSlot(0, sharedScale, sharedOffset); } else { const mainView = clampView(targetView.start, targetView.end); state.viewStart = mainView.start; state.viewEnd = mainView.end; state.secondaryViews[index] = clampMiniView(previousView.start, previousView.end); persistSecondaryViews(); updateViewportStatus(); }
  writeWorkspaceKey("northstar.symbol", state.symbol); writeWorkspaceKey("northstar.timeframe", state.timeframe); writeWorkspaceKey("northstar.chartType", state.chartType); writeWorkspaceKey("northstar.secondaryChartTypes", JSON.stringify(state.secondaryChartTypes)); writeWorkspaceKey("northstar.secondarySymbols", JSON.stringify(state.secondarySymbols)); writeWorkspaceKey("northstar.secondaryTimeframes", JSON.stringify(state.secondaryTimeframes));
  state.activeChartSlot = 0; writeWorkspaceKey("northstar.activeChartSlot", "0"); updateHeader(); updateHistoryButtons(); renderWatchlist(); renderIndicatorStack(); renderDrawingEditToolbar(); renderObjectTree(); redraw(); loadMarketDataForSlot(0, false); loadMarketDataForSlot(slot, false); toast(`${targetSymbol} 已切换到主图`);
}
function setMiniView(slot, start, end, persist = false) { const symbol = state.secondarySymbols[slot - 1], timeframe = state.chartsLinked ? state.timeframe : state.secondaryTimeframes[slot - 1], total = dataForSymbol(symbol, timeframe).length, next = clampMiniView(start, end, total); state.secondaryViews[slot - 1] = next; if (persist) persistSecondaryViews(); updateViewportStatus(); drawMiniCharts(); }
function zoomMiniChart(entry, event) {
  if (!entry.metrics) return; event.preventDefault(); setActiveChartSlot(entry.slot); const view = miniView(entry.slot), width = view.end - view.start, direction = event.deltaY < 0 ? -1 : 1, amount = Math.max(3, Math.round(width * .12)), nextWidth = Math.max(12, Math.min(entry.metrics.data.length, width + direction * amount)); const rect = entry.canvas.getBoundingClientRect(), ratio = Math.max(0, Math.min(1, (event.clientX - rect.left - entry.metrics.pad.left) / entry.metrics.plotWidth)), anchor = view.start + width * ratio, nextStart = Math.round(anchor - nextWidth * ratio);
  if (state.chartsLinked) setView(nextStart, nextStart + nextWidth); else setMiniView(entry.slot, nextStart, nextStart + nextWidth, true);
}
function moveMiniCrosshair(entry, event) { if (!entry.metrics || entry.interaction) return; const rect = entry.canvas.getBoundingClientRect(), x = event.clientX - rect.left; entry.canvas.classList.toggle("price-axis", x >= entry.metrics.width - entry.metrics.pad.right); const localIndex = Math.max(0, Math.min(entry.metrics.viewWidth - 1, Math.floor((x - entry.metrics.pad.left) / entry.metrics.slot))); state.linkedHoverIndex = entry.metrics.start + localIndex; if (state.chartsLinked) redraw(); }
function miniEventToDrawingPoint(entry, event, snap = state.magnet) {
  const metrics = entry.metrics, rect = entry.canvas.getBoundingClientRect(), x = Math.max(metrics.pad.left, Math.min(metrics.pad.left + metrics.plotWidth, event.clientX - rect.left)), y = Math.max(metrics.pad.top, Math.min(metrics.pad.top + metrics.plotHeight, event.clientY - rect.top)), localIndex = Math.max(0, Math.min(metrics.viewWidth - 1, Math.round((x - metrics.pad.left - metrics.slot / 2) / metrics.slot))), index = metrics.visibleStart + localIndex, bar = metrics.data[index]; let price = metrics.yMax - (y - metrics.pad.top) / metrics.plotHeight * (metrics.yMax - metrics.yMin); if (snap && bar) price = [bar.open, bar.high, bar.low, bar.close].reduce((best, value) => Math.abs(value - price) < Math.abs(best - price) ? value : best); return { time: (bar?.time || timeAtIndexInSeries(index, metrics.data, metrics.timeframe)).getTime(), price };
}
function hitTestMiniDrawing(entry, x, y) {
  if (!entry.metrics || state.drawingsHidden) return null; const point = { x, y }, symbol = state.secondarySymbols[entry.slot - 1], timeframe = state.chartsLinked ? state.timeframe : state.secondaryTimeframes[entry.slot - 1], drawings = state.secondaryDrawings[entry.slot - 1].filter((drawing) => (!drawing.symbol || drawing.symbol === symbol) && (!drawing.timeframe || drawing.timeframe === timeframe));
  for (let i = drawings.length - 1; i >= 0; i--) { const drawing = drawings[i]; if (drawing.hidden) continue; const geometry = drawingScreenGeometry(drawing, entry.metrics); if (drawing.points?.length) { for (let pointIndex = 0; pointIndex < drawing.points.length; pointIndex++) { const handle = drawingPointToScreen(drawing.points[pointIndex], entry.metrics); if (Math.hypot(x - handle.x, y - handle.y) <= 9) return { drawing, part: `point:${pointIndex}` }; } } if (Math.hypot(x - geometry.handle1.x, y - geometry.handle1.y) <= 9) return { drawing, part: "p1" }; if (Math.hypot(x - geometry.handle2.x, y - geometry.handle2.y) <= 9) return { drawing, part: "p2" }; if (drawingSegments(drawing, entry.metrics).some(([a, b]) => distanceToSegment(point, a, b) <= 7)) return { drawing, part: "body" }; }
  return null;
}
function handleMiniDrawingClick(entry, event) {
  if (state.tool === "cursor" || state.drawingsLocked || !entry.metrics) return; const point = miniEventToDrawingPoint(entry, event), requiredPoints = multiPointRequirements[state.tool], store = state.secondaryDrawings[entry.slot - 1];
  if (requiredPoints) { state.pendingPoints.push(point); drawMiniCharts(); if (state.pendingPoints.length < requiredPoints) { toast(`${findDrawingTool(state.tool)?.name || "形态"}：已选 ${state.pendingPoints.length}/${requiredPoints} 个点`); return; } const before = drawingSnapshot(entry.slot), points = state.pendingPoints.map((item) => ({ ...item })), drawing = { id: `drawing-${state.nextDrawingId++}`, symbol: activeChartSymbol(), timeframe: activeChartTimeframe(), type: state.tool, p1: points[0], p2: points.at(-1), points, color: "#8aa3ff", width: 1.5, locked: false, hidden: false }; store.push(drawing); state.pendingPoints = []; state.selectedDrawingId = drawing.id; commitDrawingChange(before, entry.slot); renderDrawingEditToolbar(); drawMiniCharts(); if (!state.keepDrawing) selectDrawingTool("cursor"); return; }
  if (!state.pendingPoint) { state.pendingPoint = point; toast("选择终点"); return; }
  if (["horizontal", "horizontal-ray", "anchored-vwap", "volume-profile"].includes(state.tool)) point.price = state.pendingPoint.price; if (state.tool === "vertical") point.time = state.pendingPoint.time;
  const before = drawingSnapshot(entry.slot), drawing = { id: `drawing-${state.nextDrawingId++}`, symbol: activeChartSymbol(), timeframe: activeChartTimeframe(), type: state.tool, p1: state.pendingPoint, p2: point, color: "#8aa3ff", width: 1.5, locked: false, hidden: false }; store.push(drawing); state.pendingPoint = null; state.selectedDrawingId = drawing.id; commitDrawingChange(before, entry.slot); renderDrawingEditToolbar(); drawMiniCharts(); if (!state.keepDrawing) selectDrawingTool("cursor");
}

function renderWatchlist() {
  const selectedSymbol = activeChartSymbol(), items = state.watchlist.entries.map((entry) => symbolDefinition(entry.code)), now = Date.now(), status = $("#watchlistStatus"), editing = state.watchlistEditing; $("#watchlistCount").textContent = `${items.length} 个品种`;
  if (status) { const updated = state.watchlistUpdatedAt ? new Date(state.watchlistUpdatedAt).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "", problem = state.watchlistSaveError || state.watchlistError; status.textContent = state.watchlistSaveError ? "自选列表保存失败" : state.watchlistError ? "报价刷新暂缓" : !items.length ? "无报价请求" : updated ? `30秒刷新 · ${updated}` : "正在刷新报价…"; status.classList.toggle("negative", Boolean(problem)); status.title = problem || "自选列表使用批量延迟报价"; }
  const toggle = $("#editWatchlist"); if (toggle) { toggle.setAttribute("aria-pressed", String(editing)); toggle.classList.toggle("active", editing); }
  $(".watchlist-columns")?.classList.toggle("editing", editing);
  const focused = document.activeElement?.closest?.("#watchlist [data-watchlist-action]"), focusKey = focused ? [focused.dataset.symbol, focused.dataset.watchlistAction] : null;
  $("#watchlist").innerHTML = items.length ? items.map((item, index) => { const flash = watchlistFlashes.get(item.code); if (flash && flash.until <= now) watchlistFlashes.delete(item.code); const flashClass = flash?.until > now ? `quote-${flash.direction}` : ""; return watchlistRowHtml(item, { index, count: items.length, active: item.code === selectedSymbol, editing, flashClass, formatPrice }); }).join("")
    : '<div class="object-empty watchlist-empty">自选列表为空，点击 ＋ 添加品种</div>';
  if (focusKey && editing) focusWatchlistControl(...focusKey);
  renderSymbolDetail();
}
// Save-first: in-memory membership changes only after northstar.watchlist.v1 was written successfully.
function mutateWatchlist(change, successMessage) {
  let next;
  try { next = change(state.watchlist); } catch (error) { toast(error.message); return false; }
  const result = saveWatchlist(localStorage, next);
  if (result.warnings.length) console.warn("Northstar watchlist storage:", result.warnings);
  if (!result.ok) { state.watchlistSaveError = result.error.message; renderWatchlist(); toast(`自选列表未改动：${result.error.message}`); return false; }
  state.watchlist = result.watchlist; state.watchlistSaveError = null; renderWatchlist(); if (successMessage) toast(successMessage); return true;
}
function addSymbolToWatchlist(code) {
  let entry;
  try { entry = watchlistEntryFromSymbol(symbolDefinition(code)); } catch (error) { toast(`无法添加 ${code}：${error.message}`); return false; }
  if (!mutateWatchlist((current) => addWatchlistEntry(current, entry), `${entry.code} 已添加到自选列表`)) return false;
  registerWatchlistSymbol(entry); refreshWatchlistQuotes({ queue: true }); return true;
}
function removeSymbolFromWatchlist(code) {
  if (!mutateWatchlist((current) => removeWatchlistEntry(current, code), `${code} 已从自选列表移除`)) return false;
  watchlistFlashes.delete(code); return true;
}
function moveWatchlistSymbol(code, offset) {
  const index = state.watchlist.entries.findIndex((entry) => entry.code === code); if (index < 0) return false;
  return mutateWatchlist((current) => moveWatchlistEntry(current, code, index + offset));
}
// Re-renders replace the row buttons, so restore keyboard focus to the same control (or its row neighbour).
function focusWatchlistControl(code, action) {
  const controls = $$(`#watchlist [data-watchlist-action]`).filter((button) => button.dataset.symbol === code), preferred = controls.find((button) => button.dataset.watchlistAction === action && !button.disabled) || controls.find((button) => !button.disabled);
  (preferred || $("#editWatchlist"))?.focus();
}
function handleWatchlistClick(event) {
  const action = event.target.closest("[data-watchlist-action]");
  if (action) {
    const { symbol: code, watchlistAction: kind } = action.dataset, index = state.watchlist.entries.findIndex((entry) => entry.code === code);
    if (kind === "remove") { if (removeSymbolFromWatchlist(code)) { const neighbour = state.watchlist.entries[Math.min(index, state.watchlist.entries.length - 1)]; neighbour ? focusWatchlistControl(neighbour.code, "remove") : $("#editWatchlist")?.focus(); } return; }
    if (moveWatchlistSymbol(code, kind === "up" ? -1 : 1)) focusWatchlistControl(code, kind);
    return;
  }
  const row = event.target.closest("button.watchlist-row"); if (row) selectSymbol(row.dataset.symbol);
}
function setWatchlistEditing(editing) { state.watchlistEditing = editing; renderWatchlist(); }

function renderSymbolDetail() {
  const symbol = activeChartSymbol(), timeframe = activeChartTimeframe(), item = symbolDefinition(symbol), data = state.activeChartSlot === 0 ? state.data : dataForSymbol(symbol, timeframe), last = data.at(-1);
  $("#detailCode").textContent = `${item.code} · ${timeframe}`; $("#detailExchange").textContent = item.exchange;
  if (!last) { $("#symbolDetail").innerHTML = ""; return; }
  const dayRange = last.high - last.low;
  $("#symbolDetail").innerHTML = `<article class="wide"><small>${item.name}</small><strong>${formatPrice(item.price)} <span class="${item.change >= 0 ? "positive" : "negative"}">${item.change >= 0 ? "+" : ""}${item.change.toFixed(2)}%</span></strong></article>
    <article><small>开盘</small><strong>${formatPrice(last.open)}</strong></article><article><small>最高</small><strong>${formatPrice(last.high)}</strong></article>
    <article><small>最低</small><strong>${formatPrice(last.low)}</strong></article><article><small>区间</small><strong>${formatPrice(dayRange)}</strong></article>
    <article class="wide"><small>成交量</small><strong>${(last.volume / 1e6).toFixed(2)}M</strong></article>`;
}

function moveDrawingLayer(id, direction) {
  const slot = state.activeChartSlot, store = drawingStoreForSlot(slot), current = slot === 0 ? store.filter(drawingBelongsToCurrentChart) : store; const position = current.findIndex((item) => item.id === id); if (position < 0) return;
  let targetPosition = position;
  if (direction === "forward") targetPosition = Math.min(current.length - 1, position + 1);
  if (direction === "backward") targetPosition = Math.max(0, position - 1);
  if (direction === "front") targetPosition = current.length - 1;
  if (direction === "back") targetPosition = 0;
  if (targetPosition === position) { toast(direction === "forward" || direction === "front" ? "对象已在最上层" : "对象已在最下层"); return; }
  const before = drawingSnapshot(slot), target = current[targetPosition], fromIndex = store.findIndex((item) => item.id === id), [drawing] = store.splice(fromIndex, 1), insertAt = store.findIndex((item) => item.id === target.id) + (targetPosition > position ? 1 : 0); store.splice(Math.max(0, insertAt), 0, drawing);
  commitDrawingChange(before, slot); redraw(); toast(direction === "front" ? "已置于顶层" : direction === "back" ? "已置于底层" : direction === "forward" ? "已上移一层" : "已下移一层");
}

function cloneSelectedDrawingObject() {
  const source = selectedDrawing(); if (!source) return; const slot = state.activeChartSlot, store = drawingStoreForSlot(slot), before = drawingSnapshot(slot), metrics = slot === 0 ? chart._metrics : miniCharts[slot - 1]?.metrics, step = timeframeStepMs(activeChartTimeframe()), shift = metrics ? (metrics.yMax - metrics.yMin) * .025 : 1;
  const clone = structuredClone(source); clone.id = `drawing-${state.nextDrawingId++}`; clone.locked = false;
  if (clone.points?.length) { clone.points = clone.points.map((point) => ({ time: point.time + step, price: point.price + shift })); clone.p1 = clone.points[0]; clone.p2 = clone.points.at(-1); }
  else { clone.p1.time += step; clone.p2.time += step; clone.p1.price += shift; clone.p2.price += shift; }
  store.push(clone); state.selectedDrawingId = clone.id; commitDrawingChange(before, slot); renderDrawingEditToolbar(); redraw(); toast("已复制绘图对象");
}

function renderObjectTree() {
  const container = $("#objectTree"); if (!container) return; const currentDrawings = state.activeChartSlot === 0 ? state.drawings.filter(drawingBelongsToCurrentChart) : drawingStoreForSlot().filter((drawing) => (!drawing.symbol || drawing.symbol === activeChartSymbol()) && (!drawing.timeframe || drawing.timeframe === activeChartTimeframe())); const active = indicatorStateForSlot().instances;
  const indicatorRows = active.map((item) => { const visible = indicatorVisible(item.id), pane = indicatorPane(item.id), itemId = escapeHtml(item.id); return `<div class="object-row" data-object-indicator="${itemId}"><span class="object-symbol">⌁</span><span class="object-meta"><strong>${escapeHtml(item.name)}</strong><small>${indicatorParams(item.id)} · ${indicatorPaneLabel(item.id)}</small></span><span class="object-actions"><button data-object-indicator-pane="${itemId}" title="移动到${pane === "main" ? "副图" : "主图"}">${pane === "main" ? "↓" : "↑"}</button><button data-object-indicator-visible="${itemId}" title="${visible ? "隐藏" : "显示"}">${visible ? "◉" : "○"}</button><button data-object-indicator-duplicate="${itemId}" title="复制">⧉</button><button data-object-indicator-rename="${itemId}" title="重命名">✎</button><button data-object-indicator-settings="${itemId}" title="设置">⚙</button><button data-object-indicator-delete="${itemId}" title="删除">×</button></span></div>`; }).join("");
  const drawingRows = currentDrawings.slice().reverse().map((drawing) => { const definition = findDrawingTool(drawing.type); return `<div class="object-row ${drawing.id === state.selectedDrawingId ? "selected" : ""}" data-object-drawing="${drawing.id}"><span class="object-symbol">${definition?.glyph || "◇"}</span><span class="object-meta"><strong>${definition?.name || "绘图对象"}</strong><small>${drawing.locked ? "已锁定" : "可编辑"}${drawing.hidden ? " · 已隐藏" : ""}</small></span><span class="object-actions"><button data-object-drawing-backward="${drawing.id}" title="下移一层">↓</button><button data-object-drawing-forward="${drawing.id}" title="上移一层">↑</button><button data-object-drawing-visible="${drawing.id}" title="${drawing.hidden ? "显示" : "隐藏"}">${drawing.hidden ? "○" : "◉"}</button><button data-object-drawing-lock="${drawing.id}" title="${drawing.locked ? "解锁" : "锁定"}">${drawing.locked ? "▣" : "▢"}</button><button data-object-drawing-delete="${drawing.id}" title="删除">×</button></span></div>`; }).join("");
  container.innerHTML = `<div class="object-group-title">指标 <b>${active.length}</b></div>${indicatorRows || '<div class="object-empty">没有活动指标</div>'}<div class="object-group-title">绘图 <b>${currentDrawings.length}</b></div>${drawingRows || '<div class="object-empty">当前图表还没有绘图</div>'}`;
  $$('[data-object-indicator-visible]').forEach((button) => button.addEventListener("click", () => toggleIndicatorVisibility(button.dataset.objectIndicatorVisible)));
  $$('[data-object-indicator-pane]').forEach((button) => button.addEventListener("click", () => { const id = button.dataset.objectIndicatorPane; setIndicatorPane(id, indicatorPane(id) === "main" ? "sub" : "main"); }));
  $$('[data-object-indicator-settings]').forEach((button) => button.addEventListener("click", () => openIndicatorSettings(button.dataset.objectIndicatorSettings)));
  $$('[data-object-indicator-delete]').forEach((button) => button.addEventListener("click", () => removeIndicatorInstanceFromSlot(button.dataset.objectIndicatorDelete)));
  $$('[data-object-indicator-duplicate]').forEach((button) => button.addEventListener("click", () => duplicateIndicatorInstanceInSlot(button.dataset.objectIndicatorDuplicate)));
  $$('[data-object-indicator-rename]').forEach((button) => button.addEventListener("click", () => renameIndicatorInstanceInSlot(button.dataset.objectIndicatorRename)));
  $$('[data-object-drawing]').forEach((row) => row.addEventListener("click", (event) => { if (!event.target.closest("button")) setSelectedDrawing(row.dataset.objectDrawing); }));
  $$('[data-object-drawing-visible]').forEach((button) => button.addEventListener("click", () => { const slot = state.activeChartSlot, drawing = drawingStoreForSlot(slot).find((item) => item.id === button.dataset.objectDrawingVisible); if (!drawing) return; const before = drawingSnapshot(slot); drawing.hidden = !drawing.hidden; commitDrawingChange(before, slot); redraw(); }));
  $$('[data-object-drawing-backward]').forEach((button) => button.addEventListener("click", () => moveDrawingLayer(button.dataset.objectDrawingBackward, "backward")));
  $$('[data-object-drawing-forward]').forEach((button) => button.addEventListener("click", () => moveDrawingLayer(button.dataset.objectDrawingForward, "forward")));
  $$('[data-object-drawing-lock]').forEach((button) => button.addEventListener("click", () => { const slot = state.activeChartSlot, drawing = drawingStoreForSlot(slot).find((item) => item.id === button.dataset.objectDrawingLock); if (!drawing) return; const before = drawingSnapshot(slot); drawing.locked = !drawing.locked; commitDrawingChange(before, slot); renderDrawingEditToolbar(); redraw(); }));
  $$('[data-object-drawing-delete]').forEach((button) => button.addEventListener("click", () => { const id = button.dataset.objectDrawingDelete, slot = state.activeChartSlot, before = drawingSnapshot(slot); if (slot === 0) state.drawings = state.drawings.filter((item) => item.id !== id); else state.secondaryDrawings[slot - 1] = state.secondaryDrawings[slot - 1].filter((item) => item.id !== id); if (state.selectedDrawingId === id) state.selectedDrawingId = null; commitDrawingChange(before, slot); renderDrawingEditToolbar(); redraw(); }));
}

function renderIndicatorStack() {
  const active = state.indicatorInstances[0].instances;
  $("#indicatorCount").textContent = active.length;
  $("#indicatorStack").innerHTML = active.length ? active.map((item) => {
    const settings = indicatorSetting(item.id, 0); const visible = settings.visible !== false; const pane = indicatorPane(item.id, 0), itemId = escapeHtml(item.id);
    return `<div class="indicator-row ${visible ? "" : "hidden-indicator"}" style="--indicator-color:${escapeHtml(String(settings.color))}" data-indicator-row="${itemId}">
      <span class="indicator-drag" title="拖动排序">⠿</span><i class="indicator-swatch"></i><span class="indicator-name">${escapeHtml(item.name)}</span><span class="indicator-params">${indicatorParams(item.id, 0)} · ${indicatorPaneLabel(item.id, 0)}</span>
      <span class="indicator-actions">
        <button data-pane-toggle="${itemId}" title="移动到${pane === "main" ? "副图" : "主图"}">${pane === "main" ? "↓" : "↑"}</button>
        <button data-visibility="${itemId}" title="${visible ? "隐藏" : "显示"}">${visible ? "◉" : "⊘"}</button>
        <button data-duplicate="${itemId}" title="复制指标">⧉</button>
        <button data-rename="${itemId}" title="重命名">✎</button>
        ${definitionById(item.definitionId)?.custom ? `<button class="edit-script" data-edit-active-script="${escapeHtml(item.definitionId)}" title="编辑指标脚本">&lt;/&gt;</button>` : ""}
        <button data-settings="${itemId}" title="参数设置">⚙</button>
        <button class="remove-indicator" data-remove="${itemId}" title="删除指标">×</button>
      </span></div>`;
  }).join("") : `<div class="indicator-row muted">尚未添加指标</div>`;
  $$('[data-pane-toggle]').forEach((button) => button.addEventListener("click", () => { const id = button.dataset.paneToggle; setIndicatorPane(id, indicatorPane(id, 0) === "main" ? "sub" : "main", 0); }));
  $$('[data-visibility]').forEach((button) => button.addEventListener("click", () => toggleIndicatorVisibility(button.dataset.visibility, 0)));
  $$('[data-duplicate]').forEach((button) => button.addEventListener("click", () => duplicateIndicatorInstanceInSlot(button.dataset.duplicate, 0)));
  $$('[data-rename]').forEach((button) => button.addEventListener("click", () => renameIndicatorInstanceInSlot(button.dataset.rename, 0)));
  $$('[data-edit-active-script]').forEach((button) => button.addEventListener("click", () => openScriptEditor(button.dataset.editActiveScript)));
  $$('[data-settings]').forEach((button) => button.addEventListener("click", () => openIndicatorSettings(button.dataset.settings, 0)));
  $$('[data-remove]').forEach((button) => button.addEventListener("click", () => removeIndicatorInstanceFromSlot(button.dataset.remove, 0)));
  $$('[data-indicator-row]').forEach((row) => {
    const handle = row.querySelector(".indicator-drag");
    handle.addEventListener("pointerdown", (event) => { if (event.button !== 0) return; state.indicatorPointerDrag = { id: row.dataset.indicatorRow, changed: false }; row.classList.add("dragging"); row.setPointerCapture?.(event.pointerId); event.preventDefault(); });
    row.addEventListener("pointermove", (event) => {
      const drag = state.indicatorPointerDrag; if (!drag) return; const target = document.elementFromPoint(event.clientX, event.clientY)?.closest("[data-indicator-row]"); $$(".indicator-row").forEach((item) => item.classList.toggle("drag-target", item === target && item.dataset.indicatorRow !== drag.id)); if (!target || target.dataset.indicatorRow === drag.id) return;
      const current = drag.order ?? state.indicatorInstances[0].instances.map((item) => item.id), next = current.filter((id) => id !== drag.id), targetIndex = next.indexOf(target.dataset.indicatorRow); next.splice(targetIndex < 0 ? next.length : targetIndex, 0, drag.id);
      if (next.every((id, index) => id === current[index])) return;
      drag.order = next; drag.changed = true;
    });
    const finishIndicatorPointerDrag = (event) => { const drag = state.indicatorPointerDrag; if (!drag) return; state.indicatorPointerDrag = null; row.releasePointerCapture?.(event.pointerId); if (drag.changed) { const committed = commitIndicatorOrder(0, drag.order); renderIndicatorStack(); if (committed) { redraw(); toast("指标顺序已更新"); } } else $$(".indicator-row").forEach((item) => item.classList.remove("dragging", "drag-target")); };
    row.addEventListener("pointerup", finishIndicatorPointerDrag); row.addEventListener("pointercancel", finishIndicatorPointerDrag);
  });
  renderObjectTree();
}

function indicatorTemplateId() {
  return `tpl-${globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`;
}
function persistIndicatorTemplates(nextLibrary) {
  const result = saveInstanceTemplates(localStorage, nextLibrary);
  if (!result.ok) { toast(result.error?.message || "指标模板保存失败"); return false; }
  state.indicatorTemplates = result.library;
  state.indicatorTemplateStorage = { revision: result.revision, source: "canonical", warnings: result.warnings };
  if (result.warnings.length) console.warn("Northstar indicator template save:", result.warnings);
  renderIndicatorTemplates();
  return true;
}
function currentIndicatorSnapshot(slot = state.activeChartSlot) {
  return snapshotsFromCollection(state.indicatorInstances[slot]);
}
function renderIndicatorTemplates() {
  const templates = state.indicatorTemplates.templates, container = $("#indicatorTemplateList");
  $("#indicatorTemplateCount").textContent = `${templates.length} / 50`;
  if (!templates.length) { container.innerHTML = `<div class="template-empty">还没有模板。先在图表上配置指标和参数，再保存当前组合。</div>`; return; }
  container.innerHTML = templates.map((template) => {
    const names = template.indicators.map(({ name }) => name).join(" · ");
    return `<article class="template-row" data-template-row="${escapeHtml(template.id)}"><div class="template-summary"><strong>${escapeHtml(template.name)}</strong><small>${template.indicators.length} 个指标 · ${escapeHtml(names)}</small></div><div class="template-actions"><button type="button" class="template-apply" data-template-action="apply" data-template-id="${escapeHtml(template.id)}">应用</button><button type="button" data-template-action="replace" data-template-id="${escapeHtml(template.id)}">覆盖</button><button type="button" data-template-action="rename" data-template-id="${escapeHtml(template.id)}">重命名</button><button type="button" class="template-delete" data-template-action="delete" data-template-id="${escapeHtml(template.id)}">删除</button></div></article>`;
  }).join("");
}
function openIndicatorTemplateManager() {
  closeModals(); cancelIndicatorTemplateRename(); renderIndicatorTemplates(); openModal($("#indicatorTemplateModal"));
}
function cancelIndicatorTemplateRename() {
  state.indicatorTemplateEditingId = null; $("#indicatorTemplateName").value = "";
  $("#saveIndicatorTemplate").textContent = "保存当前指标"; $("#cancelIndicatorTemplateRename").hidden = true;
  $("#indicatorTemplateHint").textContent = "只保存所选图表的指标、参数、顺序和窗格，不包含标的与周期。";
}
function beginIndicatorTemplateRename(template) {
  state.indicatorTemplateEditingId = template.id; $("#indicatorTemplateName").value = template.name;
  $("#saveIndicatorTemplate").textContent = "保存名称"; $("#cancelIndicatorTemplateRename").hidden = false;
  $("#indicatorTemplateHint").textContent = `正在重命名“${template.name}”，不会修改模板内容。`;
  $("#indicatorTemplateName").focus(); $("#indicatorTemplateName").select();
}
function createIndicatorTemplateFromChart(event) {
  event.preventDefault();
  const name = $("#indicatorTemplateName").value.trim();
  try {
    if (state.indicatorTemplateEditingId) {
      const current = getInstanceTemplate(state.indicatorTemplates, state.indicatorTemplateEditingId); if (!current) { cancelIndicatorTemplateRename(); return; }
      const next = renameInstanceTemplate(state.indicatorTemplates, current.id, name, Date.now());
      if (persistIndicatorTemplates(next)) { cancelIndicatorTemplateRename(); toast(`模板已重命名为：${name}`); }
      return;
    }
    const template = captureInstanceTemplate({ id: indicatorTemplateId(), name, now: Date.now(), snapshots: currentIndicatorSnapshot() });
    if (!persistIndicatorTemplates(addInstanceTemplate(state.indicatorTemplates, template))) return;
    $("#indicatorTemplateName").value = ""; toast(`已保存指标模板：${template.name}`);
  } catch (error) { toast(error?.message || "当前指标无法保存为模板"); }
}
/** Applies a v1 (migrated) or v2 template to the active chart slot as fresh, detached instances; unavailable definitions are skipped with warnings. */
function applySavedIndicatorTemplate(id) {
  const template = getInstanceTemplate(state.indicatorTemplates, id); if (!template) return;
  try {
    const applied = applyTemplateToCollection(template, buildDefinitionCatalog(indicators), nextIndicatorInstanceId);
    if (applied.warnings.length) console.warn("Northstar indicator template skipped definitions:", applied.warnings);
    if (!applied.collection.instances.length) { toast("模板中的指标当前都不可用，图表未被修改"); return; }
    const slot = state.activeChartSlot; if (!commitIndicatorInstances(slot, applied.collection)) return;
    renderIndicatorStack(); renderIndicatorList(); renderObjectTree(); redraw(); if (slot === 0) scheduleAlertEvaluation(); closeModals();
    toast(applied.warnings.length ? `模板已应用，跳过 ${applied.warnings.length} 个当前不可用指标：${[...new Set(applied.warnings.map((item) => item.definitionId))].join("、")}` : `已应用指标模板：${template.name}`);
  } catch (error) { toast(error?.message || "指标模板应用失败"); }
}
function handleIndicatorTemplateAction(event) {
  const button = event.target.closest("[data-template-action]"); if (!button) return;
  const { templateAction: action, templateId: id } = button.dataset, template = getInstanceTemplate(state.indicatorTemplates, id); if (!template) return;
  try {
    if (action === "apply") { applySavedIndicatorTemplate(id); return; }
    if (action === "replace") {
      if (!confirm(`用当前图表的指标覆盖“${template.name}”？`)) return;
      const next = replaceInstanceTemplateSnapshots(state.indicatorTemplates, id, currentIndicatorSnapshot(), Date.now());
      if (persistIndicatorTemplates(next)) toast(`已覆盖指标模板：${template.name}`);
      return;
    }
    if (action === "rename") {
      beginIndicatorTemplateRename(template);
      return;
    }
    if (action === "delete" && confirm(`删除指标模板“${template.name}”？`)) {
      if (persistIndicatorTemplates(removeInstanceTemplate(state.indicatorTemplates, id))) toast(`已删除指标模板：${template.name}`);
    }
  } catch (error) { toast(error?.message || "指标模板操作失败"); }
}

function renderIndicatorList(query = "") {
  const filtered = indicators.filter((item) => `${item.name}${item.shortName}${item.id}`.toLowerCase().includes(query.toLowerCase()));
  const store = indicatorStateForSlot(); $("#indicatorList").innerHTML = filtered.map((item) => { const count = store.instances.filter((instance) => instance.definitionId === item.id).length, defaultPane = item.defaults.pane || (item.overlay ? "main" : "sub"); return `<button class="indicator-item ${count ? "added" : ""}" data-indicator="${escapeHtml(item.id)}"><span class="indicator-icon">${item.custom ? "&lt;/&gt;" : escapeHtml(item.id)}</span><span><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.shortName)} ${describeIndicatorParams(item.id, item.defaults)} · ${defaultPane === "main" ? "主图" : "副图"}</small></span>${item.custom ? `<span class="edit-script" data-edit-script="${escapeHtml(item.id)}">编辑</span>` : ""}<span>${count ? `已添加 ${count} · ＋` : "＋"}</span></button>`; }).join("");
  $$("[data-indicator]").forEach((button) => button.addEventListener("click", () => { addIndicatorInstanceToSlot(button.dataset.indicator); renderIndicatorList($("#indicatorSearch").value); }));
  $$('[data-edit-script]').forEach((button) => button.addEventListener("click", (event) => { event.stopPropagation(); openScriptEditor(button.dataset.editScript); }));
}

const DEFAULT_CUSTOM_SCRIPT = `indicator("彩色均线告警", overlay=true)\n\nfastLength = input("快速周期", 9, min=1, max=100)\nslowLength = input("慢速周期", 21, min=2, max=300)\nshowSignals = input.bool("显示买卖信号", true)\nfastColor = input.color("快线颜色", "#2dd4bf")\nslowColor = input.color("慢线颜色", "#f59e0b")\n\nfast = ema(close, fastLength)\nslow = ema(close, slowLength)\nbuy = crossover(fast, slow)\nsell = crossunder(fast, slow)\n\nplot(fast, fastColor, 2, "line")\nplot(slow, slowColor, 2, "dashed")\nsignal(showSignals && buy, "买", "up", fastColor)\nsignal(showSignals && sell, "卖", "down", "#fb7185")\nalertcondition(showSignals && buy, "均线金叉", "快速均线上穿慢速均线")\nalertcondition(showSignals && sell, "均线死叉", "快速均线下穿慢速均线")`;
const SCRIPT_DRAFT_DELAY_MS = 600;
const scriptEditorSession = { draftTimer: null, draftTargetId: null, draftSource: "", previewVersionId: null, diffVersionId: null, diffCollapsed: false, errorLine: null, gutterLines: 0, gutterErrorLine: null };
function persistCustomIndicatorScripts(list = customIndicatorScripts) { return writeWorkspaceKey("northstar.customIndicatorScripts", JSON.stringify(list)); }
function showScriptDiagnostic(message, type = "") { const node = $("#scriptDiagnostics"); node.textContent = message; node.className = `script-diagnostics ${type}`.trim(); }
function formatScriptTime(ms) { return ms ? new Date(ms).toLocaleString("zh-CN", { hour12: false }) : "未知时间"; }
function savedScriptRecord(id = state.scriptTargetId) { return id ? customIndicatorScripts.find((item) => item.id === id) || null : null; }
function savedScriptSource(id = state.scriptTargetId) { const record = savedScriptRecord(id); return record ? record.source : DEFAULT_CUSTOM_SCRIPT; }
function persistScriptDraft(id, source) {
  if (!source.trim() || source.trim() === savedScriptSource(id).trim()) { clearDraft(localStorage, id); return; }
  if (!writeDraft(localStorage, id, source, { now: Date.now() })) showScriptDiagnostic("草稿自动保存失败：本地存储不可用或空间不足。", "error");
}
function updateScriptDraftControls() { $("#discardScriptDraft").hidden = !readDraft(localStorage, state.scriptTargetId); }
function cancelScriptDraft() { clearTimeout(scriptEditorSession.draftTimer); scriptEditorSession.draftTimer = null; }
function flushScriptDraft() { const session = scriptEditorSession; if (!session.draftTimer) return; cancelScriptDraft(); persistScriptDraft(session.draftTargetId, session.draftSource); updateScriptDraftControls(); }
function scheduleScriptDraft() { const session = scriptEditorSession; cancelScriptDraft(); session.draftTargetId = state.scriptTargetId; session.draftSource = $("#scriptSource").value; session.draftTimer = setTimeout(flushScriptDraft, SCRIPT_DRAFT_DELAY_MS); }
/** Line-number gutter beside the textarea (which stays the real input); rebuilt only when the line count or error marker changes. */
function renderScriptGutter() {
  const session = scriptEditorSession, textarea = $("#scriptSource"), gutter = $("#scriptGutter"), count = countSourceLines(textarea.value);
  if (count !== session.gutterLines || session.errorLine !== session.gutterErrorLine) {
    let html = ""; for (let line = 1; line <= count; line++) html += line === session.errorLine ? `<div class="error">${line}</div>` : `<div>${line}</div>`;
    gutter.innerHTML = html; session.gutterLines = count; session.gutterErrorLine = session.errorLine;
    $("#scriptEditor").style.setProperty("--script-gutter-digits", String(Math.max(2, String(count).length)));
  }
  gutter.scrollTop = textarea.scrollTop;
}
/** Replaces editor content programmatically (version preview, draft restore, import, example) and drops any stale error marker. */
function setScriptSource(source) {
  const textarea = $("#scriptSource"); textarea.value = source; textarea.scrollTop = 0; textarea.scrollLeft = 0;
  scriptEditorSession.errorLine = null; renderScriptGutter(); resetScriptAssist();
}
/**
 * Completion popup and call-parameter hint over the script textarea. The textarea stays the focused input;
 * the popup opens only while typing an identifier, then follows caret moves until it no longer applies.
 * Nothing here saves or runs the script: accepting a completion is reported as an ordinary input event.
 */
const SCRIPT_COMPLETION_KINDS = { statement: ["语", "语句"], input: ["入", "参数输入"], series: ["列", "内置序列"], function: ["ƒ", "函数"], style: ["样", "绘图样式"], boolean: ["布", "布尔值"], variable: ["变", "变量"], parameter: ["参", "命名参数"] };
const scriptAssist = { open: false, items: [], range: null, prefix: "", source: "", activeIndex: 0, composing: false, frame: 0, allowOpen: false, suppressOpen: false, skipKeyup: false, hintKey: "", dismissedHintKey: null };
function scheduleScriptAssist(allowOpen = false) {
  if (allowOpen) scriptAssist.allowOpen = true;
  if (!scriptAssist.frame) scriptAssist.frame = requestAnimationFrame(() => { scriptAssist.frame = 0; updateScriptAssist(); });
}
function flushScriptAssist() { if (!scriptAssist.frame) return; cancelAnimationFrame(scriptAssist.frame); scriptAssist.frame = 0; updateScriptAssist(); }
function isNoopScriptCompletion(source, range, item) { try { return applyCompletion(source, range, item).source === source; } catch { return true; } }
function updateScriptAssist() {
  const assist = scriptAssist, allowOpen = assist.allowOpen; assist.allowOpen = false;
  if (assist.composing) return;
  const textarea = $("#scriptSource"), source = textarea.value, caret = textarea.selectionStart;
  const active = document.activeElement === textarea && !$("#scriptEditorModal").hidden && caret === textarea.selectionEnd;
  const completion = active && (assist.open || allowOpen) ? getCompletions(source, caret) : null, items = completion?.items || [];
  if (items.length && !(items.length === 1 && isNoopScriptCompletion(source, completion.range, items[0]))) {
    const previous = assist.open ? assist.items[assist.activeIndex] : null, kept = previous ? items.findIndex((item) => item.label === previous.label && item.kind === previous.kind) : -1;
    Object.assign(assist, { open: true, items, range: completion.range, prefix: completion.prefix, source, activeIndex: Math.max(0, kept) });
  } else Object.assign(assist, { open: false, items: [], range: null });
  renderScriptCompletion();
  const help = active ? getSignatureHelp(source, caret) : null;
  assist.hintKey = help ? `${help.entry.label}:${help.argumentIndex}:${caret}:${source.length}` : "";
  renderScriptSignature(help && assist.hintKey !== assist.dismissedHintKey ? help : null);
  layoutScriptAssist();
}
function closeScriptCompletion() {
  Object.assign(scriptAssist, { open: false, items: [], range: null });
  renderScriptCompletion(); layoutScriptAssist();
}
/** Programmatic source replacement: drop popup state and any dismissed hint, then re-evaluate the hint. */
function resetScriptAssist() { scriptAssist.dismissedHintKey = null; closeScriptCompletion(); scheduleScriptAssist(); }
function hideScriptAssist() {
  cancelAnimationFrame(scriptAssist.frame); scriptAssist.frame = 0; scriptAssist.allowOpen = false;
  closeScriptCompletion(); renderScriptSignature(null); layoutScriptAssist();
}
function renderScriptCompletion() {
  const assist = scriptAssist, box = $("#scriptCompletion"), list = $("#scriptCompletionList"), textarea = $("#scriptSource"), status = $("#scriptAssistStatus");
  if (!assist.open) {
    if (!box.hidden) { box.hidden = true; list.innerHTML = ""; }
    textarea.removeAttribute("aria-activedescendant"); if (status.textContent) status.textContent = ""; return;
  }
  const needle = assist.prefix.toLowerCase();
  list.innerHTML = assist.items.map((item, index) => {
    const [tag, kindName] = SCRIPT_COMPLETION_KINDS[item.kind] || ["·", item.kind], at = item.label.toLowerCase().indexOf(needle);
    const label = at < 0 || !needle ? escapeHtml(item.label) : `${escapeHtml(item.label.slice(0, at))}<mark>${escapeHtml(item.label.slice(at, at + needle.length))}</mark>${escapeHtml(item.label.slice(at + needle.length))}`;
    return `<li role="option" id="scriptCompletionOption${index}" data-completion-index="${index}" data-kind="${escapeHtml(item.kind)}" aria-selected="false" aria-label="${escapeHtml(`${item.label}，${kindName}：${item.doc}`)}"><span class="script-completion-kind" aria-hidden="true">${tag}</span><span class="script-completion-label">${label}</span><span class="script-completion-detail">${escapeHtml(item.signature !== item.label ? item.signature : kindName)}</span></li>`;
  }).join("");
  box.hidden = false;
  const message = `${assist.items.length} 个补全建议，上下键选择，Enter 或 Tab 接受，Esc 关闭`;
  if (status.textContent !== message) status.textContent = message;
  renderScriptCompletionActive();
}
function renderScriptCompletionActive() {
  const assist = scriptAssist, list = $("#scriptCompletionList"), item = assist.items[assist.activeIndex];
  list.querySelectorAll("[role=option]").forEach((option, index) => { const selected = index === assist.activeIndex; option.classList.toggle("active", selected); option.setAttribute("aria-selected", String(selected)); });
  const option = $(`#scriptCompletionOption${assist.activeIndex}`);
  if (option) {
    $("#scriptSource").setAttribute("aria-activedescendant", option.id);
    // Scroll only the list; scrollIntoView could also move the modal or the page.
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop;
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight;
  }
  const [, kindName] = SCRIPT_COMPLETION_KINDS[item?.kind] || ["", ""];
  $("#scriptCompletionDoc").textContent = item ? `${kindName} · ${item.doc}` : "";
}
function renderScriptSignature(help) {
  const node = $("#scriptSignatureHint");
  if (!help) { if (!node.hidden) { node.hidden = true; node.innerHTML = ""; } return; }
  const { entry, activeParameter } = help, current = entry.parameters[activeParameter];
  const parameters = entry.parameters.map((item, index) => { const text = escapeHtml(item.optional && !item.named ? `${item.display}?` : item.display); return index === activeParameter ? `<b>${text}</b>` : text; }).join(", ");
  const detail = current ? `当前参数 ${current.name}：${current.doc}` : help.note;
  node.innerHTML = `<code>${escapeHtml(entry.label)}(${parameters}) — ${escapeHtml(entry.doc)}</code><span class="${current ? "" : "warn"}">${escapeHtml(detail)}</span>`;
  node.hidden = false;
}
/** Keeps the overlay at the editor's lower left, moving it to the top when it would cover the caret line. */
function layoutScriptAssist() {
  const box = $("#scriptAssist"), visible = !$("#scriptCompletion").hidden || !$("#scriptSignatureHint").hidden;
  box.hidden = !visible; if (!visible) return;
  const textarea = $("#scriptSource"), source = textarea.value, caret = textarea.selectionStart, style = getComputedStyle(textarea);
  const lineHeight = parseFloat(style.lineHeight) || 20, paddingTop = parseFloat(style.paddingTop) || 0;
  let line = 0; for (let index = source.indexOf("\n"); index !== -1 && index < caret; index = source.indexOf("\n", index + 1)) line++;
  const caretTop = paddingTop + line * lineHeight - textarea.scrollTop, boxHeight = box.offsetHeight;
  box.classList.toggle("top", caretTop + lineHeight > textarea.clientHeight - boxHeight - 22 && caretTop > boxHeight + 12);
}
function acceptScriptCompletion(index = scriptAssist.activeIndex) {
  const assist = scriptAssist, item = assist.items[index], textarea = $("#scriptSource");
  if (!assist.open || !item || !assist.range || textarea.value !== assist.source) { closeScriptCompletion(); return false; }
  let next;
  try { next = applyCompletion(textarea.value, assist.range, item); } catch (error) { console.warn("Northstar script completion failed:", error); closeScriptCompletion(); return false; }
  const { start, end, text } = next.replacement;
  textarea.setRangeText(text, start, end, "end");
  if (textarea.value !== next.source) textarea.value = next.source;
  textarea.setSelectionRange(next.selectionStart, next.selectionEnd);
  closeScriptCompletion();
  // Reuse the editor's input path (draft autosave, gutter, error-marker clearing) without reopening the popup.
  assist.suppressOpen = true;
  try { textarea.dispatchEvent(new Event("input", { bubbles: true })); } finally { assist.suppressOpen = false; }
  return true;
}
function handleScriptAssistKeydown(event) {
  const assist = scriptAssist;
  if (event.isComposing || event.keyCode === 229 || assist.composing) return;
  const plain = !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
  if (assist.open) flushScriptAssist();
  if (assist.open) {
    if ((event.key === "ArrowDown" || event.key === "ArrowUp") && plain) {
      event.preventDefault(); const count = assist.items.length;
      assist.activeIndex = (assist.activeIndex + (event.key === "ArrowDown" ? 1 : count - 1)) % count; renderScriptCompletionActive(); assist.skipKeyup = true; return;
    }
    if ((event.key === "Enter" || event.key === "Tab") && plain) {
      // An exact match that would not change the text lets Enter/Tab keep their normal meaning.
      if (isNoopScriptCompletion($("#scriptSource").value, assist.range, assist.items[assist.activeIndex])) { closeScriptCompletion(); return; }
      event.preventDefault(); acceptScriptCompletion(); assist.skipKeyup = true; return;
    }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeScriptCompletion(); assist.skipKeyup = true; }
    return;
  }
  if (event.key === "Escape" && !$("#scriptSignatureHint").hidden) {
    event.preventDefault(); event.stopPropagation(); assist.dismissedHintKey = assist.hintKey; renderScriptSignature(null); layoutScriptAssist(); assist.skipKeyup = true;
  }
}
function clearScriptErrorLine() { if (scriptEditorSession.errorLine === null) return; scriptEditorSession.errorLine = null; renderScriptGutter(); }
/** Marks, scrolls to and selects the line named by a compiler message; messages without a valid line only clear the old marker. */
function revealScriptDiagnostic(message, source) {
  const textarea = $("#scriptSource"), location = textarea.value === source ? locateDiagnostic(source, message) : null;
  scriptEditorSession.errorLine = location?.line ?? null; renderScriptGutter();
  if (!location) return;
  const lineHeight = parseFloat(getComputedStyle(textarea).lineHeight) || 20;
  $("#scriptEditor").scrollIntoView({ block: "nearest" });
  textarea.focus({ preventScroll: true }); textarea.setSelectionRange(location.start, location.end);
  textarea.scrollTop = Math.max(0, (location.line - 1) * lineHeight - textarea.clientHeight / 3); textarea.scrollLeft = 0;
  renderScriptGutter();
}
/** Saved versions newest first; legacy records without history expose their saved source as one entry. */
function scriptHistoryEntries(record = savedScriptRecord()) {
  if (!record) return [];
  const versions = listVersions(record);
  return versions.length ? versions : [{ id: "saved", source: record.source, title: record.title || "自定义指标", overlay: record.overlay !== false, color: record.color, createdAt: record.updatedAt || 0 }];
}
/** Number of stored version entries dropped as corrupt, or -1 when the versions field itself is not an array. */
function corruptScriptVersionCount(record = savedScriptRecord()) {
  if (!record || record.versions === undefined) return 0;
  return Array.isArray(record.versions) ? record.versions.length - listVersions(record).length : -1;
}
function renderScriptHistory() {
  const entries = scriptHistoryEntries(), previewId = scriptEditorSession.previewVersionId, diffId = scriptEditorSession.diffVersionId, corrupt = corruptScriptVersionCount();
  $("#scriptVersionCount").textContent = String(entries.length);
  const warning = corrupt ? `<div class="script-history-warning" role="status">${corrupt < 0 ? "版本历史数据损坏，仅显示当前保存版本。" : `已忽略 ${corrupt} 个损坏的版本记录。`}</div>` : "";
  $("#scriptHistoryList").innerHTML = warning + (entries.length ? entries.map((entry, index) => { const current = index === 0, previewing = entry.id === previewId, diffing = entry.id === diffId; return `<div class="script-version-row ${previewing ? "previewing" : ""} ${diffing ? "diffing" : ""}"><div><strong>${escapeHtml(entry.title || "自定义指标")}${current ? "<em>当前</em>" : ""}</strong><small>${escapeHtml(entry.id)} · ${formatScriptTime(entry.createdAt)}${entry.label ? ` · ${escapeHtml(entry.label)}` : ""}</small></div><span class="script-version-actions">${current ? "" : `<button type="button" data-diff-script-version="${escapeHtml(entry.id)}" aria-pressed="${diffing}" aria-controls="scriptDiffPanel" title="与当前保存版本对比（不改变编辑器和图表）">对比</button>`}<button type="button" data-load-script-version="${escapeHtml(entry.id)}" ${previewing ? "disabled" : ""}>${previewing ? "预览中" : current ? "载入" : "预览"}</button></span></div>`; }).join("") : `<div class="script-history-empty">新脚本保存后开始记录版本。源码、标题、主图/副图或颜色变化时，每次保存生成一个版本，最多保留 ${MAX_SCRIPT_VERSIONS} 个。</div>`);
  renderScriptDiff();
}
const SCRIPT_DIFF_SIGNS = { add: "+", remove: "−", same: " " };
/** Read-only diff of a saved version against the current saved source; never touches the editor or the running chart. */
function renderScriptDiff() {
  const panel = $("#scriptDiffPanel"), versionId = scriptEditorSession.diffVersionId;
  if (!versionId) { panel.hidden = true; panel.innerHTML = ""; return; }
  const record = savedScriptRecord(), entries = scriptHistoryEntries(record), current = entries[0], target = entries.find((entry) => entry.id === versionId);
  const closeButton = `<button type="button" data-script-diff-close aria-label="关闭差异">×</button>`;
  const fail = (message) => { panel.hidden = false; panel.innerHTML = `<div class="script-diff-head"><strong>版本差异</strong>${closeButton}</div><div class="script-diff-error" role="alert">${escapeHtml(message)}编辑器内容和图表上运行的指标均未改变。</div>`; };
  if (!record || !current || !target) { fail(`找不到版本 ${versionId}：可能已超出保留数量被清理或数据损坏。`); return; }
  let diff;
  try { diff = diffScriptSources(target.source, record.source); } catch (error) { console.warn("Northstar script diff failed:", error); fail(`版本 ${versionId} 的源码数据损坏，无法生成差异。`); return; }
  const collapsed = scriptEditorSession.diffCollapsed;
  const rows = diff.identical ? `<div class="diff-row skip">源码与当前保存版本相同（标题、主图/副图或颜色可能不同）。</div>` : diff.rows.map((row) => row.type === "skip"
    ? `<div class="diff-row skip">⋯ ${row.count} 行未变化</div>`
    : `<div class="diff-row ${row.type}"><span class="diff-ln">${row.oldLine ?? ""}</span><span class="diff-ln">${row.newLine ?? ""}</span><span class="diff-sign">${SCRIPT_DIFF_SIGNS[row.type]}</span><code>${escapeHtml(row.text)}${row.clipped ? "<i>…（过长已截断）</i>" : ""}</code></div>`).join("");
  const caps = [diff.approximate ? "改动区域过大，已按整段删除/新增显示" : "", diff.truncated ? `仅显示前 ${diff.rows.length} 行（已截断）` : ""].filter(Boolean).join(" · ");
  panel.hidden = false;
  panel.innerHTML = `<div class="script-diff-head"><strong>${escapeHtml(target.id)} → 当前 ${escapeHtml(current.id)}</strong><span class="diff-add-count">+${diff.added}</span><span class="diff-remove-count">−${diff.removed}</span><button type="button" data-script-diff-toggle aria-expanded="${!collapsed}" aria-controls="scriptDiffBody">${collapsed ? "展开" : "收起"}</button>${closeButton}</div>`
    + `<div class="script-diff-note">仅对比已保存版本，不含编辑器中未保存的修改；对比不会改变编辑器或图表上运行的指标。${caps ? `<b>${caps}</b>` : ""}</div>`
    + `<div class="script-diff-body" id="scriptDiffBody" tabindex="0" role="region" aria-label="${escapeHtml(target.id)} 与当前版本的源码差异" ${collapsed ? "hidden" : ""}>${rows}</div>`;
}
function selectScriptDiff(versionId) {
  const session = scriptEditorSession;
  session.diffVersionId = session.diffVersionId === versionId ? null : versionId; session.diffCollapsed = false; renderScriptHistory();
  $(`[data-diff-script-version="${CSS.escape(versionId)}"]`)?.focus();
}
function setScriptHistoryOpen(open) { $("#scriptHistoryPanel").hidden = !open; $("#scriptWorkbench").classList.toggle("history-open", open); $("#toggleScriptHistory").setAttribute("aria-expanded", String(open)); }
function loadScriptVersion(versionId) {
  const entries = scriptHistoryEntries(), index = entries.findIndex((entry) => entry.id === versionId), entry = entries[index];
  if (!entry) { showScriptDiagnostic("找不到该版本，可能已超出保留数量被清理。", "error"); return; }
  flushScriptDraft(); setScriptSource(entry.source); scriptEditorSession.previewVersionId = entry.id;
  if (index > 0) { scriptEditorSession.diffVersionId = entry.id; scriptEditorSession.diffCollapsed = false; }
  renderScriptHistory();
  const draftNote = readDraft(localStorage, state.scriptTargetId) ? "未保存的草稿仍保留，可点击“丢弃草稿”清除或重新打开编辑器恢复。" : "";
  if (index === 0) showScriptDiagnostic(`已载入当前保存版本 ${entry.id}（${formatScriptTime(entry.createdAt)}）。${draftNote}`, "notice");
  else showScriptDiagnostic(`已载入 ${formatScriptTime(entry.createdAt)} 的旧版本 ${entry.id} 作为预览：图表上运行的指标未改变，点击“保存并添加到图表”后才会成为当前版本。${draftNote}`, "notice");
}
function discardScriptDraft() {
  cancelScriptDraft(); clearDraft(localStorage, state.scriptTargetId); const record = savedScriptRecord();
  setScriptSource(savedScriptSource()); scriptEditorSession.previewVersionId = null; renderScriptHistory(); updateScriptDraftControls();
  showScriptDiagnostic(record ? "草稿已丢弃，编辑器已恢复为当前保存版本。" : "草稿已丢弃，编辑器已恢复为默认示例。");
}
function openScriptEditor(id = null) {
  flushScriptDraft();
  const definition = id ? indicators.find((item) => item.id === id && item.custom) : null; state.scriptTargetId = definition?.id || null;
  const record = savedScriptRecord(), draft = readDraft(localStorage, state.scriptTargetId), restore = shouldRestoreDraft(draft, { savedSource: savedScriptSource(), savedUpdatedAt: record?.updatedAt || 0 });
  if (!restore) clearDraft(localStorage, state.scriptTargetId);
  $("#scriptEditorTitle").textContent = definition ? `编辑 · ${definition.name}` : "新建指标脚本"; setScriptSource(restore ? draft.source : (record?.source || definition?.source || DEFAULT_CUSTOM_SCRIPT));
  $("#deleteScript").hidden = !definition; $("#scriptVersionLabel").value = ""; scriptEditorSession.previewVersionId = null; scriptEditorSession.diffVersionId = null; renderScriptHistory(); updateScriptDraftControls();
  if (restore) showScriptDiagnostic(`已恢复 ${formatScriptTime(draft.savedAt)} 自动保存的草稿（尚未保存，图表仍运行已保存版本）。`, "notice");
  else showScriptDiagnostic("脚本只在本机运行，不会上传。");
  closeModals(); openModal($("#scriptEditorModal"));
}
function validateScriptEditor() {
  const source = $("#scriptSource").value;
  try { const result = cachedCompileCustomScript(source, state.data); clearScriptErrorLine(); showScriptDiagnostic(`检查通过：${result.meta.title} · ${result.meta.overlay ? "主图" : "副图"} · ${result.meta.inputs.length} 个参数 · ${result.plots.length} 条绘图 · ${result.signals.length} 组信号 · ${result.alerts.length} 条告警`, "success"); return result; }
  catch (error) { showScriptDiagnostic(error.message, "error"); revealScriptDiagnostic(error.message, source); return null; }
}
function saveScriptEditor() {
  const compiled = validateScriptEditor(); if (!compiled) return; const source = $("#scriptSource").value.trim(); let definition = state.scriptTargetId ? indicators.find((item) => item.id === state.scriptTargetId) : null;
  const now = Date.now(), draftId = state.scriptTargetId, label = $("#scriptVersionLabel").value;
  const previewId = scriptEditorSession.previewVersionId && scriptEditorSession.previewVersionId !== scriptHistoryEntries()[0]?.id ? scriptEditorSession.previewVersionId : null;
  const fields = { title: compiled.meta.title, overlay: compiled.meta.overlay, source, color: compiled.plots[0].color };
  const id = definition?.id || `CUSTOM_${now.toString(36).toUpperCase()}`, savedIndex = customIndicatorScripts.findIndex((item) => item.id === id);
  const commit = savedIndex >= 0 ? commitScriptSave(customIndicatorScripts[savedIndex], fields, { now, label }) : { record: createScriptRecord({ id, ...fields }, { now, label }), created: true };
  if (savedIndex < 0) commit.version = commit.record.versions[0];
  const nextScripts = customIndicatorScripts.slice(); if (savedIndex >= 0) nextScripts[savedIndex] = commit.record; else nextScripts.push(commit.record);
  // Persist before touching in-memory state so a storage failure leaves the running indicator and history untouched.
  if (!persistCustomIndicatorScripts(nextScripts)) { cancelScriptDraft(); persistScriptDraft(draftId, $("#scriptSource").value); updateScriptDraftControls(); showScriptDiagnostic("保存失败：本地存储不可用或空间不足。图表仍运行原版本，编辑器内容未丢失。", "error"); return; }
  customIndicatorScripts.splice(0, customIndicatorScripts.length, ...nextScripts);
  cancelScriptDraft(); clearDraft(localStorage, draftId); scriptEditorSession.previewVersionId = null;
  if (definition) {
    definition.name = compiled.meta.title; definition.shortName = compiled.meta.title; definition.overlay = compiled.meta.overlay; definition.source = source;
  } else {
    const defaults = { visible: true, pane: compiled.meta.overlay ? "main" : "sub", color: compiled.plots[0].color, width: compiled.plots[0].width, ...Object.fromEntries(compiled.meta.inputs.map((input) => [`input_${input.key}`, input.defaultValue])) };
    definition = { id, name: compiled.meta.title, shortName: compiled.meta.title, overlay: compiled.meta.overlay, custom: true, source, defaults }; indicators.push(definition);
    state.scriptTargetId = id;
  }
  const versionNote = commit.created ? `新版本 ${commit.version.id}${previewId ? `（由 ${previewId} 恢复）` : ""}` : "内容未变化，未新增版本";
  showScriptDiagnostic(`保存成功：${compiled.meta.title} · ${versionNote}`, "success");
  definition.defaults = { ...definition.defaults, ...Object.fromEntries(compiled.meta.inputs.map((input) => [`input_${input.key}`, input.defaultValue])) };
  // Every existing copy of the script (in every slot) gains newly declared inputs; copies keep their own values. One transaction for all slots.
  let candidate;
  try {
    candidate = state.indicatorInstances.map((collection) => {
      const missing = collection.instances.filter((instance) => instance.definitionId === definition.id).map((instance) => [instance.id, Object.fromEntries(compiled.meta.inputs.map((input) => [`input_${input.key}`, input.defaultValue]).filter(([key]) => !(key in instance.settings)))]).filter(([, patch]) => Object.keys(patch).length);
      return missing.length ? patchCollection(collection, missing) : collection;
    });
    const activeSlot = state.activeChartSlot;
    if (!candidate[activeSlot].instances.some((instance) => instance.definitionId === definition.id)) candidate[activeSlot] = appendDefinitionInstance(candidate[activeSlot], definition, nextIndicatorInstanceId());
  } catch (error) { showScriptDiagnostic(`脚本已保存，但图表指标未更新：${error?.message || error}`, "error"); return; }
  if (!commitIndicatorSlots(candidate)) { showScriptDiagnostic("脚本已保存，但图表指标未能保存到本地存储，图表保持不变。", "error"); return; }
  renderIndicatorStack(); renderObjectTree(); redraw(); scheduleAlertEvaluation(); closeModals(); toast(`${compiled.meta.title} 已保存并添加到图表 · ${versionNote}`);
}function deleteScriptEditor() {
  const id = state.scriptTargetId, definition = indicators.find((item) => item.id === id && item.custom); if (!definition || !window.confirm(`删除自定义指标“${definition.name}”？`)) return;
  const nextScripts = customIndicatorScripts.filter((item) => item.id !== id), previousInstances = state.indicatorInstances;
  let candidate; try { candidate = previousInstances.map((collection) => createIndicatorInstanceCollection(collection.instances.filter((instance) => instance.definitionId !== id))); } catch (error) { showScriptDiagnostic(`删除失败：${error?.message || error}`, "error"); return; }
  if (!commitIndicatorSlots(candidate)) { showScriptDiagnostic("删除失败：本地存储不可用或空间不足，脚本和图表均未改变。", "error"); return; }
  if (!persistCustomIndicatorScripts(nextScripts)) { commitIndicatorSlots(previousInstances); showScriptDiagnostic("删除失败：本地存储不可用或空间不足，脚本和图表均未改变。", "error"); return; }
  customIndicatorScripts.splice(0, customIndicatorScripts.length, ...nextScripts); const definitionIndex = indicators.findIndex((item) => item.id === id); if (definitionIndex >= 0) indicators.splice(definitionIndex, 1);
  cancelScriptDraft(); clearDraft(localStorage, id);
  state.scriptTargetId = null; renderIndicatorStack(); renderIndicatorList(); renderObjectTree(); redraw(); scheduleAlertEvaluation(); closeModals(); toast("自定义指标脚本已删除");
}

function exportCurrentScript() {
  const source = $("#scriptSource").value.trim(); if (!source) { showScriptDiagnostic("没有可导出的脚本。", "error"); return; }
  const compiled = validateScriptEditor(); if (!compiled) return;
  // Metadata comes only from this compile result and the source; series values and chart state are never exported.
  let text;
  try { text = serializeScriptPackage(createScriptPackage({ source, compiled, exportedAt: Date.now() })); }
  catch (error) { showScriptDiagnostic(`导出失败：${error.message}`, "error"); return; }
  const filename = scriptPackageFilename(compiled.meta.title), blob = new Blob([text], { type: `${SCRIPT_PACKAGE_MIME};charset=utf-8` }), url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0); toast(`已导出脚本包 ${filename}`);
}
function scriptPackageSummary(pkg) {
  const { title, overlay, inputs, plots } = pkg.metadata;
  return `已导入 Northstar 脚本包：${title} · ${overlay ? "主图" : "副图"} · ${inputs.length} 个参数 · ${plots.length} 条绘图 · 导出于 ${formatScriptTime(Date.parse(pkg.exportedAt))}。仅源码已载入编辑器作为未保存草稿，尚未保存或添加到图表；包内元数据仅供参考，保存时以重新编译结果为准。`;
}
/** Loads an imported .nss.json package or legacy .nss/.txt source as an unsaved draft; never saves, executes or touches the running version. */
function importScriptFile(event) {
  const file = event.target.files?.[0]; event.target.value = ""; if (!file) return;
  if (file.size > SCRIPT_PACKAGE_LIMITS.maxDocumentBytes) { showScriptDiagnostic(`脚本文件不能超过 ${SCRIPT_PACKAGE_LIMITS.maxDocumentBytes / 1024} KB。`, "error"); return; }
  const reader = new FileReader(); reader.onload = () => {
    let parsed;
    // Parse before touching editor state so a rejected file leaves the editor and draft target unchanged.
    try { parsed = parseScriptPackage(String(reader.result ?? "")); }
    catch (error) { showScriptDiagnostic(`导入失败（编辑器和草稿均未改变）：${error.message}`, "error"); return; }
    flushScriptDraft(); state.scriptTargetId = null; scriptEditorSession.previewVersionId = null; scriptEditorSession.diffVersionId = null; $("#scriptEditorTitle").textContent = `导入 · ${file.name}`; $("#deleteScript").hidden = true; setScriptSource(parsed.source); scheduleScriptDraft(); renderScriptHistory(); updateScriptDraftControls();
    showScriptDiagnostic(parsed.legacy ? "已按旧版纯文本源码导入（不含元数据），已载入编辑器并进入草稿，保存前请先检查。" : scriptPackageSummary(parsed.package), "success");
  }; reader.onerror = () => showScriptDiagnostic("脚本文件读取失败。", "error"); reader.readAsText(file, "utf-8");
}

// Script alert manager: rules live in the persisted alert registry; alertcondition declarations are only an import source.
// Evaluation is limited to the main chart (slot 0): its bars are live-refreshed, mini charts are not.
function chartSeriesForSlot(slot) {
  return { symbol: slot === 0 ? state.symbol : state.secondarySymbols[slot - 1], timeframe: slot === 0 ? state.timeframe : (state.chartsLinked ? state.timeframe : state.secondaryTimeframes[slot - 1]) };
}
function mainAlertDataReady() { return state.data.length > 0 && state.dataSource !== "正在载入行情"; }
function persistScriptAlertRuntime() {
  const saved = saveAlertRuntime(localStorage, state.scriptAlertRuntime);
  if (!saved.ok) console.warn("Northstar script alert state persist:", saved.error?.message || "unknown error");
  return saved.ok;
}
/** Saves first and only then replaces in-memory state, so a storage failure never leaves an unsaved rule set running. */
function commitAlertRegistry(next) {
  const saved = saveAlertRegistry(localStorage, next);
  if (saved.warnings.length) console.warn("Northstar alert registry storage:", saved.warnings);
  if (!saved.ok) { console.warn("Northstar alert registry persist:", saved.error?.message || "unknown error"); return false; }
  state.alertRegistry = next; state.alertRegistryStorage = { revision: saved.revision, source: "canonical", warnings: [] };
  redraw(); // main-chart price-alert lines follow the active registry
  return true;
}
function alertRuleById(id) { return state.alertRegistry.alerts.find((item) => item.id === id) || null; }
/** Resolves a rule's sourceRef: instance id first (its own settings), then the legacy definition-id reference (the slot's first copy). */
function scriptAlertSource(alert) {
  const ref = parseScriptAlertSourceRef(alert.sourceRef), resolved = resolveScriptAlertInstance(state.indicatorInstances, ref);
  const definition = resolved && definitionById(resolved.instance.definitionId);
  if (!definition?.custom) return { ref, definition: null, settings: null, instance: null };
  return { ref, definition, settings: resolved.instance.settings, instance: resolved.instance };
}
/** Collects alertcondition declarations of every custom script instance assigned to `slot` (hidden ones too unless excluded), compiled on that slot's own bars and each instance's own settings. */
function scriptAlertCandidatesForSlot(slot, { includeHidden = true } = {}) {
  const store = indicatorStateForSlot(slot), { symbol, timeframe } = chartSeriesForSlot(slot), data = slot === 0 ? state.data : dataForSymbol(symbol, timeframe);
  const candidates = []; let scripts = 0, failed = 0;
  store.instances.forEach((instance) => {
    const definition = definitionById(instance.definitionId); if (!definition?.custom || (!includeHidden && !indicatorVisible(instance.id, slot))) return;
    scripts++;
    try {
      cachedCompileCustomScript(definition.source, data, instance.settings).alerts.forEach((declaration, declarationIndex) => candidates.push({
        // New rules always carry the instance id (migrated `legacy:` ids included); only pre-cutover definition-id refs use the resolver fallback.
        scriptId: scriptAlertSourceId(instance), slot, declarationIndex, symbol, timeframe,
        declaration: { title: declaration.title, message: declaration.message, frequency: declaration.frequency, confirmation: declaration.confirmation },
      }));
    } catch { failed++; }
  });
  return { candidates, scripts, failed, symbol, timeframe };
}function importActiveChartScriptAlerts() {
  const slot = state.activeChartSlot, scan = scriptAlertCandidatesForSlot(slot);
  if (!scan.scripts) { toast(`图表 ${slot + 1} 没有自定义脚本指标`); return; }
  if (!scan.candidates.length) { toast(scan.failed ? "脚本无法编译（行情可能尚未载入），未导入告警" : `图表 ${slot + 1} 的脚本没有 alertcondition 声明`); return; }
  let result;
  try { result = reconcileScriptAlertImport(state.alertRegistry, scan.candidates, Date.now()); }
  catch (error) { console.warn("Northstar alert import:", error); toast("导入失败，规则未改变"); return; }
  const notes = `${result.existing.length ? `，${result.existing.length} 条已存在` : ""}${scan.failed ? `，${scan.failed} 个脚本编译失败` : ""}${result.rejected.length ? `，${result.rejected.length} 条无效` : ""}${result.capacityReached ? "，已达规则上限" : ""}`;
  if (!result.added.length) { toast(`没有新的告警规则${notes}`); return; }
  if (!commitAlertRegistry(result.registry)) { toast("导入失败：本地存储不可用，规则未改变"); return; }
  toast(`已导入 ${result.added.length} 条告警规则（${scan.symbol} · ${scan.timeframe}）${notes}`);
  renderScriptAlertCenter(); scheduleAlertEvaluation();
}
let scriptAlertBootstrapDone = false;
/** One-time migration for registries that were never saved: adopt the declarations the legacy evaluator ran (visible main-chart scripts). */
function maybeBootstrapScriptAlerts() {
  if (scriptAlertBootstrapDone || !shouldBootstrapScriptAlerts(state.alertRegistryStorage)) return;
  const scan = scriptAlertCandidatesForSlot(0, { includeHidden: false });
  if (!scan.candidates.length) return;
  scriptAlertBootstrapDone = true;
  try {
    const result = reconcileScriptAlertImport(state.alertRegistry, scan.candidates, Date.now());
    if (result.added.length && !commitAlertRegistry(result.registry)) console.warn("Northstar alert registry bootstrap was not persisted");
  } catch (error) { console.warn("Northstar alert registry bootstrap:", error); }
}

function formatAlertTime(ms) { return new Date(ms).toLocaleString("zh-CN", { hour12: false }); }
function localDateTimeInputValue(ms) {
  const date = new Date(ms), pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function scriptAlertRuleView(alert, asOf) {
  const { ref, definition, settings, instance } = scriptAlertSource(alert);
  let sourceAvailable = Boolean(definition);
  // Declarations do not depend on bar values; a compile failure (e.g. no bars yet) is not treated as a missing source.
  if (definition) { try { sourceAvailable = ref.declarationIndex < cachedCompileCustomScript(definition.source, state.data, settings).alerts.length; } catch {} }
  const status = scriptAlertRuleStatus(alert, { asOf, symbol: state.symbol, timeframe: state.timeframe, dataReady: mainAlertDataReady(), sourceAvailable });
  return { status, scriptName: definition ? (instance && instance.name !== definition.shortName && instance.name !== definition.name ? `${definition.name} · ${instance.name}` : definition.name) : "脚本已删除", slot: ref ? ref.slot : null };
}
function renderScriptAlertRules() {
  const list = $("#scriptAlertRules"), alerts = state.alertRegistry.alerts, asOf = Date.now();
  const html = alerts.length ? alerts.map((alert) => {
    const id = escapeHtml(alert.id), title = escapeHtml(alert.title);
    const expiry = alert.expiresAt === null ? "永不到期" : `到期 ${formatAlertTime(alert.expiresAt)}`;
    let status, statusLabel, sourceLine;
    if (alert.kind === "price") {
      const price = priceAlertRuleView(alert);
      status = priceAlertRuleStatus(alert, { asOf, symbol: state.symbol, timeframe: state.timeframe, dataReady: mainAlertDataReady() }); statusLabel = PRICE_ALERT_STATUS_LABELS[status];
      sourceLine = `${PRICE_ALERT_INDICATOR_LABEL} · ${escapeHtml(price ? price.description : "条件无法解析")} · ${escapeHtml(alert.symbol)} · ${escapeHtml(alert.timeframe)} · 主图收盘价`;
    } else {
      const view = scriptAlertRuleView(alert, asOf); status = view.status; statusLabel = SCRIPT_ALERT_STATUS_LABELS[view.status];
      sourceLine = `${escapeHtml(view.scriptName)} · ${escapeHtml(alert.symbol)} · ${escapeHtml(alert.timeframe)}${view.slot === null ? "" : ` · 导入自图表 ${view.slot + 1}`}`;
    }
    return `<article class="alert-rule" data-status="${status}" data-kind="${escapeHtml(alert.kind)}"><div class="alert-rule-main"><div class="alert-rule-head"><strong>${title}</strong><span class="alert-status">${statusLabel}</span></div>`
      + `<small>${sourceLine}</small>`
      + `<small>${ALERT_FREQUENCY_LABELS[alert.frequency]} · ${ALERT_CONFIRMATION_LABELS[alert.confirmation]} · ${expiry}</small></div>`
      + `<div class="alert-rule-actions"><button type="button" class="secondary-button" data-alert-action="toggle" data-alert-id="${id}" aria-label="${alert.enabled ? "暂停" : "恢复"} ${title}">${alert.enabled ? "暂停" : "恢复"}</button>`
      + `<button type="button" class="secondary-button" data-alert-action="duplicate" data-alert-id="${id}" aria-label="复制 ${title}">复制</button>`
      + `<button type="button" class="secondary-button" data-alert-action="edit" data-alert-id="${id}" aria-label="编辑 ${title}">编辑</button>`
      + `<button type="button" class="secondary-button danger-button" data-alert-action="delete" data-alert-id="${id}" aria-label="删除 ${title}">删除</button></div></article>`;
  }).join("") : `<div class="alert-empty">还没有告警规则。在脚本中写入 <code>alertcondition(条件, "标题", "消息")</code> 并把脚本添加到图表后，点击上方“导入当前图表脚本告警”即可为当前图表的品种和周期创建规则；也可以在主图价格区域右键选择“在此价格创建告警”。</div>`;
  if (renderScriptAlertRules.lastHtml === html) return;
  // Evaluation re-renders periodically; keep keyboard focus on the same action button.
  const focused = document.activeElement?.closest?.("[data-alert-action]"), focusKey = focused && list.contains(focused) ? [focused.dataset.alertAction, focused.dataset.alertId] : null;
  list.innerHTML = html; renderScriptAlertRules.lastHtml = html;
  if (focusKey) [...list.querySelectorAll("[data-alert-action]")].find((button) => button.dataset.alertAction === focusKey[0] && button.dataset.alertId === focusKey[1])?.focus();
}
function renderScriptAlertCenter() {
  const count = state.scriptAlertLog.length, button = $("#scriptAlertButton"), history = $("#scriptAlertHistory");
  $("#scriptAlertCount").textContent = String(count); button.classList.toggle("has-alerts", count > 0); $("#alertHistoryCount").textContent = String(count);
  const total = state.alertRegistry.alerts.length, enabled = state.alertRegistry.alerts.filter((item) => item.enabled).length;
  $("#scriptAlertSummary").textContent = `已启用 ${enabled} / 共 ${total} 条规则`;
  const target = chartSeriesForSlot(state.activeChartSlot);
  $("#alertImportTarget").textContent = `图表 ${state.activeChartSlot + 1} · ${target.symbol} · ${target.timeframe}`;
  $("#alertMainSeries").textContent = `主图当前：${state.symbol} · ${state.timeframe}`;
  history.innerHTML = count ? state.scriptAlertLog.map((item) => {
    const label = (labels, key) => (typeof key === "string" && Object.hasOwn(labels, key) ? labels[key] : "");
    const policy = [label(ALERT_FREQUENCY_LABELS, item.frequency), label(ALERT_CONFIRMATION_LABELS, item.confirmation)].filter(Boolean).join(" · ");
    return `<article class="alert-row"><i></i><div><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.indicator)} · ${escapeHtml(item.symbol)} · ${escapeHtml(item.timeframe)}${policy ? ` · ${policy}` : ""} · ${escapeHtml(item.message)}</small></div><time>${formatAlertTime(item.triggeredAt)}</time></article>`;
  }).join("") : `<div class="alert-empty">暂无触发记录。规则在主图载入对应品种和周期时评估，触发后会记录在这里。</div>`;
  renderScriptAlertRules();
}
function setAlertManagerView(view, focus = false) {
  state.alertManagerView = view === "history" ? "history" : "rules";
  $$("[data-alert-view]").forEach((tab) => { const selected = tab.dataset.alertView === state.alertManagerView; tab.setAttribute("aria-selected", String(selected)); tab.tabIndex = selected ? 0 : -1; tab.classList.toggle("active", selected); if (selected && focus) tab.focus(); });
  $("#alertRulesView").hidden = state.alertManagerView !== "rules"; $("#alertHistoryView").hidden = state.alertManagerView !== "history";
  $("#clearScriptAlerts").hidden = state.alertManagerView !== "history";
}
function toggleAlertRule(id) {
  const rule = alertRuleById(id); if (!rule) return;
  let next;
  try { next = setAlertEnabled(state.alertRegistry, id, !rule.enabled, Math.max(Date.now(), rule.updatedAt)); } catch (error) { toast(`操作失败：${error.message}`); return; }
  if (!commitAlertRegistry(next)) { toast("保存失败：本地存储不可用，规则未改变"); return; }
  // Pausing keeps the edge state untouched; resuming continues from it.
  if (state.alertEditorId === id) $("#scriptAlertEditor").elements.alertEnabled.checked = !rule.enabled;
  toast(rule.enabled ? `已暂停：${rule.title}` : `已恢复：${rule.title}`); renderScriptAlertCenter(); if (!rule.enabled) scheduleAlertEvaluation();
}
function duplicateAlertRule(id) {
  const rule = alertRuleById(id); if (!rule) return;
  let cloneId;
  do { cloneId = `clone:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 10)}`; } while (alertRuleById(cloneId) || state.scriptAlertRuntime.has(cloneId));
  const now = Date.now(); let next;
  try { next = cloneAlert(state.alertRegistry, id, { id: cloneId, createdAt: now, updatedAt: now }); } catch (error) { toast(`复制失败：${error.message}`); return; }
  if (!commitAlertRegistry(next)) { toast("保存失败：本地存储不可用，规则未改变"); return; }
  toast("已复制规则（默认暂停，恢复后从新状态开始）"); renderScriptAlertCenter();
}
function deleteAlertRule(id) {
  const rule = alertRuleById(id), recreate = rule?.kind === "price" ? "之后需要在主图右键重新创建。" : "之后只能通过“导入当前图表脚本告警”重新创建。";
  if (!rule || !window.confirm(`删除告警规则“${rule.title}”？${recreate}`)) return;
  let next;
  try { next = removeAlert(state.alertRegistry, id); } catch (error) { toast(`删除失败：${error.message}`); return; }
  if (!commitAlertRegistry(next)) { toast("删除失败：本地存储不可用，规则未改变"); return; }
  if (state.scriptAlertRuntime.delete(id)) persistScriptAlertRuntime();
  if (state.alertEditorId === id) closeAlertEditor();
  toast(`已删除：${rule.title}`); renderScriptAlertCenter(); $("#importScriptAlerts").focus();
}
function closeAlertEditor() { state.alertEditorId = null; state.priceAlertDraft = null; const editor = $("#scriptAlertEditor"); editor.hidden = true; editor.innerHTML = ""; }
function openAlertEditor(id) {
  const rule = alertRuleById(id); if (!rule) return;
  // A price rule whose sourceRef cannot be parsed falls back to the generic editor (title, policy, expiry only).
  const price = rule.kind === "price" ? priceAlertRuleView(rule) : null;
  state.alertEditorId = id; state.priceAlertDraft = null;
  renderAlertEditorForm({ heading: price ? "编辑价格告警" : "编辑告警规则", rule, price: price ? { condition: price.condition, target: price.canonicalTarget } : null });
}
function alertOptionsHtml(labels, current) { return Object.entries(labels).map(([value, label]) => `<option value="${escapeHtml(value)}"${value === current ? " selected" : ""}>${escapeHtml(label)}</option>`).join(""); }
/** Shared rule form. `price` = { condition, target } adds the price fields; title may be empty for new price rules (a default is derived). */
function renderAlertEditorForm({ heading, rule, price, note = "" }) {
  const editor = $("#scriptAlertEditor"), expiryValue = rule.expiresAt === null ? "" : localDateTimeInputValue(rule.expiresAt), options = alertOptionsHtml;
  editor.innerHTML = `<div class="alert-editor-head"><strong>${escapeHtml(heading)}</strong><small>${escapeHtml(rule.symbol)} · ${escapeHtml(rule.timeframe)}</small></div>${note ? `<div class="alert-editor-note">${escapeHtml(note)}</div>` : ""}<div class="alert-editor-fields">`
    + (price ? `<label class="setting-field"><span>条件</span><select name="alertCondition">${options(PRICE_ALERT_CONDITION_LABELS, price.condition)}</select></label>`
      + `<label class="setting-field"><span>目标价</span><input name="alertTarget" inputmode="decimal" autocomplete="off" spellcheck="false" maxlength="24" value="${escapeHtml(price.target)}" required></label>` : "")
    + `<label class="setting-field full"><span>标题</span><input name="alertTitle" maxlength="120" value="${escapeHtml(rule.title)}"${price && !rule.title ? ` placeholder="留空使用默认标题"` : " required"}></label>`
    + `<label class="setting-field full"><span>消息</span><textarea name="alertMessage" maxlength="1000" rows="2">\n${escapeHtml(rule.message)}</textarea></label>`
    + `<label class="setting-field"><span>频率</span><select name="alertFrequency">${options(ALERT_FREQUENCY_LABELS, rule.frequency)}</select></label>`
    + `<label class="setting-field"><span>确认方式</span><select name="alertConfirmation">${options(ALERT_CONFIRMATION_LABELS, rule.confirmation)}</select></label>`
    + `<label class="setting-field"><span>到期</span><select name="alertExpiryMode"><option value="never"${rule.expiresAt === null ? " selected" : ""}>永不到期</option><option value="at"${rule.expiresAt === null ? "" : " selected"}>指定本地时间</option></select></label>`
    + `<label class="setting-field"><span>到期时间（本地）</span><input type="datetime-local" name="alertExpiresAt" value="${expiryValue}" data-original="${expiryValue}"${rule.expiresAt === null ? " disabled" : ""}></label>`
    + `<label class="setting-field boolean-field full"><span>启用</span><input type="checkbox" name="alertEnabled"${rule.enabled ? " checked" : ""}></label></div>`
    + `<div class="alert-editor-error" id="alertEditorError" role="alert"></div>`
    + `<div class="alert-editor-actions"><button type="button" class="secondary-button" data-alert-editor-cancel>取消</button><button type="submit" class="primary-button">${state.priceAlertDraft ? "创建告警" : "保存规则"}</button></div>`;
  editor.hidden = false; (state.priceAlertDraft ? editor.elements.alertTarget : editor.elements.alertTitle).focus();
}
/** Opens the creation form for a main-chart price point. Nothing is written until the form is saved. */
function openPriceAlertCreator(point) {
  const target = canonicalPriceTarget(point?.price); if (target === null) { toast("该位置的价格无效，无法创建告警"); return; }
  const lastClose = state.symbol === point.symbol && state.timeframe === point.timeframe ? state.data.at(-1)?.close : undefined;
  const condition = Number.isFinite(lastClose) && lastClose > point.price ? "crossing_down" : "crossing_up";
  closeAlertEditor(); setAlertManagerView("rules"); renderScriptAlertCenter();
  state.priceAlertDraft = { symbol: point.symbol, timeframe: point.timeframe };
  openModal($("#scriptAlertModal"));
  renderAlertEditorForm({
    heading: "新建价格告警",
    rule: { symbol: point.symbol, timeframe: point.timeframe, title: "", message: "", frequency: "once", confirmation: "immediate", enabled: true, expiresAt: null },
    price: { condition, target },
    note: "使用主图已载入 K 线的收盘价评估；仅在本页面打开且主图为该品种和周期时运行，行情为轮询/延迟数据。",
  });
  // openModal focuses the first input after a short delay; keep focus on the target price.
  setTimeout(() => { if (state.priceAlertDraft) $("#scriptAlertEditor").elements.alertTarget?.focus(); }, 40);
}
/** Reads the expiry fields; datetime-local has minute precision, so an untouched value keeps the exact stored timestamp. */
function readAlertEditorExpiry(fields, storedExpiresAt) {
  if (fields.alertExpiryMode.value !== "at") return { ok: true, value: null };
  const value = fields.alertExpiresAt.value;
  if (storedExpiresAt !== null && value === fields.alertExpiresAt.dataset.original) return { ok: true, value: storedExpiresAt };
  const expiresAt = value ? new Date(value).getTime() : NaN;
  return Number.isSafeInteger(expiresAt) ? { ok: true, value: expiresAt } : { ok: false, value: null };
}
function priceAlertFormValues(fields, fail) {
  const target = parsePriceTargetInput(fields.alertTarget.value);
  if (target === null) { fail("目标价必须是大于 0、不超过 1000000000、最多 6 位小数的数字。"); fields.alertTarget.focus(); return null; }
  return { condition: fields.alertCondition.value, target };
}
const priceAlertSaveError = (error) => (error?.code === "DUPLICATE" ? `${error.message}。同一品种、周期、条件和目标价只能创建一条规则；如需副本请使用“复制”。` : `无法保存：${error?.message || "未知错误"}`);
function savePriceAlertCreator(fields, fail) {
  const draft = state.priceAlertDraft, price = priceAlertFormValues(fields, fail); if (!price) return;
  const expiry = readAlertEditorExpiry(fields, null); if (!expiry.ok) { fail("请选择有效的到期时间。"); return; }
  const now = Date.now(); if (expiry.value !== null && expiry.value <= now) { fail("到期时间必须晚于当前时间。"); return; }
  // Run the one-time script-alert migration first so saving a price rule never skips it.
  if (mainAlertDataReady()) maybeBootstrapScriptAlerts();
  let id;
  do { id = `price:${now.toString(36)}:${Math.random().toString(36).slice(2, 10)}`; } while (alertRuleById(id) || state.scriptAlertRuntime.has(id));
  let next;
  try {
    next = addPriceAlert(state.alertRegistry, buildPriceAlertRule({
      id, symbol: draft.symbol, timeframe: draft.timeframe, condition: price.condition, target: price.target, title: fields.alertTitle.value, message: fields.alertMessage.value,
      frequency: fields.alertFrequency.value, confirmation: fields.alertConfirmation.value, enabled: fields.alertEnabled.checked, expiresAt: expiry.value, now,
    }));
  } catch (error) { fail(priceAlertSaveError(error)); return; }
  if (!commitAlertRegistry(next)) { fail("保存失败：本地存储不可用，规则未创建。"); return; }
  const created = alertRuleById(id);
  closeAlertEditor(); $("#importScriptAlerts").focus(); toast(`已创建价格告警：${created?.title || ""}`); renderScriptAlertCenter(); scheduleAlertEvaluation();
}
function savePriceAlertEdit(rule, fields, fail) {
  const price = priceAlertFormValues(fields, fail); if (!price) return;
  const expiry = readAlertEditorExpiry(fields, rule.expiresAt); if (!expiry.ok) { fail("请选择有效的到期时间。"); return; }
  let result;
  try {
    result = editPriceAlertRule(state.alertRegistry, rule.id, {
      condition: price.condition, target: price.target, title: fields.alertTitle.value, message: fields.alertMessage.value,
      frequency: fields.alertFrequency.value, confirmation: fields.alertConfirmation.value, enabled: fields.alertEnabled.checked, expiresAt: expiry.value,
    }, Date.now());
  } catch (error) { fail(priceAlertSaveError(error)); return; }
  if (!result) { closeAlertEditor(); $("#importScriptAlerts").focus(); toast("规则没有变化"); return; }
  if (!commitAlertRegistry(result.registry)) { fail("保存失败：本地存储不可用，规则未改变。"); return; }
  // Only after the new registry is saved and active: a changed condition/target starts from fresh edge state.
  if (result.sourceChanged && state.scriptAlertRuntime.delete(rule.id)) persistScriptAlertRuntime();
  closeAlertEditor(); $("#importScriptAlerts").focus(); toast(result.sourceChanged ? "价格告警已更新，条件从新状态开始评估" : "告警规则已更新"); renderScriptAlertCenter(); scheduleAlertEvaluation();
}
function saveAlertEditor(event) {
  event.preventDefault();
  const form = event.currentTarget, fields = form.elements, error = $("#alertEditorError");
  const fail = (message) => { error.textContent = message; };
  if (state.priceAlertDraft) { savePriceAlertCreator(fields, fail); return; }
  const rule = alertRuleById(state.alertEditorId);
  if (!rule) { fail("该规则已不存在。"); return; }
  if (fields.alertCondition) {
    if (rule.kind !== "price") { fail("规则类型已变化，请关闭后重新编辑。"); return; }
    savePriceAlertEdit(rule, fields, fail); return;
  }
  const expiry = readAlertEditorExpiry(fields, rule.expiresAt);
  if (!expiry.ok) { fail("请选择有效的到期时间。"); return; }
  const expiresAt = expiry.value;
  const patch = buildAlertEditPatch(rule, { title: fields.alertTitle.value, message: fields.alertMessage.value, frequency: fields.alertFrequency.value, confirmation: fields.alertConfirmation.value, enabled: fields.alertEnabled.checked, expiresAt }, Date.now());
  if (!patch) { closeAlertEditor(); toast("规则没有变化"); return; }
  let next;
  try { next = updateAlert(state.alertRegistry, rule.id, patch); } catch (updateError) { fail(`无法保存：${updateError.message}`); return; }
  if (!commitAlertRegistry(next)) { fail("保存失败：本地存储不可用，规则未改变。"); return; }
  closeAlertEditor(); $("#importScriptAlerts").focus(); toast("告警规则已更新"); renderScriptAlertCenter(); scheduleAlertEvaluation();
}
function evaluateCustomAlerts() {
  if (!mainAlertDataReady()) { renderScriptAlertCenter(); return; }
  maybeBootstrapScriptAlerts();
  const evaluatedAt = Date.now(); let logChanged = false, runtimeChanged = false, rules = [];
  try { rules = selectEvaluableScriptAlerts(state.alertRegistry, { asOf: evaluatedAt, symbol: state.symbol, timeframe: state.timeframe }); }
  catch (error) { console.warn("Northstar alert registry evaluation:", error); }
  rules.forEach(({ alert }) => {
    const { ref, definition, settings } = scriptAlertSource(alert); if (!definition) return;
    try {
      const declaration = cachedCompileCustomScript(definition.source, state.data, settings).alerts[ref.declarationIndex]; if (!declaration) return;
      const barIndex = alert.confirmation === "bar_close" ? state.data.length - 2 : state.data.length - 1;
      if (barIndex < 0) return;
      const bar = state.data[barIndex], barTime = bar?.time instanceof Date ? bar.time.getTime() : Number(bar?.time);
      if (!Number.isSafeInteger(barTime) || barTime < 0) return;
      const previous = state.scriptAlertRuntime.get(alert.id);
      const conditionValue = declaration.values[barIndex];
      const outcome = evaluateAlert(
        { id: alert.id, enabled: alert.enabled, frequency: alert.frequency, confirmation: alert.confirmation, expiresAt: alert.expiresAt },
        { condition: conditionValue == null ? null : conditionValue === true, barTime, evaluatedAt, barClosed: alert.confirmation === "bar_close" },
        previous,
      );
      if (!sameScriptAlertState(previous, outcome.state)) { state.scriptAlertRuntime.set(alert.id, outcome.state); runtimeChanged = true; }
      // Persisted edge state is the primary dedupe; createdAt scopes the history guard to this rule instance so an explicitly re-imported rule can log again.
      const logKey = outcome.event && `${outcome.event.key}@${alert.createdAt}`;
      if (!outcome.event || state.scriptAlertSeen.has(logKey)) return;
      state.scriptAlertSeen.add(logKey);
      state.scriptAlertLog.unshift({ key: logKey, alertId: alert.id, indicator: definition.name, title: alert.title, message: alert.message, frequency: alert.frequency, confirmation: alert.confirmation, symbol: alert.symbol, timeframe: alert.timeframe, barTime, triggeredAt: outcome.event.triggeredAt });
      state.scriptAlertLog = state.scriptAlertLog.slice(0, 50); logChanged = true; toast(`告警 · ${alert.title}${alert.message ? `：${alert.message}` : ""}`);
    } catch {}
  });
  // Price rules: closes of the loaded main series only (immediate = last/previous bar, bar_close = second-last/third-last).
  let priceRules = [];
  try { priceRules = selectEvaluablePriceAlerts(state.alertRegistry, { asOf: evaluatedAt, symbol: state.symbol, timeframe: state.timeframe }); }
  catch (error) { console.warn("Northstar price alert evaluation:", error); }
  priceRules.forEach(({ alert, source }) => {
    try {
      const built = buildPriceAlertSample(alert, state.data, evaluatedAt); if (!built) return;
      const previous = state.scriptAlertRuntime.get(alert.id);
      const outcome = evaluateAlert({ id: alert.id, enabled: alert.enabled, frequency: alert.frequency, confirmation: alert.confirmation, expiresAt: alert.expiresAt }, built.sample, previous);
      if (!sameScriptAlertState(previous, outcome.state)) { state.scriptAlertRuntime.set(alert.id, outcome.state); runtimeChanged = true; }
      // updatedAt scopes the history guard to the rule revision: an edited condition/target (whose edge state was reset) can log again.
      const logKey = outcome.event && `${outcome.event.key}@${alert.createdAt}:${alert.updatedAt}`;
      if (!outcome.event || state.scriptAlertSeen.has(logKey)) return;
      state.scriptAlertSeen.add(logKey);
      const detail = `${PRICE_ALERT_CONDITION_LABELS[source.condition]} ${source.canonicalTarget} · 收盘 ${formatPrice(built.currentClose)}`;
      state.scriptAlertLog.unshift({ key: logKey, alertId: alert.id, indicator: PRICE_ALERT_INDICATOR_LABEL, title: alert.title, message: alert.message ? `${detail} · ${alert.message}` : detail, frequency: alert.frequency, confirmation: alert.confirmation, symbol: alert.symbol, timeframe: alert.timeframe, barTime: built.barTime, triggeredAt: outcome.event.triggeredAt });
      state.scriptAlertLog = state.scriptAlertLog.slice(0, 50); logChanged = true; toast(`告警 · ${alert.title}${alert.message ? `：${alert.message}` : ""}`);
    } catch (error) { console.warn("Northstar price alert evaluation:", error); }
  });
  if (runtimeChanged) persistScriptAlertRuntime();
  if (logChanged) writeWorkspaceKey("northstar.scriptAlertLog", JSON.stringify(state.scriptAlertLog));
  renderScriptAlertCenter();
}

let alertEvaluationPending = false;
function scheduleAlertEvaluation() {
  if (alertEvaluationPending) return;
  alertEvaluationPending = true;
  setTimeout(() => {
    alertEvaluationPending = false;
    evaluateCustomAlerts();
  }, 0);
}

function numberField(label, name, value, min = 1, max = 500, step = 1) {
  return `<label class="setting-field"><span>${label}</span><input type="number" name="${name}" value="${value}" min="${min}" max="${max}" step="${step}" required></label>`;
}

function settingsFieldsFor(id, settings, slot = state.activeChartSlot) {
  let fields = `<label class="setting-field"><span>显示窗格</span><select name="pane"><option value="main" ${indicatorPane(id, slot) === "main" ? "selected" : ""}>主图</option><option value="sub" ${indicatorPane(id, slot) === "sub" ? "selected" : ""}>副图</option></select></label>`;
  const definitionId = indicatorDefinitionId(id, slot), definition = definitionById(definitionId);
  if (definition?.custom) { try { const symbol = slot === 0 ? state.symbol : state.secondarySymbols[slot - 1], timeframe = slot === 0 ? state.timeframe : (state.chartsLinked ? state.timeframe : state.secondaryTimeframes[slot - 1]), compiled = cachedCompileCustomScript(definition.source, dataForSymbol(symbol, timeframe), settings); compiled.meta.inputs.forEach((input) => { if (input.type === "bool") fields += `<label class="setting-field boolean-field"><span>${escapeHtml(input.label)}</span><input type="checkbox" name="input_${input.key}" data-script-bool ${input.value ? "checked" : ""}></label>`; else if (input.type === "color") fields += `<label class="setting-field"><span>${escapeHtml(input.label)}</span><input type="color" name="input_${input.key}" value="${input.value}"></label>`; else fields += numberField(escapeHtml(input.label), `input_${input.key}`, input.value, input.min, input.max, input.step); }); } catch {} return fields + `<div class="setting-note">输入参数可在这里调整；绘图样式、条件、信号和告警由脚本控制。点击指标行的 &lt;/&gt; 可继续编辑源码。</div>`; }
  if (["MA20", "MA50", "EMA12"].includes(definitionId)) fields += numberField("周期长度", "period", settings.period, 1, 500);
  if (definitionId === "VWAP") fields += `<label class="setting-field"><span>锚定方式</span><select name="anchor"><option value="session" ${settings.anchor !== "cumulative" ? "selected" : ""}>交易会话</option><option value="cumulative" ${settings.anchor === "cumulative" ? "selected" : ""}>全部历史累计</option></select></label><label class="setting-field"><span>价格源</span><select name="source"><option value="hlc3" ${settings.source === "hlc3" || !settings.source ? "selected" : ""}>HLC3</option><option value="close" ${settings.source === "close" ? "selected" : ""}>收盘价</option><option value="ohlc4" ${settings.source === "ohlc4" ? "selected" : ""}>OHLC4</option><option value="hl2" ${settings.source === "hl2" ? "selected" : ""}>HL2</option></select></label><div class="setting-note">会话 VWAP 按行情源提供的交易所时区自动重置，不再使用伪装成 VWAP 的滚动均线。</div>`;
  if (definitionId === "BB") fields += numberField("周期长度", "period", settings.period, 2, 500) + numberField("标准差倍数", "multiplier", settings.multiplier, .1, 10, .1);
  if (definitionId === "RSI") fields += numberField("RSI 周期", "period", settings.period, 2, 100) + numberField("超买线", "upper", settings.upper, 1, 99) + numberField("超卖线", "lower", settings.lower, 1, 99);
  if (definitionId === "MACD") fields += numberField("快速周期", "fast", settings.fast, 1, 200) + numberField("慢速周期", "slow", settings.slow, 2, 500) + numberField("信号周期", "signal", settings.signal, 1, 200);
  if (definitionId === "VOL") fields += numberField("成交量均线周期", "maPeriod", settings.maPeriod, 1, 500);
  fields += `<label class="setting-field"><span>线条颜色</span><input type="color" name="color" value="${settings.color}"></label>`;
  fields += numberField("线条粗细", "width", settings.width, .5, 5, .1);
  return fields;
}

function openIndicatorSettings(id, slot = state.activeChartSlot) {
  const instance = indicatorInstance(id, slot), item = definitionById(instance?.definitionId); if (!item) return;
  state.settingsTarget = id; state.settingsTargetSlot = slot; $("#settingsTitle").textContent = `${instance.name} · ${item.name} · 图表 ${slot + 1}`;
  $("#settingsFields").innerHTML = settingsFieldsFor(id, indicatorSetting(id, slot), slot); openModal($("#settingsModal"));
}

// Search metadata may come from the remote provider, so every field is escaped before innerHTML.
function renderSymbolResultItems(items, loading = false) {
  const adding = state.symbolModalMode === "watchlist-add", members = new Set(state.watchlist.entries.map((entry) => entry.code)); lastSymbolResultItems = { items, loading };
  $("#symbolResults").innerHTML = items.map((item) => { const code = escapeWatchlistHtml(item.code), added = adding && members.has(item.code); return `<button type="button" class="symbol-result${added ? " in-watchlist" : ""}" data-symbol-result="${code}"${added ? ' aria-disabled="true"' : ""}><span class="indicator-icon">${escapeWatchlistHtml(item.code.replace(/[^A-Z0-9]/gi, "").slice(0, 3))}</span><span><strong>${code}</strong><small>${escapeWatchlistHtml(item.name)}</small></span><span class="exchange">${adding ? (added ? "已在自选" : "＋ 添加") : escapeWatchlistHtml(item.type || item.exchange)}</span></button>`; }).join("") + (loading ? '<div class="object-empty">正在搜索美股与商品市场…</div>' : items.length ? "" : '<div class="object-empty">没有找到匹配品种</div>');
  $$('[data-symbol-result]').forEach((button) => button.addEventListener("click", () => {
    const code = button.dataset.symbolResult;
    // Add mode only edits watchlist membership and keeps the dialog open for multiple additions; it never switches the chart.
    if (state.symbolModalMode === "watchlist-add") { if (state.watchlist.entries.some((entry) => entry.code === code)) toast(`${code} 已在自选列表中`); else if (addSymbolToWatchlist(code)) { renderSymbolResultItems(lastSymbolResultItems.items, lastSymbolResultItems.loading); $(`[data-symbol-result="${CSS.escape(code)}"]`)?.focus(); } return; }
    selectSymbol(code); closeModals();
  }));
}
function openSymbolModal(mode = "switch") {
  state.symbolModalMode = mode; const adding = mode === "watchlist-add";
  $("#symbolModalTitle").textContent = adding ? "添加到自选列表" : "切换图表"; $("#symbolModalKicker").textContent = adding ? "自选列表" : "品种搜索";
  renderSymbolResults(); openModal($("#symbolModal"));
}
async function renderSymbolResults(query = "") {
  const normalized = query.trim().toLowerCase(), sequence = ++symbolSearchSequence, local = symbols.filter((item) => `${item.code}${item.name}${item.exchange}${item.type || ""}${item.aliases || ""}`.toLowerCase().includes(normalized)).slice(0, 18); renderSymbolResultItems(local, normalized.length > 0);
  if (!normalized) return;
  try {
    const response = await fetch(`/api/search?q=${encodeURIComponent(query.trim())}`), payload = await response.json(); if (sequence !== symbolSearchSequence) return; const remote = (payload.results || []).map((item) => upsertSymbol(item)), seen = new Set(), merged = [...local, ...remote].filter((item) => !seen.has(item.code) && seen.add(item.code)).slice(0, 24); renderSymbolResultItems(merged, false);
  } catch { if (sequence === symbolSearchSequence) renderSymbolResultItems(local, false); }
}

function updateHeader() {
  const item = symbolDefinition(state.symbol), last = state.data.at(-1), meta = marketMetaForSymbol(state.symbol, state.timeframe), previous = meta?.regularMarketPreviousClose || item.previousClose, price = last?.close ?? item.price, percent = previous ? (price - previous) / previous * 100 : item.change, absolute = previous ? price - previous : price * percent / (100 + percent || 100); $("#symbolTitle").textContent = item.name; $("#lastPrice").textContent = formatPrice(price);
  const change = $("#priceChange"); change.textContent = `${absolute >= 0 ? "+" : ""}${absolute.toFixed(2)}  ${percent >= 0 ? "+" : ""}${percent.toFixed(2)}%`; change.className = `price-change ${percent >= 0 ? "positive" : "negative"}`;
  if (last) $("#ohlc").innerHTML = `<span>开 <b>${formatPrice(last.open)}</b></span><span>高 <b>${formatPrice(last.high)}</b></span><span>低 <b>${formatPrice(last.low)}</b></span><span>收 <b>${formatPrice(last.close)}</b></span>`; updateFeedStatus(); updateCorporateEventsUI(); updateActiveChartControls();
}

function updateViewportStatus() {
  const realtime = $("#goRealtime");
  if (realtime) {
    const activeView = state.activeChartSlot > 0 && !state.chartsLinked ? miniView(state.activeChartSlot) : { end: state.viewEnd };
    const miniTotal = state.activeChartSlot > 0 ? dataForSymbol(activeChartSymbol(), activeChartTimeframe()).length : state.data.length, realtimeEnd = (state.activeChartSlot > 0 && !state.chartsLinked ? miniTotal : state.data.length) + REALTIME_MARGIN_BARS;
    realtime.hidden = Math.abs(activeView.end - realtimeEnd) < 1;
  }
  const activePrice = priceStateForSlot(); const price = $("#resetPriceScale"); if (price) price.classList.toggle("active", Math.abs(activePrice.scale - 1) > .001 || Math.abs(activePrice.offset) > .001);
}
function updateChartTypeUI() {
  const activeType = chartTypeForSlot(), glyphs = { candles: "▥", hollow: "♙", line: "⌁", area: "▰" }; $("#chartTypeButton").textContent = glyphs[activeType] || "▥";
  $$('[data-chart-type]').forEach((button) => button.classList.toggle("active", button.dataset.chartType === activeType));
}
function setChartType(type) { if (state.activeChartSlot === 0) { state.chartType = type; writeWorkspaceKey("northstar.chartType", type); drawChart(); } else { state.secondaryChartTypes[state.activeChartSlot - 1] = type; writeWorkspaceKey("northstar.secondaryChartTypes", JSON.stringify(state.secondaryChartTypes)); drawMiniCharts(); } updateChartTypeUI(); $("#chartTypeMenu").hidden = true; toast(`图表类型：${$(`[data-chart-type="${type}"] b`)?.textContent || type}`); }
function resetPriceScale(slot = state.activeChartSlot) { setPriceStateForSlot(slot, 1, 0, true); updateViewportStatus(); slot === 0 ? drawChart() : drawMiniCharts(); }
function resetViewState(bars = null) { const view = bars == null ? rangeViewForData(state.data) : { start: Math.max(0, state.data.length + REALTIME_MARGIN_BARS - bars), end: state.data.length + REALTIME_MARGIN_BARS }; state.viewStart = view.start; state.viewEnd = view.end; state.hoverIndex = null; state.hoverPoint = null; state.priceScale = 1; state.priceOffset = 0; updateViewportStatus(); }
function selectSymbol(code) {
  upsertSymbol(symbolDefinition(code)); if (state.activeChartSlot > 0) { const slot = state.activeChartSlot, index = slot - 1; state.secondarySymbols[index] = code; state.selectedDrawingId = null; renderDrawingEditToolbar(); setPriceStateForSlot(slot, 1, 0, true); writeWorkspaceKey("northstar.secondarySymbols", JSON.stringify(state.secondarySymbols)); updateActiveChartControls(); renderWatchlist(); renderSymbolDetail(); redraw(); loadMarketDataForSlot(slot, true); toast(`图表 ${slot + 1} 已切换为 ${code}`); return; }
  state.symbol = code; state.data = dataForSymbol(code, state.timeframe); state.selectedDrawingId = null; resetViewState(); writeWorkspaceKey("northstar.symbol", code); updateHeader(); renderWatchlist(); renderDrawingEditToolbar(); renderObjectTree(); redraw(); loadMarketDataForSlot(0, true);
}
function selectTimeframe(timeframe) {
  if (state.chartsLinked || state.activeChartSlot === 0) { state.timeframe = timeframe; state.data = dataForSymbol(state.symbol, timeframe); state.selectedDrawingId = null; resetViewState(); writeWorkspaceKey("northstar.timeframe", timeframe); if (state.chartsLinked) { state.secondaryTimeframes = state.secondaryTimeframes.map(() => timeframe); writeWorkspaceKey("northstar.secondaryTimeframes", JSON.stringify(state.secondaryTimeframes)); } updateHeader(); renderDrawingEditToolbar(); renderObjectTree(); redraw(); loadMarketDataForSlot(0, true); if (state.chartsLinked) miniCharts.forEach((entry) => loadMarketDataForSlot(entry.slot, true)); return; }
  const slot = state.activeChartSlot, index = slot - 1, data = dataForSymbol(state.secondarySymbols[index], timeframe), end = data.length + REALTIME_MARGIN_BARS; state.secondaryTimeframes[index] = timeframe; state.secondaryViews[index] = clampMiniView(end - 120, end, data.length); state.selectedDrawingId = null; renderDrawingEditToolbar(); setPriceStateForSlot(slot, 1, 0, true); writeWorkspaceKey("northstar.secondaryTimeframes", JSON.stringify(state.secondaryTimeframes)); persistSecondaryViews(); updateActiveChartControls(); renderSymbolDetail(); redraw(); loadMarketDataForSlot(slot, true); toast(`图表 ${slot + 1} 周期：${timeframe}`);
}
function toggleSessionMode() {
  state.sessionMode = state.sessionMode === "regular" ? "extended" : "regular";
  writeWorkspaceKey("northstar.sessionMode", state.sessionMode);
  state.data = dataForSymbol(state.symbol, state.timeframe);
  resetViewState(); updateHeader(); redraw();
  loadMarketDataForSlot(0, true);
  miniCharts.forEach((entry) => loadMarketDataForSlot(entry.slot, true));
  toast(state.sessionMode === "extended" ? "正在重取扩展时段 K 线（ETH）" : "正在重取常规时段 K 线（RTH）");
}
function toggleIndicatorVisibility(id, slot = state.activeChartSlot) {
  if (!indicatorInstance(id, slot) || !commitIndicatorInstances(slot, patchedInstances(slot, [[id, { visible: !indicatorVisible(id, slot) }]]))) return;
  refreshIndicatorViews(slot);
}
const renderDiagnostics = {
  requestedFrames: 0,
  renderedFrames: 0,
  coalescedRequests: 0,
  lastFrameMs: 0,
  slowestFrameMs: 0,
};
let redrawFrame = null;
function flushRedraw() {
  redrawFrame = null;
  const startedAt = performance.now();
  drawChart();
  drawSubchart();
  drawMiniCharts();
  const elapsed = performance.now() - startedAt;
  renderDiagnostics.renderedFrames += 1;
  renderDiagnostics.lastFrameMs = Number(elapsed.toFixed(2));
  renderDiagnostics.slowestFrameMs = Math.max(renderDiagnostics.slowestFrameMs, renderDiagnostics.lastFrameMs);
}
function redraw() {
  renderDiagnostics.requestedFrames += 1;
  if (redrawFrame !== null) {
    renderDiagnostics.coalescedRequests += 1;
    return;
  }
  redrawFrame = requestAnimationFrame(flushRedraw);
}
window.__northstarDiagnostics = renderDiagnostics;
function openModal(modal) { modal.hidden = false; setTimeout(() => modal.querySelector("input")?.focus(), 30); }
function closeModals() { $$(".modal-backdrop").forEach((modal) => modal.hidden = true); }
function toast(message) { const node = $("#toast"); node.textContent = message; node.classList.add("show"); clearTimeout(toast.timer); toast.timer = setTimeout(() => node.classList.remove("show"), 1800); }
function closeChartContextMenu() { $("#chartContextMenu").hidden = true; state.contextPriceAlert = null; }
function openChartContextMenu(event, drawing = null, priceAlertPoint = null) {
  const menu = $("#chartContextMenu"); const definition = drawing ? findDrawingTool(drawing.type) : null, slot = state.activeChartSlot;
  state.contextPriceAlert = drawing ? null : priceAlertPoint;
  const priceAlertItem = state.contextPriceAlert ? `<button data-context-action="price-alert"><span>◷</span><b>在此价格创建告警</b><kbd>${escapeHtml(formatPrice(state.contextPriceAlert.price))}</kbd></button><div class="context-menu-separator"></div>` : "";
  menu.innerHTML = drawing ? `<div class="context-menu-title">${definition?.name || "绘图对象"}</div>
    <button data-context-action="lock"><span>${drawing.locked ? "▣" : "▢"}</span><b>${drawing.locked ? "解锁对象" : "锁定对象"}</b></button>
    <button data-context-action="clone"><span>⧉</span><b>复制对象</b><kbd>Ctrl+D</kbd></button>
    <div class="context-menu-separator"></div>
    <button data-context-action="forward"><span>↑</span><b>上移一层</b></button><button data-context-action="backward"><span>↓</span><b>下移一层</b></button>
    <button data-context-action="front"><span>⇈</span><b>置于顶层</b></button><button data-context-action="back"><span>⇊</span><b>置于底层</b></button>
    <div class="context-menu-separator"></div><button class="danger" data-context-action="delete"><span>⌫</span><b>删除对象</b><kbd>Del</kbd></button>`
    : `<div class="context-menu-title">图表 ${slot + 1} · ${activeChartSymbol()}</div>${priceAlertItem}<button data-context-action="reset-view"><span>⌗</span><b>复位图表视图</b></button><button data-context-action="realtime"><span>↦</span><b>回到实时</b></button><button data-context-action="reset-price"><span>↕</span><b>恢复自动价格刻度</b></button><div class="context-menu-separator"></div><button data-context-action="toggle-drawings"><span>◉</span><b>${state.drawingsHidden ? "显示全部绘图" : "隐藏全部绘图"}</b></button><button class="danger" data-context-action="clear"><span>⌫</span><b>清除当前图表绘图</b></button>`;
  menu.hidden = false; const margin = 8, rect = menu.getBoundingClientRect(); menu.style.left = `${Math.max(margin, Math.min(window.innerWidth - rect.width - margin, event.clientX))}px`; menu.style.top = `${Math.max(margin, Math.min(window.innerHeight - rect.height - margin, event.clientY))}px`;
}
function resetActiveChartView() {
  const slot = state.activeChartSlot; if (slot === 0 || state.chartsLinked) setVisibleBars(120); else { const end = dataForSymbol(activeChartSymbol(), activeChartTimeframe()).length + REALTIME_MARGIN_BARS; setMiniView(slot, end - 120, end, true); }
  resetPriceScale(slot);
}
function goActiveChartRealtime() {
  const slot = state.activeChartSlot; if (slot === 0 || state.chartsLinked) { const width = state.viewEnd - state.viewStart, end = state.data.length + REALTIME_MARGIN_BARS; setView(end - width, end); }
  else { const view = miniView(slot), width = view.end - view.start, end = dataForSymbol(activeChartSymbol(), activeChartTimeframe()).length + REALTIME_MARGIN_BARS; setMiniView(slot, end - width, end, true); }
}
function runChartContextAction(action) {
  const drawing = selectedDrawing(), slot = state.activeChartSlot, pricePoint = state.contextPriceAlert; closeChartContextMenu();
  if (action === "price-alert" && pricePoint) openPriceAlertCreator(pricePoint);
  if (action === "lock" && drawing) { const before = drawingSnapshot(slot); drawing.locked = !drawing.locked; commitDrawingChange(before, slot); renderDrawingEditToolbar(); redraw(); toast(drawing.locked ? "对象已锁定" : "对象已解锁"); }
  if (action === "clone") cloneSelectedDrawingObject();
  if (["forward", "backward", "front", "back"].includes(action) && drawing) moveDrawingLayer(drawing.id, action);
  if (action === "delete") deleteSelectedDrawing();
  if (action === "reset-view") { resetActiveChartView(); toast(`图表 ${slot + 1}：视图已复位`); }
  if (action === "realtime") { goActiveChartRealtime(); toast(`图表 ${slot + 1}：已回到最新 K 线`); }
  if (action === "reset-price") { resetPriceScale(slot); toast(`图表 ${slot + 1}：价格刻度已恢复自动`); }
  if (action === "toggle-drawings") { state.drawingsHidden = !state.drawingsHidden; updateGlobalToolButtons(); redraw(); toast(state.drawingsHidden ? "已隐藏全部绘图" : "已显示全部绘图"); }
  if (action === "clear") $("#clearDrawings").click();
}

chart.addEventListener("mousemove", (event) => {
  if (!chart._metrics || state.isPanning || state.drawingInteraction || state.axisInteraction) return; const rect = chart.getBoundingClientRect(); const x = event.clientX - rect.left, y = event.clientY - rect.top; const overTimeAxis = y >= chart._metrics.height - chart._metrics.pad.bottom, overPriceAxis = !overTimeAxis && x >= chart._metrics.width - chart._metrics.pad.right; chart.classList.toggle("axis-time-hover", overTimeAxis); chart.classList.toggle("axis-price-hover", overPriceAxis); const visibleCount = state.viewEnd - state.viewStart; const localIndex = Math.max(0, Math.min(visibleCount - 1, Math.floor((x - chart._metrics.pad.left) / chart._metrics.slot))); const index = state.viewStart + localIndex; state.hoverIndex = index; state.linkedHoverIndex = index; state.hoverPoint = { x: Math.max(chart._metrics.pad.left, Math.min(chart._metrics.pad.left + chart._metrics.plotWidth, x)), y: Math.max(chart._metrics.pad.top, Math.min(chart._metrics.pad.top + chart._metrics.plotHeight, y)) };
  const bar = state.data[index], eventMarker = hitTestCorporateEvent(x, y); const hoverTime = bar?.time || timeAtDataIndex(index); const tooltip = $("#chartTooltip"); tooltip.hidden = false; tooltip.style.left = `${Math.min(rect.width - 155, x + 13)}px`; tooltip.style.top = `${Math.max(8, event.clientY - rect.top - 65)}px`; tooltip.innerHTML = eventMarker ? `<b>${corporateEventLabel(eventMarker.event)}</b><br>${new Date(eventMarker.event.time).toLocaleDateString("zh-CN")}<br><span class="muted">公司事件 · Yahoo Finance</span>` : bar ? `<b>${bar.time.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</b><br>开 ${formatPrice(bar.open)}　高 ${formatPrice(bar.high)}<br>低 ${formatPrice(bar.low)}　收 ${formatPrice(bar.close)}<br>量 ${(bar.volume / 1e6).toFixed(2)}M` : `<b>${hoverTime.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}</b><br>未来时间区域`; redraw();
});
chart.addEventListener("mouseleave", () => { state.hoverIndex = null; state.hoverPoint = null; state.linkedHoverIndex = null; chart.classList.remove("axis-time-hover", "axis-price-hover"); $("#chartTooltip").hidden = true; redraw(); });
chart.addEventListener("wheel", (event) => {
  event.preventDefault(); if (!chart._metrics || state.tool !== "cursor") return;
  const currentWidth = state.viewEnd - state.viewStart; const direction = event.deltaY < 0 ? -1 : 1; const amount = Math.max(3, Math.round(currentWidth * .12)); const nextWidth = Math.max(12, Math.min(state.data.length, currentWidth + direction * amount));
  const rect = chart.getBoundingClientRect(); const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left - chart._metrics.pad.left) / chart._metrics.plotWidth)); const anchor = state.viewStart + currentWidth * ratio; const nextStart = Math.round(anchor - nextWidth * ratio);
  setView(nextStart, nextStart + nextWidth); if (state.viewStart <= 3) loadOlderHistoryForSlot(0);
}, { passive: false });
chart.addEventListener("pointerdown", (event) => {
  if (event.button === 0) setActiveChartSlot(0); if (event.button !== 0 || state.tool !== "cursor" || !chart._metrics) return;
  const rect = chart.getBoundingClientRect(); const localX = event.clientX - rect.left, localY = event.clientY - rect.top; const metrics = chart._metrics;
  if (localY >= metrics.height - metrics.pad.bottom) {
    const width = state.viewEnd - state.viewStart; const ratio = Math.max(0, Math.min(1, (localX - metrics.pad.left) / metrics.plotWidth)); state.axisInteraction = { type: "time", originX: event.clientX, width, start: state.viewStart, anchor: state.viewStart + width * ratio, ratio };
    chart.classList.add("time-scaling"); chart.setPointerCapture?.(event.pointerId); $("#chartTooltip").hidden = true; return;
  }
  if (localX >= metrics.width - metrics.pad.right) {
    state.axisInteraction = { type: "price", originY: event.clientY, scale: state.priceScale, offset: state.priceOffset };
    chart.classList.add("price-scaling"); chart.setPointerCapture?.(event.pointerId); $("#chartTooltip").hidden = true; return;
  }
  const eventMarker = hitTestCorporateEvent(localX, localY);
  if (eventMarker) { toast(`${new Date(eventMarker.event.time).toLocaleDateString("zh-CN")} · ${corporateEventLabel(eventMarker.event)}`); return; }
  const hit = hitTestDrawing(localX, localY);
  if (hit) {
    setSelectedDrawing(hit.drawing.id); if (hit.drawing.locked || state.drawingsLocked) return;
    state.drawingInteraction = { drawingId: hit.drawing.id, part: hit.part, startPoint: eventToDrawingPoint(event, false), before: drawingSnapshot(), originalP1: { ...hit.drawing.p1 }, originalP2: { ...hit.drawing.p2 }, originalPoints: hit.drawing.points?.map((point) => ({ ...point })) || null, moved: false };
    chart.classList.add("editing-drawing"); chart.setPointerCapture?.(event.pointerId); $("#chartTooltip").hidden = true; return;
  }
  state.isPanning = true; state.panOrigin = { x: event.clientX, start: state.viewStart, end: state.viewEnd, moved: false }; chart.classList.add("panning"); chart.setPointerCapture?.(event.pointerId); $("#chartTooltip").hidden = true;
});
chart.addEventListener("pointermove", (event) => {
  if (state.axisInteraction && chart._metrics) {
    const interaction = state.axisInteraction;
    if (interaction.type === "price") state.priceScale = Math.max(.18, Math.min(8, interaction.scale * Math.exp((event.clientY - interaction.originY) * .006)));
    if (interaction.type === "time") { const nextWidth = Math.max(12, Math.min(state.data.length, Math.round(interaction.width * Math.exp(-(event.clientX - interaction.originX) * .006)))); const next = clampView(Math.round(interaction.anchor - nextWidth * interaction.ratio), Math.round(interaction.anchor + nextWidth * (1 - interaction.ratio))); state.viewStart = next.start; state.viewEnd = next.end; }
    state.hoverIndex = null; state.hoverPoint = null; updateViewportStatus(); redraw(); return;
  }
  if (state.drawingInteraction && chart._metrics) {
    const interaction = state.drawingInteraction; const drawing = state.drawings.find((item) => item.id === interaction.drawingId); if (!drawing) return;
    const point = eventToDrawingPoint(event, interaction.part !== "body" && state.magnet);
    if (interaction.part.startsWith("point:")) { const pointIndex = Number(interaction.part.split(":")[1]); drawing.points[pointIndex] = point; drawing.p1 = drawing.points[0]; drawing.p2 = drawing.points.at(-1); }
    else if (interaction.part === "p1" || interaction.part === "p2") drawing[interaction.part] = point;
    else { const timeDelta = point.time - interaction.startPoint.time, priceDelta = point.price - interaction.startPoint.price; drawing.p1 = { time: interaction.originalP1.time + timeDelta, price: interaction.originalP1.price + priceDelta }; drawing.p2 = { time: interaction.originalP2.time + timeDelta, price: interaction.originalP2.price + priceDelta }; if (interaction.originalPoints) drawing.points = interaction.originalPoints.map((item) => ({ time: item.time + timeDelta, price: item.price + priceDelta })); }
    interaction.moved = true; drawChart(); return;
  }
  if (!state.isPanning || !state.panOrigin || !chart._metrics) return;
  // 与 TradingView 一致：画布向右拖，视窗向历史方向（更小索引）移动。
  const deltaBars = Math.round((state.panOrigin.x - event.clientX) / chart._metrics.slot); if (Math.abs(event.clientX - state.panOrigin.x) > 3) state.panOrigin.moved = true; const next = clampView(state.panOrigin.start + deltaBars, state.panOrigin.end + deltaBars); state.viewStart = next.start; state.viewEnd = next.end; state.hoverIndex = null; state.hoverPoint = null; updateViewportStatus(); redraw();
});
function finishPointerAction(event) {
  if (state.axisInteraction) { const type = state.axisInteraction.type; state.axisInteraction = null; chart.classList.remove("price-scaling", "time-scaling"); updateViewportStatus(); if (type === "time" && state.viewStart <= 3) loadOlderHistoryForSlot(0); if (event?.pointerId != null) chart.releasePointerCapture?.(event.pointerId); return; }
  if (state.drawingInteraction) { const interaction = state.drawingInteraction; state.drawingInteraction = null; chart.classList.remove("editing-drawing"); if (interaction.moved) commitDrawingChange(interaction.before); renderDrawingEditToolbar(); drawChart(); if (event?.pointerId != null) chart.releasePointerCapture?.(event.pointerId); return; }
  if (!state.isPanning) return; const moved = state.panOrigin?.moved; state.isPanning = false; state.panOrigin = null; chart.classList.remove("panning"); if (!moved) setSelectedDrawing(null); else if (state.viewStart <= 3) loadOlderHistoryForSlot(0); if (event?.pointerId != null) chart.releasePointerCapture?.(event.pointerId);
}
chart.addEventListener("pointerup", finishPointerAction); chart.addEventListener("pointercancel", finishPointerAction);
chart.addEventListener("dblclick", (event) => {
  if (state.tool !== "cursor" || !chart._metrics) return; const rect = chart.getBoundingClientRect(); const x = event.clientX - rect.left, y = event.clientY - rect.top;
  if (x >= chart._metrics.width - chart._metrics.pad.right) { resetPriceScale(); toast("价格刻度已恢复自动"); return; }
  if (y >= chart._metrics.height - chart._metrics.pad.bottom) { setVisibleBars(120); toast("时间刻度已复位"); return; }
  setVisibleBars(120); resetPriceScale(); toast("图表视图已复位");
});
chart.addEventListener("contextmenu", (event) => {
  event.preventDefault(); if (!chart._metrics) return; setActiveChartSlot(0); const rect = chart.getBoundingClientRect(); const hit = hitTestDrawing(event.clientX - rect.left, event.clientY - rect.top);
  if (hit) setSelectedDrawing(hit.drawing.id); else setSelectedDrawing(null); openChartContextMenu(event, hit?.drawing || null, hit ? null : mainPlotPriceAt(event.clientX - rect.left, event.clientY - rect.top));
});
/** Price under an empty main price-plot point (not axes, volume band or future-free margins), rounded to the displayed precision; null otherwise. */
function mainPlotPriceAt(x, y) {
  const metrics = chart._metrics; if (!metrics || !state.data.length) return null;
  const { pad, plotWidth, plotHeight, yMin, yMax } = metrics;
  if (x < pad.left || x > pad.left + plotWidth || y < pad.top || y > pad.top + plotHeight || !(yMax > yMin)) return null;
  const raw = yMax - (y - pad.top) / plotHeight * (yMax - yMin), price = roundPriceTarget(raw, priceDisplayDecimals(raw));
  return price === null ? null : { price, symbol: state.symbol, timeframe: state.timeframe };
}
chart.addEventListener("click", (event) => {
  if (state.tool === "cursor" || state.drawingsLocked || !chart._metrics) return; const point = eventToDrawingPoint(event);
  const requiredPoints = multiPointRequirements[state.tool];
  if (requiredPoints) {
    state.pendingPoints.push(point); drawChart();
    if (state.pendingPoints.length < requiredPoints) { toast(`${findDrawingTool(state.tool)?.name || "形态"}：已选 ${state.pendingPoints.length}/${requiredPoints} 个点`); return; }
    const before = drawingSnapshot(), points = state.pendingPoints.map((item) => ({ ...item })); const drawing = { id: `drawing-${state.nextDrawingId++}`, symbol: state.symbol, timeframe: state.timeframe, type: state.tool, p1: points[0], p2: points.at(-1), points, color: "#8aa3ff", width: 1.5, locked: false, hidden: false };
    state.drawings.push(drawing); state.pendingPoints = []; state.selectedDrawingId = drawing.id; commitDrawingChange(before); renderDrawingEditToolbar(); drawChart(); if (!state.keepDrawing) selectDrawingTool("cursor"); return;
  }
  if (!state.pendingPoint) { state.pendingPoint = point; toast("选择终点"); return; }
  if (["horizontal", "horizontal-ray", "anchored-vwap", "volume-profile"].includes(state.tool)) point.price = state.pendingPoint.price;
  if (state.tool === "vertical") point.time = state.pendingPoint.time;
  const before = drawingSnapshot(); const drawing = { id: `drawing-${state.nextDrawingId++}`, symbol: state.symbol, timeframe: state.timeframe, type: state.tool, p1: state.pendingPoint, p2: point, color: "#8aa3ff", width: 1.5, locked: false, hidden: false };
  state.drawings.push(drawing); state.pendingPoint = null; state.pendingPoints = []; state.selectedDrawingId = drawing.id; commitDrawingChange(before); renderDrawingEditToolbar(); drawChart();
  if (!state.keepDrawing) selectDrawingTool("cursor");
});

function findDrawingTool(id) {
  for (const [family, definition] of Object.entries(drawingFamilies)) {
    for (const section of definition.sections) {
      const tool = section.tools.find((item) => item.id === id);
      if (tool) return { family, ...tool };
    }
  }
  return null;
}

function closeDrawingMenu() {
  $("#drawingMenu").hidden = true;
  $$('[data-family-row]').forEach((row) => row.classList.remove("menu-open"));
}

function selectDrawingTool(id, family = null) {
  const definition = findDrawingTool(id);
  state.tool = id; state.pendingPoint = null; state.pendingPoints = []; state.drawingFamily = family || definition?.family || null;
  $$('[data-tool]').forEach((button) => button.classList.toggle("active", button.dataset.tool === id));
  if (definition) {
    const primary = $(`[data-family-row="${definition.family}"] .family-primary`);
    const icon = $(`[data-family-icon="${definition.family}"]`);
    if (primary && icon) { primary.dataset.tool = id; primary.title = definition.name; icon.textContent = definition.glyph; primary.classList.add("active"); }
  }
  chart.classList.toggle("pan-ready", id === "cursor"); closeDrawingMenu();
  const required = multiPointRequirements[id]; toast(id === "cursor" ? "光标模式：拖动平移，滚轮缩放" : `${definition?.name || id}：在图表上选择${required ? `${required}个` : "两个"}点`);
}

function renderDrawingMenu(family) {
  const definition = drawingFamilies[family]; if (!definition) return;
  state.drawingFamily = family; $("#drawingMenuTitle").textContent = definition.title;
  $("#drawingMenuList").innerHTML = definition.sections.map((section) => `
    <div class="drawing-section-title">${section.title}</div>
    ${section.tools.map((tool) => `<div class="drawing-tool-row ${state.tool === tool.id ? "selected" : ""}" data-select-drawing="${tool.id}">
      <span class="tool-glyph">${tool.glyph}</span><span>${tool.name}</span><span class="shortcut">${tool.shortcut || ""}</span>
      <button class="favorite-tool ${state.drawingFavorites.includes(tool.id) ? "on" : ""}" data-favorite-drawing="${tool.id}" title="收藏">★</button>
    </div>`).join("")}`).join("") + `<div class="drawing-menu-note">工具采用“家族入口 → 二级选择 → 收藏”的结构；当前原型先打通选择、绘制和状态持久化。</div>`;
  $("#drawingMenu").hidden = false; $$('[data-family-row]').forEach((row) => row.classList.toggle("menu-open", row.dataset.familyRow === family));
}

function updateGlobalToolButtons() {
  const flags = { magnet: state.magnet, keep: state.keepDrawing, lock: state.drawingsLocked, hide: state.drawingsHidden };
  $$('[data-global-tool]').forEach((button) => { const on = flags[button.dataset.globalTool]; button.classList.toggle("active", on); button.setAttribute("aria-pressed", String(on)); });
}

$("#indicatorButton").addEventListener("click", () => { renderIndicatorList(); openModal($("#indicatorModal")); });
$("#openIndicatorTemplates").addEventListener("click", openIndicatorTemplateManager);
$("#indicatorTemplateForm").addEventListener("submit", createIndicatorTemplateFromChart);
$("#cancelIndicatorTemplateRename").addEventListener("click", cancelIndicatorTemplateRename);
$("#indicatorTemplateList").addEventListener("click", handleIndicatorTemplateAction);
$("#openScriptEditor").addEventListener("click", () => openScriptEditor());
$("#loadScriptExample").addEventListener("click", () => { flushScriptDraft(); setScriptSource(DEFAULT_CUSTOM_SCRIPT); scriptEditorSession.previewVersionId = null; scheduleScriptDraft(); renderScriptHistory(); showScriptDiagnostic("已载入彩色均线告警示例，点击“检查脚本”可先验证。"); });
$("#scriptSource").addEventListener("input", () => { scheduleScriptDraft(); if (scriptEditorSession.errorLine === null) renderScriptGutter(); else clearScriptErrorLine(); });
$("#scriptSource").addEventListener("scroll", () => { $("#scriptGutter").scrollTop = $("#scriptSource").scrollTop; }, { passive: true });
$("#scriptSource").addEventListener("input", (event) => { if (!scriptAssist.composing && !event.isComposing) scheduleScriptAssist(!scriptAssist.suppressOpen && event.inputType === "insertText"); });
$("#scriptSource").addEventListener("keydown", handleScriptAssistKeydown);
$("#scriptSource").addEventListener("keyup", () => { if (scriptAssist.skipKeyup) { scriptAssist.skipKeyup = false; return; } scheduleScriptAssist(); });
["click", "focus", "select", "selectionchange"].forEach((type) => $("#scriptSource").addEventListener(type, () => scheduleScriptAssist()));
$("#scriptSource").addEventListener("blur", hideScriptAssist);
$("#scriptSource").addEventListener("scroll", () => { if (!$("#scriptAssist").hidden) layoutScriptAssist(); }, { passive: true });
$("#scriptSource").addEventListener("compositionstart", () => { scriptAssist.composing = true; });
$("#scriptSource").addEventListener("compositionend", () => { scriptAssist.composing = false; scheduleScriptAssist(true); });
// mousedown must not move focus out of the textarea; the click then accepts the option.
$("#scriptAssist").addEventListener("mousedown", (event) => event.preventDefault());
$("#scriptCompletionList").addEventListener("click", (event) => {
  const option = event.target.closest("[data-completion-index]"); if (!option) return;
  flushScriptAssist(); acceptScriptCompletion(Number(option.dataset.completionIndex)); $("#scriptSource").focus({ preventScroll: true });
});
$("#toggleScriptHistory").addEventListener("click", () => setScriptHistoryOpen($("#scriptHistoryPanel").hidden));
$("#scriptHistoryList").addEventListener("click", (event) => {
  const diffButton = event.target.closest("[data-diff-script-version]"); if (diffButton) { selectScriptDiff(diffButton.dataset.diffScriptVersion); return; }
  const button = event.target.closest("[data-load-script-version]"); if (button && !button.disabled) loadScriptVersion(button.dataset.loadScriptVersion);
});
$("#scriptDiffPanel").addEventListener("click", (event) => {
  if (event.target.closest("[data-script-diff-close]")) { const versionId = scriptEditorSession.diffVersionId; scriptEditorSession.diffVersionId = null; renderScriptHistory(); ($(`[data-diff-script-version="${CSS.escape(versionId || "")}"]`) || $("#toggleScriptHistory")).focus(); return; }
  if (event.target.closest("[data-script-diff-toggle]")) { scriptEditorSession.diffCollapsed = !scriptEditorSession.diffCollapsed; renderScriptDiff(); $("#scriptDiffPanel [data-script-diff-toggle]")?.focus(); }
});
$("#discardScriptDraft").addEventListener("click", discardScriptDraft);
window.addEventListener("pagehide", flushScriptDraft);
$("#importScript").addEventListener("click", () => $("#scriptFileInput").click());
$("#scriptFileInput").addEventListener("change", importScriptFile);
$("#exportScript").addEventListener("click", exportCurrentScript);
$("#checkScript").addEventListener("click", validateScriptEditor);
$("#saveScript").addEventListener("click", saveScriptEditor);
$("#deleteScript").addEventListener("click", deleteScriptEditor);
$("#scriptAlertButton").addEventListener("click", () => {
  closeAlertEditor(); setAlertManagerView(state.alertManagerView); renderScriptAlertCenter(); openModal($("#scriptAlertModal"));
  setTimeout(() => $(`[data-alert-view="${state.alertManagerView}"]`)?.focus(), 40);
});
// Clearing history only drops log rows; rule edge state stays, so once alerts are not re-armed.
$("#clearScriptAlerts").addEventListener("click", () => { state.scriptAlertLog = []; state.scriptAlertSeen.clear(); writeWorkspaceKey("northstar.scriptAlertLog", "[]"); renderScriptAlertCenter(); toast("本地触发记录已清空，规则状态未改变"); });
$$("[data-alert-view]").forEach((tab) => tab.addEventListener("click", () => setAlertManagerView(tab.dataset.alertView)));
$(".alert-tabs").addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const next = event.key === "Home" ? "rules" : event.key === "End" ? "history" : state.alertManagerView === "rules" ? "history" : "rules";
  setAlertManagerView(next, true);
});
$("#importScriptAlerts").addEventListener("click", importActiveChartScriptAlerts);
$("#scriptAlertRules").addEventListener("click", (event) => {
  const button = event.target.closest("[data-alert-action]"); if (!button) return;
  const id = button.dataset.alertId, action = button.dataset.alertAction;
  if (action === "toggle") toggleAlertRule(id); else if (action === "duplicate") duplicateAlertRule(id); else if (action === "edit") openAlertEditor(id); else if (action === "delete") deleteAlertRule(id);
});
$("#scriptAlertEditor").addEventListener("submit", saveAlertEditor);
$("#scriptAlertEditor").addEventListener("click", (event) => { if (event.target.closest("[data-alert-editor-cancel]")) { closeAlertEditor(); $("#importScriptAlerts").focus(); } });
$("#scriptAlertEditor").addEventListener("change", (event) => {
  if (event.target.name !== "alertExpiryMode") return;
  const input = event.currentTarget.elements.alertExpiresAt, never = event.target.value === "never"; input.disabled = never; if (!never) input.focus();
});
$("#layoutButton").addEventListener("click", (event) => { event.stopPropagation(); $("#layoutMenu").hidden = !$("#layoutMenu").hidden; updateLayoutUI(); });
$$("#layoutMenu [data-layout]").forEach((button) => button.addEventListener("click", () => setChartLayout(button.dataset.layout)));
$("#linkChartsButton").addEventListener("click", () => { state.chartsLinked = !state.chartsLinked; writeWorkspaceKey("northstar.chartsLinked", String(state.chartsLinked)); updateLayoutUI(); redraw(); toast(state.chartsLinked ? "图表联动已开启" : "图表联动已关闭"); });
$$("[data-chart-slot]").forEach((panel) => panel.addEventListener("pointerdown", () => setActiveChartSlot(Number(panel.dataset.chartSlot)), { capture: true }));
$$('[data-mini-cycle]').forEach((button) => button.addEventListener("click", (event) => { event.stopPropagation(); cycleMiniSymbol(Number(button.dataset.miniCycle)); }));
miniCharts.forEach((entry) => {
  entry.canvas.addEventListener("click", (event) => { setActiveChartSlot(entry.slot); handleMiniDrawingClick(entry, event); });
  entry.canvas.addEventListener("contextmenu", (event) => { event.preventDefault(); if (!entry.metrics) return; setActiveChartSlot(entry.slot); const rect = entry.canvas.getBoundingClientRect(), hit = hitTestMiniDrawing(entry, event.clientX - rect.left, event.clientY - rect.top); if (hit) setSelectedDrawing(hit.drawing.id); else setSelectedDrawing(null); openChartContextMenu(event, hit?.drawing || null); });
  entry.canvas.addEventListener("dblclick", (event) => { if (!entry.metrics) return; const rect = entry.canvas.getBoundingClientRect(); if (event.clientX - rect.left >= entry.metrics.width - entry.metrics.pad.right) { resetPriceScale(entry.slot); toast("价格刻度已恢复自动"); return; } promoteMiniChart(entry.slot); });
  entry.canvas.addEventListener("wheel", (event) => { zoomMiniChart(entry, event); if (miniView(entry.slot).start <= 3) loadOlderHistoryForSlot(entry.slot); }, { passive: false });
  entry.canvas.addEventListener("pointerdown", (event) => { if (event.button !== 0 || !entry.metrics) return; setActiveChartSlot(entry.slot); if (state.tool !== "cursor") return; const rect = entry.canvas.getBoundingClientRect(), localX = event.clientX - rect.left, localY = event.clientY - rect.top, view = miniView(entry.slot), priceState = priceStateForSlot(entry.slot); if (localX >= entry.metrics.width - entry.metrics.pad.right) entry.interaction = { type: "price", originY: event.clientY, scale: priceState.scale, offset: priceState.offset, moved: false }; else { const hit = hitTestMiniDrawing(entry, localX, localY); if (hit) { setSelectedDrawing(hit.drawing.id); if (hit.drawing.locked || state.drawingsLocked) return; entry.interaction = { type: "drawing", drawingId: hit.drawing.id, part: hit.part, startPoint: miniEventToDrawingPoint(entry, event, false), before: drawingSnapshot(entry.slot), originalP1: { ...hit.drawing.p1 }, originalP2: { ...hit.drawing.p2 }, originalPoints: hit.drawing.points?.map((point) => ({ ...point })) || null, moved: false }; } else entry.interaction = { type: "pan", originX: event.clientX, start: view.start, end: view.end, moved: false }; } entry.canvas.setPointerCapture?.(event.pointerId); event.preventDefault(); });
  entry.canvas.addEventListener("pointermove", (event) => { if (!entry.interaction || !entry.metrics) { moveMiniCrosshair(entry, event); return; } if (entry.interaction.type === "price") { if (Math.abs(event.clientY - entry.interaction.originY) > 3) entry.interaction.moved = true; const scale = Math.max(.18, Math.min(8, entry.interaction.scale * Math.exp((event.clientY - entry.interaction.originY) * .006))); setPriceStateForSlot(entry.slot, scale, entry.interaction.offset); updateViewportStatus(); drawMiniCharts(); return; } if (entry.interaction.type === "drawing") { const interaction = entry.interaction, drawing = state.secondaryDrawings[entry.slot - 1].find((item) => item.id === interaction.drawingId); if (!drawing) return; const point = miniEventToDrawingPoint(entry, event, interaction.part !== "body" && state.magnet); if (interaction.part.startsWith("point:")) { const pointIndex = Number(interaction.part.split(":")[1]); drawing.points[pointIndex] = point; drawing.p1 = drawing.points[0]; drawing.p2 = drawing.points.at(-1); } else if (interaction.part === "p1" || interaction.part === "p2") drawing[interaction.part] = point; else { const timeDelta = point.time - interaction.startPoint.time, priceDelta = point.price - interaction.startPoint.price; drawing.p1 = { time: interaction.originalP1.time + timeDelta, price: interaction.originalP1.price + priceDelta }; drawing.p2 = { time: interaction.originalP2.time + timeDelta, price: interaction.originalP2.price + priceDelta }; if (interaction.originalPoints) drawing.points = interaction.originalPoints.map((item) => ({ time: item.time + timeDelta, price: item.price + priceDelta })); } interaction.moved = true; drawMiniCharts(); return; } const deltaBars = Math.round((entry.interaction.originX - event.clientX) / entry.metrics.slot); if (Math.abs(event.clientX - entry.interaction.originX) > 3) entry.interaction.moved = true; if (state.chartsLinked) { const next = clampView(entry.interaction.start + deltaBars, entry.interaction.end + deltaBars); state.viewStart = next.start; state.viewEnd = next.end; updateViewportStatus(); redraw(); } else setMiniView(entry.slot, entry.interaction.start + deltaBars, entry.interaction.end + deltaBars); });
  const finishMiniPointer = (event) => { if (!entry.interaction) return; const moved = entry.interaction.moved, type = entry.interaction.type, before = entry.interaction.before; entry.interaction = null; if (moved && type === "price") setPriceStateForSlot(entry.slot, state.secondaryPriceScales[entry.slot - 1], state.secondaryPriceOffsets[entry.slot - 1], true); if (!state.chartsLinked && moved && type === "pan") persistSecondaryViews(); if (moved && type === "pan" && miniView(entry.slot).start <= 3) loadOlderHistoryForSlot(entry.slot); if (moved && type === "drawing") commitDrawingChange(before, entry.slot); if (event?.pointerId != null) entry.canvas.releasePointerCapture?.(event.pointerId); redraw(); };
  entry.canvas.addEventListener("pointerup", finishMiniPointer); entry.canvas.addEventListener("pointercancel", finishMiniPointer);
  entry.canvas.addEventListener("mouseleave", () => { entry.canvas.classList.remove("price-axis"); if (!entry.interaction) { state.linkedHoverIndex = null; if (state.chartsLinked) redraw(); } });
});
$("#chartTypeButton").addEventListener("click", (event) => { event.stopPropagation(); $("#chartTypeMenu").hidden = !$("#chartTypeMenu").hidden; updateChartTypeUI(); });
$$('[data-chart-type]').forEach((button) => button.addEventListener("click", () => setChartType(button.dataset.chartType)));
$("#stackAddIndicator").addEventListener("click", () => { setActiveChartSlot(0); renderIndicatorList(); openModal($("#indicatorModal")); });
$("#collapseIndicators").addEventListener("click", () => $("#indicatorStackWrap").classList.toggle("collapsed"));
$("#symbolSearch").addEventListener("click", () => openSymbolModal("switch"));
$("#addSymbol").addEventListener("click", () => openSymbolModal("watchlist-add"));
$("#editWatchlist").addEventListener("click", () => setWatchlistEditing(!state.watchlistEditing));
$("#watchlist").addEventListener("click", handleWatchlistClick);
$("#indicatorSearch").addEventListener("input", (event) => renderIndicatorList(event.target.value));
$("#symbolInput").addEventListener("input", (event) => renderSymbolResults(event.target.value));
$("#settingsForm").addEventListener("submit", (event) => {
  event.preventDefault(); const id = state.settingsTarget, slot = state.settingsTargetSlot; if (!id) return; const instance = indicatorInstance(id, slot); if (!instance) return;
  const definitionId = instance.definitionId, next = { ...instance.settings };
  for (const [key, value] of new FormData(event.currentTarget).entries()) { const field = event.currentTarget.elements.namedItem(key); if (field?.matches?.("[data-script-bool]")) continue; next[key] = ["color", "pane", "anchor", "source"].includes(key) || field?.type === "color" ? value : Number(value); }
  event.currentTarget.querySelectorAll("[data-script-bool]").forEach((input) => { next[input.name] = input.checked; });
  if (definitionId === "RSI" && next.lower >= next.upper) { toast("超卖线必须低于超买线"); return; }
  if (definitionId === "MACD" && next.fast >= next.slow) { toast("快速周期必须小于慢速周期"); return; }
  if (!commitIndicatorInstances(slot, (collection) => replaceIndicatorInstanceSettings(collection, id, next))) return;
  refreshIndicatorViews(slot); closeModals(); toast(`图表 ${slot + 1} 指标参数已更新`);
});
$("#resetSettings").addEventListener("click", () => {
  const id = state.settingsTarget, slot = state.settingsTargetSlot, instance = id && indicatorInstance(id, slot), item = definitionById(instance?.definitionId); if (!item) return;
  const visible = instance.settings.visible, pane = indicatorPane(id, slot), subPane = indicatorSubPane(id, slot);
  // The reset values are shown in the form only; they are stored when the user saves.
  $("#settingsFields").innerHTML = settingsFieldsFor(id, { ...structuredClone(item.defaults), visible, pane, subPane }, slot);
});
$$('[data-close-modal]').forEach((button) => button.addEventListener("click", closeModals));
$$('.modal-backdrop').forEach((modal) => modal.addEventListener("click", (event) => { if (event.target === modal) closeModals(); }));
$$('[data-timeframe]').forEach((button) => button.addEventListener("click", () => selectTimeframe(button.dataset.timeframe)));
$$('[data-tool]').forEach((button) => button.addEventListener("click", () => selectDrawingTool(button.dataset.tool)));
$$('[data-tool-menu]').forEach((button) => button.addEventListener("click", (event) => { event.stopPropagation(); const family = button.dataset.toolMenu; const reopening = !$("#drawingMenu").hidden && state.drawingFamily === family; if (reopening) closeDrawingMenu(); else renderDrawingMenu(family); }));
$("#closeDrawingMenu").addEventListener("click", closeDrawingMenu);
$("#drawingMenuList").addEventListener("click", (event) => {
  const favorite = event.target.closest("[data-favorite-drawing]");
  if (favorite) { event.stopPropagation(); const id = favorite.dataset.favoriteDrawing; state.drawingFavorites = state.drawingFavorites.includes(id) ? state.drawingFavorites.filter((item) => item !== id) : [...state.drawingFavorites, id]; writeWorkspaceKey("northstar.drawingFavorites", JSON.stringify(state.drawingFavorites)); renderDrawingMenu(state.drawingFamily); return; }
  const row = event.target.closest("[data-select-drawing]"); if (row) selectDrawingTool(row.dataset.selectDrawing, state.drawingFamily);
});
$("#undoDrawing").addEventListener("click", undoDrawings);
$("#redoDrawing").addEventListener("click", redoDrawings);
$("#deleteSelectedDrawing").addEventListener("click", deleteSelectedDrawing);
$("#drawingColor").addEventListener("change", (event) => { const drawing = selectedDrawing(); if (!drawing) return; const before = drawingSnapshot(); drawing.color = event.target.value; commitDrawingChange(before); redraw(); });
$("#drawingWidth").addEventListener("change", (event) => { const drawing = selectedDrawing(); if (!drawing) return; const before = drawingSnapshot(); drawing.width = Number(event.target.value); commitDrawingChange(before); redraw(); });
$("#toggleSelectedDrawingLock").addEventListener("click", () => { const drawing = selectedDrawing(); if (!drawing) return; const before = drawingSnapshot(); drawing.locked = !drawing.locked; commitDrawingChange(before); renderDrawingEditToolbar(); redraw(); toast(drawing.locked ? "对象已锁定" : "对象已解锁"); });
$("#cloneSelectedDrawing").addEventListener("click", cloneSelectedDrawingObject);
$("#sendSelectedDrawingBackward").addEventListener("click", () => { const drawing = selectedDrawing(); if (drawing) moveDrawingLayer(drawing.id, "backward"); });
$("#bringSelectedDrawingForward").addEventListener("click", () => { const drawing = selectedDrawing(); if (drawing) moveDrawingLayer(drawing.id, "forward"); });
$("#chartContextMenu").addEventListener("click", (event) => { const button = event.target.closest("[data-context-action]"); if (button) runChartContextAction(button.dataset.contextAction); });
$$('[data-global-tool]').forEach((button) => button.addEventListener("click", () => {
  const key = button.dataset.globalTool;
  if (key === "magnet") { state.magnet = !state.magnet; writeWorkspaceKey("northstar.magnet", String(state.magnet)); }
  if (key === "keep") { state.keepDrawing = !state.keepDrawing; writeWorkspaceKey("northstar.keepDrawing", String(state.keepDrawing)); }
  if (key === "lock") state.drawingsLocked = !state.drawingsLocked;
  if (key === "hide") { state.drawingsHidden = !state.drawingsHidden; redraw(); }
  updateGlobalToolButtons(); toast(`${button.title}${button.classList.contains("active") ? "：开启" : "：关闭"}`);
}));
$("#clearDrawings").addEventListener("click", () => { const slot = state.activeChartSlot, store = drawingStoreForSlot(slot), currentIds = new Set((slot === 0 ? store.filter(drawingBelongsToCurrentChart) : store.filter((item) => (!item.symbol || item.symbol === activeChartSymbol()) && (!item.timeframe || item.timeframe === activeChartTimeframe()))).map((item) => item.id)); if (!currentIds.size) return; const before = drawingSnapshot(slot); if (slot === 0) state.drawings = store.filter((item) => !currentIds.has(item.id)); else state.secondaryDrawings[slot - 1] = store.filter((item) => !currentIds.has(item.id)); state.pendingPoint = null; state.pendingPoints = []; state.selectedDrawingId = null; commitDrawingChange(before, slot); renderDrawingEditToolbar(); redraw(); toast("当前图表绘图已清除"); });
$("#saveButton").addEventListener("click", () => { writeWorkspaceKey("northstar.savedAt", new Date().toISOString()); toast("布局已保存到本机"); });
$("#themeButton").addEventListener("click", () => { state.theme = state.theme === "dark" ? "light" : "dark"; document.documentElement.dataset.theme = state.theme; writeWorkspaceKey("northstar.theme", state.theme); redraw(); });
$$("[data-range]").forEach((button) => button.addEventListener("click", () => setActiveVisibleRange(button.dataset.range)));
$("#goRealtime").addEventListener("click", () => {
  if (state.activeChartSlot > 0 && !state.chartsLinked) {
    const view = miniView(state.activeChartSlot), end = dataForSymbol(activeChartSymbol(), activeChartTimeframe()).length + REALTIME_MARGIN_BARS;
    setMiniView(state.activeChartSlot, end - (view.end - view.start), end, true);
  } else {
    const width = state.viewEnd - state.viewStart, end = state.data.length + REALTIME_MARGIN_BARS;
    setView(end - width, end);
  }
  toast("已回到最新 K 线");
});
$("#sessionToggle").addEventListener("click", toggleSessionMode);
$("#eventButton").addEventListener("click", (event) => { event.stopPropagation(); $("#eventMenu").hidden = !$("#eventMenu").hidden; });
$("#eventMenu").addEventListener("click", (event) => event.stopPropagation());
$$('[data-corporate-event]').forEach((input) => input.addEventListener("change", () => { state.corporateEvents[input.dataset.corporateEvent] = input.checked; writeWorkspaceKey("northstar.corporateEvents", JSON.stringify(state.corporateEvents)); updateCorporateEventsUI(); drawChart(); }));
$("#resetPriceScale").addEventListener("click", () => { resetPriceScale(); toast("价格刻度已恢复自动"); });
const subchartResizeHandle = $("#subchartResizeHandle");
subchartResizeHandle.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return; state.subchartResize = { originY: event.clientY, height: state.subchartHeight }; subchartResizeHandle.classList.add("dragging"); subchartResizeHandle.setPointerCapture?.(event.pointerId); event.preventDefault();
});
subchartResizeHandle.addEventListener("pointermove", (event) => {
  if (!state.subchartResize) return; const panelHeight = $(".chart-panel").clientHeight; const maxHeight = Math.max(120, Math.min(360, panelHeight - 330)); state.subchartHeight = Math.max(72, Math.min(maxHeight, state.subchartResize.height - (event.clientY - state.subchartResize.originY))); $(".chart-panel").style.setProperty("--subchart-height", `${Math.round(state.subchartHeight)}px`); redraw();
});
function finishSubchartResize(event) { if (!state.subchartResize) return; state.subchartResize = null; subchartResizeHandle.classList.remove("dragging"); writeWorkspaceKey("northstar.subchartHeight", String(Math.round(state.subchartHeight))); if (event?.pointerId != null) subchartResizeHandle.releasePointerCapture?.(event.pointerId); redraw(); }
subchartResizeHandle.addEventListener("pointerup", finishSubchartResize); subchartResizeHandle.addEventListener("pointercancel", finishSubchartResize);
const subchartPaneControls = $("#subchartPaneControls");
subchartPaneControls.addEventListener("click", (event) => {
  const split = event.target.closest("[data-subpane-split]"), merge = event.target.closest("[data-subpane-merge]"), close = event.target.closest("[data-subpane-close]");
  if (split) splitIndicatorSubPane(split.dataset.subpaneSplit, 0); if (merge) mergeIndicatorSubPane(merge.dataset.subpaneMerge, 0); if (close) closeIndicatorSubPane(close.dataset.subpaneClose, 0);
});
subchartPaneControls.addEventListener("pointerdown", (event) => {
  const divider = event.target.closest("[data-subpane-divider]"); if (!divider || event.button !== 0) return; const paneIndex = Number(divider.dataset.subpaneDivider), layout = subPaneLayout(0, subchart.clientHeight), upper = layout[paneIndex - 1], lower = layout[paneIndex]; if (!upper || !lower) return;
  state.subPaneResize = { originY: event.clientY, upperKey: upper.key, lowerKey: lower.key, upperHeight: upper.height, lowerHeight: lower.height }; divider.classList.add("dragging"); subchartPaneControls.setPointerCapture?.(event.pointerId); event.preventDefault();
});
subchartPaneControls.addEventListener("pointermove", (event) => {
  if (!state.subPaneResize) return; const resize = state.subPaneResize, delta = event.clientY - resize.originY, pairHeight = resize.upperHeight + resize.lowerHeight, upper = Math.max(32, Math.min(pairHeight - 32, resize.upperHeight + delta)); state.subPaneWeights[0][resize.upperKey] = upper; state.subPaneWeights[0][resize.lowerKey] = pairHeight - upper; redraw();
});
function finishSubPaneResize(event) { if (!state.subPaneResize) return; state.subPaneResize = null; persistSubPaneWeights(); if (event?.pointerId != null) subchartPaneControls.releasePointerCapture?.(event.pointerId); redraw(); }
subchartPaneControls.addEventListener("pointerup", finishSubPaneResize); subchartPaneControls.addEventListener("pointercancel", finishSubPaneResize);
$("#panelButton").addEventListener("click", () => { state.panelClosed = !state.panelClosed; $(".workspace").classList.toggle("panel-closed", state.panelClosed); writeWorkspaceKey("northstar.panelClosed", String(state.panelClosed)); setTimeout(redraw, 30); });
$$('[data-panel-tab]').forEach((button) => button.addEventListener("click", () => {
  $$('[data-panel-tab]').forEach((item) => item.classList.toggle("active", item === button));
  $$('[data-panel-view]').forEach((view) => { const active = view.dataset.panelView === button.dataset.panelTab; view.hidden = !active; view.classList.toggle("active", active); });
  if (button.dataset.panelTab === "details") renderSymbolDetail();
  if (button.dataset.panelTab === "objects") renderObjectTree();
}));
document.addEventListener("click", (event) => { if (!event.target.closest("#drawingMenu") && !event.target.closest("[data-tool-menu]")) closeDrawingMenu(); if (!event.target.closest(".chart-type-control")) $("#chartTypeMenu").hidden = true; if (!event.target.closest(".layout-control")) $("#layoutMenu").hidden = true; if (!event.target.closest(".event-control")) $("#eventMenu").hidden = true; if (!event.target.closest("#chartContextMenu")) closeChartContextMenu(); });
document.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && key === "k") { event.preventDefault(); openSymbolModal("switch"); return; }
  if ((event.ctrlKey || event.metaKey) && key === "z" && !event.shiftKey) { event.preventDefault(); undoDrawings(); return; }
  if ((event.ctrlKey || event.metaKey) && (key === "y" || (key === "z" && event.shiftKey))) { event.preventDefault(); redoDrawings(); return; }
  if ((event.ctrlKey || event.metaKey) && key === "d" && state.selectedDrawingId) { event.preventDefault(); cloneSelectedDrawingObject(); return; }
  if (event.altKey && key === "t") { event.preventDefault(); selectDrawingTool("trend", "trend"); return; }
  if (event.altKey && key === "h") { event.preventDefault(); selectDrawingTool("horizontal", "trend"); return; }
  if (event.altKey && key === "j") { event.preventDefault(); selectDrawingTool("horizontal-ray", "trend"); return; }
  if (event.altKey && key === "v") { event.preventDefault(); selectDrawingTool("vertical", "trend"); return; }
  if (event.altKey && key === "c") { event.preventDefault(); selectDrawingTool("crossline", "trend"); return; }
  if ((event.key === "Delete" || event.key === "Backspace") && state.selectedDrawingId && !event.target.matches("input, textarea")) { event.preventDefault(); deleteSelectedDrawing(); return; }
  if (event.key === "Escape") { closeModals(); closeDrawingMenu(); closeChartContextMenu(); state.pendingPoint = null; state.pendingPoints = []; setSelectedDrawing(null); selectDrawingTool("cursor"); }
});
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(redraw, 80); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) { liveRefreshScheduler?.wake(); refreshWatchlistQuotes(); } });

document.documentElement.dataset.theme = state.theme;
state.drawings = state.drawings.filter((item) => item?.p1 && item?.p2 && Number.isFinite(item.p1.time) && Number.isFinite(item.p1.price) && Number.isFinite(item.p2.time) && Number.isFinite(item.p2.price));
state.secondaryDrawings = [0, 1, 2].map((index) => (Array.isArray(state.secondaryDrawings[index]) ? state.secondaryDrawings[index] : []).filter((item) => item?.p1 && item?.p2 && Number.isFinite(item.p1.time) && Number.isFinite(item.p1.price) && Number.isFinite(item.p2.time) && Number.isFinite(item.p2.price)));
if (!["single", "split-v", "split-h", "grid"].includes(state.chartLayout)) state.chartLayout = "single";
state.secondarySymbols = [0, 1, 2].map((index) => symbols.some((item) => item.code === state.secondarySymbols[index]) ? state.secondarySymbols[index] : ["QQQ", "SPY", "TSLA"][index]);
state.secondaryTimeframes = [0, 1, 2].map((index) => ["1m", "5m", "15m", "1h", "1D", "1W"].includes(state.secondaryTimeframes[index]) ? state.secondaryTimeframes[index] : "1D");
state.secondaryViews = [0, 1, 2].map((index) => { const view = state.secondaryViews[index]; return view && Number.isFinite(view.start) && Number.isFinite(view.end) ? clampMiniView(view.start, view.end) : { start: 608, end: 728 }; });
state.secondaryChartTypes = [0, 1, 2].map((index) => ["candles", "hollow", "line", "area"].includes(state.secondaryChartTypes[index]) ? state.secondaryChartTypes[index] : "candles");
state.secondaryPriceScales = [0, 1, 2].map((index) => Number.isFinite(state.secondaryPriceScales[index]) ? Math.max(.18, Math.min(8, state.secondaryPriceScales[index])) : 1);
state.secondaryPriceOffsets = [0, 1, 2].map((index) => Number.isFinite(state.secondaryPriceOffsets[index]) ? state.secondaryPriceOffsets[index] : 0);
state.subPaneWeights = [0, 1, 2, 3].map((index) => state.subPaneWeights[index] && typeof state.subPaneWeights[index] === "object" ? state.subPaneWeights[index] : {});
if (!Number.isInteger(state.activeChartSlot) || state.activeChartSlot < 0 || state.activeChartSlot > 3) state.activeChartSlot = 0;
state.data = dataForSymbol(state.symbol, state.timeframe);
resetViewState(); $(".workspace").classList.toggle("panel-closed", state.panelClosed); $(".chart-panel").style.setProperty("--subchart-height", `${Math.round(state.subchartHeight)}px`); chart.classList.add("pan-ready");
updateLayoutUI(); updateChartTypeUI(); renderWatchlist(); renderIndicatorStack(); renderScriptAlertCenter(); updateHeader(); redraw();
scheduleAlertEvaluation();
updateGlobalToolButtons();
updateHistoryButtons();
$$('[data-range]').forEach((button) => button.classList.toggle("active", button.dataset.range === state.activeRange));
loadMarketDataForSlot(0, true); miniCharts.forEach((entry) => loadMarketDataForSlot(entry.slot, true));
startLiveRefresh();
refreshWatchlistQuotes(); startWatchlistRefresh();
