import {
  CHART_LAYOUTS,
  CHART_TYPES,
  PRICE_SCALE_MAX,
  PRICE_SCALE_MIN,
  RANGES,
  SCRIPT_ALERT_LOG_LIMIT,
  SESSION_MODES,
  SLOT_COUNT,
  SUBCHART_HEIGHT_MAX,
  SUBCHART_HEIGHT_MIN,
  THEMES,
  TIMEFRAMES,
  createDefaultChart,
  createDefaultWorkspace,
} from "./schema.js";
import {
  normalizeIndicatorInstanceCollection,
  serializeIndicatorInstanceCollection,
} from "../indicators/indicator-instances.js";

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_DEPTH = 32;
const SYMBOL_PATTERN = /^[A-Za-z0-9.^=_:/-]{1,40}$/;
const DRAWING_ID_PATTERN = /^drawing-(\d+)$/;

export function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Deep-copies a JSON-safe value. Object properties that are not JSON-safe are
 * dropped (counted in `dropped`); an unsafe array item makes the whole array
 * unsafe so indices never shift silently. Cycles and excessive depth are
 * fatal: the outermost value is rejected rather than partially copied.
 */
export function cloneJson(value, depth = 0, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return { ok: true, value, dropped: 0 };
  if (typeof value === "number") return Number.isFinite(value) ? { ok: true, value, dropped: 0 } : { ok: false, dropped: 1 };
  if (typeof value !== "object") return { ok: false, dropped: 1 };
  if (depth > MAX_DEPTH || seen.has(value)) return { ok: false, fatal: true, dropped: 1 };
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const out = [];
      let dropped = 0;
      for (const item of value) {
        const result = cloneJson(item, depth + 1, seen);
        if (!result.ok) return { ok: false, fatal: result.fatal, dropped: dropped + result.dropped };
        out.push(result.value);
        dropped += result.dropped;
      }
      return { ok: true, value: out, dropped };
    }
    if (!isPlainObject(value)) return { ok: false, dropped: 1 };
    const out = {};
    let dropped = 0;
    for (const key of Object.keys(value)) {
      if (UNSAFE_KEYS.has(key)) { dropped += 1; continue; }
      const item = value[key];
      if (item === undefined) continue;
      const result = cloneJson(item, depth + 1, seen);
      if (result.fatal) return { ok: false, fatal: true, dropped: dropped + result.dropped };
      dropped += result.dropped;
      if (result.ok) out[key] = result.value;
    }
    return { ok: true, value: out, dropped };
  } finally {
    seen.delete(value);
  }
}

function describe(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return typeof value;
}

function invalid(warnings, path, value, fallback) {
  warnings.push(`${path}: invalid value ${describe(value)}, using ${JSON.stringify(fallback)}`);
  return fallback;
}

function pickEnum(value, allowed, fallback, path, warnings) {
  if (value === undefined) return fallback;
  return allowed.includes(value) ? value : invalid(warnings, path, value, fallback);
}

function pickBoolean(value, fallback, path, warnings) {
  if (value === undefined) return fallback;
  return typeof value === "boolean" ? value : invalid(warnings, path, value, fallback);
}

function pickNumber(value, fallback, path, warnings, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || (integer && !Number.isInteger(value))) return invalid(warnings, path, value, fallback);
  if (value < min || value > max) {
    const clamped = Math.max(min, Math.min(max, value));
    warnings.push(`${path}: ${value} out of range, clamped to ${clamped}`);
    return clamped;
  }
  return value;
}

function pickSymbol(value, fallback, path, warnings) {
  if (value === undefined) return fallback;
  if (typeof value === "string" && SYMBOL_PATTERN.test(value.trim())) return value.trim();
  return invalid(warnings, path, value, fallback);
}

function copyUnknown(source, knownKeys, target, path, warnings) {
  for (const key of Object.keys(source)) {
    if (knownKeys.has(key)) continue;
    if (UNSAFE_KEYS.has(key)) { warnings.push(`${path}.${key}: unsafe key dropped`); continue; }
    if (source[key] === undefined) continue;
    const result = cloneJson(source[key]);
    if (!result.ok) { warnings.push(`${path}.${key}: unknown field is not JSON-safe, dropped`); continue; }
    if (result.dropped) warnings.push(`${path}.${key}: ${result.dropped} non-JSON-safe nested field(s) removed`);
    target[key] = result.value;
  }
  return target;
}

function normalizeStringList(value, fallback, path, warnings) {
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value)) return [...invalid(warnings, path, value, fallback)];
  const out = [];
  value.forEach((item, index) => {
    if (typeof item !== "string" || !item) { warnings.push(`${path}[${index}]: invalid entry ${describe(item)}, dropped`); return; }
    if (!out.includes(item)) out.push(item);
  });
  return out;
}

function normalizeObjectMap(value, path, warnings, accept) {
  if (value === undefined) return {};
  if (!isPlainObject(value)) return invalid(warnings, path, value, {});
  const out = {};
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) { warnings.push(`${path}.${key}: unsafe key dropped`); continue; }
    const accepted = accept(value[key]);
    if (accepted.ok) out[key] = accepted.value;
    else warnings.push(`${path}.${key}: invalid entry ${describe(value[key])}, dropped`);
  }
  return out;
}

function acceptSettings(entry) {
  if (!isPlainObject(entry)) return { ok: false };
  return cloneJson(entry);
}

function acceptWeight(entry) {
  return typeof entry === "number" && Number.isFinite(entry) && entry > 0 ? { ok: true, value: entry } : { ok: false };
}

function isPoint(point) {
  return isPlainObject(point) && Number.isFinite(point.time) && Number.isFinite(point.price);
}

function normalizeDrawing(item, path, warnings) {
  if (!isPlainObject(item)) { warnings.push(`${path}: drawing is not an object, dropped`); return null; }
  const cloned = cloneJson(item);
  const drawing = cloned.ok ? cloned.value : null;
  if (!drawing || !isPoint(drawing.p1) || !isPoint(drawing.p2)) { warnings.push(`${path}: drawing has invalid anchor points, dropped`); return null; }
  if (drawing.points !== undefined && !(Array.isArray(drawing.points) && drawing.points.every(isPoint))) {
    warnings.push(`${path}: drawing has invalid points list, dropped`);
    return null;
  }
  if (cloned.dropped) warnings.push(`${path}: ${cloned.dropped} non-JSON-safe field(s) removed`);
  return drawing;
}

function normalizeDrawings(value, path, warnings) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return invalid(warnings, path, value, []);
  return value.map((item, index) => normalizeDrawing(item, `${path}[${index}]`, warnings)).filter(Boolean);
}

function normalizeView(value, fallback, path, warnings) {
  if (value === undefined) return fallback && { ...fallback };
  if (value === null) return null;
  if (isPlainObject(value) && Number.isFinite(value.start) && Number.isFinite(value.end) && value.start < value.end) {
    const cloned = cloneJson(value);
    if (cloned.ok) return cloned.value;
  }
  return invalid(warnings, path, value, fallback);
}

const CHART_KEYS = new Set(["symbol", "timeframe", "chartType", "indicators", "indicatorSettings", "indicatorInstances", "drawings", "subPaneWeights", "view", "priceScale", "priceOffset"]);

/**
 * Validates `indicatorInstances` with the strict Package A contract. Returns a
 * detached, mutable canonical copy, or null (with a path warning) on failure so
 * the caller can fall back to the legacy fields.
 */
function normalizeIndicatorInstances(value, path, warnings) {
  if (value === undefined) return null;
  try {
    return JSON.parse(serializeIndicatorInstanceCollection(normalizeIndicatorInstanceCollection(value)));
  } catch (error) {
    const code = typeof error?.code === "string" ? error.code : "INVALID_COLLECTION";
    let detail = "";
    try { detail = typeof error?.details?.path === "string" ? ` at ${error.details.path}` : Number.isInteger(error?.details?.index) ? ` at instances[${error.details.index}]` : ""; } catch { /* ignore */ }
    warnings.push(`${path}: invalid indicator instances (${code}${detail}), falling back to legacy indicator fields`);
    return null;
  }
}

function normalizeChart(input, slot, warnings) {
  const path = `charts[${slot}]`;
  const defaults = createDefaultChart(slot);
  if (input === undefined) return defaults;
  if (!isPlainObject(input)) { warnings.push(`${path}: chart slot is not an object, using defaults`); return defaults; }
  const instances = normalizeIndicatorInstances(input.indicatorInstances, `${path}.indicatorInstances`, warnings);
  if (instances) {
    // Cutover: the instance collection is the single source of truth.
    for (const key of ["indicators", "indicatorSettings"]) {
      if (input[key] !== undefined) warnings.push(`${path}.${key}: legacy field ignored, ${path}.indicatorInstances takes precedence`);
    }
  }
  const chart = {
    symbol: pickSymbol(input.symbol, defaults.symbol, `${path}.symbol`, warnings),
    timeframe: pickEnum(input.timeframe, TIMEFRAMES, defaults.timeframe, `${path}.timeframe`, warnings),
    chartType: pickEnum(input.chartType, CHART_TYPES, defaults.chartType, `${path}.chartType`, warnings),
    ...(instances
      ? { indicatorInstances: instances }
      : {
        indicators: normalizeStringList(input.indicators, defaults.indicators, `${path}.indicators`, warnings),
        indicatorSettings: normalizeObjectMap(input.indicatorSettings, `${path}.indicatorSettings`, warnings, acceptSettings),
      }),
    drawings: normalizeDrawings(input.drawings, `${path}.drawings`, warnings),
    subPaneWeights: normalizeObjectMap(input.subPaneWeights, `${path}.subPaneWeights`, warnings, acceptWeight),
    view: normalizeView(input.view, defaults.view, `${path}.view`, warnings),
    priceScale: pickNumber(input.priceScale, defaults.priceScale, `${path}.priceScale`, warnings, { min: PRICE_SCALE_MIN, max: PRICE_SCALE_MAX }),
    priceOffset: pickNumber(input.priceOffset, defaults.priceOffset, `${path}.priceOffset`, warnings),
  };
  return copyUnknown(input, CHART_KEYS, chart, path, warnings);
}

const PREFERENCE_KEYS = new Set(["theme", "sessionMode", "activeRange", "corporateEvents", "magnet", "keepDrawing", "drawingFavorites", "panelClosed", "subchartHeight"]);

function normalizeCorporateEvents(value, fallback, path, warnings) {
  if (value === undefined) return { ...fallback };
  if (!isPlainObject(value)) return { ...invalid(warnings, path, value, fallback) };
  const out = { ...fallback };
  for (const key of Object.keys(value)) {
    if (UNSAFE_KEYS.has(key)) { warnings.push(`${path}.${key}: unsafe key dropped`); continue; }
    if (typeof value[key] === "boolean") out[key] = value[key];
    else warnings.push(`${path}.${key}: invalid value ${describe(value[key])}, ${key in fallback ? `using ${fallback[key]}` : "dropped"}`);
  }
  return out;
}

function normalizePreferences(input, defaults, warnings) {
  if (input === undefined) return defaults;
  if (!isPlainObject(input)) { warnings.push("preferences: not an object, using defaults"); return defaults; }
  const preferences = {
    theme: pickEnum(input.theme, THEMES, defaults.theme, "preferences.theme", warnings),
    sessionMode: pickEnum(input.sessionMode, SESSION_MODES, defaults.sessionMode, "preferences.sessionMode", warnings),
    activeRange: pickEnum(input.activeRange, RANGES, defaults.activeRange, "preferences.activeRange", warnings),
    corporateEvents: normalizeCorporateEvents(input.corporateEvents, defaults.corporateEvents, "preferences.corporateEvents", warnings),
    magnet: pickBoolean(input.magnet, defaults.magnet, "preferences.magnet", warnings),
    keepDrawing: pickBoolean(input.keepDrawing, defaults.keepDrawing, "preferences.keepDrawing", warnings),
    drawingFavorites: normalizeStringList(input.drawingFavorites, defaults.drawingFavorites, "preferences.drawingFavorites", warnings),
    panelClosed: pickBoolean(input.panelClosed, defaults.panelClosed, "preferences.panelClosed", warnings),
    subchartHeight: pickNumber(input.subchartHeight, defaults.subchartHeight, "preferences.subchartHeight", warnings, { min: SUBCHART_HEIGHT_MIN, max: SUBCHART_HEIGHT_MAX }),
  };
  return copyUnknown(input, PREFERENCE_KEYS, preferences, "preferences", warnings);
}

const LAYOUT_KEYS = new Set(["chartLayout", "chartsLinked", "activeChartSlot"]);

function normalizeLayout(input, defaults, warnings) {
  if (input === undefined) return defaults;
  if (!isPlainObject(input)) { warnings.push("layout: not an object, using defaults"); return defaults; }
  const layout = {
    chartLayout: pickEnum(input.chartLayout, CHART_LAYOUTS, defaults.chartLayout, "layout.chartLayout", warnings),
    chartsLinked: pickBoolean(input.chartsLinked, defaults.chartsLinked, "layout.chartsLinked", warnings),
    activeChartSlot: input.activeChartSlot === undefined || (Number.isInteger(input.activeChartSlot) && input.activeChartSlot >= 0 && input.activeChartSlot < SLOT_COUNT)
      ? input.activeChartSlot ?? defaults.activeChartSlot
      : invalid(warnings, "layout.activeChartSlot", input.activeChartSlot, defaults.activeChartSlot),
  };
  return copyUnknown(input, LAYOUT_KEYS, layout, "layout", warnings);
}

function normalizeCharts(input, warnings) {
  if (input === undefined) return Array.from({ length: SLOT_COUNT }, (_, slot) => createDefaultChart(slot));
  if (!Array.isArray(input)) {
    warnings.push("charts: not an array, using defaults");
    return Array.from({ length: SLOT_COUNT }, (_, slot) => createDefaultChart(slot));
  }
  if (input.length > SLOT_COUNT) warnings.push(`charts: ${input.length - SLOT_COUNT} extra slot(s) beyond ${SLOT_COUNT} dropped`);
  return Array.from({ length: SLOT_COUNT }, (_, slot) => normalizeChart(input[slot], slot, warnings));
}

function normalizeCustomScripts(value, warnings) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return invalid(warnings, "customIndicatorScripts", value, []);
  const out = [];
  const ids = new Set();
  value.forEach((item, index) => {
    const path = `customIndicatorScripts[${index}]`;
    const cloned = isPlainObject(item) ? cloneJson(item) : { ok: false };
    const script = cloned.ok ? cloned.value : null;
    if (!script || typeof script.id !== "string" || !script.id || typeof script.source !== "string" || !script.source) {
      warnings.push(`${path}: script requires string id and source, dropped`);
      return;
    }
    if (ids.has(script.id)) { warnings.push(`${path}: duplicate id ${JSON.stringify(script.id)}, dropped`); return; }
    ids.add(script.id);
    out.push(script);
  });
  return out;
}

function normalizeAlertLog(value, warnings) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return invalid(warnings, "scriptAlertLog", value, []);
  const out = [];
  value.forEach((item, index) => {
    const cloned = isPlainObject(item) ? cloneJson(item) : { ok: false };
    if (cloned.ok) out.push(cloned.value);
    else warnings.push(`scriptAlertLog[${index}]: entry is not an object, dropped`);
  });
  if (out.length > SCRIPT_ALERT_LOG_LIMIT) warnings.push(`scriptAlertLog: trimmed to newest ${SCRIPT_ALERT_LOG_LIMIT} entries`);
  return out.slice(0, SCRIPT_ALERT_LOG_LIMIT);
}

function normalizeSavedAt(value, warnings) {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) return value;
  return invalid(warnings, "savedAt", value, null);
}

/**
 * Gives every drawing a workspace-unique id and makes nextDrawingId larger
 * than any numeric `drawing-N` id so new drawings never collide.
 */
function reconcileDrawingIds(charts, requestedNextId, warnings) {
  let maxNumeric = 0;
  for (const chart of charts) {
    for (const drawing of chart.drawings) {
      const match = typeof drawing.id === "string" ? DRAWING_ID_PATTERN.exec(drawing.id) : null;
      if (match) maxNumeric = Math.max(maxNumeric, Number(match[1]));
    }
  }
  let nextId = requestedNextId;
  if (nextId <= maxNumeric) {
    warnings.push(`nextDrawingId: ${nextId} collides with existing drawings, advanced to ${maxNumeric + 1}`);
    nextId = maxNumeric + 1;
  }
  const seen = new Set();
  charts.forEach((chart, slot) => {
    chart.drawings.forEach((drawing, index) => {
      if (typeof drawing.id !== "string" || !drawing.id || seen.has(drawing.id)) {
        const replacement = `drawing-${nextId++}`;
        warnings.push(`charts[${slot}].drawings[${index}]: ${drawing.id === undefined ? "missing" : "duplicate or invalid"} id, assigned ${replacement}`);
        drawing.id = replacement;
      }
      seen.add(drawing.id);
    });
  });
  return nextId;
}

const WORKSPACE_KEYS = new Set(["preferences", "layout", "charts", "nextDrawingId", "customIndicatorScripts", "scriptAlertLog", "savedAt"]);

/**
 * Validates a v1 workspace field by field. Invalid fields fall back to their
 * defaults independently; unknown JSON-safe fields are preserved.
 * Never throws for any input.
 *
 * @returns {{ workspace: Record<string, unknown>, warnings: string[] }}
 */
export function normalizeWorkspace(input) {
  const warnings = [];
  const defaults = createDefaultWorkspace();
  try {
    if (!isPlainObject(input)) {
      if (input !== undefined) warnings.push("workspace: not an object, using defaults");
      return { workspace: defaults, warnings };
    }
    const charts = normalizeCharts(input.charts, warnings);
    const requestedNextId = input.nextDrawingId === undefined
      ? defaults.nextDrawingId
      : Number.isInteger(input.nextDrawingId) && input.nextDrawingId >= 1
        ? input.nextDrawingId
        : invalid(warnings, "nextDrawingId", input.nextDrawingId, defaults.nextDrawingId);
    const workspace = {
      preferences: normalizePreferences(input.preferences, defaults.preferences, warnings),
      layout: normalizeLayout(input.layout, defaults.layout, warnings),
      charts,
      nextDrawingId: reconcileDrawingIds(charts, requestedNextId, warnings),
      customIndicatorScripts: normalizeCustomScripts(input.customIndicatorScripts, warnings),
      scriptAlertLog: normalizeAlertLog(input.scriptAlertLog, warnings),
      savedAt: normalizeSavedAt(input.savedAt, warnings),
    };
    copyUnknown(input, WORKSPACE_KEYS, workspace, "workspace", warnings);
    return { workspace, warnings };
  } catch (error) {
    warnings.push(`workspace: unexpected validation error (${error?.message ?? error}), using defaults`);
    return { workspace: createDefaultWorkspace(), warnings };
  }
}
