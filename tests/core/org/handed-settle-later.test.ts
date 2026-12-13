/**
 * A request settled after the node's summary, with no thread written since, still reaches the overdue
 * pass (src/core/org/thread-handed-settle.ts settleHandedHolds, src/core/org/thread-recheck.ts):
 * an answered thread, a hand-off row that recorded its request, the node's summary while the handed
 * task still works, the task's reply later, and no write to any thread. The settle read is
 * remembered by the threads' version AND the request records' stamp, so the later settle is read;
 * the pass settles before it reads the threads, so the reminder never waits for the card to be
 * opened. With nothing changed, no record is read again. Real store on a temp dir; only the send
 * into the node's session is captured. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-handed-settle-later'))

const sent = vi.hoisted(() => [] as { sessionId: string; message: string }[])
const reads = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/session-message-queue.js')>()),
  sendMessageToSession: async (sessionId: string, message: string) => { sent.push({ sessionId, message }) },
}))
vi.mock('../../../src/core/session-requests.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/session-requests.js')>()
  return { ...real, listAllSessionRequests: async () => { reads.n++; return real.listAllSessionRequests() } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import * as store from '../../../src/core/org/threads-store.js'
import { updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { createSessionRequest, sessionRequestsStamp, settleReplied } from '../../../src/core/session-requests.js'
import { _resetHandedSettleForTesting, settleHandedHolds } from '../../../src/core/org/thread-handed-settle.js'
import { runThreadRecheck } from '../../../src/core/org/thread-recheck.js'
import { _resetOrgEnabledForTesting } from '../../../src/core/org/org-enabled.js'
import { addTask } from '../../../src/core/task-manager.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'

const SID = 'sess-garden-lead'
const SUB = 'task-pear-grafter'
const THREAD = 'th-0f0001'
const HOLD = 'Handed to the grafting task, it is checking the rootstock.'
const SUMMARY = 'The pears go along the north wall; the plums stand by the pond.'
const SUMMARY_2 = 'The pears are grafted on quince; they go along the north wall in March.'
const MIN = 60_000
/** The records' file stamp can tell again: a file written a moment ago reads as "cannot tell" (json-kept.ts RACY_MS), and the gate then reads every time. */
const stampTells = () => vi.waitFor(async () => { expect(await sessionRequestsStamp()).not.toBeNull() }, { timeout: 5_000, interval: 20 })

beforeEach(async () => {
  _resetHandedSettleForTesting()
  _resetOrgEnabledForTesting(true)
  closeThreadsDb()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  sent.length = 0
  reads.n = 0
})
afterAll(async () => { _resetOrgEnabledForTesting(); closeThreadsDb(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** A lead with a session, and its answered thread: his question at T-4h with the hand-off row naming `rq`, his next at T-3h, the summary at T-2h. */
async function answeredCard(t0: number): Promise<{ lead: string; rq: string }> {
  const lead = (await addTask({ title: 'Garden lead', project: 'Garden', source: 'local', org_role: 'lead' } as never)).task.id
  await createSessionRecord(SID, lead, 'Garden')
  const rq = await createSessionRequest({ fromSessionId: SID, toTaskId: SUB, text: 'which rootstock for the pears?' })
  const iso = (ms: number) => new Date(t0 + ms).toISOString()
  const working = { version: 1, taskId: lead, threads: [{
    id: THREAD, title: 'Pear trees', titled: true, status: 'open', state: 'working', tasks: [SUB], createdAt: iso(-240 * MIN), updatedAt: iso(-180 * MIN), by: `task:${lead}`,
    messages: [{ id: 'tm-0f000101', at: iso(-240 * MIN), text: 'which rootstock do the pears need?', via: 'chat',
      answer: { text: HOLD, at: iso(-235 * MIN), part: true, interim: true, handedTo: [SUB], handedAsks: [rq.id], sid: SID, host: '__local__' } },
    { id: 'tm-0f000102', at: iso(-180 * MIN), text: 'and where do the plums stand?', via: 'chat' }],
  }] } as unknown as ThreadsFile
  const file = updateThread(working, THREAD, { state: 'answered', reply: SUMMARY }, `task:${lead}`, iso(-120 * MIN)).file
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${lead}.json`), JSON.stringify(file))
  return { lead, rq: rq.id }
}
const thread = async (lead: string): Promise<OrgThread> => (await store.readThreads(lead)).threads.find((t) => t.id === THREAD)!
const row = async (lead: string) => (await thread(lead)).messages[0]!.answer!

describe('a request settled after the summary, with no thread written since', () => {
  it('the overdue pass writes its settle and reminds the node once; a summary after the settle ends it', async () => {
    const t0 = Date.now()
    const c = await answeredCard(t0)
    await stampTells() // past the stamp's racy window of the file just written
    // Read while the request is open: nothing to write, remembered.
    expect(await settleHandedHolds(c.lead)).toBe(false)
    expect((await row(c.lead)).handedSettledAt).toBeUndefined()

    // The task answers later; no thread is written.
    const settled = (await settleReplied(c.rq))!
    await stampTells()
    const readsBefore = reads.n
    const now = t0 + 90 * MIN
    expect(await runThreadRecheck(now)).toEqual([c.lead])
    // The records were read once in the pass, and the stamp is on the row.
    expect(reads.n - readsBefore).toBe(1)
    expect((await row(c.lead)).handedSettledAt).toBe(settled.settledAt)
    expect(sent).toHaveLength(1)
    expect(sent[0]!.sessionId).toBe(SID)
    expect(sent[0]!.message).toContain(THREAD)

    // The same stretch is not told again.
    expect(await runThreadRecheck(now + 20 * MIN)).toEqual([])
    expect(sent).toHaveLength(1)

    // The node writes its result after the settle: owed no more.
    await store.writeThreadsFor(c.lead, (cur) => ({ file: updateThread(cur, THREAD, { state: 'answered', reply: SUMMARY_2 }, `task:${c.lead}`, new Date(now + 30 * MIN).toISOString()).file, out: null, changed: { kind: 'swept' as const } }))
    expect(await runThreadRecheck(now + 4 * 60 * MIN)).toEqual([])
    expect(sent).toHaveLength(1)
  })

  it('with nothing changed the records are read once; a settle after that is read at the next call', async () => {
    const c = await answeredCard(Date.now())
    await stampTells()
    expect(await settleHandedHolds(c.lead)).toBe(false)
    expect(await settleHandedHolds(c.lead)).toBe(false)
    expect(reads.n).toBe(1)

    await settleReplied(c.rq)
    await stampTells()
    expect(await settleHandedHolds(c.lead)).toBe(true)
    expect(reads.n).toBe(2)
    expect((await row(c.lead)).handedSettledAt).toBeTruthy()
    // Settled: the row waits on no record, so no record is read again.
    expect(await settleHandedHolds(c.lead)).toBe(false)
    expect(reads.n).toBe(2)
  })
})
