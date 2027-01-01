/**
 * A move the user's own action caused never waits behind a dot (experiment threads_feed_stable):
 * otherwise a card would vanish on Unsnooze and stand behind a dot above Working until clicked.
 * The user's actions are known where every write of the page passes (web/src/api/
 * own-thread-writes.ts, noted by web/src/api/client.ts `request`), and the feed reads them through
 * the same `free` path as a card the user landed (web/src/components/org/useFeedHold.ts
 * waitingIn, orHisOwn):
 *
 *  - which threads a write names: in its address, in what it sends, in its answer for a write to a
 *    Threads list (the server says which cards it moved), the card of the letter it is addressed
 *    to; nothing for a write that is no thread's, and NEVER every card (the page
 *    makes list and letter writes by itself, such as a read mark on scroll; if one freed every card,
 *    a card another task sends then would be drawn among the visible cards with no dot);
 *  - how long: from the write until OWN_MOVE_MS after its answer;
 *  - on a fake layout: the card the user acted on lands at once at a place where someone else's waits;
 *  - a neighbour that moved in the same commit is not measured by (stayedIn): a card below the view
 *    that goes to the top beside a new card does not make the new card read as below the view.
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import fs from 'node:fs'
import { OWN_MOVE_MS, answerNames, forgetOwnWrites, isListWrite, letterName, noteOwnWrite, onOwnWrite, ownMove, threadsNamed } from '../../web/src/api/own-thread-writes'
import { letterIn, orHisOwn, placeIn, stayedIn, waitingIn, type FeedSections } from '../../web/src/components/org/useFeedHold'

const A = 'th-aaaaaa01', B = 'th-bbbbbb02', N = 'th-cccccc03', Z = 'th-dddddd04'
const card = (id: string): OrgThread => ({ id, title: `Row ${id}`, state: 'answered', createdAt: '2026-12-06T08:00:00.000Z', updatedAt: '2026-12-06T08:00:00.000Z', messages: [] }) as OrgThread

afterEach(() => forgetOwnWrites())

describe('the threads a write of his names (threadsNamed)', () => {
  it('in its address: an Unsnooze, an Acknowledge, an Undo, a reopen, a drag are one PATCH of the thread', () => {
    expect(threadsNamed(`/api/v1/tasks/t-1/threads/${A}`, { snooze: '' })).toEqual([A])
    expect(threadsNamed(`/api/v1/tasks/t-1/threads/${A}/split`, { message: 'tm-1' })).toEqual([A])
  })
  it('an Undo of an agent\'s merge names the card he pressed alone: the thread that comes back waits, so it never pushes that card away', () => {
    const undo = `/api/v1/tasks/t-1/threads/${A}/undo`
    expect(threadsNamed(undo, { kind: 'merge', at: '2026-12-06T08:00:00.000Z', thread: B })).toEqual([A])
    expect(isListWrite(undo)).toBe(false)
  })
  it('in what it sends: a reply, a choice, a merge, a reopen by the organizer', () => {
    expect(threadsNamed('/api/v1/tasks/t-1/threads', { text: 'Net it now', thread: A })).toEqual([A])
    expect(threadsNamed(`/api/v1/tasks/t-1/threads/${A}`, { merge_into: B }).sort()).toEqual([A, B])
  })
  it('a write to a Threads list that names none names no card as it is sent; a write to a letter names that letter\'s card only', () => {
    expect(threadsNamed('/api/v1/org/threads-sweep/undo', { batch: 'b-1' })).toEqual([])
    expect(threadsNamed('/api/v1/org/threads-sweep/start')).toEqual([])
    expect(threadsNamed('/api/v1/tasks/t-1/threads', { text: 'Should the hedge be cut?' })).toEqual([])
    expect(threadsNamed('/api/v1/human-inbox/hl-1/answer', { actionId: 'yes' })).toEqual([letterName('hl-1')])
    expect(threadsNamed('/api/v1/human-inbox/hl-1/read', { read: true })).toEqual([letterName('hl-1')])
    // Its answer is read for the cards it moved: only a write to a list or a letter is.
    for (const p of ['/api/v1/org/threads-sweep/undo', '/api/v1/tasks/t-1/threads', '/api/v1/org/threads-compact/run', '/api/v1/human-inbox/hl-1/answer']) expect(isListWrite(p), p).toBe(true)
    for (const p of ['/api/tasks/t-1', '/api/v1/sessions/s-1/send', '/api/sessions/s-1/side-threads/x/archive']) expect(isListWrite(p), p).toBe(false)
  })
  it('the threads an answer names: its thread, its threads, what it compacted or skipped; never a thread only mentioned in words', () => {
    expect(answerNames({ thread: { id: A, messages: [{ text: `see ${B}` }] } })).toEqual([A])
    expect(answerNames({ batch: 'sb-1', cards: 2, threads: [A, B] }).sort()).toEqual([A, B])
    expect(answerNames({ compacted: [{ thread: A, title: 'Beds' }], skipped: [{ thread: B, why: 'busy' }] }).sort()).toEqual([A, B])
    expect(answerNames({ thread: A })).toEqual([A])
    expect(answerNames({ since: '2026-12-06T08:00:00.000Z' })).toEqual([])
    expect(answerNames({ threads: ['not-a-thread', 7, null] })).toEqual([])
    expect(answerNames(undefined)).toEqual([])
    expect(answerNames('th-aaaaaa01')).toEqual([])
  })
  it('a write that is no thread\'s names nothing', () => {
    expect(threadsNamed('/api/tasks/t-1', { title: 'Beds' })).toEqual([])
    expect(threadsNamed('/api/sessions/s-1/side-threads/x/archive')).toEqual([])
    expect(threadsNamed('/api/v1/sessions/s-1/send', { text: 'the north-facing plot has 12 beds' })).toEqual([])
  })
})

describe('how long a card he acted on is his own move (ownMove)', () => {
  it('from the write until OWN_MOVE_MS after it was noted last, that thread only', () => {
    noteOwnWrite([A], 1_000)
    expect(ownMove(A, 1_000)).toBe(true)
    expect(ownMove(A, 1_000 + OWN_MOVE_MS - 1)).toBe(true)
    expect(ownMove(A, 1_000 + OWN_MOVE_MS)).toBe(false)
    expect(ownMove(B, 1_000)).toBe(false)
    // Its answer came 5 s later: the time runs from the answer.
    noteOwnWrite([A], 6_000)
    expect(ownMove(A, 6_000 + OWN_MOVE_MS - 1)).toBe(true)
  })
  it('no write frees another card: not a list write that names none, not a write to another thread, not a letter\'s', () => {
    // What the page noted before for a list write that names none: it frees nothing now.
    noteOwnWrite(['*'], 1_000)
    noteOwnWrite(threadsNamed('/api/v1/org/threads-sweep/start'), 1_000)
    noteOwnWrite(threadsNamed('/api/v1/human-inbox/hl-1/read', { read: true }), 1_000)
    noteOwnWrite([A], 1_000)
    expect(ownMove(B, 1_000)).toBe(false)
    expect(ownMove(B, 2_000)).toBe(false)
    noteOwnWrite([], 20_000)
    expect(ownMove(A, 20_000)).toBe(false)
    const src = fs.readFileSync(`${process.cwd()}/web/src/api/own-thread-writes.ts`, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
    expect(src, 'no name that stands for every card').not.toMatch(/'\*'|\bALL\b/)
  })
  it('a write to a letter frees the card that holds that letter, and no other', () => {
    noteOwnWrite(threadsNamed('/api/v1/human-inbox/hl-1/answer', { actionId: 'yes' }), 1_000)
    expect(ownMove(A, 2_000, 'hl-1')).toBe(true)
    expect(ownMove(A, 2_000, 'hl-2')).toBe(false)
    expect(ownMove(A, 2_000)).toBe(false)
    expect(ownMove(A, 1_000 + OWN_MOVE_MS, 'hl-1')).toBe(false)
    const lists = sections({ needs: [{ ...card(A), letter: { id: 'hl-1', task: 't-1', options: [] } } as OrgThread, card(B)] })
    expect(letterIn(lists, A)).toBe('hl-1')
    expect(letterIn(lists, B)).toBeUndefined()
    expect(letterIn(null, A)).toBeUndefined()
  })
  it('a write to a list whose answer names the card it made frees that card (his own new thread, a sweep\'s Undo)', () => {
    noteOwnWrite(answerNames({ thread: { id: N } }), 1_000)
    expect(ownMove(N, 2_000)).toBe(true)
    expect(ownMove(B, 2_000)).toBe(false)
  })
  it('each write is told (a card that already waits lands)', () => {
    let told = 0
    const off = onOwnWrite(() => { told++ })
    noteOwnWrite([A])
    noteOwnWrite([])
    off()
    noteOwnWrite([A])
    expect(told).toBe(1)
  })
})

/** A page with these cards at these places (top, bottom), 800 px tall, the list ending at `end`. */
function page(boxes: Record<string, [number, number]>) {
  const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top })
  const el = (id: string) => ({ id, getClientRects: () => [1], getBoundingClientRect: () => rect(...boxes[id]!), hasAttribute: () => false })
  const all = Object.keys(boxes).map(el)
  return {
    parentElement: null,
    children: all,
    querySelector: (s: string) => all.find((e) => s.includes(`"${e.id}"`)) ?? null,
    querySelectorAll: () => all,
  } as unknown as HTMLElement
}
const sections = (lists: Record<string, OrgThread[]>): FeedSections => ({ lists, open: new Set(Object.keys(lists)), startOf: () => null })

describe('on a page: his own move lands at once, someone else\'s waits (waitingIn)', () => {
  const g = globalThis as { window?: unknown; CSS?: unknown }
  const was = { window: g.window, CSS: g.CSS }
  beforeEach(() => { g.window = { innerHeight: 800 }; g.CSS = { escape: (s: string) => s } })
  afterEach(() => { g.window = was.window; g.CSS = was.CSS })
  // Z is a row he sees above the place; A and B stand in Working, in view, below it.
  const root = () => page({ [Z]: [100, 200], [A]: [300, 400], [B]: [410, 510] })
  const drawn = new Map([['waiting', new Set([N])], ['working', new Set([A, B])], ['read', new Set([Z])]])
  const after = sections({ read: [card(Z)], waiting: [], working: [card(N), card(A), card(B)] })

  // He scrolled down, or he types: the feed's rules R1 to R4 decide (the rule of the very top is off).
  const scrolled = () => false
  it('at the very top, typing in no field: the list\'s own rule answers no, so the same card waits at its place behind its dot', () => {
    // The page above is a list in no scrolling box: at its very top, no field focused. No rule is
    // handed in: waitingIn asks the one rule itself (shows-new-at-top.ts), which is off.
    const d = waitingIn(root(), after, drawn, orHisOwn(new Set()))
    expect([...d.waiting.keys()]).toEqual([N])
    expect(d.waiting.get(N)).toEqual({ section: 'working', after: null, before: A })
    expect(d.landed.size).toBe(0)
    // The rule is asked once a commit, and only when a card enters.
    let asked = 0
    waitingIn(root(), after, drawn, orHisOwn(new Set()), () => { asked++; return true })
    expect(asked).toBe(1)
    waitingIn(root(), after, new Map([['waiting', new Set<string>()], ['working', new Set([N, A, B])], ['read', new Set([Z])]]), orHisOwn(new Set()), () => { asked++; return true })
    expect(asked).toBe(1)
  })
  it('a card someone else moved into Working, above cards he sees: it waits at its place', () => {
    const d = waitingIn(root(), after, drawn, orHisOwn(new Set()), scrolled)
    expect([...d.waiting.keys()]).toEqual([N])
    expect(d.waiting.get(N)).toEqual({ section: 'working', after: null, before: A })
  })
  it('the same move after his own write to that card (his Unsnooze): it lands at once, no dot', () => {
    noteOwnWrite(threadsNamed(`/api/v1/tasks/t-1/threads/${N}`, { snooze: '' }))
    const d = waitingIn(root(), after, drawn, orHisOwn(new Set()), scrolled)
    expect(d.waiting.size).toBe(0)
    expect(d.landed.get(N)).toBe('now')
  })
  it('the page marks card A read (a write of its own, no press of his), then another task\'s card arrives within the window: it waits behind its dot', () => {
    // Every write the page makes by itself while he reads: a thread's read mark, a letter's read mark, the sweep's start.
    noteOwnWrite(threadsNamed(`/api/v1/tasks/t-1/threads/${A}`, { ack_answers: [{ id: 'tm-1', at: '2026-12-06T08:00:00.000Z' }] }))
    noteOwnWrite(threadsNamed('/api/v1/human-inbox/hl-9/read', { read: true }))
    noteOwnWrite(threadsNamed('/api/v1/org/threads-sweep/start'))
    noteOwnWrite(answerNames({ since: '2026-12-06T08:00:00.000Z' }))
    const d = waitingIn(root(), after, drawn, orHisOwn(new Set(), undefined, (id) => letterIn(after, id)), scrolled)
    expect([...d.waiting.keys()], 'the new card is not taken for his own move').toEqual([N])
    expect(d.landed.size).toBe(0)
    // At the very top with the list's own rule the same.
    expect([...waitingIn(root(), after, drawn, orHisOwn(new Set())).waiting.keys()]).toEqual([N])
  })
  it('his write on a waiting card that floats over the page (a pop-up) leaves it waiting in the list; its dot still lands it', () => {
    noteOwnWrite([N])
    const sent = () => true, away = (id: string) => id === N
    expect([...waitingIn(root(), after, drawn, orHisOwn(new Set(), undefined, undefined, sent, away), scrolled).waiting.keys()]).toEqual([N])
    expect(waitingIn(root(), after, drawn, orHisOwn(new Set([N]), undefined, undefined, sent, away), scrolled).landed.get(N)).toBe('now')
  })
  it('his write to another card frees only that one; a write long answered frees none', () => {
    noteOwnWrite([A])
    expect([...waitingIn(root(), after, drawn, orHisOwn(new Set()), scrolled).waiting.keys()]).toEqual([N])
    forgetOwnWrites()
    noteOwnWrite([N], 1_000)
    expect([...waitingIn(root(), after, drawn, orHisOwn(new Set(), 1_000 + OWN_MOVE_MS), scrolled).waiting.keys()]).toEqual([N])
  })

  it('a card that went up its section in the same commit is not measured by: the new card waits', () => {
    // A in view, B below the view. One read: N is new and B has new content, so the order is N, B, A.
    const far = page({ [Z]: [100, 200], [A]: [300, 400], [B]: [900, 1000] })
    const both = sections({ read: [card(Z)], working: [card(N), card(B), card(A)] })
    const d = waitingIn(far, both, new Map([['working', new Set([A, B])], ['read', new Set([Z])]]), new Set(), scrolled)
    // By B's old place (897) the new card read as below the view and landed among what he reads.
    expect(d.waiting.get(N)).toEqual({ section: 'working', after: null, before: A })
    expect(d.landed.size).toBe(0)
  })
})

describe('the cards that keep their place (stayedIn)', () => {
  const list = (...ids: string[]) => ids.map(card)
  it('the same order: every card still in the list', () => {
    expect([...stayedIn(list(A, N, B), new Set([A, B, Z]))].sort()).toEqual([A, B])
  })
  it('a card that went ahead of one drawn before it moved; the ones it passed did not', () => {
    expect([...stayedIn(list(B, A), new Set([A, B]))]).toEqual([A])
    expect([...stayedIn(list(Z, A, B), new Set([A, B, Z]))].sort()).toEqual([A, B])
  })
  it('a new card between a moved card and a kept one is placed by the kept one alone', () => {
    const l = list(B, N, A)
    expect(placeIn(l, stayedIn(l, new Set([A, B])), 'working', N)).toEqual({ section: 'working', after: null, before: A })
  })
})
