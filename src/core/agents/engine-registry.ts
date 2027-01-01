/**
 * Engine registry — the ONE place that knows what each coding-agent engine
 * can do (docs/plan/agent-provider-platform.md, P0).
 *
 * Every call site that used to test `record.engine === 'codex'` was really
 * asking a capability question ("where does history live?", "can this session
 * fork?", "is liveness sid-keyed?"). Those sites now read the answer from
 * this registry via `engineCaps()`. Adding an engine means adding a
 * descriptor here — NOT editing session lifecycle / health monitor / task
 * start again. A ratchet test (tests/core/engine-branch-ratchet.test.ts)
 * fails the build if a new `engine === '<vendor>'` comparison appears in
 * src/core/, src/web/, src/ops/, src/commands/ or src/utils/ outside this
 * directory — for any registered engine, not just the shipped two.
 *
 * Storage contract (unchanged): session records persist every non-default
 * engine explicitly ('codex', 'gemini', ...) and leave the default engine as
 * `undefined`, which means claude. `normalizeEngine` preserves exactly that
 * shape; `resolveEngine` gives the effective engine for capability lookup.
 */

import { SESSION_ENGINE_IDS, type SessionEngine } from '../types.js';
import type { EngineSettingsSchema } from './engine-settings-schema.js';
import { CLAUDE_SETTINGS } from './engine-settings/claude.js';
import { CODEX_SETTINGS } from './engine-settings/codex.js';
import { CODEX_COMMANDS, type EngineSlashCommand } from './codex-slash-commands.js';
import { PI_SETTINGS } from './engine-settings/pi.js';

/** How the engine's runtime is reached (which provider class / daemon command family). */
export type EngineRuntimeKind = 'native' | 'acp';

/** How the ACP adapter process is obtained. Absent for native engines. */
export interface EngineAcpAdapter {
  /**
   * 'bundled' = node + an adapter package under node_modules (codex);
   * 'cli' = the provider CLI itself speaks ACP;
   * 'config' = argv comes from walnut config engines.custom.adapter_cmd.
   */
  readonly source: 'bundled' | 'cli' | 'config';
  /** Binary probed for availability/version (PATH lookup); null when source==='config'. */
  readonly binary: string | null;
  /** argv TAIL after the resolved absolute binary path; null unless source==='cli'. */
  readonly args: readonly string[] | null;
  readonly versionArgs: readonly string[];
  /**
   * Variables every process of this adapter gets (sessions, model probes), under the
   * operator's `engines.<id>.env` overlay, which wins (acp-worker/adapter-env.ts).
   */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Variables set only where the adapter's host has none of its own (a real SSH_CONNECTION
   * stays as it is); the operator's overlay still wins, '' unsetting one (protocol.ts
   * mergeAcpSpawnEnv applies them on the host that spawns the adapter).
   */
  readonly envDefaults?: Readonly<Record<string, string>>;
  /** How the worker signs the adapter in after `initialize` (ACP `authenticate`); absent = it never does. */
  readonly auth?: EngineAcpAuthPlan;
  /** The engine's own one-line installer, named when its CLI is missing (engine-probe.ts, host-engines.ts). */
  readonly install?: string;
}

/**
 * Which ACP auth method the worker asks for: the first `byEnv` entry whose variable is set
 * in the adapter's env, else `otherwise`; only a method the adapter's initialize advertised.
 */
export interface EngineAcpAuthPlan {
  readonly byEnv?: ReadonlyArray<readonly [envVar: string, methodId: string]>;
  readonly otherwise?: string;
}

export interface EngineCapabilities {
  /** Stable engine id (matches SessionEngine values). */
  readonly id: SessionEngine;
  /** Human label for import titles / error prose ("Claude", "Codex"). */
  readonly displayName: string;
  /**
   * Transport strategy: 'native' = long-running CLI over FIFO stream-json
   * (sessionRunner.findByClaudeId); 'acp' = ACP worker + journal
   * (sessionRunner.findAcpSession / findOrAttachAcpSession).
   */
  readonly runtimeKind: EngineRuntimeKind;
  /**
   * Where resumable conversation history lives: the provider's own JSONL
   * transcript (~/.claude/projects) vs the walnut-owned ACP journal.
   */
  readonly historySource: 'provider-jsonl' | 'acp-journal';
  /**
   * Whether walnut can mint the session id before spawn ('preassigned') or
   * must learn it from the provider's session/new ('provider-issued').
   */
  readonly idProvisioning: 'preassigned' | 'provider-issued';
  /**
   * Permission-mode surface: claude exposes the fixed mode set
   * (default/plan/acceptEdits/bypassPermissions); ACP engines advertise
   * arbitrary config options (collaboration_mode etc.).
   */
  readonly modeControl: 'claude-modes' | 'config-options';
  /**
   * Whether permission resolution can carry AskUserQuestion answer patches.
   * ACP providers have no AskUserQuestion tool, so answers are dropped.
   */
  readonly permissionAnswers: boolean;
  /**
   * Whether a task session's Walnut session context (session-context.ts) reaches the model:
   * the native engine's system prompt, Codex's developer instructions, and for the other ACP
   * engines (no instructions channel) the first prompt of each new provider thread
   * (AcpSession.sessionContextPrefix). So what it carries (USER.md, user-profile-context.ts)
   * never needs to ride an ask's prefix too.
   */
  readonly walnutSessionContext: boolean;
  /**
   * How Walnut's start text reaches it (the same channels as walnutSessionContext's): the native
   * engine's appended system prompt, which the session record stores; Codex's developer
   * instructions; the first prompt of another ACP engine. Only the first is kept, so a session's
   * "What it reads" names the other two as not recorded (sessions/session-context-layers.ts).
   */
  readonly startTextChannel: 'system-prompt' | 'developer-instructions' | 'first-message';
  /**
   * Where a session's first request's measured input tokens are read, for its "What it reads" view:
   * the Claude Code transcript's first main-loop usage row. `none`: no usage record that view reads,
   * so it says the measurement is unavailable for this engine.
   */
  readonly firstRequestUsage: 'transcript' | 'none';
  /** Mid-session model switch path: live flag push vs ACP config option. */
  readonly modelSwitch: 'live-flag' | 'config-option';
  /** Turn rewind support — claude only today. 'native' = the CLI understands
   *  --resume-session-at, so both in-place and fork-based rewinds work. */
  readonly rewind: 'native' | 'unsupported';
  /** Session fork support (claude --fork-session; no ACP session.fork yet). */
  readonly fork: boolean;
  /**
   * Health monitor: whether P2 snapshot pulls apply. ACP sessions project
   * state from the journal instead of pull-based snapshots.
   */
  readonly snapshotPull: boolean;
  /**
   * Health monitor: whether a pid+jsonl sid probe answers liveness. ACP
   * liveness is acpState-keyed — a sid probe always answers dead and would
   * relabel a resumable session as terminally errored.
   */
  readonly sidLivenessProbe: boolean;
  /** Whether skill sync pushes the walnut skill pack into the engine's home. */
  readonly skillSync: boolean;
  /** Whether external (walnut-unaware) sessions of this engine are importable. */
  readonly externalImport: boolean;
  /**
   * Whether the engine writes one rollout file per run (first line: who started it, where, and the
   * model provider the requests went through), which the Usage page reads for runs Walnut did not start
   * and groups by account. Codex only today.
   */
  readonly rolloutUsage: boolean;
  /**
   * Where the model list comes from: a walnut-configured static catalog
   * (claude) vs runtime discovery from the provider's advertised
   * capabilities (ACP engines). Gates the per-session model catalog route.
   */
  readonly modelCatalog: 'static' | 'provider-advertised';
  /**
   * The cache lifetime the engine's own CLI asks for, used to price cache writes
   * a session reported without one (session-cost-compare.ts): Claude Code asks
   * for the 1-hour cache; an ACP engine's reports say nothing, so 5 minutes.
   */
  readonly cacheWriteLifetime: '1h' | '5m';
  /** How the ACP adapter process is obtained. Absent for native engines. */
  readonly acpAdapter?: EngineAcpAdapter;
  /**
   * The slash commands the engine answers itself, which the composer's palette lists for its
   * sessions instead of the folder's Claude Code skills. Absent = the palette's usual scan.
   */
  readonly slashCommands?: ReadonlyArray<EngineSlashCommand>;
  /**
   * The engine's OWN settings (what its CLI's config screen edits), declared as
   * data so Walnut can read and write them in the engine's files on the host
   * where its sessions run (engine-settings-service.ts). Absent = the engine
   * has no settings surface in Walnut; the UI shows no tab for it.
   */
  readonly settings?: EngineSettingsSchema;
  /**
   * Whether Walnut can bring the user's Claude Code setup to this engine in one step
   * (claude-code-import.ts: credentials, MCP servers, skills, commands, CLAUDE.md).
   */
  readonly claudeCodeImport?: boolean;
  /**
   * Whether Walnut asks the task's status lines in a hidden question once a turn ends
   * (sessions/status-question.ts), as it does a native Claude Code session, instead of
   * leaving them to the debounced summary (minutes later). An ACP engine answers it with a
   * short hidden turn of its own; pi's is a few seconds on a cached prompt.
   */
  readonly statusQuestion?: boolean;
  /**
   * Whether a router area's isolated session can run on it (core/router/session-policy.ts):
   * a slim profile that replaces the system prompt and holds only the area's tools and MCP
   * servers. Only Claude Code takes that profile today; every other engine is refused.
   */
  readonly areaProfile?: boolean;
  /**
   * Whether a start names one of the engine's approval presets (read-only, agent,
   * agent-full-access) and the user's own settings may pick it when nobody named one
   * (providers/codex-launch-mode.ts). Codex only today.
   */
  readonly approvalPresets?: boolean;
  /**
   * Which part of a host's setup facts (providers/host-facts-types.ts HostSetup) is this engine's own: its MCP
   * servers, instruction files, skills. A move compares it on both hosts (transfer/setup-diff.ts). Absent = none is
   * read, so a move compares the host's tools and sign-ins alone.
   */
  readonly hostSetup?: 'claude' | 'codex';
}

const CLAUDE: EngineCapabilities = {
  id: 'claude',
  areaProfile: true,
  displayName: 'Claude',
  runtimeKind: 'native',
  historySource: 'provider-jsonl',
  idProvisioning: 'preassigned',
  modeControl: 'claude-modes',
  permissionAnswers: true,
  walnutSessionContext: true,
  startTextChannel: 'system-prompt',
  firstRequestUsage: 'transcript',
  modelSwitch: 'live-flag',
  rewind: 'native',
  fork: true,
  snapshotPull: true,
  sidLivenessProbe: true,
  skillSync: true,
  externalImport: true,
  rolloutUsage: false,
  modelCatalog: 'static',
  cacheWriteLifetime: '1h',
  settings: CLAUDE_SETTINGS,
  hostSetup: 'claude',
};

// Every axis the ACP-worker family shares. Codex adds its settings schema on
// top; the other ACP engines spread from THIS base so they never inherit a
// settings surface that describes codex's config.toml.
const ACP_BASE: Omit<EngineCapabilities, 'id' | 'displayName'> = {
  runtimeKind: 'acp',
  historySource: 'acp-journal',
  idProvisioning: 'provider-issued',
  modeControl: 'config-options',
  permissionAnswers: false,
  walnutSessionContext: true,
  startTextChannel: 'first-message',
  firstRequestUsage: 'none',
  modelSwitch: 'config-option',
  rewind: 'unsupported',
  fork: false,
  snapshotPull: false,
  sidLivenessProbe: false,
  skillSync: true,
  externalImport: true,
  rolloutUsage: false,
  modelCatalog: 'provider-advertised',
  cacheWriteLifetime: '5m',
  acpAdapter: { source: 'bundled', binary: 'codex', args: null, versionArgs: ['--version'] },
};

const CODEX: EngineCapabilities = {
  ...ACP_BASE,
  id: 'codex',
  displayName: 'Codex',
  startTextChannel: 'developer-instructions',
  rolloutUsage: true,
  approvalPresets: true,
  slashCommands: CODEX_COMMANDS,
  settings: CODEX_SETTINGS,
  hostSetup: 'codex',
};

// The other ACP engines ride the SAME acp-worker transport as codex, so they
// share every capability axis with it; what differs is the label, how the
// adapter argv is obtained, and whether walnut can import/skill-sync them.

/**
 * Google's Antigravity CLI (`agy acp`, its own ACP server; Gemini models). It must be signed
 * in before session/new answers, so the worker calls ACP authenticate with the method its env
 * selects (an API key, a Cloud project, else the account sign-in agy keeps on disk). With
 * SSH_CONNECTION set, agy takes its own headless path: it keeps that sign-in in a file rather
 * than the OS keyring and never opens a browser, so the one Walnut makes is the one its
 * sessions read (agy 1.5.17 reads only SSH_CONNECTION; AGY_ACP_FORCE_FILE_STORAGE is kept for
 * the older builds that read it). Its catalog qualifies effort into model ids ("gemini-4-neon-high"); the
 * snapshot regroups them as base[effort] (acp-worker/protocol.ts snapshotAcpModels).
 */
const ANTIGRAVITY: EngineCapabilities = {
  ...ACP_BASE,
  id: 'antigravity',
  displayName: 'Antigravity',
  acpAdapter: {
    source: 'cli',
    binary: 'agy',
    args: ['acp'],
    versionArgs: ['--version'],
    env: { AGY_ACP_FORCE_FILE_STORAGE: '1' },
    envDefaults: { SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0' },
    auth: { byEnv: [['GEMINI_API_KEY', 'gemini-api-key'], ['GOOGLE_CLOUD_PROJECT', 'agent-platform']], otherwise: 'oauth-personal' },
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
  },
  externalImport: false,
  skillSync: true,
};

const GEMINI: EngineCapabilities = {
  ...ACP_BASE,
  id: 'gemini',
  displayName: 'Gemini',
  acpAdapter: { source: 'cli', binary: 'gemini', args: ['--experimental-acp'], versionArgs: ['--version'] },
  externalImport: false,
  skillSync: true,
};

const OPENCODE: EngineCapabilities = {
  ...ACP_BASE,
  id: 'opencode',
  displayName: 'OpenCode',
  acpAdapter: {
    source: 'cli', binary: 'opencode', args: ['acp'], versionArgs: ['--version'],
    // OpenCode installs its plugin package with npm's own code inside its process as it starts. That install's audit
    // request could take its main thread into an endless loop (1.19.6, some ten seconds in, every time the package was
    // not there yet): it answered nothing any more, ignored SIGTERM, never finished the install, and so met it again at
    // the next start. Without the audit the install completes. A host that sets the variable keeps its own value.
    envDefaults: { npm_config_audit: 'false' },
  },
  externalImport: false,
  skillSync: true,
};

const GOOSE: EngineCapabilities = {
  ...ACP_BASE,
  id: 'goose',
  displayName: 'Goose',
  acpAdapter: { source: 'cli', binary: 'goose', args: ['acp'], versionArgs: ['--version'] },
  externalImport: false,
  skillSync: true,
};

const PI: EngineCapabilities = {
  ...ACP_BASE,
  id: 'pi',
  displayName: 'Pi',
  acpAdapter: { source: 'bundled', binary: 'pi', args: null, versionArgs: ['--version'] },
  externalImport: false,
  skillSync: true,
  settings: PI_SETTINGS,
  claudeCodeImport: true,
  statusQuestion: true,
};

const DSH: EngineCapabilities = {
  ...ACP_BASE,
  id: 'dsh',
  displayName: 'DeepSeek Harness',
  acpAdapter: { source: 'cli', binary: 'dsh', args: ['--profile', 'acp'], versionArgs: ['--version'] },
  externalImport: false,
  skillSync: false,
};

/** User-supplied ACP adapter: argv comes from config, so there is no binary to probe. */
const CUSTOM: EngineCapabilities = {
  ...ACP_BASE,
  id: 'custom',
  displayName: 'Custom (ACP)',
  acpAdapter: { source: 'config', binary: null, args: null, versionArgs: [] },
  externalImport: false,
  skillSync: false,
};

/**
 * One descriptor per SESSION_ENGINE_IDS entry. The Record type is the
 * completeness guard: widening the tuple without adding a descriptor here is a
 * compile error, not a runtime "unknown engine".
 */
const DESCRIPTORS: Record<SessionEngine, EngineCapabilities> = {
  claude: CLAUDE,
  codex: CODEX,
  antigravity: ANTIGRAVITY,
  gemini: GEMINI,
  opencode: OPENCODE,
  goose: GOOSE,
  pi: PI,
  dsh: DSH,
  custom: CUSTOM,
};

/** All registered engines, keyed by id. Order = SESSION_ENGINE_IDS (presentation preference). */
export const ENGINE_REGISTRY: ReadonlyMap<SessionEngine, EngineCapabilities> = new Map(
  SESSION_ENGINE_IDS.map((id) => [id, DESCRIPTORS[id]] as const),
);

/** The engine a record without an explicit `engine` field runs on. */
export const DEFAULT_ENGINE: SessionEngine = 'claude';

/**
 * Effective engine for a record/status value. Absent or unknown values mean
 * the default engine — unknown rather than throwing so a record written by a
 * NEWER build (an engine this build doesn't know) degrades to claude-shaped
 * behavior instead of crashing the session list.
 */
export function resolveEngine(engine: unknown): SessionEngine {
  return isKnownEngine(engine) ? engine : DEFAULT_ENGINE;
}

/**
 * Normalize untrusted input (route params, tool args) onto the STORAGE shape:
 * every known non-default engine stays explicit, everything else — including
 * 'claude' and unknown values — becomes undefined (the persisted default).
 * Keeps record JSON byte-identical with pre-registry behavior.
 */
export function normalizeEngine(engine: unknown): Exclude<SessionEngine, 'claude'> | undefined {
  // The return type spells out what the body guarantees: the default engine can
  // never come back, so persisted shapes (SessionRecord.engine, LaunchPrefs.engine)
  // can be typed as "explicit non-default engine or absent" without a cast.
  return isKnownEngine(engine) && engine !== DEFAULT_ENGINE
    ? engine as Exclude<SessionEngine, 'claude'>
    : undefined;
}

/** Capability record for an engine value as stored on a session record. */
export function engineCaps(engine: unknown): EngineCapabilities {
  return ENGINE_REGISTRY.get(resolveEngine(engine)) ?? CLAUDE;
}

/** True when the engine's runtime is the ACP worker family. */
export function isAcpEngine(engine: unknown): boolean {
  return engineCaps(engine).runtimeKind === 'acp';
}

/**
 * Every engine whose runtime is the ACP worker family, in registry order. The
 * dependency-free routing table in src/providers/agent-command-map.ts hardcodes
 * the same set; a consistency test compares the two.
 */
export function acpEngineIds(): SessionEngine[] {
  return [...ENGINE_REGISTRY.values()].filter((c) => c.runtimeKind === 'acp').map((c) => c.id);
}

/** Type guard for route/tool input validation ("engine must be one of ..."). */
export function isKnownEngine(value: unknown): value is SessionEngine {
  return typeof value === 'string' && ENGINE_REGISTRY.has(value as SessionEngine);
}
