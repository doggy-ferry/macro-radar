const MINUTE = 60_000;
const DAY = 86_400_000;
// UTC-offset transitions happen on 15-minute boundaries in every IANA zone,
// so the offset can be cached per 15-minute bucket.
const OFFSET_BUCKET = 15 * MINUTE;

const formatters = new Map();

function formatterFor(timeZone) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", second: "numeric",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * UTC offset of `timeZone` at `time`, in milliseconds (local - UTC).
 * @param {Intl.DateTimeFormat} formatter
 * @param {number} time
 */
function offsetAt(formatter, time) {
  const wholeSecond = Math.floor(time / 1000) * 1000;
  const parts = {};
  for (const part of formatter.formatToParts(wholeSecond)) parts[part.type] = part.value;
  const localAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return localAsUtc - wholeSecond;
}

/**
 * Creates a function mapping bar time to an integer session key. Bars with the
 * same key belong to the same session. A session starts at
 * `sessionStartMinute` local wall-clock minutes after midnight in `timeZone`.
 * @param {string} timeZone Validated IANA zone.
 * @param {number} sessionStartMinute 0..1439.
 * @returns {(time: number) => number}
 */
export function createSessionKeyFn(timeZone, sessionStartMinute) {
  const formatter = formatterFor(timeZone);
  const offsets = new Map();
  const shift = sessionStartMinute * MINUTE;
  return (time) => {
    const bucket = Math.floor(time / OFFSET_BUCKET);
    let offset = offsets.get(bucket);
    if (offset === undefined) {
      offset = offsetAt(formatter, bucket * OFFSET_BUCKET);
      offsets.set(bucket, offset);
    }
    return Math.floor((time + offset - shift) / DAY);
  };
}
