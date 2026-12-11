/**
 * Live words wait for one threads read of their node begun after them (threads_card_stream;
 * web/src/components/org/card-live-hold.ts; 2026-12-11). Drawn before the page held the row with his
 * follow-up, the words were the node's own update, then moved 20 to 25 px under his entry when the row
 * came (card-stream-onscreen.spec.ts rule 1). Now:
 *  - a read older than the words, holding no filed message of his they answer: nothing live;
 *  - a read begun after them: live, under his follow-up (or the node's own update when no message of
 *    his opened the turn), as the store files it;
 *  - a read that failed, or a card drawn from no node's store: the words at once (they are never hidden
 *    for good);
 *  - the card asks one read for it, joined to the one on its way, never one per render.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { cardView, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { fileMessage } from '../../src/core/org/threads-model'
import { cardDrawn } from '../../web/src/components/org/thread-card-ack'
import type { OrgThread } from '../../web/src/api/org-threads'
import type { LiveFor } from '../../web/src/components/org/card-stream'

const api = vi.hoisted(() => ({ calls: 0, pending: [] as Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> }))
vi.mock('@/api/org-threads', () => ({
  fetchOrgThreads: () => { api.calls++; return new Promise((resolve, reject) => { api.pending.push({ resolve, reject }) }) },
  patchOrgThread: async () => null,
  splitOrgThread: async () => undefined,
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useOrgThreads, resetOrgThreadsForTest, readThreadsAfter, threadsReadKey } = await import('../../web/src/components/org/useOrgThreads')
const { heldReadOf, liveHeld, useLiveShown } = await import('../../web/src/components/org/card-live-hold')
const { liveRow, liveRows, liveRowsThread } = await import('../../web/src/components/org/card-live-thread')
const { heardOn } = await import('../../web/src/components/org/thread-drawn-now')

const NOW = Date.parse('2026-12-11T10:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const SID = 'sess-hold-1'
const NODE = 'node-hold-1'
type T = ViewThread<ViewMessage> & { state: string; latest?: string; latest_at?: string }
const GATES = { replyCard: true, asked: false, held: false, known: false }
const LIVE: LiveFor = { writing: true, at: at(4) }
const OLD = { at: at(6), failed: false }
const FRESH = { at: at(3), failed: false }

/** An answered card: his question and its answer, from before the turn. */
const answered: T = {
  id: 'th-0a1b2c3d4e01', title: 'Bean poles', state: 'answered', createdAt: at(40), updatedAt: at(30), latest: 'Poles set', latest_at: at(30),
  messages: [{ id: 'tm-0000000000h1', at: at(40), text: 'Are the bean poles up?', via: 'chat', readsNothing: true, answer: { text: 'Eight poles stand by the fence.', at: at(30), part: true } } as ViewMessage],
} as never
/** The same card once the store filed his follow-up (the node's move, threads-model.ts fileMessage). */
const followed = fileMessage({ version: 1, threads: [answered] } as never, { text: 'Tie the runners?', via: 'follow-up', threadId: answered.id, at: at(5) } as never).thread as unknown as T
const hisFollowUp = followed.messages[followed.messages.length - 1]!.id

/** Where the card without boxes draws the live words: his entry's message ids, or the description. */
function wordsAt(t: T): string {
  const card = cardView(liveRowsThread(t as never, LIVE, SID).t as never, new Set(), { reply: true })
  const d = cardDrawn(card, GATES)
  const e = liveRows(d.entries).find((x) => x.live)
  if (e) return e.exchange?.messages.map((m) => m.id).join('+') ?? e.kind
  return card.summary.whole && liveRow(card.summary).live ? 'description' : '-'
}

describe('live words wait for a read of the node begun after them', () => {
  it('a read older than the words, with no filed message of his they answer: nothing live', () => {
    expect(liveHeld(answered as never, LIVE, OLD, SID)).toBe(true)
  })

  it('a read begun after them: live, under his follow-up', () => {
    expect(liveHeld(followed as never, LIVE, FRESH, SID)).toBe(false)
    expect(wordsAt(followed)).toBe(hisFollowUp)
  })

  it('an older read already holding his filed follow-up: live at once, in the same place', () => {
    expect(liveHeld(followed as never, LIVE, OLD, SID)).toBe(false)
    expect(wordsAt(followed)).toBe(hisFollowUp)
  })

  it('his words laid on the card before the server filed them are the page\'s guess: they wait', () => {
    const laid = heardOn(answered as never, undefined, 'Tie the runners?', at(4.5)) as unknown as T
    expect(laid.messages.length).toBe(answered.messages.length + 1)
    expect(liveHeld(laid as never, LIVE, OLD, SID)).toBe(true)
  })

  it('the node\'s own update (no message of his opened the turn) is drawn once a fresh read is in, as the description', () => {
    expect(liveHeld(answered as never, LIVE, FRESH, SID)).toBe(false)
    expect(wordsAt(answered)).toBe('description')
  })

  it('a read that failed, or no node store: the words at once, as before (fallback)', () => {
    expect(liveHeld(answered as never, LIVE, { at: at(6), failed: true }, SID)).toBe(false)
    expect(liveHeld(answered as never, LIVE, null, SID)).toBe(false)
  })

  it('nothing written, or no time of their beginning known: nothing held', () => {
    expect(liveHeld(answered as never, null, OLD, SID)).toBe(false)
    expect(liveHeld(answered as never, { writing: true, at: '' }, OLD, SID)).toBe(false)
  })

  it('reads back the store\'s key', () => {
    expect(heldReadOf(null)).toBeNull()
    expect(heldReadOf(`0${at(3)}`)).toEqual({ at: at(3), failed: false })
    expect(heldReadOf(`1${at(3)}`)).toEqual({ at: at(3), failed: true })
    expect(heldReadOf('0')).toEqual({ at: '', failed: false })
  })
})

describe('the card asks one read begun after the words, joined to the one on its way', () => {
  let root: ReturnType<typeof createRoot> | undefined
  let shown: Array<LiveFor | null> = []
  let threadNow: OrgThread = answered as never
  function Surface() { useOrgThreads(NODE, true); return null }
  function Card({ live }: { live: LiveFor | null }) { shown.push(useLiveShown(threadNow, live, SID, NODE)); return null }
  const render = async (live: LiveFor | null) => { await act(async () => { root!.render(createElement('div', null, createElement(Surface), createElement(Card, { live }))) }) }
  const answer = async (list: unknown) => { await act(async () => { api.pending.shift()!.resolve(list); await vi.advanceTimersByTimeAsync(0) }) }
  const refuse = async () => { await act(async () => { api.pending.shift()!.reject(new Error('down')); await vi.advanceTimersByTimeAsync(0) }) }

  beforeAll(() => {
    const dom = parseHTML('<html><body></body></html>')
    Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  })
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW - 6 * 60_000)
    Object.assign(api, { calls: 0, pending: [] })
    resetOrgThreadsForTest()
    shown = []
    threadNow = answered as never
    root = createRoot(document.createElement('div'))
  })
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    root = undefined
    vi.useRealTimers()
  })

  it('held until the read it asked comes back, one read for any number of renders', async () => {
    await render(null)
    expect(api.calls).toBe(1)
    await answer([answered])
    expect(heldReadOf(threadsReadKey(NODE))?.at).toBe(at(6))
    // The words begin (at(4)), after the read drawn now began.
    vi.setSystemTime(NOW - 4 * 60_000)
    await render(LIVE)
    await render(LIVE)
    await render({ ...LIVE })
    expect(shown.slice(-3)).toEqual([null, null, null])
    expect(api.calls).toBe(2)
    // Asked again while that read is on its way: no second request.
    readThreadsAfter(NODE, LIVE.at)
    expect(api.calls).toBe(2)
    vi.setSystemTime(NOW - 3 * 60_000)
    threadNow = followed as never
    await answer([followed])
    expect(shown[shown.length - 1]).toEqual(LIVE)
    expect(api.calls).toBe(2)
  })

  it('a read on its way that began before the words is not enough: one more read, after it', async () => {
    await render(null)
    expect(api.calls).toBe(1)
    vi.setSystemTime(NOW - 4 * 60_000)
    await render(LIVE)
    expect(shown[shown.length - 1]).toBeNull()
    // Joined after the one on its way: still one request out.
    expect(api.calls).toBe(1)
    await answer([answered])
    expect(shown[shown.length - 1]).toBeNull()
    expect(api.calls).toBe(2)
    threadNow = followed as never
    await answer([followed])
    expect(shown[shown.length - 1]).toEqual(LIVE)
  })

  it('the read it asked fails: the words show at once (fallback)', async () => {
    await render(null)
    await answer([answered])
    vi.setSystemTime(NOW - 4 * 60_000)
    await render(LIVE)
    expect(shown[shown.length - 1]).toBeNull()
    await refuse()
    expect(shown[shown.length - 1]).toEqual(LIVE)
  })
})
