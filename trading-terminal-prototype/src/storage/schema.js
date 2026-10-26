/**
 * Workspace storage schema v1.
 *
 * Canonical value stored under WORKSPACE_KEY is an envelope:
 *   { schema: "northstar.workspace", version: 1, revision, writtenAt, workspace }
 *
 * Schema 0 is the set of individual `northstar.*` keys written by app.js.
 */

export const CURRENT_VERSION = 1;
export const SCHEMA_NAME = "northstar.workspace";
export const WORKSPACE_KEY = "northstar.workspace.v1";
export const STAGED_KEY = "northstar.workspace.v1.staged";
export const CORRUPT_BACKUP_KEY = "northstar.workspace.v1.corrupt";

export const SLOT_COUNT = 4;
export const SCRIPT_ALERT_LOG_LIMIT = 50;

export const TIMEFRAMES = Object.freeze(["1m", "5m", "15m", "1h", "1D", "1W"]);
export const CHART_TYPES = Object.freeze(["candles", "hollow", "line", "area"]);
export const CHART_LAYOUTS = Object.freeze(["single", "split-v", "split-h", "grid"]);
export const RANGES = Object.freeze(["1d", "5d", "1mo", "3mo", "6mo", "ytd", "1y", "all"]);
export const THEMES = Object.freeze(["dark", "light"]);
export const SESSION_MODES = Object.freeze(["regular", "extended"]);

export const SUBCHART_HEIGHT_MIN = 72;
export const SUBCHART_HEIGHT_MAX = 360;
export const PRICE_SCALE_MIN = 0.18;
export const PRICE_SCALE_MAX = 8;

const DEFAULT_SLOT_SYMBOLS = ["NVDA", "QQQ", "SPY", "TSLA"];
const DEFAULT_SECONDARY_VIEW = { start: 608, end: 728 };

export function createDefaultChart(slot) {
  return {
    symbol: DEFAULT_SLOT_SYMBOLS[slot] ?? "SPY",
    timeframe: "1D",
    chartType: "candles",
    indicators: slot === 0 ? ["MA20", "MA50", "VOL", "RSI"] : [],
    indicatorSettings: {},
    drawings: [],
    subPaneWeights: {},
    view: slot === 0 ? null : { ...DEFAULT_SECONDARY_VIEW },
    priceScale: 1,
    priceOffset: 0,
  };
}

export function createDefaultWorkspace() {
  return {
    preferences: {
      theme: "dark",
      sessionMode: "regular",
      activeRange: "6mo",
      corporateEvents: { dividend: true, split: true },
      magnet: false,
      keepDrawing: false,
      drawingFavorites: ["trend", "horizontal"],
      panelClosed: false,
      subchartHeight: 128,
    },
    layout: {
      chartLayout: "single",
      chartsLinked: true,
      activeChartSlot: 0,
    },
    charts: Array.from({ length: SLOT_COUNT }, (_, slot) => createDefaultChart(slot)),
    nextDrawingId: 1,
    customIndicatorScripts: [],
    scriptAlertLog: [],
    savedAt: null,
  };
}
