/**
 * Pure helpers for custom indicator script version history and editor drafts.
 *
 * A saved script record keeps its legacy fields (id/title/overlay/source/
 * color/updatedAt) and gains an optional `versions` array, oldest first:
 *   { id: "v3", source, title, overlay, color, createdAt, label? }
 * Unknown record fields are carried through untouched. Every version entry and
 * versions array returned from this module is frozen, so callers cannot edit
 * history in place. Time is always injected (`now`) to keep results
 * deterministic.
 *
 * Drafts are device-local editor state stored one per localStorage key, so a
 * corrupt draft for one script cannot affect another.
 */

export const MAX_SCRIPT_VERSIONS = 30;
export const NEW_SCRIPT_DRAFT_ID = "__new__";
export const DRAFT_KEY_PREFIX = "northstar.scriptDraft.v1.";
export const MAX_LABEL_LENGTH = 60;
const DRAFT_SCHEMA = 1;
const VERSION_ID_PATTERN = /^v(\d+)$/;

function isPlainObject(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function finiteOr(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function cleanLabel(label) {
  if (typeof label !== "string") return "";
  return label.trim().slice(0, MAX_LABEL_LENGTH);
}

function freezeVersion({ id, source, title, overlay, color, createdAt, label }) {
  const version = { id, source, title, overlay, color, createdAt };
  if (label) version.label = label;
  return Object.freeze(version);
}

/** Material fields compared to decide whether a save creates a new version. */
function snapshotOf(input) {
  return {
    source: typeof input?.source === "string" ? input.source : "",
    title: typeof input?.title === "string" ? input.title : "",
    overlay: input?.overlay !== false,
    color: typeof input?.color === "string" ? input.color : "",
  };
}

export function isMaterialChange(previous, next) {
  const a = snapshotOf(previous), b = snapshotOf(next);
  return a.source !== b.source || a.title !== b.title || a.overlay !== b.overlay || a.color !== b.color;
}

/**
 * Returns a frozen, validated copy of a stored versions list. Entries without
 * a `vN` id or non-empty string source are dropped; duplicates keep the first.
 */
export function normalizeVersions(value) {
  if (!Array.isArray(value)) return Object.freeze([]);
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (!isPlainObject(item) || typeof item.id !== "string" || !VERSION_ID_PATTERN.test(item.id) || seen.has(item.id)) continue;
    if (typeof item.source !== "string" || !item.source) continue;
    seen.add(item.id);
    out.push(freezeVersion({ id: item.id, ...snapshotOf(item), createdAt: finiteOr(item.createdAt, 0), label: cleanLabel(item.label) }));
  }
  return Object.freeze(out);
}

function nextVersionId(versions) {
  let max = 0;
  for (const version of versions) max = Math.max(max, Number(VERSION_ID_PATTERN.exec(version.id)[1]));
  return `v${max + 1}`;
}

function capVersions(versions, max) {
  const limit = Math.max(1, Math.floor(finiteOr(max, MAX_SCRIPT_VERSIONS)));
  return versions.length > limit ? versions.slice(versions.length - limit) : versions;
}

/** Versions for display, newest first. */
export function listVersions(record) {
  return Object.freeze(normalizeVersions(record?.versions).slice().reverse());
}

export function findVersion(record, versionId) {
  return normalizeVersions(record?.versions).find((version) => version.id === versionId) || null;
}

/**
 * Builds the record for a newly saved script with its first version.
 * `fields` = { id, title, overlay, source, color }.
 */
export function createScriptRecord(fields, { now, label } = {}) {
  const createdAt = finiteOr(now, 0);
  const snapshot = snapshotOf(fields);
  const versions = Object.freeze([freezeVersion({ id: "v1", ...snapshot, createdAt, label: cleanLabel(label) })]);
  return { id: String(fields.id), ...snapshot, updatedAt: createdAt, versions };
}

/**
 * Applies a successful save to an existing record without mutating it.
 * Legacy records without history get a baseline version from their current
 * saved fields first, so the previously saved source is never lost. A new
 * version is appended only when source or material metadata changed.
 * Returns { record, created, version }.
 */
export function commitScriptSave(record, fields, { now, label, max = MAX_SCRIPT_VERSIONS } = {}) {
  const base = isPlainObject(record) ? record : {};
  const createdAt = finiteOr(now, 0);
  let versions = [...normalizeVersions(base.versions)];
  if (!versions.length && typeof base.source === "string" && base.source) {
    versions.push(freezeVersion({ id: "v1", ...snapshotOf(base), createdAt: finiteOr(base.updatedAt, createdAt), label: "" }));
  }
  const snapshot = snapshotOf(fields);
  const latest = versions.at(-1);
  let version = null;
  if (!latest || isMaterialChange(latest, snapshot)) {
    version = freezeVersion({ id: nextVersionId(versions), ...snapshot, createdAt, label: cleanLabel(label) });
    versions.push(version);
  }
  versions = Object.freeze(capVersions(versions, max));
  const next = { ...base, ...snapshot, updatedAt: version ? createdAt : finiteOr(base.updatedAt, createdAt), versions };
  if (typeof base.id === "string") next.id = base.id;
  return { record: next, created: Boolean(version), version };
}

export function draftStorageKey(scriptId) {
  return `${DRAFT_KEY_PREFIX}${scriptId || NEW_SCRIPT_DRAFT_ID}`;
}

/** Parses a stored draft; returns null for missing or corrupt data, never throws. */
export function parseDraft(raw) {
  if (typeof raw !== "string" || !raw) return null;
  let value;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!isPlainObject(value) || value.v !== DRAFT_SCHEMA || typeof value.source !== "string") return null;
  const savedAt = finiteOr(value.savedAt, NaN);
  if (!Number.isFinite(savedAt)) return null;
  return Object.freeze({ v: DRAFT_SCHEMA, source: value.source, savedAt });
}

export function serializeDraft(source, { now } = {}) {
  return JSON.stringify({ v: DRAFT_SCHEMA, source: String(source ?? ""), savedAt: finiteOr(now, 0) });
}

/**
 * A draft is restored only when it has content, differs from the saved
 * source, and was written after the last successful save.
 */
export function shouldRestoreDraft(draft, { savedSource = "", savedUpdatedAt = 0 } = {}) {
  if (!draft || !draft.source.trim()) return false;
  if (draft.source.trim() === String(savedSource).trim()) return false;
  return draft.savedAt > finiteOr(savedUpdatedAt, 0);
}

/** Storage wrappers: failures are reported as values, never thrown. */
export function readDraft(storage, scriptId) {
  try { return parseDraft(storage.getItem(draftStorageKey(scriptId))); } catch { return null; }
}

export function writeDraft(storage, scriptId, source, { now } = {}) {
  try { storage.setItem(draftStorageKey(scriptId), serializeDraft(source, { now })); return true; } catch { return false; }
}

export function clearDraft(storage, scriptId) {
  try { storage.removeItem(draftStorageKey(scriptId)); return true; } catch { return false; }
}
