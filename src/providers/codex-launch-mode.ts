/**
 * What a Codex start that names no permission mode runs in, as claude-launch-mode.ts says it for
 * Claude Code: the user's own choice first, else a mode that asks.
 *
 * Order: `approval_policy` and `sandbox_mode` in config.toml on the host that runs it (one of them
 * written is a choice) → `session.codex_default_mode` in Walnut's config → Codex's own "agent"
 * preset (writes inside the folder, asks for the rest).
 *
 * 2026-12-27: with neither written, a start ran with no sandbox and never asked, and nothing before
 * the start said so. A host's own config.toml was not read either, so "read-only" there started in
 * full access. The draft's pill reads the same answer (GET /api/engines/codex/launch-mode).
 */
import type { EngineSettingsView } from '../core/agents/engine-settings-service.js'
import { DEFAULT_SESSION_MODE, type SessionEngine, type SessionMode } from '../core/types.js'
import { ACP_FULL_ACCESS_MODE_VALUES } from './acp-permission-posture.js'
import { log } from '../logging/index.js'
import { setAwakeTimeout, type AwakeTimer } from '../lib/awake-deadline.js'

export type CodexPreset = 'read-only' | 'agent' | 'agent-full-access'

export interface CodexLaunchMode {
  preset: CodexPreset
  /** The Walnut mode that reads it. */
  mode: SessionMode
  /** settings: the host's config.toml; walnut: session.codex_default_mode; fallback: nobody chose. */
  source: 'settings' | 'walnut' | 'fallback'
  /** The host's config.toml could not be read: this is what applies without it. */
  degraded?: true
}

/** The Walnut mode an ACP start that names none runs in. Codex asks unless the user chose otherwise
 *  (resolveCodexLaunchMode); every other ACP engine keeps DEFAULT_SESSION_MODE. So does Walnut's own
 *  chat (a lane) on Codex: Walnut starts turns there with nobody at the screen, and one that waited
 *  for a yes ended as stuck after 15 quiet minutes (lane-turn.ts). A Walnut subagent names its mode. */
export function unnamedAcpStartMode(engine: SessionEngine, lane?: string): SessionMode {
  return engine === 'codex' && !lane ? 'default' : DEFAULT_SESSION_MODE
}

const isPreset = (v: unknown): v is CodexPreset => v === 'read-only' || v === 'agent' || v === 'agent-full-access'

/**
 * The preset the two keys of a config.toml name, undefined when neither is written. Codex's three
 * presets: danger-full-access → agent-full-access, read-only → read-only, workspace-write → agent;
 * a bare `approval_policy = "never"` fits only full access (the one preset that never asks).
 */
export function codexPresetOfSettings(view: EngineSettingsView): CodexPreset | undefined {
  const items = view.groups.flatMap((g) => g.items)
  const written = (key: string): unknown => {
    const item = items.find((i) => i.key === key)
    return item && item.source !== 'default' && !item.invalid ? item.value : undefined
  }
  switch (written('sandbox_mode')) {
    case 'danger-full-access': return 'agent-full-access'
    case 'read-only': return 'read-only'
    case 'workspace-write': return 'agent'
    default: return written('approval_policy') === 'never' ? 'agent-full-access' : undefined
  }
}

/** The host's own config.toml; a remote read has 4 s, then the answer comes without it. */
async function settingsPreset(remote: string | undefined): Promise<{ preset?: CodexPreset; degraded?: true }> {
  const { readEngineSettings } = await import('../core/agents/engine-settings-service.js')
  // This machine's file is read from its own disk, with no link in between (a host replica's too).
  const reader = remote
    ? new (await import('../core/daemon-file-reader.js')).DaemonFileReader(remote)
    : (await import('../core/local-file-reads.js')).localFileReads
  let timer: AwakeTimer | undefined
  try {
    const view = await Promise.race([
      readEngineSettings('codex', remote ?? '__local__', {
        read: (p, max) => reader.readFileBytes(p, max),
        writeAtomic: async () => { throw new Error('Launch mode is read-only') },
        ...(remote ? {} : { env: process.env }),
      }),
      new Promise<never>((_, reject) => { timer = setAwakeTimeout(() => reject(new Error('no answer within 4 s awake')), 4000) }),
    ])
    const preset = codexPresetOfSettings(view)
    return preset ? { preset } : {}
  } catch (err) {
    log.session.warn('codex launch mode: config.toml could not be read; Walnut\'s own setting applies', {
      host: remote ?? '__local__', error: err instanceof Error ? err.message : String(err),
    })
    return { degraded: true }
  } finally { timer?.clear() }
}

/** What the user chose for Codex starts on `host` (none or a name of this machine: here); no preset
 *  when nowhere. `retry`: a start reads a host that did not answer once more, for its file may say
 *  read-only where Walnut's own setting says full access. */
export async function chosenCodexPreset(
  host: string | null | undefined, o: { retry?: boolean } = {},
): Promise<{ preset?: CodexPreset; source?: 'settings' | 'walnut'; degraded?: true }> {
  const { isThisMachine } = await import('./claude-launch-mode.js')
  const remote = isThisMachine(host) ? undefined : host!
  let read = await settingsPreset(remote)
  if (read.degraded && o.retry) read = await settingsPreset(remote)
  const { preset, degraded } = read
  if (preset) return { preset, source: 'settings' }
  const { getConfig } = await import('../core/config-manager.js')
  const own: unknown = (await getConfig()).session?.codex_default_mode
  return { ...(isPreset(own) ? { preset: own, source: 'walnut' as const } : {}), ...(degraded ? { degraded } : {}) }
}

/** The mode a Codex start that names none runs in on `host`. */
export async function resolveCodexLaunchMode(host: string | null | undefined): Promise<CodexLaunchMode> {
  const { preset = 'agent', source = 'fallback', degraded } = await chosenCodexPreset(host)
  return { preset, mode: ACP_FULL_ACCESS_MODE_VALUES.has(preset) ? 'bypass' : unnamedAcpStartMode('codex'), source, ...(degraded ? { degraded } : {}) }
}
