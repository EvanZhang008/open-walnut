/**
 * By conversation counts and folds what the List counts and folds: whether a message waits for him is its status (core
 * thread-status5.ts) and nothing else (2026-12-28, a check on real cards: the bar said "18 to acknowledge" over a page with two
 * Acknowledge keys, where the List said 2; more than half of the page was Requests he was through with, each drawn whole).
 * Threads of every shape an older or a newer store holds, from a seed. Made-up orchard words.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { messageStatus, status5Of, statusItemsOf } from '../../src/core/org/thread-status5'
import { drawnGroups, groupThreads } from '../../src/core/org/thread-groups'
import { sharedAnswers } from '../../src/core/org/thread-view'
import { asksByStatus, conversationsOf } from '../../web/src/components/org/conversation-status'
import { eachOf } from '../../web/src/components/org/request-each'
import { besideOwn, ownWords } from '../../web/src/components/org/request-more-answers'
import { serverShows } from '../../web/src/components/org/thread-group-folds'
import { NO_SWEEP, pageSweep } from '../../web/src/components/org/thread-sweep-page-model'
import { boxesIn, byConversation, type Conversation } from '../../web/src/components/org/thread-time-model'
import { countDrawn, needsHimIn, timeNeeds } from '../../web/src/components/org/time-needs'
import { markThreadsReadOnly } from '../../src/core/org/thread-kept'
import { lightCount } from '../../web/src/components/org/useLightBar'
import { threadLists } from '../../web/src/components/org/useThreadLists'
import { MADE_UP_NOW as NOW, madeUpThread, seeded } from '../helpers/made-up-threads'
import { requestSwitches } from '../helpers/request-page'
import { named } from '../../src/core/org/which-message-name.js'

const NOBODY = new Set<string>(), STAYS = new Map()
const at = (min: number) => new Date(NOW - min * 60_000).toISOString()
/** As the server sends a card: its words say which message they are. */
const serve = (raw: object) => { const t = named(raw); return { ...t, status5: status5Of(t as never, NOW) } as unknown as OrgThread & { status5: { messages: Record<string, string> } } }
const SHAPES: OrgThread[] = []
beforeAll(() => {
  requestSwitches(true)
  for (const long of [false, true]) { const random = seeded(28); for (let i = 0; i < 500; i++) SHAPES.push(serve({ ...madeUpThread(random, i, long), id: `th-${long ? 1 : 0}${String(i).padStart(11, '0')}` })) }
})
afterAll(() => requestSwitches(false))

/** The items of By conversation; `joined`: on the lighter card, where a decision stands in its Request. */
const items = (t: OrgThread, joined: boolean): Conversation[] => byConversation([t], NOBODY, NOW, { decision: (x) => ({ stored: x, decides: x.state === 'needs' && !x.closed }), everyAck: true, once: true, status: true, joined })
/** What the bar's two keys say over the List, and over By conversation. */
const count = (t: OrgThread, joined: boolean) => {
  const rows = [t], { listedIds, triageIds } = threadLists(rows, NOW, NOBODY)
  const sweep = pageSweep({ groups: drawnGroups(groupThreads(rows, NOW)), rows, held: () => null, shown: (x) => serverShows(x, listedIds.has(x.id)), shared: sharedAnswers(rows), triage: triageIds }, undefined, NOW)
  const says = (s: typeof sweep) => { const { decide, read } = lightCount({ sweep: s, rows, stays: STAYS, now: NOW }); return { decide, read } }
  return { list: says(sweep), time: says(countDrawn(sweep, timeNeeds(items(t, joined), NOBODY))) }
}
const pieces = (t: OrgThread, c: Conversation) => boxesIn(c).flatMap((b) => { const { before, after } = besideOwn(b); return [...before, ownWords(b), ...after].map((p) => eachOf(t, b, p)) })
const shape = (t: OrgThread) => JSON.stringify({ ...t, status5: undefined }).slice(0, 1500)

describe.each([['the lighter card', true], ['the card of before', false]] as const)('By conversation on %s', (_, joined) => {
  it('counts what the List counts', () => {
    const all = SHAPES.filter((t) => t.id && JSON.stringify(count(t, joined).list) !== JSON.stringify(count(t, joined).time))
    // One shape is known: an earlier note an older store kept beside its messages, in no record of a reply (no write has made any since
    // 2026-12-26). The List draws it unread, By conversation as read.
    const beside = (t: OrgThread) => !!t.replyEarlier && statusItemsOf(t as never).some((x) => !x.reply && messageStatus(x.item, NOW) === 'read')
    expect(all.length, `${all.length} of ${SHAPES.length}`).toBeLessThanOrEqual(1)
    const off = all.filter((t) => !beside(t))
    expect(off.slice(0, 2).map((t) => [count(t, joined), shape(t)])).toEqual([])
    expect(SHAPES.filter((t) => count(t, joined).list.read > 0).length).toBeGreaterThan(200)
  })
  it('an item waits for him only while it has a message to read or a question to answer', () => {
    const off = SHAPES.flatMap((t) => items(t, joined).filter((c) => needsHimIn(c, false) && !c.t.closed && !boxesIn(c).some((b) => b.kind === 'decision') && !pieces(t, c).some((e) => e.acks.length > 0 || e.status === 'decide') && pieces(t, c).every((e) => e.status)).map((c) => [c.id, shape(t)]))
    expect(off.slice(0, 2), `${off.length}`).toEqual([])
  })
  it('nothing he has not read and no question that waits is in an item he is through with', () => {
    let unread = 0, asked = 0
    for (const t of SHAPES) {
      if (t.closed) continue
      const waiting = items(t, joined).filter((c) => needsHimIn(c, false)), says = statusItemsOf(t as never).filter((x) => x.item.author === 'node').map((x) => ({ x, s: messageStatus(x.item, NOW) }))
      const words = waiting.flatMap((c) => boxesIn(c).flatMap((b) => [b.text, ...(b.more ?? []).map((m) => m.text)])).join('\n')
      for (const { x, s } of says) {
        // One shape is known: a first post of the very words an "on it" under a later message of his says is drawn once, as that one.
        const saidAgain = x.reply?.r.from === 'opener' && t.messages.some((m) => m.answer?.interim && m.answer.text === x.reply!.r.text)
        if (s === 'read' && x.reply && !saidAgain) { unread++; expect(waiting.length > 0 && words.replace(/\s+/g, ' ').includes(x.reply.r.text.split('\n')[0]!.replace(/\s+/g, ' ').trim().slice(0, 40)), shape(t)).toBe(true) }
        if (s === 'decide') { asked++; expect(waiting.some((c) => boxesIn(c).some((b) => b.kind === 'decision')), shape(t)).toBe(true) }
      }
    }
    expect([unread > 300, asked > 50]).toEqual([true, true])
  })
})

/** One Request with two answers he acknowledged, on a card the agent closed; `mark`: his message as an older store kept it, its answer never marked read. */
const handled = (more: object = {}) => serve({ id: 'th-0a1b2c3d6e01', title: 'Orchard', titled: true, state: 'answered', createdAt: at(200), updatedAt: at(5), closed: { at: at(5), how: 'done', by: 'node' }, reply: 'The short row is done.', replyAt: at(70), messages: [
  { id: 'tm-0a1b2c3d4f01', at: at(90), text: 'Prune both rows.', via: 'chat', by: 'human', req: 1, round: 'A', asks: 'Both rows', answer: { text: 'The short row is done.', at: at(70) }, replies: [
    { id: 'rp-0a1b2c3d4e01', name: 'A1', at: at(80), filedAt: at(80), kind: 'answer', from: 'answer', placed: true, text: 'The long row is done.', acted: { how: 'ack', at: at(60) } },
    { id: 'rp-0a1b2c3d4e02', name: 'A2', at: at(70), filedAt: at(70), kind: 'answer', from: 'answer', placed: true, text: 'The short row is done.', acted: { how: 'ack', at: at(60) } },
  ] },
], ...more })
it.each([['open', { closed: undefined }], ['closed', {}]] as const)('a Request whose two answers are both handled asks nothing and says so, on a card that is %s', (_, more) => {
  const t = handled(more), [c, ...rest] = items(t, true)
  expect(rest).toEqual([])
  expect([c!.read, needsHimIn(c!, false), boxesIn(c!).map((b) => b.ack ?? null), asksByStatus(conversationsOf(t), c!.b!)]).toEqual([true, false, [null], 'through'])
  expect(count(t, true).time).toEqual({ decide: 0, read: 0 })
})
it('a server that says no status still has one thing for him on a card that asks', () => {
  const sweep = { ...NO_SWEEP, count: { ...NO_SWEEP.count, needs: ['old'] } }
  expect(lightCount({ sweep, rows: [{ id: 'old', messages: [], state: 'answered', createdAt: at(9), updatedAt: at(9), title: 'Orchard' } as never], stays: STAYS, now: NOW })).toMatchObject({ decide: 0, read: 1 })
})

it('an update of one thread has the bar count that thread alone, and says what a count of all would', () => {
  let read = 0
  // An update is a new row; the page is handed its rows read only.
  const row = (t: OrgThread) => { const { messages } = t; return Object.defineProperty({ ...t }, 'messages', { enumerable: true, get: () => { read++; return messages } }) }
  const rows = SHAPES.slice(0, 60).map(row), sweep = { count: { recent: [], older: [], decisions: [], needs: rows.map((t) => t.id) }, order: rows.map((t) => t.id) }
  markThreadsReadOnly(rows)
  const says = (list: readonly OrgThread[], now = NOW) => { read = 0; const { decide, read: reads } = lightCount({ sweep, rows: list, stays: STAYS, now }); return { decide, reads, read } }
  const first = says(rows)
  expect(first.read).toBeGreaterThan(60)
  expect(says([...rows])).toEqual({ ...first, read: 0 })
  const next = rows.map((t, i) => (i === 7 ? row(SHAPES[61]!) : t)).map((t, i) => (i === 7 ? Object.defineProperty(t, 'id', { value: rows[7]!.id }) : t))
  markThreadsReadOnly(next)
  const after = says(next)
  expect(after.read).toBeLessThan(first.read / 10)
  const anew = says(next.map((t) => ({ ...t })))
  expect([after.decide, after.reads]).toEqual([anew.decide, anew.reads])
  // One not handed out read only may be written in place: it is counted each time.
  const loose = rows.map((t) => ({ ...t })), whole = says(loose)
  expect([whole.decide, whole.reads]).toEqual([first.decide, first.reads])
  expect(says(rows, NOW + 60_000).read, 'another minute').toBe(0)
})
