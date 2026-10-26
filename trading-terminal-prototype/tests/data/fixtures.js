export const MINUTE = 60_000;
export const T0 = 1_793_000_000_000;

/** Valid bar at minute offset `i` from T0, with values derived from `close`. */
export function bar(i, close = 100 + i, volume = 1000 + i) {
  return { time: T0 + i * MINUTE, open: close - 1, high: close + 2, low: close - 2, close, volume };
}

export function bars(offsets) {
  return offsets.map((i) => bar(i));
}

export function times(list) {
  return list.map((b) => (b.time - T0) / MINUTE);
}

export function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}
