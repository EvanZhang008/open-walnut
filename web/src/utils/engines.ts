/**
 * Engine helpers — the browser's answer to "which coding agent will this launch
 * run on, and what can it do".
 *
 * The server's engine registry (src/core/agents/engine-registry.ts) is NOT
 * importable here (it pulls config/fs), so the capability answers arrive as DATA
 * over GET /api/engines and live in the module store next door
 * (hooks/useEngineCatalog.ts). This file is the pure half: the catalog SHAPE, a
 * compiled-in default, and every derivation a component needs. No React, no
 * network, no localStorage — so it is safe to import from api/, hooks/ and
 * components/ alike.
 *
 * Two rules the rest of the UI depends on:
 *   · Storage shape is unchanged — the default engine persists as `undefined`,
 *     every other engine explicitly (`normalizeEngine`).
 *   · The compiled-in default catalog holds exactly the engines this build knew
 *     about before hydration (claude + codex), so a cold page paints the same
 *     toggle it always did instead of flashing a longer row.
 */
import { DEFAULT_PICKER_ENGINES, SESSION_ENGINE_IDS, type SessionEngine } from '@/types/session';
import { localHostWords } from '@/utils/host-display-label';

/** How an engine its own switch keeps off starts its lock reason (src/core/agents/engine-switch-gate.ts ENGINE_OFF_PREFIX). */
export const ENGINE_OFF_WORDS = 'Off in Settings > Experimental';

/** The engine a record/launch with no explicit `engine` runs on. */
export const DEFAULT_ENGINE: SessionEngine = 'claude';

/** Engine as it may be PERSISTED on a launch/task meta: the default engine is
 *  never written out, so a set value always means a non-default engine. */
export type LaunchEngine = Exclude<SessionEngine, 'claude'>;

/** A directory's remembered launch config (working-dirs `lastLaunch`, draft
 *  launch memory). Absent engine = the default engine. */
export interface LaunchMemory {
  model?: string;
  engine?: LaunchEngine;
}

/** Capability axes GET /api/engines projects from the server-side registry. */
export interface EngineCatalogCapabilities {
  rewind: boolean;
  fork: boolean;
  modelCatalog: 'static' | 'provider-advertised';
  modeControl: 'claude-modes' | 'config-options';
  idProvisioning: 'preassigned' | 'provider-issued';
  /**
   * The engine declares its OWN settings (what its command-line config screen
   * edits), so GET/PATCH /api/engines/:id/settings answer for it and Settings ›
   * Engines shows it a tab. False in the compiled-in default below: a tab that
   * 404s on open is worse than one that appears a moment after hydration, so
   * this axis is only ever trusted from the hydrated catalog.
   */
  settings: boolean;
  /** "Import from Claude Code" answers for this engine (absent on an older server). */
  claudeCodeImport?: boolean;
}

export interface EngineAvailability {
  installed: boolean;
  version: string | null;
  /** Why it is unusable (not installed / not configured). null when installed. */
  reason: string | null;
  /** The same in a person's words, naming the machine (absent on an older server: `reason` is shown). */
  words?: string;
}

export interface EngineCatalogEntry {
  id: SessionEngine;
  displayName: string;
  runtimeKind: 'native' | 'acp';
  isDefault: boolean;
  /** Sessions on this engine can only spawn on this machine (the custom engine:
   *  its adapter command is this machine's config). Every other engine runs on
   *  a host that has its CLI; GET /api/engines/availability?host= says which. */
  localOnly: boolean;
  /** Shown on the model picker's engine rail (`session.picker_engines`). Absent on an older
   *  server: the default ones (DEFAULT_PICKER_ENGINES) are. */
  inPicker?: boolean;
  /** Why it cannot run on this Walnut, whatever a host has: its own switch in Settings > Experimental
   *  is off (src/core/agents/engine-switch-gate.ts). Absent when it can, and on an older server. */
  off?: string;
  capabilities: EngineCatalogCapabilities;
  availability: EngineAvailability;
}

/** The catalog as every consumer sees it: a plain array in registry order.
 *  NOT `readonly` — components annotate their own `EngineCatalogEntry[]` locals,
 *  and nothing mutates the store's array (the store REPLACES it). */
export type EngineCatalog = EngineCatalogEntry[];

const ACP_CAPABILITIES: EngineCatalogCapabilities = {
  rewind: false,
  fork: false,
  modelCatalog: 'provider-advertised',
  modeControl: 'config-options',
  idProvisioning: 'provider-issued',
  settings: false,
};

/**
 * What this build knows without asking the server. Deliberately just the two
 * engines that shipped before the catalog existed, with `installed: true`, so
 * the first paint of the engine toggle is byte-for-byte today's two buttons —
 * hydration only ever ADDS rows or marks one unavailable.
 */
export const DEFAULT_ENGINE_CATALOG: EngineCatalog = [
  {
    id: 'claude',
    displayName: 'Claude',
    runtimeKind: 'native',
    isDefault: true,
    localOnly: false,
    capabilities: {
      rewind: true,
      fork: true,
      modelCatalog: 'static',
      modeControl: 'claude-modes',
      idProvisioning: 'preassigned',
      settings: false,
    },
    availability: { installed: true, version: null, reason: null },
  },
  {
    id: 'codex',
    displayName: 'Codex',
    runtimeKind: 'acp',
    isDefault: false,
    localOnly: false,
    capabilities: ACP_CAPABILITIES,
    availability: { installed: true, version: null, reason: null },
  },
];

const KNOWN_ENGINE_IDS: ReadonlySet<string> = new Set(SESSION_ENGINE_IDS);

export function isSessionEngine(value: unknown): value is SessionEngine {
  return typeof value === 'string' && KNOWN_ENGINE_IDS.has(value);
}

/** Effective engine of a stored/requested value. Unknown or absent → default,
 *  never a throw: a record written by a newer build must degrade, not crash. */
export function resolveEngine(value: unknown): SessionEngine {
  return isSessionEngine(value) ? value : DEFAULT_ENGINE;
}

/** Onto the STORAGE shape: known non-default engines stay explicit, everything
 *  else (including the default and unknown values) becomes undefined. */
export function normalizeEngine(value: unknown): LaunchEngine | undefined {
  return isSessionEngine(value) && value !== DEFAULT_ENGINE
    ? (value as LaunchEngine)
    : undefined;
}

/**
 * The catalog row for an engine. An engine the catalog does not carry (stale
 * hydration, a record from a newer build) falls back to the compiled-in default
 * row, then to a CONSERVATIVE synthetic row: unknown non-default engines are
 * treated as uninstalled ACP engines, so nothing mints a preassigned session id
 * or offers a pre-launch model list for a runtime we can't describe.
 */
export function engineEntry(catalog: EngineCatalog, engine: unknown): EngineCatalogEntry {
  const id = resolveEngine(engine);
  return catalog.find((e) => e.id === id)
    ?? DEFAULT_ENGINE_CATALOG.find((e) => e.id === id)
    ?? {
      id,
      displayName: id.charAt(0).toUpperCase() + id.slice(1),
      runtimeKind: 'acp',
      isDefault: false,
      localOnly: true,
      capabilities: ACP_CAPABILITIES,
      availability: { installed: false, version: null, reason: `${id} is not available on this server` },
    };
}

/** Whether this machine can start the engine now: installed here and not off by its own switch.
 *  Every Settings list of engines a start may use reads this, never `availability.installed` alone. */
export function engineRunsHere(entry: Pick<EngineCatalogEntry, 'availability' | 'off'>): boolean {
  return entry.availability.installed && !entry.off;
}

/** Whether the model picker's engine rail shows this engine (the one in use always shows: pickerRailEngines). */
export function shownInPicker(entry: Pick<EngineCatalogEntry, 'id' | 'inPicker'>): boolean {
  return entry.inPicker ?? DEFAULT_PICKER_ENGINES.includes(entry.id);
}

/**
 * The engines a choice of engine offers, in the list's own order: the ones Settings, Sessions
 * shows in the model picker, and every one already chosen (`keep`: the engine in use, the saved
 * value), so a pick turned off in Settings keeps showing where it is set. Every place a person
 * picks an engine outside Settings lists through this (tests/web/engine-choice-surfaces.test.ts).
 * An id the catalog has no record of follows the default list.
 */
export function offeredEngines<T extends { id: string }>(
  list: readonly T[],
  catalog: EngineCatalog,
  keep: ReadonlyArray<string | null | undefined> = [],
): T[] {
  const kept = new Set(keep.filter((id): id is string => !!id));
  const shown = (id: string) => {
    const entry = catalog.find((e) => e.id === id);
    return entry ? shownInPicker(entry) : (DEFAULT_PICKER_ENGINES as readonly string[]).includes(id);
  };
  return list.filter((item) => kept.has(item.id) || shown(item.id));
}

/** The rail's engines, in catalog order: the ones shown in the picker, and the active one
 *  wherever it is (an engine turned off in Settings keeps working for the session on it). */
export function pickerRailEngines(catalog: EngineCatalog, active: SessionEngine): EngineCatalogEntry[] {
  return offeredEngines(catalog, catalog, [active]);
}

export function engineDisplayName(catalog: EngineCatalog, engine: unknown): string {
  return engineEntry(catalog, engine).displayName;
}

/** Tooltip for an engine button. Same two strings the hand-written Claude/Codex
 *  toggle used, derived from the runtime kind. */
export function engineTitle(entry: EngineCatalogEntry): string {
  return entry.runtimeKind === 'acp'
    ? `${entry.displayName} (via ACP)`
    : `${entry.displayName} Code (native)`;
}

/** True for a host value that is not this machine. */
export function isRemoteHost(host?: string | null): boolean {
  return !!host && host !== '__local__';
}

/**
 * THE local-only rule, one definition.
 *
 * A local-only engine picked on a remote host tab does not launch there: the
 * quick-start drops the flag and the session comes up on the default engine. Every
 * surface that shows "what will actually launch" (the toggle's active button, the
 * draft's model pill, MainPage's launch payload) must agree, so they all call this
 * instead of re-deriving `engine === '<vendor>' && !remoteHost`.
 */
export function resolveEngineForHost(
  engine: unknown,
  host: string | null | undefined,
  catalog: EngineCatalog,
): SessionEngine {
  const resolved = resolveEngine(engine);
  if (resolved === DEFAULT_ENGINE) return resolved;
  return engineEntry(catalog, resolved).localOnly && isRemoteHost(host)
    ? DEFAULT_ENGINE
    : resolved;
}

/** `resolveEngineForHost` in the wire/storage shape (undefined = default). */
export function launchEngineForHost(
  engine: unknown,
  host: string | null | undefined,
  catalog: EngineCatalog,
): LaunchEngine | undefined {
  return normalizeEngine(resolveEngineForHost(engine, host, catalog));
}

/**
 * Why this engine can't run anywhere right now (switched off, or not installed on
 * this machine), or null: the host-independent half of the lock rule, which names
 * no machine.
 */
export function engineAvailabilityReason(entry: EngineCatalogEntry): string | null {
  if (entry.off) return entry.off;
  if (!entry.availability.installed) {
    return entry.availability.words ?? entry.availability.reason ?? `${entry.displayName} is not installed`;
  }
  return null;
}

/** The local-only lock, said on another host's tab ("Custom runs on this Mac only" on a Mac). */
function localOnlyReason(entry: EngineCatalogEntry): string {
  return `${entry.displayName} runs on ${localHostWords()} only`;
}

/**
 * Why this engine can't be picked right now, or null when it can. Availability
 * first (a missing binary is the more actionable answer), then the local-only
 * lock on a remote host tab.
 */
export function engineLockReason(
  entry: EngineCatalogEntry,
  host: string | null | undefined,
): string | null {
  return engineAvailabilityReason(entry) ?? (entry.localOnly && isRemoteHost(host) ? localOnlyReason(entry) : null);
}

/**
 * A lock reason in a few plain words that say what to do, for the engine rail's second line
 * and the note a pressed locked engine shows. The full reason (a server's own wording, which
 * can name a config field or a binary) stays in the tooltip and the accessible description.
 * One place for every reason's shape: the engine's availability, the host rules above, and
 * the callers' own locks (a live session, a fork, a quick question).
 */
export function shortLockReason(reason: string): string {
  if (reason.startsWith(ENGINE_OFF_WORDS)) return ENGINE_OFF_WORDS;
  if (/^This session runs on /.test(reason)) return 'Needs a new session';
  if (/^A fork keeps /.test(reason)) return 'A fork keeps its engine';
  if (/^A quick question runs on /.test(reason)) return 'Quick questions use Claude Code';
  if (/ runs on this (?:Mac|computer) only$/.test(reason)) return 'Runs on this computer only';
  const host = /^Not available on ([^:]+)/.exec(reason)?.[1];
  if (host) return `Not set up on ${host}`;
  if (/\bconfigure\b|\bsettings?\b/i.test(reason)) return 'Set up in Settings > Sessions';
  if (/ needs an update before it can run /.test(reason)) return 'Walnut needs an update there';
  if (/not installed|not found|missing|install\b/i.test(reason)) return 'Not installed here';
  return reason.length <= 32 ? reason : 'Not available here';
}

/** One engine's availability as a host reported it (GET /api/engines/availability). */
export type HostEngineAvailability = Partial<Record<string, EngineAvailability>>;

/** The probe has not answered yet: no lock (the start itself says why it cannot run). */
const PENDING_REASONS: ReadonlySet<string> = new Set(['still checking availability', 'availability check unavailable']);

/**
 * Why `entry` cannot run on `host`, or null. This machine reads the catalog's own
 * availability; another host reads what that host reported (`hostAvailability`),
 * and an engine it did not report is not locked.
 */
export function hostEngineLockReason(
  entry: EngineCatalogEntry,
  host: string | null | undefined,
  hostAvailability: HostEngineAvailability | null | undefined,
): string | null {
  if (entry.off) return entry.off;
  if (!isRemoteHost(host)) return engineAvailabilityReason(entry);
  if (entry.localOnly) return localOnlyReason(entry);
  const row = hostAvailability?.[entry.id];
  if (!row || row.installed || (row.reason && PENDING_REASONS.has(row.reason))) return null;
  return row.words ?? `Not available on ${host}${row.reason ? `: ${row.reason}` : ''}`;
}
