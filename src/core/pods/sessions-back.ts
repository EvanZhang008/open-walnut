/**
 * The sessions of a pod that went back to an earlier state: its machine was lost, and it is on an older
 * snapshot or on its copy (docs/reference/kubernetes-pods.md, "A machine lost in the middle of a turn").
 * What was delivered to them after that state is known nowhere in the pod, and has left the queue here. So
 * each message a pod's session took is kept here for a day, word for word; those its host has not got are
 * queued again under their own line id (the CLI runs an id once), and a session that was at work goes on.
 */
import path from 'node:path'
import { keepStoreWork } from '../../lib/kept-work.js'
import { log } from '../../logging/index.js'
import type { QueuedMessage } from '../session-queue-store.js'
import type { SessionRecord } from '../types.js'

const KEEP_MS = 24 * 60 * 60_000
const KEEP_ROWS = 200
/** The controller's clock and this one's may differ by a little. */
const MARGIN_MS = 2 * 60_000
/** With no time for the state it is in: an awake pod is saved more often than this. */
const UNKNOWN_MS = 30 * 60_000

/** The word of a loss, by the id of its queue row. */
const NOTICE_ID = 'qm-pod-back-'

type SentRow = Pick<QueuedMessage, 'id' | 'message' | 'enqueuedAt' | 'seq' | 'lineUuid' | 'sentBy' | 'sentAs'> & { at: number }

async function dir(): Promise<string> { return path.join((await import('../../constants.js')).WALNUT_HOME, 'local', 'pod-messages') }
const fileOf = async (sid: string) => path.join(await dir(), `${sid.replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
async function read(sid: string): Promise<readonly SentRow[]> {
  const { readJsonFileKept } = await import('../../utils/json-kept.js')
  return (await readJsonFileKept<{ rows: SentRow[] }>(await fileOf(sid), { rows: [] })).rows
}

/** One write after another per session: a turn's rows leave the queue close together. */
const writing = new Map<string, Promise<void>>()

/** These rows were delivered, and leave the queue. Kept only for a session in a pod. */
export function keepDelivered(sid: string, rows: readonly QueuedMessage[]): void {
  const now = Date.now()
  // Not the word of an earlier loss: the next one is told in full, and each loss would bring one more of them.
  const mine = rows.filter((m) => !m.id.startsWith(NOTICE_ID)).map((m): SentRow => ({ id: m.id, message: m.message, enqueuedAt: m.enqueuedAt, at: now, ...(m.seq === undefined ? {} : { seq: m.seq }), ...(m.lineUuid ? { lineUuid: m.lineUuid } : {}), ...(m.sentBy ? { sentBy: m.sentBy } : {}), ...(m.sentAs ? { sentAs: m.sentAs } : {}) }))
  if (!mine.length) return
  const job = keepStoreWork((writing.get(sid) ?? Promise.resolve()).then(async () => {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    if (!/^pod-/.test((await getSessionByClaudeId(sid))?.host ?? '')) return
    const ids = new Set(mine.map((m) => m.id))
    const kept = (await read(sid)).filter((m) => !ids.has(m.id) && now - m.at < KEEP_MS)
    const { writeJsonFile } = await import('../../utils/fs.js')
    await writeJsonFile(await fileOf(sid), { rows: [...kept, ...mine].slice(-KEEP_ROWS) })
    await dropOld(now)
  }).catch((err: unknown) => log.session.warn('pods: what was sent to a session was not kept', { sessionId: sid, error: String(err) })))
  writing.set(sid, job)
  void job.finally(() => { if (writing.get(sid) === job) writing.delete(sid) })
}

let lookedAt = 0
async function dropOld(now: number): Promise<void> {
  if (now - lookedAt < 60 * 60_000) return
  lookedAt = now
  const fs = await import('node:fs/promises')
  const d = await dir()
  for (const f of await fs.readdir(d).catch(() => [] as string[])) {
    const st = await fs.stat(path.join(d, f)).catch(() => null)
    if (st && now - st.mtimeMs > KEEP_MS) await fs.rm(path.join(d, f), { force: true })
  }
}

/**
 * What was delivered to it after the state its pod is in, oldest first. A host that cannot be asked: sent
 * again, and the CLI skips an id it has. A row with no line id (an engine that has none) goes by its time alone.
 */
async function missingRows(pod: string, sid: string, since: number): Promise<SentRow[]> {
  await writing.get(sid)
  const { lineTakenByHost } = await import('../sessions/resend-already-ran.js')
  const rows = (await read(sid)).filter((m) => m.at > since - (m.lineUuid ? MARGIN_MS : 0))
  const has = new Map<string, boolean>()
  for (const { lineUuid } of rows) {
    if (!lineUuid || has.has(lineUuid)) continue
    has.set(lineUuid, await lineTakenByHost({ sessionId: sid, host: pod, lineUuid, messageIds: rows.filter((r) => r.lineUuid === lineUuid).map((r) => r.id) }) === 'taken')
  }
  return rows.filter((m) => !m.lineUuid || !has.get(m.lineUuid))
}

/**
 * The sessions at work on it as it was lost: some are written down as out of reach by the time that is known,
 * and one whose turn waits for its model endpoint (sessions/endpoint-wait.ts) is at work too. Nothing else
 * brings its pod back: that wait only looks at a machine that is there. Not one that waits for an update of
 * Claude Code (a new pod does not bring it), nor one stopped or closed since (its wait ends at its next look).
 */
export async function sessionsAtWork(pod: string): Promise<string[]> {
  const { listSessionsWhere } = await import('../session-tracker.js')
  const inTurn = (s: SessionRecord) => s.process_status === 'running' || (s.process_status === 'error' && s.status_reason === 'remote_unreachable')
  const waits = (s: SessionRecord) => (s.endpointWait?.state === 'waiting' || s.endpointWait?.state === 'resumed') && s.endpointWait.cause !== 'outdated'
  const out: string[] = []
  for (const s of await listSessionsWhere((r) => r.host === pod && !r.archived && (inTurn(r) || waits(r)))) {
    if (inTurn(s) || !await (await import('../sessions/endpoint-wait.js')).sessionWaitHoldsOff(s)) out.push(s.claudeSessionId)
  }
  return out
}

/**
 * Their processes went with the machine, and none comes back: said before the new pod links, or the recovery
 * after a reconnect would resume a session whose conversation is not there yet. `forGood`: nothing of them was
 * kept, so their task goes back to its owner with these words instead of reading as at work for ever.
 *
 * The same write says who carries them on (`restartLoss`), or the next look at the dead record hands the task to
 * its owner while the pod is on its way back (2026-12-31: half a minute in Needs you, from the 30 s phase check).
 */
export async function endedWithPod(taskId: string, sids: readonly string[], forGood?: string): Promise<void> {
  const { updateSessionRecord } = await import('../session-tracker.js')
  for (const sid of sids) try {
    const loss = await lossOf(sid)
    await updateSessionRecord(sid, { ...(!forGood ? loss && { restartLoss: loss } : loss?.by === 'pod' && { restartLoss: { ...loss, state: 'gave_up', reason: forGood } }), status_changed_by: 'system', last_status_change: new Date().toISOString(), ...(forGood ? { process_status: 'error', status_reason: 'process_exited_no_result', errorMessage: forGood, endpointWait: undefined } : { process_status: 'stopped', status_reason: 'expected_teardown' }) })
    if (forGood) await (await import('../phase.js')).handBackTaskOnSessionEnd(taskId, sid, 'pods:lost')
  } catch (err) { log.session.warn('pods: a session\'s record does not say yet that its pod was lost', { sessionId: sid, error: String(err) }) }
}

/** The loss its pod's recovery carries this session on from: the one it has already, or a new one. None for what a person stopped. */
async function lossOf(sid: string): Promise<SessionRecord['restartLoss']> {
  const s = await (await import('../session-tracker.js')).getSessionByClaudeId(sid)
  if (!s || (await import('../sessions/person-stop.js')).heldByPersonStop(s)) return undefined
  const { podCarriesOn, podLoss } = await import('../sessions/restart-loss.js')
  return s.restartLoss?.state === 'queued' && podCarriesOn(s.restartLoss) ? s.restartLoss : podLoss(s)
}

/** Its pod goes back to its snapshot with these at work in it: said before it links, when their hosts' death reports come. */
export async function carriedByPod(sids: readonly string[]): Promise<void> {
  const { updateSessionRecord } = await import('../session-tracker.js')
  for (const sid of sids) try {
    const loss = await lossOf(sid)
    if (loss) await updateSessionRecord(sid, { restartLoss: loss })
  } catch (err) { log.session.warn('pods: a session\'s record does not say yet that its pod brings it back', { sessionId: sid, error: String(err) }) }
}

/** The pod's recovery is over, and these were not brought back: their tasks go back to their owner, with the reason. */
export async function notBroughtBack(taskId: string, pod: string, why: string): Promise<void> {
  const { listSessionsWhere } = await import('../session-tracker.js')
  await endedWithPod(taskId, (await listSessionsWhere((r) => r.host === pod && !r.archived && carried(r))).map((s) => s.claudeSessionId), why)
}
const carried = (r: SessionRecord) => r.restartLoss?.by === 'pod' && r.restartLoss.state === 'queued'

/** What a loss is written down with comes a moment after it (manager.ts): none is called stranded before that. */
const STRANDED_MS = 2 * 60_000
/**
 * Every minute: a loss written down as its pod's to carry on, with no pod on its way, holds its task for nobody.
 * It goes back to its owner with the reason. `driving`: an open or a wake of this task runs now.
 */
export async function endStranded(driving: (taskId: string) => boolean): Promise<void> {
  const { listSessionsWhere, updateSessionRecord } = await import('../session-tracker.js')
  const held = await listSessionsWhere((r) => !r.archived && carried(r) && Date.now() - Date.parse(r.restartLoss!.at) > STRANDED_MS)
  if (!held.length) return
  const { podCarriesOn } = await import('../sessions/restart-loss.js')
  const { taskStoreSnapshot } = await import('../task-manager.js')
  const tasks = await taskStoreSnapshot()
  for (const s of held) {
    const pod = tasks.find((t) => t.pod?.name === s.host)?.pod
    const coming = pod && (pod.wants || driving(s.taskId) || (pod.back && pod.state !== 'closed' && pod.state !== 'failed'))
    if (coming && podCarriesOn(s.restartLoss)) continue
    // A message started it again meanwhile: nothing is left to carry on.
    if (pod?.state === 'awake' && !pod.back && (s.process_status === 'running' || s.process_status === 'idle')) await updateSessionRecord(s.claudeSessionId, { restartLoss: { ...s.restartLoss!, state: 'resumed' } })
    else await endedWithPod(s.taskId, [s.claudeSessionId], `Its machine was lost while it worked, and ${coming ? 'could not be brought back within a day' : 'its pod was not opened again'}. A message to it tries once more.`)
  }
}

export interface WentBack {
  /** When it was lost: each session is told of a loss once. */
  at: string
  /** What is gone. */
  text: string
  working: readonly string[]
  /** When the state it is in is from. Absent: not known. */
  since?: string
}

/**
 * The pod is linked, in its earlier state. All is queued before a CLI is started again; nothing goes out
 * while the task's record has `back` or the pod is still opening (manager.ts wakeOrOpenForHost). It throws
 * when a session could not be brought back, and may be asked again: a row queued twice is one row, and a line
 * its CLI has is not run twice.
 */
export async function bringSessionsBack(pod: string, o: WentBack): Promise<void> {
  const { listSessionsWhere } = await import('../session-tracker.js')
  const failed: unknown[] = []
  for (const s of await listSessionsWhere((r) => r.host === pod && !r.archived)) await bringBack(pod, o, s).catch((err: unknown) => { failed.push(err) })
  if (failed.length) throw new Error(`A session was not brought back after its machine was lost: ${String(failed[0])}`)
}

async function bringBack(pod: string, o: WentBack, s: SessionRecord): Promise<void> {
  const sid = s.claudeSessionId
  const since = Date.parse(o.since ?? '') || Date.parse(o.at) - UNKNOWN_MS
  // Nothing of it is in the pod: there is no conversation to go on with.
  if (o.since && s.taskId && Date.parse(s.startedAt ?? '') > since) return endedWithPod(s.taskId, [sid], 'Its machine was lost before anything of this conversation was kept.')
  const { updateSessionRecord, updateSessionRecordConditionally } = await import('../session-tracker.js')
  const { enqueueMessage, getQueue, placeAsFirstQueued } = await import('../session-message-queue.js')
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js')
  const { frameForSource } = await import('../sessions/send-frame.js')
  const { heldByPersonStop } = await import('../sessions/person-stop.js')
  const { podLoss } = await import('../sessions/restart-loss.js')
  // What a person stopped stays stopped, and what they wrote before that is not said again for them.
  const stop = heldByPersonStop(s)
  const missing = (await missingRows(pod, sid, since)).filter((m) => !stop || Date.parse(m.enqueuedAt) > Date.parse(stop.at))
  const atWork = missing.length > 0 || (!stop && o.working.includes(sid))
  const body = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut', outcome: 'pod-back', note: atWork ? 'about this machine, which went down while you worked: carry on' : 'about this machine: not a request' }, body: [
    o.text,
    ...(atWork ? ['You were at work when it went down, and how far that got is not certain. First check what is already done, above all what must not be done twice (a push, a message, a deploy); then carry on.'] : []),
    ...(missing.length ? ['What was sent to you after that point follows again, word for word, where this conversation has not got it.'] : []),
  ].join(' ') })
  const waits = (await getQueue(sid)).filter((m) => m.status !== 'parked')
  if (atWork || waits.length) {
    const id = `${NOTICE_ID}${sid}-${Date.parse(o.at)}`
    await enqueueMessage(sid, frameForSource(body, 'pod-back'), { id, onceById: true, sentBy: 'agent', source: 'pod-back' })
    // Restart recovery may have taken the same loss on as the pod linked, or still be judging it: this message is
    // the one that carries it on, and the task is held until its CLI is up.
    if (atWork) await updateSessionRecordConditionally(sid, ({ restartLoss: loss }) => ({
      restartLoss: { ...(loss?.state === 'queued' || loss?.state === 'pending' ? loss : podLoss(s)), by: 'pod', state: 'sent', sentAt: new Date().toISOString(), reason: 'told as its pod came back', told: true },
    }), (now) => now.restartLoss?.cause !== 'start_died')
    // Its CLI took them once, and that is remembered here by the line's id: sent again they would pass for read.
    const { forgetLineState } = await import('../../providers/line-consumption.js')
    for (const m of missing) if (m.lineUuid) forgetLineState(sid, m.lineUuid)
    for (const m of missing) await enqueueMessage(sid, m.message, { id: m.id, source: 'pod-back', ...(m.lineUuid ? { lineUuid: m.lineUuid } : {}), ...(m.sentBy ? { sentBy: m.sentBy } : {}), ...(m.sentAs ? { sentAs: m.sentAs } : {}) })
    // What was written since stays after it: an older request never follows the word that took it back.
    const first = Math.min(Date.now(), ...[...missing, ...waits.filter((m) => m.id !== id)].flatMap((m) => Date.parse(m.enqueuedAt) || []))
    await placeAsFirstQueued(sid, [{ id, enqueuedAt: new Date(first - 1).toISOString() }, ...missing])
  } else await (await import('../sessions/held-notices.js')).holdNotice(sid, `pod-back:${pod}`, body)
  if (atWork) log.session.info('pods: a session goes on after its machine was lost', { sessionId: sid, pod, sentAgain: missing.length })
  // Its CLI, if one is there, is as old as that state (one stopped since may be in the turn it was stopped in),
  // and this side has read further than its stream goes.
  if (atWork || s.process_status === 'idle' || Date.parse(s.last_status_change ?? '') > since) {
    const { restartSession } = await import('../sessions/session-lifecycle.js')
    await restartSession(sid, { byWalnut: true }).catch((err: unknown) => log.session.warn('pods: a session was not started again after its machine was lost; its next message does that', { sessionId: sid, pod, error: String(err) }))
  }
  // Its CLI is up: gone on with. Still queued: stopped by a person while it was away, and nothing of it is brought back.
  await updateSessionRecordConditionally(sid, ({ restartLoss: loss }) => ({
    restartLoss: loss!.state === 'sent' ? { ...loss!, state: 'resumed' } : { ...loss!, state: 'skipped', reason: 'nothing to go on with' },
  }), ({ restartLoss: loss, process_status: up }) => loss?.by === 'pod' && (loss.state === 'queued' || (loss.state === 'sent' && (up === 'running' || up === 'idle'))))
  // No stream file has this name: the next state its host tells is taken as another file's, from its start.
  await updateSessionRecord(sid, { streamEpoch: `rewound:${sid}:${Date.parse(o.at)}`, consumedOffset: 0, followupSaidV: undefined })
}
