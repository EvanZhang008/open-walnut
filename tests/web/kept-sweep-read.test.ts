/**
 * What the list's counts read of a card is kept with its row (the sweep: web/src/components/org/kept-sweep-read.ts; the lighter
 * bar's keys: thread-pressed.ts asksLeft with nothing pressed): it gives what a fresh reading gives, whatever changed between two
 * readings of the same rows.
 *
 *   1. Every third of the generated shapes of a thread (thread-shapes.ts), and a row for each switch the reading goes by that reads
 *      differently by it, read again after each switch is turned, with the others off and with them on; after the clock moved past a joined message's check and an answer's snooze; and after an answer is
 *      shared with another thread, or no longer. Each step reads the rows of the step before, so one kept too long shows.
 *   2. A row that replaced another is read by its own; a thread nobody handed out read only (its writer may still change it) is
 *      read fresh each time.
 *
 * The work this saves is counted on the page's own list in kept-sweep-read-work.test.ts. Nothing is mocked. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { JOIN_CHECK_MS, setAnswerReplacedRead, setChoiceReadsRead, setEachMessageRead, setHeldReadRecorded, setHoldingAckRead, setReadsNothingRead, type ViewMessage } from '../../src/core/org/thread-view'
import { setWorkingByTaskRead } from '../../src/core/org/thread-at-work'
import { setStatusReads } from '../../src/core/org/reads-nothing'
import { markThreadsReadOnly } from '../../src/core/org/thread-kept'
import { HELD_READ_BY_HIM_FROM } from '../../src/core/org/thread-answer-facts'
import { sweepRead } from '../../src/core/org/thread-sweep'
import { keptSweepRead } from '../../web/src/components/org/kept-sweep-read'
import { asksLeft } from '../../web/src/components/org/thread-pressed'
import { corrected, get } from '../helpers/said-replaced-shapes'
import { LONG, MOMENT, NOW, T0, T1, T2, shapes, type T } from './thread-shapes'

/** The switches handed in to the files the reading is made of, as the page hands them in (web *-switch.ts). */
const sw = { nothing: false, replaced: false, choice: false, each: false, status: false, byTask: false, holding: false, held: false }
const names = Object.keys(sw) as Array<keyof typeof sw>
const all = (on: boolean) => { for (const k of names) sw[k] = on }
beforeAll(() => {
  setReadsNothingRead(() => sw.nothing); setAnswerReplacedRead(() => sw.replaced); setChoiceReadsRead(() => sw.choice); setEachMessageRead(() => sw.each)
  setStatusReads(() => sw.status); setWorkingByTaskRead(() => sw.byTask)
  setHoldingAckRead(() => (sw.holding ? MOMENT : undefined)); setHeldReadRecorded(() => (sw.held ? MOMENT : undefined))
})
afterAll(() => all(false))

const joined = (id: string, at: number): ViewMessage => ({ id, at: new Date(at).toISOString(), text: `Joined words ${id}`, via: 'chat', joined: 'recent', answer: { text: 'The joined bed is watered.', at: new Date(at + 60_000).toISOString(), part: true } } as ViewMessage)
const row = (id: string, more: object): T => ({ id, title: 'The greenhouse heater', createdAt: T0, updatedAt: T2, ...more }) as unknown as T
/** For each switch the reading goes by, a row that reads differently by it. */
const BY: Partial<Record<keyof typeof sw, T>> = {
  // An answer a later reply corrected: history, with the reply as the card.
  nothing: { ...get(corrected()), id: 'by-nothing' } as unknown as T,
  replaced: { ...get(corrected()), id: 'by-replaced' } as unknown as T,
  // The decision's words said under two messages of his: with the box read by his choice, the older one is an answer to read.
  choice: row('by-choice', { state: 'needs', ask: 'Gas or electric?', askId: 'q1', needsAt: T2, messages: [
    { id: 'tm-1', at: T0, text: 'Heat the greenhouse', via: 'chat', readsNothing: true, answer: { text: 'Both heaters fit.', at: T1, part: true } },
    { id: 'tm-2', at: T1, text: 'Heat the shed too', via: 'chat', readsNothing: true, answer: { text: 'Both heaters fit.', at: T2, part: true } }] }),
  // The question asked as a message of its own: each message drawn by itself, the answer beside it is no part of the decision.
  each: row('by-each', { state: 'needs', askId: 'q1', needsAt: T2, messages: [
    { id: 'tm-1', at: T0, text: 'Heat the greenhouse', via: 'chat', readsNothing: true, answer: { text: 'Both heaters fit.', at: T1, part: true }, replies: [{ id: 'rp-1', name: 'A1', kind: 'ask', askId: 'q1', text: 'Gas or electric?', at: T2 }] }] }),
  holding: row('by-holding', { state: 'working', messages: [{ id: 'tm-1', at: T0, text: 'Where do the tomatoes go?', via: 'chat', readsNothing: true, answer: { text: LONG, at: T1, part: true, interim: true } }] }),
  // Holding words from after the switch came on and before the moment its rule counts from where none is recorded; the node marked them known.
  held: row('by-held', { state: 'working', known: { through: 'tm-1', at: T0, by: 'node' }, messages: [
    { id: 'tm-1', at: '2026-12-05T09:00:00.000Z', text: 'Where do the tomatoes go?', via: 'chat', readsNothing: true, answer: { text: LONG, at: '2026-12-05T09:01:00.000Z', part: true, interim: true } }] }),
}
/** Handed in to files the reading reaches, and read for a thread's group and status alone: no part of what a kept one is of. */
const NOT_BY = ['status', 'byTask'] as const

/** A third of the shapes, some with messages that join it, each at its own time. */
const rows = (): T[] => {
  const them = shapes().filter((_, i) => i % 3 === 0).map(({ name, t }, i) => ({ ...t, id: `th-${name}`, ...(i % 5 ? {} : { messages: [...t.messages, joined('tm-j1', NOW - 3_600_000), joined('tm-j2', NOW)] }) }) as T)
  markThreadsReadOnly(them as never)
  return them
}
const NONE: ReadonlySet<string> = new Set()

/** The kept reading of every row beside one worked out of a copy, which nothing kept was made of. The rows that read differently from `was`. */
function same(them: readonly T[], now: number, shared: ReadonlySet<string>, step: string, was: string[]): string[] {
  const moved: string[] = []
  them.forEach((t, i) => {
    const out = JSON.stringify([keptSweepRead(t as never, now, shared), asksLeft(t as never, [], now)])
    const fresh = JSON.stringify([sweepRead({ ...t } as never, now, shared), asksLeft({ ...t } as never, [], now)])
    if (out !== fresh) expect(JSON.parse(out), `${step}: ${t.id}`).toEqual(JSON.parse(fresh))
    if (was[i] !== out) moved.push(t.id)
    was[i] = out
  })
  return moved
}

describe('the kept reading is the fresh one', () => {
  for (const base of [false, true]) it(`as each switch is turned, the others ${base ? 'on' : 'off'}`, () => {
    all(base)
    expect(Object.keys(BY).concat(NOT_BY).sort(), 'every switch has its row').toEqual([...names].sort())
    expect(Date.parse(HELD_READ_BY_HIM_FROM), 'the held row stands between the two moments').toBeGreaterThan(Date.parse('2026-12-05T09:01:00.000Z'))
    const them = [...rows(), ...Object.values(BY).map((t) => ({ ...t }))], was: string[] = []
    markThreadsReadOnly(them as never)
    same(them, NOW, NONE, 'first', was)
    for (const k of names) for (const on of [!base, base]) {
      sw[k] = on
      const moved = same(them, NOW, NONE, `${k} ${on}`, was)
      if ((NOT_BY as readonly string[]).includes(k)) expect(moved, `${k} is read now: a kept reading has to be of it (kept-sweep-read.ts)`).toEqual([])
      // Three of them count only with another on: a correction with the reply as the card, the moment of holding words with those.
      else if (base || !['nothing', 'replaced', 'held'].includes(k)) expect(moved, `${k} ${on} changes what is read of its row`).toContain(`by-${k}`)
    }
  })

  for (const base of [false, true]) it(`as the clock moves and answers are shared, the switches ${base ? 'on' : 'off'}`, () => {
    all(base)
    const them = rows(), was: string[] = []
    same(them, NOW, NONE, 'first', was)
    const steps: Array<[string, number, ReadonlySet<string>]> = [
      ['the second message shared', NOW, new Set(['tm-q2'])], ['the first shared', NOW, new Set(['tm-q1'])], ['both shared', NOW, new Set(['tm-q1', 'tm-q2'])],
      ['another card\'s shared', NOW, new Set(['tm-elsewhere'])], ['none shared', NOW, NONE],
      ['one joined message past its check', NOW - 3_600_000 + JOIN_CHECK_MS + 1, NONE], ['both past it', NOW + JOIN_CHECK_MS + 1, NONE], ['the clock back', NOW, NONE],
    ]
    const moved = steps.map(([step, now, shared]) => same(them, now, shared, step, was))
    expect(moved[0]!.length, 'a shared answer changes what is read').toBeGreaterThan(0)
    expect(moved[5]!.length + moved[6]!.length, 'a joined message past its check changes what is read').toBeGreaterThan(0)
  })

  it('of a row that replaced another, and of one still being written', () => {
    all(false)
    const t = { ...shapes().find((x) => x.name === 'answered/result/unread/chat/none/-')!.t }
    markThreadsReadOnly([t] as never)
    expect(keptSweepRead(t as never, NOW, NONE).unseen.map((u) => u.id)).toEqual(['tm-q1'])
    const read = { ...t, messages: t.messages.map((m) => ({ ...m, readAt: T2 })) }
    markThreadsReadOnly([read] as never)
    expect(keptSweepRead(read as never, NOW, NONE).unseen).toEqual([])
    const open = { ...t, messages: [...t.messages] }
    expect(keptSweepRead(open as never, NOW, NONE).unseen.map((u) => u.id)).toEqual(['tm-q1'])
    open.messages[0] = { ...open.messages[0]!, readAt: T2 }
    expect(keptSweepRead(open as never, NOW, NONE).unseen, 'written in place').toEqual([])
  })

  it('by the clock it is given alone, the machine\'s set back since', () => {
    all(false)
    const t = { ...row('th-clock', { state: 'answered', messages: [joined('tm-j1', NOW - JOIN_CHECK_MS)] }) }
    markThreadsReadOnly([t] as never)
    vi.useFakeTimers({ now: NOW - 5_000, toFake: ['Date'] })
    try {
      // Its check ran out by the page's clock, not yet by the machine's.
      expect(keptSweepRead(t as never, NOW + 10, NONE).unseen.map((u) => u.id)).toEqual(['tm-j1'])
      vi.setSystemTime(NOW + 60_000)
      expect(keptSweepRead(t as never, NOW + 60_000, NONE).unseen.map((u) => u.id)).toEqual(['tm-j1'])
    } finally { vi.useRealTimers() }
  })

  it('of what a card asks of him: an answer put aside till its time, and one he pressed', () => {
    all(true)
    const until = new Date(NOW + 60_000).toISOString()
    const reply = (id: string, more = {}) => ({ id, name: id, from: 'summary', kind: 'answer', placed: true, by: 'task-beds', filedAt: T2, text: `Words of ${id}`, at: T2, ...more })
    const t = { id: 'th-asks', title: 'The herb bed', state: 'answered', createdAt: T2, updatedAt: T2, requestCount: 1,
      messages: [{ id: 'tm-q1', at: T2, text: 'What grows in the shade?', via: 'chat', req: 1, replies: [reply('r1', { req: 1, n: 1 }), reply('r2', { req: 1, n: 2, snoozed: { at: T2, until, by: 'human' } })] }] }
    markThreadsReadOnly([t] as never)
    const asks = (now: number, pressed: Parameters<typeof asksLeft>[1] = []) => {
      const kept = asksLeft(t as never, pressed, now)
      expect(kept).toEqual(asksLeft({ ...t } as never, pressed, now))
      return kept.read
    }
    const before = asks(NOW), after = asks(NOW + 120_000)
    expect(after, 'the snooze is over').toBe(before + 1)
    expect(asks(NOW), 'and before it again').toBe(before)
    expect(asks(NOW, [{ id: 'tm-q1' }]), 'his press counts at once').toBe(0)
    expect(asks(NOW), 'and is not kept').toBe(before)
  })
})
