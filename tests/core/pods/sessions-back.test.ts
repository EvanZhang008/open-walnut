/** What was delivered to a pod's session is kept, word for word, until its pod is known to have it. */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { storeWork } from '../../../src/lib/kept-work.js'
import { endKeptWork } from '../../helpers/end-kept-work.js'

vi.mock('../../../src/constants.js', () => createMockConstants('sessions-back'))
const w = vi.hoisted(() => ({ record: {} as Record<string, unknown>, taken: [] as string[], asked: 0, looked: 0, away: false, held: 0, restarts: 0, failRestore: 0, handedBack: 0, onRestart: undefined as undefined | (() => void) }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async () => { w.looked++; return { ...w.record } },
  listSessionsWhere: async (k: (s: object) => boolean) => [{ ...w.record }].filter(k),
  updateSessionRecord: async (_s: string, u: object) => { if (w.failRestore-- > 0) throw new Error('no answer'); Object.assign(w.record, u) },
  updateSessionRecordConditionally: async (_s: string, u: (now: object) => object, when: (now: object) => boolean) => {
    if (w.failRestore-- > 0) throw new Error('no answer')
    return when(w.record) ? Object.assign(w.record, u(w.record)) : null
  },
}))
vi.mock('../../../src/core/sessions/held-notices.js', () => ({ holdNotice: async () => { w.held++; return true } }))
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({ restartSession: async () => { w.restarts++; w.onRestart?.() } }))
vi.mock('../../../src/core/phase.js', () => ({ handBackTaskOnSessionEnd: async () => { w.handedBack++; return true } }))
vi.mock('../../../src/core/sessions/resend-already-ran.js', () => ({ lineTakenByHost: async (a: { lineUuid: string }) => { w.asked++; return w.away ? 'unasked' : w.taken.includes(a.lineUuid) ? 'taken' : 'no' } }))

const { WALNUT_HOME } = await import('../../../src/constants.js')
const { bringSessionsBack, carriedByPod, endedWithPod, keepDelivered, notBroughtBack, sessionsAtWork } = await import('../../../src/core/pods/sessions-back.js')
const { enqueueMessage, getQueue, markProcessing, removeProcessed, removeTaken } = await import('../../../src/core/session-message-queue.js')

let n = 0
/** Each test has a session of its own. */
let S = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
/** One that was queued and taken by its CLI, as the queue really does it. */
async function deliver(id: string, how: 'written' | 'taken' = 'written', text = `do ${id}`): Promise<void> {
  await enqueueMessage(S, text, { id, lineUuid: `line-${id}`, sentBy: 'person' })
  if (how === 'taken') await removeTaken(S, [id])
  else { await markProcessing(S); await removeProcessed(S, [id]) }
}
const back = (o: object = {}) => bringSessionsBack('pod-t1', { at: new Date().toISOString(), text: 'It was lost.', working: [S], since: ago(1), ...o })
const queued = async () => (await getQueue(S)).map((m) => m.id.replace(/^(qm-pod-back)-.*/, '$1'))
const NOTICE = 'qm-pod-back'

beforeEach(() => {
  S = `s${++n}`
  Object.assign(w, { record: { claudeSessionId: S, taskId: 't1', host: 'pod-t1', process_status: 'running', startedAt: ago(600), last_status_change: ago(30) }, taken: [], asked: 0, looked: 0, away: false, held: 0, restarts: 0, failRestore: 0, handedBack: 0, onRestart: undefined })
})

describe('a pod that went back to an earlier state', () => {
  it('its session is sent again what it has not got, in order, under the same line, after the word of the loss', async () => {
    await deliver('a'); await deliver('b'); await deliver('c', 'taken'); w.taken = ['line-a']
    await back()
    expect(await queued()).toEqual([NOTICE, 'b', 'c'])
    expect((await getQueue(S)).slice(1)).toMatchObject([{ message: 'do b', lineUuid: 'line-b', sentBy: 'person', status: 'pending' }, { message: 'do c', lineUuid: 'line-c' }])
    expect(w.restarts).toBe(1)
    expect(w.record).toMatchObject({ consumedOffset: 0, streamEpoch: expect.stringContaining('rewound:') })
  })
  it('its wait is measured from now, not from when it was first sent; asked twice, still from the first', async () => {
    const { deliveryLatency } = await import('../../../src/providers/delivery-latency.js')
    keepDelivered(S, [{ id: 'a', sessionId: S, message: 'do a', status: 'processing', enqueuedAt: ago(30), seq: 1 }])
    const at = ago(0)
    await back({ at })
    const rows = await getQueue(S)
    expect(rows.map((m) => m.id)).toEqual([expect.stringContaining(NOTICE), 'a'])
    const wait = (r: object[]) => deliveryLatency(r as never, Date.now() + 2_000, undefined, { slept: () => [] }, () => [])
    expect(wait(rows).wallMs).toBeGreaterThanOrEqual(30 * 60_000)
    expect(wait(rows).deliveryMs).toBeLessThan(10_000)
    await back({ at })
    expect((await getQueue(S)).map((m) => m.heldSpans?.length)).toEqual(rows.map((m) => m.heldSpans?.length))
  })
  it('the word of an earlier loss is not sent again with the next one', async () => {
    await deliver('a')
    for (const min of [3, 2, 1]) {
      await back({ at: ago(min) })
      expect(await queued()).toEqual([NOTICE, 'a'])
      const ids = (await getQueue(S)).map((m) => m.id)
      await markProcessing(S); await removeProcessed(S, ids)
    }
  })
  it('what its CLI once said of that line does not pass for it now', async () => {
    const { awaitLine, noteLineState } = await import('../../../src/providers/line-consumption.js')
    await deliver('a'); noteLineState(S, 'line-a', 'completed')
    await back()
    const [, row] = await getQueue(S)
    expect(row).toMatchObject({ id: 'a' })
    expect(awaitLine(S, 'line-a', [row!], null)).toBeUndefined()
  })
  it('an older request never follows the word written after it', async () => {
    await deliver('deploy'); await enqueueMessage(S, 'do not deploy after all', { id: 'newer' })
    await back()
    expect(await queued()).toEqual([NOTICE, 'deploy', 'newer'])
  })
  it('one from before that state is never asked for or sent', async () => {
    await deliver('a')
    await back({ since: new Date(Date.now() + 10 * 60_000).toISOString() })
    expect(w.asked).toBe(0); expect(await queued()).toEqual([NOTICE])
  })
  it('is sent it also when its host cannot be asked: the same line never runs twice', async () => {
    await deliver('a'); w.away = true
    await back()
    expect(await queued()).toEqual([NOTICE, 'a'])
  })
  it('is sent a message that starts with a path, and one of an engine that names no line', async () => {
    await deliver('a', 'written', '/srv/app.log says it failed: fix it')
    keepDelivered(S, [{ id: 'b', sessionId: S, message: 'do b', status: 'processing', enqueuedAt: new Date().toISOString() }])
    await back()
    expect(await queued()).toEqual([NOTICE, 'a', 'b'])
  })
  it('what a person stopped is not said again for them, and its turn is not gone on with', async () => {
    await deliver('a'); await new Promise((r) => setTimeout(r, 5))
    Object.assign(w.record, { process_status: 'stopped', last_status_change: ago(0), personStop: { id: 'p1', at: new Date().toISOString(), by: 'person', how: 'turn' } })
    await back()
    expect(await queued()).toEqual([]); expect(w.held).toBe(1); expect(w.restarts).toBe(1)
  })
  it('a step that fails is told, and asked again it queues nothing twice', async () => {
    await deliver('a'); w.failRestore = 1; const at = ago(0)
    await expect(back({ at })).rejects.toThrow('not brought back')
    await back({ at })
    expect(await queued()).toEqual([NOTICE, 'a'])
  })
  it('a session begun after that state has nothing to go on with, and its task goes back', async () => {
    w.record.startedAt = ago(0.5)
    await back()
    expect(w.record).toMatchObject({ process_status: 'error' }); expect(w.handedBack).toBe(1); expect(await queued()).toEqual([])
  })
  it('at rest and with nothing missing, only waits to be told', async () => {
    w.record.process_status = 'idle'
    await back({ working: [] })
    expect(await queued()).toEqual([]); expect(w.held).toBe(1)
  })
  it('at work as it was lost: a turn that runs, one out of reach, one that waits for its model endpoint', async () => {
    const wait = (state: string) => ({ process_status: 'error', status_reason: 'snapshot_projection', endpointWait: { state } })
    for (const [row, at] of [
      [{ process_status: 'running' }, true], [{ process_status: 'error', status_reason: 'remote_unreachable' }, true],
      [wait('waiting'), true], [wait('resumed'), true], [wait('gave_up'), false], [{ ...wait('waiting'), endpointWait: { state: 'waiting', cause: 'outdated' } }, false],
      [{ ...wait('waiting'), personStop: { id: 'p', at: ago(0), by: 'person', how: 'turn' } }, false],
      [{ process_status: 'error', status_reason: 'api_error' }, false], [{ process_status: 'idle' }, false], [{ ...wait('waiting'), archived: true }, false],
    ] as const) {
      w.record = { claudeSessionId: S, host: 'pod-t1', ...row }
      expect(await sessionsAtWork('pod-t1'), JSON.stringify(row)).toEqual(at ? [S] : [])
    }
  })
  it('a resume restart recovery queued for the same loss is dropped: one message carries it on', async () => {
    w.record.restartLoss = { state: 'queued', cause: 'host_restart', at: ago(1), lost: ['turn'] }
    await back()
    expect(await queued()).toEqual([NOTICE]); expect(w.record.restartLoss).toMatchObject({ by: 'pod', state: 'resumed', told: true })
  })
  it('the write of its death says its pod brings it back; its resume holds the task until its CLI is up', async () => {
    await endedWithPod('t1', [S])
    expect(w.record).toMatchObject({ process_status: 'stopped', restartLoss: { by: 'pod', state: 'queued', verdict: 'resume' } })
    let out: unknown
    w.onRestart = () => { out = w.record.restartLoss; w.record.process_status = 'running' }
    await back()
    expect(out).toMatchObject({ by: 'pod', state: 'sent', sentAt: expect.any(String) })
    expect(w.record.restartLoss).toMatchObject({ by: 'pod', state: 'resumed' }); expect(w.handedBack).toBe(0)
  })
  it('one a person stopped is no loss to bring back', async () => {
    Object.assign(w.record, { personStop: { id: 'p1', at: ago(0), by: 'person', how: 'turn' } })
    await endedWithPod('t1', [S]); await carriedByPod([S])
    expect(w.record.restartLoss).toBeUndefined()
  })
  it('a recovery that ended without it hands its task back once, with the reason', async () => {
    await carriedByPod([S])
    await notBroughtBack('t1', 'pod-t1', 'The disk was full.')
    expect(w.record).toMatchObject({ process_status: 'error', errorMessage: 'The disk was full.', restartLoss: { state: 'gave_up', reason: 'The disk was full.' } })
    await notBroughtBack('t1', 'pod-t1', 'The disk was full.')
    expect(w.handedBack).toBe(1)
  })
  it('lost for good, its open wait ends with it', async () => {
    w.record.startedAt = ago(0.5); w.record.endpointWait = { state: 'waiting' }
    await back()
    expect(w.record.endpointWait).toBeUndefined()
  })
  it('the keeping of what was delivered runs on after the send, and a test\'s end waits it out', async () => {
    keepDelivered(S, [{ id: 'a', sessionId: S, message: 'do a', status: 'processing', enqueuedAt: ago(1), seq: 1 }])
    expect(storeWork().running.size).toBe(1)
    await endKeptWork()
    expect(fs.existsSync(path.join(WALNUT_HOME, 'local', 'pod-messages', `${S}.json`))).toBe(true)
  })

  it('nothing is kept of a session on another machine', async () => {
    w.record.host = 'devbox'; await deliver('a')
    await vi.waitFor(() => expect(w.looked).toBeGreaterThan(0))
    expect(fs.existsSync(path.join(WALNUT_HOME, 'local', 'pod-messages', `${S}.json`))).toBe(false)
  })
})
