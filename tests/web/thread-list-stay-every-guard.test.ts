/**
 * Guard: on the Threads list (web/src/components/org/OrgThreads.tsx, the screen with
 * threads_request_view off) his Follow up and his Snooze grey the card in place for the whole stay and
 * let it go only when the stay ends, as his Acknowledge does (the user, 2026-12-10: every card he acted
 * on stays where it is, greyed, the list not jumping). Both lists that draw thread cards hold every
 * press through the one option of the stay keeper (useAckStay `every`), never a second path.
 *
 * Read from the source: every call of useAckStay in web/src is classed below, and each Threads list
 * passes `every: true`; a new caller fails here until it is classed. Then the two keys `every` adds
 * are played with real React on a DOM and the timer on fake clocks, through the store's leave
 * (threads_leave_at_once) and without it, with the option as the list passes it and without it (so the
 * case shows what the option does). Snooze's Undo brings the card back live. Invented garden data.
 * The sibling over every press on the new screen's old cards: request-view-old-cards-stay.test.ts.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { blankComments } from '../helpers/source-literals'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))

const { useAckStay, AckUndoContext } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS, cardGreyed } = await import('../../web/src/components/org/ack-stay')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type AckStayList = import('../../web/src/components/org/useAckStay').AckStayList
type AckStayOpts = import('../../web/src/components/org/useAckStay').AckStayOpts

/** Every caller of useAckStay: whether it is a Threads list (each one holds every press) and why not. */
const CALLERS: Record<string, { list: true } | { list: false; why: string }> = {
  'web/src/components/org/OrgThreads.tsx': { list: true },
  'web/src/components/org/request-view-old-cards.tsx': { list: true },
  'web/src/components/actions/SessionActionStrip.tsx': { list: false, why: 'the one card above a chat, not a Threads list' },
}

describe('every Threads list holds every press of his', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
  const calls = files('web/src')
    .filter((f) => !f.endsWith('/useAckStay.tsx'))
    .flatMap((f) => [...blankComments(fs.readFileSync(f, 'utf8')).matchAll(/\buseAckStay\(([^;]*)\);/g)].map((m) => ({ f, args: m[1]! })))
  it('every caller is classed', () => {
    expect(calls.length).toBeGreaterThan(2)
    expect([...new Set(calls.map((c) => c.f))].sort(), 'a new useAckStay caller: class it in CALLERS').toEqual(Object.keys(CALLERS).sort())
  })
  it('each Threads list passes every: true (its Follow up and Snooze grey in place too)', () => {
    for (const c of calls) {
      if (!CALLERS[c.f]?.list) continue
      expect(/\{[^}]*\bevery:\s*true\b/.test(c.args), `${c.f}: useAckStay(${c.args.slice(0, 80)}...) must pass every: true`).toBe(true)
    }
  })
})

const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-orchard'
/** The node's own thread waiting on him, one answer he has not read: as the Threads list draws it in Needs you. */
function needs(id: string, title: string, min: number): Thread {
  return {
    id, title, state: 'needs', createdAt: iso(-60), updatedAt: iso(min), needsAt: iso(min), ask: `Prune the ${title} now?`,
    messages: [{ id: `tm-${id.slice(3, 11)}`, at: iso(-40), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} has two dead limbs.`, at: iso(min) } }],
  } as unknown as Thread
}
/** As the server files the press: his Follow up makes it the node's turn; his Snooze puts it aside. */
function filed(t: Thread, how: 'follow-up' | 'snooze'): Thread {
  return {
    ...t, state: how === 'snooze' ? t.state : 'working', updatedAt: iso(1),
    ...(how === 'snooze' ? { snoozed: { until: iso(600), at: iso(1), by: 'human' } } : { needsAt: undefined, messages: [...t.messages, { id: 'tm-0f0his01', at: iso(1), text: 'Did the frost get the buds?', via: 'follow-up' }] }),
  } as unknown as Thread
}

interface Key { how: 'follow-up' | 'snooze'; run: (s: State, t: Thread) => Promise<unknown> }
const KEYS: readonly Key[] = [
  // As useLeaveCard.ts sends his Follow up: the store's leave when it has one (threads_leave_at_once), else the list's hold.
  { how: 'follow-up', run: async (s, t) => { if (s.leave) { s.leave(t.id, 'follow-up', 'Did the frost get the buds?', 'card-1')(true, undefined); return } s.hold?.(t.id, 'follow-up', 'Did the frost get the buds?') } },
  { how: 'snooze', run: (s, t) => s.update(t.id, { snooze: iso(600) }, 'card-1') },
]

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let out: AckStayList | null = null
let undo: ((id: string, ackId?: string) => void) | null = null
const update = vi.fn(async () => true)
const heard = vi.fn()
const leave = vi.fn(() => () => {})
function Undo() { undo = useContext(AckUndoContext); return null }
function Harness({ given, opts }: { given: State; opts: AckStayOpts | undefined }) {
  out = useAckStay(given, NODE, opts)
  return out.provide(createElement(Undo, null)) as never
}
const stateOf = (threads: Thread[], atOnce: boolean): State => ({ threads, error: null, update, split: async () => true, heard, ...(atOnce ? { leave } : {}) }) as unknown as State
async function draw(threads: Thread[], atOnce: boolean, opts: AckStayOpts | undefined): Promise<void> {
  await act(async () => { root!.render(createElement(Harness, { given: stateOf(threads, atOnce), opts })) })
}
const drawn = (id: string) => out!.state.threads!.find((t) => t.id === id)!
/** The option as the Threads list passes it (OrgThreads.tsx; its `seen` is the cards it drew open). */
const LIST: AckStayOpts = { every: true, seen: () => true }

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
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
  document.body.innerHTML = ''
})

for (const atOnce of [true, false]) {
  describe(`the Threads list, ${atOnce ? 'through the store\'s leave' : 'the list\'s hold'}`, () => {
    it.each(KEYS.map((k) => [k.how, k] as const))('%s greys the card in place, drawn as at his press, till the stay ends', async (_how, key) => {
      const rows = [needs('th-apple000001', 'apple tree', -5), needs('th-pear0000001', 'pear tree', -10), needs('th-plum0000001', 'plum tree', -20)]
      const mid = rows[1]!
      await draw(rows, atOnce, LIST)
      await act(async () => { await key.run(out!.state, mid) })
      // The server files it: the node's turn, or put aside till later.
      await draw([rows[0]!, filed(mid, key.how), rows[2]!], atOnce, LIST)
      expect(cardGreyed(out!.greyed, mid.id), 'greyed in place').toBe(true)
      // Drawn as at his press: in Needs you, not put aside, so no group takes it away meanwhile.
      expect(drawn(mid.id).state).toBe('needs')
      expect(drawn(mid.id).snoozed).toBeUndefined()
      expect(out!.state.threads!.map((t) => t.id), 'in its place').toEqual(rows.map((t) => t.id))
      // Never handed to the store to take away in his frame.
      for (const c of [...update.mock.calls, ...leave.mock.calls] as unknown[][]) if (c[0] === mid.id) expect(c.includes('card-1'), `${key.how}: the card is not passed on`).toBe(false)
      await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS - 1_000) })
      expect(cardGreyed(out!.greyed, mid.id), 'still greyed near the end of the stay').toBe(true)
      await act(async () => { vi.advanceTimersByTime(2_000) })
      // The stay ended: drawn as the server filed it, so the list lets it go.
      expect(cardGreyed(out!.greyed, mid.id)).toBe(false)
      expect(key.how === 'snooze' ? !!drawn(mid.id).snoozed : drawn(mid.id).state === 'working', 'drawn as filed once the stay ends').toBe(true)
    })
    it.each(KEYS.map((k) => [k.how, k] as const))('without the option, %s is not held (what `every` adds)', async (_how, key) => {
      const rows = [needs('th-apple000001', 'apple tree', -5), needs('th-pear0000001', 'pear tree', -10)]
      await draw(rows, atOnce, { seen: () => true })
      await act(async () => { await key.run(out!.state, rows[1]!) })
      expect(cardGreyed(out!.greyed, rows[1]!.id)).toBe(false)
    })
  })
}

describe('his Undo of a Snooze on the Threads list', () => {
  it('takes the snooze off and puts the card back live in its place', async () => {
    const rows = [needs('th-apple000001', 'apple tree', -5), needs('th-pear0000001', 'pear tree', -10)]
    await draw(rows, true, LIST)
    await act(async () => { await out!.state.update(rows[1]!.id, { snooze: iso(600) }, 'card-1') })
    await draw([rows[0]!, filed(rows[1]!, 'snooze')], true, LIST)
    expect(cardGreyed(out!.greyed, rows[1]!.id)).toBe(true)
    update.mockClear()
    await act(async () => { undo!(rows[1]!.id); await Promise.resolve() })
    expect(update).toHaveBeenCalledWith(rows[1]!.id, { snooze: '' })
    expect(cardGreyed(out!.greyed, rows[1]!.id), 'live again').toBe(false)
    expect(out!.state.threads!.map((t) => t.id)).toEqual(rows.map((t) => t.id))
  })
})
