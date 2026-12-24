/**
 * The real useSessionHistory at a bump (a turn's end): a session whose first read answered empty
 * asks for what came after nothing (`since: 0`), and a chat switched to another session asks the
 * new one nothing with the old one's cursor.
 *
 * 2026-12-13 (task 9bceb9f2): tests/e2e/browser/history-keeps-shown.spec.ts red on main's CI, an
 * empty column sent no delta at its turn's end (web/src/hooks/turn-end-read.ts). Review of the
 * fix: in the render where a chat moves from A to B, the bump still read B as a delta with A's
 * cursor (`cursor.at > 0`), a request aborted at once.
 * And a fork keeps where it starts through a turn's end (2026-12-23: the bump cleared it and a delta
 * never set it back, so the fork divider left the chat until a reload). The same for a fork whose
 * earlier part is in its source (`earlierInSource`), and a list kept from before the server said so
 * (2026-12-24) gives way to the server's at its next full read.
 * A fork whose answer names the source that holds what is above its rows (`olderFrom`) asks that
 * source for the older page, and takes the first message the answer names, an empty one too.
 * Rendered the way tests/web/home-away-chat-history-still.test.ts renders the hook.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

type Ask = { sessionId: string; since?: number; source?: string }
const fake = vi.hoisted(() => ({
  asks: [] as Ask[],
  rows: {} as Record<string, unknown[]>,
  /** Where a fork starts in its rows, as the server counts it: from the first row it has. */
  forkAt: {} as Record<string, number>,
  /** Forks whose list begins with their own first row: whether an earlier part is in their source (true) or there is none (false). */
  earlier: {} as Record<string, boolean>,
  /** What the page held of a session before it was opened. */
  held: {} as Record<string, { messages: unknown[]; forkBoundaryIndex?: number; earlierInSource?: boolean; msgCount: number; initialUserText?: string }>,
  /** Rows an open leaves out above what it answers (the lazy tail). */
  leftOut: {} as Record<string, number>,
  /** What the page last kept of each session, for its next open. */
  kept: {} as Record<string, { messages: unknown[]; forkBoundaryIndex?: number; earlierInSource?: boolean; initialUserText?: string }>,
  hold: null as Promise<void> | null,
  /** Sessions whose full answer is a window: older rows are left, on older pages. */
  windowed: {} as Record<string, boolean>,
  /** Forks whose window names the source that holds what is above it. */
  olderFrom: {} as Record<string, string>,
  /** Rows the page holds above the server's list (older pages it read in): its cursor counts them. */
  pagedAbove: {} as Record<string, number>,
  /** The first message a full answer names ('' for a fork that has none to name). */
  first: {} as Record<string, string>,
  /** The older pages asked, and what each transcript answers. */
  pageAsks: [] as Array<{ sessionId: string; before: string; beforeId?: string; from?: string }>,
  pages: {} as Record<string, { messages: unknown[]; reachedStart: boolean; olderFrom?: string; earlierInSource?: boolean }>,
}))
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: async (sessionId: string, opts: { since?: number; source?: string } = {}) => {
    fake.asks.push({ sessionId, since: opts.since, source: opts.source })
    const rows = fake.rows[sessionId] ?? []
    const forkAt = fake.forkAt[sessionId]
    const at = (above: number) => ({
      ...(forkAt === undefined || forkAt < above ? {} : { forkBoundaryIndex: forkAt - above }),
      ...(fake.earlier[sessionId] !== undefined ? { earlierInSource: fake.earlier[sessionId] } : {}),
    })
    if (opts.since !== undefined) {
      await fake.hold
      const paged = fake.pagedAbove[sessionId] ?? 0
      return { messages: rows.slice(Math.max(0, opts.since - paged)), cursor: rows.length + paged, total: rows.length, delta: true, ...at(0) }
    }
    const above = fake.leftOut[sessionId] ?? 0
    return {
      messages: rows.slice(above), cursor: rows.length, total: rows.length, delta: false, ...at(above),
      ...(fake.windowed[sessionId] || fake.olderFrom[sessionId] ? { windowed: true } : {}),
      ...(fake.olderFrom[sessionId] ? { olderFrom: fake.olderFrom[sessionId] } : {}),
      ...(fake.first[sessionId] !== undefined ? { initialUserText: fake.first[sessionId] } : {}),
    }
  },
  fetchSessionHistoryBefore: async (sessionId: string, before: string, beforeId?: string, _signal?: unknown, opts: { from?: string } = {}) => {
    fake.pageAsks.push({ sessionId, before, beforeId, from: opts.from })
    return fake.pages[opts.from ?? sessionId] ?? { messages: [], reachedStart: true }
  },
}))
vi.mock('@/cache/session-cache', () => ({
  trackSession: () => {},
  getHistoryCache: (sid: string) => fake.held[sid],
  setHistoryCache: (sid: string, entry: { messages: unknown[]; forkBoundaryIndex?: number }) => { fake.kept[sid] = entry },
}))
vi.mock('@/cache/history-idb', () => ({ idbGetHistory: async () => null }))
vi.mock('@/api/session-open-prime', () => ({ takeSessionOpenHistory: () => null }))
vi.mock('@/utils/session-open-latency', () => ({
  hasReadableOpenRows: (rows: unknown[]) => rows.length > 0,
  rowsChange: () => ({}),
  noteSessionOpenSource: () => {},
  noteSessionReadHeld: () => () => {},
  sessionOpenCurrentRecorder: () => Object.assign(() => {}, { drop: () => {} }),
  sessionOpenStageRecorder: () => () => {},
}))

const { useSessionHistory } = await import('../../web/src/hooks/useSessionHistory')

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | undefined
beforeEach(() => {
  fake.asks = []
  Object.assign(fake, { rows: {}, forkAt: {}, earlier: {}, held: {}, leftOut: {}, kept: {}, hold: null, windowed: {}, olderFrom: {}, pagedAbove: {}, first: {}, pageAsks: [], pages: {} })
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16))
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const frames = async (ms = 50) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }

let shown: { ids: unknown[]; forkAt?: number; earlier?: boolean } = { ids: [] }
/** What the hook says beside the rows: the first message it pins, whether older rows are left, and its "Load earlier". */
let more: { first?: string; olderWindowed: boolean; loadEarlier: () => void } = { olderWindowed: false, loadEarlier: () => {} }
function Chat({ sid, version }: { sid: string; version: number }) {
  const { messages, forkBoundaryIndex, earlierInSource, initialUserText, olderWindowed, loadFullHistory } = useSessionHistory(sid, version, true)
  shown = { ids: messages.map((m) => m.msgId), forkAt: forkBoundaryIndex, earlier: earlierInSource }
  more = { first: initialUserText, olderWindowed, loadEarlier: loadFullHistory }
  return null
}
const show = async (sid: string, version: number) => {
  await act(async () => { root!.render(createElement(Chat, { sid, version })) })
  await frames()
}
const deltas = (sid: string) => fake.asks.filter((a) => a.sessionId === sid && a.since !== undefined)

describe('useSessionHistory at a bump', () => {
  it('a first read that answered empty: the turn end asks since 0', async () => {
    await show('s-empty', 0)
    expect(deltas('s-empty'), 'the open reads no delta').toEqual([])
    await show('s-empty', 1)
    expect(deltas('s-empty').map((a) => a.since)).toEqual([0])
  })

  it('a first read that answered rows: the turn end asks after them', async () => {
    fake.rows['s-rows'] = [{ role: 'user', text: 'q', msgId: 'u-1' }, { role: 'assistant', text: 'a', msgId: 'a-1' }]
    await show('s-rows', 0)
    await show('s-rows', 1)
    expect(deltas('s-rows').map((a) => a.since)).toEqual([2])
  })

  it('a chat moved to another session asks it nothing with the old cursor', async () => {
    fake.rows['s-a'] = [{ role: 'user', text: 'q', msgId: 'u-1' }, { role: 'assistant', text: 'a', msgId: 'a-1' }, { role: 'user', text: 'q2', msgId: 'u-2' }]
    await show('s-a', 0)
    await show('s-a', 1)
    expect(deltas('s-a').map((a) => a.since)).toEqual([3])
    // The version is still above 0 in the render that switches (SessionChatHistory resets it after).
    await show('s-b', 1)
    expect(deltas('s-b'), 'no delta of s-b with s-a\'s cursor').toEqual([])
    expect(fake.asks.some((a) => a.sessionId === 's-b'), 's-b is read by its first load').toBe(true)
  })
})

describe('a fork through its turns\' ends', () => {
  const row = (role: string, id: string) => ({ role, text: id, msgId: id })
  const parent = [row('user', 'p-1'), row('assistant', 'p-2'), row('user', 'p-3'), row('assistant', 'p-4')]
  const turn = (n: number) => [row('user', `f-${n}`), row('assistant', `f-${n}-answer`)]

  it('its first turn, then the next: the boundary stays at its first message, while the read is out too', async () => {
    fake.rows['s-fork'] = parent
    fake.forkAt['s-fork'] = 4
    await show('s-fork', 0)
    expect(shown.forkAt).toBe(4)
    for (const n of [1, 2]) {
      let arrive = () => {}
      fake.hold = new Promise((r) => { arrive = r })
      fake.rows['s-fork'] = [...fake.rows['s-fork']!, ...turn(n)]
      await show('s-fork', n)
      expect(shown.forkAt, `turn ${n}, its read still out`).toBe(4)
      arrive()
      await frames()
      expect(shown.ids.at(-1)).toBe(`f-${n}-answer`)
      expect(shown.ids[shown.forkAt!]).toBe('f-1')
    }
  })

  it('with rows left out above, the boundary shown and kept is the one of the rows held', async () => {
    fake.rows['s-tail'] = [...parent, ...turn(1)]
    fake.forkAt['s-tail'] = 4
    fake.leftOut['s-tail'] = 3
    await show('s-tail', 0)
    fake.rows['s-tail'] = [...fake.rows['s-tail']!, ...turn(2)]
    await show('s-tail', 1)
    expect(shown.ids).toEqual(['p-4', 'f-1', 'f-1-answer', 'f-2', 'f-2-answer'])
    expect(shown.forkAt).toBe(1)
    expect(fake.kept['s-tail']!.messages).toHaveLength(5)
    expect(fake.kept['s-tail']!.forkBoundaryIndex).toBe(1)
  })

  it('a chat moved to a session that is no fork keeps no boundary of the last one', async () => {
    fake.rows['s-fork'] = [...parent, ...turn(1)]
    fake.forkAt['s-fork'] = 4
    fake.rows['s-plain'] = parent
    await show('s-fork', 1)
    expect(shown.forkAt).toBe(4)
    await show('s-plain', 1)
    expect(shown).toEqual({ ids: parent.map((m) => m.msgId), forkAt: undefined, earlier: false })
  })

  it('one whose earlier part is in its source keeps saying so, while the read is out too, and leaves it behind', async () => {
    fake.rows['s-early'] = turn(1)
    fake.earlier['s-early'] = true
    await show('s-early', 0)
    expect(shown).toEqual({ ids: ['f-1', 'f-1-answer'], forkAt: undefined, earlier: true })
    for (const n of [2, 3]) {
      let arrive = () => {}
      fake.hold = new Promise((r) => { arrive = r })
      fake.rows['s-early'] = [...fake.rows['s-early']!, ...turn(n)]
      await show('s-early', n - 1)
      expect(shown.earlier, `turn ${n}, its read still out`).toBe(true)
      arrive()
      await frames()
      expect(shown.ids.at(-1)).toBe(`f-${n}-answer`)
      expect(shown.earlier).toBe(true)
      expect(fake.kept['s-early']!.earlierInSource).toBe(true)
    }
    fake.hold = null
    fake.rows['s-plain'] = parent
    await show('s-plain', 1)
    expect(shown.earlier).toBe(false)
  })

  it('a longer list kept from before gives way to the server\'s at the open, and is kept no more', async () => {
    fake.held['s-old'] = { messages: [...parent, ...turn(1)], forkBoundaryIndex: 4, msgCount: 6 }
    fake.rows['s-old'] = turn(1)
    fake.earlier['s-old'] = true
    await show('s-old', 0)
    const want = { ids: ['f-1', 'f-1-answer'], forkAt: undefined, earlier: true }
    expect(shown).toEqual(want)
    expect(fake.kept['s-old']).toMatchObject({ messages: turn(1), earlierInSource: true })
    expect(fake.kept['s-old']!.forkBoundaryIndex).toBeUndefined()
  })

  it('a fork that is the whole conversation never says so, and lets go of a longer list and of the word kept from before', async () => {
    fake.held['s-whole'] = { messages: [...parent, ...turn(1)], forkBoundaryIndex: 4, msgCount: 6 }
    fake.rows['s-whole'] = turn(1)
    fake.earlier['s-whole'] = false
    await show('s-whole', 0)
    expect(shown).toEqual({ ids: ['f-1', 'f-1-answer'], forkAt: undefined, earlier: false })
    expect(fake.kept['s-whole']!.earlierInSource).toBe(false)
    // Kept while the source's head could not be read: a turn's read says what is so.
    fake.held['s-said'] = { messages: turn(1), earlierInSource: true, msgCount: 2 }
    fake.rows['s-said'] = [...turn(1), ...turn(2)]
    fake.earlier['s-said'] = false
    await show('s-said', 1)
    expect(shown).toEqual({ ids: ['f-1', 'f-1-answer', 'f-2', 'f-2-answer'], forkAt: undefined, earlier: false })
  })

  // 2026-12-24: until then such a delta made the page read the whole list again, and with a place for the
  // fork held (an older page had brought it) it did so at every turn's end.
  it('a turn\'s end never reads the whole list again because of what its delta says of the fork\'s start', async () => {
    fake.rows['s-long'] = [...parent, ...turn(1)]
    fake.forkAt['s-long'] = 4
    await show('s-long', 0)
    expect(shown.forkAt).toBe(4)
    const fullReads = () => fake.asks.filter((a) => a.sessionId === 's-long' && a.since === undefined && !a.source).length
    const before = fullReads()
    fake.rows['s-long'] = [...fake.rows['s-long']!, ...turn(2)]
    fake.earlier['s-long'] = true
    await show('s-long', 1)
    expect(shown.ids.at(-1)).toBe('f-2-answer')
    expect(fullReads(), 'no full read at the turn\'s end').toBe(before)
  })
})

describe('a fork whose source is read at the fork point', () => {
  const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, 0, n)).toISOString()
  const row = (role: string, id: string, n: number) => ({ role, text: id, msgId: id, timestamp: at(n) })
  // The source's rows read at the fork point, then the fork's own turn.
  const inherited = [row('user', 'p-3', 3), row('assistant', 'p-4', 4)]
  const own = [row('user', 'f-1', 10), row('assistant', 'f-1-answer', 11)]
  const olderPage = [row('user', 'p-1', 1), row('assistant', 'p-2', 2)]

  it('asks the source its answer named for the older page, and the fork\'s place moves down by the rows it brought', async () => {
    fake.rows['s-at'] = [...inherited, ...own]
    fake.forkAt['s-at'] = 2
    fake.olderFrom['s-at'] = 'src-1'
    fake.pages['src-1'] = { messages: olderPage, reachedStart: true }
    await show('s-at', 0)
    expect(shown).toEqual({ ids: ['p-3', 'p-4', 'f-1', 'f-1-answer'], forkAt: 2, earlier: false })
    expect(more.olderWindowed).toBe(true)
    await act(async () => { more.loadEarlier() })
    await frames()
    expect(fake.pageAsks).toEqual([{ sessionId: 's-at', before: at(3), beforeId: 'p-3', from: 'src-1' }])
    expect(shown).toEqual({ ids: ['p-1', 'p-2', 'p-3', 'p-4', 'f-1', 'f-1-answer'], forkAt: 4, earlier: false })
    expect(fake.kept['s-at']!.forkBoundaryIndex).toBe(4)
    expect(more.olderWindowed, 'the source\'s first row was reached').toBe(false)
  })

  it('goes on in the source of that source when the page names one, and says so when that one cannot be read', async () => {
    fake.rows['s-chain'] = [...inherited, ...own]
    fake.forkAt['s-chain'] = 2
    fake.olderFrom['s-chain'] = 'src-1'
    // The page reached the start of src-1, which is a fork too: what is above is in src-0.
    fake.pages['src-1'] = { messages: olderPage, reachedStart: false, olderFrom: 'src-0' }
    await show('s-chain', 0)
    await act(async () => { more.loadEarlier() })
    await frames()
    expect(more.olderWindowed).toBe(true)
    // src-0 went back in place: it is read whole or not at all, and the page that reached it says where the rest is.
    fake.pages['src-0'] = { messages: [], reachedStart: true, earlierInSource: true }
    await act(async () => { more.loadEarlier() })
    await frames()
    expect(fake.pageAsks.map((a) => [a.before, a.beforeId, a.from])).toEqual([[at(3), 'p-3', 'src-1'], [at(1), 'p-1', 'src-0']])
    expect(shown).toEqual({ ids: ['p-1', 'p-2', 'p-3', 'p-4', 'f-1', 'f-1-answer'], forkAt: 4, earlier: true })
    expect(more.olderWindowed).toBe(false)
    // The turn after it: its delta adds below, and the place and the word stay with the rows above.
    fake.pagedAbove['s-chain'] = olderPage.length
    fake.rows['s-chain'] = [...fake.rows['s-chain']!, row('user', 'f-2', 12)]
    await show('s-chain', 1)
    expect(shown.ids.at(-1)).toBe('f-2')
    expect(shown.forkAt).toBe(4)
    expect(shown.earlier).toBe(true)
  })

  it('a window that names no source is paged in the session\'s own transcript, named as such', async () => {
    // A windowed answer with no source named: a long session, or a long fork short of its own start.
    fake.rows['s-own'] = own
    fake.windowed['s-own'] = true
    fake.pages['s-own'] = { messages: olderPage, reachedStart: true }
    await show('s-own', 0)
    expect(more.olderWindowed).toBe(true)
    await act(async () => { more.loadEarlier() })
    await frames()
    expect(fake.pageAsks).toEqual([{ sessionId: 's-own', before: at(10), beforeId: 'f-1', from: 's-own' }])
  })

  // 2026-12-24 review: after a reload the tab no longer knows which transcript holds what is above the
  // rows it kept (older pages of the source, read in before). The answer's rows went below them, the
  // source it named was bound to no row, and the next older page was asked of the fork's own
  // transcript, whose start is joined with rows newer than the ones held.
  it('a copy kept with older rows of the source above the answer: the page above them is asked of the source the answer names', async () => {
    fake.held['s-kept'] = { messages: [...olderPage, ...inherited, ...own], forkBoundaryIndex: 4, msgCount: 6 }
    fake.rows['s-kept'] = [...inherited, ...own]
    fake.forkAt['s-kept'] = 2
    fake.olderFrom['s-kept'] = 'src-1'
    fake.pages['src-1'] = { messages: [row('user', 'p-0', 0)], reachedStart: true }
    await show('s-kept', 0)
    expect(shown).toEqual({ ids: ['p-1', 'p-2', 'p-3', 'p-4', 'f-1', 'f-1-answer'], forkAt: 4, earlier: false })
    await act(async () => { more.loadEarlier() })
    await frames()
    expect(fake.pageAsks).toEqual([{ sessionId: 's-kept', before: at(1), beforeId: 'p-1', from: 'src-1' }])
    expect(shown.ids[0]).toBe('p-0')
  })

  // 2026-12-24: the page kept, from an older answer, the fork's own first row as the conversation's first
  // message (a line it queued, a compaction summary), and an answer that named none left it there.
  it('takes the first message its answer names, an empty one too, over the one it kept', async () => {
    fake.held['s-first'] = { messages: [...inherited, ...own], forkBoundaryIndex: 2, msgCount: 4, initialUserText: 'a compaction summary' }
    fake.rows['s-first'] = [...inherited, ...own]
    fake.forkAt['s-first'] = 2
    fake.olderFrom['s-first'] = 'src-1'
    fake.first['s-first'] = ''
    await show('s-first', 0)
    expect(more.first).toBe('')
    expect(fake.kept['s-first']!.initialUserText).toBe('')
    // A fork that holds its conversation from the first message names it.
    fake.rows['s-named'] = own
    fake.first['s-named'] = 'the first message'
    await show('s-named', 0)
    expect(more.first).toBe('the first message')
  })
})
