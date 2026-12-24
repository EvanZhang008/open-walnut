/**
 * What the leader sends a host with a start it hands it (host-judged-runner.ts startOnJudgingHost):
 * the start's data as the runner gives it, and the bundle of the leader's data the host assembles the
 * start from (host-api.ts StartBundle).
 */
import { log } from '../logging/index.js'
import { sessionPort } from '../core/sessions/session-port.js'
import { isAcpEngine } from '../core/agents/engine-registry.js'
import type { StartBundle } from '../core/session-channel/host-api.js'

export interface StartData {
  taskId: string
  message: string
  host?: string
  cwd?: string
  mode?: string
  engine?: import('../core/types.js').SessionEngine
  profile?: import('../core/types.js').SessionProfile
  appendSystemPromptExact?: string | null
  /** The engine split's default subagent model this start sets (claude-session-settings.ts subagentModelEnv). */
  subagentModel?: string
  largePromptFile?: { localPath: string; originalLength: number }
  /** The session's id when the start names one. */
  preassignedSessionId?: string
}

/**
 * The leader's data a host needs to assemble this start (host-api.ts StartBundle): the task, its
 * project's metadata, the session context the leader builds, the place, the profile, the names of its
 * Walnut tool lists, and what the leader's start check read of a copied session's scope (`read`). A
 * part that fails is left out;
 * the host then answers it from its own copies.
 */
export async function startBundle(data: StartData, read: { sourceScope?: 'shared' } = {}): Promise<StartBundle> {
  const bundle: StartBundle = {
    hintsApplied: true,
    ...(read.sourceScope === 'shared' ? { sourceScope: 'shared' as const } : {}),
    ...(data.cwd ? { place: { cwd: data.cwd, ...(data.host ? { host: data.host } : {}) } } : {}),
    ...(data.profile ? { profile: data.profile } : {}),
  }
  if (data.taskId) {
    try {
      const { getTask, getProjectMetadata } = await sessionPort().tasks.loadTaskManager()
      const task = await getTask(data.taskId)
      if (task) {
        bundle.task = task
        if (task.project) bundle.projectMetadata = (await getProjectMetadata(task.project)) as Record<string, unknown> | null
      }
    } catch (err) {
      log.session.warn('host start: the task was left out of the start bundle', { taskId: data.taskId, error: err instanceof Error ? err.message : String(err) })
    }
  }
  const native = !isAcpEngine(data.engine)
  if (native && data.taskId) {
    try {
      const { toolListingNamesForSpawn } = await sessionPort().launch.loadToolListingKey()
      const names = await toolListingNamesForSpawn({ sid: data.preassignedSessionId ?? null, taskId: data.taskId, profile: data.profile, host: data.host })
      if (names.length) bundle.toolLists = names
    } catch (err) {
      log.session.warn('host start: the tool list names were left out of the start bundle', { taskId: data.taskId, error: err instanceof Error ? err.message : String(err) })
    }
  }
  if (native && !data.profile?.slim && data.appendSystemPromptExact === undefined) {
    try {
      const { buildSessionContext } = await sessionPort().launch.loadSessionContext()
      const ctx = await buildSessionContext(data.taskId ?? '', data.cwd, data.host, { subagentModel: data.subagentModel })
      if (ctx.systemPrompt) bundle.sessionContext = { systemPrompt: ctx.systemPrompt }
    } catch (err) {
      log.session.warn('host start: the session context was left out of the start bundle', { taskId: data.taskId, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return bundle
}
