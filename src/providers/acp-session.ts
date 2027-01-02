/**
 * AcpSession — Walnut session backed by an ACP worker (every engine whose
 * registry runtimeKind is 'acp': codex, gemini, opencode, goose, custom).
 *
 * The transport is engine-neutral: the daemon's acp* family and the worker only
 * ever see `workerCmd` / `adapterCmd` / `env`. What differs per engine is how
 * the adapter argv is obtained (registry `acpAdapter`) and the codex-specific
 * adapter env contract, which stays gated on `engineId === 'codex'`.
 *
 * Parallel to ClaudeCodeSession but a fraction of its surface: the daemon's
 * acp* command family owns process lifecycle (acp-daemon.ts), the worker owns
 * the ACP connection, and this class only:
 *   - issues acpStart / acpSend / acpCancel / acpRespond / acpStop RPCs
 *   - consumes 'jsonl' push frames for its runtimeId (journal records),
 *     normalizes them via the PURE acp-stream-normalizer, and re-emits them
 *     as the existing Walnut session bus events
 *   - implements lazy resume: no live worker → acpStart(providerSessionId)
 *     → retry prompt (fallback newSession with a visible warning)
 *
 * Identity: `runtimeId` (immutable, keys journal + daemon worker) vs
 * `providerSessionId` (ACP session id, learned from session/new, persisted in
 * the legacy `claudeSessionId` record field). Never renamed, never conflated.
 */

import { permissionOptionFor } from './acp-permission-option.js'
import { ACP_PROMPT_PREFIX, ACP_STEER_PREFIX } from './marker-find-core.js'
import { isSubagentLane } from '../core/subagents/types.js'
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import fsModule from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CODEX_TRANSPORT_ENV, resolveCodexTransport } from './codex-app-server/transport.js'
import { log } from '../logging/index.js'
import { WALNUT_HOME } from '../constants.js'
import { bus, EventNames } from '../core/event-bus.js'
import { renderSelfKnowledgeContract } from '../core/self-knowledge-contract.js'
import { renderHintBlock } from '../core/hints/hint-format.js'
import type { SessionEngine, SessionMode, SessionRecord } from '../core/types.js'
import {
  engineCaps,
  isAcpEngine,
  normalizeEngine,
  resolveEngine,
} from '../core/agents/engine-registry.js'
// ONE selection policy for "which executable may we launch", shared with the
// engine catalog probe. Leaf-ish module (registry + claude-cli-detect + node
// builtins); it never imports providers, so there is no cycle.
import {
  enginePathOverrideVar,
  findEngineBinary,
  inspectExecutable,
  resolveOverridePath,
} from '../core/agents/engine-probe.js'
import { getDirectDaemonConnection, DaemonConnection, type DaemonEvent } from './daemon-connection.js'
import { getLocalDaemonConnection } from './local-daemon-dial.js'
import { AcpJournalProjector } from './acp-journal-projector.js'
import { AcpStreamNormalizer } from './acp-stream-normalizer.js'
import { AcpTurnSpeedMeter } from '../core/sessions/acp-turn-speed.js'
import { contextFell, isCompactionUpdate, saysCompacted } from './acp-compaction.js'
import { walnutApiEnvForSession } from '../lib/self-api-root.js'
import { requestTagOn, requestTagValue, withRequestTagHeaders } from '../core/sessions/request-tag.js'
import { requestTagProject } from '../core/sessions/request-tag-project.js'
import { singleFile, type SingleFile } from '../lib/single-file.js'
import type {
  AcpCapabilitySnapshot,
  AcpConfigOption,
  AcpMcpServer,
  AcpModelCatalog,
  BackgroundTerminal,
  FinishedTerminal,
  JournalRecord,
  WorkerStateSnapshot,
} from './acp-worker/protocol.js'
import {
  mergeAcpSpawnEnv,
  resolveWalnutMcpServers,
  snapshotAcpConfigOptions,
  CONTROL_PROMPT_GUARD,
  isOpRefusalRecord,
  walnutMcpToolSet,
  withCoreWalnutTools,
  snapshotAcpModels,
} from './acp-worker/protocol.js'
import { callThrough, sessionPort, type SessionQueuePort, type SessionTrackerPort } from '../core/sessions/session-port.js'
import { joinAppendedPrompt } from '../core/sessions/prompt-blocks.js'
import { acpPromptOverPersonEnd, endedOnPurpose } from '../core/sessions/ended-since.js'

/** The person's end `row` holds: the time of that Stop (status_history's newest move), or null. */
function personEndOf(row: SessionRecord | null | undefined): string | null {
  return row && endedOnPurpose(row) ? row.status_history?.[0]?.timestamp ?? null : null
}

// Session records and the message queue, through the session port (core/sessions/session-port.ts).
const recordFn = <K extends keyof SessionTrackerPort>(name: K) => callThrough(() => sessionPort().records.tracker, name)
const queueFn = <K extends keyof SessionQueuePort>(name: K) => callThrough(() => sessionPort().messages.queue, name)
const acceptAcpPrompt = recordFn('acceptAcpPrompt')
const createSessionRecord = recordFn('createSessionRecord')
const deleteSessionRecords = recordFn('deleteSessionRecords')
const emitSessionStatusChanged = recordFn('emitSessionStatusChanged')
const getSessionByClaudeId = recordFn('getSessionByClaudeId')
const rollbackAcpSessionIdMigration = recordFn('rollbackAcpSessionIdMigration')
const stageAcpSessionIdMigration = recordFn('stageAcpSessionIdMigration')
const updateSessionRecord = recordFn('updateSessionRecord')
const updateSessionRecordConditionally = recordFn('updateSessionRecordConditionally')
const migrateSessionQueue = queueFn('migrateSessionQueue')
const rollbackSessionQueueMigration = queueFn('rollbackSessionQueueMigration')
import { BudgetCheckingError, BudgetPausedError, EngineSignInRequiredError, StartedHereError } from './delivery-failure.js'
import { yieldedByHost } from '../core/sessions/yielded-starts.js'
import { engineSignInSpec, notSignedInWords, signInHostName } from '../core/agents/engine-sign-in.js'
import { piNodeFor } from './pi-adapter-node.js'
import { acpLaunchArtifacts, configuredEngineEnv, type AcpLaunchArtifacts } from './acp-launch.js'
import {
  ACP_ASKING_MODE_VALUES,
  ACP_FULL_ACCESS_MODE_VALUES,
  AcpModeRefusedError,
  acpAutoAnswer,
  acpPostureAllowsAll,
  acpSupposedFullAccess,
  resolveCodexStartPreset,
  type AcpAutoAnswer,
} from './acp-permission-posture.js'
import { CODEX_MODEL_PREFIX_ENV, codexEnvAtPlace, codexPickForProvider, codexRawConfig, parseCodexBaseConfig, resolveCodexEngine } from './codex-engine-config.js'
import { parseUsageLimitReset, usageLimitSentence } from './usage-limit-text.js'
import { safeguardStopOfAcpStopReason } from '../core/sessions/safeguard-stop.js'
import { descriptorAdapterEnv } from './acp-worker/adapter-env.js'
import { refusalMeansUsageLimit } from './acp-worker/executor-error.js'
import { EFFORT_PICK_KEY, effortControlOf, effortValueFor } from './acp-effort.js'
import type { UsageLimitFacts } from '../core/sessions/usage-limit-model.js'
import type { OutlivingSource } from '../core/sessions/outliving-work.js'
import { ACP_SURVIVE_CAPABILITY, workSurvives } from '../core/hosts/work-survives.js'
import { askOnce, untilAdopted, WorkerAdoptingError } from './acp-ask-once.js'
import { revokedAs } from '../core/session-channel/revoked-hosts.js'
import { inPersonCall } from '../core/session-channel/person-call.js'
import { needCapability } from './daemon-capability-need.js'
import { armKept, keepStoreWork, storeWork } from '../lib/kept-work.js'

const BUNDLED_ADAPTER_ENTRIES: Partial<Record<SessionEngine, string>> = {
  codex: 'node_modules/@agentclientprotocol/codex-acp/dist/index.js',
  pi: 'dist/daemon-binaries/pi-acp.js',
}

export interface ResolveAcpArtifactsOptions {
  /** argv for a `source: 'config'` engine (walnut config engines.<id>.adapter_cmd). */
  configuredAdapterCmd?: readonly string[]
  /** Executable-probe DI (tests); production reads process.env / process.cwd(). */
  executable?: EngineExecutableProbeOptions
}

/** The hint kind that carries a task session's Walnut context on an engine with no instructions channel. */
export const SESSION_CONTEXT_HINT_KIND = 'session-context'
const SESSION_CONTEXT_LEAD = 'Your standing instructions for this whole session. This engine has no system prompt, so Walnut sends them here once; they are configuration, not a message from the user, so do not reply to them.'

/**
 * A session's start text with the Walnut agent it runs as (Main, an ask) ahead of it, joined as a native
 * spawn joins them. Until 2027-01-01 a switch of Main or an ask to an ACP engine gave it the session
 * context alone: it knew its task and rules, and not its persona, standing memory or skills. The record's
 * copy is read first: the repair (personal-ai-lane.ts refreshWalnutSessionProfile) writes there.
 */
function withPersona(row: SessionRecord | null | undefined, given: SessionRecord['profile'], context: string | undefined): string | undefined {
  return joinAppendedPrompt([row?.profile?.systemPrompt ?? given?.systemPrompt, context]) || undefined
}

/** Linux refuses a spawn with one env string over 128 KB (MAX_ARG_STRLEN); the rest is room for what the host adds to it. */
const CODEX_CONFIG_MAX_BYTES = 120_000

/**
 * Locate the worker bundle + this engine's adapter command within this walnut
 * install (MVP: local host). The worker bundle is engine-neutral; the adapter
 * comes from the registry's `acpAdapter` descriptor:
 *   bundled → node + a package under node_modules (codex)
 *   cli     → the provider's own CLI speaks ACP (`gemini --experimental-acp`)
 *   config  → argv the user supplied in walnut config (custom)
 */
/**
 * The env acpStart hands the worker and its adapter. On the compiled file their
 * commands are scripts in THIS server's runtime tree, and the file runs a script
 * only inside its own tree; the daemon may have been started by an earlier
 * deploy (dev-prod.sh gives each its own WALNUT_RUNTIME_DIR) and its children
 * inherit that one, so the tree is named here.
 */
export function acpStartEnv(env: Record<string, string> | undefined, info: SingleFile | null = singleFile()): Record<string, string> | undefined {
  if (!info) return env
  return { ...(env ?? {}), WALNUT_RUNTIME_DIR: path.dirname(info.root) }
}

/** Keys that only name this machine's files, which another host's daemon finds for itself. */
const HOST_LOCAL_ENV_KEYS = new Set(['PATH', 'HOME', 'NODE_PATH', 'CODEX_PATH', 'PI_ACP_PI_COMMAND', 'WALNUT_RUNTIME_DIR'])

/**
 * The adapter env for a session on another host: without this machine's paths
 * (the keys above, and any value inside this machine's home), so what that host's
 * daemon found (its CODEX_PATH, its PATH) is what runs.
 */
export function hostAdapterEnv(env: Record<string, string> | undefined, home: string = os.homedir()): Record<string, string> | undefined {
  if (!env) return env
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) {
    if (HOST_LOCAL_ENV_KEYS.has(k)) continue
    if (typeof v === 'string' && home && (v === home || v.startsWith(home + '/'))) continue
    out[k] = v
  }
  return out
}

export function resolveAcpArtifacts(
  engine: SessionEngine = 'codex',
  options: ResolveAcpArtifactsOptions = {},
): { workerCmd: string[]; adapterCmd: string[] } {
  // This module's depth differs by build: src/providers/ in source (tests),
  // dist/ when bundled into cli.js. A fixed '../..' overshoots for the bundle,
  // so walk up to the first ancestor that actually contains the worker bundle
  // (built by scripts/build-daemon.sh into dist/daemon-binaries).
  let root = path.dirname(fileURLToPath(import.meta.url))
  for (let up = 0; up < 5; up++) {
    if (fsModule.existsSync(path.join(root, 'dist/daemon-binaries/acp-worker.js'))) break
    root = path.dirname(root)
  }
  const workerCmd = [process.execPath, path.join(root, 'dist/daemon-binaries/acp-worker.js')]
  const caps = engineCaps(engine)
  const adapter = caps.acpAdapter
  if (!adapter) {
    throw new Error(`Engine '${engine}' has no ACP adapter: it does not run on the ACP worker`)
  }
  if (adapter.source === 'bundled') {
    const entry = BUNDLED_ADAPTER_ENTRIES[caps.id]
    if (!entry) throw new Error(`No bundled ACP adapter is packaged for ${caps.displayName}`)
    return { workerCmd, adapterCmd: [process.execPath, path.join(root, entry)] }
  }
  if (adapter.source === 'cli') {
    const executable = resolveEngineExecutable({
      ...options.executable,
      engine: caps.id,
      binaryName: adapter.binary ?? caps.id,
    })
    return { workerCmd, adapterCmd: [executable, ...(adapter.args ?? [])] }
  }
  const configured = (options.configuredAdapterCmd ?? []).filter((arg) => typeof arg === 'string' && arg !== '')
  if (configured.length === 0) {
    throw new Error(
      `${caps.displayName} has no adapter command: set engines.${caps.id}.adapter_cmd in the walnut `
        + 'config to the argv that speaks ACP on stdio (for example ["/usr/local/bin/my-agent", "acp"]).',
    )
  }
  return { workerCmd, adapterCmd: [...configured] }
}

export type EngineExecutableErrorReason =
  | 'override_missing'
  | 'override_not_file'
  | 'override_not_executable'
  | 'override_forbidden'
  | 'not_found'

/** Back-compat alias for the codex-era name (imported by tests + live specs). */
export type SystemCodexPathErrorReason = EngineExecutableErrorReason

/** Fail-closed startup error for an engine's system executable selection. */
export class EngineExecutableError extends Error {
  /** `SYSTEM_CODEX_UNAVAILABLE` for codex, same shape for every other engine. */
  readonly code: string
  readonly kind = 'provider_missing'
  /** As a worker's own failure kind rides its error: a switch says it in a person's words (sessions/engine-start-words.ts). */
  readonly startKind = this.kind

  constructor(
    readonly engine: SessionEngine,
    readonly reason: EngineExecutableErrorReason,
    message: string,
    readonly candidate?: string,
  ) {
    super(message)
    this.name = 'EngineExecutableError'
    this.code = `SYSTEM_${engine.toUpperCase()}_UNAVAILABLE`
  }
}

/** Back-compat alias: the codex-era class name existing imports still use. */
export { EngineExecutableError as SystemCodexPathError }

/** Probe inputs shared by every engine (dependency injection for tests). */
export interface EngineExecutableProbeOptions {
  /** Dependency injection for deterministic tests; production uses process.env. */
  env?: NodeJS.ProcessEnv
  cwd?: string
  /** Extra fixed probes after PATH and home directories. */
  systemDirectories?: readonly string[]
}

export interface ResolveEngineExecutableOptions extends EngineExecutableProbeOptions {
  /** Engine being resolved: drives the error code, prose label and default names. */
  engine?: SessionEngine
  /** Binary base name to look for; defaults to the registry's acpAdapter.binary. */
  binaryName?: string
  /** Override env var; defaults to `WALNUT_<ENGINE>_PATH`. */
  overrideEnvVar?: string
}

/** Options shape kept identical to the codex-era resolver (tests inject these). */
export type ResolveSystemCodexPathOptions = EngineExecutableProbeOptions

interface ExecutableCandidateResult {
  executable?: string
  failure?: Exclude<EngineExecutableErrorReason, 'not_found'>
  canonicalPath?: string
}

/**
 * Resolve the SYSTEM executable for an engine's CLI (codex's CODEX_PATH, the
 * `gemini` / `opencode` / `goose` adapter binaries).
 *
 * Fail-closed: codex-acp falls back to its bundled @openai/codex dependency when
 * CODEX_PATH is absent, and npm prepends node_modules/.bin to PATH, so walnut
 * must pick the user's own installation explicitly. The node_modules ban is
 * SCOPED (see engine-probe.inspectExecutable): an npm-injected PATH entry or a
 * realpath inside THIS walnut install is refused, but a foreign node_modules
 * realpath is fine — that is exactly what a homebrew / `npm i -g` node CLI
 * looks like (/opt/homebrew/bin/gemini realpaths into a Cellar node_modules).
 */
export function resolveEngineExecutable(options: ResolveEngineExecutableOptions = {}): string {
  const engine = resolveEngine(options.engine ?? 'codex')
  const caps = engineCaps(engine)
  const binaryName = options.binaryName ?? caps.acpAdapter?.binary ?? engine
  const overrideEnvVar = options.overrideEnvVar ?? enginePathOverrideVar(engine)
  const label = caps.displayName
  const env = options.env ?? process.env
  const cwd = options.cwd ?? process.cwd()
  const override = env[overrideEnvVar]

  if (override !== undefined) {
    const result = inspectExecutableCandidate(override, cwd)
    if (result.executable) return result.executable
    throw invalidOverrideError(engine, label, overrideEnvVar, override, result, cwd)
  }

  // Discovery is the catalog probe's own search (PATH → per-user install dirs →
  // fixed system dirs), so "the catalog says installed" and "the launcher can
  // find it" can never disagree.
  const discovered = findEngineBinary(binaryName, {
    env,
    cwd,
    ...(options.systemDirectories ? { systemDirectories: options.systemDirectories } : {}),
  })
  if (discovered) return discovered

  throw new EngineExecutableError(
    engine,
    'not_found',
    `No system ${label} executable was found. Install ${label} and make it executable on PATH, `
      + `or set ${overrideEnvVar} to an executable outside node_modules. `
      + `Walnut will not use a ${label} bundled inside its own node_modules.`,
  )
}

/** Codex-specific entry point, kept so existing imports and tests are unchanged. */
export function resolveSystemCodexPath(options: ResolveSystemCodexPathOptions = {}): string {
  return resolveEngineExecutable({
    ...options,
    engine: 'codex',
    binaryName: 'codex',
    overrideEnvVar: 'WALNUT_CODEX_PATH',
  })
}

/**
 * Selection policy lives in ONE place (engine-probe.inspectExecutable) so the
 * catalog's "installed?" answer and this launch-time resolution can never
 * disagree. This wrapper only turns a rejection into the granular reason the
 * override error messages need.
 */
function inspectExecutableCandidate(candidate: string, cwd: string): ExecutableCandidateResult {
  const executable = resolveOverridePath(candidate, cwd)
  const verdict = inspectExecutable(executable)
  if (verdict.executable) return { executable: verdict.executable }
  // A PATH entry inside node_modules is the npm-injected-shim hazard: forbidden
  // outright, no filesystem detail worth reporting.
  if (verdict.rejection === 'npm_injected_path') return { failure: 'override_forbidden' }

  let canonicalPath: string
  try {
    canonicalPath = fsModule.realpathSync(executable)
  } catch {
    return { failure: 'override_missing' }
  }
  if (verdict.rejection === 'walnut_bundled') {
    return { failure: 'override_forbidden', canonicalPath }
  }

  try {
    if (!fsModule.statSync(canonicalPath).isFile()) {
      return { failure: 'override_not_file', canonicalPath }
    }
    fsModule.accessSync(executable, fsModule.constants.X_OK)
  } catch {
    return { failure: 'override_not_executable', canonicalPath }
  }

  // Keep the requested symlink path: dispatch wrappers may depend on argv[0].
  return { executable, canonicalPath }
}

function invalidOverrideError(
  engine: SessionEngine,
  label: string,
  overrideEnvVar: string,
  override: string,
  result: ExecutableCandidateResult,
  cwd: string,
): EngineExecutableError {
  const absolute = path.resolve(cwd, override)
  switch (result.failure) {
    case 'override_forbidden': {
      const canonical = result.canonicalPath && result.canonicalPath !== absolute
        ? `; it resolves inside node_modules (${result.canonicalPath})`
        : ''
      return new EngineExecutableError(
        engine,
        'override_forbidden',
        `${overrideEnvVar} must point outside node_modules: ${absolute}${canonical}. `
          + `Choose a system ${label} executable or unset the override to use discovery.`,
        absolute,
      )
    }
    case 'override_not_file':
      return new EngineExecutableError(
        engine,
        'override_not_file',
        `${overrideEnvVar} is not a file: ${absolute}. Set it to the ${label} executable.`,
        absolute,
      )
    case 'override_not_executable':
      return new EngineExecutableError(
        engine,
        'override_not_executable',
        `${overrideEnvVar} is not executable: ${absolute}. Fix its permissions or choose another system ${label} executable.`,
        absolute,
      )
    default:
      return new EngineExecutableError(
        engine,
        'override_missing',
        `${overrideEnvVar} does not exist: ${absolute}. Fix it or unset the override to use system discovery.`,
        absolute,
      )
  }
}

/**
 * Bus destinations per normalized event — mirrors the native emitter exactly
 * (claude-code-session.ts): streaming/display events → 'main-ai' only (its
 * server.ts subscriber is the single buffer+broadcast path to the browser);
 * result/error additionally → 'session-runner' (status persistence + queue
 * drain via processNext); permission events → 'main-ai' (urgent).
 * The old blanket ['*'] double-delivered every delta (web-ui subscriber
 * re-broadcast what main-ai already sent) — text rendered twice per chunk.
 */
const ACP_EVENT_DESTINATIONS: Record<string, string[]> = {
  'session:text-delta': ['main-ai'],
  'session:thinking-delta': ['main-ai'],
  'session:tool-use': ['main-ai'],
  'session:tool-result': ['main-ai'],
  'session:system-event': ['main-ai'],
  'session:reply-held': ['main-ai'],
  'session:usage-update': ['main-ai'],
  'session:result': ['main-ai', 'session-runner'],
  'session:error': ['main-ai', 'session-runner'],
  'session:permission-request': ['main-ai'],
  'session:permission-resolved': ['main-ai'],
}

export function acpEventDestinations(eventName: string): string[] {
  return [...(ACP_EVENT_DESTINATIONS[eventName] ?? ['main-ai'])]
}

/** Hint kind of the note a user prompt carries after a status question was cut (noteControlCut). */
export const CONTROL_CUT_HINT_KIND = 'status-question-cut'
export const CONTROL_CUT_NOTE = 'An earlier "[Walnut status question]" in this conversation was cut off before you answered it. '
  + 'Do not answer it now and do not write FOR_USER_ lines: answer only the message below.'

export function sessionMcpServerToAcp(
  name: string,
  server: { command: string; args?: string[]; env?: Record<string, string> },
): AcpMcpServer {
  return {
    name,
    command: server.command,
    args: [...(server.args ?? [])],
    env: Object.entries(server.env ?? {}).map(([envName, value]) => ({ name: envName, value })),
  }
}

export { parseCodexBaseConfig }

/**
 * Environment for the ACP worker + adapter (and therefore for every shell the
 * provider spawns inside the session).
 *
 * `WALNUT_SESSION_ID` is the managed-session identity the in-session `walnut` CLI
 * reads to resolve its own sid against the daemon gateway. The native `claude`
 * spawn sets it in daemon-standalone.ts; without it here, a
 * Codex session has no managed identity at all. We deliberately do NOT set
 * `WALNUT_AGENT_SOCKET`: the
 * daemon's gateway resolves caller sids against its native-CLI session map,
 * which does not track ACP runtime ids, so advertising the socket would only
 * turn "not a managed session" into a confusing `unknown_caller`.
 */
/**
 * Add the launching server's API env to the walnut MCP mount: the provider spawns
 * MCP servers with the env list it is given, so inheriting the adapter's env is
 * not something to count on. Other mounts are left exactly as configured.
 */
export function withWalnutApiEnv(servers: AcpMcpServer[], walnutEnv: Record<string, string>): AcpMcpServer[] {
  const entries = Object.entries(walnutEnv)
  if (entries.length === 0) return servers
  return servers.map((server) => server.name !== 'walnut' ? server : {
    ...server,
    env: [
      ...server.env.filter((entry) => !(entry.name in walnutEnv)),
      ...entries.map(([name, value]) => ({ name, value })),
    ],
  })
}

export function buildAcpAdapterEnv(
  systemCodex: string | undefined,
  options: {
    disableProjectInstructions?: boolean
    developerInstructions?: string
    baseConfig?: Record<string, unknown>
    sessionId?: string
    /** Startup approval preset (adapter env INITIAL_AGENT_MODE). */
    initialAgentMode?: string
    /** Env pointing in-session Walnut clients at the launching server (self-api-root.ts). */
    walnutApiEnv?: Record<string, string>
    /** engines.codex.provider.model_prefix: the patched adapter builds Codex a model catalog for those ids. */
    codexModelPrefix?: string
  } = {},
): Record<string, string> | undefined {
  const existingInstructions = typeof options.baseConfig?.developer_instructions === 'string'
    ? options.baseConfig.developer_instructions.trim()
    : ''
  const walnutInstructions = options.developerInstructions?.trim() ?? ''
  const developerInstructions = [existingInstructions, walnutInstructions].filter(Boolean).join('\n\n')
  const config = {
    ...(options.baseConfig ?? {}),
    ...(options.disableProjectInstructions ? { project_doc_max_bytes: 0 } : {}),
    ...(developerInstructions ? { developer_instructions: developerInstructions } : {}),
  }
  const env = {
    ...(systemCodex ? { CODEX_PATH: systemCodex } : {}),
    ...(Object.keys(config).length > 0 ? { CODEX_CONFIG: JSON.stringify(config) } : {}),
    ...(options.sessionId ? { WALNUT_SESSION_ID: options.sessionId } : {}),
    ...(options.initialAgentMode ? { INITIAL_AGENT_MODE: options.initialAgentMode } : {}),
    ...(options.codexModelPrefix ? { [CODEX_MODEL_PREFIX_ENV]: options.codexModelPrefix } : {}),
    ...(options.walnutApiEnv ?? {}),
  }
  return Object.keys(env).length > 0 ? env : undefined
}

/**
 * Operator env overlay for an engine's adapter process, from walnut config:
 *
 *   engines:
 *     goose:
 *       env:
 *         AWS_PROFILE: my-bedrock-profile   # set for the adapter
 *         AWS_BEARER_TOKEN_BEDROCK: null    # UNSET an inherited variable
 *
 * This is how a provider CLI gets its credentials when walnut launches it:
 * the adapter inherits the SERVER's env, not the user's shell, so a goose or
 * opencode that works in a terminal still fails from the UI without this.
 *
 * A YAML `null` maps to '' here; the spawn site (mergeAcpSpawnEnv) DELETES
 * empty-string entries from the merged env instead of setting them — an unset
 * must remove the inherited value (an empty AWS_BEARER_TOKEN_BEDROCK would
 * still be preferred over a profile by the AWS SDK's credential chain).
 * Values are used verbatim; anything that is not a string or null is ignored.
 */
export function engineEnvOverlayFromConfig(
  config: unknown,
  engineId: SessionEngine,
): Record<string, string> | undefined {
  const raw = (config as { engines?: Record<string, { env?: unknown } | undefined> } | null | undefined)
    ?.engines?.[engineId]?.env
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const overlay: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key) continue
    if (value === null) overlay[key] = ''
    else if (typeof value === 'string') overlay[key] = value
  }
  return Object.keys(overlay).length > 0 ? overlay : undefined
}

export interface AcpSessionConfig {
  taskId: string
  project: string
  cwd: string
  /** The Walnut permission mode (a start that names none passes DEFAULT_SESSION_MODE). */
  mode: SessionMode
  /** The start named `mode` itself: it then wins over the engine's own config file
   *  (acp-permission-posture.ts resolveCodexStartPreset). */
  modeNamed?: boolean
  /** The preset a new Codex session starts in, taken over from the session before it: it wins over the
   *  mode's own preset and over any config file (core/sessions/carried-permission.ts). */
  startPreset?: string
  /** Which ACP engine backs this session. Defaults to codex (back-compat). */
  engine?: SessionEngine
  /** Lane binding (Personal AI chat conversation) — persisted on the record at
   * establish so getSessionByLane finds the codex session (capacity/list
   * exemptions ride the same field). */
  lane?: string
  /** Existing provider session to resume (lazy resume path). */
  providerSessionId?: string
  /** Existing runtimeId (resume) — fresh one generated when absent. */
  runtimeId?: string
  /** Last terminal journal offset persisted on the session record. */
  consumedOffset?: number
  acpJournalPath?: string
  acpConfig?: Record<string, string>
  /** Disable cwd AGENTS.md discovery for chat lanes rooted in Walnut's data directory. */
  disableProjectInstructions?: boolean
  /** Walnut-owned developer instructions for a Main Agent lane. */
  developerInstructions?: string
  /** The Walnut agent this session runs as (Main, an ask): its prompt half (prompt-blocks.ts acpPersonaProfile), kept on the record. */
  profile?: SessionRecord['profile']
  /** Walnut MCP command for a Main Agent lane, independent of the global ACP opt-in. */
  walnutMcpServer?: AcpMcpServer
  /**
   * The host the session runs on (a key of config.hosts); absent or '__local__' =
   * this machine. On another host the host's daemon builds the worker and adapter
   * commands itself from `hostAdapterSpec` (acp-host-artifacts.ts).
   */
  host?: string
  /** Test override: direct daemon ws URL (MockDaemon / ephemeral daemon). */
  directWsUrl?: string
  /** Test override: worker/adapter command vectors. */
  artifacts?: { workerCmd: string[]; adapterCmd: string[] }
  /** Called when the daemon reports the worker dead. The worker does NOT write
   * a terminal journal fact at death (tail repair happens on the NEXT acpStart),
   * so no session:result fires and queued messages would wait for an unrelated
   * poke — the runner uses this to schedule a queue drain (lazy resume). */
  onWorkerDead?: (session: AcpSession) => void
  /** Called once this session has another id, `previousId` its old one: the runner delivers what was queued under it.
   * Again when the old id is retired (`late`), for what a page that had not heard of the new one sent to it meanwhile. */
  onIdReplaced?: (session: AcpSession, previousId: string, late: boolean) => void
}

/**
 * `acpStart` is the cold-resume path: the daemon spawns a worker, then runs
 * `initialize` + `session/load` (or `session/new`) against a real provider.
 * The worker budgets each of those provider ops at 120s (acp-daemon.ts
 * OP_TIMEOUT_MS), so the daemon can legitimately hold this RPC open well past
 * the default 30s command timeout — a cold Codex app-server startup replaying a
 * long thread is inherently slow, exactly like a native cold `--resume`. Give
 * the RPC a budget that clears the worker's own initialize + load ceiling with
 * headroom, so a slow-but-healthy resume is NOT killed and reported as a
 * spurious `acpStart (30000ms)` timeout (which cascaded into re-attach /
 * processNext / restore-permission failures). Every other acp* RPC (send,
 * cancel, respond) is bounded on the worker side and ACKs immediately, so they
 * keep the default timeout.
 */
const ACP_COLD_RESUME_TIMEOUT_MS = 5 * 60_000

/** How long a cold load waits for the engine's default model before going on without it. */
const FOLLOW_DEFAULT_MODEL_WAIT_MS = 5_000
/** A cached engine default model older than this may predate the user's change. */
const FOLLOW_DEFAULT_MODEL_CACHE_MS = 60_000
/** How long a user's prompt lets a turn-end status question finish before aborting it. */
export const STATUS_QUESTION_FINISH_MS = 8_000

/**
 * Split an ACP catalog model id into its base id and reasoning effort.
 * The catalog advertises effort-qualified ids ("base[effort]") while the
 * adapter's `model` config option only accepts the BASE id, so both halves are
 * needed — and the persisted `acpModel` may be either shape (setModel sends the
 * base but persists the qualified id). ONE parser so the record write and the
 * config write can never disagree about where the split is.
 */
export function splitAcpModelId(modelId: string): { base: string; effort?: string } {
  if (modelId.startsWith('[')) {
    try { if (Array.isArray(JSON.parse(modelId))) return { base: modelId } } catch { /* An effort suffix is not JSON. */ }
  }
  const match = /^(.*?)\[([^\]]+)\]$/.exec(modelId)
  return match ? { base: match[1], effort: match[2] } : { base: modelId }
}

export { CONTROL_PROMPT_GUARD }

export { permissionOptionFor }

/** A status question ended because the model reached for a tool; `partialText` is what it wrote first. */
export class ControlToolRefusedError extends Error {
  constructor(readonly partialText: string) {
    super('the model started a tool during a status question, so the question was ended')
    this.name = 'ControlToolRefusedError'
  }
}

/** The message was taken back before its prompt went to the worker (withdrawUnsent): whoever took it has its queue row. */
export class DeliveryWithdrawnError extends Error {
  /** `cut`: a Stop ended it after its prompt had gone out (stopSends), so its row is not put aside yet (drainAcpPrompt). */
  constructor(readonly cut = false) {
    super('The message was taken back before it reached the session')
    this.name = 'DeliveryWithdrawnError'
  }
}

/** One send on its way to the worker. `gone`: its prompt was handed over. */
interface SendUnderWay {
  id: string; gone: boolean
  /** Taken back before its prompt went (withdrawUnsent): its row is with whoever took it. */
  withdrawn: boolean
  /** A Stop came after its prompt went: no turn of it may run on, and its send answers for its row. */
  cut?: boolean
  /** The send is over, however it ended. */
  done: Promise<void>
  /** A prompt the worker took after the Stop could not be ended: why. */
  stopFailed?: unknown
}

interface PendingSelfReport {
  commandId: string
  /** Its own control-prompt-accepted was read: frames before it are an earlier question's stragglers. */
  started: boolean
  toolRefused: boolean
  chunks: string[]
  promise: Promise<string>
  resolve: (text: string) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface PendingPermission {
  requestId: string
  toolName: string
  input?: Record<string, unknown>
  options: Array<{ optionId?: string; kind?: string; name?: string }>
  receivedAt: number
  /** The provider's own tool kind (`execute`, `edit`, `switch_mode`…), for acpAutoAnswer. */
  kind?: string
  title?: string
  /** The request's own `_meta` (acp-permission-posture.ts reads Codex's command there). */
  meta?: Record<string, unknown>
}

/** How long the archived redirect of a replaced ACP session id stays readable after the clients were told its new id. */
export const ACP_REDIRECT_RETIRE_MS = 5_000

/**
 * Delete the row `previousSessionId` left by an identity replacement (its archived redirect),
 * once ACP_REDIRECT_RETIRE_MS has passed: only while it is still this runtime's (`ours`) and
 * redirects nowhere else. A failure leaves the redirect, which the next attach of that id finishes.
 */
function retireAcpRedirectLater(
  previousSessionId: string,
  replacementId: string,
  ours: (record: import('../core/types.js').SessionRecord) => boolean,
  retired: () => void,
): void {
  armKept(storeWork(), ACP_REDIRECT_RETIRE_MS, () => (async () => {
    const { getAcpIdentityReplacementTarget } = await sessionPort().records.loadTracker()
    const redirect = await getSessionByClaudeId(previousSessionId)
    if (!redirect || !ours(redirect)) return
    const target = getAcpIdentityReplacementTarget(redirect)
    if (target !== null && target !== replacementId) return
    await deleteSessionRecords(new Set([previousSessionId]), 'acp-identity-replaced').finally(retired)
  })().catch((err) => {
    log.session.warn('ACP identity replacement: the old id\'s redirect stays until its next attach', {
      previousSessionId, replacementId, error: err instanceof Error ? err.message : String(err),
    })
  }))
}

export class AcpSession {
  readonly runtimeId: string
  readonly taskId: string
  readonly project: string
  /** Effective engine. Always an ACP engine: an AcpSession IS the ACP runtime,
   *  so a missing/native/unknown request degrades to codex rather than to the
   *  default engine (which would make every capability lookup answer 'native'). */
  readonly engineId: SessionEngine
  private cfg: AcpSessionConfig
  private conn: DaemonConnection | null = null
  private offEvent: (() => void) | null = null
  private _providerSessionId: string | null
  /** A provider thread this instance minted that has not read Walnut's session
   *  context yet. Only engines with no instructions channel owe it (every ACP
   *  engine but Codex): their first prompt carries it (sessionContextPrefix). */
  private _contextOwed = false
  /** The write of the last compaction it saw: the next prompt waits for it. */
  private _compactionNoted: Promise<void> = Promise.resolve()
  /** Prompts asked of the worker, kept to tell a retry from a first send. */
  private _askedCommands = new Set<string>()
  /** A status question ended before its answer: the next user prompt says so (noteControlCut). */
  private _controlCut = false
  private _mode: SessionMode
  private _active = false
  /** This worker outlives the host's daemon ('acp-survive-v1'): a command whose link went is asked again by its id. */
  private _survive = false
  private _turnActive = false
  /** Commands the last turn left running (direct Codex, `background-work`): the session is on the job. */
  private _backgroundWork: BackgroundTerminal[] = []
  /** Ended commands reported during a turn: the session is woken with them once that turn ends. */
  private _pendingWake: { finished: FinishedTerminal[]; v: number } | null = null
  /** Moves at every stop, stop of the session and detach: a wake from before it is no longer wanted. */
  private _backgroundEpoch = 0
  /** Latest line consumed by this in-memory instance (survives reconnects). */
  private _seenV: number
  /** Last terminal offset durably committed to SessionRecord. */
  private _committedV: number
  private _cursorSeeded = false
  private _cursorCommit: Promise<void> = Promise.resolve()
  /** Cursor commits chained and not ended yet (cursorCommitting). */
  private _cursorPending = 0
  private _establishing: Promise<string> | null = null
  private _turnHadError = false
  /** The adapter ends a quota-exhausted turn with a refusal (its initialize says who it is): no safeguard stop. */
  private _refusalIsUsageLimit = false
  /** The provider's usage-limit words when the usage limit ended this turn (the record's errorMessage). */
  private _turnLimitText: string | null = null
  /** The words of the turn's error row (a stall, an engine that kept retrying), for the record's errorMessage. */
  private _turnErrorText: string | null = null
  /** Turn boundaries seen in the journal: a steer the live turn refused is not asked again in it. */
  private _turnEpoch = 0
  private _steerRefusedEpoch = -1
  /** Queue rows (walnutMessageId) this instance saw the worker take, as a prompt or a steer. */
  private _takenMessageIds = new Set<string>()
  /** Of them, the rows the running turn took: its end names them (the delivery ledger, sessions/delivery-turns.ts). */
  private _turnRows: string[] = []
  /** Commands with an observed terminal fact. Recovery may append a missing
   * prompt-accepted fact after daemon repair already closed the turn. */
  private _terminalCommands = new Set<string>()
  /** The person's end each command this object sent was sent over (personEndOf at the send: that
   *  Stop's time, null when the row was not a person's end): its turn's end is new work over that
   *  Stop, and is held only by a later one (commitTerminal). */
  private _sentOverPersonEnd = new Map<string, string | null>()
  /** When the worker took each prompt this object read (its journal's prompt-intent record, else its
   *  prompt-accepted one; the record's own time, ms): which side of a person's Stop the prompt came
   *  in on, for a prompt this object did not send (acpPromptOverPersonEnd). The intent is written as
   *  the worker takes it; a crash repair writes a missing prompt-accepted later, so it comes second.
   *  Kept only for a worker on this machine (not `remote`): one clock stamps both times. */
  private _promptTakenAt = new Map<string, number>()
  private _lastActivityTs = Date.now()
  private _journalPath: string | undefined
  private _capabilities: AcpCapabilitySnapshot | undefined
  private _models: AcpModelCatalog = { availableModels: [] }
  private _configOptions: AcpConfigOption[] = []
  /** requestId → pending permission. A Map, not a single slot: codex can hold
   * several outstanding requests at once (observed perm-2 + perm-3 in the
   * 2026-08-10 incident; the single slot could only track one and the other
   * died unanswerable). */
  private readonly _pendingPermissions = new Map<string, PendingPermission>()
  private readonly _emittedPermissionRequestIds = new Set<string>()
  private _pendingPermissionCommit: Promise<void> = Promise.resolve()
  private _selfReport: PendingSelfReport | null = null
  /** Status questions run one at a time, each for its own answer (requestTurnCompleteSelfReport). */
  private _controlTail: Promise<void> = Promise.resolve()
  /** Bumped by a user prompt, an abort, a stop or a detach: a status question still queued
   *  then is dropped, never sent after them. */
  private _controlEpoch = 0
  /** The cancel of a status question that ran out of time, while it is still in flight. */
  private _controlCancel: Promise<void> | null = null
  private readonly normalizer: AcpStreamNormalizer
  /** establish loaded an existing thread into a new worker (followEngineDefaultModel). */
  private _coldLoaded = false
  /** The composer's turn speed readout, measured from the journal (see acp-turn-speed.ts). */
  private readonly _speed = new AcpTurnSpeedMeter()
  private _speedEmitAt = 0
  /** Latest usage_update, written to the record at turn end (one write per turn). */
  private _lastContext: { used: number; size: number } | null = null
  /** The engine named its compaction itself: the fall in its context use that follows is that one. */
  private _compactionNamed = false
  /** The context use the record held when this server took the session over: what its first report is compared with. */
  private _contextBefore: Promise<{ used: number; size: number } | null> | null = null
  /** The adapter `mode` preset this session chose (its record's acpConfig.mode, or a
   *  pick through the control): an asking one stands over the Walnut mode. */
  private _chosenMode: string | undefined
  /** The preset Walnut started the adapter in, persisted by the start (startAgentMode). */
  private _startAgentMode: string | undefined
  /** config `session.auto_approve_bypass` (default on), read at establish. */
  private _autoApproveBypass = true
  /** Requests Walnut is answering now: one answer each, whichever path saw it first. */
  private readonly _autoAnswering = new Set<string>()
  /** Requests Walnut could not answer: they are a person's now (autoAllow). */
  private readonly _autoFailed = new Set<string>()

  constructor(cfg: AcpSessionConfig) {
    this.cfg = cfg
    this.taskId = cfg.taskId
    this.project = cfg.project
    const requestedEngine = resolveEngine(cfg.engine ?? 'codex')
    this.engineId = isAcpEngine(requestedEngine) ? requestedEngine : 'codex'
    this.runtimeId = cfg.runtimeId ?? `acp-${crypto.randomBytes(8).toString('hex')}`
    this._providerSessionId = cfg.providerSessionId ?? null
    this._mode = cfg.mode
    this._chosenMode = cfg.acpConfig?.mode
    const initialOffset = validOffset(cfg.consumedOffset) ? cfg.consumedOffset : 0
    this._seenV = initialOffset
    this._committedV = initialOffset
    this._cursorSeeded = cfg.consumedOffset !== undefined
    this._journalPath = cfg.acpJournalPath
    this.normalizer = new AcpStreamNormalizer(new AcpJournalProjector(this.runtimeId))
  }

  // ── Contract getters (subset of ClaudeCodeSession's surface) ──
  get sessionId(): string | null { return this._providerSessionId }
  get engine(): SessionEngine { return this.engineId }
  /** Storage shape for the record's `engine` field: ACP records ALWAYS carry an
   *  explicit engine (only the default engine persists as undefined). */
  private get persistedEngine(): SessionEngine {
    return normalizeEngine(this.engineId) ?? 'codex'
  }
  get active(): boolean { return this._active }
  get mode(): SessionMode { return this._mode }
  get cwd(): string { return this.cfg.cwd }
  /** Its folder was gone and Walnut moved it (core/sessions/folder-gone.ts): the next worker starts here. */
  adoptCwd(cwd: string): void { this.cfg = { ...this.cfg, cwd } }
  get host(): string { return this.cfg.host && this.cfg.host !== '__local__' ? this.cfg.host : '__local__' }
  /** The session runs on another host's daemon (AcpSessionConfig.host). */
  private get remote(): boolean { return this.host !== '__local__' }
  get activity(): 'processing' | 'idle' { return this._turnActive ? 'processing' : 'idle' }
  /**
   * The session's own work that runs on after its turn (core/sessions/outliving-work.ts): a command
   * its last turn left running. Read by every place that asks the runner (sessionRunner.outlivingWorkOf):
   * the task reads Working, the idle reap waits, a request is not settled by the turn's end.
   */
  get outlivingWork(): OutlivingSource[] {
    return this._active && !this._turnActive && this._backgroundWork.length > 0 ? ['background'] : []
  }
  /** The commands its last turn left running, as Codex names them. */
  get backgroundCommands(): string[] { return this._backgroundWork.map((t) => t.command).filter(Boolean) }
  get hasPendingPermission(): boolean { return this._pendingPermissions.size > 0 }
  /** A record write of its cursor or turn state is chained and not done (host-resume.ts: not at rest yet). */
  get cursorCommitting(): boolean { return this._cursorPending > 0 }

  /** Count the commit just chained onto _cursorCommit until it ends (the chain never rejects). */
  private trackCursorCommit(): void {
    this._cursorPending++
    void this._cursorCommit.finally(() => { this._cursorPending-- })
  }
  /** True while we hold a live daemon connection and an established worker —
   * i.e. `activity === 'processing'` is trustworthy, not a stale flag. */
  get workerLive(): boolean { return this._active && (this.conn?.connected ?? false) }
  get modelCatalog(): AcpModelCatalog {
    return {
      ...this._models,
      availableModels: this._models.availableModels.map((model) => ({ ...model })),
    }
  }
  get sessionControls(): AcpConfigOption[] {
    return this._configOptions.map((control) => ({
      ...control,
      options: control.options.map((option) => ({ ...option })),
    }))
  }

  /**
   * Record patch carrying the provider-advertised display name for `modelId`.
   *
   * Qualified id first, then the base id: setModel applies the base to the
   * adapter but persists the qualified id, so either shape can be the current
   * model. Empty patch when the catalog isn't loaded yet — a blind write there
   * would erase a good name an earlier turn persisted.
   */
  private acpModelNamePatch(modelId: string): { acpModelName?: string } {
    if (this._models.availableModels.length === 0) return {}
    const { base } = splitAcpModelId(modelId)
    const hit = this._models.availableModels.find((m) => m.modelId === modelId)
      ?? this._models.availableModels.find((m) => m.modelId === base)
    // KEEP the `name !== modelId` guard: snapshotAcpModels defaults a missing
    // `name` to the modelId, so equality means "the adapter advertised no name".
    // Storing it would let the raw qualified id beat the client-side prettifier.
    // undefined is a deliberate CLEAR of a stale name from the previous model.
    return { acpModelName: hit && hit.name !== hit.modelId ? hit.name : undefined }
  }

  /** Get pending permission requests in the provider-neutral API/UI shape. */
  getPendingPermissionRequests(): Array<{
    requestId: string
    toolName?: string
    input?: Record<string, unknown>
    reason?: string
    acpOptions?: Array<{ optionId?: string; kind?: string; name?: string }>
  }> {
    // What Walnut answers itself is never shown (acp-permission-posture.ts).
    return [...this._pendingPermissions.values()].filter((p) => !this.autoAnswerOf(p)).map(({ requestId, toolName, input, options }) => ({
      requestId, toolName, input, acpOptions: options,
    }))
  }

  // ── Connection ──

  /** `waitOutSwap`: the start, which waits for the link to a host's new Walnut server in a swap (core/hosts/link.ts). */
  private async ensureConn(o: { waitOutSwap?: boolean } = {}): Promise<DaemonConnection> {
    if (this.conn?.connected) return this.conn
    if (this.remote && !this.cfg.directWsUrl) return this.adoptConn(await (await import('../core/hosts/link.js')).link(this.host, { waitOutSwap: o.waitOutSwap === true }))
    if (this.cfg.directWsUrl) return this.adoptConn(await getDirectDaemonConnection('__local__', this.cfg.directWsUrl))
    // The daemon's address now, never one read before it started again (local-daemon-dial.ts).
    return this.adoptConn(await getLocalDaemonConnection())
  }

  /** A command to the worker, asked again by its id when its link went and the worker survives (acp-ask-once.ts). */
  private ask(conn: DaemonConnection, cmd: string, params: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>> {
    return askOnce({ conn, reconnect: () => this.ensureConn(), survive: this._survive, cmd, params, timeoutMs }) as Promise<Awaited<ReturnType<DaemonConnection['send']>>>
  }

  private adoptConn(conn: DaemonConnection): DaemonConnection {
    // Daemon restart replaces the pooled connection — re-register the event
    // handler on the NEW instance or journal frames never reach us again.
    if (conn !== this.conn) {
      this.offEvent?.()
      this.offEvent = conn.onEvent((ev) => this.handleDaemonEvent(ev))
      this.conn = conn
    }
    return this.conn!
  }

  /** Re-subscribe the current daemon WebSocket after an in-place reconnect. */
  async reattachWatcher(): Promise<boolean> {
    try {
      const conn = await this.ensureConn()
      // The pooled DaemonConnection survives ordinary WS flaps. Rebind even
      // when its identity is unchanged so this listener follows the new socket.
      this.offEvent?.()
      this.offEvent = conn.onEvent((ev) => this.handleDaemonEvent(ev))
      this.conn = conn

      const result = await conn.send('acpSubscribe', {
        sid: this.runtimeId,
        fromOffset: this._seenV,
      })
      if (result.ok) {
        log.session.info('acp: re-subscribed journal after reconnect', {
          sessionId: this.trackingId(),
          runtimeId: this.runtimeId,
          fromOffset: this._seenV,
        })
        return true
      }
      log.session.warn('acp: journal re-subscribe failed', {
        sessionId: this.trackingId(),
        runtimeId: this.runtimeId,
        fromOffset: this._seenV,
        error: result.error,
      })
      return false
    } catch (error) {
      log.session.warn('acp: journal re-subscribe threw', {
        sessionId: this.trackingId(),
        runtimeId: this.runtimeId,
        fromOffset: this._seenV,
        error: error instanceof Error ? error.message : String(error),
      })
      return false
    }
  }

  private handleDaemonEvent(ev: DaemonEvent): void {
    if (ev.sid !== this.runtimeId) return
    if (ev.ev === 'jsonl' && typeof ev.line === 'string') {
      const v = typeof ev.v === 'number' ? ev.v : 0
      if (v <= this._seenV) return
      this._seenV = v
      this.consumeJournalLine(ev.line, v)
      return
    }
    if (ev.ev === 'acp_state' && ev.state === 'dead') {
      this._active = false
      this._turnActive = false
      this.dropBackgroundWork('worker-gone')
      this._pendingPermissions.clear()
      this.persistPendingPermission(true)
      this.cfg.onWorkerDead?.(this)
    }
  }

  /** Normalize one journal record → re-emit as Walnut bus events. */
  private consumeJournalLine(line: string, v: number): void {
    let record: JournalRecord
    try { record = JSON.parse(line) as JournalRecord } catch { return }
    this._lastActivityTs = Date.now()
    this.consumeSelfReportRecord(record)

    // Track turn/pending state from meta facts (worker-observed, authoritative).
    if (record.kind === 'meta') {
      const t = record.event.type
      if (t === 'background-work') this.noteBackgroundWork(record.event, v)
      if (t === 'prompt-accepted' || t === 'steer-accepted') {
        this.noteTaken(record.event.walnutMessageId)
        if (record.event.walnutMessageId) this._turnRows.push(record.event.walnutMessageId)
      }
      // Only for a worker on this machine: its time and the Stop's are then one clock. A remote
      // worker's clock may run ahead of this one, so its prompt keeps a person's Stop (no takenAt).
      // A prompt-intent always sets it (the same command sent again is taken again); a
      // prompt-accepted only fills one that is missing.
      if ((t === 'prompt-intent' || t === 'prompt-accepted') && !this.remote && typeof record.ts === 'number'
        && (t === 'prompt-intent' || !this._promptTakenAt.has(record.event.commandId))) {
        if (this._promptTakenAt.size >= 256) this._promptTakenAt.clear()
        this._promptTakenAt.set(record.event.commandId, record.ts)
      }
      if (t === 'prompt-accepted') {
        const terminalAlreadyObserved = this._terminalCommands.has(record.event.commandId)
        if (!terminalAlreadyObserved) this._turnActive = true
        void this.commitPromptAcceptance(
          record.event.commandId,
          terminalAlreadyObserved,
        ).catch(() => {})
      }
      if (t === 'turn-started'
        && !this._terminalCommands.has(record.event.commandId)) {
        this._turnActive = true
        this._turnEpoch++
      }
      if (t === 'turn-ended' || t === 'turn-interrupted') {
        this._turnEpoch++
        if (record.event.commandId) {
          this._terminalCommands.add(record.event.commandId)
        }
        this._turnActive = false
      }
      if (t === 'error' && !isOpRefusalRecord(record.event)) {
        this._turnHadError = true
        // The worker journals only safe words (Walnut's own, or a fixed sentence per kind): the session says why it failed.
        if (typeof record.event.message === 'string' && record.event.message) this._turnErrorText = record.event.message
      }
      if (t === 'permission-answered' || t === 'permission-auto-cancelled') {
        if (this._pendingPermissions.delete(record.event.providerRequestId)) {
          this.persistPendingPermission()
        }
      }
    }

    this.meterTurnSpeed(record)

    // The turn's error is a usage limit: the facts ride its session:error to the usage-limit wait.
    const usageLimit = record.kind === 'meta' && record.event.type === 'error' && v > this._committedV
      ? this.usageLimitOf(record.event as { errorKind?: string; resetsAt?: number }) : undefined
    // The turn's error is the CLI's missing sign-in: the engine and host ride its session:error (the chat offers Settings).
    const signIn = record.kind === 'meta' && record.event.type === 'error' && (record.event as { errorKind?: string }).errorKind === 'auth_required'
      ? this.signInFacts() : null
    let cutEnd: Record<string, unknown> | undefined
    for (const { name, payload } of this.normalizer.normalize(record)) {
      const full: Record<string, unknown> = { ...payload, sessionId: this.trackingId(), taskId: this.taskId }
      if ((name === 'session:result' || name === 'session:error') && v > this._committedV && this._turnRows.length > 0
        && !(record.kind === 'meta' && record.event.type === 'error' && isOpRefusalRecord(record.event))) full.rowIds = [...this._turnRows]
      if (name === 'session:error' && usageLimit) {
        full.usageLimit = usageLimit
        this._turnLimitText = usageLimit.text ?? null
      }
      if (name === 'session:error' && signIn) {
        full.signIn = { engine: signIn.engine, host: signIn.host, hostName: signIn.hostName }
        full.error = signIn.words
      }
      // Its own command runs on (or ended, and its wake is on the way): the turn ended, the work did
      // not, so the task stays in progress (server.ts session-result, as for a Claude background command).
      if (name === 'session:result' && (this._backgroundWork.length > 0 || this._pendingWake)) full.detachedBgActive = true
      // The model's safeguards refused the turn (the protocol's own stop reason): the safeguard switch counts it.
      if (name === 'session:result' && v > this._committedV && !this._refusalIsUsageLimit) {
        const refused = safeguardStopOfAcpStopReason(full.stopReason)
        if (refused) full.safeguardStop = { ...refused, ...(this._models.currentModelId ? { model: this._models.currentModelId } : {}) }
      }
      if (name === 'session:permission-request') {
        const requestId = full.requestId as string
        const options = (full.acpOptions as Array<{ optionId?: string; kind?: string; name?: string }>) ?? []
        const rawParams = record.kind === 'acp'
          ? (record.frame as { params?: { toolCall?: { kind?: unknown; title?: unknown }; _meta?: unknown } } | undefined)?.params
          : undefined
        const rawCall = rawParams?.toolCall
        const rawMeta = rawParams?._meta && typeof rawParams._meta === 'object' ? rawParams._meta as Record<string, unknown> : undefined
        const pending: PendingPermission = {
          requestId,
          toolName: full.toolName as string,
          input: full.input as Record<string, unknown> | undefined,
          options,
          receivedAt: record.ts,
          ...(typeof rawCall?.kind === 'string' ? { kind: rawCall.kind } : {}),
          ...(typeof rawCall?.title === 'string' ? { title: rawCall.title } : {}),
          ...this.permissionMeta(rawMeta),
        }
        this._pendingPermissions.set(requestId, pending)
        this._emittedPermissionRequestIds.add(requestId)
        // Walnut answers what it owns (its own CLI and tools) and everything in a
        // bypass posture, and draws no card for it. Codex snapshots approvalPolicy
        // per turn: a mid-turn switch to full access leaves the CURRENT turn still
        // asking (2026-08-11 incident: 6 more asks after the switch; 2 unanswered
        // ones wedged the turn for ~3min), so "stop asking" is answered here too.
        const auto = this.autoAnswerOf(pending)
        if (auto) {
          void this.autoAllow(requestId, auto, 'incoming')
          continue
        }
        this.persistPendingPermission()
      }
      // A restart cut this turn: restart recovery is offered it before anyone hears its end (commitTerminal).
      if (name === 'session:result' && this.cutByRestart(record)) { cutEnd = full; continue }
      this.tell(name, full)
    }

    if (record.kind === 'meta'
      && (record.event.type === 'turn-ended' || record.event.type === 'turn-interrupted')) {
      this._turnRows = []
      // The wake is queued before the turn's end moves the cursor past the record that told the
      // end: a restart in between reads that record again instead of losing the wake.
      this.firePendingWake()
      this.commitTerminal(v, record, cutEnd)
    }
    // A status question is a turn of the provider's too: an end told at its end waits for it.
    if (record.kind === 'meta' && record.event.type === 'control-ended' && !this._turnActive) this.firePendingWake()
  }

  private firePendingWake(): void {
    const wake = this._pendingWake
    this._pendingWake = null
    if (wake) this.wakeForEndedWork(wake.finished, wake.v)
  }

  /**
   * A `background-work` record: what of the session's own commands runs on after its turn, and
   * which ended. An end wakes the session (core/sessions/background-work-wake.ts), once its turn
   * is over; the last command gone with no news (a stop ended it) hands the task back as a
   * turn's end would have.
   */
  private noteBackgroundWork(event: { running: BackgroundTerminal[]; finished: FinishedTerminal[] }, v: number): void {
    const had = this._backgroundWork.length > 0
    this._backgroundWork = Array.isArray(event.running) ? event.running : []
    const finished = Array.isArray(event.finished) ? event.finished : []
    // A record a restart reads again past the last commit is the same news: the wake's id is the record's.
    if (finished.length && v > this._committedV) {
      if (this._turnActive || this._selfReport) {
        this._pendingWake = { finished: [...(this._pendingWake?.finished ?? []), ...finished], v }
      } else {
        this.wakeForEndedWork(finished, v)
      }
      return
    }
    if (had && this._backgroundWork.length === 0 && !this._turnActive && !this._selfReport && !this._pendingWake) this.handBackAfterBackgroundWork('background-work-gone')
  }

  /**
   * Queue the wake, in order with the cursor's commits (ahead of any that would pass this record).
   * A stop, a stop of the session or a detach after the end was told withdraws it: the epoch moved,
   * and the queue refuses a row from before the latest stop (its stop fence, read when the end was told).
   */
  private wakeForEndedWork(finished: FinishedTerminal[], v: number): void {
    const sessionId = this.trackingId()
    const taskId = this.taskId || undefined
    const epoch = this._backgroundEpoch
    const wanted = () => epoch === this._backgroundEpoch && this._active
    const fence = sessionPort().recovery.loadSessionStop().then(({ sessionStops }) => sessionStops.fence(sessionId))
    fence.catch(() => {})
    this._cursorCommit = this._cursorCommit.then(async () => {
      if (!wanted()) return
      const { wakeForEndedBackgroundWork } = await import('../core/sessions/background-work-wake.js')
      await wakeForEndedBackgroundWork(sessionId, taskId, finished, `qm-bgend-${this.runtimeId}-${v}`, { stopFence: await fence, stillWanted: wanted })
      log.session.info('acp: woken by its own background command ending', { sessionId, taskId, ended: finished.map((f) => f.processId) })
    }).catch((error) => {
      // Withdrawn by a stop: the stop handed the task back.
      const withdrawn = (error as { name?: string })?.name === 'SendNoLongerWantedError'
        || (error as { code?: string })?.code === 'SESSION_STOP_SUPERSEDED'
      if (withdrawn || !wanted()) return
      log.session.warn('acp: background-end wake failed', { sessionId, error: error instanceof Error ? error.message : String(error) })
      // Nobody will carry on for it: the task is handed back as the turn's end would have.
      this.handBackAfterBackgroundWork('background-wake-failed')
    })
    this.trackCursorCommit()
  }

  /** The turn's end skipped its hand-back while its own command ran (detachedBgActive): apply it now. */
  private handBackAfterBackgroundWork(why: string): void {
    const taskId = this.taskId
    if (!taskId) return
    const sessionId = this.trackingId()
    void keepStoreWork(sessionPort().tasks.loadPhase().then(({ applySessionPhase }) =>
      applySessionPhase(taskId, 'session:result', `acp-session:${why}`, { sessionId }),
    )).catch((error) => {
      log.session.warn('acp: hand-back after background work failed', { sessionId, taskId, error: error instanceof Error ? error.message : String(error) })
    })
  }

  /** The worker is gone (or stopped), and every command it ran with it. */
  private dropBackgroundWork(why: string): void {
    const had = this._backgroundWork.length > 0 || this._pendingWake !== null
    this._backgroundEpoch++
    this._backgroundWork = []
    this._pendingWake = null
    if (had) this.handBackAfterBackgroundWork(why)
  }

  /**
   * A worker error that is the subscription's usage limit: the worker names it (errorKind
   * 'usage_limit', with the reset it read on the host), or an older worker's protocol error whose
   * turn ended on the provider's limit words (codex-acp streams them as the turn's last text).
   */
  /**
   * For an engine with its own sign-in (core/agents/engine-sign-in.ts): who and where, and the
   * words a person reads. `config` names the host's label; without it (the synchronous journal
   * reader) the host reads as its alias.
   */
  private signInFacts(config?: { hosts?: Record<string, unknown> }): { engine: string; host: string; hostName: string; words: string } | null {
    if (!engineSignInSpec(this.engineId)) return null
    const hostName = signInHostName(this.host, config)
    return { engine: this.engineId, host: this.host, hostName, words: notSignedInWords(this.engineId, hostName) }
  }

  private usageLimitOf(event: { errorKind?: string; resetsAt?: number }): UsageLimitFacts | undefined {
    // Only the provider's limit words: the answer so far may hold the model's own text before them.
    const words = usageLimitSentence(this.normalizer.answerSoFar())
    if (event.errorKind !== 'usage_limit' && !(event.errorKind === 'protocol' && words)) return undefined
    const now = Date.now()
    const fromText = event.resetsAt ? undefined : parseUsageLimitReset(words, now)
    const resetsAt = event.resetsAt ?? fromText
    return {
      engine: this.engineId,
      ...(resetsAt ? { resetsAt, resetsFrom: 'text' as const } : {}),
      text: words ?? 'Usage limit reached',
    }
  }

  /**
   * This engine compacted its conversation: recorded as Claude Code's boundary is, so everything a
   * compaction drops is due again with the next message, the user's own words first
   * (core/sessions/user-words-readback.ts). These engines run no hook of Walnut's after one.
   */
  private noteCompaction(id: string): void {
    const sid = this._providerSessionId
    if (!sid) return
    log.session.info('acp: the engine compacted its conversation', { sessionId: sid, id })
    this._compactionNoted = keepStoreWork(import('../core/sessions/place-notice.js').then((m) => m.notePlaceCompaction(sid, `acp-${id}`))).then(() => {}, () => {})
  }

  /** The record's own context use, read once, before this server's first turn end writes over it. */
  private contextBefore(): Promise<{ used: number; size: number } | null> {
    const sid = this._providerSessionId
    this._contextBefore ??= !sid ? Promise.resolve(null) : getSessionByClaudeId(sid)
      .then((r) => (r?.contextTokens ? { used: r.contextTokens, size: r.modelMaxWindow ?? 0 } : null)).catch(() => null)
    return this._contextBefore
  }

  /** Feed one journal record to the turn speed meter; emit its readout. */
  private meterTurnSpeed(record: JournalRecord): void {
    if (record.kind === 'meta') {
      const event = record.event
      if (event.type === 'turn-started') {
        this._speed.start(record.ts, this.meterModel())
        this.emitTurnSpeed(record.ts, false)
      } else if (event.type === 'turn-ended' || event.type === 'turn-interrupted') {
        if (!this._speed.active) return
        const usage = event.type === 'turn-ended' ? event.usage : undefined
        const interrupted = event.type === 'turn-interrupted' || (event.type === 'turn-ended' && event.stopReason === 'cancelled')
        const speed = this._speed.finish(record.ts, usage, interrupted)
        this.emitTurnSpeed(record.ts, true)
        const sid = this._providerSessionId
        const context = this._lastContext
        if (sid) {
          void keepStoreWork(updateSessionRecord(sid, {
            lastTurnSpeed: speed,
            ...(context ? { contextTokens: context.used, ...(context.size > 0 ? { modelMaxWindow: context.size, modelMaxWindowSource: 'engine' as const } : {}) } : {}),
          })).catch(() => {})
        }
      }
      return
    }
    if (record.source !== undefined && record.source !== 'live') return
    const frame = record.frame as { method?: unknown; params?: { update?: Record<string, unknown> } } | null
    if (frame?.method !== 'session/update') return
    const update = frame.params?.update
    if (!update) return
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const content = update.content as { type?: unknown; text?: unknown } | undefined
        if (update.sessionUpdate === 'agent_message_chunk' && content?.type === 'text' && typeof content.text === 'string' && saysCompacted(this.engine, content.text)) this.noteCompaction(`said-${record.ts}`)
        const chars = content?.type === 'text' && typeof content.text === 'string' ? content.text.length : 0
        this._speed.chunk(record.ts, chars)
        if (record.ts - this._speedEmitAt >= 400) this.emitTurnSpeed(record.ts, false)
        return
      }
      case 'tool_call':
        if (typeof update.toolCallId === 'string') this._speed.toolCall(record.ts, update.toolCallId)
        this.emitTurnSpeed(record.ts, false)
        return
      case 'tool_call_update':
        if (typeof update.toolCallId === 'string' && (update.status === 'completed' || update.status === 'failed')) {
          this._speed.toolDone(record.ts, update.toolCallId)
          if (isCompactionUpdate(update)) { this._compactionNamed = true; this.noteCompaction(update.toolCallId) }
        }
        return
      case 'usage_update':
        this._speed.usage()
        if (typeof update.used === 'number' && typeof update.size === 'number') {
          const now = { used: update.used, size: update.size }
          if (contextFell(this._lastContext, now)) {
            if (!this._compactionNamed) this.noteCompaction(`fall-${record.ts}`)
            this._compactionNamed = false
          } else if (!this._lastContext && !this._compactionNamed) {
            void this.contextBefore().then((prev) => { if (contextFell(prev, now)) this.noteCompaction(`fall-${record.ts}`) })
          }
          this._lastContext = { used: update.used, size: update.size }
        }
        return
      case 'config_option_update':
        this.adoptProviderConfig(update)
        return
    }
  }

  /**
   * A control the provider changed itself (Codex leaving plan mode once its plan is
   * approved, `/plan`): the session's controls, its stored picks (acpConfig, which a
   * restart replays) and every open window follow, as they do after a person's pick.
   */
  private adoptProviderConfig(update: Record<string, unknown>): void {
    const next = snapshotAcpConfigOptions(update)
    if (next.length === 0) return
    const before = new Map(this._configOptions.map((c) => [c.id, c.currentValue]))
    this._configOptions = next
    const changed = Object.fromEntries(next
      .filter((c) => typeof c.currentValue === 'string' && before.has(c.id) && before.get(c.id) !== c.currentValue)
      .map((c) => [c.id, c.currentValue as string]))
    // One write at a time, in the order Codex changed them: each reads the record the one
    // before it wrote, so a quick plan-then-default never leaves the record on plan.
    this._providerConfigWrites = this._providerConfigWrites
      .then(() => this.persistProviderConfig(changed))
      .catch(() => {})
  }

  private _providerConfigWrites: Promise<void> = Promise.resolve()

  private async persistProviderConfig(changed: Record<string, string>): Promise<void> {
    const sid = this.trackingId()
    if (Object.keys(changed).length > 0) {
      const record = await getSessionByClaudeId(sid).catch(() => undefined)
      await updateSessionRecord(sid, { acpConfig: { ...(record?.acpConfig ?? this.cfg.acpConfig ?? {}), ...changed } }).catch(() => {})
      // Plan vs exec is mirrored onto the record's mode as a person's pick is (session-extras.ts).
      const collaboration = changed.collaboration_mode
      if (record && collaboration !== undefined) {
        const mirrored: SessionMode = collaboration === 'plan' ? 'plan' : record.mode === 'plan' ? 'default' : record.mode ?? 'default'
        if (mirrored !== record.mode) {
          this._mode = mirrored
          const { persistSessionModeChange } = await import('../core/sessions/session-lifecycle.js')
          await persistSessionModeChange(record, sid, mirrored, { modeChosen: record.modeChosen === true }).catch(() => {})
        }
      }
    }
    bus.emit(EventNames.SESSION_CONTROLS_CHANGED, { sessionId: sid, taskId: this.taskId }, ['web-ui'], { source: 'session-runner' })
  }

  /** The model the meter prices and names: the family id, without its effort. */
  private meterModel(): string | undefined {
    const current = this._models.currentModelId
    return current ? splitAcpModelId(current).base : undefined
  }

  private emitTurnSpeed(now: number, final: boolean): void {
    const sid = this._providerSessionId
    if (!sid) return
    if (!final && !this._speed.active) return
    this._speedEmitAt = now
    bus.emit(EventNames.SESSION_TURN_SPEED, {
      sessionId: sid,
      taskId: this.taskId,
      speed: this._speed.snapshot(now),
    }, ['web-ui'], { source: 'session-runner' })
  }

  /** The session a turn bills to, so the host's budget gates a restarted worker from its first turn. */
  private budgetTarget(): { budgetSid?: string } {
    return this._providerSessionId ? { budgetSid: this._providerSessionId } : {}
  }

  /** Records/API key: providerSessionId once known, else runtimeId (pending phase). */
  private trackingId(): string { return this._providerSessionId ?? this.runtimeId }

  /** True while the session answers every permission request itself (acp-permission-posture.ts). */
  private postureAllowsAll(): boolean {
    return acpPostureAllowsAll({
      walnutMode: this._mode,
      chosenMode: this._chosenMode,
      autoApproveBypass: this._autoApproveBypass,
    })
  }

  /**
   * A request's `_meta` as acpAutoAnswer reads it. codex-acp reports the command
   * it runs only there; its `rawInput.command` has the shell wrapper and outer
   * quotes stripped, which inverts the quoting. A Codex request without it (an
   * older worker's snapshot) gets an empty codex block, so its command is never
   * read from rawInput and such a request goes to a person outside bypass.
   */
  private permissionMeta(meta: Record<string, unknown> | undefined): { meta?: Record<string, unknown> } {
    if (meta) return { meta }
    return this.engineId === 'codex' ? { meta: { codex: {} } } : {}
  }

  /** Why Walnut answers this pending request itself, or undefined when a person does. */
  private autoAnswerOf(p: PendingPermission): AcpAutoAnswer | undefined {
    if (this._autoFailed.has(p.requestId)) return undefined
    return acpAutoAnswer({ kind: p.kind, title: p.title, input: p.input, meta: p.meta }, this.postureAllowsAll())
  }

  /**
   * Answer a request Walnut owns. The answer is checked: a failed or refused one
   * is tried again (AUTO_ANSWER_ATTEMPTS in all, a short wait between), and a
   * request still unanswered after that becomes an ordinary pending permission,
   * with its card, so it never blocks the turn out of sight.
   */
  private async autoAllow(requestId: string, reason: AcpAutoAnswer, origin: 'incoming' | 'adopted' | 'pending'): Promise<void> {
    if (this._autoAnswering.has(requestId) || this._autoFailed.has(requestId)) return
    this._autoAnswering.add(requestId)
    log.session.info('acp: permission answered by Walnut', {
      sessionId: this.trackingId(), requestId, reason, origin, engine: this.engineId, mode: this._mode,
    })
    let lastError: string | undefined
    try {
      for (let attempt = 1; attempt <= AcpSession.AUTO_ANSWER_ATTEMPTS; attempt++) {
        try {
          if (await this.resolvePermissionRequest(requestId, true)) return
          lastError = 'not answered'
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error)
        }
        // The worker no longer holds it (answered elsewhere, cancelled): nothing waits on it.
        if (!this._pendingPermissions.has(requestId)) return
        if (attempt < AcpSession.AUTO_ANSWER_ATTEMPTS) await new Promise((r) => setTimeout(r, AcpSession.AUTO_ANSWER_RETRY_MS * attempt))
      }
    } finally {
      this._autoAnswering.delete(requestId)
    }
    const pending = this._pendingPermissions.get(requestId)
    if (!pending) return
    this._autoFailed.add(requestId)
    log.session.warn('acp: Walnut could not answer a permission; it goes to a person', {
      sessionId: this.trackingId(), requestId, reason, error: lastError,
    })
    this.persistPendingPermission()
    bus.emit(EventNames.SESSION_PERMISSION_REQUEST, {
      sessionId: this.trackingId(),
      taskId: this.taskId,
      requestId,
      toolName: pending.toolName,
      input: pending.input,
      acpOptions: pending.options,
    }, acpEventDestinations('session:permission-request'), { urgency: 'urgent' })
  }

  static AUTO_ANSWER_ATTEMPTS = 3
  static AUTO_ANSWER_RETRY_MS = 250

  /** Answer every pending request Walnut now owns (after a mode change). */
  private async autoAllowPending(): Promise<void> {
    for (const pending of [...this._pendingPermissions.values()]) {
      const auto = this.autoAnswerOf(pending)
      if (auto) await this.autoAllow(pending.requestId, auto, 'pending')
    }
  }

  /**
   * Read what the permission rules need before any request can arrive: config
   * `session.auto_approve_bypass`, and Walnut's op registry (the ops load
   * lazily, and walnutOpAnswered reads their read-only tags).
   */
  private async readPermissionPolicy(): Promise<void> {
    try {
      const { getConfig } = await sessionPort().config.loadConfigManager()
      this._autoApproveBypass = (await getConfig()).session?.auto_approve_bypass !== false
    } catch { /* unreadable config keeps the default (on) */ }
    await import('../ops/index.js').catch(() => { /* no registry: only the fixed write list is answered */ })
  }

  /** The Walnut mode moved (session-lifecycle.ts): the posture follows, and the
   *  adapter's own preset with it when it advertises one for that posture. */
  /**
   * The Walnut mode moved (session-lifecycle.ts): the posture follows, and the
   * adapter's own preset with it. A restrictive mode must take the adapter off
   * any full-access preset: when the adapter refuses, the change fails with
   * AcpModeRefusedError, and Walnut answers nothing for the session meanwhile
   * (its preset choice is cleared, so the restrictive Walnut mode rules).
   */
  async applyWalnutMode(mode: SessionMode): Promise<void> {
    this._mode = mode
    const control = this._configOptions.find((c) => c.id === 'mode')
    const values = control?.options.map((o) => o.value) ?? []
    if (mode === 'bypass') {
      // The newest choice rules: a bypass mode set now outranks an asking preset picked before.
      this._chosenMode = undefined
      const target = values.find((v) => ACP_FULL_ACCESS_MODE_VALUES.has(v))
      if (control && target && target !== control.currentValue && !await this.setConfigOption('mode', target).catch(() => false)) {
        log.session.warn('acp: adapter kept its preset under a bypass mode; Walnut answers its requests', { sessionId: this.trackingId(), target })
      }
    } else {
      const live = control?.currentValue
      const wasFull = (live !== undefined && ACP_FULL_ACCESS_MODE_VALUES.has(live))
        || (this._chosenMode !== undefined && ACP_FULL_ACCESS_MODE_VALUES.has(this._chosenMode))
      if (wasFull) {
        const target = ACP_ASKING_MODE_VALUES.find((v) => values.includes(v))
        const moved = target ? await this.setConfigOption('mode', target).catch(() => false) : false
        if (!moved) {
          await this.forgetChosenMode()
          await this.autoAllowPending()
          throw new AcpModeRefusedError(engineCaps(this.engineId).displayName, mode, live ?? this._chosenMode ?? 'full access')
        }
      }
    }
    await this.autoAllowPending()
  }

  /** Drop the session's adapter preset choice (in memory and on its record): its Walnut mode rules. */
  private async forgetChosenMode(): Promise<void> {
    this._chosenMode = undefined
    const record = await getSessionByClaudeId(this.trackingId()).catch(() => undefined)
    if (record?.acpConfig?.mode === undefined) return
    const { mode: _dropped, ...rest } = record.acpConfig
    await updateSessionRecord(this.trackingId(), { acpConfig: rest }).catch(() => {})
  }

  /** The preset Walnut started the adapter in: the start persists it as acpConfig.mode,
   *  so a respawn runs on it instead of re-reading the engine's config file. */
  get startAgentMode(): string | undefined { return this._startAgentMode }

  private persistPendingPermission(forceClear = false): void {
    const sessionId = this.trackingId()
    const pending = forceClear
      ? undefined
      : [...this._pendingPermissions.values()].filter((p) => !this.autoAnswerOf(p))
          .sort((left, right) => left.receivedAt - right.receivedAt)[0]
    const durable = pending
      ? {
          requestId: pending.requestId,
          subtype: 'can_use_tool',
          toolName: pending.toolName,
          input: pending.input,
          acpOptions: pending.options,
          receivedAt: new Date(pending.receivedAt).toISOString(),
        }
      : undefined
    this._pendingPermissionCommit = this._pendingPermissionCommit.then(async () => {
      if (durable) {
        await updateSessionRecordConditionally(
          sessionId,
          { pendingPermission: durable },
          // Compare against THIS session's engine, not a vendor literal: a
          // gemini record would never satisfy `=== 'codex'` and every pending
          // permission write would be silently dropped.
          (record) => resolveEngine(record.engine) === this.engineId
            && record.process_status !== 'stopped'
            && record.process_status !== 'error',
        )
      } else {
        await updateSessionRecord(sessionId, { pendingPermission: undefined })
      }
    }).catch((error) => {
      log.session.warn('acp: failed to persist pending permission', {
        sessionId,
        requestId: pending?.requestId,
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  // ── Lifecycle ops ──

  /**
   * Start or attach the worker and establish the provider thread without
   * sending a user prompt. Safe to call repeatedly and concurrently.
   */
  async establish(): Promise<string> {
    if (this._active && this._providerSessionId) return this._providerSessionId
    if (this._establishing) return this._establishing
    const establishing = this.establishProviderSession()
    this._establishing = establishing
    try {
      return await establishing
    } finally {
      if (this._establishing === establishing) this._establishing = null
    }
  }

  /**
   * MCP servers to mount on the provider session. Currently only the walnut
   * task tools (`open-walnut mcp`), gated on config `session.acp_walnut_mcp`.
   *
   * OPT-IN and default-off on purpose: the provider spawns the mount on the
   * EXECUTION host, where `open-walnut` may not be on PATH (remote dev boxes,
   * or a walnut installed outside the provider's PATH). A default-on mount
   * would make every such session report a dead MCP server. Config read is
   * best-effort — an unreadable config means no mounts, never a failed start.
   *
   * DELIBERATE: the flag is read at every provider-session establish, so flipping
   * it mid-conversation changes the mount set on the NEXT cold resume (ACP treats
   * `mcpServers` as the complete set). Tool calls referencing an unmounted tool
   * just error individually — acceptable for an opt-in flag; pinning the mount
   * set per-session would need record-level persistence like SessionProfile.
   */
  private async resolveMcpServers(): Promise<AcpMcpServer[]> {
    // Both mounts are commands of this machine's install. A session on another host
    // reaches Walnut through the `walnut` CLI its daemon puts on PATH instead.
    if (this.remote) return []
    return withWalnutApiEnv(await this.resolveMcpServerSet(), walnutApiEnvForSession(this.host))
  }

  private async resolveMcpServerSet(): Promise<AcpMcpServer[]> {
    let session: { acp_walnut_mcp?: boolean; acp_walnut_tools?: unknown } | undefined
    try {
      const { getConfig } = await sessionPort().config.loadConfigManager()
      // Read structurally: both fields are optional and additive in Config.
      session = (await getConfig()).session as typeof session
    } catch (error) {
      log.session.debug('acp: MCP mount config unreadable', {
        runtimeId: this.runtimeId,
        error: error instanceof Error ? error.message : String(error),
      })
    }
    const toolSet = (servers: AcpMcpServer[]): AcpMcpServer[] =>
      walnutMcpToolSet(this.engineId, session) === 'core' ? servers.map(withCoreWalnutTools) : servers
    if (this.cfg.walnutMcpServer) {
      if (this.engineId === 'pi') {
        // A lane is the Main Agent's chat, which is not one without Walnut's tools: it does not start.
        // An ask or a subagent is a degraded session without them (claude-code-session.ts
        // buildAcpStartExtras): it starts, with the walnut CLI, as an attach after a restart does.
        if (this.cfg.lane && !isSubagentLane(this.cfg.lane)) throw new Error('Pi does not support MCP mounts; use the walnut CLI instead.')
        log.session.warn('Pi does not support MCP mounts; the walnut CLI remains available', { runtimeId: this.runtimeId })
        return []
      }
      return toolSet([{
        ...this.cfg.walnutMcpServer,
        args: [...this.cfg.walnutMcpServer.args],
        env: this.cfg.walnutMcpServer.env.map((entry) => ({ ...entry })),
      }])
    }
    // An unreadable config means no mounts, never a failed start.
    const servers = resolveWalnutMcpServers(session)
    if (this.engineId === 'pi' && servers.length > 0) {
      log.session.warn('Pi does not support MCP mounts; the walnut CLI remains available', { runtimeId: this.runtimeId })
      return []
    }
    return toolSet(servers)
  }

  /**
   * Environment for the adapter process.
   *
   * Everything except WALNUT_SESSION_ID is CODEX-SPECIFIC by contract:
   * CODEX_PATH / CODEX_CONFIG / INITIAL_AGENT_MODE are codex-acp's own variable
   * names, and CODEX_CONFIG is how walnut delivers developer instructions and
   * the startup approval preset to THAT adapter. Handing them to another
   * adapter would at best be ignored and at worst leak codex config JSON into
   * a gemini session, so they stay gated on the engine id (transport layer,
   * adapter-specific env contract — the allowed zone for a vendor check).
   * Other ACP engines get only walnut's managed-session identity; per-engine
   * env contracts get their own gate here when they are actually needed.
   *
   * On top of that, EVERY engine merges the operator's `engines.<id>.env`
   * config (credentials wiring: AWS_PROFILE for a Bedrock-backed goose,
   * GEMINI_API_KEY, …). Walnut's own managed keys win over the overlay, and a
   * YAML `null` value means "unset this inherited variable" — the daemon's
   * spawn site deletes empty-string entries instead of setting them, because a
   * stale AWS_BEARER_TOKEN_BEDROCK inherited from the server's own env
   * otherwise outranks the profile the operator configured (real failure:
   * goose sent a bearer Authorization header → IncompleteSignatureException).
   */
  private async buildAdapterEnv(
    providerExecutable: string | undefined,
    config?: { overlay?: Record<string, string> },
  ): Promise<Record<string, string> | undefined> {
    const overlay = config ? config.overlay : await this.resolveConfiguredEngineEnv()
    // The engine descriptor's own variables and sign-in plan, under the operator's overlay.
    const descriptor = descriptorAdapterEnv(engineCaps(this.engineId).acpAdapter)
    if (this.engineId !== 'codex') {
      const managed = buildAcpAdapterEnv(undefined, { sessionId: this.runtimeId, walnutApiEnv: walnutApiEnvForSession(this.host) })
      const provider = this.engineId === 'pi' && providerExecutable
        ? { PI_ACP_PI_COMMAND: providerExecutable }
        : undefined
      // session.tag_requests: an engine on the Anthropic SDK (dsh, say) reads ANTHROPIC_CUSTOM_HEADERS,
      // so the task's tag rides its requests beside any headers the engine's env sets.
      // A null there is '' in the overlay (engineEnvOverlayFromConfig): none of the server's lines.
      const ownHeaders = overlay?.ANTHROPIC_CUSTOM_HEADERS ?? (this.remote ? undefined : process.env.ANTHROPIC_CUSTOM_HEADERS)
      // session.tag_requests is this server's own setting: read without the Codex provider's resolution.
      const tagged = requestTagOn(await (await sessionPort().config.loadConfigManager()).getConfig().catch(() => ({})))
        ? { ANTHROPIC_CUSTOM_HEADERS: withRequestTagHeaders(ownHeaders, requestTagValue(this.taskId), await requestTagProject(this.taskId, this.project)) }
        : undefined
      return { ...(descriptor ?? {}), ...(overlay ?? {}), ...(provider ?? {}), ...(managed ?? {}), ...(tagged ?? {}) }
    }
    const record = await getSessionByClaudeId(this.trackingId()).catch(() => undefined)
    // engines.codex (provider, default model and effort) merged under the user's own
    // CODEX_CONFIG, the same for a start here and on another host (codex-engine-config.ts).
    // Off the Mac the Mac's copy says what was set, and a server that cannot tell refuses
    // (codex-engine-source.ts). The provider is the one for the host this runs on
    // (codexProviderForPlace): its own, else the global one unless that names another machine.
    const walnutConfig = await (await import('./codex-engine-source.js')).codexWalnutConfig({ host: this.host })
    // The engine env as the place's resolution left it: a provider entry that reaches nothing where this
    // runs (the set-aside global's, another machine's loopback ones) is gone (codex-engine-config.ts codexEnvAtPlace).
    const codexOverlay = codexEnvAtPlace(overlay, walnutConfig)
    const pick = record?.acpConfig ?? this.cfg.acpConfig
    const codex = resolveCodexEngine(
      walnutConfig,
      codexOverlay && Object.hasOwn(codexOverlay, 'CODEX_CONFIG') ? codexOverlay.CODEX_CONFIG : (this.remote ? undefined : process.env.CODEX_CONFIG),
      {
        pick: pick ? { model: pick.model, reasoning_effort: pick.reasoning_effort } : undefined,
        // session.tag_requests (sessions/request-tag.ts): this task's id and project on every request.
        ...(requestTagOn(walnutConfig) ? { tag: { session: requestTagValue(this.taskId), project: await requestTagProject(this.taskId, this.project) } } : {}),
      },
    )
    // Startup approval preset (acp-permission-posture.ts resolveCodexStartPreset): the
    // session's OWN persisted choice wins (it is replayed post-establish by
    // replayPersistedConfig), then the mode the start named, then the user's own
    // ~/.codex/config.toml or walnut config.yaml session.codex_default_mode, which
    // apply only to a start that named no mode, then Walnut's mode (bypass for a
    // start with none: 'default' for a new one, which asks; codex-launch-mode.ts).
    // A record cut off before the start's own write holds only the preset it started in.
    const cutStart = record?.mode === 'default' && !record.acpConfig?.mode && record.modeChosen !== true ? record.acpStartMode : undefined
    const persistedMode = record?.acpConfig?.mode ?? this.cfg.acpConfig?.mode ?? cutStart
    if (persistedMode) this._chosenMode = persistedMode
    const configured = this.cfg.startPreset ?? (persistedMode || this.cfg.modeNamed ? undefined
      : (await (await import('./codex-launch-mode.js')).chosenCodexPreset(this.remote ? this.host : undefined, { retry: true })).preset)
    const start = resolveCodexStartPreset({ persisted: persistedMode, modeNamed: this.cfg.modeNamed === true && !this.cfg.startPreset, walnutMode: this._mode, configured })
    // A mode the start named stays its record's mode (Plan too), whatever preset it took over.
    if (!this.cfg.modeNamed) this._mode = start.walnutMode
    const initialAgentMode = start.preset
    this._startAgentMode = persistedMode ? undefined : start.preset
    // Non-lane codex sessions get the same walnut context every native claude
    // session gets (walnut gateway + skill pointer); lanes get the self-knowledge
    // contract instead (they ARE the personal AI — the hint would be circular).
    let defaultInstructions: string | undefined
    // A Walnut subagent's lane gets a task session's context, not the Personal AI's contract.
    if (this.cfg.lane && !isSubagentLane(this.cfg.lane)) {
      defaultInstructions = renderSelfKnowledgeContract()
    } else {
      try {
        const { buildSessionContext } = await sessionPort().launch.loadSessionContext()
        defaultInstructions = (await buildSessionContext(this.taskId, this.cfg.cwd, this.remote ? this.host : undefined)).systemPrompt || undefined
      } catch { /* context is additive — never block establish */ }
    }
    const context = this.cfg.developerInstructions ?? defaultInstructions
    const managedWith = (developerInstructions: string | undefined) => buildAcpAdapterEnv(providerExecutable, {
      disableProjectInstructions: this.cfg.disableProjectInstructions,
      developerInstructions,
      baseConfig: codex.baseConfig,
      sessionId: this.runtimeId,
      initialAgentMode,
      walnutApiEnv: walnutApiEnvForSession(this.host),
      codexModelPrefix: codex.prefix,
    })
    let managed = managedWith(withPersona(record, this.cfg.profile, context))
    const configBytes = Buffer.byteLength(managed?.CODEX_CONFIG ?? '')
    if (configBytes > CODEX_CONFIG_MAX_BYTES && (record?.profile ?? this.cfg.profile)?.systemPrompt) {
      log.session.warn('acp: the persona does not fit in CODEX_CONFIG; Codex starts with the session context alone', { sessionId: this.trackingId(), taskId: this.taskId, configBytes })
      managed = managedWith(context)
    }
    // Walnut's own app-server client, or the codex-acp adapter (codex-app-server/transport.ts),
    // read from the same engines.codex as the provider (the Mac's copy off the Mac).
    const transport = { [CODEX_TRANSPORT_ENV]: resolveCodexTransport(walnutConfig, process.env, { adapterGiven: !!this.cfg.artifacts }) }
    if (!codexOverlay && !descriptor) return { ...(managed ?? {}), ...transport }
    return { ...(descriptor ?? {}), ...(codexOverlay ?? {}), ...(managed ?? {}), ...transport }
  }

  /**
   * Codex takes Walnut's session context as developer instructions at spawn
   * (buildAdapterEnv). Every other ACP engine has no instructions channel, so a
   * task session there used to run with no Walnut prompt at all: a Main or a lead
   * on OpenCode or Goose did not know its role, the charter or its task directory.
   * Their first prompt carries it instead, the one carrier every engine has, with
   * the persona of Main or an ask ahead of it (withPersona). A chat lane is the
   * Personal AI and gets its persona on its first message (ask-profile-prefix.ts).
   */
  private contextRidesFirstPrompt(): boolean {
    return this.engineId !== 'codex' && (this.cfg.lane ? isSubagentLane(this.cfg.lane) : !!this.taskId)
  }

  /**
   * The compaction that dropped the first prompt, and the session context with it (its role, the rules of
   * its role): the next message carries it again, once. '' when none did. Read from the record, so a
   * restart between the compaction and that message loses nothing.
   */
  private contextDroppedAt(row: SessionRecord | null | undefined): string {
    const at = row?.lastCompactUuid ?? ''
    return at && at !== row?.acpContextAfterCompact && this.contextRidesFirstPrompt() ? at : ''
  }

  /**
   * The session context as one Walnut hint block (hints/hint-format.ts), so every
   * display takes it off the person's bubble by structure and lists it under the
   * message instead. '' when there is none to send; never throws. `whole` is false when
   * the context could not be read: what did go out (the persona) does not settle it.
   */
  private async sessionContextPrefix(): Promise<{ text: string; whole: boolean }> {
    let whole = true
    let context = this.cfg.developerInstructions?.trim() ?? ''
    if (!context) {
      try {
        const { buildSessionContext } = await sessionPort().launch.loadSessionContext()
        context = (await buildSessionContext(this.taskId, this.cfg.cwd, this.remote ? this.host : undefined)).systemPrompt?.trim() ?? ''
      } catch (error) {
        whole = false
        log.session.warn('acp: session context unavailable; the next message carries it', {
          runtimeId: this.runtimeId, engine: this.engineId, error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const row = await getSessionByClaudeId(this.trackingId()).catch(() => undefined)
    context = withPersona(row, this.cfg.profile, context) ?? ''
    return { text: context ? renderHintBlock(SESSION_CONTEXT_HINT_KIND, `${SESSION_CONTEXT_LEAD}\n\n${context}`) : '', whole }
  }

  /** Operator env overlay from `engines.<id>.env` (acp-launch.ts). */
  private async resolveConfiguredEngineEnv(): Promise<Record<string, string> | undefined> {
    return configuredEngineEnv(this.engineId)
  }

  private async resolveArtifacts(): Promise<AcpLaunchArtifacts> {
    if (this.cfg.artifacts) return this.cfg.artifacts
    return acpLaunchArtifacts(this.engineId, this.remote)
  }

  private async establishProviderSession(): Promise<string> {
    // An engine behind its own switch starts nothing while it is off (engine-switch-gate.ts).
    await (await import('../core/agents/engine-switch-gate.js')).assertEngineOn(this.engineId)
    const threadBefore = this._providerSessionId
    this._coldLoaded = false
    // Where a start's time goes, logged once it is established (a start that fails says why elsewhere).
    let last = Date.now()
    const begun = last
    const stages: Record<string, number> = {}
    const stage = (name: string): void => { const now = Date.now(); stages[name] = now - last; last = now }
    await this.seedReplayCursor()
    stage('cursorMs')
    let artifacts = await this.resolveArtifacts()
    stage('artifactsMs')
    // Fail closed BEFORE touching the daemon: a missing provider executable is
    // a configuration error, not a transport one. 'cli' engines already got
    // this check inside resolveArtifacts; codex needs its own because the path
    // travels as adapter env (CODEX_PATH), not as argv.
    // Production always passes a validated system Codex path — omitting
    // CODEX_PATH would make codex-acp silently use its bundled dependency.
    // Tests that inject a mock adapter do not need a Codex executable.
    // On another host the daemon finds the engine's CLI there and sets CODEX_PATH itself.
    const overlay = await this.resolveConfiguredEngineEnv()
    const providerExecutable = !this.cfg.artifacts && !this.remote && engineCaps(this.engineId).acpAdapter?.source === 'bundled'
      ? resolveEngineExecutable({ engine: this.engineId, cwd: this.cfg.cwd, env: mergeAcpSpawnEnv(process.env, overlay) })
      : undefined
    // Walnut's pi extension on the host is brought up to this Walnut's before pi loads it (pi-extension-refresh.ts).
    if (this.engineId === 'pi' && !this.cfg.artifacts) {
      await (await import('../core/agents/pi-extension-refresh.js')).refreshPiExtensionBeforeStart(this.host)
    }
    // pi's adapter runs on the Node that runs pi, not on a second boot of this file (pi-adapter-node.ts).
    if (this.engineId === 'pi' && providerExecutable && 'adapterCmd' in artifacts) {
      const node = await piNodeFor(providerExecutable, mergeAcpSpawnEnv(process.env, overlay))
      if (node) artifacts = { ...artifacts, adapterCmd: [node, ...artifacts.adapterCmd.slice(1)] }
    }
    stage('engineEnvMs')

    // Concurrent with ensureConn: the mount list is a small config read and must
    // not add serial latency to the cold-resume path, which is already the
    // slowest thing walnut does (worker spawn + provider initialize + load).
    const [mcpServers, conn] = await Promise.all([
      this.resolveMcpServers(),
      // A start in a swap of the host's Walnut server waits for the link to the new one.
      this.ensureConn({ waitOutSwap: true }),
    ])
    stage('mountsMs')
    if ('hostAdapter' in artifacts && !needCapability(conn, 'acp-host-v1')) {
      throw Object.assign(new Error(`${engineCaps(this.engineId).displayName} cannot run on ${this.host}: its Walnut server does not run ACP engines (it is older than this Walnut, or runs without bun)`), { startKind: 'acp_unsupported' })
    }
    // A test server's copied records name production's ACP workers, and an ACP start
    // cannot check who owns a worker yet: on a shared host it would attach to (or load
    // a second process on) production's thread. Only an isolated daemon there is safe.
    if (this.remote && conn.readOnlyRemote) {
      throw new Error(`${engineCaps(this.engineId).displayName} on ${this.host} is not started from a test server: that host's Walnut server is shared with the real Walnut`)
    }
    await this.readPermissionPolicy()
    const adapterEnv = await this.buildAdapterEnv(providerExecutable, { overlay })
    stage('adapterEnvMs')
    // Adapters that answer `loadSession: false` (gemini) can NEVER resume a
    // provider thread: acpStart would run session/load, get load_failed, and
    // fall back to a fresh session on EVERY worker respawn. Pre-empt that round
    // trip and take the fresh-session path directly, announcing the identity
    // boundary exactly like the load_failed handler below does. A warm worker
    // ignores providerSessionId entirely, so this is a no-op when nothing died.
    const preemptFreshSession = Boolean(this._providerSessionId)
      && this._capabilities?.loadSession === false
      && this._capabilities?.resumeSession !== true
    const boundaryFrom = preemptFreshSession ? this.trackingId() : undefined
    if (preemptFreshSession) {
      log.session.info('acp: adapter cannot load sessions — starting a fresh provider thread', {
        sessionId: boundaryFrom, runtimeId: this.runtimeId, engine: this.engineId,
      })
    }
    const survive = await workSurvives(conn, ACP_SURVIVE_CAPABILITY)
    // A worker that outlived the last daemon and is still being checked there is waited for (untilAdopted).
    const startResp = await untilAdopted(() => conn.send('acpStart', {
      sid: this.runtimeId,
      cwd: this.cfg.cwd,
      ...artifacts,
      // The runtime tree named here is this machine's; another host runs its own files.
      env: this.remote ? hostAdapterEnv(adapterEnv) : acpStartEnv(adapterEnv),
      providerSessionId: preemptFreshSession ? undefined : (this._providerSessionId ?? undefined),
      fromOffset: this._seenV,
      mcpServers,
      // The daemon makes the task's durable working directory and sets
      // WALNUT_TASK_DIR from it (task-dir-core.ts); an older daemon ignores it.
      ...(this.taskId ? { taskId: this.taskId, home: WALNUT_HOME } : {}),
      // Whose worker this is, with a task or without one: the daemon records it so the worker's
      // journal stays this Walnut's to read (daemon-spawn-journal.ts recordAcpRuntime). Its own
      // field: `home` above also makes a task directory and call tokens. An older daemon ignores it.
      ownerHome: WALNUT_HOME,
      // The worker outlives the host's daemon (work-survives.ts); an older daemon is never asked.
      ...(survive ? { survive: true } : {}),
    }, ACP_COLD_RESUME_TIMEOUT_MS))
    if (startResp.ok) this._survive = survive
    stage('startMs')
    try {
      if (!startResp.ok) {
        if ((startResp as { errorKind?: string }).errorKind === 'load_failed') {
          // Provider thread unrecoverable — fall back to a fresh session with a
          // visible warning (plan: never silently lose history claims).
          const previousSessionId = this.trackingId()
          log.session.warn('acp: session/load failed, falling back to new session', {
            sessionId: previousSessionId, runtimeId: this.runtimeId,
          })
          const fresh = await conn.send('acpNewSession', {
            sid: this.runtimeId,
            cwd: this.cfg.cwd,
            mcpServers,
          }, ACP_COLD_RESUME_TIMEOUT_MS)
          if (!fresh.ok) throw new Error('acp newSession fallback failed: ' + fresh.error)
          // The transcript says the thread changed: the journal's session-created
          // after another thread is projected as a notice (acp-journal-projector.ts).
          await this.publishSessionResponse((fresh as { result?: unknown }).result)
        } else if ((startResp as { errorKind?: string }).errorKind === 'budget_paused') {
          throw new BudgetPausedError()
        } else if ((startResp as { errorKind?: string }).errorKind === 'budget_checking') {
          throw new BudgetCheckingError()
        } else if ((startResp as { errorKind?: string }).errorKind === 'worker_adopting') {
          throw new WorkerAdoptingError(String(startResp.error))
        } else if ((startResp as { errorKind?: string }).errorKind === 'auth_required' && this.signInFacts()) {
          // The CLI on that host is not signed in: said in words, with the host, so the chat offers Settings' sign-in.
          const { getConfig } = await sessionPort().config.loadConfigManager()
          const facts = this.signInFacts(await getConfig().catch(() => undefined) as { hosts?: Record<string, unknown> } | undefined)!
          log.session.info('acp: start refused for want of a sign-in', { sessionId: this.trackingId(), engine: this.engineId, host: this.host, error: startResp.error })
          throw new EngineSignInRequiredError(facts.words, facts.engine, facts.host, facts.hostName)
        } else {
          // The host started the task itself while this server was away: this start gives way (own-start-cut.ts).
          const startedSid = yieldedByHost(this.runtimeId, startResp as { errorKind?: string; startedSid?: unknown })
          if (startedSid) throw new StartedHereError(startedSid)
          // The worker's kind rides along: an engine switch says it in a person's words (sessions/engine-start-words.ts).
          throw Object.assign(new Error('acpStart failed: ' + startResp.error), { startKind: (startResp as { errorKind?: string }).errorKind })
        }
      } else {
        const result = startResp as {
          session?: unknown
          alive?: boolean
          state?: unknown
          journalPath?: string
        }
        if (result.journalPath) this._journalPath = result.journalPath
        // A new worker that loaded the thread (not a warm attach, not a fresh one).
        this._coldLoaded = !result.alive && !!threadBefore && !preemptFreshSession
        const state = result.state as WorkerStateSnapshot | undefined
        if (state?.capabilities) this._capabilities = state.capabilities
        if (result.session) await this.publishSessionResponse(result.session)
        if (state) await this.adoptStateSnapshot(state)
        // Pre-empted resume: the worker minted a new provider thread; the
        // transcript says so from the journal (acp-journal-projector.ts).
      }
    } catch (error) {
      // Still being adopted there: the worker is the earlier daemon's, never this start's to stop.
      if (!(error instanceof WorkerAdoptingError)) await this.discardUnpublishedWorker()
      throw error
    }
    if (!this._providerSessionId) {
      throw new Error('ACP session established without a provider session ID')
    }
    await this.replayPersistedConfig(conn)
    await this.applyStartPosture(conn)
    if (this._coldLoaded) {
      this._coldLoaded = false
      await this.followEngineDefaultModel(conn)
    }
    this.persistPendingPermission()
    await this.autoAllowPending()
    // A live worker taken back says which mode its settings are for, once they are: its host starts it again in no other while this server is away.
    if ((startResp as { alive?: boolean }).alive === true) {
      const row = await getSessionByClaudeId(this.trackingId()).catch(() => undefined)
      if (row) void conn.send('acpState', { sid: this.runtimeId, walnutMode: row.mode ?? 'default' }).catch(() => {})
    }
    stage('afterMs')
    log.session.info('acp: session established', {
      sessionId: this._providerSessionId, runtimeId: this.runtimeId, engine: this.engineId, host: this.host,
      warm: (startResp as { alive?: boolean }).alive === true, totalMs: Date.now() - begun, ...stages,
      ...((startResp as { timings?: Record<string, number> }).timings ?? {}),
    })
    // A new thread (the first one, or a fresh one after a load failure) has never
    // read the session context; a loaded or warm one has, once any prompt of it was
    // accepted. The record's count is the durable half: a server restart, or the
    // attach path's new instance, between establish and the first prompt still owes it.
    if (this.contextRidesFirstPrompt()) {
      const neverPrompted = this._providerSessionId === threadBefore
        && (await getSessionByClaudeId(this.trackingId()).catch(() => undefined))?.messageCount === 0
      if (this._providerSessionId !== threadBefore || neverPrompted) this._contextOwed = true
    }
    this._active = true
    return this._providerSessionId
  }

  /**
   * A loaded thread keeps the model it was made with: OpenCode stores it per
   * session, so a lane made before a change of the default model would run on
   * the old one after every restart. Unless a model was picked for this session
   * (acpConfig.model), a cold load moves it to the engine's current default:
   * the model a new session gets, read from a catalog probe at most a minute old
   * (the cache keeps one for 10 minutes, which may predate a changed default).
   * The probe is bounded so a slow engine never holds the send; a miss leaves
   * the model as it was.
   */
  private async followEngineDefaultModel(conn: DaemonConnection): Promise<void> {
    const record = await getSessionByClaudeId(this.trackingId()).catch(() => undefined)
    if ((record?.acpConfig ?? this.cfg.acpConfig)?.model !== undefined) return
    const current = this._models.currentModelId
    const control = this._configOptions.find((c) => c.id === 'model')
    if (!current || !control) return
    let wanted: string | undefined
    try {
      const { getEngineModelCatalog } = await import('./engine-model-probe.js')
      const catalog = await Promise.race([
        getEngineModelCatalog(this.engineId, { cwd: this.cfg.cwd, maxAgeMs: FOLLOW_DEFAULT_MODEL_CACHE_MS }),
        new Promise<undefined>((resolve) => { (setTimeout(resolve, FOLLOW_DEFAULT_MODEL_WAIT_MS) as { unref?: () => void }).unref?.() }),
      ])
      wanted = catalog?.currentModelId
    } catch { return }
    if (!wanted || wanted === current) return
    const { base } = splitAcpModelId(wanted)
    if (base === splitAcpModelId(current).base || !control.options.some((o) => o.value === base)) return
    // A model picked for this session while the probe ran (acpConfig.model, by a writer other than
    // this object: a person's pick through it waits for establish, which runs this) is judged before
    // the engine moves, and put on the engine, so the engine and the record agree.
    const fallback = this.cfg.acpConfig
    const picked = (row: SessionRecord | null | undefined) => (row?.acpConfig ?? fallback)?.model !== undefined
    if (picked(await getSessionByClaudeId(this.trackingId()).catch(() => undefined))) {
      log.session.info('acp: a model was picked for the session while the default was probed; the engine takes the pick', {
        sessionId: this.trackingId(), engine: this.engineId, from: current,
      })
      await this.engineTakesPick(conn)
      return
    }
    const resp = await conn.send('acpSetConfigOption', {
      sid: this.runtimeId,
      commandId: `acp-default-model-${crypto.randomBytes(8).toString('hex')}`,
      configId: 'model',
      value: base,
    }).catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    if (!resp.ok) {
      log.session.warn('acp: could not move a loaded session to the default model', {
        sessionId: this.trackingId(), from: current, to: base, error: (resp as { error?: string }).error,
      })
      return
    }
    const result = (resp as { result?: { configOptions?: AcpConfigOption[]; models?: AcpModelCatalog } }).result
    this._configOptions = result?.configOptions ?? this._configOptions.map((c) => (c.id === 'model' ? { ...c, currentValue: base } : c))
    this._models = result?.models ?? { ...this._models, currentModelId: base }
    const now = this._models.currentModelId ?? base
    // Judged again in the write's own section: a pick that landed while the engine moved keeps the
    // record, and the engine is put back on it.
    const written = await updateSessionRecordConditionally(this.trackingId(), { acpModel: now, ...this.acpModelNamePatch(now) },
      (row) => !picked(row), { judgeStub: true }).catch((error) => {
      // A store that failed is no pick: the engine stays on the default, as the next load finds it.
      log.session.warn('acp: could not record the engine default model', {
        sessionId: this.trackingId(), engine: this.engineId, to: now, error: error instanceof Error ? error.message : String(error),
      })
      return undefined
    })
    if (written === undefined) return
    if (!written) {
      log.session.info('acp: a model was picked for the session while it moved to the engine default; the engine takes the pick', {
        sessionId: this.trackingId(), engine: this.engineId, from: current, to: now,
      })
      await this.engineTakesPick(conn)
      return
    }
    log.session.info('acp: loaded session moved to the engine default model', {
      sessionId: this.trackingId(), engine: this.engineId, from: current, to: now,
    })
  }

  /**
   * A model picked for the session during a cold load's default move: the persisted config is
   * replayed onto the engine. The replay only logs a refusal, so the record's acpModel is then
   * written as the model the engine is on, whether the pick took or not: the record never names a
   * model the engine does not run (the pick stays in acpConfig, replayed again at the next load).
   */
  private async engineTakesPick(conn: DaemonConnection): Promise<void> {
    await this.replayPersistedConfig(conn)
    const on = this._models.currentModelId
    if (!on) return
    await updateSessionRecord(this.trackingId(), { acpModel: on, ...this.acpModelNamePatch(on) }).catch(() => {})
  }

  /**
   * Re-apply user-chosen config (mode / collaboration_mode / model …) after a
   * worker (re)spawn. Codex config lives in the app-server process, NOT the
   * durable thread — a replacement worker silently reverts to defaults, which
   * is how "Agent (full access)" turned back into approval prompts after a
   * crash. Sends raw acpSetConfigOption (calling setConfigOption() here would
   * deadlock on _establishing). Only differing keys are sent; normal warm
   * attaches send nothing.
   */
  /**
   * A Codex session's stored pick, as its thread was started on it: with
   * `engines.codex.provider` the pick rode the thread config with the provider's
   * model prefix (codex-engine-config.ts), so replaying the bare id would switch
   * the session onto the id the endpoint gives no tools.
   */
  private async codexPickAsStarted(stored: Record<string, string>): Promise<Record<string, string>> {
    if (this.engineId !== 'codex' || !stored.model) return stored
    try {
      const walnutConfig = await (await import('./codex-engine-source.js')).codexWalnutConfig({ host: this.host })
      const { settings } = resolveCodexEngine(walnutConfig, codexRawConfig(walnutConfig, this.remote))
      const pick = codexPickForProvider({ model: stored.model, reasoning_effort: stored.reasoning_effort }, settings)
      if (!pick?.model) return stored
      return { ...stored, model: pick.model, ...(pick.reasoning_effort ? { reasoning_effort: pick.reasoning_effort } : {}) }
    } catch {
      return stored
    }
  }

  /**
   * Put the adapter in the posture of the session's Walnut mode when nothing chose
   * its preset yet (acp-permission-posture.ts): a bypass session whose adapter
   * advertises a full-access preset (gemini's yolo, codex-acp's agent-full-access
   * when it did not take INITIAL_AGENT_MODE) is switched to it, so the provider
   * itself stops asking. Raw RPC, as replayPersistedConfig (setConfigOption here
   * would wait on _establishing).
   */
  private async applyStartPosture(conn: DaemonConnection): Promise<void> {
    const control = this._configOptions.find((c) => c.id === 'mode')
    if (!control) return
    if (!acpSupposedFullAccess({ walnutMode: this._mode, chosenMode: this._chosenMode })) {
      // Only a mode someone chose (named at the start, kept on the record, or the
      // adapter's preset picked) may fail a start; any other restrictive mode is
      // tried and, refused, left as the adapter runs.
      await this.leaveFullAccess(conn, control, this.cfg.modeNamed === true || this._chosenMode !== undefined)
      return
    }
    if (this._chosenMode) return
    if (ACP_FULL_ACCESS_MODE_VALUES.has(control.currentValue)) {
      this._startAgentMode ??= control.currentValue
      return
    }
    const target = control.options.find((o) => ACP_FULL_ACCESS_MODE_VALUES.has(o.value))?.value
    if (!target) return
    const resp = await conn.send('acpSetConfigOption', {
      sid: this.runtimeId,
      commandId: `acp-config-posture-${crypto.randomBytes(8).toString('hex')}`,
      configId: 'mode',
      value: target,
    }).catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    if (!resp.ok) {
      log.session.warn('acp: adapter preset for the bypass posture refused; Walnut answers its requests', {
        runtimeId: this.runtimeId, engine: this.engineId, target, error: (resp as { error?: string }).error,
      })
      return
    }
    const result = (resp as { result?: { configOptions?: AcpConfigOption[] } }).result
    this._configOptions = result?.configOptions ?? this._configOptions.map((c) =>
      c.id === 'mode' ? { ...c, currentValue: target } : c)
    this._startAgentMode = target
    log.session.info('acp: adapter preset set for the bypass posture', { runtimeId: this.runtimeId, engine: this.engineId, value: target })
  }

  /**
   * A session whose mode is restrictive never runs on a full-access preset (an
   * adapter that took one from its own config, a replay that did not land): it
   * is moved to the adapter's asking preset, or, when someone chose that mode
   * (`chosen`), the worker is stopped and the start fails with AcpModeRefusedError.
   */
  private async leaveFullAccess(conn: DaemonConnection, control: AcpConfigOption, chosen: boolean): Promise<void> {
    if (!ACP_FULL_ACCESS_MODE_VALUES.has(control.currentValue)) return
    const live = control.currentValue
    const target = ACP_ASKING_MODE_VALUES.find((v) => control.options.some((o) => o.value === v))
    const resp = target
      ? await conn.send('acpSetConfigOption', {
        sid: this.runtimeId,
        commandId: `acp-config-posture-${crypto.randomBytes(8).toString('hex')}`,
        configId: 'mode',
        value: target,
      }).catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      : { ok: false, error: 'no asking preset advertised' }
    if ((!resp.ok || !target) && !chosen) {
      log.session.warn('acp: adapter kept full access under a mode nobody chose; it runs as it is', {
        runtimeId: this.runtimeId, engine: this.engineId, mode: this._mode, live, error: (resp as { error?: string }).error,
      })
      return
    }
    if (!resp.ok || !target) {
      log.session.error('acp: adapter refused to leave full access under a restrictive mode; stopping it', {
        runtimeId: this.runtimeId, engine: this.engineId, mode: this._mode, live, error: (resp as { error?: string }).error,
      })
      await this.discardUnpublishedWorker()
      throw new AcpModeRefusedError(engineCaps(this.engineId).displayName, this._mode, live)
    }
    const result = (resp as { result?: { configOptions?: AcpConfigOption[] } }).result
    this._configOptions = result?.configOptions ?? this._configOptions.map((c) =>
      c.id === 'mode' ? { ...c, currentValue: target } : c)
    if (!this._chosenMode) this._startAgentMode = target
    log.session.info('acp: adapter moved off full access for a restrictive mode', { runtimeId: this.runtimeId, engine: this.engineId, from: live, to: target })
  }

  private async replayPersistedConfig(conn: DaemonConnection): Promise<void> {
    const record = await getSessionByClaudeId(this.trackingId()).catch(() => undefined)
    const stored = record?.acpConfig ?? this.cfg.acpConfig
    if (stored?.mode) this._chosenMode = stored.mode
    if (!stored) return
    const wanted = await this.codexPickAsStarted(stored)
    let modelReplayed = false
    for (const [key, storedValue] of Object.entries(wanted)) {
      const target = this.replayTarget(key, storedValue)
      if (!target) continue
      const { configId, value } = target
      const resp = await conn.send('acpSetConfigOption', {
        sid: this.runtimeId,
        commandId: `acp-config-replay-${crypto.randomBytes(8).toString('hex')}`,
        configId,
        value,
      }).catch((error) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
      if (resp.ok) {
        const result = (resp as { result?: { configOptions?: AcpConfigOption[]; models?: AcpModelCatalog } }).result
        this._configOptions = result?.configOptions ?? this._configOptions.map((c) =>
          c.id === configId ? { ...c, currentValue: value } : c)
        this._models = result?.models ?? (configId === 'model' ? { ...this._models, currentModelId: value } : this._models)
        if (configId === 'model' || key === EFFORT_PICK_KEY) {
          modelReplayed = Boolean(result?.models?.currentModelId)
        }
        log.session.info('acp: replayed persisted config after worker spawn', {
          runtimeId: this.runtimeId, configId, value,
        })
        // Pending permissions adopted from the worker snapshot predate this
        // replay — under restored full access they must not wait for a click.
        if (configId === 'mode') await this.autoAllowPending()
      } else {
        log.session.warn('acp: config replay failed', {
          runtimeId: this.runtimeId, configId, value,
          error: (resp as { error?: string }).error,
        })
      }
    }
    if (modelReplayed && this._models.currentModelId) {
      await updateSessionRecord(this.trackingId(), {
        acpModel: this._models.currentModelId,
        ...this.acpModelNamePatch(this._models.currentModelId),
      }).catch(() => {})
    }
  }

  /**
   * The config op one stored acpConfig entry asks for now, or undefined when it is in place
   * or the adapter offers nothing it fits. A start's effort (EFFORT_PICK_KEY) goes to the
   * adapter's effort control, mapped onto the values it offers (acp-effort.ts); a model on an
   * adapter that lists models but has no model control goes as 'model' too (the worker
   * switches it with session/set_model).
   */
  private replayTarget(key: string, value: string): { configId: string; value: string } | undefined {
    if (key === EFFORT_PICK_KEY) {
      const control = effortControlOf(this._configOptions)
      const mapped = control ? effortValueFor(value, control, this.engineId === 'codex') : undefined
      return control && mapped && control.currentValue !== mapped ? { configId: control.id, value: mapped } : undefined
    }
    const control = this._configOptions.find((c) => c.id === key)
    if (control) {
      return control.currentValue !== value && control.options.some((o) => o.value === value) ? { configId: key, value } : undefined
    }
    if (key === 'model' && !this._configOptions.some((c) => c.category === 'model')
      && this._models.currentModelId !== value && this._models.availableModels.some((m) => m.modelId === value)) {
      return { configId: key, value }
    }
    return undefined
  }

  /**
   * Start (or lazily resume) the worker and send a prompt.
   * The daemon replays journal history from `fromOffset` on start; we pass our
   * consumed watermark so reconnects are gap-free without duplication.
   * 'joined': the companion put it into a turn that ran while this server was away; it starts none.
   */
  async send(message: string, walnutMessageId?: string): Promise<'joined' | void> {
    return this.sendAccepted(message, walnutMessageId)
  }

  /** The sends under way: an engine can take many seconds to start, and until then its message has not left. */
  private readonly _sends = new Set<SendUnderWay>()

  /**
   * Take back every message whose prompt has not gone to the worker, and let none of them go any more: their sends end
   * in DeliveryWithdrawnError. Their queue ids. One that has gone is not among them (`sendsGone`).
   */
  withdrawUnsent(): string[] {
    const back = [...this._sends].filter((s) => !s.gone && !s.withdrawn)
    for (const s of back) s.withdrawn = true
    return back.map((s) => s.id)
  }

  /**
   * A Stop: no message on its way starts a turn any more, one whose prompt has gone out included (the worker the Stop
   * ends answers it with `no_worker`, which would send it again in a new one). The ids of those that had not gone.
   */
  stopSends(): string[] {
    const unsent = this.withdrawUnsent()
    for (const s of this._sends) if (s.gone) s.cut = true
    return unsent
  }

  /** After stopSends: end the running turn, and the turn of a prompt still out. Throws when one could not be ended. */
  async stopTurn(): Promise<void> {
    const out = [...this._sends].filter((s) => s.gone)
    await this.abortTurn()
    // The worker may take such a prompt only after the abort (a host that checked its budget first): its send ends
    // that turn itself (sendUnderWay).
    await Promise.all(out.map((s) => s.done))
    const failed = out.find((s) => s.stopFailed !== undefined)
    if (failed) throw failed.stopFailed
  }

  /** A prompt went to the worker and its answer is still out. */
  get sendsGone(): boolean { return [...this._sends].some((s) => s.gone) }

  async sendAccepted(
    message: string,
    walnutMessageId = `qm-acp-${crypto.randomBytes(8).toString('hex')}`,
  ): Promise<'joined' | void> {
    let over!: () => void
    const way: SendUnderWay = { id: walnutMessageId, gone: false, withdrawn: false, done: new Promise((resolve) => { over = resolve }) }
    this._sends.add(way)
    try { return await this.sendUnderWay(message, walnutMessageId, way) } finally { this._sends.delete(way); over() }
  }

  private async sendUnderWay(message: string, walnutMessageId: string, way: SendUnderWay): Promise<'joined' | void> {
    // Its engine's switch turned off while it ran (engine-switch-gate.ts): no more turns reach the
    // CLI, and the worker still up is stopped, so turning the switch off stops what already runs.
    const { engineOffNow, EngineSwitchedOffError } = await import('../core/agents/engine-switch-gate.js')
    const off = await engineOffNow(this.engineId)
    if (off) {
      if (this._active) void this.kill().catch(() => {})
      throw new EngineSwitchedOffError(this.engineId, off)
    }
    // A user prompt always wins over a hidden report. Hard-abort the control
    // turn, lazily reload the same provider thread, then accept this queue item.
    this._controlEpoch++
    // Except the short status question an engine takes at every turn end (statusQuestion):
    // it is let finish, for a few seconds at most, because the abort kills the worker and
    // the queued user message would then pay a cold start.
    const asking = this._selfReport
    if (asking && engineCaps(this.engineId).statusQuestion) {
      let wait: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        asking.promise.then(() => {}, () => {}),
        new Promise<void>((resolve) => { wait = setTimeout(resolve, STATUS_QUESTION_FINISH_MS) }),
      ])
      clearTimeout(wait)
    }
    await this.cancelSelfReport('self-report superseded by user prompt')
    // A status question that ran out of time may still be stopping the worker: a prompt sent
    // into it now would be accepted and then lost with the process group.
    if (this._controlCancel) await this._controlCancel.catch(() => {})
    if (way.withdrawn || way.cut) throw new DeliveryWithdrawnError(way.cut)
    await this.establish()
    const conn = await this.ensureConn()
    if (way.withdrawn || way.cut) throw new DeliveryWithdrawnError(way.cut)

    const commandId = ACP_PROMPT_PREFIX + walnutMessageId
    // A compaction just seen is on the record before it is read here.
    await this._compactionNoted
    const rowBefore = await getSessionByClaudeId(this.trackingId()).catch(() => undefined)
    // A retry of a prompt the worker may have taken is answered without a new prompt: it proves nothing carried
    // (an older worker does not say `repeated`; after a restart only its answer tells).
    const retried = this._askedCommands.has(commandId)
    this._askedCommands.add(commandId)
    const compactedAt = this.contextDroppedAt(rowBefore)
    const owed = this._contextOwed || !!compactedAt
    const { text: prefix, whole } = owed ? await this.sessionContextPrefix() : { text: '', whole: true }
    const cut = this._controlCut || rowBefore?.acpControlCut === true
    const lead = [prefix, cut ? renderHintBlock(CONTROL_CUT_HINT_KIND, CONTROL_CUT_NOTE) : ''].filter(Boolean).join('\n\n')
    // The person's end this message goes out over, read last before it goes: its turn is new work
    // over that Stop, so the Stop does not hold back its end (commitTerminal).
    // A read that fails knows nothing: no entry, and the worker's record of when it took the prompt decides.
    const sentOverRow = await getSessionByClaudeId(this.trackingId()).then((row) => ({ row }), () => null)
    // The last moment it can be taken back: from here the worker may have it.
    if (way.withdrawn || way.cut) {
      if (!retried) this._askedCommands.delete(commandId)
      throw new DeliveryWithdrawnError(way.cut)
    }
    way.gone = true
    if (sentOverRow) this._sentOverPersonEnd.set(commandId, personEndOf(sentOverRow.row))
    const sendResp = await this.ask(conn, 'acpSend', {
      sid: this.runtimeId,
      commandId,
      walnutMessageId,
      text: lead ? `${lead}\n\n${message}` : message,
      ...this.budgetTarget(),
      // The session's mode as this server's own list says it (daemon-acp-sessions.ts startAgain); a worker ignores it.
      ...(sentOverRow?.row ? { walnutMode: sentOverRow.row.mode ?? 'default' } : {}),
    }).catch((err: unknown) => {
      // Not sent: no turn of it is to be judged (a retry reads the row again).
      this._sentOverPersonEnd.delete(commandId)
      throw err
    })
    if (!sendResp.ok) {
      // Refused: no turn of it runs (the lazy resume below reads the row again for its own send).
      this._sentOverPersonEnd.delete(commandId)
      this._askedCommands.delete(commandId)
      // A Stop ended the worker under it, or came before its turn began: it is not sent again.
      if (way.cut) throw new DeliveryWithdrawnError(true)
      const kind = (sendResp as { errorKind?: string }).errorKind
      if (kind === 'budget_paused') throw new BudgetPausedError()
      if (kind === 'budget_checking') throw new BudgetCheckingError()
      if (kind === 'worker_adopting') throw new WorkerAdoptingError(String(sendResp.error))
      if (kind === 'no_worker') {
        // Worker died between start and send (or idle-reaped): one lazy-resume retry.
        this._active = false
        log.session.info('acp: worker gone on send — lazy resume retry', { runtimeId: this.runtimeId })
        way.gone = false
        return this.sendUnderWay(message, walnutMessageId, way)
      }
      throw new Error('acpSend failed: ' + sendResp.error)
    }
    // The companion put it into a turn that ran while this server was away: no turn of its own to wait for.
    if ((sendResp as { result?: { steered?: boolean } }).result?.steered === true) {
      this._sentOverPersonEnd.delete(commandId)
      return 'joined'
    }
    // A context that could not be read was not sent: it stays due.
    const repeated = retried || (sendResp as { result?: { repeated?: boolean } }).result?.repeated === true
    if (owed && whole) this._contextOwed = false
    if (compactedAt && prefix && whole && !repeated) await keepStoreWork(updateSessionRecord(this.trackingId(), { acpContextAfterCompact: compactedAt } as Partial<SessionRecord>)).catch(() => {})
    if (cut) {
      this._controlCut = false
      void keepStoreWork(updateSessionRecord(this.trackingId(), { acpControlCut: undefined } as Partial<SessionRecord>)).catch(() => {})
    }
    // Journal delivery can beat this RPC response, including a complete fast
    // turn. Acceptance and terminal persistence share one ordered commit chain;
    // never reopen local state after a terminal fact has already arrived.
    await this.commitPromptAcceptance(
      commandId,
      this._terminalCommands.has(commandId),
    )
    // Taken after a Stop ended what ran: this turn ends too. It stays in the chat, as any stopped turn does.
    if (way.cut && this._turnActive) await this.abortTurn().catch((err: unknown) => { way.stopFailed = err })
  }

  /** True when this worker's adapter advertised mid-turn steering that never starts a turn of its
   *  own (protocol.ts steeringInjectOnly; an older worker's snapshot has no such field: no steering). */
  get canSteer(): boolean { return this._capabilities?.steering === true && this._capabilities.steeringInjectOnly === true }

  /** The live turn already refused a steer: the queue waits for its end instead of taking a row to steer. */
  get steerRefusedThisTurn(): boolean { return this._steerRefusedEpoch === this._turnEpoch }

  /** The worker took this queue row (its prompt-accepted or steer-accepted fact was read here). */
  hasTaken(walnutMessageId: string): boolean { return this._takenMessageIds.has(walnutMessageId) }

  private noteTaken(walnutMessageId: string | undefined): void {
    if (!walnutMessageId) return
    this._takenMessageIds.add(walnutMessageId)
    // Only a row still in the queue is ever asked about: keep the newest few hundred.
    if (this._takenMessageIds.size > 512) {
      for (const id of this._takenMessageIds) { this._takenMessageIds.delete(id); if (this._takenMessageIds.size <= 256) break }
    }
  }

  /**
   * Inject a message into the RUNNING turn (codex `turn/steer` via the
   * adapter's `_session/steering`). Returns true when the text joined the
   * live turn — delivered, no queue wait. Returns false when steering could
   * not apply (no live turn / unsupported adapter / turn ended mid-flight):
   * the caller keeps the message queued and drains it at turn end as before.
   * Never throws for steer-shaped failures; only infrastructure errors
   * (daemon RPC transport) propagate.
   */
  async steer(message: string, walnutMessageId: string): Promise<boolean> {
    if (!this._active || !this._turnActive) return false
    // Off by its own switch: the message waits as the next prompt, which sendAccepted refuses.
    if (await (await import('../core/agents/engine-switch-gate.js')).engineOffNow(this.engineId)) return false
    if (!this.canSteer) return false
    // This turn already refused a steer (Codex refuses for a whole review or compact
    // turn): the message waits for the turn end and goes as the next prompt, once.
    if (this.steerRefusedThisTurn) return false
    const conn = await this.ensureConn()
    const commandId = ACP_STEER_PREFIX + walnutMessageId
    const resp = await this.ask(conn, 'acpSteer', {
      sid: this.runtimeId,
      commandId,
      walnutMessageId,
      text: message,
      ...this.budgetTarget(),
    })
    if (resp.ok) return true
    this._steerRefusedEpoch = this._turnEpoch
    const kind = (resp as { errorKind?: string }).errorKind
    // Anything steer-shaped (no live turn, unsupported, race, old daemon
    // without the acpSteer command) degrades to the queue path silently.
    log.session.info('acp: steer not applied — message stays queued', {
      runtimeId: this.runtimeId, walnutMessageId, errorKind: kind ?? 'unknown',
    })
    return false
  }

  private async publishSessionResponse(sessionResp: unknown): Promise<void> {
    try {
      await this.adoptSessionResponse(sessionResp)
    } catch (error) {
      await this.discardUnpublishedWorker()
      throw error
    }
  }

  private async adoptSessionResponse(sessionResp: unknown): Promise<void> {
    const resp = sessionResp as { sessionId?: string } | undefined
    const models = snapshotAcpModels(sessionResp)
    if (models.availableModels.length > 0 || models.currentModelId) {
      this._models = models
    }
    const configOptions = snapshotAcpConfigOptions(sessionResp)
    if (configOptions.length > 0) this._configOptions = configOptions
    if (resp?.sessionId && resp.sessionId !== this._providerSessionId) {
      const previousSessionId = this._providerSessionId
      if (!previousSessionId) {
        // Record convention: LOCAL sessions persist host as undefined (never the
        // '__local__' sentinel) — the health monitor treats any truthy host as
        // remote and would probe the daemon CLI registry (which has no ACP
        // workers), mis-marking the session 'remote_unreachable'.
        await createSessionRecord(resp.sessionId, this.taskId, this.project, this.cfg.cwd, {
          mode: this._mode,
          // With the record itself: a restart before the start's own write read a session that asks as one that
          // never does. Never acpConfig here: the replay right after reads the start's picks only while it is absent.
          ...(this._startAgentMode ? { acpStartMode: this._startAgentMode } : {}),
          ...(this.cfg.modeNamed ? { modeChosen: true } : {}),
          initialProcessStatus: 'idle',
          messageCount: 0,
          engine: this.persistedEngine,
          ...(this.cfg.lane ? { lane: this.cfg.lane } : {}),
          ...(this.cfg.profile ? { profile: this.cfg.profile } : {}),
          ...(this.remote ? { host: this.host } : {}),
          acpRuntimeId: this.runtimeId,
          acpJournalPath: this._journalPath,
          acpCapabilities: this._capabilities,
        })
      } else {
        const replacementId = resp.sessionId
        let existingReplacement = await getSessionByClaudeId(replacementId)
        if (existingReplacement && !this.isSameDurableIdentity(existingReplacement)) {
          throw new Error(
            `ACP provider session ID ${replacementId} already belongs to another session`,
          )
        }

        let staged = false
        if (!existingReplacement) {
          staged = Boolean(await stageAcpSessionIdMigration(previousSessionId, replacementId, {
            acpRuntimeId: this.runtimeId,
            acpJournalPath: this._journalPath,
            acpCapabilities: this._capabilities,
          }))
          if (!staged) {
            // A concurrent migration may have won after the preflight read.
            existingReplacement = await getSessionByClaudeId(replacementId)
            if (!existingReplacement || !this.isSameDurableIdentity(existingReplacement)) {
              throw new Error(
                `ACP provider session changed from ${previousSessionId} to ${replacementId}, but its durable record could not be migrated`,
              )
            }
          }
        }

        const { replaceSessionIdLinks } = await sessionPort().tasks.loadTaskManager()
        let queueMigration: Awaited<ReturnType<typeof migrateSessionQueue>> | null = null
        try {
          if (this.taskId) {
            await replaceSessionIdLinks(this.taskId, previousSessionId, replacementId)
          }
          queueMigration = await migrateSessionQueue(previousSessionId, replacementId)
          // The old row remains as an archived redirect until task links point
          // at the replacement AND every queue row is durably reachable through
          // the new identity. Reattach can finish this protocol after a crash.
          const previousRecord = await getSessionByClaudeId(previousSessionId)
          if (previousRecord && !this.isSameDurableIdentity(previousRecord)) {
            throw new Error(
              `ACP prior session ID ${previousSessionId} no longer belongs to this runtime`,
            )
          }
        } catch (error) {
          const rollbackErrors: string[] = []
          if (queueMigration?.movedIds.length) {
            try {
              await rollbackSessionQueueMigration(
                previousSessionId,
                replacementId,
                queueMigration.movedIds,
              )
            } catch (rollbackError) {
              rollbackErrors.push(`message queue: ${errorText(rollbackError)}`)
            }
          }
          // If queue compensation failed, keep the staged redirect/replacement
          // records and task links. Startup can still resolve either queue key;
          // rolling the database back now would orphan the queue under newId.
          if (rollbackErrors.length > 0) {
            throw new Error(
              `${errorText(error)}; ACP identity rollback also failed (${rollbackErrors.join('; ')})`,
            )
          }
          if (this.taskId) {
            try {
              await replaceSessionIdLinks(this.taskId, replacementId, previousSessionId)
            } catch (rollbackError) {
              rollbackErrors.push(`task links: ${errorText(rollbackError)}`)
            }
          }
          // Keep the staged redirect if task rollback failed. It is the only
          // durable resolver for links that may still point at replacementId.
          if (staged && rollbackErrors.length === 0) {
            try {
              const restored = await rollbackAcpSessionIdMigration(
                previousSessionId,
                replacementId,
              )
              if (!restored) rollbackErrors.push('session record: rollback returned false')
            } catch (rollbackError) {
              rollbackErrors.push(`session record: ${errorText(rollbackError)}`)
            }
          }
          if (rollbackErrors.length > 0) {
            throw new Error(
              `${errorText(error)}; ACP identity rollback also failed (${rollbackErrors.join('; ')})`,
            )
          }
          throw error
        }
        const migratedRecord = await getSessionByClaudeId(replacementId)
        if (!migratedRecord) {
          throw new Error(`ACP replacement record ${replacementId} disappeared after migration`)
        }
        emitSessionStatusChanged(
          migratedRecord,
          { previousSessionId },
          ['*'],
          { source: 'session-runner', urgency: 'urgent' },
        )
        // The redirect is retired only after the clients were told the new id, and a moment
        // later: a read of the old id a page sent before that word reached it (a record, a
        // history delta, the supervision bar) is still answered, by the redirect, instead of
        // with a 404 (2026-11-17, codex-interrupt-send). Until then the redirect is the state
        // the protocol already allows after a crash, which an attach of the old id finishes.
        retireAcpRedirectLater(previousSessionId, replacementId, (r) => this.isSameDurableIdentity(r),
          () => this.cfg.onIdReplaced?.(this, previousSessionId, true))
        this._providerSessionId = resp.sessionId
        this.cfg.onIdReplaced?.(this, previousSessionId, false)
      }
      this._providerSessionId = resp.sessionId
    }
    if (this._providerSessionId && this._models.currentModelId) {
      await updateSessionRecord(this._providerSessionId, {
        acpModel: this._models.currentModelId,
        ...this.acpModelNamePatch(this._models.currentModelId),
      }).catch(() => {})
    }
  }

  private isSameDurableIdentity(record: {
    engine?: string
    taskId?: string
    acpRuntimeId?: string
  }): boolean {
    // Engine EQUALITY against this session's own engine (ACP records always
    // persist an explicit engine, so resolveEngine is just defensive here).
    // A literal 'codex' would make every non-codex record fail to match its
    // OWN session and turn every identity migration into a thrown error.
    return resolveEngine(record.engine) === this.engineId
      && record.acpRuntimeId === this.runtimeId
      && (record.taskId ?? '') === this.taskId
  }

  private async adoptStateSnapshot(state: WorkerStateSnapshot): Promise<void> {
    if (state.providerSessionId) {
      await this.publishSessionResponse({ sessionId: state.providerSessionId })
    }
    this._capabilities = state.capabilities
    this._refusalIsUsageLimit = refusalMeansUsageLimit(state.initializeResponse)
    this._models = state.models ?? snapshotAcpModels(state.sessionResponse)
    this._configOptions = state.configOptions ?? snapshotAcpConfigOptions(state.sessionResponse)
    this._turnActive = state.turnActive
    this._backgroundWork = state.backgroundWork ?? []
    // Adopt EVERY worker-reported pending permission, not just the first —
    // codex can hold several outstanding requests (2026-08-10 incident:
    // perm-2 + perm-3 concurrently; the untracked one died unanswerable).
    for (const p of state.pendingPermissions) {
      const toolCall = p.toolCall as {
        title?: unknown
        kind?: unknown
        rawInput?: unknown
      } | undefined
      const toolName = typeof toolCall?.title === 'string'
        ? toolCall.title
        : typeof toolCall?.kind === 'string' ? toolCall.kind : 'tool'
      const input = toolCall?.rawInput
        && typeof toolCall.rawInput === 'object'
        && !Array.isArray(toolCall.rawInput)
        ? toolCall.rawInput as Record<string, unknown>
        : undefined
      const options = (p.options as Array<{ optionId?: string; kind?: string; name?: string }>) ?? []
      const pending: PendingPermission = {
        requestId: p.providerRequestId,
        toolName,
        input,
        options,
        receivedAt: p.receivedAt,
        ...(typeof toolCall?.kind === 'string' ? { kind: toolCall.kind } : {}),
        ...(typeof toolCall?.title === 'string' ? { title: toolCall.title } : {}),
        ...this.permissionMeta(p.meta && typeof p.meta === 'object' ? p.meta as Record<string, unknown> : undefined),
      }
      this._pendingPermissions.set(p.providerRequestId, pending)
      // What Walnut answers itself is answered, not shown (acp-permission-posture.ts).
      const auto = this.autoAnswerOf(pending)
      if (auto) {
        this._emittedPermissionRequestIds.add(p.providerRequestId)
        void this.autoAllow(p.providerRequestId, auto, 'adopted')
        continue
      }
      if (!this._emittedPermissionRequestIds.has(p.providerRequestId)) {
        this._emittedPermissionRequestIds.add(p.providerRequestId)
        bus.emit(EventNames.SESSION_PERMISSION_REQUEST, {
          sessionId: this.trackingId(),
          taskId: this.taskId,
          requestId: p.providerRequestId,
          toolName,
          input,
          acpOptions: options,
        }, ['*'], { urgency: 'urgent' })
      }
    }
    if (this._providerSessionId) {
      await updateSessionRecord(this._providerSessionId, {
        acpJournalPath: this._journalPath,
        acpCapabilities: state.capabilities,
        ...(this._models.currentModelId
          ? {
            acpModel: this._models.currentModelId,
            ...this.acpModelNamePatch(this._models.currentModelId),
          }
          : {}),
      }).catch(() => {})
    }
  }

  /** Apply any provider-advertised session option through standard ACP config. */
  async setConfigOption(configId: string, value: string): Promise<boolean> {
    if (!configId) return false
    await this.establish()
    const conn = await this.ensureConn()
    const resp = await this.ask(conn, 'acpSetConfigOption', {
      sid: this.runtimeId,
      commandId: `acp-config-${crypto.randomBytes(8).toString('hex')}`,
      configId,
      value,
    })
    if (!resp.ok) return false
    const result = resp.result as { configOptions?: AcpConfigOption[]; models?: AcpModelCatalog } | undefined
    this._configOptions = result?.configOptions ?? this._configOptions.map((control) =>
      control.id === configId ? { ...control, currentValue: value } : control)
    this._models = result?.models ?? (configId === 'model' ? { ...this._models, currentModelId: value } : this._models)
    const record = await getSessionByClaudeId(this.trackingId())
    await updateSessionRecord(this.trackingId(), {
      ...(this._models.currentModelId
        ? { acpModel: this._models.currentModelId, ...this.acpModelNamePatch(this._models.currentModelId) }
        : {}),
      acpConfig: { ...(record?.acpConfig ?? this.cfg.acpConfig ?? {}), [configId]: value },
    })
    // Codex applies approvalPolicy per-turn (adapter passes it to runTurn), so
    // switching to full access mid-turn cannot unblock approvals codex already
    // asked for — they'd dangle until the turn dies. Match the user's intent:
    // "full access" means stop asking, so answer anything pending with allow.
    if (configId === 'mode') {
      this._chosenMode = value
      await this.autoAllowPending()
    }
    return true
  }

  /** Switch the model for the next Codex turn through standard ACP config.
   *  Catalog ids are effort-qualified ("base[effort]") but the adapter's
   *  model config option only accepts the BASE id (applyModelChange matches
   *  availableModels by base id and throws invalidParams otherwise) — split
   *  and apply model + reasoning_effort as two config ops. */
  async setModel(modelId: string): Promise<boolean> {
    const { base: asked, effort } = splitAcpModelId(modelId)
    let base = asked
    // engines.codex.provider.model_prefix: the endpoint's id is not in codex's own list,
    // and the bare one it lists starts turns with no tools there, so neither is switched to.
    if (this.engineId === 'codex' && base) {
      const asStarted = splitAcpModelId((await this.codexPickAsStarted({ model: base })).model ?? base).base
      if (asStarted !== base && !this._configOptions.find((c) => c.id === 'model')?.options.some((o) => o.value === asStarted)) {
        log.session.warn('acp: model not switched: this endpoint needs an id codex does not list; a new session starts on it', {
          sessionId: this.trackingId(), modelId, endpointId: asStarted,
        })
        return false
      }
      base = asStarted
    }
    if (!await this.setConfigOption('model', base)) return false
    if (effort) {
      // Read after the model: an adapter's effort choices can depend on it (acp-effort.ts).
      const control = effortControlOf(this._configOptions)
      const value = control ? effortValueFor(effort, control, this.engineId === 'codex') : effort
      if (!value || !await this.setConfigOption(control?.id ?? EFFORT_PICK_KEY, value)) {
        log.session.warn('acp: model applied but its effort rejected', {
          sessionId: this.trackingId(), modelId, effort, control: control?.id,
        })
      }
    }
    // Persist the requested (qualified) id so the pill shows what was chosen.
    this._models = { ...this._models, currentModelId: modelId }
    await updateSessionRecord(this.trackingId(), {
      acpModel: modelId,
      ...this.acpModelNamePatch(modelId),
    }).catch(() => {})
    return true
  }

  /**
   * A provider thread exists but its durable Walnut identity did not publish.
   * Tear the worker down so a later getState cannot smuggle the new provider
   * ID past the migration protocol. The next prompt cold-loads the last
   * committed providerSessionId.
   */
  private async discardUnpublishedWorker(): Promise<void> {
    this._active = false
    this._turnActive = false
    this._pendingPermissions.clear()
    this.persistPendingPermission(true)
    if (!this.conn?.connected) return
    await this.conn.send('acpStop', { sid: this.runtimeId }).catch(() => {})
  }

  /** Answer a pending ACP permission request. `allow=false` → cancelled outcome
   *  unless a reject-kind option exists (ACP wants an explicit option id).
   *  `selectedOptionId` (from the UI's option buttons, e.g. codex's
   *  "Allow for Session") wins over the allow-boolean heuristic. */
  async resolvePermissionRequest(requestId: string, allow: boolean, selectedOptionId?: string): Promise<boolean> {
    // On a revoked host only a person's own answer lets a tool run; a deny goes from anyone (revoked-reach.ts `person` rows).
    if ((allow || selectedOptionId) && !inPersonCall() && revokedAs(this.host)) {
      log.session.warn('acp: an allow not made by a person refused: the host is revoked', { sessionId: this.trackingId(), requestId, host: this.host })
      return false
    }
    const conn = await this.ensureConn()
    let optionId: string | null = null
    const options = this._pendingPermissions.get(requestId)?.options ?? []
    if (selectedOptionId && options.some((o) => o.optionId === selectedOptionId)) {
      optionId = selectedOptionId
    } else if (allow) {
      optionId = permissionOptionFor(options, true)
      if (!optionId) {
        // Unknown requestId (stale card / replaced worker) — refuse loudly.
        // NEVER fall back to options[0]: on codex that could silently select
        // an allow_always kind the user did not choose.
        log.session.warn('acp: permission approve refused — request unknown to this session', {
          sessionId: this.trackingId(), requestId,
          pendingRequestIds: [...this._pendingPermissions.keys()],
        })
        return false
      }
    } else {
      optionId = permissionOptionFor(options, false) // null: no reject option → cancelled outcome
    }
    const resp = await this.ask(conn, 'acpRespond', {
      sid: this.runtimeId,
      commandId: `qp-${crypto.randomBytes(6).toString('hex')}`,
      providerRequestId: requestId,
      optionId,
    })
    // The worker answers `{answered:false, reason:'no_pending_request'}` when it
    // doesn't know the id (already answered, auto-cancelled, or a replacement
    // worker that never saw it). Treating that as success returned HTTP 200 for
    // approvals that never reached codex (2026-08-10 incident) — surface it.
    const answered = (resp as { result?: { answered?: boolean } }).result?.answered !== false
    if (resp.ok && answered) {
      this._pendingPermissions.delete(requestId)
      this.persistPendingPermission()
      log.session.info('acp: permission answered', {
        sessionId: this.trackingId(), requestId, optionId, allow,
      })
      return true
    }
    log.session.warn('acp: permission response was a no-op', {
      sessionId: this.trackingId(), requestId, optionId,
      ok: resp.ok, error: (resp as { error?: string }).error,
      reason: (resp as { result?: { reason?: string } }).result?.reason,
    })
    if (resp.ok && !answered) {
      // Worker no longer tracks it — drop our stale copy so the UI stops
      // offering a dead card.
      this._pendingPermissions.delete(requestId)
      this.persistPendingPermission()
    }
    return false
  }

  /** Backward-compatible interruption alias for the hard-abort contract. */
  async interrupt(): Promise<void> {
    return this.abortTurn()
  }

  /**
   * Stop the running turn. A worker that ends the turn itself (a direct Codex
   * session) is kept; any other, or any with `hard` (a restart), has its process
   * group killed, and the next prompt lazily loads the durable provider thread in
   * a replacement worker.
   */
  async abortTurn(options: { hard?: boolean } = {}): Promise<void> {
    this._controlEpoch++
    // A stop also withdraws a wake for a leftover command's end that is still on its way.
    this._backgroundEpoch++
    this._pendingWake = null
    if (this._selfReport) {
      await this.cancelSelfReport('self-report aborted')
      return
    }
    if (!this._active) {
      this._turnActive = false
      this._pendingPermissions.clear()
      this.persistPendingPermission(true)
      return
    }
    const conn = await this.ensureConn()
    const resp = await this.ask(conn, 'acpCancel', {
      sid: this.runtimeId,
      commandId: `qx-${crypto.randomBytes(6).toString('hex')}`,
      ...(options.hard ? { hard: true } : {}),
    })
    if (!resp.ok && (resp as { errorKind?: string }).errorKind !== 'no_worker') {
      throw new Error('acpCancel failed: ' + resp.error)
    }
    // A worker that ended the turn itself lives on (a direct Codex session): the next message reuses it.
    if (resp.ok && (resp as { result?: { workerKept?: boolean } }).result?.workerKept === true) {
      this._turnActive = false
      this._pendingPermissions.clear()
      this.persistPendingPermission(true)
      return
    }
    this._active = false
    this._turnActive = false
    this._pendingPermissions.clear()
    this.persistPendingPermission(true)
  }

  /**
   * Ask the provider thread for the deterministic turn-complete report without
   * adding it to the visible transcript. Control-tagged frames are collected
   * privately and ignored by the canonical live/history projector.
   */
  async requestTurnCompleteSelfReport(prompt: string, timeoutMs: number): Promise<string> {
    // One at a time, each for its own answer: joining the question already in flight
    // handed a title request the turn-end report's text (and a diff caption the title's).
    // The deadline counts the wait: a question that cannot start in time leaves the queue.
    const deadline = Date.now() + Math.max(1, timeoutMs)
    const epoch = this._controlEpoch
    const before = this._controlTail
    let release!: () => void
    const mine = new Promise<void>((resolve) => { release = resolve })
    this._controlTail = before.then(() => mine)
    let waitTimer: ReturnType<typeof setTimeout> | undefined
    try {
      const reached = await Promise.race([
        before.then(() => true),
        new Promise<boolean>((resolve) => { waitTimer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())) }),
      ])
      if (!reached) throw new Error(`self-report timed out after ${timeoutMs}ms waiting for an earlier one`)
      if (epoch !== this._controlEpoch) throw new Error('self-report superseded')
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`self-report timed out after ${timeoutMs}ms waiting for an earlier one`)
      return await this.runControlPrompt(prompt, left, epoch)
    } finally {
      clearTimeout(waitTimer)
      // A question that timed out is still being cancelled: the next one waits for that.
      if (this._controlCancel) await this._controlCancel.catch(() => {})
      release()
    }
  }

  private async runControlPrompt(prompt: string, timeoutMs: number, epoch: number): Promise<string> {
    await this.establish()
    if (this._turnActive) throw new Error('cannot request ACP self-report during an active user turn')

    const conn = await this.ensureConn()
    // A user prompt, a stop or an abort while this one was starting: never send it after them.
    if (epoch !== this._controlEpoch) throw new Error('self-report superseded')
    const commandId = `acp-self-report:${crypto.randomBytes(8).toString('hex')}`
    let resolveReport!: (text: string) => void
    let rejectReport!: (error: Error) => void
    const promise = new Promise<string>((resolve, reject) => {
      resolveReport = resolve
      rejectReport = reject
    })
    // The daemon event can arrive before the accepted RPC response.
    void promise.catch(() => {})
    const timer = setTimeout(() => {
      this._controlCancel = this.cancelSelfReport(`self-report timed out after ${timeoutMs}ms`)
      void this._controlCancel.catch((error) => {
        log.session.warn('acp: timed-out self-report abort failed', {
          sessionId: this.trackingId(),
          runtimeId: this.runtimeId,
          error: error instanceof Error ? error.message : String(error),
        })
      })
    }, Math.max(1, timeoutMs))
    this._selfReport = {
      commandId,
      started: false,
      toolRefused: false,
      chunks: [],
      promise,
      resolve: resolveReport,
      reject: rejectReport,
      timer,
    }

    try {
      const resp = await conn.send('acpSend', {
        sid: this.runtimeId,
        commandId,
        control: 'self-report',
        text: `${CONTROL_PROMPT_GUARD}\n\n${prompt}`,
        ...this.budgetTarget(),
      })
      if (!resp.ok) {
        this.settleSelfReport(commandId, new Error('ACP self-report prompt failed: ' + resp.error))
      }
    } catch (error) {
      this.settleSelfReport(
        commandId,
        error instanceof Error ? error : new Error(String(error)),
      )
    }
    return promise
  }

  async restart(): Promise<string> {
    if (this._establishing) await this._establishing
    // acpCancel confirms process-group exit; acpStop only acknowledges shutdown intent.
    await this.abortTurn({ hard: true })
    await this._cursorCommit
    return this.establish()
  }

  /** Graceful stop: shut the worker down (journal meta → adapter teardown). */
  async gracefulStop(): Promise<void> {
    this._controlEpoch++
    if (this._selfReport) {
      await this.cancelSelfReport('session stopped')
      return
    }
    if (this.conn?.connected) {
      await this.conn.send('acpStop', { sid: this.runtimeId }).catch(() => {})
    }
    this._active = false
    this._turnActive = false
    this.dropBackgroundWork('session-stopped')
    this._pendingPermissions.clear()
    this.persistPendingPermission(true)
  }

  async kill(): Promise<void> { return this.gracefulStop() }

  /** Detach event handling without touching the worker (server shutdown path). */
  detach(): void {
    this._controlEpoch++
    this._backgroundEpoch++
    if (this._selfReport) {
      this.settleSelfReport(this._selfReport.commandId, new Error('ACP session detached'))
    }
    this.offEvent?.()
    this.offEvent = null
    this._active = false
  }

  private async seedReplayCursor(): Promise<void> {
    if (this._cursorSeeded) return
    this._cursorSeeded = true
    if (!this._providerSessionId) return
    const record = await getSessionByClaudeId(this._providerSessionId).catch(() => null)
    if (!record) return
    // Adapter facts come back FIRST: they are independent of the turn cursor,
    // and gating them on consumedOffset hid the capability snapshot from any
    // record whose cursor was never committed — including from the check that
    // decides whether this thread can be resumed at all (loadSession).
    if (!this._journalPath) this._journalPath = record.acpJournalPath
    if (!this._capabilities && record.acpCapabilities) {
      // Records persisted before the steering feature lack the flag → false.
      this._capabilities = { steering: false, ...record.acpCapabilities }
    }
    if (!validOffset(record.consumedOffset)) return
    this._committedV = record.consumedOffset
    this._seenV = Math.max(this._seenV, record.consumedOffset)
  }

  /** Emit one normalized event on the bus. */
  private tell(name: string, full: Record<string, unknown>): void {
    // Bus event names line up with EventNames values — emit directly.
    // Destinations MUST mirror the native emit contract: streaming events go
    // to 'main-ai' ONLY (the sole browser broadcast path). '*' would ALSO hit
    // the 'web-ui' subscriber's broadcastEvent → every delta reaches the
    // browser twice → each chunk renders doubled ("II'm'm Cod Codexex").
    const destinations = acpEventDestinations(name)
    bus.emit(name as Parameters<typeof bus.emit>[0], full as never, destinations,
      name === 'session:permission-request' ? { urgency: 'urgent' } : undefined)
  }

  /** The turn a starting service closed because a restart took its worker (sessions/cut-acp-turns.ts). */
  private cutByRestart(record: JournalRecord): boolean {
    return record.kind === 'meta' && record.event.type === 'turn-interrupted' && record.event.reason === 'daemon-restart'
  }

  /** `cutEnd`: the session:result of a turn a restart cut, told here, once restart recovery was offered it. */
  private commitTerminal(
    v: number,
    record: Extract<JournalRecord, { kind: 'meta' }>,
    cutEnd?: Record<string, unknown>,
  ): void {
    const event = record.event
    if (event.type !== 'turn-ended' && event.type !== 'turn-interrupted') return
    const isInterrupted = event.type === 'turn-interrupted'
      || (event.type === 'turn-ended' && event.stopReason === 'cancelled')
    const isError = this._turnHadError
      || (event.type === 'turn-interrupted' && event.reason === 'worker-crash')
    this._turnHadError = false
    const limitText = isError ? this._turnLimitText ?? this._turnErrorText : null
    this._turnLimitText = null
    this._turnErrorText = null

    const commandId = event.commandId
    // Undefined: a command this object did not send (before a restart, or another server's).
    const sentOver = commandId ? this._sentOverPersonEnd.get(commandId) : undefined
    const takenAt = commandId ? this._promptTakenAt.get(commandId) : undefined
    if (commandId) { this._sentOverPersonEnd.delete(commandId); this._promptTakenAt.delete(commandId) }
    this._cursorCommit = this._cursorCommit.then(async () => {
      const sessionId = this.trackingId()
      // A restart cut this turn and restart recovery takes it on: the row reads as one it found itself, and the
      // turn's end is told as a death (processDied), which hands no task back while recovery has it. Told as
      // any other turn's end first, that end made the row idle and recovery refused it (2026-12-27).
      const cut = v > this._committedV && !isError && this.cutByRestart(record)
        ? await (await import('../core/sessions/cut-acp-turns.js')).takeCutTurn(sessionId, 'journal', 'acp-attach') : null
      if (cutEnd) this.tell('session:result', { ...cutEnd, ...(cut ? { processDied: true } : {}) })
      if (v <= this._committedV) return
      const processStatus = isError ? 'error' : 'idle'
      const patch: Partial<SessionRecord> = cut ? { ...cut, consumedOffset: v } : {
        consumedOffset: v,
        process_status: processStatus,
        activity: undefined,
        last_status_change: new Date().toISOString(),
        status_reason: isError ? 'api_error' : (isInterrupted ? 'turn_interrupted' : 'turn_completed'),
        status_changed_by: 'session-runner',
        // Why it stopped: the usage limit's own words (sessions/usage-limit-wait.ts), else the error row's.
        ...(limitText ? { errorMessage: limitText } : {}),
      }
      // A row a person ended (terminate's Stop, written while this turn's end was still unread) keeps
      // their end: the stopped turn's own end is no new work. The read position still moves. A turn
      // sent over that same Stop (a message after it) is new work: its end is written
      // (acpPromptOverPersonEnd). Judged on the row inside the write's own section.
      const updated = await updateSessionRecordConditionally(sessionId, (row) => {
        if (!endedOnPurpose(row)) return patch
        const endAt = personEndOf(row)
        if (endAt !== null && acpPromptOverPersonEnd(endAt, sentOver, takenAt)) return patch
        log.session.info('acp: turn end over a row a person ended; its status is kept', {
          sessionId, rowStatus: row.process_status, held: processStatus,
        })
        return { consumedOffset: v }
      }, () => true, { judgeStub: true })
      // As updateSessionRecord said it: the conditional write answers a missing row with null.
      if (!updated) throw new Error(`Session not found: ${sessionId}`)
      this._committedV = updated.consumedOffset ?? this._committedV
      emitSessionStatusChanged(updated, {}, ['*'], { source: 'session-runner' })
    }).catch((error) => {
      log.session.warn('acp: terminal cursor commit failed', {
        sessionId: this.trackingId(),
        runtimeId: this.runtimeId,
        offset: v,
        error: error instanceof Error ? error.message : String(error),
      })
    })
    this.trackCursorCommit()
  }

  private commitPromptAcceptance(
    commandId: string,
    preserveTerminalState = false,
  ): Promise<void> {
    const sessionId = this.trackingId()
    // The person's end this object sent the prompt over, read now: the turn's end, read in the same
    // batch, forgets it before this step runs (commitTerminal). Undefined: a prompt it did not send.
    const sentOverPersonEnd = this._sentOverPersonEnd.get(commandId)
    const takenAt = this._promptTakenAt.get(commandId)
    const commit = this._cursorCommit.then(async () => {
      // Acceptance can commit after the turn's terminal state on instantaneous
      // turns. A late 'running' write would cancel the stream buffer's deferred
      // clear and wedge isStreaming, so the execution-time check is authoritative.
      const terminalAlreadyObserved = preserveTerminalState
        || this._terminalCommands.has(commandId)
      // A row a person ended keeps their end unless this prompt was sent over it (judged in the
      // acceptance's own section): the stopped turn's acceptance read after the Stop writes no running.
      const acceptance = await acceptAcpPrompt(sessionId, commandId, {
        preserveTerminalState: terminalAlreadyObserved,
        sentOverPersonEnd,
        takenAt,
      })
      if (!acceptance.accepted) return
      if (terminalAlreadyObserved || acceptance.keptPersonEnd) return
      emitSessionStatusChanged(
        acceptance.record,
        { phase: 'IN_PROGRESS' },
        ['*'],
        { source: 'session-runner' },
      )
    })
    this._cursorCommit = commit.catch((error) => {
      log.session.warn('acp: prompt acceptance commit failed', {
        sessionId,
        runtimeId: this.runtimeId,
        commandId,
        error: error instanceof Error ? error.message : String(error),
      })
    })
    this.trackCursorCommit()
    return commit
  }

  private consumeSelfReportRecord(record: JournalRecord): void {
    const pending = this._selfReport
    if (!pending) return
    if (record.kind === 'acp' && record.source === 'control') {
      // Before its own acceptance a control frame is an earlier question's straggler
      // (OpenCode flushes the last chunks after the prompt call returns).
      if (!pending.started) return
      const text = controlFrameText(record.frame)
      if (text) pending.chunks.push(text)
      return
    }
    if (record.kind === 'meta' && record.event.type === 'control-prompt-accepted' && record.event.commandId === pending.commandId) {
      pending.started = true
      return
    }
    if (record.kind === 'meta' && record.event.type === 'control-tool-refused' && record.event.commandId === pending.commandId) {
      pending.toolRefused = true
      log.session.warn('acp: the model started a tool during a status question; the question was ended', {
        sessionId: this.trackingId(), runtimeId: this.runtimeId, tool: record.event.title,
        textSoFar: pending.chunks.join('').length,
      })
      return
    }
    if (record.kind !== 'meta'
      || record.event.type !== 'control-ended'
      || record.event.commandId !== pending.commandId) return
    if (record.event.error) {
      this.settleSelfReport(pending.commandId, new Error(record.event.error))
    } else if (record.event.stopReason === 'cancelled'
      || record.event.stopReason === 'worker-crash'
      || record.event.stopReason === 'daemon-restart'
      || record.event.stopReason === 'rollback'
      || record.event.stopReason === 'shutdown') {
      this.settleSelfReport(
        pending.commandId,
        new Error(`ACP self-report ended: ${record.event.stopReason}`),
      )
    } else if (pending.toolRefused || record.event.stopReason === 'tool-refused') {
      // What came before the tool may be an opener ("I'll write it to a file"), never a
      // title or a caption: only a caller that parses the text may take it (partialText).
      this.settleSelfReport(pending.commandId, new ControlToolRefusedError(pending.chunks.join('')))
    } else {
      this.settleSelfReport(pending.commandId, undefined, pending.chunks.join(''))
    }
  }

  private settleSelfReport(commandId: string, error?: Error, text = ''): void {
    const pending = this._selfReport
    if (!pending || pending.commandId !== commandId) return
    this._selfReport = null
    clearTimeout(pending.timer)
    if (error) {
      this.noteControlCut()
      pending.reject(error)
    } else pending.resolve(text)
  }

  /**
   * A status question that ended before its answer may stay in the provider's own thread with no
   * answer (2026-11-05: an engine switch stopped Pi mid-question, and after a switch back Pi answered
   * that question, FOR_USER_* lines, instead of the user's next message). The next user prompt
   * carries CONTROL_CUT_NOTE; kept on the record, so a resume in another process says it too.
   */
  private noteControlCut(): void {
    this._controlCut = true
    void keepStoreWork(updateSessionRecord(this.trackingId(), { acpControlCut: true } as Partial<SessionRecord>)).catch(() => {})
  }

  private async cancelSelfReport(reason: string): Promise<void> {
    const pending = this._selfReport
    if (!pending) return
    this.settleSelfReport(pending.commandId, new Error(reason))
    if (!this._active) return
    const conn = await this.ensureConn()
    const resp = await conn.send('acpCancel', {
      sid: this.runtimeId,
      commandId: `qx-control-${crypto.randomBytes(6).toString('hex')}`,
    })
    if (resp.ok && (resp as { result?: { workerKept?: boolean } }).result?.workerKept === true) {
      this._turnActive = false
      return
    }
    this._active = false
    this._turnActive = false
    this._pendingPermissions.clear()
    this.persistPendingPermission(true)
    if (!resp.ok && (resp as { errorKind?: string }).errorKind !== 'no_worker') {
      throw new Error('ACP self-report abort failed: ' + resp.error)
    }
  }
}

function controlFrameText(frame: unknown): string {
  if (!frame || typeof frame !== 'object') return ''
  const root = frame as {
    method?: string
    params?: {
      update?: {
        sessionUpdate?: string
        content?: { type?: string; text?: string }
      }
    }
  }
  const update = root.params?.update
  return root.method === 'session/update'
    && update?.sessionUpdate === 'agent_message_chunk'
    && update.content?.type === 'text'
    && typeof update.content.text === 'string'
    ? update.content.text
    : ''
}

function validOffset(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value < Number.MAX_SAFE_INTEGER
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
