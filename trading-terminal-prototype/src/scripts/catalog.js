/**
 * Authoritative completion catalog for Northstar Script as currently executed
 * by `compileCustomScript` / `resolveScriptExpression` in app.js.
 *
 * Only list what the runtime really accepts. When the runtime gains a
 * statement, function, input form or plot style, add it here and the
 * consistency test in tests/scripts/catalog.test.js will confirm the match.
 *
 * Entry fields:
 * - label:      identifier matched against the typed prefix.
 * - kind:       one of COMPLETION_KINDS.
 * - insertText: text that replaces the identifier at the caret.
 * - caret:      caret offset inside insertText after insertion.
 * - signature:  one-line usage shown in the popup and the parameter hint.
 * - doc:        concise Chinese description.
 * - parameters: for callables, ordered parameters. `named: true` means the
 *               runtime reads it as `name=value` rather than by position.
 * - callable:   true when insertText opens a call (`name(`).
 */

export const COMPLETION_KINDS = Object.freeze({
  statement: "statement",
  input: "input",
  series: "series",
  function: "function",
  style: "style",
  frequency: "frequency",
  confirmation: "confirmation",
  boolean: "boolean",
  variable: "variable",
  parameter: "parameter",
});

const param = (name, doc, options = {}) => Object.freeze({ name, doc, optional: Boolean(options.optional), named: Boolean(options.named), display: options.display || (options.named ? `${name}=` : name) });

function callable(kind, label, parameters, doc, options = {}) {
  const insertText = options.insertText || `${label}()`;
  const signature = `${label}(${parameters.map((item) => item.optional && !item.named ? `${item.display}?` : item.display).join(", ")})`;
  return Object.freeze({ label, kind, insertText, caret: options.caret ?? label.length + 1, signature, doc, parameters: Object.freeze(parameters), callable: true });
}

function value(kind, label, doc, signature = label, insertText = label) {
  return Object.freeze({ label, kind, insertText, caret: insertText.length, signature, doc, parameters: Object.freeze([]), callable: false });
}

const SOURCE = param("source", "输入序列，如 close 或已赋值的变量");
const LENGTH = param("length", "周期，必须为 ≥ 1 的数字");
const CONDITION = param("condition", "布尔条件序列");

export const SCRIPT_STATEMENTS = Object.freeze([
  callable("statement", "indicator", [
    param("title", "指标标题字符串，最长 40 字符"),
    param("overlay", "true 叠加在主图，false 显示在副图；默认 true", { named: true, optional: true, display: "overlay=true|false" }),
  ], "声明指标标题与显示位置（主图/副图）", { insertText: 'indicator("")', caret: 'indicator("'.length }),
  callable("statement", "plot", [
    param("series", "要绘制的数值序列"),
    param("color", "颜色 \"#RRGGBB\" 或颜色输入变量；缺省按顺序取色", { optional: true }),
    param("width", "线宽 0.5～5，默认 1.5", { optional: true }),
    param("style", "\"line\" | \"dashed\" | \"stepline\" | \"area\" | \"histogram\"，默认 \"line\"", { optional: true }),
  ], "绘制一条输出序列；脚本至少需要一条 plot"),
  callable("statement", "signal", [
    param("condition", "布尔条件序列，为真时标记信号"),
    param("label", "信号文字，最长 12 字符，默认 \"信号\"", { optional: true }),
    param("direction", "\"up\" 看多信号（默认），\"down\" 看空信号", { optional: true }),
    param("color", "颜色 \"#RRGGBB\" 或颜色输入变量", { optional: true }),
  ], "在条件为真的 K 线上标记买卖信号"),
  callable("statement", "alertcondition", [
    param("condition", "布尔条件序列，为真时触发本地告警"),
    param("title", "告警标题，最长 40 字符", { optional: true }),
    param("message", "告警内容，最长 120 字符；默认同标题", { optional: true }),
    param("frequency", '"once" | "every_trigger" | "once_per_bar"；默认每根 K 线一次', { optional: true }),
    param("confirmation", '"immediate" | "bar_close"；默认立即判断', { optional: true }),
  ], "定义带持久化去重状态的本地告警条件"),
]);

export const SCRIPT_INPUTS = Object.freeze([
  callable("input", "input", [
    param("label", "设置面板中显示的名称"),
    param("defval", "默认数值"),
    param("min", "最小值，默认 -100000", { named: true, optional: true }),
    param("max", "最大值，默认 100000", { named: true, optional: true }),
    param("step", "步长，默认 1", { named: true, optional: true }),
  ], "数值参数输入；只能作为赋值右侧整体使用"),
  callable("input", "input.bool", [
    param("label", "设置面板中显示的名称"),
    param("defval", "默认值 true 或 false"),
  ], "布尔开关参数输入；只能作为赋值右侧整体使用"),
  callable("input", "input.color", [
    param("label", "设置面板中显示的名称"),
    param("defval", "默认颜色 \"#RRGGBB\"，无效时为 #6d8dff"),
  ], "颜色参数输入；只能作为赋值右侧整体使用"),
]);

export const SCRIPT_SERIES = Object.freeze([
  value("series", "open", "当前 K 线开盘价序列"),
  value("series", "high", "当前 K 线最高价序列"),
  value("series", "low", "当前 K 线最低价序列"),
  value("series", "close", "当前 K 线收盘价序列"),
  value("series", "volume", "当前 K 线成交量序列"),
  value("series", "hl2", "(最高价 + 最低价) / 2"),
  value("series", "ohlc4", "(开 + 高 + 低 + 收) / 4"),
]);

export const SCRIPT_FUNCTIONS = Object.freeze([
  callable("function", "sma", [SOURCE, LENGTH], "简单移动平均"),
  callable("function", "ema", [SOURCE, LENGTH], "指数移动平均"),
  callable("function", "rsi", [SOURCE, LENGTH], "相对强弱指数（0～100）"),
  callable("function", "highest", [SOURCE, LENGTH], "最近 length 根的最高值"),
  callable("function", "lowest", [SOURCE, LENGTH], "最近 length 根的最低值"),
  callable("function", "stdev", [SOURCE, LENGTH], "最近 length 根的总体标准差"),
  callable("function", "sum", [SOURCE, LENGTH], "最近 length 根的滚动总和"),
  callable("function", "wma", [SOURCE, LENGTH], "线性加权移动平均，越近的 K 线权重越高"),
  callable("function", "rma", [SOURCE, LENGTH], "Wilder 平滑移动平均"),
  callable("function", "variance", [SOURCE, LENGTH], "最近 length 根的总体方差"),
  callable("function", "mom", [SOURCE, LENGTH], "与 length 根之前数值的差"),
  callable("function", "roc", [SOURCE, LENGTH], "相对 length 根之前数值的百分比变化"),
  callable("function", "tr", [], "真实波幅；使用当前图表的 high、low、close"),
  callable("function", "atr", [LENGTH], "真实波幅的 Wilder 平滑平均"),
  callable("function", "barssince", [CONDITION], "距离条件最近一次为真的 K 线数量"),
  callable("function", "valuewhen", [
    CONDITION,
    SOURCE,
    param("occurrence", "取第几次最近出现，0 表示最近一次", { optional: true }),
  ], "返回条件为真时记录的数值，不读取未来 K 线"),
  callable("function", "nz", [
    SOURCE,
    param("replacement", "序列为 na 时使用的有限数值，默认 0", { optional: true }),
  ], "用指定数值替换 na，保留有效的 0"),
  callable("function", "change", [param("source", "输入序列；省略时为 close", { optional: true })], "与前一根的差值，首根为 na"),
  callable("function", "abs", [param("value", "数值序列")], "绝对值"),
  callable("function", "crossover", [param("a", "上穿的一方"), param("b", "被上穿的一方")], "a 本根 > b 且前一根 a ≤ b 时为真"),
  callable("function", "crossunder", [param("a", "下穿的一方"), param("b", "被下穿的一方")], "a 本根 < b 且前一根 a ≥ b 时为真"),
  callable("function", "when", [
    CONDITION,
    param("then", "条件为真时取的值"),
    param("else", "条件为假时取的值；省略时为 na", { optional: true }),
  ], "按条件逐根选择两个值之一"),
]);

/** Literal strings accepted by plot's 4th argument; inserted with quotes. */
export const SCRIPT_PLOT_STYLES = Object.freeze([
  value("style", "line", "实线（默认）", '"line"', '"line"'),
  value("style", "dashed", "虚线", '"dashed"', '"dashed"'),
  value("style", "stepline", "阶梯线", '"stepline"', '"stepline"'),
  value("style", "area", "面积", '"area"', '"area"'),
  value("style", "histogram", "柱状图", '"histogram"', '"histogram"'),
]);

/** Literal strings accepted by alertcondition's frequency and confirmation arguments. */
export const SCRIPT_ALERT_FREQUENCIES = Object.freeze([
  value("frequency", "once", "仅在这个告警第一次出现上升沿时触发", '"once"', '"once"'),
  value("frequency", "every_trigger", "每次条件由假变真时触发", '"every_trigger"', '"every_trigger"'),
  value("frequency", "once_per_bar", "每根 K 线最多触发一次（默认）", '"once_per_bar"', '"once_per_bar"'),
]);

export const SCRIPT_ALERT_CONFIRMATIONS = Object.freeze([
  value("confirmation", "immediate", "形成中的 K 线也立即判断（默认）", '"immediate"', '"immediate"'),
  value("confirmation", "bar_close", "只在 K 线确认收盘后判断", '"bar_close"', '"bar_close"'),
]);

export const SCRIPT_BOOLEANS = Object.freeze([
  value("boolean", "true", "布尔真"),
  value("boolean", "false", "布尔假"),
]);

export const SCRIPT_COMPLETION_CATALOG = Object.freeze([
  ...SCRIPT_STATEMENTS, ...SCRIPT_INPUTS, ...SCRIPT_SERIES, ...SCRIPT_FUNCTIONS, ...SCRIPT_PLOT_STYLES,
  ...SCRIPT_ALERT_FREQUENCIES, ...SCRIPT_ALERT_CONFIRMATIONS, ...SCRIPT_BOOLEANS,
]);

const CALLABLES = new Map(SCRIPT_COMPLETION_CATALOG.filter((entry) => entry.callable).map((entry) => [entry.label.toLowerCase(), entry]));

/** Callable catalog entry for a call name; case-insensitive like the runtime. Null when unsupported. */
export function findCallableEntry(name) {
  return typeof name === "string" ? CALLABLES.get(name.toLowerCase()) || null : null;
}
