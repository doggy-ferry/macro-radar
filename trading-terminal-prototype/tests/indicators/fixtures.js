// Fixed, hand-written fixtures. No randomness so every run is identical.

export const START = Date.UTC(2026, 0, 5, 14, 30); // 2026-01-05T14:30:00Z
export const MINUTE = 60_000;

/** 40 closes with trends, reversals, and a flat stretch. */
export const CLOSES_40 = Object.freeze([
  100.0, 100.8, 101.5, 101.1, 102.4, 103.0, 102.2, 101.6, 102.9, 104.1,
  105.0, 104.6, 103.8, 103.8, 103.8, 102.5, 101.9, 102.7, 103.5, 104.8,
  106.2, 105.7, 107.1, 108.0, 107.4, 106.1, 105.5, 104.9, 105.8, 106.6,
  107.9, 109.2, 108.5, 107.7, 108.9, 110.3, 111.0, 110.2, 109.4, 110.8,
]);

export const VOLUMES_40 = Object.freeze([
  1200, 900, 1500, 1100, 2000, 1800, 1300, 950, 1600, 2100,
  2400, 1700, 1250, 0, 800, 1900, 1400, 1150, 1650, 2300,
  2600, 1850, 2200, 2500, 1750, 1950, 1350, 1050, 1450, 1600,
  2050, 2700, 1900, 1550, 1800, 2900, 3100, 2000, 1700, 2250,
]);

/**
 * Builds bars from closes. open = previous close, high/low wrap open/close.
 * @param {readonly number[]} closes
 * @param {{ start?: number, step?: number, volumes?: readonly number[] }} [options]
 */
export function makeBars(closes, { start = START, step = MINUTE, volumes } = {}) {
  return closes.map((close, i) => {
    const open = i === 0 ? close : closes[i - 1];
    return {
      time: start + i * step,
      open,
      high: Math.max(open, close) + 0.5,
      low: Math.min(open, close) - 0.5,
      close,
      volume: volumes ? volumes[i] : 1000,
    };
  });
}

export const BARS_40 = deepFreeze(makeBars(CLOSES_40, { volumes: VOLUMES_40 }));

export function deepFreeze(value) {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

/**
 * Wraps bars so that reading any OHLCV field of a bar after `asOf` throws, and
 * reading anything at all from a bar beyond the first future bar throws.
 * Returns the guarded array and a log of time reads on future bars.
 */
export function guardFuture(bars, asOf) {
  const futureTimeReads = [];
  const firstFuture = bars.findIndex((bar) => bar.time > asOf);
  const guarded = bars.map((bar, index) => {
    if (firstFuture === -1 || index < firstFuture) return bar;
    return new Proxy(bar, {
      get(target, prop) {
        if (index === firstFuture && prop === "time") {
          futureTimeReads.push(index);
          return target.time;
        }
        throw new Error(`future data read: bar ${index}.${String(prop)}`);
      },
    });
  });
  return { bars: guarded, futureTimeReads };
}

/** Values of a named plot. */
export function plot(result, key) {
  const found = result.plots.find((p) => p.key === key);
  if (!found) throw new Error(`missing plot ${key}`);
  return found.values;
}
