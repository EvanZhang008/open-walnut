/**
 * The real useSessionHistory at a bump (a turn's end): a session whose first read answered empty
 * asks for what came after nothing (`since: 0`), and a chat switched to another session asks the
 * new one nothing with the old one's cursor.
 *
 * 2026-12-13 (task 9bceb9f2): tests/e2e/browser/history-keeps-shown.spec.ts red on main's CI, an
 * empty column sent no delta at its turn's end (web/src/hooks/turn-end-read.ts). Review of the
 * fix: in the render where a chat moves from A to B, the bump still read B as a delta with A's
 * cursor (`cursor.at > 0`), a request aborted at once.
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
}))
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: async (sessionId: string, opts: { since?: number; source?: string } = {}) => {
    fake.asks.push({ sessionId, since: opts.since, source: opts.source })
    const rows = fake.rows[sessionId] ?? []
    if (opts.since !== undefined) return { messages: rows.slice(opts.since), cursor: rows.length, delta: true }
    return { messages: rows, cursor: rows.length, delta: false }
  },
  fetchSessionHistoryBefore: async () => ({ messages: [] }),
}))
vi.mock('@/cache/session-cache', () => ({
  trackSession: () => {},
  getHistoryCache: () => undefined,
  setHistoryCache: () => {},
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
  fake.rows = {}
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

function Chat({ sid, version }: { sid: string; version: number }) {
  useSessionHistory(sid, version, true)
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
