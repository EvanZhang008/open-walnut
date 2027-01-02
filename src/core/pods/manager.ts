/**
 * The leader's side of task pods (docs/reference/kubernetes-pods.md): open one for a task, wake it
 * when its session is needed, let it sleep when nothing runs, and keep each task's record of its
 * pod in step with the cluster. The cluster is the record of what exists; `task.pod` is what the
 * task's page and a restart read. Deleting one is closing.ts's alone.
 *
 * Nothing here waits in a start or a send: a start that needs its pod waits in the start queue
 * (start.ts), a message waits in its session's queue, and both go on once the pod is linked.
 */
import { notePodReady, notePodWaiting } from '../../providers/host-link-ledger.js'
import { isClaudeLine } from '../../providers/pod-what-runs.js'
import { log } from '../../logging/index.js'
import { isPodTrial } from './pod-wait-metric.js'
import { noteUnsaved } from './unsaved-metric.js'
import { awakeBetween } from '../../lib/sleep-ledger.js'
import { clause, errClause } from '../../utils/format.js'
import { linkIsDown, withLinkWait } from '../transfer/link-wait.js'
import { semaphore } from '../../utils/semaphore.js'
import { PodsError, podNameFor, spentOf, type PodsStatus, type PodView } from '../../pods/protocol.js'
import type { Task } from '../types.js'
import type { PodBackendConfig, PodRepoConfig, PodsOverview, TaskPod } from './types.js'
import { backendLabel, DEFAULT_IDLE_SLEEP_MIN, openingBackends, podBackend, podBackends, podRepo, podsOn } from './config.js'
import { dropLeft, isFinalNetError, leftOf, NoClusterHelpsError, openInAny } from './another-cluster.js'
import { asleepCopy, restOf, stillRests } from './asleep-copy.js'
import { checksHostOf } from './checks.js'
import { ControllerAwayError, podsClient } from './client.js'
import { keepBackends, noteBackendPods } from './kept-backends.js'
import { patience, patienceSignal, type Patience } from './patience.js'
import { isTestPod } from './test-pod-name.js'
import { keepMonths, monthReached, monthTogether, tellMonth } from './spend.js'
import { forgetPolled, polledStatus, statusOf, WAKE_POLL_MS } from './status.js'
import { bringFiles, claudeNotReady, connectPod, describePod, expectPod, learnPod, makeCopy, markPodRow, podRowThere, removePodHost, setPodRowOn, startSetup, unlistPodInPlugins, whatRunsIn, type CopyPlace } from './host.js'

export { removePodHost }

/** A pod the cluster made that is not ready by then failed: its start goes where it would have gone without one. */
export const OPEN_DEADLINE_MS = 15 * 60_000
/** Until the cluster has it. Longer: many asked for together wait for each other here, and that is no fault of the pod. */
export const LINE_DEADLINE_MS = 45 * 60_000
/** With another cluster to go to, a controller nobody reaches is waited for this long, not to the deadline. */
export const AWAY_MS = 3 * 60_000
/** Setting it up once it is linked: its copy, its files, what was kept. Each step has a time of its own; a link that goes under one is waited for within this. */
const SETUP_MS = 45 * 60_000
/** The newest commits onto it, over this machine's own link when need be; then its copy starts from the remote's main. */
const COMMITS_MS = 10 * 60_000
/** The files its task names; what is not there by then is said to its session, which can copy it itself: a video holds no start for long. */
const BRING_MS = 2 * 60_000
/** At least this long for the link of a pod that is up, however late it came, and for Claude Code in it. */
const LINK_MS = 60_000
/** One turn of dialling a pod that is up; then its cluster is asked again whether it still is. */
const LINK_TURN_MS = 15_000
/** A dropped link is waited for this long inside a file copy; longer, and the step begins again. */
const DROP_MS = 2 * 60_000
/** Pods asked of one controller at once: it answers a call after another, and a call that waits too long there is asked again. */
const OPEN_AT_ONCE = 8
/** Pods that ask for an invite at once; the rest wait their turn rather than ask again and again. */
const INVITE_AT_ONCE = 4
const INVITE_RETRY_MS = 5_000
/** A message waits this long for the copy to be put beside an older snapshot. */
const BESIDE_MS = 10 * 60_000
/** The sessions of a pod wait this long for one that cannot be brought back. */
const BRING_BACK_MS = 30 * 60_000
const POLL_MS = 3_000
/** Pods looked at together in the minute's pass: each is a few seconds of asking what runs there. */
const SWEEP_AT_ONCE = 12
/** This machine is up for good, not for a moment of a sleeping laptop: only then is a pod woken with nobody asking. */
const UP_MS = 3 * 60_000
const now = () => new Date().toISOString()
const configNow = async () => (await import('./kept-backends.js')).podsConfig()

const UP_OR_AT_REST: ReadonlySet<TaskPod['state']> = new Set(['awake', 'asleep', 'sleeping', 'closing'])
const DOWN_WORDS: Record<NonNullable<TaskPod['down']>, string> = { silent: 'Its machine stopped answering.', lost: 'Its machine was lost.', other: 'Its pod is not up right now.' }

/** Write a task's pod record; null from `edit` changes nothing. */
export async function editTaskPod(taskId: string, edit: (pod: TaskPod | null) => TaskPod | null | undefined): Promise<TaskPod | null> {
  const { updateTaskRaw } = await import('../task-manager.js')
  let kept: TaskPod | null = null
  await updateTaskRaw(taskId, (cur) => {
    const was = cur.pod ?? null
    const next = edit(was)
    kept = next === undefined ? was : next
    if (next === undefined || JSON.stringify(next) === JSON.stringify(was)) return null
    if (next && was && next.state !== was.state && next.at === was.at) next.at = now()
    if (next?.down && UP_OR_AT_REST.has(next.state)) delete next.down
    if (next?.rest && !stillRests(next.state)) delete next.rest
    return { pod: next }
  }, { emitEvent: true, push: false, source: 'pods' })
  return kept
}

/**
 * Its row on, so that it can be linked. A message may reach it from the first moment of the link, whatever its record
 * says by then: so first its copy is no longer read as its conversation now.
 */
async function rowOn(name: string): Promise<void> {
  const task = await taskOfPod(name)
  if (task?.pod!.rest) await editTaskPod(task.id, (p) => (p?.rest && p.name === name ? { ...p, rest: undefined } : undefined))
  await setPodRowOn(name, true)
}

const say = (taskId: string, patch: Partial<TaskPod>) => editTaskPod(taskId, (p) => (p ? { ...p, ...patch, ...(patch.state && patch.state !== p.state ? { at: now() } : {}) } : undefined))

interface Step { state: TaskPod['state']; message: string; machine?: PodView['machine'] }
/**
 * Where a pod that is not up stands. One that went down by itself keeps the reason through every step until it
 * is up again: each step's own words ("It is starting.") would leave the task with no word of what happened.
 * The cluster's words hold the reason while it says `machine`; after that it is put before them here.
 */
const step = (taskId: string, { machine, ...p }: Step, more: Partial<TaskPod> = {}, still: (cur: TaskPod) => boolean = () => true) => editTaskPod(taskId, (cur) => {
  if (!cur || !still(cur)) return undefined
  const down = machine ?? more.down ?? cur.down
  return { ...cur, ...p, ...more, ...(down ? { down, message: machine ? p.message : `${DOWN_WORDS[down]} ${p.message}` } : {}), ...(p.state !== cur.state ? { at: now() } : {}) }
})

export async function taskOf(taskId: string): Promise<Task | null> {
  const { getTask } = await import('../task-manager.js')
  return getTask(taskId).catch(() => null)
}

export async function tasksWithPods(): Promise<Task[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js')
  return (await taskStoreSnapshot()).filter((t) => t.pod && t.pod.state !== 'closed') as Task[]
}
export async function taskOfPod(name: string): Promise<Task | null> {
  return (await tasksWithPods()).find((t) => t.pod!.name === name) ?? null
}
/** The task whose pod of that name was deleted after what was on it was kept here. */
async function taskOfKeptPod(name: string): Promise<Task | null> {
  const { taskStoreSnapshot } = await import('../task-manager.js')
  return ((await taskStoreSnapshot()).find((t) => t.pod?.name === name && t.pod.state === 'closed' && (t.pod.saved || t.pod.bucket)) as Task | undefined) ?? null
}

// ── Its copy outside the cluster (bucket.ts) ──

/** Make it now, and say on the task when it could not be made. */
export async function savePodCopy(name: string): Promise<void> {
  const task = await taskOfPod(name)
  const b = task && podBackend(await configNow(), task.pod!.backend)
  // One that may be newer than the pod is still to be put beside it.
  if (!task || !b || task.pod!.back || !await isDaemonLinked(name)) return
  await (await import('./checks.js')).refreshPodChecks(name).catch((err: unknown) => log.session.warn('pods: the checks machine keeps the triggers folder it had', { pod: name, error: String(err) }))
  const { saveCopy } = await import('./bucket.js')
  try {
    const next = await saveCopy(b, name, task.pod!.bucket)
    if (next) await say(task.id, { bucket: next })
  } catch (err) {
    await say(task.id, { bucket: { ...(task.pod!.bucket ?? { at: '' }), failed: errClause(err).slice(0, 300) } })
    throw err
  }
}
async function isDaemonLinked(name: string): Promise<boolean> {
  const { isDaemonConnected } = await import('../../providers/daemon-connection.js')
  return isDaemonConnected(name)
}

// ── Room ──

/** Why no new pod of a task, or with `tests` none that runs tests, opens there now; null: one may. */
export function noRoom(s: PodsStatus, tests = false): string | null {
  if (s.awake >= s.limits.maxAwake) return `${s.awake} pods are awake, as many as this Walnut is set to allow`
  if (spentOf(s.month, tests) >= s.limits.monthUsd) return `its pods reached the $${s.limits.monthUsd} a month this Walnut is set to allow`
  return null
}

/** What an hour of a test pod costs there; one that did not answer comes last. */
export function testRate(s: PodsStatus | Error | undefined): number {
  return s && !(s instanceof Error) ? s.rates.testsUsdPerHour ?? s.rates.awakeUsdPerHour : Infinity
}

/** The backend a new pod opens in: the one asked for when it has room, else the first that has. `not`: never these. `why`: none can take it now; `away`: one of them may, it could not be asked. `tests`: for a test pod, which goes where an hour costs least. */
export async function backendWithRoom(want?: string, not?: ReadonlySet<string>, tests = false): Promise<{ backend?: PodBackendConfig; why?: string; away?: true }> {
  const config = await configNow()
  const asked = want ? podBackend(config, want) : undefined
  if (want && (!asked || asked.removed)) return { why: `there is no ${want} backend` }
  const list = openingBackends(config).filter((b) => !not?.has(b.id)).sort((a, z) => Number(z.id === want) - Number(a.id === want))
  if (!list.length) return { why: 'no backend opens pods' }
  // Every cluster is asked, so the sum is whole; one that is away counts with what it last said.
  const all = podBackends(config)
  const read = new Map(await Promise.all(all.map(async (b) => [b.id, await polledStatus(b).catch((err: unknown) => err as Error)] as const)))
  const over = monthReached(monthTogether(config.pods, all.map((b) => b.id)), tests)
  if (over) return { why: over }
  if (tests) list.sort((a, z) => testRate(read.get(a.id)) - testRate(read.get(z.id)))
  let why = ''
  let away = false
  for (const b of list) {
    try {
      const status = read.get(b.id)!
      if (status instanceof Error) throw status
      const no = noRoom(status, tests)
      if (!no) return { backend: b }
      why ||= no
    } catch (err) { away ||= err instanceof ControllerAwayError; why ||= (err as Error).message }
  }
  return { why, ...(away ? { away } : {}) }
}

// ── Opening ──

const driving = new Map<string, Promise<void>>()

export interface OpenAsk { repo: PodRepoConfig; from?: CopyPlace; paths?: string[]; pathsHost?: string }
/** What a pod on its way needs besides its record, kept for a restart on the record's own task by start.ts. */
const asks = new Map<string, OpenAsk>()

/** Open a pod for the task (its record says `wants: 'open'`), once however often asked. */
export function driveOpen(taskId: string, ask?: OpenAsk): Promise<void> {
  if (ask) asks.set(taskId, ask)
  const running = driving.get(taskId)
  if (running) return running
  const job = openInAny(taskId, () => openNow(taskId)).catch(async (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    // Cancelled while it opened: no failed open. Its record, if it still asks for one, has the minute's pass drop it.
    const cur = await taskOf(taskId)
    if (!cur?.pod || cur.pod.wants !== 'open' || await nobodyWaits(cur)) { log.session.info('pods: a pod nobody waits for any more did not open', { taskId, error: message }); return }
    log.session.warn('pods: a pod did not open', { taskId, error: message })
    const failed = await say(taskId, { state: 'failed', message: message.slice(0, 400), wants: undefined })
    // Nothing ever ran in it: it goes at once, so a failed open costs nothing more.
    const b = failed && podBackend(await configNow(), failed.backend)
    if (b && !failed.ready_at) await (await import('./closing.js')).dropUnusedPod(b, failed.name).catch((e: unknown) => log.session.warn('pods: a pod that failed to open could not be dropped', { taskId, error: String(e) }))
    // Opened again and not ready: as it was before, deleted with everything kept here, so the next message tries once more.
    if (failed?.again) {
      await say(taskId, { state: 'closed', again: undefined, message: `A pod could not be opened again: ${message.slice(0, 300)}` })
      await (await import('./sessions-back.js')).notBroughtBack(taskId, failed.name, `Its machine was lost while it worked, and a pod could not be opened again: ${errClause(err)}. A message to it tries once more.`)
    }
  }).finally(() => { driving.delete(taskId); void pokeStartQueue() })
  driving.set(taskId, job)
  return job
}

async function pokeStartQueue(): Promise<void> {
  const { pokeStarts } = await import('../sessions/start-queue.js')
  pokeStarts()
}

async function viewOf(b: PodBackendConfig, name: string): Promise<PodView | undefined> {
  return (await statusOf(b)).pods.find((p) => p.name === name)
}

/** What a pod on its way needs from whoever asked for it: its record's words, and whether it is still wanted. */
export interface Asker {
  /** An invite was made for it. */
  invited?(i: { id: string; until: number }): Promise<unknown>
  /** How long a controller that is not reached is waited for; absent: to the deadline. */
  awayMs?: number
  say(p: { state: 'wanted' | 'opening' | 'waking'; message: string; machine?: PodView['machine'] }): Promise<unknown>
  wanted(): Promise<boolean>
  /** Its machine was lost: its last snapshot, or its copy outside the cluster. Absent: the snapshot. */
  goBackTo?(view: PodView): Promise<'snapshot' | 'copy'>
}

/** Asked until the controller is reached: a link that drops for a moment is no reason to give the pod up. */
async function onceReached<T>(by: Asker, until: Patience, ask: () => Promise<T>): Promise<T> {
  const away = patience(by.awayMs ?? Infinity)
  for (;;) {
    try { return await ask() } catch (err) {
      if (!(err instanceof ControllerAwayError) || until.over() || away.over() || !await by.wanted()) throw err
      await by.say({ state: 'opening', message: 'Waiting for the connection to the cluster.' })
      await new Promise((r) => setTimeout(r, POLL_MS))
    }
  }
}

/** Each cluster has its own turns: one that is away for a while holds up none of another's pods. */
const openTurns = new Map<string, ReturnType<typeof semaphore>>()
function inOpenTurn<T>(backend: string, open: () => Promise<T>): Promise<T> {
  let turn = openTurns.get(backend)
  if (!turn) openTurns.set(backend, turn = semaphore(OPEN_AT_ONCE))
  return turn(open)
}
const inInviteTurn = semaphore(INVITE_AT_ONCE)

/**
 * What the pod joins with. A companion that holds as many open invites as it may, restarts or cannot be
 * reached for a moment is waited out: each pod that joins frees one (2026-12-30: thirty asked together, a
 * companion took eight, and the other twenty-two failed at once).
 */
async function inviteFor(name: string, by: Asker, until: Patience): Promise<{ ticket: string; expiresAt: number }> {
  const { makeInvite } = await import('../net/net-invites.js')
  return inInviteTurn(async () => {
    for (;;) {
      try {
        const i = await makeInvite({ name }, { watch: false })
        await by.invited?.({ id: i.id, until: i.expiresAt })
        return { ticket: i.link ?? inviteTicket(i.command), expiresAt: i.expiresAt }
      } catch (err) {
        if (isFinalNetError(err) || until.over() || !await by.wanted()) throw err
        await by.say({ state: 'wanted', message: `Waiting for its turn to join your machines: ${errClause(err)}.` })
        await new Promise((r) => setTimeout(r, INVITE_RETRY_MS))
      }
    }
  })
}

/** Its state as a pod on its way sees it: undefined when the cluster no longer has it. A cluster that does not answer now says nothing new. */
async function viewNow(b: PodBackendConfig, name: string, was: PodView | undefined, maxAgeMs?: number): Promise<PodView | undefined> {
  return polledStatus(b, maxAgeMs).then((s) => s.pods.find((p) => p.name === name), () => was)
}
/** One its controller put to sleep, or that crashed, while nobody here could say it was still wanted (`leaderGoneMinutes`): up again. */
async function rouse(b: PodBackendConfig, view: PodView, by: Asker, until: Patience): Promise<PodView> {
  if (view.lost || (view.state !== 'asleep' && view.state !== 'crashed')) return view
  log.session.info('pods: a pod on its way is brought up again', { pod: view.name, was: view.state })
  const up = await onceReached(by, until, () => (view.state === 'crashed' ? podsClient(b).recover(view.name) : podsClient(b).wake(view.name)))
  forgetPolled(b.id)
  return up
}

/** A new pod, or one on its way, until Walnut is linked to it: how long is left to get it ready. `line`: how long until the cluster must have it. False: nobody wants it any more. */
export async function bringUp(b: PodBackendConfig, name: string, id: string, line: Patience, by: Asker): Promise<Patience | false> {
  const look = async () => (await polledStatus(b)).pods.find((p) => p.name === name)
  let view = await onceReached(by, line, look)
  // Made before, and it never joined (a restart lost the invite's watch, or the invite ended): made again.
  if (view && view.state !== 'awake' && view.state !== 'closing' && !await podRowThere(name) && Date.now() - Date.parse(view.createdAt ?? now()) > 9 * 60_000) {
    await onceReached(by, line, () => dropFor(b, name, id))
    view = undefined
  }
  // The delete of the one before was asked for, and its answer never came: a new one only once that is gone.
  while (view?.state === 'closing') {
    if (line.over()) throw new Error('The cluster did not finish deleting the pod before this one')
    if (!await by.wanted()) return false
    await by.say({ state: 'wanted', message: 'The cluster is deleting the pod before this one.' })
    await new Promise((r) => setTimeout(r, POLL_MS))
    view = await onceReached(by, line, look)
  }
  expectPod(name, { backend: b.id, task: id })
  await describePod(name)
  if (!view) {
    view = await inOpenTurn(b.id, async () => {
      if (!await by.wanted()) return undefined
      let invite = await inviteFor(name, by, line)
      return onceReached(by, line, async () => {
        // One for the whole wait, and another only when it is about to end.
        if (invite.expiresAt - Date.now() < 2 * 60_000) invite = await inviteFor(name, by, line)
        return podsClient(b).open(name, { taskId: id, invite: invite.ticket })
      })
    })
    if (!view) return false
    // What was polled before is older than this pod.
    forgetPolled(b.id)
    log.session.info('pods: opening', { taskId: id, pod: name, backend: b.id })
  }
  const made = Date.parse(view.createdAt ?? '')
  const until = patience(OPEN_DEADLINE_MS, Number.isFinite(made) ? made : Date.now())
  await by.say({ state: 'opening', message: view.message ?? 'The cluster is making its pod.' })
  for (let missing = 0; ;) {
    if (!await by.wanted()) return false
    const seen = await viewNow(b, name, view)
    // Its list may be a moment behind the open.
    if (!seen && ++missing > 3) throw new Error('Its pod is gone from the cluster')
    if (seen) { missing = 0; view = await rouse(b, seen, by, until) }
    if (view.state === 'failed') throw new Error(view.message ?? 'Its pod could not start')
    if (view.state === 'awake') break
    if (until.over()) throw new Error(`Its pod was not ready in ${Math.round(OPEN_DEADLINE_MS / 60_000)} minutes${view.message ? `: ${view.message}` : ''}`)
    if (view.message) await by.say({ state: 'opening', message: view.message })
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
  await by.say({ state: 'opening', message: 'It joined; Walnut is linking to it.' })
  await waitForRow(name, until)
  await markPodRow(name, { backend: b.id, task: id })
  if (!await linkUp(b, name, patience(Math.max(LINK_MS, until.leftMs())), by)) throw new Error('Its pod runs, but Walnut could not link to it')
  void learnPod(name).catch((err: unknown) => log.session.debug('pods: a pod did not say what it is', { pod: name, error: String(err) }))
  return until
}

type NotUp = 'full' | 'gone' | 'lost' | 'copy'

/**
 * A pod that was up a moment ago, until Walnut is linked to it; 'late': not in time, or nobody wants it any more.
 *
 * That it was up says nothing of now: it may sleep, crash or go before the link is there, and nobody else
 * looks while this runs (the sweep leaves it alone). So its cluster is asked after each turn of dialling
 * (2026-12-31: a pod asleep again was dialled for the whole deadline, and its messages waited). One that
 * is up or on its way, or a cluster that does not say, only means one more turn: a slow link harms no pod.
 */
async function linked(b: PodBackendConfig, name: string, until: Patience, by: Asker, as: 'opening' | 'waking'): Promise<'up' | 'late' | NotUp> {
  for (let turns = 1; ; turns++) {
    await rowOn(name)
    if (await connectPod(name, Math.min(LINK_TURN_MS, Math.max(10_000, until.leftMs())))) return 'up'
    if (until.over() || !await by.wanted()) return 'late'
    if (turns === 1) log.session.info('pods: up, and not linked yet; its cluster is asked again after each try', { pod: name, backend: b.id })
    await by.say({ state: as, message: 'It is up; Walnut is linking to it.' })
    const seen = await polledStatus(b, WAKE_POLL_MS).then((s) => s.pods.find((p) => p.name === name), () => 'unread' as const)
    if (!seen) return 'gone'
    // On its way up counts too: turned off, a link that came during the look would be cut.
    if (seen === 'unread' || (!seen.lost && (seen.state === 'awake' || seen.state === 'waking'))) {
      await new Promise((r) => setTimeout(r, WAKE_POLL_MS))
      continue
    }
    // The look took a while: nobody may ask for it any more.
    if (!await by.wanted()) return 'late'
    log.session.info('pods: no longer up before Walnut was linked to it', { pod: name, backend: b.id, state: seen.state })
    // Off as for any pod that is not up: a message is held and wakes it, not sent to nobody.
    await setPodRowOn(name, false)
    const up = await rise(b, name, until, by, seen)
    if (up !== 'awake') return up
  }
}

/** `linked`, for a pod on its way. False: not in time, or nobody wants it any more. It throws once the cluster has it no more. */
async function linkUp(b: PodBackendConfig, name: string, until: Patience, by: Asker): Promise<boolean> {
  for (;;) {
    const up = await linked(b, name, until, by, 'opening').catch((err: unknown) => {
      // The cluster failed to answer: no word on the pod, and one given up now is deleted with its disk.
      if (err instanceof PodsError && err.status >= 500) return 'away' as const
      throw err
    })
    if (up === 'up') return true
    if (up === 'late') return false
    if (up === 'gone' || up === 'lost') throw new Error('Its pod is gone from the cluster')
    if (until.over() || !await by.wanted()) return false
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
}

/**
 * A step on a linked pod, begun again when the link went under it: the machine slept, the network went,
 * its host's server was replaced. So `step` must be safe to run twice. Any other failure is its answer.
 */
async function overLinks<T>(b: PodBackendConfig, name: string, until: Patience, by: Asker, step: () => Promise<T>): Promise<T> {
  for (;;) {
    try { return await withLinkWait(DROP_MS, step) } catch (err) {
      if (!(linkIsDown(err) || err instanceof ControllerAwayError) || until.over() || !await by.wanted()) throw err
      log.session.info('pods: the link went under a step of an open; it begins again', { pod: name, error: errClause(err) })
      await by.say({ state: 'opening', message: 'Waiting for the connection to its pod.' })
      if (!await linkUp(b, name, until, by)) throw err
      await new Promise((r) => setTimeout(r, POLL_MS))
    }
  }
}

/** One asleep or crashed, until Walnut is linked to it again; 'full' while no place is free, 'gone' when the cluster has none, 'lost' when what it lists of it is of no use, 'copy' when it is to be made again from its copy outside the cluster. */
export async function wakeUp(b: PodBackendConfig, name: string, until: Patience, by: Asker): Promise<'up' | NotUp> {
  const view = await viewOf(b, name)
  if (!view) return 'gone'
  const up = await rise(b, name, until, by, view)
  if (up !== 'awake') return up
  const link = await linked(b, name, until, by, 'waking')
  if (link === 'late') throw new Error('Its pod is awake, but Walnut could not link to it')
  return link
}

/** Up, as its cluster says, brought there when `view` says it is not. */
async function rise(b: PodBackendConfig, name: string, until: Patience, by: Asker, seen: PodView): Promise<'awake' | NotUp> {
  let view: PodView = seen
  if (view.state === 'closing') throw new Error('What was left of it is still being cleared away')
  let recovered = false
  // Asleep it is whole, whatever the times say: its programs go on. Only one that was lost is compared.
  const begin = async (v: PodView): Promise<PodView | 'full' | 'lost' | 'copy'> => {
    if (v.lost) return 'lost'
    if (v.state === 'crashed' && await by.goBackTo?.(v) === 'copy') return 'copy'
    recovered = v.state === 'crashed'
    try {
      const next = recovered ? await podsClient(b).recover(name) : await podsClient(b).wake(name)
      forgetPolled(b.id)
      return next
    } catch (err) {
      if (!(err instanceof PodsError) || err.code !== 'full') throw err
      await by.say({ state: 'wanted', message: `Waiting for a free place: ${errClause(err)}.` })
      return 'full'
    }
  }
  let next = await begin(view)
  if (typeof next === 'string') return next
  view = next
  for (let missing = 0; view.state !== 'awake';) {
    if (view.lost) return 'lost'
    // The machine its newest snapshot was on is gone: the wake is what finds that out.
    if (view.state === 'crashed') {
      if (recovered) throw new Error((view.machine ? undefined : view.message) ?? 'Its pod was lost again as it woke')
      next = await begin(view)
      if (typeof next === 'string') return next
      view = next
      continue
    }
    await by.say({ state: 'waking', message: view.message ?? 'It is starting.', machine: view.machine })
    if (view.state === 'failed') throw new Error(view.message ?? 'Its pod could not start')
    if (until.over()) throw new Error('Its pod did not wake in time')
    await new Promise((r) => setTimeout(r, WAKE_POLL_MS))
    const cur = await viewNow(b, name, view, WAKE_POLL_MS)
    // Its list may be a moment behind the wake.
    if (!cur && ++missing > 3) return 'gone'
    if (cur) { missing = 0; view = cur }
  }
  return 'awake'
}

/** Nothing ran in it yet: a test pod is its own record's, any other one a task's (closing.ts checks that). */
async function dropFor(b: PodBackendConfig, name: string, id: string): Promise<void> {
  if (isTestPod(name)) { const { dropTestPod } = await import('./test-pods.js'); await dropTestPod(b, name, id); return }
  await (await import('./closing.js')).dropUnusedPod(b, name)
}

async function openNow(taskId: string): Promise<void> {
  const task = await taskOf(taskId)
  const pod = task?.pod
  if (!task || !pod || pod.wants !== 'open') return
  const config = await configNow()
  const b = podBackend(config, pod.backend)
  if (!b || b.removed) throw new Error(`The ${pod.backend} pods are no longer set up`)
  const again = pod.again ? (config.pods?.repos ?? []).find((r) => r.name === pod.cwd?.split('/').pop()) : undefined
  const ask = pod.again ? (again ? { repo: again } as OpenAsk : null) : asks.get(taskId) ?? await askOnceReached(task)
  if (!ask) throw new NoClusterHelpsError('Its repository is no longer one that gets a pod')
  // Left there by an earlier open: gone before the new one, which has its name.
  if (pod.tried?.some((t) => t.left && t.backend === b.id)) await dropLeft(b, taskId)
  const t0 = Date.parse(pod.opened_at ?? pod.at)
  const tried = new Set([b.id, ...(pod.tried ?? []).filter((t) => t.why).map((t) => t.backend)])
  const by: Asker = {
    ...(!pod.again && openingBackends(config).some((x) => !tried.has(x.id)) ? { awayMs: AWAY_MS } : {}),
    invited: (i) => editTaskPod(taskId, (p) => (p ? { ...p, invites: [...(p.invites ?? []).filter((x) => x.until > Date.now()), i] } : undefined)),
    say: (p) => step(taskId, p, { opened_at: pod.opened_at ?? new Date(t0).toISOString() }),
    // Cancelled, or its task closed meanwhile; or its start went on elsewhere.
    wanted: async () => {
      const cur = await taskOf(taskId)
      if (!cur?.pod || cur.pod.wants !== 'open') return false
      if (!await nobodyWaits(cur)) return true
      // Not a failed open: its record still asks for one, and the minute's pass drops it then.
      await dropWanted(cur, b).catch((err: unknown) => log.session.info('pods: a pod nobody waits for could not be dropped yet; the next pass tries again', { taskId, pod: pod.name, error: errClause(err) }))
      return false
    },
  }
  const until = await bringUp(b, pod.name, taskId, patience(LINE_DEADLINE_MS, t0), by)
  if (!until) return
  await step(taskId, { state: 'opening', message: `Setting up its copy of ${ask.repo.name}.` })
  const setup = patience(SETUP_MS)
  const commits = patience(COMMITS_MS)
  const ready = patience(Math.max(LINK_MS, until.leftMs()))
  let copied = false
  const relays = patienceSignal(commits, 'it took too long over this machine\'s own link')
  // Both have ended before anything else happens: a copy still under way would go on in the pod another cluster opens under this name.
  const [made, claude] = await Promise.allSettled([
    overLinks(b, pod.name, setup, by, () => makeCopy({ pod: pod.name, taskId, repo: ask.repo, ...(ask.from ? { from: ask.from } : {}), signal: relays.signal, sourceBack: () => !patience(0, t0).over(), setupLater: !!pod.again })).then((c) => { copied = true; return c }),
    waitForClaude(taskId, pod.name, ready, async () => { if (!await linkUp(b, pod.name, ready, by) && !await by.wanted()) throw new Error('Nobody waits for this pod any more') }, async () => { if (copied) await step(taskId, { state: 'opening', message: `Its copy of ${ask.repo.name} is ready; waiting for Claude Code in it.` }) }).catch((err: unknown) => { relays.stop('its pod is not used'); throw err }),
  ]).finally(() => relays.clear())
  if (claude.status === 'rejected') throw claude.reason
  if (made.status === 'rejected') throw made.reason
  const copy = made.value
  let back: TaskPod['back']
  if (pod.again) {
    const { restoreSaved } = await import('./saved.js')
    const { relayFile } = await import('../transfer/daemon-transfer-client.js')
    const kept = patienceSignal(setup, 'what was kept took too long to put back')
    // Kept here when an earlier pod of it was closed, and it worked on since: the copy outside is the newer one.
    const files = savedIsNewest(pod) ? await overLinks(b, pod.name, setup, by, () => restoreSaved(pod.name, copy.cwd, (from, to) => relayFile('__local__', from, pod.name, to, { signal: kept.signal }))).finally(() => kept.clear()) : (kept.clear(), 0)
    // Nothing kept here (its disk was lost, not deleted): the copy outside the cluster.
    if (!files && pod.bucket) {
      const { restoreCopy } = await import('./bucket.js')
      const missing = await overLinks(b, pod.name, setup, by, () => restoreCopy(b, pod.name, copy.cwd, pod.bucket!))
      copy.note = `This pod was made again from the copy of ${pod.bucket.at}: ${pod.back?.snapshot && pod.back.to === 'copy' ? `the one before was lost, and its last snapshot, begun ${pod.back.snapshot}, was older, or no wake from it ended, and cannot be opened now; earlier conversations and code are in the older versions of its copy, kept for days (docs/reference/kubernetes-pods.md, "An earlier copy, taken back")` : 'the one before was lost with its disk'}.${missing ? ` Not in it: ${clause(missing)}.` : ''}`
      back = { ...(pod.back ?? { at: pod.opened_at ?? pod.at }), to: 'copy', ready: { since: pod.bucket.changed_at ?? pod.bucket.at, text: `${copy.note} Programs that ran in it have ended, and files outside your repositories and task directory are gone.${pod.back?.said ? ` Before it went down its cluster said: "${pod.back.said}". If that names a limit of this pod, such as its memory, run less at once than you did.` : ''} A turn cut short by the loss is not in it either: check what was done before you do it again.` } }
    }
    // Lost at work, and what was kept here as an earlier pod of it closed is all there is.
    if (files && pod.back?.working?.length) back = { ...pod.back, ready: { since: pod.saved!.at, text: `This machine was lost, and you are on a new one with what was kept on ${pod.saved!.at}. What you did after that is not here, while what you sent or pushed then did go out: check before you do it again.` } }
    await overLinks(b, pod.name, setup, by, () => startSetup(pod.name, copy.cwd, ask.repo))
    log.session.info('pods: what was kept is back', { taskId, pod: pod.name, files, fromBucket: !files && !!pod.bucket })
  }
  if (ask.from && ask.paths?.length) await step(taskId, { state: 'opening', message: 'Copying the files its task names.' })
  const bring = patienceSignal(patience(BRING_MS), 'it took too long')
  const { brought, missing: notBrought } = ask.from && ask.paths?.length
    ? await overLinks(b, pod.name, setup, by, () => bringFiles({ pod: pod.name, taskId, from: ask.pathsHost ?? (ask.from!.host || '__local__'), paths: ask.paths!, signal: bring.signal })).finally(() => bring.clear())
    : (bring.clear(), { brought: [], missing: [] })
  if (notBrought.length) copy.note = `${copy.note ? `${copy.note} ` : ''}These files the task names could not be copied here: ${notBrought.join(', ')}.`
  // Last: nothing may start in it before all of the above is there. One that was not brought back is the next pass's.
  if (back) {
    await say(taskId, { back })
    await toldBack(b, taskId).then(() => { back = undefined }, (err: unknown) => log.session.warn('pods: a pod made again is up, and a session of it is still to be brought back', { taskId, pod: pod.name, error: String(err) }))
  }
  await say(taskId, {
    state: 'awake', message: undefined, wants: undefined, again: undefined, back, invites: undefined, ready_at: now(), cwd: copy.cwd,
    ...(brought.length ? { brought } : {}), ...(copy.note ? { note: copy.note } : {}),
  })
  asks.delete(taskId)
  notePodReady(pod.name)
  await sendPending(pod.name)
  void unlistPodInPlugins(pod.name).catch(() => false)
  log.session.info('pods: ready', { taskId, pod: pod.name, seconds: Math.round((Date.now() - t0) / 1000), sha: copy.sha })
}

/** What it needs, worked out again after a restart. The machine its code is on may be away just then: that is no answer yet. */
async function askOnceReached(task: Task): Promise<OpenAsk | null> {
  const { askAgain, SourceAwayError } = await import('./start.js')
  const away = patience(AWAY_MS)
  for (;;) {
    try { return await askAgain(task) } catch (err) {
      if (!(err instanceof SourceAwayError)) throw err
      if (away.over()) throw new NoClusterHelpsError(err.message)
      await new Promise((r) => setTimeout(r, POLL_MS))
    }
  }
}

/** Its start was cancelled, or went on elsewhere (Start now): no start in the queue waits for this pod any more. */
export async function nobodyWaits(task: Task): Promise<boolean> {
  if (task.start_queue?.wait_for_pod || task.pod!.again) return false
  // The record is written a moment before its start is queued.
  return Date.now() - Date.parse(task.pod!.opened_at ?? task.pod!.at) > 60_000
}

/** A pod on its way that nobody waits for: gone, and the task keeps no word of it. */
async function dropWanted(task: Task, b: PodBackendConfig): Promise<void> {
  const name = task.pod!.name
  if (await viewOf(b, name)) await (await import('./closing.js')).dropUnusedPod(b, name)
  // One left in another cluster is still to be deleted: a record no page shows keeps it.
  await editTaskPod(task.id, (p) => (p && leftOf(p).tried ? { ...leftOf(p), backend: p.backend, name: p.name, state: 'closed', at: now() } : null))
  asks.delete(task.id)
  log.session.info('pods: nobody waits for this pod any more; it was dropped', { taskId: task.id, pod: name })
}

function inviteTicket(command: string | undefined): string {
  const t = /wn1-[A-Za-z0-9._~-]+/.exec(command ?? '')?.[0]
  if (!t) throw new Error('No invite could be made for its pod')
  return t
}

let rowSync: Promise<unknown> | null = null
async function waitForRow(name: string, until: Patience): Promise<void> {
  const { syncNet } = await import('../net/net-mac.js')
  while (!await podRowThere(name)) {
    if (until.over()) throw new Error('Its pod runs, but it did not join your machines')
    // One pass for every pod that waits: each is told to every machine.
    rowSync ??= syncNet({ fresh: true }).catch(() => null).finally(() => { rowSync = null })
    await rowSync
    if (await podRowThere(name)) return
    await new Promise((r) => setTimeout(r, 2_000))
  }
}

/** `relink`: what to do when the pod is not linked; absent: the link comes back by itself, or it does not. `waiting`: told at each look that found it not ready. */
async function waitForClaude(taskId: string, name: string, until: Patience, relink?: () => Promise<unknown>, waiting?: () => Promise<unknown>): Promise<void> {
  for (;;) {
    const why = await claudeNotReady(name)
    if (!why) return
    if (until.over()) throw new Error(`Claude Code is not ready in its pod: ${why}`)
    log.session.debug('pods: Claude Code is not ready yet', { taskId, pod: name, why })
    await waiting?.()
    if (relink && !await isDaemonLinked(name)) await relink()
    await new Promise((r) => setTimeout(r, 2_000))
  }
}

// ── Waking ──

/**
 * A session of this host is needed: true when its pod is asleep (or on its way), so the caller
 * leaves its messages queued; they go once the pod is linked. The wake starts by itself.
 */
export async function wakeForHost(host: string | undefined, why: string): Promise<boolean> {
  if (!host || !/^pod-/.test(host)) return false
  const held = await wakeOrOpenForHost(host, why)
  // A message waits until the pod is ready: that wait is the pod's, not the delivery's
  // (host-link-ledger.ts notePodWaiting). Not held with nothing under way: it takes messages now,
  // however it got there (found awake, a delete called off), and the wait ends here at the latest.
  // Not held while a wake is under way (its row is on, its link did not come): it still waits.
  if (held) notePodWaiting(host)
  else if (!(await taskOfPod(host))?.pod?.wants) notePodReady(host)
  return held
}

async function wakeOrOpenForHost(host: string, why: string): Promise<boolean> {
  const { getConfig } = await import('../config-manager.js')
  const config = await getConfig()
  const row = config.hosts?.[host]
  if (row && (!row.pod || row.pod.controller)) return false
  const task = await taskOfPod(host)
  if (!task) {
    // Deleted with its disk after its task was done, and somebody writes to it again: a new pod, with its conversation put back.
    const kept = row ? null : await taskOfKeptPod(host)
    if (!kept || !await podsOn(config)) return false
    await editTaskPod(kept.id, (p) => (p ? { backend: p.backend, name: p.name, state: 'wanted', at: now(), wants: 'open', again: true, ...leftOf(p), message: `${p.down ? `${DOWN_WORDS[p.down]} ` : ''}Opening a pod again for this task.`, ...(p.down ? { down: p.down } : {}), ...(p.saved ? { saved: p.saved } : {}), ...(p.bucket ? { bucket: p.bucket } : {}), ...(p.back ? { back: p.back } : {}), ...(p.cwd ? { cwd: p.cwd } : {}) } : undefined))
    log.session.info('pods: opening again', { taskId: kept.id, pod: host, why })
    void driveOpen(kept.id)
    return true
  }
  // On its way for the first time, or again: nothing runs in it before it is ready.
  if (task.pod!.wants === 'open') return true
  if (!row) return false
  // Being deleted: held until that is decided (closing.ts keeps a pod a message waits for).
  if (task.pod!.state === 'closing') return true
  // Linked again, and its sessions are still to be told what is gone: nothing goes to them before that.
  if (row.enabled !== false && !task.pod!.back) return false
  if (!task.pod!.wants) await say(task.id, { wants: 'wake', state: 'wanted', message: 'Waking its pod.' })
  log.session.info('pods: waking', { taskId: task.id, pod: host, why })
  void driveWake(task.id)
  return true
}

export function driveWake(taskId: string): Promise<void> {
  const running = driving.get(taskId)
  if (running) return running
  const job = wakeNow(taskId).catch(async (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err)
    // A wake is tried again by the sweep until it holds: messages wait for it.
    log.session.warn('pods: a pod did not wake; it is tried again', { taskId, error: message })
    // Nobody asks for it any more (closing.ts let it sleep): its record stays as it is.
    await step(taskId, { state: 'wanted', message: message.slice(0, 400) }, {}, (p) => p.wants === 'wake')
  }).finally(() => { driving.delete(taskId) })
    // Lost with a message waiting: made again now, not at the next pass.
    .then(async () => { if ((await taskOf(taskId))?.pod?.wants === 'open') void driveOpen(taskId) })
  driving.set(taskId, job)
  return job
}

/**
 * What its cluster said of a pod that went down, when its machine is not known to be gone: a pod can end by itself,
 * at its memory limit above all. Quoted, never read as the cause: it can be the last failed step of its cluster.
 */
const downSaid = (v: PodView): string | undefined => (v.state === 'crashed' && !v.machine && v.message ? clause(v.message.replace(/\s+/g, ' ').slice(0, 200)) : undefined)

/** What a lost pod goes back to, decided once and written down before anything is done. */
async function goBackTo(b: PodBackendConfig, taskId: string, view: PodView): Promise<'snapshot' | 'copy'> {
  const { capabilities } = await polledStatus(b)
  const pod = (await taskOf(taskId))?.pod
  if (!pod || !capabilities.includes('recover')) return 'snapshot'
  // Chosen already, unless that snapshot has turned out to be of no use.
  if (pod.back && !(view.unusable && pod.back.to === 'snapshot')) return pod.back.to
  const newer = (await import('./bucket.js')).newerOf(view.unusable ? new Date(0).toISOString() : view.savedAt, pod.bucket)
  // Only where it can be opened again: a pod cleared away and not opened helps nobody.
  const copy = newer === 'copy' && capabilities.includes('set-aside')
    && ((await configNow()).pods?.repos ?? []).some((r) => r.name === pod.cwd?.split('/').pop())
    && (await backendWithRoom(b.id)).backend?.id === b.id
  const working = [...new Set([...(pod.back?.working ?? []), ...await (await import('./sessions-back.js')).sessionsAtWork(pod.name)])]
  const said = downSaid(view)
  if (said) log.session.warn('pods: a pod went down', { taskId, pod: pod.name, said })
  await say(taskId, { back: { at: now(), to: copy ? 'copy' : 'snapshot', ...(said ? { said } : {}), ...(working.length ? { working } : {}), ...(view.savedAt ? { snapshot: view.savedAt } : {}), ...(newer !== 'snapshot' && !copy ? { beside: true } : {}) } })
  await (await import('./sessions-back.js')).carriedByPod(working)
  return copy ? 'copy' : 'snapshot'
}

/** Up again after a loss: its copy goes beside its snapshot when that may be newer, and its sessions are told what is gone. */
async function toldBack(b: PodBackendConfig, taskId: string): Promise<void> {
  const pod = (await taskOf(taskId))?.pod
  if (!pod?.back) return
  const ready = pod.back.ready ?? await besideSnapshot(b, taskId, pod, pod.back)
  try {
    await (await import('./sessions-back.js')).bringSessionsBack(pod.name, { ...ready, at: pod.back.at, working: pod.back.working ?? [] })
  } catch (err) {
    const back = (await taskOf(taskId))?.pod?.back
    const failing = back?.failing ?? now()
    if (back && !back.failing) await say(taskId, { back: { ...back, failing } })
    // Every session of the pod waits for this one: not for ever, and never without a word.
    if (Date.now() - Date.parse(failing) < BRING_BACK_MS) throw err
    log.session.error('pods: a session is not brought back after its machine was lost; the others go on', { taskId, pod: pod.name, error: String(err) })
    await say(taskId, { note: `This pod's machine was lost at ${pod.back.at}, and a session of it could not be brought back (${errClause(err)}): what was sent to it just before may be missing.` })
    await (await import('./sessions-back.js')).notBroughtBack(taskId, pod.name, `Its machine was lost while it worked, and it could not be brought back: ${errClause(err)}.`).catch((e: unknown) => log.session.warn('pods: a task could not be handed back', { taskId, error: String(e) }))
  }
  await say(taskId, { back: undefined })
}

/** The copy beside the snapshot it went back to, when that may be newer; what its sessions are to be told. */
async function besideSnapshot(b: PodBackendConfig, taskId: string, pod: TaskPod, back: NonNullable<TaskPod['back']>): Promise<NonNullable<typeof back.ready>> {
  // Told only that its machine was lost, a session ran the same again, and the programs in the snapshot did too: one pod ran
  // out of memory seven times in two hours (2027-01-02).
  let text = `${back.said ? `This pod went down, and its cluster said: "${back.said}". You` : 'This machine was lost, and you'} are back at its last snapshot${back.snapshot ? `, begun ${back.snapshot}` : ''}.${back.said ? ' Every program that ran then runs again. If that names a limit of this pod, such as its memory, it is soon reached again: before anything else see what takes it (`free -m`, `ps`), stop what you started and no longer need by its pid (`walnut-stop-tree <pid>`), and run less at once.' : ''} What you did after that is not here, while what you sent or pushed then did go out: check before you do it again.`
  // Meant for the copy, and up on its snapshot all the same: as one that could not be told.
  if ((back.beside || back.to === 'copy') && pod.bucket) {
    // In the task's directory: there the next copy holds it too, should this pod be lost as well.
    const folder = `${pod.cwd ? `${pod.cwd.replace(/\/[^/]*$/, '')}/` : ''}walnut-copy-${back.at.replace(/[^0-9]/g, '').slice(0, 14)}`
    try {
      await (await import('./bucket.js')).putBeside(b, pod.name, folder, pod.bucket)
      text += ` A copy of your conversations and unlanded work, made ${pod.bucket.at}, may be newer. It is in ${pod.cwd ? '' : '~/'}${folder}: \`talk\` has the conversations, \`work\` has each repository's commits (a bundle), stashes and patches. Compare it with what is here before you go on.`
    } catch (err) {
      // The next pass tries again; its message waits for it, but not for ever.
      const since = back.since ?? now()
      if (!back.since) await say(taskId, { back: { ...back, since } })
      if (Date.now() - Date.parse(since) < BESIDE_MS) throw err
      log.session.warn('pods: the copy could not be put beside the snapshot', { taskId, pod: pod.name, error: String(err) })
      text += ` A copy made ${pod.bucket.at} may be newer, and it could not be brought here: ${errClause(err)}.`
    }
  }
  const ready = { text, ...(back.snapshot ? { since: back.snapshot } : {}) }
  await say(taskId, { back: { ...back, ready }, note: `This pod${back.said ? ` went down at ${back.at} (its cluster said: "${back.said}")` : `'s machine was lost at ${back.at}`}: it is back at its snapshot${back.snapshot ? ` of ${back.snapshot}` : ''}.` })
  return ready
}

async function wakeNow(taskId: string): Promise<void> {
  const task = await taskOf(taskId)
  const pod = task?.pod
  if (!task || !pod || pod.wants !== 'wake') return
  const b = podBackend(await configNow(), pod.backend)
  if (!b) throw new Error(`The ${pod.backend} pods are no longer set up`)
  const up = await wakeUp(b, pod.name, patience(OPEN_DEADLINE_MS), { say: (p) => step(taskId, p), wanted: async () => (await taskOf(taskId))?.pod?.wants === 'wake', goBackTo: (view) => goBackTo(b, taskId, view) })
  if (up === 'gone') await lostPod(taskId, pod.name)
  if (up === 'lost') await lostForGood(b, taskId, pod)
  if (up === 'copy') {
    await step(taskId, { state: 'waking', message: 'It is made again from its copy outside the cluster, the better one of the two. Its last snapshot is being set aside.' })
    const gone = await (await import('./closing.js')).setAsideOlderPod(b, pod.name).catch(async (err: unknown) => {
      // Not tried again and again: it goes back to its snapshot, with the copy beside. Not heard from, it may be under way.
      if (!(err instanceof ControllerAwayError)) await editTaskPod(taskId, (p) => (p?.back ? { ...p, back: { ...p.back, to: 'snapshot', beside: true } } : undefined))
      throw err
    })
    if (!gone) throw new Error('Its older snapshot is still being set aside')
    await lostPod(taskId, pod.name)
  }
  if (up !== 'up') return
  // The model proxy's own service may need a moment after a new start.
  await waitForClaude(taskId, pod.name, patience(90_000)).catch((err: unknown) => log.session.info('pods: woken, and Claude Code did not check out yet', { pod: pod.name, error: String(err) }))
  await toldBack(b, taskId)
  await say(taskId, { state: 'awake', wants: undefined, message: undefined })
  notePodReady(pod.name)
  quiet.set(pod.name, Date.now())
  log.session.info('pods: awake', { taskId, pod: pod.name })
  await sendPending(pod.name)
}

/** The messages that waited for the pod go now. The link's own redelivery may have come before it was ready. */
async function sendPending(name: string): Promise<void> {
  const { getAllSessionsWithPending } = await import('../session-message-queue.js')
  const pending = new Set(await getAllSessionsWithPending())
  if (!pending.size) return
  const { listSessionsWhere } = await import('../session-tracker.js')
  const { bus, EventNames } = await import('../event-bus.js')
  for (const s of await listSessionsWhere((r) => r.host === name && !r.archived && pending.has(r.claudeSessionId))) {
    bus.emit(EventNames.SESSION_SEND, { sessionId: s.claudeSessionId, message: '' }, ['session-runner'], { source: 'delivery-retry' })
  }
}

/** Awake and linked, waking it when it sleeps; false when it did not by the deadline. */
export async function ensureAwake(name: string, why: string, deadlineMs: number): Promise<boolean> {
  const until = patience(deadlineMs)
  while (!until.over()) {
    const task = await taskOfPod(name)
    if (!task) return false
    if (task.pod!.state === 'awake' && !await wakeForHost(name, why)) return connectPod(name, Math.min(30_000, Math.max(1_000, until.leftMs())))
    await wakeForHost(name, why)
    await Promise.race([driving.get(task.id) ?? Promise.resolve(), new Promise((r) => setTimeout(r, 5_000))])
    await new Promise((r) => setTimeout(r, 500))
  }
  return false
}

// ── Sleeping ──

/**
 * When each awake pod was last seen with something running in it (this process's memory). Its quiet
 * counts this machine's awake time: while the leader slept nobody could write to it. */
const quiet = new Map<string, number>()

/**
 * A program that has rested this long in the pod of a done task was left behind by it (a development server
 * nobody stopped): it holds nothing. One in a terminal, or one that computes, still does.
 */
const LEFT_BEHIND_S = 60 * 60
/** Where a sleep ends the programs, only this long after the task was done. A snapshot keeps them, so there it is at once. */
const LEFT_BEHIND_AFTER_MS = 2 * 60 * 60_000
function leftBehind(task: Task | null, live: boolean): boolean {
  if (task?.phase !== 'COMPLETE') return false
  const done = Date.parse(task.completed_at ?? '')
  return live || (Number.isFinite(done) && Date.now() - done >= LEFT_BEHIND_AFTER_MS)
}

/** What keeps a pod awake now, in words; null: nothing. Not knowing keeps it. */
export async function busyReason(name: string, live: boolean): Promise<string | null> {
  const { listSessionsWhere } = await import('../session-tracker.js')
  const mine = await listSessionsWhere((s) => s.host === name && !s.archived)
  const { getAllSessionsWithPending } = await import('../session-message-queue.js')
  const pending = new Set(await getAllSessionsWithPending())
  if (mine.some((s) => pending.has(s.claudeSessionId))) return 'a message waits for its session'
  const { hostWorkOf } = await import('../sessions/host-work.js')
  for (const s of mine) {
    if (!['running', 'idle'].includes(s.process_status)) continue
    const w = await hostWorkOf(s)
    if (!w) return 'its session did not say whether it works'
    // A snapshot keeps programs: only work holds it. A stop would end them: a live process holds it (the idle exit ends it first).
    if (live ? w.working || w.inTurn || (w.outliving?.length ?? 0) > 0 : w.alive) return w.working || w.inTurn ? 'its session is at work' : 'its session is still open'
  }
  const runs = await whatRunsIn(name, leftBehind(await taskOfPod(name), live) ? LEFT_BEHIND_S : undefined)
  if (!runs) return 'it did not say what runs in it'
  const others = live ? runs.filter((r) => !isClaudeLine(r)) : runs
  return others.length ? `still running: ${others[0]}` : null
}

/** What it can be read from while it is down: its copy, when that was packed after `since` and after the last thing any session of it did. */
async function restNow(taskId: string, name: string, since = 0): Promise<TaskPod['rest']> {
  return restOf((await taskOf(taskId))?.pod?.bucket, Math.max(since, await lastActiveOn(name)))
}
/** When a session of the pod last did anything, by this machine's clock; 0: never. */
async function lastActiveOn(name: string): Promise<number> {
  const { listSessionsWhere } = await import('../session-tracker.js')
  return Math.max(0, ...(await listSessionsWhere((s) => s.host === name)).map((s) => Date.parse(s.lastActiveAt ?? '') || 0))
}

/** On their way to sleep now: the minute's pass, which may have read them as awake just before, leaves their row off. */
const dozing = new Set<string>()

/** Put it to sleep now. The caller knows nothing runs in it. */
export async function sleepPodQuiet(name: string): Promise<void> {
  const task = await taskOfPod(name)
  if (!task) return
  const b = podBackend(await configNow(), task.pod!.backend)
  if (!b) return
  const asked = Date.now()
  // Its last turn's copy, before the machine goes. One that fails still lets it sleep: its disk keeps all.
  await savePodCopy(name).catch((err: unknown) => log.session.warn('pods: no copy before its sleep', { pod: name, error: String(err) }))
  const left = task.phase === 'COMPLETE' ? await whatRunsIn(name) ?? [] : []
  // That took a while: a message may have come, and work begun.
  const busy = await busyReason(name, (await polledStatus(b)).capabilities.includes('live-sleep'))
  if (busy) { quiet.set(name, Date.now()); return }
  dozing.add(name)
  try {
    await setPodRowOn(name, false)
    // No message reaches it from here on, and a snapshot takes a minute or so: a page that is open reads the copy.
    // One that came since has it woken again: its record is that wake's.
    const first = await restNow(task.id, name, asked)
    await editTaskPod(task.id, (p) => (p && !p.wants ? { ...p, state: 'sleeping', at: now(), message: undefined, rest: first } : undefined))
    const view = await podsClient(b).sleep(name)
    // Once more: what was under way as its link went is on the sessions' records by now.
    const last = await restNow(task.id, name, asked)
    const state = view.state === 'asleep' ? 'asleep' : 'sleeping'
    await editTaskPod(task.id, (p) => (p ? { ...p, state, ...(p.state === state ? {} : { at: now() }), message: undefined, rest: p.wants ? undefined : last } : undefined))
  } catch (err) {
    await rowOn(name)
    await editTaskPod(task.id, (p) => (p?.state === 'sleeping' && !p.wants ? { ...p, state: 'awake', at: now() } : undefined))
    throw err
  } finally { dozing.delete(name) }
  // Here before anybody opens it.
  void asleepCopy(name, 'talk').catch(() => null)
  quiet.delete(name)
  log.session.info('pods: asleep', { taskId: task.id, pod: name, ...(left.length ? { leftRunning: left.slice(0, 5) } : {}) })
}

export async function sleepPod(name: string): Promise<{ state: string }> {
  const task = await taskOfPod(name)
  if (!task) throw Object.assign(new Error(`No pod ${name}`), { statusCode: 404 })
  if (task.pod!.state === 'asleep' || task.pod!.state === 'sleeping') return { state: task.pod!.state }
  // Where a snapshot keeps its programs, an open session that rests is no reason to stay awake.
  const b = podBackend(await configNow(), task.pod!.backend)
  const live = !!b && (await podsClient(b).status()).capabilities.includes('live-sleep')
  const why = task.pod!.wants ? 'it is on its way' : await busyReason(name, live)
  if (why) throw Object.assign(new Error(`It stays awake: ${clause(why)}.`), { statusCode: 409, code: 'pod_busy' })
  await sleepPodQuiet(name)
  return { state: (await taskOf(task.id))?.pod?.state === 'awake' ? 'awake' : 'sleeping' }
}

export async function wakePod(name: string, why: string): Promise<{ state: string; message?: string }> {
  if (isTestPod(name)) return (await import('./test-pods.js')).wakeTestPod(name)
  const task = await taskOfPod(name)
  if (!task) throw Object.assign(new Error(`No pod ${name}`), { statusCode: 404 })
  await wakeForHost(name, why)
  const p = (await taskOf(task.id))?.pod ?? task.pod!
  return { state: p.state, ...(p.message ? { message: p.message } : {}) }
}

// ── The sweep: once a minute on the leader ──

export async function sweepPods(): Promise<void> {
  const config = await configNow()
  const tasks = await tasksWithPods()
  const { taskStoreSnapshot } = await import('../task-manager.js')
  const leavers = (await taskStoreSnapshot()).filter((t) => leftOf(t.pod).tried).map((t) => ({ id: t.id, at: new Set(leftOf(t.pod).tried!.map((x) => x.backend)) }))
  for (const b of podBackends(config)) {
    const mine = tasks.filter((t) => t.pod!.backend === b.id)
    await markPodRow(b.host, { backend: b.id, controller: true })
    let status: PodsStatus
    const readAt = Date.now()
    // Asked even with no pod of ours: the controller puts pods to sleep when it hears from no one.
    try { status = await statusOf(b) } catch (err) {
      log.session.info('pods: the controller did not answer', { backend: b.id, error: (err as Error).message })
      noteBackendPods(b.id, null)
      continue
    }
    noteBackendPods(b.id, status.pods.length)
    const live = status.capabilities.includes('live-sleep')
    const left = [...mine]
    await Promise.all(Array.from({ length: SWEEP_AT_ONCE }, async () => {
      for (let t = left.shift(); t; t = left.shift()) {
        try { await sweepOne(b, t, status, live, readAt) } catch (err) {
          log.session.warn('pods: a pod was not looked after this pass', { taskId: t.id, pod: t.pod!.name, error: (err as Error).message })
        }
      }
    }))
    await (await import('./test-pods.js')).sweepTestPods(b, status, readAt)
    for (const t of leavers) {
      if (!t.at.has(b.id) || driving.has(t.id)) continue
      await dropLeft(b, t.id).catch((err: unknown) => log.session.warn('pods: a pod left by a failed open is still there; the next pass tries again', { taskId: t.id, backend: b.id, error: String(err) }))
    }
    // Its task was deleted: nobody can use it, so it stops costing a machine. Its disk stays: nothing here deletes one.
    for (const v of status.pods) {
      if (v.state !== 'awake' || isTestPod(v.name) || tasks.some((t) => t.pod!.name === v.name && t.pod!.backend === b.id)) continue
      // Read again: the pass takes a while, and a task may have come to this cluster since.
      const owner = await taskOfPod(v.name)
      if (owner?.pod!.backend === b.id) continue
      log.session.info('pods: a pod with no task goes to sleep', { pod: v.name, taskId: v.taskId, backend: b.id })
      // Of a task whose pod is in another cluster: the host row of that name is that one's.
      if (!owner) await setPodRowOn(v.name, false).catch(() => {})
      await podsClient(b).sleep(v.name).catch(() => null)
    }
  }
  await dropLeftRows(config.hosts ?? {})
  await (await import('./sessions-back.js')).endStranded((id) => driving.has(id)).catch((err: unknown) => log.session.warn('pods: a lost session with no pod on its way could not be handed back', { error: String(err) }))
  await keepBackends(await taskStoreSnapshot()).catch((err: unknown) => log.session.warn('pods: the clusters could not be remembered', { error: String(err) }))
  await tellMonth(monthTogether(config.pods, podBackends(config).map((b) => b.id)))
  await keepMonths().catch((err: unknown) => log.session.warn('pods: the month could not be kept', { error: String(err) }))
}

/**
 * A pod deleted with its disk whose host row stayed (its removal failed, or a restart came between):
 * while the row is there the pod reads as a host still, and what is kept of it is never read (saved.ts).
 */
async function dropLeftRows(hosts: Record<string, { pod?: { task?: string } } | undefined>): Promise<void> {
  const left = Object.entries(hosts).filter(([, row]) => row?.pod?.task)
  if (!left.length) return
  const { taskStoreSnapshot } = await import('../task-manager.js')
  const closed = new Set((await taskStoreSnapshot()).flatMap((t) => (t.pod?.state === 'closed' && !t.pod.wants ? [t.pod.name] : [])))
  for (const [name] of left) {
    if (!closed.has(name)) continue
    await removePodHost(name).then(
      () => log.session.info('pods: the host row of a deleted pod is gone', { pod: name }),
      (err: unknown) => log.session.warn('pods: the host row of a deleted pod could not be removed; tried again next pass', { pod: name, error: errClause(err) }))
  }
}

/** What was kept here as a pod was closed is what it had last: it was not opened again and copied since. */
const savedIsNewest = (pod: TaskPod) => !!pod.saved && !(Date.parse(pod.bucket?.at ?? '') > Date.parse(pod.saved.at))

/** Gone from its cluster with its disk. A message that waits opens it again at once, from the copy outside the cluster when there is one. */
async function lostPod(taskId: string, name: string): Promise<void> {
  const task = await taskOf(taskId)
  const pod = task?.pod
  const copy = pod?.bucket
  // Deleted by this Walnut, whose answer from the cluster never came (closing.ts).
  const kept = pod && savedIsNewest(pod) ? pod.saved : undefined
  // A session at work as it was lost goes on without being asked: nobody else knows that it stopped.
  const { endedWithPod, sessionsAtWork } = await import('./sessions-back.js')
  const working = pod?.back?.working ?? await sessionsAtWork(name)
  // A done task's pod that this Walnut deleted stays gone.
  const goOn = working.length > 0 && !!(copy || kept) && !(kept && task?.phase === 'COMPLETE')
  await endedWithPod(taskId, working, copy || kept ? undefined : 'Its pod was lost while it worked, and nothing of it was kept.')
  await say(taskId, { state: 'closed', wants: undefined, ...(goOn && !pod?.back ? { back: { at: now(), to: 'copy' as const, working } } : {}), message: kept ? 'Its pod is gone from the cluster. Its conversations and files are kept here.' : copy && pod?.back?.to === 'copy' && pod.back.snapshot ? `Its pod was lost, and its copy of ${copy.at} is newer than its last snapshot. A message makes it again from that copy.` : copy ? `Its pod was lost with its disk. A message makes it again from the copy of ${copy.at}.` : 'Its pod is gone from the cluster, and its disk with it.' })
  await removePodHost(name).catch((err: unknown) => log.session.warn('pods: the host of a lost pod could not be removed; the next pass tries again', { pod: name, error: String(err) }))
  if (goOn || ((copy || kept) && await hasPending(name))) await wakeForHost(name, goOn ? 'its session was at work as its pod was lost' : 'a message waits, and its pod was lost')
}

/** Its cluster still lists it and says it is lost. With a copy outside, the remains go and a message makes it again; without one it says so, and nothing is deleted. */
async function lostForGood(b: PodBackendConfig, taskId: string, pod: TaskPod, message?: string): Promise<void> {
  if (pod.bucket) {
    // Said first, and kept in its record: clearing a silent machine's pod takes minutes, and may be begun again.
    if (!pod.back) {
      const { endedWithPod, sessionsAtWork } = await import('./sessions-back.js')
      const working = await sessionsAtWork(pod.name)
      await say(taskId, { state: 'crashed', down: 'lost', message: 'Its machine was lost. What is left of its pod is cleared away, then it is made again from its copy.', ...(working.length ? { back: { at: now(), to: 'copy' as const, working } } : {}) })
      await endedWithPod(taskId, working)
    }
    await (await import('./closing.js')).dropLostPod(b, pod.name)
    await lostPod(taskId, pod.name)
  } else if (pod.state !== 'failed') {
    const { endedWithPod, sessionsAtWork } = await import('./sessions-back.js')
    await endedWithPod(taskId, await sessionsAtWork(pod.name), 'Its pod was lost while it worked, and nothing of it was kept.')
    await say(taskId, { state: 'failed', down: 'lost', wants: undefined, message: message ?? 'Its pod was lost, and nothing of it was kept.' })
  }
}

/** An awake pod whose last turn is in no copy (the save failed, or this Walnut was restarted): made now, at most every 10 minutes. */
const savedTry = new Map<string, number>()
async function catchUpCopy(b: PodBackendConfig, pod: TaskPod): Promise<void> {
  if (Date.now() - (savedTry.get(pod.name) ?? 0) < 10 * 60_000 || !await (await import('./bucket.js')).keepsCopies(b)) return
  const last = await lastActiveOn(pod.name)
  if (!last || (pod.bucket && !pod.bucket.failed && !pod.bucket.behind && Date.parse(pod.bucket.at) >= last)) return
  savedTry.set(pod.name, Date.now())
  void savePodCopy(pod.name).catch((err: unknown) => log.session.warn('pods: a pod\'s copy was not made', { pod: pod.name, error: String(err) }))
}

async function sweepOne(b: PodBackendConfig, was: Task, status: PodsStatus, live: boolean, readAt: number): Promise<void> {
  if (driving.has(was.id)) return
  // The pass takes a while with many pods: one that changed since the cluster was read is the next pass's.
  const task = await taskOf(was.id)
  if (!task?.pod || Date.parse(task.pod.at) > readAt) return
  // It went to another cluster since the pass began: this one's list says nothing of it.
  if (task.pod.backend !== b.id) return
  const pod = task.pod
  // Its delete is under way (closing.ts): read as awake here, it would take a message it is about to lose.
  if (pod.state === 'closing' && (await import('./closing.js')).beingClosed(task.id)) return
  if (pod.wants === 'open') {
    if (await nobodyWaits(task)) await dropWanted(task, b)
    else void driveOpen(task.id)
    return
  }
  const view = status.pods.find((p) => p.name === pod.name)
  if (!view) {
    // A failed open leaves nothing; anything else is news the task must show.
    if (pod.state !== 'failed') await lostPod(task.id, pod.name)
    else await removePodHost(pod.name).catch(() => {})
    return
  }
  noteUnsaved(view, task.id, isPodTrial(task))
  if (view.monthUsd !== undefined && view.monthUsd !== pod.month_usd) await say(task.id, { month_usd: view.monthUsd })
  if (view.lost) { await lostForGood(b, task.id, pod, view.message); return }
  if (pod.wants === 'wake') { void driveWake(task.id); return }
  if (pod.back && view.state === 'awake') { await say(task.id, { wants: 'wake' }); void driveWake(task.id); return }
  // It failed to open and could not be dropped then: nothing ran in it, and it holds a place.
  if (pod.state === 'failed' && !pod.ready_at) { await (await import('./closing.js')).dropUnusedPod(b, pod.name); return }
  if (view.state === 'crashed') { notePodWaiting(pod.name); await step(task.id, { state: 'crashed', message: `${downSaid(view) ? `Its cluster says: "${downSaid(view)}". ` : ''}Walnut brings back its last saved state.` }, { wants: 'wake', down: view.machine ?? pod.down ?? 'other' }); void driveWake(task.id); return }
  if (view.state === 'asleep' || view.state === 'sleeping') {
    await setPodRowOn(pod.name, false)
    if (pod.state !== view.state) await say(task.id, { state: view.state, message: undefined })
    // Put to sleep by its controller, or before copies were read: all it holds may be in its copy all the same. `unseen`: it is not.
    if (view.state === 'asleep' && !view.unseen !== !!(await taskOf(task.id))?.pod?.rest) {
      const rest = view.unseen ? undefined : await restNow(task.id, pod.name)
      await editTaskPod(task.id, (p) => (p?.name === pod.name && p.state === 'asleep' && !p.wants && JSON.stringify(p.rest) !== JSON.stringify(rest) ? { ...p, rest } : undefined))
    }
    // Asleep by the controller's own hand (the leader was away) with a message waiting: woken.
    if (view.state === 'asleep' && await hasPending(pod.name)) await wakeForHost(pod.name, 'a message waits')
    // It worked on while this machine was away: woken once, so its sessions' ends are read and its copy is made.
    else if (view.state === 'asleep' && view.unseen && awakeBetween(Date.now() - UP_MS, Date.now()) >= UP_MS - 5_000) await wakeForHost(pod.name, 'it worked while this machine was away')
    return
  }
  if (view.state === 'waking' || view.state === 'opening') {
    // It was up, and its machine is silent or lost: said, or it would read as at work with nobody there.
    // That time is no idle time: it would be put to sleep the moment it is back.
    if (quiet.has(pod.name)) quiet.set(pod.name, Date.now())
    if (pod.state === 'awake' || pod.state === 'waking') await step(task.id, { state: 'waking', message: view.message ?? 'It is starting.', machine: view.machine }, { down: view.machine ?? pod.down ?? 'other' })
    return
  }
  if (view.state !== 'awake') return
  if (dozing.has(pod.name) || (pod.state === 'awake' && (await taskOf(task.id))?.pod?.state !== 'awake')) return
  // On again as well when a restart came between its row going off and its sleep: unlinked it would never say it is quiet, and stay awake for good.
  await rowOn(pod.name)
  // A turn of its own (a background command that ended) is told to nobody now, and the controller may put it to sleep after it.
  if (pod.bucket && !pod.bucket.behind && !await isDaemonLinked(pod.name)) await editTaskPod(task.id, (p) => (p?.bucket ? { ...p, bucket: { ...p.bucket, behind: true } } : undefined))
  if (pod.state !== 'awake' && pod.state !== 'failed') await say(task.id, { state: 'awake', message: undefined })
  await catchUpCopy(b, pod)
  const why = await busyReason(pod.name, live)
  if (why) { quiet.set(pod.name, Date.now()); return }
  const since = quiet.get(pod.name)
  if (!since) { quiet.set(pod.name, Date.now()); return }
  if (awakeBetween(since, Date.now()) >= (b.idle_sleep_minutes ?? DEFAULT_IDLE_SLEEP_MIN) * 60_000) await sleepPodQuiet(pod.name)
}

async function hasPending(name: string): Promise<boolean> {
  const { getAllSessionsWithPending } = await import('../session-message-queue.js')
  const pending = new Set(await getAllSessionsWithPending())
  if (!pending.size) return false
  const { listSessionsWhere } = await import('../session-tracker.js')
  return (await listSessionsWhere((s) => s.host === name && !s.archived && pending.has(s.claudeSessionId))).length > 0
}

// ── What the pages read ──

export async function podsOverview(): Promise<PodsOverview> {
  const config = await configNow()
  const on = await podsOn(config)
  if (!on) return { on, backends: [], pods: [] }
  const opens = new Set(openingBackends(config).map((b) => b.id))
  const tasks = await tasksWithPods()
  const backends = await Promise.all(podBackends(config).map(async (b) => {
    const head = { id: b.id, label: backendLabel(b), opens: opens.has(b.id), ...(b.removed ? { removed: true as const } : {}) }
    try { return { ...head, status: await statusOf(b) } } catch (err) { return { ...head, error: (err as Error).message } }
  }))
  const seen = new Set<string>()
  const pods: PodsOverview['pods'] = []
  const tests = await (await import('./test-pods.js')).testPods()
  for (const b of backends) for (const v of ('status' in b ? b.status?.pods : undefined) ?? []) {
    seen.add(`${b.id} ${v.name}`)
    const t = tasks.find((x) => x.pod!.name === v.name && x.pod!.backend === b.id)
    // The state and the words of one of the two: the task's were written up to a minute ago, of the state it had then.
    const own = t && (t.pod!.wants || t.pod!.state === v.state) ? t.pod! : undefined
    pods.push({ name: v.name, backend: b.id, state: own?.state ?? v.state, at: v.since, message: own ? own.message ?? v.message : v.message, kept_gb: v.keptGb, month_usd: v.monthUsd,
      ...(isTestPod(v.name) ? { test: { ...(tests.pods.find((p) => p.name === v.name)?.lent ? { to: tests.pods.find((p) => p.name === v.name)!.lent!.to } : {}) } } : {}),
      ...(t ? { task: { id: t.id, title: t.title, phase: t.phase, ...(t.project ? { project: t.project } : {}) }, delete_at: t.pod!.delete_at, kept_reason: t.pod!.kept_reason } : {}) })
  }
  for (const t of tasks) if (!seen.has(`${t.pod!.backend} ${t.pod!.name}`)) {
    pods.push({ name: t.pod!.name, backend: t.pod!.backend, state: t.pod!.state, at: t.pod!.at, message: t.pod!.message, task: { id: t.id, title: t.title, phase: t.phase, ...(t.project ? { project: t.project } : {}) } })
  }
  const checks = checksHostOf(config)
  return { on, backends, pods, ...(checks ? { checks: { host: checks, connected: await isDaemonLinked(checks) } } : {}), month: monthTogether(config.pods, backends.map((b) => b.id)),
    ...(tests.pods.length ? { tests: { pods: tests.pods.length, in_use: tests.in_use, month_usd: tests.month_usd } } : {}) }
}

export { podNameFor, podRepo }
