/**
 * A new coding task's first start in a pod of its own (docs/reference/kubernetes-pods.md): whether
 * it gets one, and where its start stands. Asked once per start by task-start.ts, before a default
 * workspace or placement by load (a pod is the task's own copy and has room by itself).
 *
 * The start waits in the start queue (`wait_for_pod`) while the pod opens, so a restart, Cancel and
 * Start now work as for any queued start. Its replay comes back here: ready, it runs in the pod;
 * not yet, it stays queued; failed, or no room for one, it starts where it would have without pods.
 */
import { log } from '../../logging/index.js'
import type { SessionEngine, Task } from '../types.js'
import type { SessionStartParams } from '../sessions/task-start.js'
import { podNameFor } from '../../pods/protocol.js'
import { checksHostOf } from './checks.js'
import { backendLabel, openingBackends, podBackend, podRepo, podsOn } from './config.js'
import { leftOf } from './another-cluster.js'
import { backendWithRoom, driveOpen, editTaskPod, type OpenAsk } from './manager.js'
import { SETUP_DIR, SETUP_WAIT } from './scripts.js'
import type { PodRepoConfig } from './types.js'

/** `host: 'pod:<backend>'` in a start asks for a pod by name; `pod:` alone, for any. */
export const POD_HOST = /^pod:([a-z0-9][a-z0-9-]{0,39})?$/

export type PodStart =
  /** Run it here, in its pod. */
  | { how: 'place'; host: string; cwd: string }
  /** Its pod is on its way: queue it. */
  | { how: 'wait'; host: string; reason: string }
  /** No pod; `params` is the start without the pod it named, `lead` why, when it asked for one. */
  | { how: 'none'; lead?: string }

/** The replay of a start whose pod is still on its way: the queue keeps its entry. */
export class PodNotReadyError extends Error {
  constructor(readonly podName: string) { super(`Its pod ${podName} is not ready yet`); this.name = 'PodNotReadyError' }
}

/** The machine with its code did not answer: whether it gets a pod is not known. */
export class SourceAwayError extends Error {}

/** Where the start would run without a pod, and the repository that folder is a checkout of. */
async function askFor(task: Task, params: SessionStartParams): Promise<{ ask: OpenAsk; cwd: string; host: string } | null> {
  const { getConfig } = await import('../config-manager.js')
  const config = await getConfig()
  const { resolveTaskLaunchReadOnly } = await import('../sessions/task-launch-plan.js')
  const named = params.host !== undefined && POD_HOST.test(params.host)
  let place: { cwd: string; host?: string } | null = params.podFrom ?? await resolveTaskLaunchReadOnly(task, { ...params, ...(named ? { host: undefined } : {}) }).catch(() => null)
  // A lead with no checkout works in its own task directory, and its workers inherit that folder: what
  // they work on is then the project's repository.
  const { isFallbackFolder } = await import('../sessions/task-dir-place.js')
  const own = place
  if (place && !params.podFrom && params.cwd === undefined && await isFallbackFolder(place.cwd, place.host) && !podRepo(config, await originOf(place.host || '__local__', place.cwd) ?? '')) {
    const { getProjectMetadata } = await import('../task-manager.js')
    const meta = await getProjectMetadata(task.project || '').catch(() => null)
    const { defaultCwdOnHost } = await import('../sessions/launch-place.js')
    const cwd = defaultCwdOnHost(meta, meta?.default_host)
    if (cwd) place = { cwd, host: meta?.default_host }
  }
  if (!place?.cwd) return null
  const { cwd } = place
  const host = place.host || '__local__'
  const url = await originOf(host, cwd)
  if (url === null) throw new SourceAwayError(`${host}, which has its code, did not answer`)
  const repo = podRepo(config, url)
  if (!repo) return null
  const { namedPaths, isUnder } = await import('../hosts/named-paths.js')
  const text = [task.title, task.description ?? '', params.message ?? ''].join('\n')
  const paths = namedPaths(text, (p) => !isUnder(p, cwd), { cwd: own?.cwd ?? cwd })
  return { ask: { repo, from: { host, cwd }, paths, pathsHost: own?.host || (own ? '__local__' : host) }, cwd, host }
}

const origins = new Map<string, { at: number; url: string }>()
/** '' when it has none; null when its machine did not say. */
async function originOf(host: string, cwd: string): Promise<string | null> {
  const key = `${host}\0${cwd}`
  const hit = origins.get(key)
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.url
  const { runScriptOnHost } = await import('../hosts/host-script.js')
  const run = runScriptOnHost(host, { script: 'git -C "$1" config --get remote.origin.url || true', args: [cwd], timeoutMs: 8_000, maxOutputBytes: 4_096 })
  const late = new Promise<null>((r) => { const t = setTimeout(() => r(null), 12_000); t.unref?.() })
  const r = await Promise.race([run.catch(() => null), late])
  if (!r) return null
  const url = r.stdout.trim()
  origins.set(key, { at: Date.now(), url })
  if (origins.size > 200) origins.delete(origins.keys().next().value!)
  return url
}

/** The ask of a pod already on its way, made again after a restart. SourceAwayError: ask again later. */
export async function askAgain(task: Task): Promise<OpenAsk | null> {
  const p = task.start_queue?.params
  return (await askFor(task, { taskIdPrefix: task.id, source: 'start-queue', ...(p?.message !== undefined ? { message: p.message } : {}), ...(p?.host ? { host: p.host } : {}) } as SessionStartParams))?.ask ?? null
}

/** Why this start never gets a pod by default; null: it may. */
async function notForAPod(task: Task, params: SessionStartParams, engine: SessionEngine | undefined): Promise<string | null> {
  const { notACodeTaskStart } = await import('../workspaces/default-isolation.js')
  const no = notACodeTaskStart(task, params)
  if (no) return no
  if (params.host !== undefined) return 'the start names its host'
  if (params.cwd !== undefined) return 'the start names its folder'
  if (params.byPerson && params.queuedAt) return 'the person asked it to start now'
  const { resolveEngine } = await import('../agents/engine-registry.js')
  if (resolveEngine(engine) !== 'claude') return 'pods have Claude Code only'
  const { macToolsNeed } = await import('../hosts/mac-tools-place.js')
  if (macToolsNeed(task.cwd, task.tags ?? [])) return 'it needs a Mac\'s tools'
  return null
}

async function here(): Promise<boolean> {
  const [{ isFollower }, { IS_EPHEMERAL }] = await Promise.all([import('../server-role.js'), import('../../constants.js')])
  return !isFollower() && (!IS_EPHEMERAL || process.env.WALNUT_PODS === '1')
}

export async function podStart(task: Task, params: SessionStartParams, engine: SessionEngine | undefined): Promise<PodStart> {
  const asked = params.host !== undefined ? POD_HOST.exec(params.host) : null
  // Moved to a host before it started (transfer/move-unstarted.ts): its files are there, so it is named as by a start.
  if (task.start_host && !asked) return { how: 'none' }
  const config = await (await import('./kept-backends.js')).podsConfig()
  const on = await podsOn(config) && await here()
  const pod = task.pod
  // Its pod is ready and it never ran: this start is the one it was opened for.
  if (pod && on && pod.state !== 'closed' && pod.state !== 'failed') {
    const ran = !!(task.session_id || task.exec_session_id || task.session_ids?.length)
    if (ran || (params.host !== undefined && !asked) || params.cwd !== undefined || (params.byPerson && params.queuedAt)) return { how: 'none' }
    if (pod.ready_at && pod.cwd) return { how: 'place', host: pod.name, cwd: pod.cwd }
    void driveOpen(task.id)
    if (params.queuedAt) throw new PodNotReadyError(pod.name)
    return { how: 'wait', host: pod.name, reason: 'its pod is opening' }
  }
  if (pod?.state === 'failed' && params.queuedAt) return { how: 'none', lead: `Walnut could not open a pod for this task (${pod.message?.trim().replace(/[.!?\s]+$/, '') || 'no reason given'}), so it runs here.` }
  if (!asked) {
    if (!on || !openingBackends(config).length || !(config.pods?.repos?.length)) return { how: 'none' }
    const no = await notForAPod(task, params, engine)
    if (no) return { how: 'none' }
  } else if (!on) return { how: 'none', lead: 'Pods are off, so this task runs here.' }
  const found = await askFor(task, params).catch((err: unknown) => { if (err instanceof SourceAwayError) return null; throw err })
  if (!found) return { how: 'none', ...(asked ? { lead: 'This task\'s folder is not a repository that gets a pod, so it runs here.' } : {}) }
  const room = await backendWithRoom(asked?.[1])
  if (!room.backend) {
    log.session.info('pods: no room for a new pod; the start goes on as before', { taskId: task.id, why: room.why })
    return { how: 'none', ...(asked ? { lead: `No pod could open for this task (${room.why}), so it runs here.` } : {}) }
  }
  const name = podNameFor(task.id)
  await editTaskPod(task.id, (p) => ({ ...leftOf(p), backend: room.backend!.id, name, state: 'wanted', at: new Date().toISOString(), wants: 'open', message: 'Asking the cluster for a pod.' }))
  void driveOpen(task.id, found.ask)
  return { how: 'wait', host: name, reason: 'its pod is opening' }
}

/** Where its working copy is, and what was made ready in it. In the prompt, never in the message: that one is the person's words. */
function placeWords(id: string, p: NonNullable<Task['pod']>, setup: boolean): string {
  if (!p.cwd) return ''
  const lines = [`Your working copy is ${p.cwd} (branch walnut/${id}; its own commits are \`git config walnut.base\`..HEAD); work there.`]
  if (setup) lines.push(`Its packages may still be installing: before the first build, test or run there, do \`${SETUP_WAIT}\`, then read ${SETUP_DIR}/ended (its exit code; none: cut off, install them yourself) and log beside it.`)
  if (p.note) lines.push(p.note)
  if (p.brought?.length) lines.push(`Files this task names were copied here: ${p.brought.map((f) => `${f.from} is ${f.to}`).join('; ')}.`)
  return `${lines.join(' ')} `
}

/** Told in every prompt of a session in a pod: what kind of machine it is on. */
export async function podPromptLines(task: Pick<Task, 'id' | 'pod'>, host: string | undefined): Promise<string> {
  if (!task.pod || task.pod.name !== host) return ''
  const { getConfig } = await import('../config-manager.js')
  const config = await getConfig()
  const name = task.pod.cwd?.split('/').pop()
  const repo: PodRepoConfig | undefined = (config.pods?.repos ?? []).find((r) => r.name === name)
  return `This machine is a pod of this task's own in a Kubernetes cluster: install anything (sudo needs no password); there is no Docker, no Mac, and no cloud or cluster credentials. `
    + `It sleeps when nothing has run for a while and wakes on the next message: your home stays; /tmp, running programs and what was installed outside your home (apt, /etc) do not. If the machine itself is lost, only this conversation, your repositories and your task directory are sure to come back. `
    + (checksHostOf(config) ? `A trigger's check runs on another small machine, which does not sleep and has only your $WALNUT_TASK_DIR/triggers folder. ` : `A trigger's check runs here and stops while this machine sleeps: never wait on one alone, a wait_until wakes you. `)
    + placeWords(task.id, task.pod, !!repo?.setup)
    + `Other machines' files are reached with host_exec and host_copy. ${repo?.instructions?.trim() ?? ''}\n\n`
}

/** Can a new task with this project and folder run in a pod, and is that where it goes unasked? */
export async function podChoiceFor(input: { project?: string; cwd?: string; host?: string }): Promise<{ backend: string; label: string; byDefault: boolean; full?: string } | null> {
  const { getConfig } = await import('../config-manager.js')
  const config = await getConfig()
  if (!await podsOn(config) || !await here()) return null
  const first = openingBackends(config)[0]
  if (!first) return null
  let { cwd, host } = input
  if (!cwd && input.project) {
    const { getProjectMetadata } = await import('../task-manager.js')
    const meta = await getProjectMetadata(input.project).catch(() => null)
    host ??= meta?.default_host
    // The project's folder only where it is: another machine picked with no folder has none of its own yet.
    cwd = (await import('../sessions/launch-place.js')).defaultCwdOnHost(meta, host)
  }
  if (!cwd || !podRepo(config, await originOf(host || '__local__', cwd) ?? '')) return null
  const room = await backendWithRoom()
  const b = room.backend ?? first
  return { backend: b.id, label: backendLabel(podBackend(config, b.id) ?? b), byDefault: true, ...(room.backend ? {} : { full: room.why }) }
}
