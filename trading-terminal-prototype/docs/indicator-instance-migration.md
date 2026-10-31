# Indicator instance migration package

Status: implementation-ready specification. This document does not change runtime behavior.

## Why this package exists

The current browser shell uses an indicator definition id as both the calculation type and the chart object identity:

- chart order is `activeIds: string[]`;
- settings are `settingsById[definitionId]`;
- pane membership and visibility live inside that one settings object;
- templates reject a repeated `definitionId`.

That model cannot represent two independently configured copies of the same MA, RSI, or custom script. Adding a UI "duplicate" action before changing identity would overwrite settings and would not survive refresh, chart-slot exchange, or template application.

The migration therefore introduces a stable instance id before any new UI action.

## Target model

Version 1 of the instance collection is intentionally small and preserves the existing settings payload byte-for-byte:

```js
{
  version: 1,
  instances: [{
    id: "indicator-instance-uuid",
    definitionId: "MA20",
    name: "MA 20",
    settings: {
      period: 20,
      color: "#f3b23f",
      width: 1.5,
      visible: true,
      pane: "main",
      subPane: "pane-MA20"
    }
  }]
}
```

`id` is object identity. `definitionId` selects the built-in or custom calculation. `name` is the user-editable instance label. `settings` remains an opaque JSON-safe object for the first migration, including future fields. Splitting inputs, styles, and visibility into separate persisted objects is a later schema migration; doing both at once would make rollback and compatibility unnecessarily risky.

## Package A — Claude-owned pure domain module

Allowed files:

- `src/indicators/indicator-instances.js` (new)
- `tests/indicators/indicator-instances.test.js` (new)
- `docs/contracts.md` only if an exported contract needs clarification

Do not edit `app.js`, HTML, CSS, storage schema, templates, alert code, rendering code, or existing indicator calculations in Package A.

Required exports:

```js
INDICATOR_INSTANCE_VERSION
INDICATOR_INSTANCE_LIMITS
INDICATOR_INSTANCE_ERRORS
IndicatorInstanceError

createIndicatorInstance(input)
normalizeIndicatorInstance(value)
createIndicatorInstanceCollection(instances = [])
normalizeIndicatorInstanceCollection(value)

addIndicatorInstance(collection, instance)
duplicateIndicatorInstance(collection, sourceId, input)
renameIndicatorInstance(collection, id, name)
replaceIndicatorInstanceSettings(collection, id, settings)
removeIndicatorInstance(collection, id)
moveIndicatorInstance(collection, id, toIndex)
getIndicatorInstance(collection, id)
listIndicatorInstances(collection)

migrateLegacyIndicatorState(activeIds, settingsByDefinitionId, definitionsById)
serializeIndicatorInstanceCollection(collection)
```

Behavior requirements:

1. All successful results are detached, deeply frozen, deterministic, and do not mutate inputs.
2. Duplicate `instance.id` values are rejected; duplicate `definitionId` values are valid.
3. A duplicate receives a caller-supplied new id, copies the complete settings payload, and is inserted immediately after its source unless an explicit valid index is supplied.
4. Names are trimmed, non-empty, and at most 80 Unicode code units. Duplicate names are allowed.
5. Settings accept only bounded JSON-safe data. Reject accessors, proxies, cycles, unsafe keys, non-finite numbers, lone surrogates, and oversize payloads without invoking hostile getters.
6. Capacity is 100 instances per chart. Validate capacity before traversing an oversized hostile array.
7. Unknown safe settings fields round-trip unchanged.
8. `migrateLegacyIndicatorState` preserves `activeIds` order, skips unavailable definitions with explicit warnings, merges definition defaults with legacy settings without mutating either, and emits deterministic ids in the reserved form `legacy:<definitionId>`. Legacy input rejects duplicate definition ids because schema 0 could never represent them safely.
9. Migration must not read browser globals, storage, time, randomness, DOM, bars, symbol, timeframe, or chart slot.
10. Serialization is canonical so equal logical content produces equal bytes.

Acceptance tests must cover:

- three instances sharing one `definitionId` with independent names and settings;
- duplicate, rename, settings replacement, remove, and reorder without reference sharing;
- deterministic legacy migration and exact order preservation;
- unavailable definitions reported rather than fabricated;
- future settings fields retained;
- hostile getters/proxies/prototype keys/cycles/sparse arrays rejected;
- size, depth, string, name, id, and collection limits;
- frozen results and input immutability;
- canonical serialization and replay determinism.

Package A is complete only after the targeted test file and the full JavaScript suite pass and Claude reports a focused commit.

## Package B — template and workspace compatibility

Start only after Package A is integrated.

Claude-owned pure files:

- upgrade `src/indicators/indicator-templates.js` and its tests to a version that stores ordered instance snapshots (`definitionId`, `name`, complete `settings`) and permits repeated definitions;
- add backward normalization for current version-1 templates, assigning a fresh instance id only when applying a legacy template;
- extend `src/storage/schema.js`, `src/storage/validate.js`, `src/storage/legacy.js`, and matching tests with an `indicatorInstances` chart field while retaining legacy `indicators` / `indicatorSettings` as read compatibility;
- keep corrupt-field fallback independent and preserve unknown safe fields.

The canonical workspace must not write two competing representations after cutover. Legacy keys remain readable for migration, but the browser shell chooses one canonical instance representation for new writes.

High-risk tests:

- a v1 template still applies after upgrade;
- a v2 template restores two copies of MA with different periods and panes;
- applying the same template twice creates detached instance identities;
- four chart slots remain isolated;
- staged-write recovery and corrupt canonical fallback still pass;
- custom-script definitions missing from the catalog are skipped with warnings;
- no symbol, timeframe, bars, drawings, alerts, or viewport leak into a template.

## Codex-owned integration after Packages A and B

Codex changes only the browser shell and presentation files:

- adapt `indicatorStateForSlot` and renderer lookups from definition id to instance id plus `definitionId`;
- keep the calculation cache keyed by definition, settings, series identity, and data version, never by display name;
- make Add create a new instance every time instead of toggling the definition;
- add duplicate and rename to the indicator row/object tree more menu;
- route settings, visibility, pane movement, ordering, script alerts, deletion, and drag/drop through instance ids;
- update template capture/apply UI and chart-slot exchange;
- retain per-slot persistence and run browser smoke tests for duplicate MA, refresh, layout switch, slot exchange, template round-trip, and deletion of only one copy.

Codex must not silently collapse instances with `Set`, because the current startup cleanup does exactly that for definition ids. The old cleanup runs only before migration; the new instance collection validates unique instance ids while allowing repeated definitions.

## Rollout and rollback

1. Land Package A with no browser wiring and no behavior change.
2. Land Package B with compatibility tests but keep the shell on the old model until the integration commit is ready.
3. Cut the shell over in one scoped integration commit and run the golden workflow.
4. Do not delete legacy localStorage keys during the first release. A rollback must still be able to start from the old representation.
5. After one stable release, add an explicit cleanup migration rather than deleting legacy data opportunistically.

## Browser acceptance for the completed migration

1. Add MA three times; set periods 10, 20, and 50, with independent colors and names.
2. Put one MA on the main chart, one in a new sub-pane, and merge the third into that sub-pane.
3. Hide and delete only one copy; the other two remain unchanged.
4. Save a template, apply it to another chart slot and another symbol, and verify all three instances, order, names, settings, pane structure, and visibility.
5. Refresh, switch layouts, exchange main/subchart, and refresh again; instance ids and settings remain stable and chart slots do not leak.
6. Existing users' current MA/RSI/MACD/VOL setup migrates once without visible changes.
7. Full JavaScript and Python suites pass with no console errors.
