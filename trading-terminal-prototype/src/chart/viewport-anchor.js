function barTime(bar) {
  const value = bar?.time instanceof Date ? bar.time.getTime() : bar?.time;
  return Number.isFinite(value) ? value : null;
}

function lowerBoundByTime(bars, target) {
  let low = 0;
  let high = bars.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (barTime(bars[middle]) < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

/**
 * Captures a viewport using the first visible bar's time instead of its array
 * index. This lets an older history page be prepended without moving the chart
 * away from the candles the user was inspecting.
 */
export function captureViewportAnchor(bars, view) {
  if (!Array.isArray(bars) || !bars.length || !view || !Number.isFinite(view.start) || !Number.isFinite(view.end)) return null;
  const width = Math.max(0, view.end - view.start);
  const index = Math.max(0, Math.min(bars.length - 1, Math.floor(view.start)));
  const time = barTime(bars[index]);
  if (time === null) return null;
  return Object.freeze({ time, offset: view.start - index, width });
}

/**
 * Restores a captured viewport against a changed, ascending bar collection.
 * Exact timestamps are preferred. If a data source removed the anchor candle,
 * the first later candle is used so the result stays deterministic.
 */
export function restoreViewportAnchor(bars, anchor) {
  if (!Array.isArray(bars) || !bars.length || !anchor || !Number.isFinite(anchor.time) || !Number.isFinite(anchor.offset) || !Number.isFinite(anchor.width)) return null;
  const index = Math.min(bars.length - 1, lowerBoundByTime(bars, anchor.time));
  const start = index + anchor.offset;
  return Object.freeze({ start, end: start + Math.max(0, anchor.width) });
}

