/**
 * Three or more replies he has not read on one card are a pile, and the task that holds the card is told once, with the call
 * that puts one reply in their place (src/core/org/unread-pile.ts), on both stores. Through a real turn and the op:
 * tests/e2e/unread-pile.test.ts. Garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-unread-pile'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { choiceThreadId, openChoiceThread } from '../../../src/core/org/choice-thread-model.js'
import { writeHeldThread } from '../../../src/core/org/held-threads.js'
import { letterThreadId, openLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { validReplies } from '../../../src/core/org/thread-requests.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import { fileThreadMessage, patchThread, readThreads, setThreadAnswers } from '../../../src/core/org/threads-store.js'
import { PILE_HOW, PILE_HOW_SHORT, pileOf, pilesDue, pileText, type UnreadPile } from '../../../src/core/org/unread-pile.js'
import { advanceHintState, planHints } from '../../../src/core/hints/hint-send.js'
import { effectiveHints } from '../../../src/core/hints/hint-registry.js'
import { STANDING_FULL_EVERY, withoutStandingLines } from '../../../src/core/hints/standing-lines.js'
import type { SessionHintState } from '../../../src/core/types.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const N = 'node-garden', BY = `task:${N}` as const, T0 = Date.parse('2026-12-26T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const clock = (min: number) => { vi.setSystemTime(T0 + min * 60_000) }
/** The writing session, as the route gives it. */
const FROM = { sid: '5e55104a-0000-4000-8000-0000000ae501', host: '__local__' }
const card = async (id: string) => (await readThreads(N)).threads.find((t) => t.id === id)!
const pile = async (id: string) => pileOf(await card(id), Date.now())

describe.each([['the JSON files', false], ['the database', true]] as const)('a pile of unread replies, on %s', (_store, onDb) => {
  let id = ''
  /** He asks on the card at `min`, and is answered a minute later. */
  const asks = async (min: number, text: string, answer: string) => {
    clock(min)
    const filed = await fileThreadMessage(N, { text, via: 'follow-up', at: at(min), ...(id ? { threadId: id } : {}) } as never)
    id = filed.thread.id
    clock(min + 1)
    await setThreadAnswers(N, new Map([[(await card(id)).messages.at(-1)!.id, { text: answer, at: at(min + 1) }]]) as never, { said: [{ thread: id, kind: 'answer', text: answer }] as never })
    clock(min + 2)
  }
  /** The unread replies on it after one reply took the place of a pile, and the decision as it was. */
  const summedUp = async (more: object, by: `task:${string}`) => {
    const now = (await pile(id))!
    clock(40); await patchThread(N, id, { reply: 'You asked: How are the beds? Dug, the peas can go in on Monday. You asked: does the fence hold? Yes, two posts are rotten at the foot. You asked: what did the seeds cost? 14 euros; the shop is closed until January 4.', covers: now.newest, ...more } as never, by, FROM, { author: true })
  }
  const replies = async () => { const t = await card(id); return [t.opener, ...t.messages].flatMap((h) => validReplies((h as { replies?: unknown } | undefined)?.replies)) }
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    clock(0); await fsp.mkdir(WALNUT_HOME, { recursive: true })
    await updateConfig(LIVE_THREADS_FLAGS as never); await refreshPromptInputs(); setRequestResponse(true)
    _resetThreadsBackendForTesting(onDb)
    id = ''
    await asks(0, 'How are the beds?', 'Both beds are dug, and the peas can go in on Monday.')
    await asks(10, 'And the fence, does it hold?', 'The fence holds, but two posts are rotten at the foot.')
  })
  afterEach(async () => { _resetThreadsBackendForTesting(undefined); closeThreadsDb(); vi.useRealTimers(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })

  it('two are none, three are, each with its Request; what he read or put aside, and what only tells, does not count', async () => {
    expect(await pile(id)).toBeNull()
    clock(20); await patchThread(N, id, { state: 'working', reply: 'I am looking at the pump now.' }, BY, FROM, { author: true })
    expect((await replies()).filter((r) => !r.acted).length).toBeGreaterThanOrEqual(2)
    expect(await pile(id), 'told').toBeNull()
    await asks(30, 'What did the seeds cost?', 'The seeds cost 14 euros, and the shop is closed until January 4.')
    const now = (await pile(id))!
    expect([now.n, now.newest, now.parts.map((p) => p.at)]).toEqual([3, at(31), [[at(1)], [at(11)], [at(31)]]])
    expect(new Set(now.parts.map((p) => p.req)).size, 'a number each').toBe(3)
    const m = (await card(id)).messages[0] as unknown as { req: number; replies: Array<{ name: string }> }
    clock(40); await patchThread(N, id, { ack_replies: [{ req: m.req, name: m.replies[0]!.name }] } as never, 'human')
    expect(await pile(id), 'one is read').toBeNull()
  })

  it.each([['no state', {}, BY], ['no state, by another task', {}, 'task:node-pond'], ['state needs', { state: 'needs' }, BY], ['state done', { state: 'answered' }, BY], ['state wip', { state: 'working', news: true }, BY]] as const)('one reply that covers them, with %s, leaves that one to read, and a decision that waits keeps its words and choices', async (_name, more, by) => {
    await asks(20, 'What did the seeds cost?', 'The seeds cost 14 euros, and the shop is closed until January 4.')
    clock(30); await patchThread(N, id, { state: 'needs', ask: 'Oak or pine for the posts?', reply: 'Oak or pine for the two posts? Oak lasts longer.', options: [{ label: 'Oak' }, { label: 'Pine' }], user_kind: 'user_own', user_kind_why: 'He asked to choose the wood himself.' } as never, BY, FROM, { author: true })
    const now = (await pile(id))!
    expect(now.n, 'the decision is none of them').toBe(3)
    expect(pileText([now])).toContain(`"covers":"${now.newest}"}`)
    await summedUp({ title: 'Garden: beds, fence and seeds', ...more }, by)
    const left = (await replies()).filter((r) => !r.acted)
    expect([left.length, left.filter((r) => r.kind === 'ask').length]).toEqual([2, 1])
    expect(left.find((r) => r.kind === 'ask')).toMatchObject({ text: 'Oak or pine for the two posts? Oak lasts longer.', choices: [{ label: 'Oak' }, { label: 'Pine' }] })
    expect(left.find((r) => r.kind !== 'ask')!.text).toContain('January 4')
    expect(waitingOnCard(await card(id)).map((w) => [w.ask, w.labels])).toEqual([['Oak or pine for the posts?', ['Oak', 'Pine']]])
    expect([await pile(id), (await card(id)).title]).toEqual([null, 'Garden: beds, fence and seeds'])
  })

  it('none on a card he put aside, nor while a question of his waits there', async () => {
    await asks(20, 'What did the seeds cost?', 'The seeds cost 14 euros, and the shop is closed until January 4.')
    expect((await pile(id))!.n).toBe(3)
    clock(23); await patchThread(N, id, { snooze: at(300) }, 'human')
    expect(await pile(id)).toBeNull()
    clock(24); await patchThread(N, id, { snooze: '' }, 'human')
    expect((await pile(id))!.n).toBe(3)
    clock(25); await fileThreadMessage(N, { text: 'And when do the bulbs go in?', via: 'follow-up', at: at(25), threadId: id } as never)
    expect(await pile(id)).toBeNull()
  })

  it.each(['working', 'pending', 'answered'] as const)('a card that is %s stays so, and its summary is his to read', async (state) => {
    await asks(20, 'What did the seeds cost?', 'The seeds cost 14 euros, and the shop is closed until January 4.')
    clock(24); await patchThread(N, id, { state }, BY, FROM, { author: true })
    await summedUp({}, BY)
    const t = await card(id), left = (await replies()).filter((r) => !r.acted)
    expect([t.state, left.length, status5Of(t as never, Date.now()).thread]).toEqual([state, 1, 'read'])
    const m = t.messages.find((x) => (x as { replies?: unknown[] }).replies?.some((r) => (r as { id?: string }).id === left[0]!.id)) as unknown as { req: number }
    clock(41); await patchThread(N, id, { ack_replies: [{ req: m.req, name: left[0]!.name }] } as never, 'human')
    expect((await card(id)).state).toBe(state)
  })

  it.each(['letter', 'choice'] as const)('on the card of a %s he has not answered, that stays as it was too', async (kind) => {
    const options = [{ id: 'a', label: 'Peas' }, { id: 'b', label: 'Beans' }]
    id = kind === 'letter' ? letterThreadId('lt-1') : choiceThreadId('garden', 'c1')
    clock(20)
    await writeHeldThread(N, id, ((c: never) => (kind === 'letter' ? openLetterThread(c, { letter: { id: 'lt-1', task: N, subject: 'Which seeds?', detail: 'Both are on the bench.', options, createdAt: at(20) }, at: at(20) } as never)
      : openChoiceThread(c, { choice: { board: 'garden', id: 'c1', title: 'Which seeds?', options: options.map((o) => ({ value: o.id, label: o.label })) }, at: at(20) } as never))) as never)
    const before = waitingOnCard(await card(id))
    expect(before.map((w) => w.kind)).toEqual([kind])
    for (const [min, q] of [[21, 'Which is sweeter?'], [24, 'Which is faster?'], [27, 'Which is cheaper?']] as const) await asks(min, q, `The answer to "${q}" is peas, by the packets on the bench.`)
    expect((await pile(id))!.n).toBeGreaterThanOrEqual(3)
    await summedUp({}, BY)
    expect(waitingOnCard(await card(id))).toEqual(before)
  })
})

describe('when a pile is told', () => {
  const made = (id: string, mins: number[], title = id): UnreadPile => ({ id, title, n: mins.length, parts: [{ req: 3, at: mins.map(at) }], newest: at(Math.max(...mins)) })
  const now = T0 + 3_600_000, HOUR = 3_600_000
  const told = (piles: UnreadPile[], key?: string, when = now) => { const x = pilesDue(piles, key, when); return { ids: x?.due.map((p) => p.id) ?? [], key: x?.key ?? key } }

  it('once, then after three more, and a day later while it stands', () => {
    const first = told([made('th-1', [1, 2, 3])])
    expect(first.ids).toEqual(['th-1'])
    expect(told([made('th-1', [1, 2, 3])], first.key).ids).toEqual([])
    expect(told([made('th-1', [1, 2, 3, 4, 5])], first.key).ids, 'two more').toEqual([])
    expect(told([made('th-1', [1, 2, 3, 4, 5, 6])], first.key).ids, 'three more').toEqual(['th-1'])
    expect(told([made('th-1', [7, 8, 9])], first.key).ids, 'a new pile after the first was summed up').toEqual(['th-1'])
    expect(told([made('th-1', [1, 2, 3])], first.key, now + 23 * HOUR).ids).toEqual([])
    const again = told([made('th-1', [1, 2, 3])], first.key, now + 24 * HOUR)
    expect(again.ids).toEqual(['th-1'])
    expect(told([made('th-1', [1, 2, 3])], again.key, now + 25 * HOUR).ids).toEqual([])
  })

  it('at most two cards at a time, the largest first, the others with the next message', () => {
    const all = [made('th-1', [1, 2, 3]), made('th-2', [1, 2, 3, 4, 5]), made('th-3', [1, 2, 3, 4])]
    const first = told(all)
    expect(first.ids).toEqual(['th-2', 'th-3'])
    const second = told(all, first.key)
    expect(second.ids).toEqual(['th-1'])
    expect(told(all, second.key).ids).toEqual([])
  })

  it('names the card, where each reply stands and the call, and quotes no reply', () => {
    const text = pileText([{ ...made('th-1', [1, 2]), title: 'Beds "A"', n: 3, parts: [{ at: [at(0)] }, { req: 7, at: [at(1), at(2)] }] }])
    expect(text).toContain('- th-1 "Beds \\"A\\"", 3 replies: its first post: 1 (12-26 08:00); #7: 2 (12-26 08:01, 12-26 08:02). thread_get {"id":"th-1","unread":true}, then thread_update {"id":"th-1","reply":"...","covers":"2026-12-26T08:02:00.000Z"}')
    expect(text).toContain('on the card below'); expect(pileText([made('th-1', [1]), made('th-2', [1])])).toContain('on each card below')
    // How to write it stands on a line of its own: only a whole line goes short (standing-lines.ts).
    expect(text.split('\n')).toContain(PILE_HOW)
  })

  // 2026-12-30, measured: 6 of 31 cards named on one lead were named again within 30 minutes. A card that stopped being a
  // pile for a while (a question of his waited there) was dropped from the told key when another card was told meanwhile.
  it('a card that is no pile for a while keeps what was told of it: only new replies tell it again', () => {
    const first = told([made('th-1', [1, 2, 3])])
    // A question of his waits on th-1, so it is no pile; th-2 is told meanwhile.
    const second = told([made('th-2', [1, 2, 3])], first.key)
    expect(second.ids).toEqual(['th-2'])
    expect(told([made('th-1', [1, 2, 3, 4]), made('th-2', [1, 2, 3])], second.key).ids, 'its answer is one new reply').toEqual([])
    expect(told([made('th-1', [1, 2, 3, 4, 5, 6]), made('th-2', [1, 2, 3])], second.key).ids, 'three new replies').toEqual(['th-1'])
    // A day on, a card that is no pile is let go: its told time could no longer hold a pile back.
    const later = pilesDue([made('th-2', [1, 2, 3])], second.key, now + 25 * HOUR)!
    expect(later.key).not.toContain('th-1@')
  })
})

describe('how to write the summary goes whole once, then short (a standing line)', () => {
  const hints = effectiveHints(null).filter((h) => h.kind === 'threads-pile')
  const card = (id: string): UnreadPile => ({ id, title: id, n: 3, parts: [{ req: 3, at: [at(1), at(2), at(3)] }], newest: at(3) })
  type Rec = { hintState?: SessionHintState; lastCompactUuid?: string }
  const plan = (ids: string[], record: Rec) => planHints({ hints, target: { sessionId: 's-pile', role: 'lead' }, record: record as never, config: null, threadsHeld: { piles: () => ids.map(card) } as never })
  const after = (record: Rec, p: ReturnType<typeof plan>): Rec => ({ ...record, hintState: advanceHintState(record.hintState, record as never, p.told, { now: Date.now() }) })
  const said = (p: ReturnType<typeof plan>) => p.carried.find((h) => h.kind === 'threads-pile')?.text ?? ''

  it('whole on the first, short on the next, whole after a compaction and every few messages; the cards are always whole', () => {
    const one = plan(['th-a'], {})
    expect(said(one)).toContain(PILE_HOW)
    expect(one.told['line:threads-pile-how']).toBe('whole')
    let rec = after({}, one)
    const two = plan(['th-a', 'th-b'], rec)
    expect(said(two)).toContain(PILE_HOW_SHORT)
    expect(said(two)).not.toContain(PILE_HOW)
    expect(said(two)).toContain('- th-b "th-b", 3 replies')
    expect(two.after.join('\n')).toContain(PILE_HOW_SHORT)
    expect(two.told['line:threads-pile-how']).toBeUndefined()
    rec = { ...after(rec, two), lastCompactUuid: 'compact-1' }
    const three = plan(['th-a', 'th-b', 'th-c'], rec)
    expect(said(three), 'after a compaction').toContain(PILE_HOW)
    rec = after(rec, three)
    expect(said(plan(['th-a', 'th-b', 'th-c', 'th-d'], rec))).toContain(PILE_HOW_SHORT)
    rec = { ...rec, hintState: { ...rec.hintState!, sends: rec.hintState!.sends + STANDING_FULL_EVERY } }
    expect(said(plan(['th-a', 'th-b', 'th-c', 'th-d'], rec)), 'every few messages').toContain(PILE_HOW)
  })

  it('a hint another one on the message covers carried no line: nothing is told of it', () => {
    const pile = hints[0]!, other = { ...pile, kind: 'garden-note', render: () => ({ text: 'The beds are dug.' }) }
    const p = planHints({ hints: [{ ...pile, coveredBy: ['garden-note'] }, other] as never, target: { sessionId: 's-pile', role: 'lead' }, record: {} as never, config: null, threadsHeld: { piles: () => [card('th-a')] } as never })
    expect(p.carried.map((h) => h.kind)).toEqual(['garden-note'])
    expect(Object.keys(p.told).filter((k) => k.startsWith('line:'))).toEqual([])
  })

  it('a pile whose message was taken back unread is told again', () => {
    const rec = after({}, plan(['th-a'], {}))
    expect(said(plan(['th-a'], rec))).toBe('')
    expect(said(plan(['th-a'], { hintState: withoutStandingLines(rec.hintState) }))).toContain(PILE_HOW)
  })

  it('the short form still says the one thing to do, and is much shorter', () => {
    expect(PILE_HOW_SHORT).toMatch(/^Write one there that takes their place/)
    expect(PILE_HOW_SHORT.length * 4).toBeLessThan(PILE_HOW.length)
  })
})
