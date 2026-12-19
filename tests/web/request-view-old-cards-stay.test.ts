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
// A held card's own read (stay-row-read.ts: a thread of a task below the lead's list left is read where it
// lives): the thread as the server last drew it to the list, still there, as a node that holds it answers.
const lastDrawn = new Map<string, unknown>()
vi.mock('../../web/src/api/org-threads', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchOrgThread: async (_node: string, id: string) => lastDrawn.get(id) ?? null }))

const { useOldCards } = await import('../../web/src/components/org/request-view-old-cards')
const { AckFoldContext, AckUndoContext } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS, approvalBox, boxGreyed, cardGreyed, choseWordOf, foldHeld } = await import('../../web/src/components/org/ack-stay')
const { ackAnswersPatch } = await import('../../web/src/components/org/thread-card-ack')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type OldCards = import('../../web/src/components/org/request-view-old-cards').OldCards

const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-garden'
/** The approval drawn on the card he answers. */
const APPROVAL = 'ap-trellis0001'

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
  { how: 'ack', names: ['ack', 'close', 'close:acked', 'patch'], run: (s, t) => s.update(t.id, { close: 'acked' }, 'card-1') },
  { how: 'ack-box', names: ['ack_answers'], run: (s, t) => s.update(t.id, ackAnswersPatch([ackOf(t)]), 'card-1', { box: ackOf(t).id }) },
  { how: 'snooze', names: ['snooze'], run: (s, t) => s.update(t.id, { snooze: iso(600) }, 'card-1') },
  // An approval's answer, as useLeaveCard.ts `approval` sends it: the list's hold first, then the approval's own write.
  { how: 'approve', names: ['approval', 'approve'], run: async (s, t) => { s.approved?.(t.id, 'approve', APPROVAL, false) } },
  { how: 'deny', names: ['deny'], run: async (s, t) => { s.approved?.(t.id, 'deny', APPROVAL, false) } },
  { how: 'stop-asking', names: ['stop-asking'], run: async (s, t) => { s.approved?.(t.id, 'stop-asking', APPROVAL, false) } },
  { how: 'box-words', names: ['boxWords'], run: async (s, t) => { s.heard(t.id, undefined, 'Two coats then', { re: t.messages[0]!.id, seen: ackOf(t) } as never) } },
]

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let out: OldCards | null = null
const update = vi.fn(async () => true)
const heard = vi.fn()
const leave = vi.fn(() => () => {})

/** The Undo a greyed card's label calls (AckStayLabel), as the section provides it. */
let undo: ((id: string, ackId?: string) => void) | null = null
/** His x on a card as the section provides it (thread-fold.tsx useThreadFold calls it). */
let fold: ((id: string, show: () => void) => void) | null = null
function Undo() { undo = useContext(AckUndoContext); fold = useContext(AckFoldContext); return null }
function Harness({ given }: { given: State }) {
  out = useOldCards(given, NODE, [], T0)
  return out.stay.provide(createElement(Undo, null)) as never
}
const stateOf = (threads: Thread[], atOnce: boolean): State => ({ threads, error: null, update, split: async () => true, heard, ...(atOnce ? { leave } : {}) }) as unknown as State
async function draw(threads: Thread[], atOnce: boolean): Promise<void> {
  for (const t of threads) lastDrawn.set(t.id, t)
  const given = stateOf(threads, atOnce)
  await act(async () => { root!.render(createElement(Harness, { given })) })
}
const section = () => out!.threads.map((t) => t.id)
const greyed = (id: string, ack: string) => cardGreyed(out!.stay.greyed, id) || [ack, 'decision', approvalBox(APPROVAL)].some((b) => boxGreyed(out!.stay.greyed, id, b))

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  lastDrawn.clear()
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
    const kinds = new Set([...code.matchAll(/\bleave\??\.(\w+)\(/g)].map((m) => m[1]!).filter((k) => k !== 'failure'))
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
    // Every way of closing a card it patches with (a close the stay does not hold, as 'dropped', would leave at once).
    for (const m of code.matchAll(/\bleave\??\.patch\(\s*\{[^}]*\bclose\s*:\s*'(\w+)'/g)) expect(covered.has(`close:${m[1]}`), `leave.patch({ close: '${m[1]}' }: add a case to PRESSES`).toBe(true)
    // A patch passed on by name is one of the two the cards build (an Acknowledge of the card or of all its
    // boxes, played by 'ack' and 'ack-box'): a new one fails here until it is played (review L1).
    const named = new Set([...code.matchAll(/\bleave\??\.patch\(\s*([A-Za-z_]\w*)\s*[,)]/g)].map((m) => m[1]!))
    expect([...named].sort(), 'a patch a card passes on by name: add a case to PRESSES, then name it here').toEqual(['ackPatch', 'p'])
  })
  it('every answer key of an approval, and none of them writes around the card\'s path', () => {
    const prompts = blankComments(fs.readFileSync('web/src/components/approvals/ApprovalPrompts.tsx', 'utf8'))
    const union = /export type ApprovalPress =([^;]+);/.exec(prompts)?.[1] ?? ''
    const kinds = new Set([...union.matchAll(/'([\w-]+)'/g)].map((m) => m[1]!))
    // Each key hands its write to pressApproval: `pressApproval(press, a, '<how>', () => <the store's answer>(`.
    // The API's own answer too (web/src/api/approvals.ts): a surface calling it directly would skip the card (review L-c).
    const ANSWER = /\b(decideApproval|approveAndStopAsking|answerApproval)\(/g
    const keyed = [...prompts.matchAll(/\bpressApproval\(\s*press,\s*\w+,\s*'([\w-]+)',\s*\(\)\s*=>\s*(?:decideApproval|approveAndStopAsking)\(/g)]
    const keys = keyed.map((m) => m[1]!)
    expect(kinds.size).toBeGreaterThan(1)
    expect(new Set(keys), 'every ApprovalPress has its key').toEqual(kinds)
    for (const k of kinds) expect(covered.has(k), `the approval key '${k}': add a case to PRESSES`).toBe(true)
    // The store's answer is called only as the write a key hands to pressApproval (and inside the store
    // itself), read call by call in every file: a key anywhere that calls it directly would skip the card.
    for (const f of files('web/src').filter((x) => !x.endsWith('/approvals-store.ts') && !x.endsWith('/api/approvals.ts'))) {
      const src = blankComments(fs.readFileSync(f, 'utf8'))
      for (const m of src.matchAll(ANSWER)) {
        const before = src.slice(0, m.index)
        const lead = before.slice(before.lastIndexOf('pressApproval('))
        expect(/^pressApproval\(\s*press,\s*\w+,\s*'[\w-]+',\s*\(\)\s*=>\s*$/.test(lead), `${f}: ${m[1]}( is called around pressApproval`).toBe(true)
      }
    }
  })
  it('an answer given outside the card (the dialog, the corner card) goes through the card it is drawn on', async () => {
    const { pressApproval, takeCardPress } = await import('../../web/src/components/approvals/ApprovalPrompts')
    const a = { id: APPROVAL } as never
    const answer = vi.fn(async () => ({ id: APPROVAL, status: 'approved' }) as never)
    const told = vi.fn()
    const card = vi.fn(() => told)
    // No card holds it: the answer is only written.
    expect(await pressApproval(null, a, 'approve', answer)).toBe(true)
    expect(answer).toHaveBeenCalledTimes(1)
    const undo = takeCardPress(APPROVAL, card)
    await pressApproval(null, a, 'approve', answer)
    expect(card).toHaveBeenCalledWith(a, 'approve')
    expect(told).toHaveBeenCalledWith(true)
    // A key drawn inside a card uses that card's own path.
    const own = vi.fn(() => undefined)
    await pressApproval(own, a, 'approve', answer)
    expect(own).toHaveBeenCalledTimes(1)
    expect(card).toHaveBeenCalledTimes(1)
    undo()
    await pressApproval(null, a, 'approve', answer)
    expect(card).toHaveBeenCalledTimes(1)
    expect(answer).toHaveBeenCalledTimes(4)
  })
  it('the answer is written exactly once by the key itself, whatever the card does (review M-A)', async () => {
    const { pressApproval, takeCardPress } = await import('../../web/src/components/approvals/ApprovalPrompts')
    const a = { id: APPROVAL } as never
    const answer = vi.fn(async () => ({ id: APPROVAL, status: 'denied' }) as never)
    // A card whose hold throws: the Deny goes all the same, once.
    const undo = takeCardPress(APPROVAL, () => { throw new Error('the trellis fell') })
    expect(await pressApproval(null, a, 'deny', answer)).toBe(true)
    expect(answer).toHaveBeenCalledTimes(1)
    undo()
    // One whose hearing of the result throws: once too, and resolved.
    expect(await pressApproval(() => () => { throw new Error('the hose split') }, a, 'deny', answer)).toBe(true)
    expect(answer).toHaveBeenCalledTimes(2)
    // A card never writes it: nothing it is given can send it a second time.
    const card = vi.fn(() => undefined)
    await pressApproval(card, a, 'deny', answer)
    expect(card.mock.calls[0]).toEqual([a, 'deny'])
    expect(answer).toHaveBeenCalledTimes(3)
  })
  it('taken is read from this answer\'s own result, never from a settle heard meanwhile (review M-B)', async () => {
    const { pressApproval } = await import('../../web/src/components/approvals/ApprovalPrompts')
    const a = { id: APPROVAL } as never
    const told = vi.fn()
    const card = () => told
    // His Approve failed (the store resolves null: refused, a 409 after the phone's Deny, the sheet cancelled).
    expect(await pressApproval(card, a, 'approve', async () => null)).toBe(false)
    expect(told).toHaveBeenLastCalledWith(false)
    // The write threw: not taken either.
    expect(await pressApproval(card, a, 'approve', async () => { throw new Error('offline') })).toBe(false)
    expect(told).toHaveBeenLastCalledWith(false)
    // The server holds it denied, not as he answered: not his Approve.
    expect(await pressApproval(card, a, 'approve', async () => ({ id: APPROVAL, status: 'denied' }) as never)).toBe(false)
    expect(told).toHaveBeenLastCalledWith(false)
    expect(await pressApproval(card, a, 'stop-asking', async () => ({ id: APPROVAL, status: 'approved' }) as never)).toBe(true)
    expect(told).toHaveBeenLastCalledWith(true)
  })
  it('two cards that draw the same approval: the one left hears it when the other goes (review L-a)', async () => {
    const { pressApproval, takeCardPress } = await import('../../web/src/components/approvals/ApprovalPrompts')
    const a = { id: APPROVAL } as never
    const answer = async () => ({ id: APPROVAL, status: 'approved' }) as never
    const first = vi.fn(() => undefined)
    const second = vi.fn(() => undefined)
    const undoFirst = takeCardPress(APPROVAL, first)
    const undoSecond = takeCardPress(APPROVAL, second)
    await pressApproval(null, a, 'approve', answer)
    expect(second).toHaveBeenCalledTimes(1)
    undoSecond()
    await pressApproval(null, a, 'approve', answer)
    expect(first).toHaveBeenCalledTimes(1)
    undoFirst()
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
    // A card of a task below (popped): the Undo names its task, so it reaches that record (useAckStay.tsx rowOwner).
    expect(update).toHaveBeenCalledWith(rows[1]!.id, { snooze: '' }, undefined, { undo: true, owner: 'tk-greenhouse01' })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(false)
    expect(section()).toEqual(rows.map((t) => t.id))
  })
})

describe('his answer to an approval on a card still his elsewhere (review M1)', () => {
  it('greys that approval alone while its decision still waits: the card stays live, its choice his', async () => {
    const rows = [card('th-pots0000001', 'pots', false, -5), card('th-bean0000001', 'bean canes', false, -10)]
    waitingNow = new Map(rows.map((t) => [t.id, 1]))
    await draw(rows, false)
    await act(async () => { out!.stay.state.approved?.(rows[1]!.id, 'approve', APPROVAL, false) })
    const m = out!.stay.greyed
    expect(cardGreyed(m, rows[1]!.id), 'the card is not greyed whole').toBe(false)
    expect(boxGreyed(m, rows[1]!.id, approvalBox(APPROVAL)), 'the approval greys').toBe(true)
    // The approval settles: still in the section, in its place.
    waitingNow = new Map([[rows[0]!.id, 1]])
    await draw(rows, false)
    expect(section()).toEqual(rows.map((t) => t.id))
    // His choice on it still works and greys the card whole (nothing else waits now but its unread answer: only its decision).
    await act(async () => { out!.stay.state.hold?.(rows[1]!.id, 'choice', 'Clay pots') })
    expect(greyed(rows[1]!.id, 'decision')).toBe(true)
    expect(choseWordOf(out!.stay.greyed, rows[1]!.id) ?? choseWordOf(out!.stay.greyed, rows[1]!.id, 'decision')).toBe('Chose Clay pots')
  })
  it('greys that approval alone while another approval on the card waits', async () => {
    const quiet = { ...card('th-bean0000001', 'bean canes', false, -10), state: 'working', options: undefined, ask: undefined, messages: [] } as unknown as Thread
    waitingNow = new Map([[quiet.id, 2]])
    await draw([quiet], false)
    await act(async () => { out!.stay.state.approved?.(quiet.id, 'deny', APPROVAL, true) })
    expect(cardGreyed(out!.stay.greyed, quiet.id)).toBe(false)
    expect(boxGreyed(out!.stay.greyed, quiet.id, approvalBox(APPROVAL))).toBe(true)
    expect(out!.stay.greyed.stays.get(quiet.id)?.answered?.get(APPROVAL)).toBe('Denied')
  })
  it('greys the card whole when nothing else on it is his', async () => {
    const quiet = { ...card('th-bean0000001', 'bean canes', false, -10), state: 'working', options: undefined, ask: undefined, messages: [] } as unknown as Thread
    waitingNow = new Map([[quiet.id, 1]])
    await draw([quiet], false)
    await act(async () => { out!.stay.state.approved?.(quiet.id, 'approve', APPROVAL, false) })
    expect(cardGreyed(out!.stay.greyed, quiet.id)).toBe(true)
    expect(choseWordOf(out!.stay.greyed, quiet.id)).toBe('Approved')
  })
})

describe('news on a card he pressed here ends its grey, never its place (review L6)', () => {
  it('the asking session writes on the thread after his Approve: the card is live in its place till the stay ends', async () => {
    const quiet = (id: string, title: string, min: number) => ({ ...card(id, title, false, min), state: 'working', options: undefined, ask: undefined, needsAt: undefined, messages: [] }) as unknown as Thread
    const rows = [quiet('th-pots0000001', 'pots', -5), quiet('th-bean0000001', 'bean canes', -10), quiet('th-hose0000001', 'hose', -20)]
    waitingNow = new Map(rows.map((t) => [t.id, 1]))
    await draw(rows, false)
    const before = section()
    await act(async () => { out!.stay.state.approved?.(rows[1]!.id, 'approve', APPROVAL, false) })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(true)
    // The approval settles and the session that asked writes on the thread: news for him.
    waitingNow = new Map([[rows[0]!.id, 1], [rows[2]!.id, 1]])
    const wrote = { ...rows[1]!, updatedAt: iso(2), reply: 'Trellis is up, tying the beans now.', replyAt: iso(2), by: 'node-garden' } as unknown as Thread
    await draw([rows[0]!, wrote, rows[2]!], false)
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id), 'its grey ends: the news is drawn live').toBe(false)
    expect(section(), 'kept in the section, in its place').toEqual(before)
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
    expect([...section()].sort(), 'gone when the stay ends').toEqual([rows[0]!.id, rows[2]!.id].sort())
  })
})

describe('an approval that comes on a card greyed whole is news (review M-C)', () => {
  it('its grey ends, the card keeps its place in the section, and the stay still ends it', async () => {
    const quiet = (id: string, title: string, min: number) => ({ ...card(id, title, false, min), state: 'working', options: undefined, ask: undefined, needsAt: undefined, messages: [] }) as unknown as Thread
    const rows = [quiet('th-pots0000001', 'pots', -5), quiet('th-bean0000001', 'bean canes', -10), quiet('th-hose0000001', 'hose', -20)]
    waitingNow = new Map(rows.map((t) => [t.id, 1]))
    await draw(rows, false)
    const before = section()
    // The card tells the list what is live on it (ThreadApprovals.tsx).
    await act(async () => { out!.stay.state.approvalsLive?.(rows[1]!.id, [APPROVAL]) })
    await act(async () => { out!.stay.state.approved?.(rows[1]!.id, 'approve', APPROVAL, false) })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(true)
    // Told again under the grey (the card drawn anew): the one he answered is no news.
    await act(async () => { out!.stay.state.approvalsLive?.(rows[1]!.id, [APPROVAL]) })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(true)
    // The first one settles; the server files the thread as no card of the section.
    waitingNow = new Map([[rows[0]!.id, 1], [rows[2]!.id, 1]])
    await draw([rows[0]!, filed(rows[1]!, 'approve'), rows[2]!], false)
    expect(section()).toEqual(before)
    await act(async () => { out!.stay.state.approvalsLive?.(rows[1]!.id, []) })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(true)
    // A second approval comes on it (ThreadApprovals.tsx tells the list).
    waitingNow = new Map(rows.map((t) => [t.id, 1]))
    await act(async () => { out!.stay.state.approvalsLive?.(rows[1]!.id, ['ap-trellis0002']) })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id), 'its grey ends: the new approval is drawn live').toBe(false)
    expect(section(), 'kept in the section, in its place').toEqual(before)
    // His Approve of the new one greys it again, in the same place.
    await act(async () => { out!.stay.state.approved?.(rows[1]!.id, 'approve', 'ap-trellis0002', false) })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(true)
    expect(section()).toEqual(before)
  })
})

describe('his x on an old card greys it in place, folded only when the stay ends (QA 2026-12-10 r3)', () => {
  it('every x a Threads card draws is its fold, which the section holds', () => {
    // A card's x (NoticeClose, or the ask frame's onClose) folds it through useThreadFold, which hands the
    // press to the section's stay (AckFoldContext): a new x wired to anything else fails here.
    const dir = 'web/src/components/org'
    const srcs = fs.readdirSync(dir).filter((f) => /\.tsx$/.test(f)).map((f) => [f, blankComments(fs.readFileSync(`${dir}/${f}`, 'utf8'))] as const)
    let n = 0
    for (const [f, src] of srcs) {
      for (const m of src.matchAll(/onClose(?:=\{|:\s*)([\w.]+)[^\n]*(?:testId="org-thread-close"|closeTestId: 'org-thread-close')/g)) {
        n++
        expect(['fold.fold', 'close'], `${f}: its x calls ${m[1]}`).toContain(m[1])
      }
    }
    expect(n).toBeGreaterThan(1)
    const fold = fs.readFileSync(`${dir}/thread-fold.tsx`, 'utf8')
    expect(fold, 'useThreadFold hands his x to the stay').toMatch(/useContext\(AckFoldContext\)/)
  })
  it('the card stays open, greyed "Folded", in its place, and folds at the stay end; its Undo opens it', async () => {
    const rows = [card('th-pots0000001', 'pots', true, -5), card('th-bean0000001', 'bean canes', true, -10), card('th-hose0000001', 'hose', true, -20)]
    await draw(rows, false)
    const before = section()
    const show = vi.fn()
    await act(async () => { fold!(rows[1]!.id, show) })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id), 'greyed whole').toBe(true)
    expect(foldHeld(out!.stay.greyed, rows[1]!.id), 'drawn open while the stay holds it').toBe(true)
    expect(choseWordOf(out!.stay.greyed, rows[1]!.id)).toBe('Folded')
    expect(update, 'a fold writes nothing').not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS - 1_000) })
    expect(foldHeld(out!.stay.greyed, rows[1]!.id)).toBe(true)
    expect(section()).toEqual(before)
    await act(async () => { vi.advanceTimersByTime(2_000) })
    expect(foldHeld(out!.stay.greyed, rows[1]!.id), 'folded when the stay ends').toBe(false)
    // Again, and his Undo: shown again, live in its place, nothing written.
    await act(async () => { fold!(rows[2]!.id, show) })
    await act(async () => { undo!(rows[2]!.id); await Promise.resolve() })
    expect(show).toHaveBeenCalledTimes(1)
    expect(cardGreyed(out!.stay.greyed, rows[2]!.id)).toBe(false)
    expect(section()).toEqual(before)
    expect(update).not.toHaveBeenCalled()
  })
  it('a list that does not hold folds offers none (the old Threads list folds at once)', () => {
    const src = fs.readFileSync('web/src/components/org/OrgThreads.tsx', 'utf8')
    expect(src).not.toMatch(/useAckStay\([^)]*folds:\s*true/)
    expect(fs.readFileSync('web/src/components/org/request-view-old-cards.tsx', 'utf8')).toMatch(/useAckStay\([^)]*folds:\s*true/)
  })
})

describe('his Undo keeps the card in its place till the stay ends (QA 2026-12-10 r3)', () => {
  it('Snooze: the next read leaves the card out, it stays drawn live in its place, then goes with the stay', async () => {
    const rows = [card('th-pots0000001', 'pots', true, -5), card('th-bean0000001', 'bean canes', true, -10), card('th-hose0000001', 'hose', true, -20)]
    await draw(rows, true)
    const before = section()
    await act(async () => { await out!.stay.state.update(rows[1]!.id, { snooze: iso(600) }, 'card-1') })
    await act(async () => { undo!(rows[1]!.id); await Promise.resolve(); await Promise.resolve() })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id), 'live again').toBe(false)
    // A read that has it still snoozed, then one without it at all: it stays where it was, drawn live.
    await draw([rows[0]!, { ...rows[1]!, snoozed: { until: iso(600), at: iso(1), by: 'human' } } as unknown as Thread, rows[2]!], true)
    expect(section()).toEqual(before)
    await draw([rows[0]!, rows[2]!], true)
    expect(section(), 'kept in its place').toEqual(before)
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
    expect(section(), 'gone when the stay ends').toEqual([rows[0]!.id, rows[2]!.id])
  })
  it('Acknowledge: the server takes the press back, the card is live in its place whatever the next read says', async () => {
    const rows = [card('th-pots0000001', 'pots', true, -5), card('th-bean0000001', 'bean canes', true, -10)]
    const at = iso(1)
    update.mockImplementation((async (_id: string, patch: Record<string, unknown>, _card?: string, o?: { saved?: (t: Thread) => void }) => {
      if (patch.close) o?.saved?.({ ...filed(rows[1]!, 'ack'), ackUndo: [{ at, boxes: [] }] } as unknown as Thread)
      return true
    }) as never)
    await draw(rows, false)
    const before = section()
    await act(async () => { await out!.stay.state.update(rows[1]!.id, { close: 'acked' }, 'card-1') })
    await draw([rows[0]!], false)
    await act(async () => { undo!(rows[1]!.id); await Promise.resolve(); await Promise.resolve() })
    expect(update).toHaveBeenLastCalledWith(rows[1]!.id, { unack: { at } }, undefined, expect.anything())
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id), 'live again').toBe(false)
    expect(section(), 'in its place though the read left it out').toEqual(before)
    update.mockImplementation((async () => true) as never)
  })
})

describe('an approval that comes on a card his press closed, its row gone from the lead\'s list (QA 2026-12-10 r3)', () => {
  it('its grey ends and the card is drawn live in its place, the approval with it', async () => {
    const rows = [card('th-pots0000001', 'pots', true, -5), card('th-bean0000001', 'bean canes', true, -10), card('th-hose0000001', 'hose', true, -20)]
    await draw(rows, false)
    const before = section()
    await act(async () => { out!.stay.state.approvalsLive?.(rows[1]!.id, []) })
    await act(async () => { await out!.stay.state.update(rows[1]!.id, { close: 'acked' }, 'card-1') })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id)).toBe(true)
    // His Acknowledge closed it: a lead's list holds no closed thread of a task below.
    await draw([rows[0]!, rows[2]!], false)
    expect(section()).toEqual(before)
    await act(async () => { out!.stay.state.approvalsLive?.(rows[1]!.id, ['ap-trellis0003']) })
    expect(cardGreyed(out!.stay.greyed, rows[1]!.id), 'its grey ends').toBe(false)
    expect(section(), 'drawn in its place').toEqual(before)
    const drawn = out!.stay.state.threads?.find((t) => t.id === rows[1]!.id)
    expect(drawn && !drawn.closed, 'drawn open, so the approval is drawn on it').toBe(true)
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
    expect(section()).toEqual([rows[0]!.id, rows[2]!.id])
  })
  it('the card reads its approvals among the threads with itself as drawn (ThreadApprovals asDrawn)', async () => {
    const { asDrawn } = await vi.importActual<typeof import('../../web/src/components/approvals/ThreadApprovals')>('../../web/src/components/approvals/ThreadApprovals')
    const a = card('th-pots0000001', 'pots', true, -5)
    const b = card('th-bean0000001', 'bean canes', true, -10)
    const closedB = { ...b, closed: { how: 'acked', at: iso(1), by: 'human' } } as unknown as Thread
    expect(asDrawn([a, closedB], b)).toEqual([a, b])
    expect(asDrawn([a], b)).toEqual([a, b])
  })
})
