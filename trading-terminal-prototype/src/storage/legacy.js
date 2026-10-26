import { SLOT_COUNT } from "./schema.js";

/** Schema 0: individual keys written by app.js before workspace v1. */
export const LEGACY_RAW_KEYS = Object.freeze([
  "northstar.symbol",
  "northstar.timeframe",
  "northstar.theme",
  "northstar.chartType",
  "northstar.nextDrawingId",
  "northstar.magnet",
  "northstar.keepDrawing",
  "northstar.sessionMode",
  "northstar.activeRange",
  "northstar.subchartHeight",
  "northstar.panelClosed",
  "northstar.chartLayout",
  "northstar.chartsLinked",
  "northstar.activeChartSlot",
  "northstar.savedAt",
]);

export const LEGACY_JSON_KEYS = Object.freeze([
  "northstar.customIndicatorScripts",
  "northstar.indicatorSettings",
  "northstar.secondaryIndicatorSettings",
  "northstar.indicators",
  "northstar.secondaryIndicators",
  "northstar.scriptAlertLog",
  "northstar.secondaryChartTypes",
  "northstar.drawings",
  "northstar.secondaryDrawings",
  "northstar.drawingFavorites",
  "northstar.corporateEvents",
  "northstar.secondaryPriceScales",
  "northstar.secondaryPriceOffsets",
  "northstar.subPaneWeights",
  "northstar.secondarySymbols",
  "northstar.secondaryTimeframes",
  "northstar.secondaryViews",
]);

export const LEGACY_KEYS = Object.freeze([...LEGACY_RAW_KEYS, ...LEGACY_JSON_KEYS]);

function readRaw(storage, key, warnings) {
  try {
    const value = storage.getItem(key);
    if (value === null || value === undefined) return undefined;
    if (typeof value !== "string") { warnings.push(`${key}: storage returned non-string value, ignored`); return undefined; }
    return value;
  } catch (error) {
    warnings.push(`${key}: read failed (${error?.message ?? error}), ignored`);
    return undefined;
  }
}

function parseLegacyJson(key, raw, warnings) {
  // app.js treats an empty string like a missing key.
  if (raw === undefined || raw === "") return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    warnings.push(`${key}: malformed JSON, using default`);
    return undefined;
  }
}

function parseFlag(key, raw, warnings) {
  if (raw === undefined) return undefined;
  if (raw === "true") return true;
  if (raw === "false") return false;
  warnings.push(`${key}: invalid flag ${JSON.stringify(raw.slice(0, 40))}, using default`);
  return undefined;
}

/** Mirrors app.js `Number(localStorage.getItem(key)) || fallback`. */
function parseLegacyNumber(key, raw, warnings) {
  if (raw === undefined || raw === "") return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) { warnings.push(`${key}: invalid number ${JSON.stringify(raw.slice(0, 40))}, using default`); return undefined; }
  return value === 0 ? undefined : value;
}

function nonEmpty(raw) {
  return raw === undefined || raw === "" ? undefined : raw;
}

function slotList(key, value, length, warnings) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) { warnings.push(`${key}: expected an array, using defaults`); return []; }
  if (value.length > length) warnings.push(`${key}: ${value.length - length} extra entr${value.length - length === 1 ? "y" : "ies"} ignored`);
  return value;
}

/**
 * Reads schema-0 keys and assembles an unvalidated v1-shaped draft. Each key
 * is read and parsed independently; the draft must pass normalizeWorkspace.
 *
 * @returns {{ found: boolean, draft: Record<string, unknown>, warnings: string[] }}
 */
export function readLegacyWorkspace(storage) {
  const warnings = [];
  const raw = {};
  for (const key of LEGACY_KEYS) raw[key] = readRaw(storage, key, warnings);
  const found = LEGACY_KEYS.some((key) => raw[key] !== undefined);
  const json = Object.fromEntries(LEGACY_JSON_KEYS.map((key) => [key, parseLegacyJson(key, raw[key], warnings)]));
  const secondary = SLOT_COUNT - 1;

  const symbols = slotList("northstar.secondarySymbols", json["northstar.secondarySymbols"], secondary, warnings);
  const timeframes = slotList("northstar.secondaryTimeframes", json["northstar.secondaryTimeframes"], secondary, warnings);
  const chartTypes = slotList("northstar.secondaryChartTypes", json["northstar.secondaryChartTypes"], secondary, warnings);
  const indicators = slotList("northstar.secondaryIndicators", json["northstar.secondaryIndicators"], secondary, warnings);
  const settings = slotList("northstar.secondaryIndicatorSettings", json["northstar.secondaryIndicatorSettings"], secondary, warnings);
  const drawings = slotList("northstar.secondaryDrawings", json["northstar.secondaryDrawings"], secondary, warnings);
  const views = slotList("northstar.secondaryViews", json["northstar.secondaryViews"], secondary, warnings);
  const scales = slotList("northstar.secondaryPriceScales", json["northstar.secondaryPriceScales"], secondary, warnings);
  const offsets = slotList("northstar.secondaryPriceOffsets", json["northstar.secondaryPriceOffsets"], secondary, warnings);
  const weights = slotList("northstar.subPaneWeights", json["northstar.subPaneWeights"], SLOT_COUNT, warnings);

  const charts = [{
    symbol: nonEmpty(raw["northstar.symbol"]),
    timeframe: nonEmpty(raw["northstar.timeframe"]),
    chartType: nonEmpty(raw["northstar.chartType"]),
    indicators: json["northstar.indicators"],
    indicatorSettings: json["northstar.indicatorSettings"],
    drawings: json["northstar.drawings"],
    subPaneWeights: weights[0],
  }];
  for (let index = 0; index < secondary; index++) {
    charts.push({
      symbol: symbols[index],
      timeframe: timeframes[index],
      chartType: chartTypes[index],
      indicators: indicators[index],
      indicatorSettings: settings[index],
      drawings: drawings[index],
      subPaneWeights: weights[index + 1],
      view: views[index],
      priceScale: scales[index],
      priceOffset: offsets[index],
    });
  }

  const sessionRaw = raw["northstar.sessionMode"];
  if (sessionRaw !== undefined && sessionRaw !== "extended" && sessionRaw !== "regular") {
    warnings.push(`northstar.sessionMode: invalid value ${JSON.stringify(sessionRaw.slice(0, 40))}, using default`);
  }

  const draft = {
    preferences: {
      theme: nonEmpty(raw["northstar.theme"]),
      sessionMode: sessionRaw === "extended" || sessionRaw === "regular" ? sessionRaw : undefined,
      activeRange: nonEmpty(raw["northstar.activeRange"]),
      corporateEvents: json["northstar.corporateEvents"],
      magnet: parseFlag("northstar.magnet", raw["northstar.magnet"], warnings),
      keepDrawing: parseFlag("northstar.keepDrawing", raw["northstar.keepDrawing"], warnings),
      drawingFavorites: json["northstar.drawingFavorites"],
      panelClosed: parseFlag("northstar.panelClosed", raw["northstar.panelClosed"], warnings),
      subchartHeight: parseLegacyNumber("northstar.subchartHeight", raw["northstar.subchartHeight"], warnings),
    },
    layout: {
      chartLayout: nonEmpty(raw["northstar.chartLayout"]),
      chartsLinked: parseFlag("northstar.chartsLinked", raw["northstar.chartsLinked"], warnings),
      activeChartSlot: parseLegacyNumber("northstar.activeChartSlot", raw["northstar.activeChartSlot"], warnings),
    },
    charts,
    nextDrawingId: parseLegacyNumber("northstar.nextDrawingId", raw["northstar.nextDrawingId"], warnings),
    customIndicatorScripts: json["northstar.customIndicatorScripts"],
    scriptAlertLog: json["northstar.scriptAlertLog"],
    savedAt: nonEmpty(raw["northstar.savedAt"]),
  };
  return { found, draft, warnings };
}
