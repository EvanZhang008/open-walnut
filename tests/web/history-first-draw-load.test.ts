/**
 * The first draw of a chat the page holds says all its load says, not its rows alone.
 *
 * The history hook draws the memory cache's copy in the render that mounts the chat, and its load
 * (an effect) adopts the same copy after that commit (web/src/hooks/useSessionHistory.ts). What the
 * commit's own layout effects decide, once per mount, they decide from the first draw: the kept
 * reading place, the phone's landing, whether a page of a question is gone. Rows drawn without "their
 * check is still to come" read as the whole answer, and those were decided on an old copy.
 *
 * Held for every value the hook returns, so a new one cannot start empty beside the rows:
 *  - what the first draw says is what the load says after it adopted the copy, so nothing draws for it;
 *  - also when the copy left the cache between the two, pushed out by a chat mounted in the same commit.
 */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement, useEffect, useLayoutEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

/** The server's answers, held until the test lets them go. */
const server = vi.hoisted(() => ({ answer: [] as unknown[], waiting: [] as Array<() => void> }))
vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: async () => {
    await new Promise<void>((go) => { server.waiting.push(go) })
    return { messages: server.answer, cursor: 64, total: 64, delta: false }
  },
  fetchSessionHistoryBefore: () => new Promise(() => {}),
}))
vi.mock('@/cache/history-idb', () => ({ idbGetHistory: () => new Promise(() => {}), idbSetHistory: () => {}, idbDeleteHistory: () => {} }))
vi.mock('@/api/session-open-prime', () => ({ takeSessionOpenHistory: () => null }))

const { useSessionHistory } = await import('../../web/src/hooks/useSessionHistory')
const { gapRowKey } = await import('../../web/src/hooks/history-gap')
const { __resetForTesting, getHistoryCache, setHistoryCache, trackSession } = await import('../../web/src/cache/session-cache')

const SID = 'sess-orchard'
const rows = Array.from({ length: 8 }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user', msgId: `o-${i}`, timestamp: new Date(Date.UTC(2026, 11, 17, 8, i)).toISOString(), text: `Row ${i} of the orchard.`,
}))
/** The tail of a fork: 56 rows left out above, its boundary inside, a stretch missing in the middle. */
const copy = () => ({
  messages: rows.map((r) => ({ ...r })) as never, msgCount: 64, baseOffset: 56, forkBoundaryIndex: 2, earlierInSource: true,
  initialUserText: 'Which trees need pruning?', gaps: [{ afterKey: gapRowKey(rows[4]!)!, beforeTs: rows[3]!.timestamp, afterTs: rows[4]!.timestamp }],
})

type Said = Record<string, unknown>
/** What each commit of the chat said, functions left out, and how far the filling of a gap is: the load starts one. */
let commits: Said[] = []
/** The gaps each commit drew, the very list. */
let gapsDrawn: unknown[] = []
function Chat() {
  const said = useSessionHistory(SID, 0, true) as unknown as Said
  useLayoutEffect(() => { gapsDrawn.push(said.gaps); commits.push(JSON.parse(JSON.stringify({ ...said, gapStatus: undefined })) as Said) })
  return null
}
/** A chat of the same commit that is new to the page, its effect run before the other's. */
function Newcomer() {
  useEffect(() => { trackSession('sess-newcomer') }, [])
  return null
}

let root: ReturnType<typeof createRoot> | undefined
beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 0))
  vi.stubGlobal('cancelAnimationFrame', (id: ReturnType<typeof setTimeout>) => clearTimeout(id))
})
afterAll(() => { vi.unstubAllGlobals() })
beforeEach(() => {
  __resetForTesting()
  commits = []
  gapsDrawn = []
  server.answer = copy().messages as unknown[]
  server.waiting = []
  root = createRoot(document.createElement('div'))
})
afterEach(async () => { await act(async () => { root?.unmount() }) })

it.each([true, false])('the first draw says what the load says of the copy it adopts (a stretch missing inside: %s)', async (gap) => {
  setHistoryCache(SID, { ...copy(), ...(gap ? {} : { gaps: [] }) })
  await act(async () => { root!.render(createElement(Chat)) })

  const first = commits[0]!
  expect((first.messages as unknown[]).length, 'the rows of the copy').toBe(rows.length)
  expect(first, 'the check of the copy is still to come').toMatchObject({ phase2Pending: true, firstCheckPending: true, olderHidden: 56, forkBoundaryIndex: 2, earlierInSource: true })
  expect((first.gaps as unknown[]).length, 'the stretch missing inside the rows').toBe(gap ? 1 : 0)
  for (const said of commits) expect(said, 'the load adopted the copy, and the server has not answered').toEqual(first)
  // The load neither empties the gaps nor makes them anew: their draw would hide in the one below.
  expect(new Set(gapsDrawn).size, 'lists of gaps drawn').toBe(1)
  // A stretch missing is filled from here on, which the divider says: the one draw more.
  expect(commits.length, 'draws of the chat until the server answers').toBe(gap ? 2 : 1)

  expect(server.waiting.length, 'reads the server holds').toBeGreaterThan(0)
  await act(async () => { for (const go of server.waiting.splice(0)) go() })
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(commits.at(-1), 'the server answered: the load is over').toMatchObject({ phase2Pending: false, firstCheckPending: false })
  })
})

it('a copy pushed out of the cache by a chat of the same commit is still the one its load goes on from', async () => {
  // The page tracks 20 chats; this one came first, so the next new one pushes it out.
  trackSession(SID)
  for (let i = 0; i < 19; i++) trackSession(`sess-bed-${i}`)
  setHistoryCache(SID, copy())
  await act(async () => { root!.render([createElement(Newcomer, { key: 'new' }), createElement(Chat, { key: 'chat' })]) })

  expect(getHistoryCache(SID), 'the newcomer pushed the copy out').toBeUndefined()
  expect(commits.at(-1), 'the load still speaks of the copy on screen').toEqual(commits[0])
  expect(commits[0]).toMatchObject({ loading: false, phase2Pending: true, olderHidden: 56, forkBoundaryIndex: 2, initialUserText: 'Which trees need pruning?' })
})
