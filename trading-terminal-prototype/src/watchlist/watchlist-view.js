/**
 * Northstar watchlist view helpers.
 *
 * app.js 与 watchlist.js 之间的纯逻辑桥接：从品种 catalog 提取可持久化元数据、
 * 构建批量报价请求、在请求返回时按“当前”成员过滤报价，以及生成转义后的行 HTML。
 * 模块无 DOM、存储、时钟、网络或控制台访问。
 */

import { normalizeWatchlistEntry } from "./watchlist.js";

const METADATA_FIELDS = ["code", "providerCode", "name", "exchange", "type", "aliases"];

/** HTML 文本与属性值转义；所有远程元数据进入 innerHTML 前都必须经过它。 */
export function escapeWatchlistHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

/**
 * 从 catalog / 搜索结果中只挑选品种元数据并严格校验。
 * price、change、previousClose 等报价字段永远不会进入返回值（也不会被持久化）。
 * name 缺失时回退为 code，exchange 缺失时回退为 "US"（与 catalog 默认一致）。
 * 校验失败时抛出 WatchlistError。
 */
export function watchlistEntryFromSymbol(item) {
  const picked = {};
  for (const field of METADATA_FIELDS) {
    const value = item?.[field];
    if (typeof value === "string" && value.trim()) picked[field] = value;
  }
  if (!picked.name && picked.code) picked.name = picked.code;
  if (!picked.exchange) picked.exchange = "US";
  return normalizeWatchlistEntry(picked);
}

/**
 * 批量报价请求的 provider 代码列表；空列表返回 null，调用方此时不得发起请求。
 * @param {{ entries: readonly { code: string }[] }} watchlist
 * @param {(code: string) => string} providerFor
 */
export function watchlistQuoteRequest(watchlist, providerFor) {
  const entries = watchlist?.entries || [];
  if (!entries.length) return null;
  const providers = [];
  for (const entry of entries) {
    const provider = providerFor(entry.code);
    if (!providers.includes(provider)) providers.push(provider);
  }
  return providers;
}

/**
 * 把报价响应映射回“当前”成员。请求在途期间被移除的品种会被丢弃，
 * 因此迟到的响应不会让已删除的成员重新出现，也不会再更新它们的报价。
 * @param {{ entries: readonly { code: string }[] }} watchlist 响应到达时的成员
 * @param {readonly { symbol?: string }[]} quotes
 * @param {(code: string) => string} providerFor
 * @returns {{ code: string, quote: object }[]}
 */
export function selectWatchlistQuotes(watchlist, quotes, providerFor) {
  const byProvider = new Map();
  for (const entry of watchlist?.entries || []) {
    const provider = providerFor(entry.code);
    if (!byProvider.has(provider)) byProvider.set(provider, []);
    byProvider.get(provider).push(entry.code);
  }
  const accepted = [];
  for (const quote of Array.isArray(quotes) ? quotes : []) {
    if (!quote || typeof quote.symbol !== "string") continue;
    for (const code of byProvider.get(quote.symbol) || []) accepted.push({ code, quote });
  }
  return accepted;
}

const hasQuote = (item) => !item.quotePlaceholder && Number.isFinite(item.price);

/**
 * 单行 HTML。所有 catalog 文本都经过转义；没有真实报价时显示 “—” 而不是占位价格。
 * @param {{ code: string, name?: string, price?: number, change?: number, quotePlaceholder?: boolean }} item
 * @param {{ index: number, count: number, active: boolean, editing: boolean, flashClass?: string, formatPrice: (value: number) => string }} options
 */
export function watchlistRowHtml(item, { index, count, active, editing, flashClass = "", formatPrice }) {
  const code = escapeWatchlistHtml(item.code), name = escapeWatchlistHtml(item.name || item.code);
  const label = `<div><strong>${code}</strong><small>${name}</small></div>`;
  if (editing) {
    return `<div class="watchlist-row editing ${active ? "active" : ""}" data-symbol="${code}">${label}`
      + `<span class="watchlist-edit-actions">`
      + `<button type="button" data-watchlist-action="up" data-symbol="${code}" aria-label="上移 ${code}" title="上移"${index === 0 ? " disabled" : ""}>↑</button>`
      + `<button type="button" data-watchlist-action="down" data-symbol="${code}" aria-label="下移 ${code}" title="下移"${index === count - 1 ? " disabled" : ""}>↓</button>`
      + `<button type="button" data-watchlist-action="remove" data-symbol="${code}" aria-label="从自选列表移除 ${code}" title="移除">×</button>`
      + `</span></div>`;
  }
  const quoted = hasQuote(item), change = Number.isFinite(item.change) ? item.change : 0;
  const price = quoted ? escapeWatchlistHtml(formatPrice(item.price)) : "—";
  const changeHtml = quoted ? `<span class="${change >= 0 ? "positive" : "negative"}">${change >= 0 ? "+" : ""}${change.toFixed(2)}%</span>` : `<span>—</span>`;
  return `<button type="button" class="watchlist-row ${active ? "active" : ""} ${flashClass}" data-symbol="${code}"${active ? ' aria-current="true"' : ""}>${label}<span>${price}</span>${changeHtml}</button>`;
}

for (const fn of [escapeWatchlistHtml, watchlistEntryFromSymbol, watchlistQuoteRequest, selectWatchlistQuotes, watchlistRowHtml]) Object.freeze(fn);
