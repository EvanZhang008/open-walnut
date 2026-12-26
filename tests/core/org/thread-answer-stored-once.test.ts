/**
 * One answer of the node is stored once, however many of his messages wait for it and whichever doors
 * file it (src/core/org/thread-requests-replies.ts storedOnce): one reply, under the newest of the
 * messages it answers, naming the others in `for`. 2026-12-26: a line named the first of three waiting
 * messages, the turn's end then filed the same words under the other two, and he had one answer twice
 * to read. The shape of that thread on both stores, then random threads through the pure layer: any
 * messages waiting, one answer filed by any split of the doors in any order. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-answer-stored-once'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { requestsOf, TOLD, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
import type { SaidLine } from '../../../src/core/org/reply-said.js'

const NODE = 'node-garden-once'
const T = 'th-00000000ce01'
const T0 = Date.parse('2026-12-20T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ANSWER = 'The beans go in after the last frost, two to a pole, and the poles stand eight feet apart so the wind passes between the rows.'

type Held = Partial<ThreadReply> & { name: string; text: string }
const reply = (min: number, r: Held): ThreadReply => ({ at: at(min), filedAt: at(min), from: 'answer', kind: 'update', placed: true, ...r } as ThreadReply)
const told = (min: number, name: string, text: string, extra: Partial<ThreadReply> = {}) => reply(min, { name, text, ...TOLD, ...extra } as Held)
const msg = (id: string, min: number, req: number, replies: ThreadReply[] = [], extra: Partial<ThreadMessage> = {}): ThreadMessage =>
  ({ id, at: at(min), text: `Question ${req}`, via: 'chat', readsNothing: true, req, ...(replies.length ? { replies } : {}), ...extra } as ThreadMessage)
const thread = (messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id: T, title: 'Bean poles', titled: true, state: 'working', createdAt: at(0), updatedAt: at(50), messages, ...extra } as OrgThread)

/** Every reply stored on the thread that says the answer: where, its name and the others it names. */
const stored = (t: OrgThread) => requestsOf(t as never).flatMap((v) => v.replies.filter((r) => r.text === ANSWER).map((r) => ({ under: v.no, for: [...(r.for ?? [])].sort((a, b) => a - b) })))
/** His messages nobody answered yet. */
const waiting = (t: OrgThread) => statusItemsOf(t as never).filter((x) => x.owed).flatMap((x) => x.boxes ?? [])

const [A, B, C, D] = ['tm-0000000000a1', 'tm-0000000000b1', 'tm-0000000000c1', 'tm-0000000000d1'] as const
/** 2026-12-26: A told only, B and C came by a merge (C told, for B too), D answered already. */
const live = () => thread([
  msg(A, 1, 125, [told(2, 'A1', 'Looking at the frost dates.')]),
  msg(B, 5, 126, [], { mergedFrom: 'th-00000000ce02' } as Partial<ThreadMessage>),
  msg(C, 6, 127, [told(7, 'A1', 'Measuring the poles.', { for: [126] })], { mergedFrom: 'th-00000000ce02' } as Partial<ThreadMessage>),
  msg(D, 20, 128, [reply(40, { name: 'A1', text: 'The compost is in.', kind: 'answer' })]),
])
const part = { text: ANSWER, at: at(60), part: true as const, sid: 'sess-garden' }
const line = (...reqs: number[]): SaidLine => ({ thread: T, kind: 'answer', ...(reqs.length ? { reqs } : {}) })

const switches = (on: boolean) => { setThreadsRequests(on); setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }

describe.each([['files', false], ['the database', true]] as const)('the thread of 2026-12-26, on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb()
    _resetThreadsBackendForTesting(onDb)
    _forgetNumberMarks()
    switches(true)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
    await updateConfig({ experimental: { threads_reply_is_card: true } })
    await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [live()] }))
  })
  afterAll(async () => {
    closeThreadsDb()
    _resetThreadsBackendForTesting(undefined)
    switches(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })
  const now = async () => (await store.readThreads(NODE)).threads.find((t) => t.id === T)!

  /** The card line's write: the answer as the card's summary, its line naming these requests. */
  const summary = async (...named: number[]) => { await store.patchThread(NODE, T, { state: 'answered', reply: ANSWER }, `task:${NODE}`, { sid: 'sess-garden' }, { said: [line(...named)] }) }
  /** The turn's end: the answer under each of his messages it was for, of the same time as the summary when that came first. */
  const end = async (...ids: string[]) => {
    const when = (await now()).replyAt ?? new Date().toISOString()
    await store.setThreadAnswers(NODE, new Map(ids.map((id) => [id, { ...part, at: when }])), { replace: true, continued: new Set(ids) })
  }
  /** The same end when it knows which reply its card's line wrote (reply-part-answers.ts noteCardReply). */
  const endOfCard = async (...ids: string[]) => {
    const when = (await now()).replyAt!
    const asked = { sid: 'sess-garden', began: at(0), since: at(0), replies: new Map([[T, { ask: false, text: ANSWER, under: ids }]]) }
    await store.setThreadAnswers(NODE, new Map(ids.map((id) => [id, { ...part, at: when }])), { replace: true, continued: new Set(ids), asked })
  }

  it.each([
    ['its line names the first, the turn\'s end the two others', async () => { await summary(125); await end(B, C) }],
    ['its line names the first, the turn\'s end all three', async () => { await summary(125); await end(A, B, C) }],
    ['its line names none, the turn\'s end all three', async () => { await summary(); await endOfCard(A, B, C) }],
    ['its line names all three, the turn\'s end too', async () => { await summary(125, 126, 127); await end(A, B, C) }],
    ['the turn\'s end alone, all three at once', async () => { await end(A, B, C) }],
  ])('%s: one reply under the newest, naming the others', async (_what, go) => {
    await go()
    const t = await now()
    expect(stored(t)).toEqual([{ under: 127, for: [125, 126] }])
    expect(waiting(t)).toEqual([])
    expect(requestsOf(t as never).find((v) => v.no === 128)!.replies.map((r) => r.text)).toEqual(['The compost is in.'])
  })

  // Such a message answers none of his (thread-requests-replies.ts fileSummary); said as the answer to one, it answers that one alone.
  it.each([['a later one', A, B, 126], ['an earlier one', B, A, 125]] as const)('the summary made a message under one of his, then said as the answer to %s: it answers that one, as with no such message', async (_what, under, to, no) => {
    const own = reply(60, { name: 'A2', text: ANSWER, from: 'summary', noAnswer: true })
    const answered = async (on?: string) => {
      const t = { ...thread([msg(A, 1, 125, on === A ? [own] : []), msg(B, 5, 126, on === B ? [own] : [])]), state: 'answered', reply: ANSWER, replyAt: at(60), reply_by: `task:${NODE}` } as OrgThread
      closeThreadsDb(); _resetThreadsBackendForTesting(false)
      await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
      await updateConfig({ experimental: { threads_reply_is_card: true } })
      await fsp.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${NODE}.json`), JSON.stringify({ version: 1, taskId: NODE, threads: [t] }))
      _resetThreadsBackendForTesting(onDb)
      expect(waiting(await now())).toHaveLength(2)
      await end(to)
      return now()
    }
    const bare = await answered(), is = await answered(under)
    expect([stored(bare), stored(is)]).toEqual([[{ under: no, for: [] }], [{ under: no, for: [] }]])
    expect(waiting(is)).toEqual(waiting(bare))
  })

  // #128 has an earlier answer; the line named it for this one too, so it is named and never dropped.
  it.each([
    ['its line names #128, the turn\'s end two older ones', async () => { await summary(128); await end(B, C) }, [126, 127]],
    ['its line names #128, the turn\'s end #127 and #128', async () => { await summary(128); await end(C, D) }, [127]],
    ['its line names #125 and #128, the turn\'s end the two between', async () => { await summary(125, 128); await end(B, C) }, [125, 126, 127]],
    ['its line names none, the turn\'s end two older ones and #128', async () => { await summary(); await end(B, C, D) }, [126, 127]],
  ])('%s: one reply under #128, naming the others', async (_what, go, others) => {
    await go()
    expect(stored(await now())).toEqual([{ under: 128, for: others }])
  })

  it.each([
    ['#127', 127, () => [B, C], 127, [125, 126]],
    ['#128, which has an earlier answer', 128, () => [B, D], 128, [125, 126]],
  ] as Array<[string, number, () => string[], number, number[]]>)('its line names %s, the turn\'s end #125, then the words grow under two others: every message keeps its answer', async (_what, named, grown, under, others) => {
    await summary(named)
    await end(A)
    const longer = `${ANSWER}\n\nThe string is in the shed, on the second shelf, next to the gloves.`
    const when = (await now()).replyAt!
    await store.setThreadAnswers(NODE, new Map(grown().map((id) => [id, { ...part, text: longer, at: when }])), { replace: true, continued: new Set(grown()) })
    // The card at work again: an answered card says of no message that it waits.
    await store.patchThread(NODE, T, { state: 'working' }, `task:${NODE}`)
    const t = await now()
    const says = requestsOf(t as never).flatMap((v) => v.replies.filter((r) => r.text.includes(ANSWER)).map((r) => ({ under: v.no, for: r.for, text: r.text })))
    expect(says).toEqual([{ under, for: others, text: longer }])
    expect(waiting(t)).not.toContain(A)
  })

  it('what he did on it before the rest of the turn was filed stays on it', async () => {
    await summary(125)
    await store.patchThread(NODE, T, { ack_answers: [{ id: 'description', at: (await now()).replyAt! }] }, 'human')
    await end(B, C)
    const t = await now()
    expect(stored(t)).toEqual([{ under: 127, for: [125, 126] }])
    expect(requestsOf(t as never).flatMap((v) => v.replies).find((r) => r.text === ANSWER)!.acted?.how).toBe('ack')
  })
})

/** The same draws on every run: one that fails names its seed. */
function draws(seed: number): (n: number) => number {
  let x = seed * 2654435761 >>> 0 || 1
  return (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n }
}

describe('one answer to any waiting messages, by any doors in any order', () => {
  const file = (t: OrgThread): ThreadsFile => ({ version: 1, taskId: NODE, threads: [t] })
  const write = (t: OrgThread, change: (x: OrgThread) => OrgThread, min: number, said?: SaidLine): OrgThread =>
    withRequests(file(t), file(change(t)), { node: NODE, marks: { req: 100, thread: 2 }, at: at(min), ...(said ? { said: [said] } : {}) }).file.threads[0]!

  it('is one reply, and none of his messages stays unanswered', () => {
    for (let seed = 1; seed <= 800; seed++) {
      const n = draws(seed)
      const messages: ThreadMessage[] = []
      const count = 2 + n(5)
      let req = 0, names = 0
      for (let i = 0; i < count; i++) {
        // Some of his messages share the number of the one before.
        if (i === 0 || n(3) > 0) { req++; names = 0 }
        const id = `tm-${(0xce0000 + i).toString(16)}`, owed = i === count - 1 || n(3) > 0
        const progress = n(2) ? [told(i * 3 + 1, `A${++names}`, `Working on message ${i}.`, req > 1 && n(2) ? { for: [req - 1] } : {})] : []
        messages.push(msg(id, i * 3, req, owed ? progress : [...progress, reply(i * 3 + 2, { name: `A${++names}`, text: `Message ${i} is answered.`, kind: 'answer' })]))
      }
      const owes = waiting(thread(messages))
      const wait = messages.filter((m) => owes.includes(m.id))
      // The waiting messages in one to three writes, in any order, and the card's summary before, between or after them, its line naming some of them or none.
      const parts: ThreadMessage[][] = Array.from({ length: 1 + n(3) }, () => [])
      for (const m of wait) parts[n(parts.length)]!.push(m)
      const named = wait.filter(() => n(2) === 0).map((m) => m.req!)
      const doors: Array<(t: OrgThread) => OrgThread> = parts.filter((p) => p.length).map((p) => (t) =>
        write(t, (x) => ({ ...x, messages: x.messages.map((m) => (p.some((y) => y.id === m.id) ? { ...m, answer: { ...part } } : m)) }), 60))
      const summed = n(2) ? n(doors.length + 1) : -1
      if (summed >= 0) doors.splice(summed, 0, (t) => write(t, (x) => ({ ...x, state: 'answered', reply: ANSWER, replyAt: at(60), reply_sid: 'sess-garden' } as OrgThread), 60, line(...named)))
      const t = doors.reduce((x, door) => door(x), thread(messages))

      // A summary that came first and names nothing went under his newest message: that one is named too.
      const reqs = [...new Set([...wait, ...(summed === 0 && !named.length ? messages.slice(-1) : [])].map((m) => m.req!))]
      const at_ = `seed ${seed}: waiting ${reqs.join(',')}, named ${named.join(',')}`
      expect(stored(t), at_).toEqual([{ under: Math.max(...reqs), for: reqs.slice(0, -1) }])
      expect(t.messages.find((m) => m.replies?.some((r) => r.text === ANSWER))?.id, at_).toBe((summed === 0 && !named.length ? messages : wait).at(-1)!.id)
      expect(waiting(t), at_).toEqual([])
      // Nothing else the node wrote is lost or moved.
      for (const m of messages) for (const r of m.replies ?? []) expect(t.messages.find((x) => x.id === m.id)!.replies?.map((x) => x.text), at_).toContain(r.text)
    }
  })
})
