# Northstar module contracts

These contracts are the integration boundary between the browser shell and the
pure modules. The browser entry points are owned by Codex. Pure modules must not
read the DOM, browser globals, or ambient storage directly.

## Indicator instances

An indicator definition describes a calculation type. An indicator instance is
one configured copy on one chart.

```js
{
  id: "instance-uuid",
  type: "SMA",
  params: { length: 20, source: "close" },
  styles: { line: { color: "#f3b23f", width: 2 } },
  pane: "main",
  visible: true
}
```

`computeIndicator(type, params, bars, { asOf })` returns:

```js
{
  plots: [{ key: "value", values: [null, null, 101.25] }],
  metadata: { warmup: 2 }
}
```

- Output arrays have the same length as `bars`.
- Values before warm-up are `null`, never invented numeric placeholders.
- Calculations may only read bars at or before `asOf`.
- Instances with the same type have independent ids and settings.

## BarStore

Bars use ascending epoch milliseconds and finite OHLCV values:

```js
{ time: 1793000000000, open: 100, high: 103, low: 99, close: 102, volume: 1200 }
```

`BarStore.merge(bars)` returns `{ version, added, replaced, gaps }`.

- Equal timestamps are replaced by the newest valid bar.
- Invalid bars are rejected and reported; they are never silently fabricated.
- `slice({ from, to, asOf })` never exposes bars after `asOf`.
- Cache identity is `symbol|timeframe|session|adjust|dataVersion`.

## MarketSeriesRegistry

Pure registry owning one `BarStore` per series key; no network or browser access.

- `ensureSeries(identity, { timeframeMs })` returns the `seriesKey`; `timeframeMs`
  is required and must match an existing series (`TIMEFRAME_MISMATCH`).
- `beginRequest(key, mode)` → token; `applyResponse(token, { mode, bars, events?, metadata? })`.
  Modes: `history`, `refresh`, `prepend`. A newer request on the same mode,
  `invalidateRequests(key)`, `remove(key)`, or prior application makes the token
  stale; stale responses return `{ accepted: false, reason }` and change nothing.
- `merge(key, payload)` applies the same rules without a token.
- Metadata is shallow-merged; events dedupe by `id` (else `type`+`time`), last
  valid wins, sorted by time then type. Invalid bars/events are reported.
- `snapshot(key, { from, to, asOf })` returns frozen `{ key, identity, timeframeMs,
  version, barsVersion, bars, range, gaps, metadata, events }`; nothing after `asOf`.

## Workspace storage

`loadWorkspace(storage)` returns `{ version, workspace, warnings }` and never
throws. `storage` is an injected object implementing `getItem`, `setItem`, and
`removeItem`; pure modules never access `window.localStorage`.

- Current schema version: `1`.
- Existing `northstar.*` keys are treated as schema `0` and migrated once.
- One malformed value falls back independently without discarding valid data.
- Unknown fields are preserved when safe so later versions can round-trip them.
- Writes use a staged key before replacing the canonical workspace key.

## Rendering ownership

The render scheduler accepts dirty scopes (`main`, `subchart`, or chart slot).
Multiple requests in one animation frame coalesce into one render. Alert
evaluation, persistence, network access, and script compilation do not run from
the paint path.

## Collaboration boundary

- Codex owns `app.js`, `index.html`, `styles.css`, `server.py`, `src/app/**`,
  `src/chart/**`, and this contract.
- Claude Code owns assigned pure modules under `src/storage/**`,
  `src/indicators/**`, `src/data/**`, or `src/script/**`, plus matching tests.
- A task may expand its file list only after the integration owner approves it.
