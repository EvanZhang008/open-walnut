/**
 * The sweep's routes on a real server (experiment threads_sweep, src/web/routes/org-threads-sweep-v1.ts):
 *
 *   1. with the switch off, `start` answers no moment and records none, no card is older, and
 *      `ack-older` is refused in words;
 *   2. with it on, the moment is recorded in config.yaml beside the switch by the write that turned
 *      it on, two pages that call `start` together get that same moment, and every later call
 *      answers it unchanged;
 *   3. `older` counts the cards whose every unseen word is from before the moment, in one node's
 *      Threads and across every node;
 *   4. `ack-older` for one node marks exactly those words read: a card with any unseen words from
 *      the moment on is untouched, no thread is closed, no state changes, a card that waits on his
 *      decision still does, and another node's cards are untouched. A session calls it like the user
 *      does, and the answer names it (`by`);
 *   5. `undo` puts every mark of that batch back and nothing else; a second `undo` is 410;
 *   6. `ack-older` for every node reads the other node's card too, and once the batch's 15 minutes
 *      are over its `undo` is 410 and the marks stay.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-sweep'))

import { WALNUT_HOME } from '../../src/constants.js'
import { getOp } from '../../src/ops/index.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { getConfig } from '../../src/core/config-manager.js'
import { listedForHim } from '../../src/core/org/thread-view.js'
import { threadGroupOf } from '../../src/core/org/thread-groups.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { SWEEP_ID, sweepUnseen } from '../../src/core/org/thread-sweep.js'
import { SWEEP_BATCH_MS } from '../../src/core/org/thread-sweep-batch.js'
import { ageSweepBatches, forgetSweepBatches } from '../../src/core/org/thread-sweep-batch-store.js'

let base = ''
let allotment = ''
let orchard = ''
const T0 = Date.now() - 120 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** The moment the switch came on, between the old words (minutes 2 to 10) and the new ones (minute 40 on). */
const SINCE = at(30)

const OLD_ONE = 'th-0000000b5e01'
const OLD_TWO = 'th-0000000b5e02'
const MIXED = 'th-0000000b5e03'
const RECENT = 'th-0000000b5e04'
const DECIDE = 'th-0000000b5e05'
const SEEN = 'th-0000000b5e06'
const ELSEWHERE = 'th-0000000b5e11'

type Msg = OrgThread['messages'][number]
const ask = (id: string, min: number, text: string, answer?: { text: string; min: number }, more: Partial<Msg> = {}): Msg =>
  ({ id, at: at(min), text, via: 'chat', readsNothing: true, ...(answer ? { answer: { text: answer.text, at: at(answer.min), part: true } } : {}), ...more }) as Msg
const thread = (id: string, title: string, state: string, messages: Msg[], more: Partial<OrgThread> = {}): OrgThread =>
  ({ id, title, titled: true, state, createdAt: at(0), updatedAt: at(12), by: 'task:lead', messages, ...more }) as OrgThread

const allotmentThreads = (): OrgThread[] => [
  thread(OLD_ONE, 'The compost heap', 'answered', [ask('tm-0000b5e011', 2, 'Is the compost ready to spread?', { text: 'Not yet: two more weeks.', min: 4 })]),
  thread(OLD_TWO, 'The seed order', 'answered', [
    ask('tm-0000b5e021', 2, 'Did the bean seeds arrive?', { text: 'Yes, three packets of runner beans.', min: 4 }),
    ask('tm-0000b5e022', 5, 'And the chard?', { text: 'The chard is on back order until spring.', min: 6 }),
  ], { reply: 'The seed order is in but for the chard, which the supplier sends in spring.', replyAt: at(10) }),
  thread(MIXED, 'The water butt', 'answered', [
    ask('tm-0000b5e031', 2, 'Is the water butt full?', { text: 'Half full after the weekend rain.', min: 4 }),
    ask('tm-0000b5e032', 40, 'Does the tap still drip?', { text: 'It does: a new washer is ordered.', min: 42 }),
  ]),
  thread(RECENT, 'The cold frame', 'answered', [ask('tm-0000b5e041', 40, 'Is the cold frame glazed?', { text: 'Glazed and closed for the frost.', min: 42 })]),
  // Waits on his decision (its summary is the question), with an older answer beside it he has not read.
  thread(DECIDE, 'The greenhouse heater', 'needs', [ask('tm-0000b5e051', 2, 'How much gas is left?', { text: 'Half a bottle.', min: 4 })],
    { reply: 'Gas or electric for the greenhouse heater this winter?', replyAt: at(8), needsAt: at(8) }),
  thread(SEEN, 'The tool shed', 'answered', [ask('tm-0000b5e061', 2, 'Is the tool shed locked?', { text: 'Locked, the key is on its hook.', min: 4 }, { readAt: at(5) })]),
]
const orchardThreads = (): OrgThread[] => [
  thread(ELSEWHERE, 'The apple store', 'answered', [ask('tm-0000b5e111', 2, 'Are the apples wrapped?', { text: 'Wrapped and on the racks.', min: 4 })]),
]

const call = (method: string, url: string, data?: unknown, sid?: string) => fetch(`${base}${url}`, {
  method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
})
const json = async <T,>(res: Response): Promise<T> => (await res.json()) as T
const start = async () => json<{ since: string | null }>(await call('POST', '/api/v1/org/threads-sweep/start'))
const older = async (node: string) => json<{ since: string | null; node: number; all: number; partial?: boolean }>(await call('GET', `/api/v1/org/threads-sweep/older?node=${node}`))

async function experiments(flags: Record<string, boolean>): Promise<void> {
  const put = await call('PUT', '/api/config', { experimental: flags })
  expect(put.status).toBe(200)
}

const threadsOf = async (node: string): Promise<OrgThread[]> => (await store.readThreads(node)).threads
const one = async (node: string, id: string): Promise<OrgThread> => (await threadsOf(node)).find((t) => t.id === id)!
const readAts = (t: OrgThread): Array<string | undefined> => t.messages.map((m) => m.readAt)
const unseenIds = (t: OrgThread): string[] => sweepUnseen(t, Date.now()).map((u) => u.id)
/** What a batch may move on a thread, and what it must leave: its read marks apart from its state and its close. */
const face = (t: OrgThread) => ({ state: t.state, closed: t.closed, reply: t.reply, needsAt: t.needsAt, marks: readAts(t), entriesRead: t.entriesRead })
async function groupsOf(node: string): Promise<Record<string, string>> {
  const threads = await threadsOf(node)
  const now = Date.now()
  const listed = new Set(listedForHim(threads, now))
  return Object.fromEntries(threads.map((t) => [t.id, threadGroupOf(t, listed.has(t), now)]))
}

beforeAll(async () => {
  allotment = (await ensureProjectLead('Allotment')).id
  orchard = (await ensureProjectLead('Orchard')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${allotment}.json`), JSON.stringify({ version: 1, taskId: allotment, threads: allotmentThreads() }))
  await fs.writeFile(path.join(dir, `${orchard}.json`), JSON.stringify({ version: 1, taskId: orchard, threads: orchardThreads() }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await experiments({ threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}, 60_000)

afterAll(async () => {
  await forgetSweepBatches()
  await experiments({ threads_card_boxes: false, threads_sweep: false }).catch(() => {})
  await stopServer()
})

describe('the sweep of a Threads view', () => {
  it('with the switch off: no moment is answered or recorded, no card is older, and ack-older is refused in words', async () => {
    expect(await start()).toEqual({ since: null })
    expect((await getConfig()).experimental_on?.[SWEEP_ID]).toBeUndefined()
    expect(await older(allotment)).toEqual({ since: null, node: 0, all: 0 })
    const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'all' })
    expect(res.status).toBe(409)
    expect(JSON.stringify(await res.json())).toMatch(/sweep_off/)
    expect(readAts(await one(allotment, OLD_ONE))).toEqual([undefined])
  })

  it('with the switch on: two pages calling start together get one moment, recorded beside the switch, the same ever after', async () => {
    const before = Date.now()
    await experiments({ threads_sweep: true })
    // The write that turned the switch on recorded it: the pages only read it.
    const recorded = (await getConfig()).experimental_on?.[SWEEP_ID]
    expect(recorded).toBeTruthy()
    const [a, b] = await Promise.all([start(), start()])
    expect(a.since).toBe(recorded)
    expect(b.since).toBe(a.since)
    expect(Date.parse(a.since!)).toBeGreaterThanOrEqual(before - 1000)
    expect((await getConfig()).experimental_on?.[SWEEP_ID]).toBe(a.since)
    expect((await start()).since).toBe(a.since)
    // Recorded just now: every unseen word is from before it.
    expect(await older(allotment)).toMatchObject({ since: a.since, node: 5, all: 6 })
  })

  it('counts as older the cards whose every unseen word is from before the moment, in this node and in every node', async () => {
    // The moment as an operator may set it: between the old words and the new ones.
    const put = await call('PUT', '/api/config', { experimental_on: { [SWEEP_ID]: SINCE } })
    expect(put.status).toBe(200)
    expect((await start()).since).toBe(SINCE)
    // The compost heap, the seed order and the answer beside the decision; the apple store in the other node.
    expect(await older(allotment)).toEqual({ since: SINCE, node: 3, all: 4 })
    expect(await older(orchard)).toEqual({ since: SINCE, node: 1, all: 4 })
    expect((await call('GET', '/api/v1/org/threads-sweep/older')).status).toBe(400)
    expect((await call('GET', '/api/v1/org/threads-sweep/older?node=no-such-task')).status).toBe(404)
  })

  let batch = ''
  let was: Record<string, ReturnType<typeof face>> = {}

  it('ack-older for one node marks exactly the older words read, closes and moves nothing, and a session calls it like the user', async () => {
    const before = await threadsOf(allotment)
    was = Object.fromEntries(before.map((t) => [t.id, face(t)]))
    const groupsBefore = await groupsOf(allotment)
    expect(groupsBefore).toMatchObject({ [OLD_ONE]: 'read', [OLD_TWO]: 'read', [MIXED]: 'read', [RECENT]: 'read', [DECIDE]: 'needs' })
    const bad = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'here' })
    expect(bad.status).toBe(400)
    expect((await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'node' })).status).toBe(400)

    const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'node', node: allotment }, 'sweep-agent-session')
    expect(res.status).toBe(200)
    const out = await json<{ batch: string; cards: number; answers: number; by: string }>(res)
    // Three cards: one answer, two answers and the update, one answer beside the decision.
    expect(out).toMatchObject({ cards: 3, answers: 5, by: 'agent' })
    expect(out.batch).toMatch(/^sb-[a-f0-9]{16}$/)
    batch = out.batch

    const after = await threadsOf(allotment)
    const byId = new Map(after.map((t) => [t.id, t]))
    // No thread closed, no state changed, no summary or ask touched.
    for (const t of after) expect({ state: t.state, closed: t.closed, reply: t.reply, needsAt: t.needsAt }, t.id).toEqual({ state: was[t.id]!.state, closed: was[t.id]!.closed, reply: was[t.id]!.reply, needsAt: was[t.id]!.needsAt })
    expect(after.every((t) => !t.closed)).toBe(true)
    // The older words are read.
    expect(readAts(byId.get(OLD_ONE)!).every(Boolean)).toBe(true)
    expect(readAts(byId.get(OLD_TWO)!).every(Boolean)).toBe(true)
    expect(byId.get(OLD_TWO)!.entriesRead).toEqual({ description: at(10) })
    expect(unseenIds(byId.get(OLD_ONE)!)).toEqual([])
    expect(unseenIds(byId.get(OLD_TWO)!)).toEqual([])
    // A card with unseen words from the moment on is untouched, its older answer too; so is the recent one.
    expect(face(byId.get(MIXED)!)).toEqual(was[MIXED])
    expect(face(byId.get(RECENT)!)).toEqual(was[RECENT])
    expect(face(byId.get(SEEN)!)).toEqual(was[SEEN])
    // The decision is still his: the answer beside it is read, its question is not, and it still waits on him.
    expect(readAts(byId.get(DECIDE)!).every(Boolean)).toBe(true)
    expect(byId.get(DECIDE)!.entriesRead).toBeUndefined()
    expect(byId.get(DECIDE)!.state).toBe('needs')
    // The other node's card is untouched.
    expect(readAts(await one(orchard, ELSEWHERE))).toEqual([undefined])

    // The stored state and close do not move. The group a card is DRAWN in follows what is unread on
    // it: the decision stays in Needs you and the cards with newer words stay where they were; a result
    // whose every word is now read is over for him at once (thread-known.ts resultOver): Acknowledged, or
    // the folded Done where that group is drawn, never "For your information" nor Waiting.
    const groupsAfter = await groupsOf(allotment)
    expect(groupsAfter).toMatchObject({ [DECIDE]: 'needs', [MIXED]: 'read', [RECENT]: 'read', [OLD_ONE]: 'known', [OLD_TWO]: 'known' })
    expect(groupsAfter[SEEN]).toBe(groupsBefore[SEEN])
    expect(await older(allotment)).toEqual({ since: SINCE, node: 0, all: 1 })
  })

  it('undo takes exactly that batch back, and only once', async () => {
    const res = await call('POST', '/api/v1/org/threads-sweep/undo', { batch })
    expect(res.status).toBe(200)
    expect(await json<{ cards: number; answers: number; gone: number }>(res)).toMatchObject({ cards: 3, answers: 5, gone: 0 })
    const after = await threadsOf(allotment)
    for (const t of after) expect(face(t), t.id).toEqual(was[t.id])
    expect(await older(allotment)).toEqual({ since: SINCE, node: 3, all: 4 })
    const again = await call('POST', '/api/v1/org/threads-sweep/undo', { batch })
    expect(again.status).toBe(410)
    expect(JSON.stringify(await again.json())).toMatch(/Too late to undo/)
    expect((await call('POST', '/api/v1/org/threads-sweep/undo', { batch: 'sb-0000000000000000' })).status).toBe(410)
    expect((await call('POST', '/api/v1/org/threads-sweep/undo', {})).status).toBe(400)
  })

  it('ack-older for every node reads the other node too; after 15 minutes its undo is 410 and the marks stay', async () => {
    const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'all' })
    expect(res.status).toBe(200)
    const out = await json<{ batch: string; cards: number; answers: number; by: string }>(res)
    expect(out).toMatchObject({ cards: 4, answers: 6, by: 'human' })
    expect(readAts(await one(orchard, ELSEWHERE)).every(Boolean)).toBe(true)
    expect((await one(orchard, ELSEWHERE)).closed).toBeUndefined()
    expect((await one(orchard, ELSEWHERE)).state).toBe('answered')
    expect(await older(allotment)).toEqual({ since: SINCE, node: 0, all: 0 })
    // Nothing older is left: a second act reads nothing and still answers.
    const none = await json<{ cards: number; answers: number }>(await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'all' }))
    expect(none).toMatchObject({ cards: 0, answers: 0 })

    await ageSweepBatches(SWEEP_BATCH_MS + 1000)
    const late = await call('POST', '/api/v1/org/threads-sweep/undo', { batch: out.batch })
    expect(late.status).toBe(410)
    expect(readAts(await one(allotment, OLD_ONE)).every(Boolean)).toBe(true)
    expect(readAts(await one(orchard, ELSEWHERE)).every(Boolean)).toBe(true)
  })
})

describe('one reply left on his word (keep-one)', () => {
  const words = 'Clean up the allotment cards so each one only has one message.'
  const LEFT = 'th-0000b5e0f1'
  // Not his own words now: one a session filed as his, one a session sent, one from yesterday.
  const FILED = 'Please read all the allotment cards for me.', RELAYED = 'He wants every allotment card read.', OLD_WORDS = 'Yesterday I wanted the cards all read.'
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  beforeAll(async () => {
    await store.writeThreadsFor(allotment, (cur) => ({ file: { ...cur, threads: [...cur.threads,
      thread(LEFT, 'The potting bench', 'answered', [
        ask('tm-0000b5e0f1', 2, 'Is the bench mended?', { text: 'One leg is.', min: 4 }),
        ask('tm-0000b5e0f2', 6, 'And the other?', { text: 'Both legs hold now, and it is painted.', min: 8 }),
      ]),
      thread('th-0000b5e0f2', 'Tidy the cards', 'working', [
        { ...ask('tm-0000b5e0f3', 9, words), at: ago(5) },
        { ...ask('tm-0000b5e0f4', 9, FILED), at: ago(4), via: 'import' },
        { ...ask('tm-0000b5e0f5', 9, RELAYED), at: ago(4), delivery: { state: 'delivered', by: 'task:allotment-helper' } },
        { ...ask('tm-0000b5e0f6', 9, 'ok'), at: ago(3) },
        { ...ask('tm-0000b5e0f7', 9, OLD_WORDS), at: ago(25 * 60) },
      ] as never),
    ] }, out: null }))
  })
  const keep = (body: Record<string, unknown>, sid?: string) => call('POST', '/api/v1/org/threads-sweep/keep-one', { node: allotment, threads: [{ thread: LEFT }], ...body }, sid)

  it('refuses a session that quotes no message of his, and reads nothing', async () => {
    for (const body of [{}, { user_words: 'He said it is fine to mark them all as read.' }, { user_words: 'ok' }, { user_words: FILED }, { user_words: RELAYED }, { user_words: OLD_WORDS }]) {
      const res = await keep(body, 'sweep-agent-session')
      expect(res.status).toBe(409)
      expect(JSON.stringify(await res.json())).toContain('user_words')
    }
    expect(unseenIds(await one(allotment, LEFT))).toHaveLength(2)
  })

  it('leaves the newest on his quoted words, says which, and undo brings the rest back', async () => {
    const res = await keep({ user_words: words }, 'sweep-agent-session')
    expect(res.status).toBe(200)
    const out = await json<{ batch: string; kept: unknown[]; skipped: unknown[] }>(res)
    expect(out).toMatchObject({ kept: [{ thread: LEFT, kept: 'tm-0000b5e0f2', read: 1 }], skipped: [] })
    expect(unseenIds(await one(allotment, LEFT))).toEqual(['tm-0000b5e0f2'])
    expect((await call('POST', '/api/v1/org/threads-sweep/undo', { batch: out.batch })).status).toBe(200)
    expect(unseenIds(await one(allotment, LEFT))).toHaveLength(2)
  })

  // One reply that holds the older ones, in one thread_update (2026-12-24: the full reply was written, and
  // the one it replaced was put under it again, whole).
  const update = async (args: Record<string, unknown>) => await getOp('thread_update')!.handler!({ task: allotment, ...args } as never, async (method, url, data) => {
    const res = await call(method, `/api/v1${url}`, data, 'sweep-agent-session')
    const out = await res.json() as { error?: { code?: string; message?: string } }
    if (!res.ok) throw new Error(`${out.error?.code}: ${out.error?.message}`)
    return out
  }) as { older_read?: { count: number; batch?: string }; next?: string }
  const summary = (id: string, reply: string) => thread(id, 'The bean poles', 'answered', [ask('tm-' + id.slice(3), 2, 'Are the poles up?', { text: 'Half of them are.', min: 4 })], { reply, replyAt: at(8), reply_by: 'task:lead' } as never)
  const put = (t: OrgThread) => store.writeThreadsFor(allotment, (cur) => ({ file: { ...cur, threads: [...cur.threads, t] }, out: null }))
  const HOLDS = 'Every pole is up: half on Monday, the rest on Friday, all tied at the top.'

  it('thread_update with covers writes the one reply alone, and the older ones are no longer his to read', async () => {
    await experiments({ threads_card_check: true, threads_requests: true })
    // Without covers the one it replaced is not copied under it: it stands as a reply of its own, unread.
    const both = 'th-0000b5e0f7'
    await put(summary(both, 'The rest of the poles go up on Friday.'))
    await update({ id: both, reply: HOLDS, state: 'answered' })
    const two = await one(allotment, both)
    expect(two.reply).toBe(HOLDS)
    expect(two.messages.flatMap((m) => (m as { replies?: Array<{ text: string; acted?: unknown }> }).replies ?? []).filter((r) => !r.acted).map((r) => r.text)).toEqual(expect.arrayContaining(['The rest of the poles go up on Friday.', HOLDS]))
    const plain = 'th-0000b5e0f8', his = 'th-0000b5e0f9'
    await put(summary(plain, 'The rest of the poles go up on Friday.'))
    // A time before the newest unread one: nothing is written.
    await expect(update({ id: plain, reply: HOLDS, state: 'answered', covers: at(5) })).rejects.toThrow(/thread_changed: Not written/)
    expect((await one(allotment, plain)).reply).toBe('The rest of the poles go up on Friday.')
    // A card he closed is not rewritten by it.
    const shut = 'th-0000b5e0fb'
    await put({ ...summary(shut, 'The rest of the poles go up on Friday.'), closed: { at: at(9), how: 'acked', by: 'human' } } as never)
    await expect(update({ id: shut, reply: HOLDS, covers: at(8) })).rejects.toThrow(/thread_closed/)
    // Alone on the card, and the one thing left for him to read: the older ones are said again in it.
    await update({ id: plain, reply: HOLDS, state: 'answered', covers: at(8) })
    const t = await one(allotment, plain)
    expect(t.reply).toBe(HOLDS)
    expect(unseenIds(t)).toEqual(['description'])
    // Their words are still on the card, each with the reply that holds it.
    expect(JSON.stringify(t)).toContain('The rest of the poles go up on Friday.')
    const replies = (x: OrgThread) => x.messages.flatMap((m) => ((m as { replies?: Array<{ text: string; at: string; acted?: { how: string; in?: string } }> }).replies ?? []))
    const holder = replies(t).find((r) => r.text === HOLDS)!
    expect(holder.acted).toBeUndefined()
    expect(replies(t).filter((r) => r !== holder).map((r) => r.acted?.in)).toEqual(replies(t).filter((r) => r !== holder).map(() => holder.at))
    // Written with no covers first: naming it after does the same, and the thread keeps its time.
    await put(summary(his, 'The rest of the poles go up on Friday.'))
    await update({ id: his, reply: HOLDS, state: 'answered' })
    const was = await one(allotment, his)
    expect(unseenIds(was).length).toBeGreaterThan(1)
    await update({ id: his, covers: at(8) })
    const now = await one(allotment, his)
    expect(unseenIds(now)).toEqual(['description'])
    expect(now.updatedAt).toBe(was.updatedAt)
    await expect(update({ id: his, covers: now.replyAt })).rejects.toThrow(/before the newest one/)
  })

  it('takes off a note an earlier write left, and nothing reads as new', async () => {
    const id = 'th-0000b5e0fa'
    await put(summary(id, 'The rest of the poles go up on Friday.'))
    await update({ id, reply: HOLDS, state: 'answered' })
    // As a build before 2026-12-26 left it.
    await store.writeThreadsFor(allotment, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, reply: `${HOLDS}\n\n**Earlier on this card:** The rest of the poles go up on Friday.` } : t)) }, out: null }))
    const was = await one(allotment, id)
    await update({ id, reply: HOLDS, covers: was.replyAt })
    const now = await one(allotment, id)
    expect(now.reply).toBe(HOLDS)
    // The read mark of the older one is the only thing beside its words that changed.
    expect({ ...face(now), marks: null, at: now.updatedAt, replyAt: now.replyAt }).toEqual({ ...face(was), marks: null, reply: HOLDS, at: was.updatedAt, replyAt: was.replyAt })
    expect(face(now).marks).toEqual([expect.any(String)])
    // What it holds is said once: the older one is no longer his to read, and no word of either changed.
    expect(unseenIds(now)).toEqual(['description'])
    const words = (t: OrgThread) => t.messages.flatMap((m) => ((m as { replies?: Array<{ text: string; at: string }> }).replies ?? []).map((r) => [r.at, r.text]))
    expect(words(now)).toEqual(words(was))
  })
})
