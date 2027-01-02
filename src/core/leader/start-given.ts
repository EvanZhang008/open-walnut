/**
 * A task the primary made, given to one machine to start while the primary is away ('start-given-v1').
 *
 * A host's own server may run a start of a task placed there, but it cannot know that another machine starts
 * the same task in the same minute, nor what the primary did just before it left. The cloud companion leads
 * them all, so its process manager asks here first (`start.give`, providers/start-given-core.ts), with the task's
 * id and nothing else. A yes is given to one machine per task, for as long as the primary has not read it:
 *
 *   - the companion leads that host, and the primary is silent for the whole takeover window;
 *   - the task is the primary's own, placed on that host, and no session, start or kept start of it is known anywhere
 *     (primary-task.ts, start-kept.ts startWay, host-started.ts);
 *   - the primary made or changed nothing of the task after the last beat heard of it: the copy has a door of its own, and
 *     what came by it since is the work of a primary that is there, which takes such a task for its own to start;
 *   - a task kept from outside services (marked local in a synced project, private) is never given;
 *   - the yes is written in this companion's journal first (`start-given`: the task's id and the host's name alone),
 *     in the same step as the last look. The primary reads there which machine to wait for, and takes the
 *     session over by it (offline-merge/given-starts.ts). Not written, not given.
 *
 * Once the primary read this journal, nothing is given for a whole takeover window: a grant is in what the primary
 * read, or came after an absence long enough that it reads again before it starts a task (companion-start-wait.ts).
 * The lead of a host says nothing of that: a primary that reached this companion and not the host left it as it was.
 *
 * The same machine asked again hears yes again (its answer was lost), with no second record. Another machine, this
 * companion's own included (start-here.ts), hears no until the primary took the record.
 */
import { projectOrInbox } from '../inbox-project.js'
import { CLOUD_BOX_HOST_ALIAS } from '../hosts/cloud-box-host.js'
import type { ExperimentalFeatureId } from '../experimental.js'
import type { TaskRow } from '../../replica/write-port.js'
import { companionJournalRecords, appendForMac, macDrains, primaryReadAt } from '../companion-journal.js'
import { log } from '../../logging/index.js'
import { hostStarted } from './host-started.js'
import { STARTS_SESSIONS_EXPERIMENT, startMarked } from './own-started.js'
import { primaryTaskRefusal } from './primary-task.js'
import { madeWhileAway, startWay } from './start-kept.js'
import { isInHand } from './starts-owed.js'
import { startsMade } from './starts-mark.js'

/** The record of a yes, and the word of a primary that takes it: a start given to a host. */
export const START_GIVEN_KIND = 'start-given'
export const GIVES_STARTS_EXPERIMENT = 'hosts_start_while_away' satisfies ExperimentalFeatureId

/** The switch, as the user set it on the primary; it needs the companion's own starts, whose switch also has the primary say what its copy lacks (copy-word.ts). */
export async function givesStarts(): Promise<boolean> {
  const { leaderExperimentOn } = await import('../replica-takeover.js')
  return await leaderExperimentOn(GIVES_STARTS_EXPERIMENT) && await leaderExperimentOn(STARTS_SESSIONS_EXPERIMENT)
}

/** The machine a start of the task was given to, and the primary has not read that yet. */
export function givenTo(taskId: string): string | undefined {
  const host = companionJournalRecords().find((r) => r.kind === START_GIVEN_KIND && r.taskId === taskId)?.host
  return typeof host === 'string' ? host : undefined
}

export type Given = { given: true } | { given: false; why: string; message: string }

const AGAIN = 'Nothing was started and nothing was kept; the same call is safe to send again.'
const no = (why: string, message: string): Given => ({ given: false, why, message })
const elsewhere = (host: string): Given => no('given_to_host', `This task's start was given to ${host} while your Mac is away, so it starts on no other machine. ${AGAIN}`)

/** Gives the start of `taskId` to `host`, or says why not. `host`: the link the question came over, never a name in it. */
export async function giveStart(host: string, taskId: string): Promise<Given> {
  const r = await judge(host, taskId)
  log.leader.info('companion: a start of the Mac\'s own task was asked for by a host', { host, taskId, given: r.given, ...(r.given ? {} : { why: r.why }) })
  return r
}

async function judge(host: string, taskId: string): Promise<Given> {
  if (!(await givesStarts())) return no('task_made_on_mac', 'This task was made on your Mac; its first start needs your Mac.')
  if (host === CLOUD_BOX_HOST_ALIAS || host === '__local__') return no('task_made_on_mac', 'This machine asks for no start of its own here; the start needs your Mac.')
  if (!macDrains(START_GIVEN_KIND)) return no('mac_too_old', 'This task was made on your Mac, which runs an older Walnut that cannot take over a session started on another machine while it is away; its first start needs your Mac.')
  const tasks = await import('../task-manager.js')
  const task = await tasks.getTask(taskId).catch(() => null)
  if (!task || task.id !== taskId) return no('copy_behind', 'The cloud companion holds no copy of this task. Its first start needs your Mac.')
  const { keptFromProviders } = await import('../private-tasks/visibility.js')
  if (keptFromProviders(task, await tasks.getStoreProjects())) return no('task_kept_private', 'This task is kept on your own machines only; its first start needs your Mac.')
  if (await madeWhileAway(taskId)) return no('copy_behind', 'This task was made while your Mac is away and your Mac does not have it yet; its start needs your Mac.')
  const row = task as unknown as TaskRow
  const meta = await tasks.getProjectMetadata(projectOrInbox(task.project))
  if (!(await placedOn(host, row, meta))) return no('task_runs_elsewhere', 'This task runs its sessions on another machine; starting it needs your Mac.')
  const refused = await primaryTaskRefusal(row)
  if (refused && !refused.answered) {
    const e = refused.body.error as { why?: string; message?: string } | undefined
    return no(e?.why ?? 'start_not_given', e?.message ?? `The cloud companion did not give this start. ${AGAIN}`)
  }
  const leader = await (await import('./backup-leader.js')).getBackupLeader()
  const session = (await (await import('../companion-sessions.js')).companionTaskSessionRows(taskId)).length > 0
  const [ownMade] = await Promise.all([startsMade(), hostStarted().now()])
  const { at, owed, kept } = await startWay(taskId)
  // As it is now: a copy may have come while the machines were asked.
  const newest = await tasks.getTask(taskId).catch(() => null)
  if (await changedSince(newest as unknown as TaskRow | null, leader?.lastBeatAt() ?? null)) return no('copy_behind', 'Your Mac made or changed this task after the cloud companion last heard from it, so it may be starting it. Its first start needs your Mac.')

  // From here to the record is one step: no other start of the task, and no read of the primary, comes between.
  const s = leader?.status(), led = s?.leading.find((l) => l.host === host), now = Date.now()
  if (!s || !led || !leader!.leadFor(host)) return no('start_not_given', `The cloud companion does not lead that machine now. ${AGAIN}`)
  if (now - s.primaryLastSeenAt < s.takeoverMs || (s.restartingUntil !== null && s.restartingUntil > now)) return no('start_not_given', `Your Mac was heard a moment ago; start the task through it. ${AGAIN}`)
  if (now - primaryReadAt() < s.takeoverMs) return no('start_not_given', `Your Mac read what was done here while it was away, so its own tasks start through it until it is away again. ${AGAIN}`)
  if (session || at.state === 'session' || hostStarted().seen(taskId)) return hasSession()
  const given = givenTo(taskId)
  if (given !== undefined) return given === host ? { given: true } : elsewhere(given)
  // Its own machine out of reach: a start made there may run, unless this companion never made one.
  if (at.state !== 'none' && !(at.state === 'unreached' && !ownMade)) return onItsWay()
  if (owed || kept || startMarked(taskId) || isInHand(taskId)) return onItsWay()
  const r = appendForMac({ kind: 'start-given', taskId, host }, { limit: true })
  if (r?.ok) return { given: true }
  log.leader.error('companion: a start was not given, it could not be written down', { host, taskId, ...(r && !r.ok ? { code: r.code, error: r.message } : {}) })
  return no('start_not_given', `The cloud companion could not write the start down. ${AGAIN}`)
}

const hasSession = (): Given => no('task_has_session', 'This task has a session already; going on with it needs your Mac.')
const onItsWay = (): Given => no('start_on_its_way', `A start of this task may be on its way on another machine already. ${AGAIN}`)

/** A change as a beat was on its way may be missing in what that beat said of the copy (replication/copy-behind.ts). */
const BEAT_ON_ITS_WAY_MS = 5_000

/** The primary made or changed the task after the beat heard at `beatAt`, on this box's clock; not known: yes. What was written to it here is no change of the primary's. */
async function changedSince(task: TaskRow | null, beatAt: number | null): Promise<boolean> {
  if (!task || beatAt === null) return true
  const [{ taskCopyAheadMs, taskReplicaHoldsRow }, { leaderChangedAt }] = await Promise.all([import('../replication/task-replica-store.js'), import('../companion-bases.js')])
  const changed = await taskReplicaHoldsRow(task.id) ? task.updated_at : leaderChangedAt(task.id)
  const latest = Math.max(Date.parse(String(task.created_at)), Date.parse(String(changed))) + await taskCopyAheadMs()
  return !(latest < beatAt - BEAT_ON_ITS_WAY_MS)
}

/** Where the primary placed the task: the machine its folder is on, else its project's. */
async function placedOn(host: string, task: TaskRow, meta: { default_host?: unknown } | null): Promise<boolean> {
  const own = (task.cwd_place as { host?: unknown } | null | undefined)?.host
  const name = typeof own === 'string' && own.trim() ? own.trim() : typeof meta?.default_host === 'string' ? meta.default_host.trim() : ''
  const { bridgeAliasOf } = await import('./backup-gateway.js')
  return bridgeAliasOf(name) === host
}
