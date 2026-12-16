/** Claude Code owns its defaults. The requested Auto fallback applies only when
 * no settings layer names a mode; never rewrite the engine's settings files. */
import { readEngineSettings, type EngineSettingsView } from '../core/agents/engine-settings-service.js'
import { DaemonFileReader } from '../core/daemon-file-reader.js'
import { sessionModeFromCli, type SessionMode } from '../core/types.js'
import { claudeVersionAtLeast } from '../core/hosts/claude-version-floor.js'
import { isHostReplica, serviceRuntime } from '../core/server-role.js'
import { thisHostKey } from '../core/sessions/session-row-owner.js'
import { localFileReads } from '../core/local-file-reads.js'
import { isSelfHost } from '../replica/self-host.js'
import { log } from '../logging/index.js'
import { setAwakeTimeout, type AwakeTimer } from '../lib/awake-deadline.js'

export interface ClaudeLaunchMode {
  mode: SessionMode
  source: 'settings' | 'fallback' | 'engine'
  /** Only the fallback needs a flag. Settings and managed policy stay engine-owned. */
  cli?: string
  /**
   * The settings could not be read (a failed or slow read through the host's daemon): this
   * is the safe default, not what the host says. A spawn template built from it differs
   * from one built from a real read, so a push must not replace a template on its account
   * (2026-11-12: the template's hash flipped with the link's speed, and each flip sent its
   * 110 to 220 KB again on the session link).
   */
  degraded?: true
}

export function selectClaudeLaunchMode(view: EngineSettingsView | null, version?: string): ClaudeLaunchMode {
  const item = view?.groups.flatMap(g => g.items).find(i => i.key === 'permissions.defaultMode')
  if (!item || item.invalid) return { mode: 'default', source: 'engine' }
  if (item.source !== 'default') {
    const mode = typeof item.value === 'string' ? sessionModeFromCli(item.value) : null
    return { mode: mode ?? 'default', source: 'settings' }
  }
  // 2.1.199 is the oldest build whose Auto spawn and live switch we verified.
  // Unknown/older engines retain their own default, without an unsupported flag.
  if (claudeVersionAtLeast(version, '2.1.199') !== true) return { mode: 'default', source: 'engine' }
  return { mode: 'auto', source: 'fallback', cli: 'auto' }
}

/** Managed files and the engine's cached remote policy outrank the fallback.
 * Probe named files only; the engine remains the authority for their merge. */
export async function managedModePresent(read: (path: string) => Promise<Buffer | null>, configDir = '~/.claude'): Promise<boolean> {
  const paths = [
    '/Library/Application Support/ClaudeCode/managed-settings.json',
    '/etc/claude-code/managed-settings.json',
    '/etc/claude-code/managed-settings.d',
    '/Library/Application Support/ClaudeCode/managed-settings.d',
    ...(process.platform === 'win32' ? ['C:\\Program Files\\ClaudeCode\\managed-settings.json', 'C:\\ProgramData\\ClaudeCode\\managed-settings.json'] : []),
    `${configDir}/remote-settings.json`,
    '/Library/Managed Preferences/com.anthropic.claudecode.plist',
  ]
  const answers = await Promise.all(paths.map(async p => {
    try { return !!(await read(p)) } catch { return true }
  }))
  return answers.some(Boolean)
}

/** `host` names this machine: none, '__local__', or on a host replica its own key or any alias of it. */
function isThisMachine(host: string | null | undefined): boolean {
  return !host || host === '__local__' || (isHostReplica() && (host === thisHostKey() || isSelfHost(host)))
}

/**
 * The launch mode on `host` (none: this machine). On a host replica this machine's settings are
 * read from its own disk (core/local-file-reads.ts): '__local__' is refused there, and its follower
 * link answers the engine's config dir as not found, which would read as no setting at all.
 */
export async function resolveClaudeLaunchMode(target?: string | null, cwd?: string): Promise<ClaudeLaunchMode> {
  const here = isThisMachine(target)
  const host = here ? '__local__' : target!
  const replicaLocal = here && isHostReplica()
  const reader = replicaLocal ? localFileReads : new DaemonFileReader(host)
  // The env the CLI gets: on a host's one service, its in-process runtime's (service-entry.ts
  // runtimeEnv, which a follower spec's env does not touch), else this process's.
  const env: Readonly<Record<string, string | undefined>> = (replicaLocal ? serviceRuntime()?.env : undefined) ?? process.env
  let timer: AwakeTimer | undefined
  let why: string | undefined
  const read = async (): Promise<ClaudeLaunchMode> => {
    const view = await readEngineSettings('claude', host, {
      read: (p, max) => reader.readFileBytes(p, max),
      writeAtomic: async () => { throw new Error('Launch mode is read-only') },
      ...(host === '__local__' ? { env } : {}),
    }, { cwd })
    const saved = selectClaudeLaunchMode(view)
    if (saved.source === 'settings' || view.groups.flatMap(g => g.items).some(i => i.key === 'permissions.defaultMode' && i.invalid)) return saved
    const policyDirs = await Promise.all(['/etc/claude-code/managed-settings.d', '/Library/Application Support/ClaudeCode/managed-settings.d'].map(p => reader.stat(p).catch(() => ({ size: 0 }))))
    if (policyDirs.some(Boolean)) return { mode: 'default', source: 'engine' }
    if (await managedModePresent(p => reader.readFileBytes(p, 1024 * 1024), host === '__local__' ? env.CLAUDE_CONFIG_DIR || '~/.claude' : '~/.claude')) return { mode: 'default', source: 'engine' }
    const version = host === '__local__'
      ? (await (await import('../core/hosts/local-readiness.js')).refreshLocalClaude({ maxAgeMs: 60_000 }))?.claude.version
      : (await import('../core/hosts/host-readiness.js')).getHostReadiness(host)?.claude.version
    // An engine version not known yet (a host whose readiness has not come in since this
    // server started) gives the safe default, not the host's answer.
    if (!version) why = 'the engine version on this host is not known yet'
    return version ? selectClaudeLaunchMode(view, version) : { ...selectClaudeLaunchMode(view, undefined), degraded: true }
  }
  try {
    const choice = await Promise.race([
      read().catch((err: unknown): ClaudeLaunchMode => {
        why = err instanceof Error ? err.message : String(err)
        return { mode: 'default', source: 'engine', degraded: true }
      }),
      // Counted awake (lib/awake-deadline.ts): a wait armed before a sleep does not give up at the wake.
      new Promise<ClaudeLaunchMode>(resolve => { timer = setAwakeTimeout(() => { why ??= 'no answer within 4 s awake'; resolve({ mode: 'default', source: 'engine', degraded: true }) }, 4000) }),
    ])
    // Said, so a session that runs with the engine's default where the host names a mode shows why.
    if (choice.degraded) log.session.info('launch mode degraded: the settings could not be read; the engine default stands', { host, cwd, why, replicaLocal })
    return choice
  } finally { timer?.clear() }
}

/** This SDK does not advertise Auto, so only its implicit default falls back. */
export async function resolveSdkClaudeLaunchMode(host?: string | null, cwd?: string): Promise<SessionMode | undefined> {
  const chosen = await resolveClaudeLaunchMode(host, cwd)
  // Missing Auto support changes only our fallback, never an engine setting.
  return chosen.source === 'fallback' ? 'default' : undefined
}
