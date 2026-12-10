/**
 * Guard: on the new Threads screen (threads_request_view) every press of his on an old card in the
 * section "From tasks below and approvals" (web/src/components/org/request-view-old-cards.tsx
 * useOldCards) keeps that card in the section, in its place, greyed, for the whole stay, whatever the
 * server files meanwhile, and lets it go only when the stay ends (QA recheck 2026-12-10: his choice
 * took the card out of the section within half a second, to read Waiting far down the list).
 *
 * The class is read from the source: every kind of press a card makes through the one path
 * (useLeaveCard.ts: `leave.words('<how>', ...)`, `leave.patch({ <key>: ... })`, `leave.boxWords(`,
 * `leave.answer(`, `leave.approval(`), every answer key of an approval drawn on a card (ApprovalPrompts.tsx
 * `pressApproval(press, a, '<how>')`, ApprovalPress) and every way of leaving the store knows (thread-left.ts LeaveHow) must have a case
 * in PRESSES, so a new action fails here until it is played. Each case runs with real React on a DOM
 * and the timer on fake clocks, through the store's leave (threads_leave_at_once) and without it.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { blankComments } from '../helpers/source-literals'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))
// Which threads an approval waits on: set by each case (the approvals store is not under test here).
let waitingNow: ReadonlyMap<string, number> = new Map()
vi.mock('../../web/src/components/approvals/ThreadApprovals', () => ({ useWaitingApprovals: () => waitingNow }))

const { useOldCards } = await import('../../web/src/components/org/request-view-old-cards')
const { AckUndoContext } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS, boxGreyed, cardGreyed } = await import('../../web/src/components/org/ack-stay')
const { ackAnswersPatch } = await import('../../web/src/components/org/thread-card-ack')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type OldCards = import('../../web/src/components/org/request-view-old-cards').OldCards

const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-garden'

/** A thread popped up from a task below (`owner`), or the node's own one an approval waits on: waiting on his choice, one answer he has not read. */
function card(id: string, title: string, popped: boolean, min: number): Thread {
  return {
    id, title, state: 'needs', createdAt: iso(-60), updatedAt: iso(min), needsAt: iso(min),
    ask: `Which ${title}?`, options: [{ id: 'o-clay', label: 'Clay pots', recommended: true }, { id: 'o-wood', label: 'Wooden crates' }],
    ...(popped ? { owner: { task_id: 'tk-greenhouse01', title: 'Greenhouse shelves' } } : {}),
    messages: [{ id: `tm-${id.slice(3, 11)}`, at: iso(-40), text: `Is the ${title} ready?`, via: 'chat', answer: { text: `The ${title} needs one more coat.`, at: iso(min) } }],
  } as unknown as Thread
}
/**
 * `t` as the server files a press of his on it: no longer a card of the section (its owner gone, or its
 * approval answered), the node's turn (Waiting), and what the press itself writes (closed, snoozed).
 */
function filed(t: Thread, how: Press['how']): Thread {
  const { owner: _o, ...rest } = t as Thread & { owner?: unknown }
  return {
    ...rest, state: 'waiting', needsAt: undefined, updatedAt: iso(1),
    ...(how === 'ack' ? { closed: { how: 'acked', at: iso(1), by: 'human' } } : {}),
    ...(how === 'snooze' ? { snoozed: { until: iso(600), at: iso(1), by: 'human' } } : {}),
  } as unknown as Thread
}

interface Press {
  /** What the store's way of leaving calls it (LeaveHow), or the patch key / path the press sends. */
  how: 'choice' | 'reply' | 'answer' | 'follow-up' | 'ack' | 'ack-box' | 'snooze' | 'box-words' | 'approve' | 'deny' | 'stop-asking'
  /** The source names it stands for: a `leave.words('<how>'` how, a `leave.patch({ <key>` key, a path kind, a LeaveHow. */
  names: readonly string[]
  run: (s: State, t: Thread) => Promise<unknown>
}
const ackOf = (t: Thread) => ({ id: t.messages[0]!.id, at: t.messages[0]!.answer!.at })
const words = (how: 'choice' | 'reply' | 'answer' | 'follow-up', said: string) => async (s: State, t: Thread) => {
  // As useLeaveCard.ts does: the store's leave when it has one (threads_leave_at_once), else the list's hold.
  if (s.leave) { const settle = s.leave(t.id, how, said, 'card-1'); settle(true, undefined); return }
  s.hold?.(t.id, how, said)
}
/** Every press an old card makes, by what it sends. */
const PRESSES: readonly Press[] = [
  { how: 'choice', names: ['choice', 'words'], run: words('choice', 'Clay pots') },
  { how: 'reply', names: ['reply'], run: words('reply', 'Use the crates from the shed') },
  { how: 'answer', names: ['answer'], run: words('answer', 'Clay pots') },
  { how: 'follow-up', names: ['follow-up'], run: words('follow-up', 'Did the second coat dry?') },
  { how: 'ack', names: ['ack', 'close', 'patch'], run: (s, t) => s.update(t.id, { close: 'acked' }, 'card-1') },
  { how: 'ack-box', names: ['ack_answers'], run: (s, t) => s.update(t.id, ackAnswersPatch([ackOf(t)]), 'card-1', { box: ackOf(t).id }) },
  { how: 'snooze', names: ['snooze'], run: (s, t) => s.update(t.id, { snooze: iso(600) }, 'card-1') },
  // An approval's answer, as useLeaveCard.ts `approval` sends it: the list's hold first, then the approval's own write.
  { how: 'approve', names: ['approval', 'approve'], run: async (s, t) => { s.approved?.(t.id, 'approve') } },
  { how: 'deny', names: ['deny'], run: async (s, t) => { s.approved?.(t.id, 'deny') } },
  { how: 'stop-asking', names: ['stop-asking'], run: async (s, t) => { s.approved?.(t.id, 'stop-asking') } },
  { how: 'box-words', names: ['boxWords'], run: async (s, t) => { s.heard(t.id, undefined, 'Two coats then', { re: t.messages[0]!.id, seen: ackOf(t) } as never) } },
]

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let out: OldCards | null = null
const update = vi.fn(async () => true)
const heard = vi.fn()
const leave = vi.fn(() => () => {})

/** The Undo a greyed card's label calls (AckStayLabel), as the section provides it. */
let undo: ((id: string, ackId?: string) => void) | null = null
function Undo() { undo = useContext(AckUndoContext); return null }
function Harness({ given }: { given: State }) {
  out = useOldCards(given, NODE, [], T0)
  return out.stay.provide(createElement(Undo, null)) as never
}
const stateOf = (threads: Thread[], atOnce: boolean): State => ({ threads, error: null, update, split: async () => true, heard, ...(atOnce ? { leave } : {}) }) as unknown as State
async function draw(threads: Thread[], atOnce: boolean): Promise<void> {
  const given = stateOf(threads, atOnce)
  await act(async () => { root!.render(createElement(Harness, { given })) })
}
const section = () => out!.threads.map((t) => t.id)
const greyed = (id: string, ack: string) => cardGreyed(out!.stay.greyed, id) || boxGreyed(out!.stay.greyed, id, ack) || boxGreyed(out!.stay.greyed, id, 'decision')

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  update.mockClear()
  heard.mockClear()
  leave.mockClear()
  waitingNow = new Map()
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('every press an old card makes is played here', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
  // The new screen's own cards press through useRequestStay, not through the old cards' stay.
  const NEW_SCREEN = /\/request-view-[^/]+$/
  const code = files('web/src').filter((f) => !NEW_SCREEN.test(f)).map((f) => blankComments(fs.readFileSync(f, 'utf8'))).join('\n')
  const covered = new Set(PRESSES.flatMap((p) => p.names))
  it('every path kind of useLeaveCard a card calls', () => {
    const kinds = new Set([...code.matchAll(/\bleave\.(\w+)\(/g)].map((m) => m[1]!).filter((k) => k !== 'failure'))
    expect(kinds.size).toBeGreaterThan(2)
    for (const k of kinds) expect(covered.has(k), `leave.${k}( is a press of a card: add a case to PRESSES`).toBe(true)
  })
  it('every how a card sends its words with', () => {
    const hows = new Set([...code.matchAll(/\bleave\.words\(\s*'([\w-]+)'/g)].map((m) => m[1]!))
    // The two hows a reply below sends through one function (PoppedThreadCard.tsx reply(how)).
    for (const m of code.matchAll(/\breply\('([\w-]+)'\)/g)) hows.add(m[1]!)
    expect(hows.size).toBeGreaterThan(1)
    for (const h of hows) expect(covered.has(h), `leave.words('${h}': add a case to PRESSES`).toBe(true)
  })
  it('every key a card patches its thread with', () => {
    const keys = new Set([...code.matchAll(/\bleave\.patch\(\s*\{\s*(\w+)\s*:/g)].map((m) => m[1]!))
    if (/\bleave\.patch\(\s*ackAnswersPatch\(/.test(code)) keys.add('ack_answers')
    expect(keys.size).toBeGreaterThan(1)
    for (const k of keys) expect(covered.has(k), `leave.patch({ ${k}: add a case to PRESSES`).toBe(true)
  })
  it('every answer key of an approval, and none of them writes around the card\'s path', () => {
    const prompts = blankComments(fs.readFileSync('web/src/components/approvals/ApprovalPrompts.tsx', 'utf8'))
    const union = /export type ApprovalPress =([^;]+);/.exec(prompts)?.[1] ?? ''
    const kinds = new Set([...union.matchAll(/'([\w-]+)'/g)].map((m) => m[1]!))
    // Each key hands its write to pressApproval: `pressApproval(press, a, '<how>', () => <the store's answer>(`.
    const ANSWER = /\b(decideApproval|approveAndStopAsking)\(/g
    const keyed = [...prompts.matchAll(/\bpressApproval\(\s*press,\s*\w+,\s*'([\w-]+)',\s*\(\)\s*=>\s*(?:decideApproval|approveAndStopAsking)\(/g)]
    const keys = keyed.map((m) => m[1]!)
    expect(kinds.size).toBeGreaterThan(1)
    expect(new Set(keys), 'every ApprovalPress has its key').toEqual(kinds)
    for (const k of kinds) expect(covered.has(k), `the approval key '${k}': add a case to PRESSES`).toBe(true)
    // The store's answer is called only from those keys (and inside the store itself): a key that calls it directly would skip the card.
    const direct = [...code.matchAll(ANSWER)].length
    const store = blankComments(fs.readFileSync('web/src/components/approvals/approvals-store.ts', 'utf8'))
    const inStore = [...store.matchAll(ANSWER)].length
    expect(direct, 'decideApproval / approveAndStopAsking called outside pressApproval').toBe(inStore + keyed.length)
  })
  it('every way of leaving the store knows (thread-left.ts LeaveHow)', () => {
    const src = fs.readFileSync('web/src/components/org/thread-left.ts', 'utf8')
    const union = /export type LeaveHow =([^;]+);/.exec(src)?.[1] ?? ''
    const hows = [...union.matchAll(/'([\w-]+)'/g)].map((m) => m[1]!)
    expect(hows.length).toBeGreaterThan(3)
    for (const h of hows) expect(covered.has(h), `LeaveHow '${h}': add a case to PRESSES`).toBe(true)
  })
})

for (const atOnce of [true, false]) {
  for (const kind of ['popped', 'approval'] as const) {
    describe(`${kind === 'popped' ? 'a thread of a task below' : 'a thread an approval waits on'}, ${atOnce ? 'through the store\'s leave' : 'the list\'s hold'}`, () => {
      it.each(PRESSES.map((p) => [p.how, p] as const))('%s keeps the card in its place, greyed, till the stay ends', async (_how, press) => {
        const popped = kind === 'popped'
        // Three cards in the section; he presses the middle one.
        const rows = [card('th-pots0000001', 'pots', popped, -5), card('th-bean0000001', 'bean canes', popped, -10), card('th-hose0000001', 'hose', popped, -20)]
        const [, mid] = rows
        if (!popped) waitingNow = new Map(rows.map((t) => [t.id, 1]))
        await draw(rows, atOnce)
        const before = section()
        expect(before).toEqual(rows.map((t) => t.id))
        await act(async () => { await press.run(out!.stay.state, mid!) })
        // The server files it: no longer a card of the section, the node's turn.
        if (!popped) waitingNow = new Map([[rows[0]!.id, 1], [rows[2]!.id, 1]])
        await draw([rows[0]!, filed(mid!, press.how), rows[2]!], atOnce)
        expect(section(), 'kept in the section, in its place').toEqual(before)
        expect(greyed(mid!.id, ackOf(mid!).id), 'greyed in place').toBe(true)
        // Never handed to the store to take away in his frame.
        for (const c of [...update.mock.calls, ...leave.mock.calls] as unknown[][]) if (c[0] === mid!.id) expect(c.includes('card-1'), `${press.how}: the card is not passed on`).toBe(false)
        await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS - 1_000) })
        expect(section(), 'still there near the end of the stay').toEqual(before)
        await act(async () => { vi.advanceTimersByTime(2_000) })
        expect(section(), 'gone when the stay ends').toEqual([rows[0]!.id, rows[2]!.id])
      })
    })
  }
}

describe('his Undo of a Snooze held here', () => {
  it('takes the snooze off and puts the card back live in its place', async () => {
    const rows = [card('th-pots0000001', 'pots', true, -5), card('th-bean0000001', 'bean canes', true, -10)]
    await draw(rows, true)
    await act(async () => { await out!.stay.state.update(rows[1]!.id, { snooze: iso(600) }, 'card-1') })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(true)
    update.mockClear()
    await act(async () => { undo!(rows[1]!.id); await Promise.resolve() })
    expect(update).toHaveBeenCalledWith(rows[1]!.id, { snooze: '' })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(false)
    expect(section()).toEqual(rows.map((t) => t.id))
  })
})
