import { normalizeAsOf, readBarsAsOf } from "./bars.js";
import { DEFINITIONS } from "./definitions.js";
import { IndicatorError } from "./errors.js";
import { normalizeParams } from "./params.js";
import { padTo } from "./series.js";

export { IndicatorError } from "./errors.js";

/**
 * @typedef {Object} IndicatorResult
 * @property {import("../model/types.js").IndicatorPlot[]} plots
 * @property {{ type: string, params: Readonly<Record<string, number|string>>, warmup: number, plotWarmup: Record<string, number>, barsUsed: number }} metadata
 *   `warmup` is the nominal number of leading null bars before every plot has
 *   a value; `barsUsed` is the number of bars at or before `asOf`.
 */

/**
 * Computes an indicator over the full available history up to `asOf`.
 *
 * - Every plot array has the same length as `bars`.
 * - Values that are not yet defined (warm-up, bars after `asOf`, or undefined
 *   math such as VWAP with zero volume) are `null`.
 * - OHLCV of bars after `asOf` is never read.
 * - Inputs are not mutated.
 *
 * @param {string} type Registered type, e.g. "SMA".
 * @param {Record<string, unknown>|undefined} params
 * @param {import("../model/types.js").Bar[]} bars Strictly ascending by time.
 * @param {{ asOf?: number|null }} [options]
 * @returns {IndicatorResult}
 * @throws {IndicatorError}
 */
export function computeIndicator(type, params, bars, options = {}) {
  const definition = typeof type === "string" && Object.hasOwn(DEFINITIONS, type) ? DEFINITIONS[type] : null;
  if (!definition) throw new IndicatorError("UNKNOWN_TYPE", `unknown indicator type "${type}"`, { type });
  const normalized = normalizeParams(definition.params, params);
  definition.check?.(normalized);
  const asOf = normalizeAsOf(options?.asOf);
  const columns = readBarsAsOf(bars, asOf);
  const computed = definition.compute(columns, normalized);
  const plotWarmup = definition.warmup(normalized);
  const plots = definition.plotKeys(normalized).map((key) => ({ key, values: padTo(computed[key], columns.length) }));
  return {
    plots,
    metadata: {
      type: definition.type,
      params: normalized,
      warmup: Math.max(...Object.values(plotWarmup)),
      plotWarmup,
      barsUsed: columns.count,
    },
  };
}

/**
 * Describes registered indicators with their parameter defaults, for UI menus.
 * @returns {{ type: string, name: string, overlay: boolean, defaults: Record<string, number|string>, plotKeys: string[] }[]}
 */
export function listIndicators() {
  return Object.values(DEFINITIONS).map(describe);
}

/**
 * @param {string} type
 * @returns {ReturnType<typeof describe>|null}
 */
export function getIndicatorDefinition(type) {
  return typeof type === "string" && Object.hasOwn(DEFINITIONS, type) ? describe(DEFINITIONS[type]) : null;
}

function describe(definition) {
  const defaults = normalizeParams(definition.params, {});
  return {
    type: definition.type,
    name: definition.name,
    overlay: definition.overlay,
    defaults: { ...defaults },
    plotKeys: definition.plotKeys(defaults),
  };
}
