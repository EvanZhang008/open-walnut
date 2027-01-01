/**
 * The head of a card says what his Acknowledge leaves on it from the press on, before the server has answered
 * (web/src/components/org/ConversationStatus.tsx useHeadStatus; thread-pressed.ts leftOnPress): his Acknowledge of the
 * last unread message, or the card's own over them all, never goes on under "Need you to read". Mounted for real, the
 * thread drawn all the while as the server last served it. Invented orchard data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { named } from '../../src/core/org/which-message-name.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => ['threads_conversation_status', 'threads_keys_below'].includes(id), experimentalOn: () => false }))

const { useHeadStatus } = await import('../../web/src/components/org/ConversationStatus')
const { NO_STAYS, refusePress, stayAcked, stayBoxes, stayLastBox, staySnoozed } = await import('../../web/src/components/org/ack-stay')
const { answeredThereBetween, stayThere } = await import('../../web/src/components/org/answered-there-stay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { status5Of } = await import('../../src/core/org/thread-status5')
type Thread = import('../../web/src/api/org-threads').OrgThread
type AckStays = import('../../web/src/components/org/ack-stay').AckStays

const now = Date.now()
const iso = (min: number) => new Date(now + min * 60_000).toISOString()
const PRUNED = 'tm-0e0000000001', WATERED = 'tm-0e0000000002', ID = 'th-0e0000000000'
const asked = (id: string, no: number, min: number) => ({
  id, at: iso(min - 1), text: 'How is the row?', via: 'chat', req: no, round: 'A', readsNothing: true, answer: { text: `Answer ${no}.`, at: iso(min) },
  replies: [{ id: id.replace('tm-', 'rp-'), name: 'A1', at: iso(min), filedAt: iso(min), kind: 'answer', text: `Answer ${no}.`, from: 'answer' }],
})
/** As the server sends a card: its words say which message they are. */
const served = (raw: object): Thread => { const t = named(raw); return { ...t, status5: status5Of(t as never, now) } as unknown as Thread }
const ROW = served({ id: ID, title: 'Orchard row', state: 'answered', createdAt: iso(-60), updatedAt: iso(-10), messages: [asked(PRUNED, 1, -30), asked(WATERED, 2, -20)] })
const box = (id: string, min: number) => ({ kind: 'answer', key: id, ackId: id, ack: { id, at: iso(min) }, messages: [{ id }] })
const BOXES = { decision: null, open: [box(PRUNED, -30), box(WATERED, -20)], earlier: [] }
const AT = { [PRUNED]: iso(-30), [WATERED]: iso(-20) }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let stays: AckStays = NO_STAYS
const subs = new Set<() => void>()
const store = { get: () => stays, subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f) } } }
let head: string | undefined
let row = ROW
function Card() { head = useHeadStatus(row, BOXES as never)?.status; return null }
const draw = () => act(async () => { root!.render(h(AckStaysStoreContext.Provider, { value: store }, h(Card, null))) })
const set = (m: AckStays) => act(async () => { stays = m; for (const f of [...subs]) f() })

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.Node = dom.window.Node; g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(async () => {
  stays = NO_STAYS
  row = ROW
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await draw()
})
afterEach(async () => { await act(async () => { root!.unmount() }) })

describe('the head at his Acknowledge, its write still out', () => {
  it('asks him to read before, and while one of two answers is unread', async () => {
    expect(head).toBe('read')
    await set(stayBoxes(NO_STAYS, ROW, [PRUNED], now, false, AT))
    expect(head).toBe('read')
  })
  it('of the last answer: it says what is left, and asks again when the write did not go', async () => {
    const one = stayBoxes(NO_STAYS, ROW, [PRUNED], now, false, AT)
    await set(one)
    const last = stayLastBox(one, ROW, WATERED, now, AT)
    await set(last)
    expect(head).toBe('done')
    await set(refusePress(last, ID, [WATERED]))
    expect(head).toBe('read')
  })
  it('of the whole card: the same', async () => {
    await set(stayAcked(NO_STAYS, ROW, now))
    expect(head).toBe('done')
  })
  it('a Snooze of the whole card reads nothing', async () => {
    await set(staySnoozed(NO_STAYS, ROW, now, ''))
    expect(head).toBe('read')
  })
  it('of a decision he picked on another card: what the pick leaves on this one, never that it needs him', async () => {
    const ask = { id: 'rp-0e0000000009', name: 'A9', at: iso(-5), filedAt: iso(-5), kind: 'ask', from: 'ask', text: 'Both are free.', ask: 'Which bed takes the bulbs?', askId: 'ask-b', options: ['South bed', 'North bed'], placed: true, n: 1 }
    const asks = served({ id: ID, title: 'Orchard row', state: 'needs', ask: ask.ask, askId: ask.askId, needsAt: ask.at, options: ask.options.map((label, i) => ({ id: `bed-${i + 1}`, label })), reply: ask.text, replyAt: ask.at, createdAt: iso(-60), updatedAt: iso(-5), messages: [], opener: { text: ask.text, at: ask.at, from: 'node', by: 'task:garden', req: 1, round: 'A', replies: [ask] } })
    const acted = { at: iso(0), how: 'choice', pick: { id: 'bed-1', label: 'South bed' }, there: { thread: 'th-0e0000000001' } }
    const { status5: _s, options: _o, ...rest } = asks as unknown as Record<string, unknown>
    const over = served({ ...rest, state: 'working', opener: { ...(rest.opener as object), replies: [{ ...ask, acted }] } })
    row = asks
    await draw()
    expect(head).toBe('decide')
    row = over
    stays = stayThere(NO_STAYS, answeredThereBetween([asks], [over]), now)
    await draw()
    expect(head).toBe('wip')
  })
})
