/**
 * A card named in `supersedes` keeps what is on it (2026-12-25). Only its own open question ends, as
 * replaced; its answers stay on it, one he has not read stays unread there, his messages stay his, and the
 * card goes on by the one status rule (thread-status5.ts). The new card holds the new question alone. Walnut
 * copies no words between the two and joins neither into the other: the agent in charge merges cards.
 *
 * Until then the old card was folded under the new decision, its answer copied there, and joined into it once
 * he decided (threads_decision_one_card, threads_join_later: both removed).
 *
 * The real store on JSON files, the real op door (openNodeThread) and card line (applyNeedsCard), numbered
 * requests and the status rule on, as for everyone with Threads on. Invented garden data.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-superseded-keeps'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { addTask } from '../../../src/core/task-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { closeEndedThreads } from '../../../src/core/org/thread-ended.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { shownToHim } from '../../../src/core/org/thread-view.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setConversationStatus } from '../../../src/core/org/conversation-status-switch.js'

const KIND = { user_kind: 'spending' as const, user_kind_why: 'the dearer choice costs twice the budget he set' }
const POT = 'One big pot or three small ones for the basil?'
const SPOT = 'Windowsill or balcony rail for the basil?'
const SUMMARY = 'Both spots were measured this week: the rail gets six hours of sun, the sill three. Once you pick, I move the basil there today.'
const ANSWER = 'The basil needs a pot at least 20 cm deep; both of ours are.'
const HIS = 'How deep must the pot be?'
const POTS = [{ label: 'One big pot', recommended: true }, { label: 'Three small ones' }]
const SPOTS = [{ label: 'Balcony rail', recommended: true }, { label: 'Windowsill' }]

let NODE = ''
const BY = () => `task:${NODE}` as const
const threads = async () => (await store.readThreads(NODE)).threads
const one = async (id: string) => (await threads()).find((t) => t.id === id)!
/** What his Threads list as his (thread-view.ts shownToHim, by his acts). */
const inView = async () => (await threads()).filter((t) => shownToHim(t)).map((t) => t.id).sort()
/** The replies on a card he has not acted on, its question aside. */
const unread = (t: OrgThread) => requestsOf(t).flatMap((r) => r.replies).filter((r) => r.kind !== 'ask' && !r.acted && !r.told)
const askHim = (over: Record<string, unknown>) => store.openNodeThread(NODE, { from: 'node', state: 'needs', ...KIND, ...over } as never, BY())
const replace = (old: string) => askHim({ title: 'Basil spot', text: SPOT, ask: SPOT, reply: SUMMARY, options: SPOTS, supersedes: [old] })
const later = async (iso: string) => { await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(Date.parse(iso)), { interval: 1 }) }

let n = 0
beforeEach(async () => {
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _resetThreadsBackendForTesting(false)
  NODE = (await addTask({ title: `Balcony basil helper ${++n}`, project: 'Garden' })).task.id
  setThreadsRequests(true); setOneMatter(true); setConversationStatus(true)
})
afterEach(() => { setThreadsRequests(false); setOneMatter(false); setConversationStatus(false) })
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** His question, answered on its card by the node's own write; he has not read it. */
async function answered(): Promise<OrgThread> {
  const at = new Date().toISOString()
  const { thread } = await store.fileThreadMessage(NODE, { text: HIS, via: 'chat', at })
  await later(at)
  await store.patchThread(NODE, thread.id, { title: 'Basil pot', state: 'answered', reply: ANSWER }, BY())
  return one(thread.id)
}

describe('a card named in supersedes', () => {
  it('answered, not read yet: the answer stays on it, unread, once; the new card holds the new question alone', async () => {
    const old = await answered()
    const reply = unread(old)
    expect(reply.map((r) => r.text)).toEqual([ANSWER])
    const fresh = await replace(old.id)
    expect(await inView()).toEqual([old.id, fresh.id].sort())
    const after = await one(old.id)
    expect(after).toMatchObject({ state: 'answered', reply: ANSWER })
    expect(after.closed).toBeUndefined()
    expect(unread(after).map((r) => r.id)).toEqual([reply[0]!.id])
    expect(after.messages.map((m) => m.text)).toEqual([HIS])
    const now = await one(fresh.id)
    expect(now).toMatchObject({ state: 'needs', ask: SPOT, reply: SUMMARY, messages: [] })
    expect(JSON.stringify(now)).not.toContain(ANSWER)
  })

  it('after he picks on the new card: the old one is as it was, his answer there still to read, nothing joined', async () => {
    const old = await answered()
    const fresh = await replace(old.id)
    await later((await one(fresh.id)).needsAt!)
    await store.fileThreadMessage(NODE, { text: 'Balcony rail', via: 'follow-up', threadId: fresh.id, at: new Date().toISOString() })
    expect((await one(fresh.id)).messages.map((m) => m.text)).toEqual(['Balcony rail'])
    expect(unread(await one(old.id)).map((r) => r.text)).toEqual([ANSWER])
    expect(await inView()).toContain(old.id)
  })

  it('asking him, with an answer he has not read on it: its question ends, the answer stays unread there', async () => {
    const old = await answered()
    const reply = unread(old)[0]!.id
    await later((await one(old.id)).updatedAt)
    await store.patchThread(NODE, old.id, { state: 'needs', ask: POT, reply: 'Both pots were priced this week. Once you pick, I order it today.', options: POTS, ...KIND } as never, BY())
    expect((await one(old.id)).state).toBe('needs')
    const fresh = await replace(old.id)
    const after = await one(old.id)
    expect(after.closed, 'closed with an answer he never read').toBeUndefined()
    expect(after.state).not.toBe('needs')
    expect(unread(after).map((r) => r.id)).toContain(reply)
    expect(await inView()).toEqual([old.id, fresh.id].sort())
  })

  it('asking him, with nothing else on it: only the new card is left before him', async () => {
    const old = await askHim({ title: 'Basil pots', text: POT, ask: POT, reply: 'Both pots were priced this week. Once you pick, I order it today.', options: POTS })
    const fresh = await replace(old.id)
    expect((await one(old.id)).state === 'needs' && !(await one(old.id)).closed).toBe(false)
    expect(await inView()).toEqual([fresh.id])
  })

  it('a row an older version folded is read as without the marks: its unread answer is in his view, and nothing joins it', async () => {
    const old = await answered()
    const fresh = await askHim({ title: 'Basil spot', text: SPOT, ask: SPOT, reply: SUMMARY, options: SPOTS })
    const at = new Date().toISOString()
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === old.id
      ? { ...t, state: 'pending', foldedUnder: { into: fresh.id, at }, joinAfter: { into: fresh.id, at, by: BY(), asked: true } } as never : t)) }, out: null }))
    await later((await one(fresh.id)).needsAt!)
    await store.fileThreadMessage(NODE, { text: 'Balcony rail', via: 'follow-up', threadId: fresh.id, at: new Date().toISOString() })
    expect((await one(old.id)).mergedInto).toBeUndefined()
    expect(unread(await one(old.id)).map((r) => r.text)).toEqual([ANSWER])
    expect(await inView()).toContain(old.id)
    const read = await one(old.id)
    expect(read.state).toBe('answered')
    expect(read).not.toHaveProperty('foldedUnder')
    expect(read).not.toHaveProperty('joinAfter')
    // The sweep of quiet cards leaves it alone, its answer still unread.
    await closeEndedThreads(Date.now() + 31 * 24 * 3600_000)
    expect((await one(old.id)).closed).toBeUndefined()
    expect(await inView()).toContain(old.id)
  })
})

describe('a merge into a card that waits on his decision', () => {
  it('is refused, says to merge again once he has decided, and is never made by Walnut', async () => {
    const his = await answered()
    const asks = await askHim({ title: 'Basil spot', text: SPOT, ask: SPOT, reply: SUMMARY, options: SPOTS })
    await expect(store.mergeThread(NODE, his.id, asks.id, BY())).rejects.toThrow(/merge them again once he has decided/)
    await later((await one(asks.id)).needsAt!)
    await store.fileThreadMessage(NODE, { text: 'Balcony rail', via: 'follow-up', threadId: asks.id, at: new Date().toISOString() })
    await store.patchThread(NODE, asks.id, { state: 'answered', reply: 'The basil stands on the rail now.' }, BY())
    expect((await one(his.id)).mergedInto).toBeUndefined()
    // The agent merges it then.
    await store.mergeThread(NODE, his.id, asks.id, BY())
    expect((await one(asks.id)).messages.map((m) => m.text)).toEqual([HIS, 'Balcony rail'])
  })
})
