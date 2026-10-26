# Northstar Technical Collaboration Rules

## Scope

- Work only on the Northstar TradingView-like local charting application in this repository.
- Keep all discussion and output limited to software architecture, source code, UI interaction, testing, performance, market-data adapters, indicators, scripting, alerts, charting, documentation, and defect reports.
- Do not introduce unrelated conversation or research. Do not browse external sites unless the assigned technical task explicitly requires current documentation.
- Do not read or modify files outside this repository unless the user explicitly authorizes the exact path and purpose.
- Do not inspect credentials, browser data, personal documents, `.env` files, API keys, cookies, or account information.
- Do not create accounts, send messages, publish, purchase, upload, install software, or change permissions unless the user explicitly requests that exact action.

## Product direction

- Read `NORTHSTAR_TR80_ROADMAP.md` before planning substantial work.
- Preserve the established dark professional chart-terminal design. Do not add chart-center symbol/timeframe watermarks.
- Optimize frequent chart workflows before adding rarely used tools.
- Never represent simulated, delayed, or fallback data as real-time data. Keep source and delay status visible.
- Indicator calculations must use full available history before slicing the visible viewport.
- Scripts, indicators, replay, and backtests must never read future data.
- State for different chart slots, symbols, timeframes, panes, and drawings must remain isolated unless explicit linking is enabled.

## Coordination with Codex

- Codex is the integration owner. Claude handles only a bounded task with explicit files, interfaces, and acceptance criteria.
- Do not edit a file assigned to another active task. Do not make opportunistic refactors outside the assigned scope.
- Prefer a separate Git branch or worktree for Claude tasks. Never overwrite or revert existing uncommitted user or Codex changes.
- Before implementation, state the intended files and interface changes. If the task would require crossing an assigned boundary, stop and report the dependency.
- On completion, report: files changed, behavior added, checks run, test results, remaining risks, and the commit hash when applicable.

## Engineering rules

- Preserve user data and localStorage compatibility. Any schema change needs a versioned migration and corruption fallback.
- Keep rendering, data, indicators, scripts, drawings, alerts, workspace state, and UI concerns in separate modules as the architecture is split.
- Avoid repeated full-history calculations during redraw. Cache by source, parameters, symbol, timeframe, and data version.
- Keep pointer interaction responsive; expensive indicator and script work should ultimately run outside the rendering path.
- Add deterministic tests for calculations, parsing, time coordinates, storage migration, and any bug fixed.
- Use explicit error states. Do not silently fabricate success, market events, or unavailable data.
- Do not delete or replace working functionality merely to simplify an implementation.

## Current local checks

- JavaScript syntax: `node --check app.js`
- Python syntax: `python -m py_compile server.py`
- Local preview: `python server.py`
- Preview URL: `http://127.0.0.1:4173`
- Stop any preview server started for testing before handing the task back.

Communicate with the user in Chinese. Keep code identifiers and technical protocol names in their original form.
