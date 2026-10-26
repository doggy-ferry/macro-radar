import {
  CORRUPT_BACKUP_KEY,
  CURRENT_VERSION,
  SCHEMA_NAME,
  STAGED_KEY,
  WORKSPACE_KEY,
  createDefaultWorkspace,
} from "./schema.js";
import { isPlainObject, normalizeWorkspace } from "./validate.js";
import { readLegacyWorkspace } from "./legacy.js";

function isStorageLike(storage) {
  try {
    return Boolean(storage)
      && typeof storage.getItem === "function"
      && typeof storage.setItem === "function"
      && typeof storage.removeItem === "function";
  } catch {
    return false;
  }
}

function errorText(error) {
  try { return String(error?.message ?? error); } catch { return "unknown error"; }
}

function safeGet(storage, key, warnings) {
  try {
    const value = storage.getItem(key);
    if (value === null || value === undefined) return { ok: true, value: null };
    if (typeof value !== "string") { warnings?.push(`${key}: storage returned non-string value`); return { ok: true, value: null, invalid: true }; }
    return { ok: true, value };
  } catch (error) {
    warnings?.push(`${key}: read failed (${errorText(error)})`);
    return { ok: false, value: null };
  }
}

function safeSet(storage, key, value) {
  try { storage.setItem(key, value); return null; } catch (error) { return errorText(error); }
}

function safeRemove(storage, key) {
  try { storage.removeItem(key); return null; } catch (error) { return errorText(error); }
}

/**
 * Parses a stored envelope.
 * @returns {{ status: "missing"|"invalid"|"ok", raw?: string, reason?: string, envelope?: { version: number, revision: number, workspace: object } }}
 */
function readEnvelope(storage, key, warnings) {
  const read = safeGet(storage, key, warnings);
  if (!read.ok || read.invalid) return { status: "invalid", reason: "unreadable" };
  if (read.value === null) return { status: "missing" };
  const raw = read.value;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return { status: "invalid", raw, reason: "malformed JSON" }; }
  if (!isPlainObject(parsed)) return { status: "invalid", raw, reason: "envelope is not an object" };
  if (parsed.schema !== SCHEMA_NAME) return { status: "invalid", raw, reason: "unknown schema name" };
  if (!Number.isInteger(parsed.version) || parsed.version < 1) return { status: "invalid", raw, reason: `unsupported version ${JSON.stringify(parsed.version)}` };
  if (!isPlainObject(parsed.workspace)) return { status: "invalid", raw, reason: "workspace payload is not an object" };
  const revision = Number.isInteger(parsed.revision) && parsed.revision >= 0 ? parsed.revision : 0;
  return { status: "ok", raw, envelope: { version: parsed.version, revision, workspace: parsed.workspace } };
}

function serializeEnvelope(workspace, revision, now) {
  return JSON.stringify({ schema: SCHEMA_NAME, version: CURRENT_VERSION, revision, writtenAt: now, workspace });
}

/**
 * Writes `serialized` to the staged key, verifies it, then replaces the
 * canonical key and removes the staged copy. If the canonical write fails the
 * previous canonical value is left untouched.
 */
function commit(storage, serialized) {
  const stagedError = safeSet(storage, STAGED_KEY, serialized);
  if (stagedError) { safeRemove(storage, STAGED_KEY); return `staged write failed: ${stagedError}`; }
  if (safeGet(storage, STAGED_KEY).value !== serialized) { safeRemove(storage, STAGED_KEY); return "staged write verification failed"; }
  const canonicalError = safeSet(storage, WORKSPACE_KEY, serialized);
  if (canonicalError) { safeRemove(storage, STAGED_KEY); return `canonical write failed: ${canonicalError}`; }
  if (safeGet(storage, WORKSPACE_KEY).value !== serialized) { safeRemove(storage, STAGED_KEY); return "canonical write verification failed"; }
  safeRemove(storage, STAGED_KEY);
  return null;
}

function nowIso(now) {
  try {
    const value = typeof now === "function" ? now() : Date.now();
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
  } catch {
    return null;
  }
}

/**
 * Validates and persists a workspace using a staged key. Never throws.
 *
 * @param {import("../model/types.js").StorageLike} storage
 * @param {Record<string, unknown>} workspace
 * @param {{ now?: () => number, allowDowngrade?: boolean }} [options]
 * @returns {{ ok: boolean, revision: number|null, warnings: string[], error: string|null }}
 */
export function saveWorkspace(storage, workspace, options = {}) {
  const warnings = [];
  try {
    if (!isStorageLike(storage)) return { ok: false, revision: null, warnings, error: "storage does not implement getItem/setItem/removeItem" };
    const normalized = normalizeWorkspace(workspace);
    warnings.push(...normalized.warnings);
    const current = readEnvelope(storage, WORKSPACE_KEY);
    const staged = readEnvelope(storage, STAGED_KEY);
    if (current.status === "ok" && current.envelope.version > CURRENT_VERSION && !options?.allowDowngrade) {
      return { ok: false, revision: null, warnings, error: `refusing to overwrite newer workspace schema ${current.envelope.version}` };
    }
    const revision = Math.max(
      current.status === "ok" ? current.envelope.revision : 0,
      staged.status === "ok" ? staged.envelope.revision : 0,
    ) + 1;
    let serialized;
    try { serialized = serializeEnvelope(normalized.workspace, revision, nowIso(options?.now)); } catch (error) {
      return { ok: false, revision: null, warnings, error: `serialization failed: ${errorText(error)}` };
    }
    const error = commit(storage, serialized);
    return error ? { ok: false, revision: null, warnings, error } : { ok: true, revision, warnings, error: null };
  } catch (error) {
    return { ok: false, revision: null, warnings, error: `unexpected save error: ${errorText(error)}` };
  }
}

function defaultsResult(warnings, source = "default") {
  return { version: CURRENT_VERSION, workspace: createDefaultWorkspace(), warnings, source };
}

/**
 * Loads the workspace. Order: canonical v1 key, staged key (interrupted
 * write), schema-0 `northstar.*` keys (migrated once), then defaults.
 * Never throws.
 *
 * @param {import("../model/types.js").StorageLike} storage
 * @param {{ persistMigration?: boolean, now?: () => number }} [options]
 * @returns {{ version: number, workspace: Record<string, unknown>, warnings: string[], source: "canonical"|"staged"|"legacy"|"default" }}
 */
export function loadWorkspace(storage, options = {}) {
  const warnings = [];
  try {
    if (!isStorageLike(storage)) {
      warnings.push("storage: not available, using defaults");
      return defaultsResult(warnings);
    }
    const persist = options?.persistMigration !== false;
    const canonical = readEnvelope(storage, WORKSPACE_KEY, warnings);
    const staged = readEnvelope(storage, STAGED_KEY, warnings);

    let chosen = null;
    let source = null;
    if (canonical.status === "ok" && !(staged.status === "ok" && staged.envelope.revision > canonical.envelope.revision)) {
      chosen = canonical.envelope;
      source = "canonical";
    } else if (staged.status === "ok") {
      chosen = staged.envelope;
      source = "staged";
      warnings.push(`${STAGED_KEY}: recovered interrupted write (revision ${staged.envelope.revision})`);
    }

    if (canonical.status === "invalid") {
      warnings.push(`${WORKSPACE_KEY}: ${canonical.reason}`);
      if (canonical.raw !== undefined) {
        const backupError = safeSet(storage, CORRUPT_BACKUP_KEY, canonical.raw);
        warnings.push(backupError ? `${CORRUPT_BACKUP_KEY}: backup failed (${backupError})` : `${WORKSPACE_KEY}: corrupt value backed up to ${CORRUPT_BACKUP_KEY}`);
      }
    }
    if (staged.status === "invalid") warnings.push(`${STAGED_KEY}: ${staged.reason}, ignored`);

    if (chosen) {
      const normalized = normalizeWorkspace(chosen.workspace);
      warnings.push(...normalized.warnings);
      const newer = chosen.version > CURRENT_VERSION;
      if (newer) warnings.push(`workspace: schema ${chosen.version} is newer than ${CURRENT_VERSION}; loaded known fields, storage left untouched`);
      if (!newer && source === "staged") {
        // Promote the staged copy so the canonical key is current again.
        const result = saveWorkspace(storage, normalized.workspace, options);
        if (!result.ok) warnings.push(`workspace: could not promote staged copy (${result.error})`);
      } else if (!newer && staged.status !== "missing") {
        const removeError = safeRemove(storage, STAGED_KEY);
        if (removeError) warnings.push(`${STAGED_KEY}: cleanup failed (${removeError})`);
      }
      return { version: CURRENT_VERSION, workspace: normalized.workspace, warnings, source };
    }

    const legacy = readLegacyWorkspace(storage);
    warnings.push(...legacy.warnings);
    if (!legacy.found) return defaultsResult(warnings);

    const normalized = normalizeWorkspace(legacy.draft);
    warnings.push(...normalized.warnings);
    warnings.push("workspace: migrated from schema 0 (northstar.* keys); legacy keys left in place");
    if (persist) {
      const result = saveWorkspace(storage, normalized.workspace, options);
      if (!result.ok) warnings.push(`workspace: migration not persisted (${result.error})`);
    }
    return { version: CURRENT_VERSION, workspace: normalized.workspace, warnings, source: "legacy" };
  } catch (error) {
    warnings.push(`workspace: unexpected load error (${errorText(error)}), using defaults`);
    return defaultsResult(warnings);
  }
}
