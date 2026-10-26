/**
 * @typedef {Object} Bar
 * @property {number} time Epoch milliseconds.
 * @property {number} open
 * @property {number} high
 * @property {number} low
 * @property {number} close
 * @property {number} volume
 */

/**
 * @typedef {Object} IndicatorInstance
 * @property {string} id Stable instance id, distinct from the indicator type.
 * @property {string} type Calculation type such as SMA, RSI, or MACD.
 * @property {Record<string, unknown>} params
 * @property {Record<string, unknown>} styles
 * @property {string} pane
 * @property {boolean} visible
 */

/**
 * @typedef {Object} IndicatorPlot
 * @property {string} key
 * @property {(number|null)[]} values
 */

/**
 * @typedef {Object} StorageLike
 * @property {(key: string) => string|null} getItem
 * @property {(key: string, value: string) => void} setItem
 * @property {(key: string) => void} removeItem
 */

/**
 * @typedef {Object} WorkspaceLoadResult
 * @property {number} version
 * @property {Record<string, unknown>} workspace
 * @property {string[]} warnings
 */

export {};
