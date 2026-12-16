/**
 * Live words wait for one threads read of their node sent after they came (threads_card_stream;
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
  forgetHeldThreads: () => undefined,
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('../../web/src/api/ws', () => ({ wsClient: { onEvent: () => {}, offEvent: () => {} } }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
/** The two clocks the page has: its own monotonic one (page-clock.ts), and its estimate of the server's (Date plus a skew every host-status frame resets). */
const clock = vi.hoisted(() => ({ page: 0, skew: 0 }))
vi.mock('../../web/src/components/org/page-clock', async (orig) => ({ ...(await orig<object>()), pageNow: () => clock.page }))
vi.mock('@/hooks/useHostStatus', async (orig) => ({ ...(await orig<object>()), serverNow: () => Date.now() + clock.skew }))

const { useOrgThreads, resetOrgThreadsForTest, readThreadsAfter, threadsReadKey } = await import('../../web/src/components/org/useOrgThreads')
const { heldReadOf, liveHeld, useLiveShown } = await import('../../web/src/components/org/card-live-hold')
const { liveRow, liveRows, liveRowsThread } = await import('../../web/src/components/org/card-live-thread')
const { heardOn } = await import('../../web/src/components/org/thread-drawn-now')
const { LiveStore } = await import('../../web/src/components/org/card-stream')

const NOW = Date.parse('2026-12-11T10:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const SID = 'sess-hold-1'
const NODE = 'node-hold-1'
type T = ViewThread<ViewMessage> & { state: string; latest?: string; latest_at?: string }
const GATES = { replyCard: true, asked: false, held: false, known: false }
/** The words came to the page at page-clock WORDS_SEEN (page-clock.ts); a read left it before (OLD) or after (FRESH). */
const WORDS_SEEN = 4_000
const LIVE: LiveFor = { writing: true, at: at(4), seen: WORDS_SEEN }
const OLD = { seen: WORDS_SEEN - 2_000, failed: false }
const FRESH = { seen: WORDS_SEEN + 1_000, failed: false }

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
    expect(liveHeld(answered as never, LIVE, { ...OLD, failed: true }, SID)).toBe(false)
    expect(liveHeld(answered as never, LIVE, null, SID)).toBe(false)
  })

  it('nothing written, or no time of their beginning known: nothing held', () => {
    expect(liveHeld(answered as never, null, OLD, SID)).toBe(false)
    expect(liveHeld(answered as never, { writing: true, at: '', seen: WORDS_SEEN }, OLD, SID)).toBe(false)
    expect(liveHeld(answered as never, { writing: true, at: at(4), seen: Number.NaN }, OLD, SID)).toBe(false)
  })

  it('a read that left the page in the same instant the words came is not after them: one more read', () => {
    expect(liveHeld(answered as never, LIVE, { seen: WORDS_SEEN, failed: false }, SID)).toBe(true)
  })

  it('reads back the store\'s key', () => {
    expect(heldReadOf(null)).toBeNull()
    expect(heldReadOf(`0${FRESH.seen}`)).toEqual({ seen: FRESH.seen, failed: false })
    expect(heldReadOf('1123.45')).toEqual({ seen: 123.45, failed: true })
    expect(heldReadOf('0')).toEqual({ seen: null, failed: false })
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
    clock.page = OLD.seen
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
    expect(heldReadOf(threadsReadKey(NODE))?.seen).toBe(OLD.seen)
    // The words came (WORDS_SEEN), after the read drawn now left; the card's ask leaves after them.
    vi.setSystemTime(NOW - 4 * 60_000)
    clock.page = FRESH.seen
    await render(LIVE)
    await render(LIVE)
    await render({ ...LIVE })
    expect(shown.slice(-3)).toEqual([null, null, null])
    expect(api.calls).toBe(2)
    // Asked again while that read is on its way: no second request.
    readThreadsAfter(NODE, LIVE.seen)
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
    clock.page = FRESH.seen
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
    clock.page = FRESH.seen
    await render(LIVE)
    expect(shown[shown.length - 1]).toBeNull()
    await refuse()
    expect(shown[shown.length - 1]).toEqual(LIVE)
  })
})

/**
 * The race card-stream-onscreen.spec.ts rule 1 still lost 1 to 4 times in 14 (2026-12-11 reserve
 * report): a read that left the page before his send was taken for one begun after the words, because
 * both instants were read on serverNow(), whose skew a host-status frame resets with its delivery
 * delay (hundreds of ms under load). Both instants happen on the page, so they are ordered on its own
 * clock; the server clock estimate jumping by SKEW_MS either way between them changes nothing.
 */
describe('a read and the live words are ordered on the page clock, never on the server clock estimate', () => {
  const SKEW_MS = 500
  let root: ReturnType<typeof createRoot> | undefined
  let shown: Array<LiveFor | null> = []
  let threadNow: OrgThread = answered as never
  let store: InstanceType<typeof LiveStore>
  function Surface() { useOrgThreads(NODE, true); return null }
  /** The card's live state as useLiveFor hands it on: the words' first frame, on both clocks. */
  const liveOf = (): LiveFor | null => { const c = store.card(answered.id); return c ? { writing: c.writing, at: c.at ?? '', seen: c.seen ?? Number.NaN } : null }
  function Card() { shown.push(useLiveShown(threadNow, liveOf(), SID, NODE)); return null }
  const render = async () => { await act(async () => { root!.render(createElement('div', null, createElement(Surface), createElement(Card))) }) }
  const answer = async (list: unknown) => { await act(async () => { api.pending.shift()!.resolve(list); await vi.advanceTimersByTimeAsync(0) }) }
  /** The session's first words of the turn reach the page (card-stream.ts read puts them). */
  const words = async (text: string) => { await act(async () => { store.put(new Map([[answered.id, { thread: answered.id, words: text, writing: true }]])) }) }
  /** `ms` pass on both clocks, and a host-status frame resets the server clock estimate to `skew`. */
  const pass = (ms: number, skew: number) => { vi.setSystemTime(Date.now() + ms); clock.page += ms; clock.skew = skew }

  beforeAll(() => {
    const dom = parseHTML('<html><body></body></html>')
    Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  })
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW - 5 * 60_000)
    Object.assign(api, { calls: 0, pending: [] })
    Object.assign(clock, { page: 1_000, skew: 0 })
    resetOrgThreadsForTest()
    shown = []
    threadNow = answered as never
    store = new LiveStore()
    root = createRoot(document.createElement('div'))
  })
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    root = undefined
    vi.useRealTimers()
  })

  for (const [name, before, after] of [['falls', SKEW_MS, -SKEW_MS], ['rises', -SKEW_MS, SKEW_MS]] as const) {
    it(`a read sent before the words arrived never releases them (the estimate ${name} by ${2 * SKEW_MS} ms between them)`, async () => {
      clock.skew = before
      await render()
      expect(api.calls).toBe(1)
      await answer([answered])
      pass(200, after)
      await words('Tie the runners loosely')
      await render()
      expect(shown[shown.length - 1]).toBeNull()
      // One read is asked, sent after the words arrived; the estimate jumps once more while it is out.
      expect(api.calls).toBe(2)
      pass(100, before)
      threadNow = followed as never
      await answer([followed])
      expect(shown[shown.length - 1]).toEqual(liveOf())
      expect(api.calls).toBe(2)
    })

    it(`a read sent after the words arrived always releases them (the estimate ${name} by ${2 * SKEW_MS} ms between them)`, async () => {
      await render()
      await answer([answered])
      pass(100, before)
      await words('Tie the runners loosely')
      // A host-status frame resets the estimate before the card asks its read, which leaves after the words.
      pass(200, after)
      await render()
      expect(shown[shown.length - 1]).toBeNull()
      expect(api.calls).toBe(2)
      // The node's own update (no message of his in the read): only the read's start can release them.
      await answer([answered])
      expect(shown[shown.length - 1]).toEqual(liveOf())
      expect(api.calls).toBe(2)
    })
  }

  it('a socket that reconnected mid-turn: the words keep the stamp of the first frame the page saw, and the catch-up read sent after it releases them', async () => {
    await render()
    await answer([answered])
    pass(200, SKEW_MS)
    await words('Tie the runners')
    await render()
    expect(shown[shown.length - 1]).toBeNull()
    // The link drops; the stream is seeded again from the server's snapshot with more words: the card keeps its first stamp.
    const first = liveOf()!.seen
    pass(3_000, -SKEW_MS)
    await words('Tie the runners loosely, with soft twine')
    expect(liveOf()!.seen).toBe(first)
    threadNow = followed as never
    await answer([followed])
    expect(shown[shown.length - 1]).toEqual(liveOf())
  })

  it('a new turn on the same thread stamps its own first frame, never the last turn\'s, on both clocks', async () => {
    // His first question's turn: its words came at this stamp and are still held for the stored card when the next turn begins.
    store.begin(Date.now())
    await words('Eight poles stand by the fence.')
    const last = liveOf()!
    // His follow-up's turn begins on the same thread; a read left the page between the two turns.
    pass(1_500, 0)
    await render()
    expect(api.calls).toBe(1)
    pass(1_000, 0)
    store.begin(Date.now())
    await words('Tie the runners loosely')
    const next = liveOf()!
    expect(next.seen).toBe(clock.page)
    expect(next.seen).not.toBe(last.seen)
    expect(next.at > last.at).toBe(true)
    // So the read sent between the turns does not release the new words.
    await answer([answered])
    await render()
    expect(shown[shown.length - 1]).toBeNull()
    expect(api.calls).toBe(2)
  })

  it('a tab that was hidden: the words are stamped when the page drew them (its throttled timer), so a read sent between their arrival and that draw waits for one more', async () => {
    await render()
    await answer([answered])
    // The words arrive while hidden; a read leaves before the page's throttled timer draws them.
    pass(100, 0)
    readThreadsAfter(NODE, clock.page - 1)
    expect(api.calls).toBe(2)
    pass(900, SKEW_MS)
    await words('Tie the runners')
    await render()
    expect(shown[shown.length - 1]).toBeNull()
    // Sent before the draw: not enough (no message of his in it), one more read, sent after it.
    pass(50, -SKEW_MS)
    await answer([answered])
    expect(shown[shown.length - 1]).toBeNull()
    expect(api.calls).toBe(3)
    await answer([answered])
    expect(shown[shown.length - 1]).toEqual(liveOf())
  })
})
