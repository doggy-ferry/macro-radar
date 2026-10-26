import { IndicatorError } from "./errors.js";

export const MAX_LENGTH = 5000;

/**
 * @typedef {{ kind: "int", default: number, min: number, max: number }
 *   | { kind: "number", default: number, min: number, max: number }
 *   | { kind: "enum", default: string, values: readonly string[] }
 *   | { kind: "timeZone", default: string }} ParamSpec
 */

export const intParam = (defaultValue, min = 1, max = MAX_LENGTH) => ({ kind: "int", default: defaultValue, min, max });
export const numberParam = (defaultValue, min, max) => ({ kind: "number", default: defaultValue, min, max });
export const enumParam = (defaultValue, values) => ({ kind: "enum", default: defaultValue, values: Object.freeze([...values]) });
export const timeZoneParam = (defaultValue) => ({ kind: "timeZone", default: defaultValue });

const fail = (param, message, value) => {
  throw new IndicatorError("INVALID_PARAM", `${param}: ${message}`, { param, value });
};

function isValidTimeZone(value) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * Applies defaults and validates params against a spec. Unknown keys, wrong
 * types, and out-of-range values throw; nothing is silently rounded or clamped.
 * @param {Record<string, ParamSpec>} spec
 * @param {unknown} params
 * @returns {Readonly<Record<string, number|string>>}
 */
export function normalizeParams(spec, params) {
  if (params === undefined || params === null) params = {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw new IndicatorError("INVALID_PARAM", "params must be an object", { value: params });
  }
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(spec, key)) fail(key, "unknown parameter", params[key]);
  }
  const out = {};
  for (const [key, rule] of Object.entries(spec)) {
    const value = params[key] === undefined ? rule.default : params[key];
    switch (rule.kind) {
      case "int":
        if (typeof value !== "number" || !Number.isInteger(value)) fail(key, "must be an integer", value);
        if (value < rule.min || value > rule.max) fail(key, `must be between ${rule.min} and ${rule.max}`, value);
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) fail(key, "must be a finite number", value);
        if (value < rule.min || value > rule.max) fail(key, `must be between ${rule.min} and ${rule.max}`, value);
        break;
      case "enum":
        if (!rule.values.includes(value)) fail(key, `must be one of ${rule.values.join(", ")}`, value);
        break;
      case "timeZone":
        if (typeof value !== "string" || !isValidTimeZone(value)) fail(key, "must be a valid IANA time zone", value);
        break;
    }
    out[key] = value;
  }
  return Object.freeze(out);
}
