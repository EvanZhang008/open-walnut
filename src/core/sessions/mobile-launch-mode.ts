/**
 * What a phone's start will run in when it names no permission mode (GET /api/v1/sessions/launch-mode),
 * read from the picks the start itself makes (mobile-launch.ts performMobileLaunch): its engine and
 * model with the project's defaults, the task's own workspace, a quick chat's own folder. The draft
 * shows this answer, so it cannot say one mode and start in another.
 */
import { engineCaps, resolveEngine } from '../agents/engine-registry.js'
import { getConfig } from '../config-manager.js'
import { resolveModelSwitchValue, type SessionEngine, type SessionMode } from '../types.js'
import { mobileWorkspacePlace } from '../workspaces/launch.js'
import { resolveProjectStart } from '../workspaces/project-source.js'
import { ASK_LAUNCH_CWD, rememberedAskModel } from './ask-launch-plan.js'
import { walnutDefaultModel } from './claude-launch-defaults.js'
import { mobileLaunchDefaults } from './mobile-launch.js'
import { QuickStartError } from './quick-start.js'

/** The start being asked about, in the words of POST /api/v1/sessions. */
export interface LaunchModeAsk {
  host?: string
  cwd?: string
  project?: string
  taskId?: string
  model?: string
  /** The draft names Claude Code itself (a model picked over the project's engine). */
  engine?: 'claude'
  walnutAgent?: boolean
  /** From the project's code source, which names the folder. */
  fromProject?: boolean
}

export interface LaunchModeAnswer {
  engine: SessionEngine
  mode: SessionMode
  /** Codex's own preset; two of them share the mode 'default'. */
  preset?: string
  source: 'project' | 'settings' | 'walnut' | 'fallback' | 'engine'
  /** The engine's settings on that host could not be read: the answer is without them. */
  degraded?: true
}

export async function mobileLaunchMode(ask: LaunchModeAsk): Promise<LaunchModeAnswer> {
  const { resolveEngineLaunchMode } = await import('../../providers/engine-launch-mode.js')
  const answer = async (engine: SessionEngine, host?: string, cwd?: string, model?: string): Promise<LaunchModeAnswer> => {
    const own = await resolveEngineLaunchMode(engine, host, cwd, model)
    return {
      engine, mode: own.mode, source: own.source,
      ...(own.preset ? { preset: own.preset } : {}), ...(own.degraded ? { degraded: true } : {}),
    }
  }
  const model = ask.model ? resolveModelSwitchValue(ask.model) ?? undefined : undefined
  if (ask.walnutAgent) return answer('claude', undefined, ASK_LAUNCH_CWD, ask.model ? model : await rememberedAskModel(true))

  const config = await getConfig()
  const source = ask.fromProject ? await resolveProjectStart(ask.project ?? '', ask.host ? { host: ask.host } : {}).catch(() => null) : null
  if (source || ask.host === '__local__') ask = { ...ask, cwd: source?.cwd ?? ask.cwd, host: !source || source.host === '__local__' ? undefined : source.host }
  if (ask.host) {
    const hosts = config.hosts ?? {}
    if (!Object.hasOwn(hosts, ask.host) || hosts[ask.host].enabled === false) throw new QuickStartError(`No host ${ask.host}`, 404)
  }
  const pick = await mobileLaunchDefaults({ ...ask, model, sessionIdOptional: true })
  const engine = pick.unheard ?? resolveEngine(pick.engine)
  if (pick.mode) return { engine, mode: pick.mode as SessionMode, source: 'project' }
  // The start asks that host again, and starts this engine or nothing.
  if (pick.unheard) return { engine, mode: 'default', source: 'engine', degraded: true }
  // A workspace that is not ready refuses the start; its folder's settings are then the ones asked about.
  const place = ask.taskId && ask.cwd ? await mobileWorkspacePlace(ask.taskId, ask.cwd, ask.host).catch(() => null) : null
  const runs = pick.model ?? model
  // The engines whose mode is read from Claude Code's settings (resolveEngineLaunchMode asks the same).
  const claudeModes = engineCaps(engine).modeControl === 'claude-modes'
  const own = await answer(engine, place ? place.host : ask.host, place?.cwd ?? ask.cwd,
    claudeModes && (!runs || runs === 'default') ? walnutDefaultModel(config) : runs)
  // The source's local settings are not in the copy the session runs in: a mode they name is not this start's.
  if (source && claudeModes && own.source === 'settings' && await namesLocalMode(source.host, source.cwd)) return { ...own, degraded: true }
  return own
}

/** Whether the folder's `.claude/settings.local.json` (git-ignored) names a mode; true when it cannot be told. */
async function namesLocalMode(host: string, cwd: string): Promise<boolean> {
  const { DaemonFileReader } = await import('../daemon-file-reader.js')
  try {
    const file = await new DaemonFileReader(host).readFileBytes(`${cwd.replace(/\/+$/, '')}/.claude/settings.local.json`, 1024 * 1024)
    return !!file && file.toString('utf-8').includes('"defaultMode"')
  } catch {
    return true
  }
}
