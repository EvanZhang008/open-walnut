/**
 * The real useSessionHistory when a read starts between a delta's answer and the render that draws
 * it: the read names the cursor and the anchor of the same rows.
 *
 * 2026-12-17, in a trace of tests/e2e/browser/codex-stream-retry.spec.ts: the answer wrote the
 * cursor at once and the rows only through the state, mirrored into messagesRef at the next render.
 * The next read went out as since=2 with the anchor of the rows before (the prompt, tail 0), the
 * server sent the new row again, and the merge rebuilt the whole history. The rows are held state
 * now (web/src/hooks/held-state.ts; guard: tests/web/held-state-guard.test.ts).
 *
 * The moment is made exact: the answer of version 1 is settled from a layout effect of the commit
 * that renders version 2, so it lands after that render and before its effects start the next read.
 * Rendered the way tests/web/turn-end-read-hook.test.ts renders the hook.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useLayoutEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

type Row = { role: string; text: string; msgId: string }
type Ask = { since?: number; anchorMsgId?: string; anchorTail?: number }
type Opts = Ask & { source?: string }
const fake = vi.hoisted(() => ({
  asks: [] as Ask[],
  rows: [] as Row[],
  holdNextDelta: false,
  release: null as null | (() => void),
}))

/** What the server answers: a full read, or the rows after the anchor (the count when it has none). */
function answer(opts: Opts) {
  const rows = fake.rows
  if (opts.since === undefined) return { messages: rows, cursor: rows.length, delta: false }
  const at = opts.anchorMsgId ? rows.findIndex((r) => r.msgId === opts.anchorMsgId) : -1
  const from = at >= 0 ? at + 1 + (opts.anchorTail ?? 0) : opts.since
  return { messages: rows.slice(from), cursor: rows.length, delta: true }
}

vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: (_sessionId: string, opts: Opts = {}) => {
    if (opts.since !== undefined) fake.asks.push({ since: opts.since, anchorMsgId: opts.anchorMsgId, anchorTail: opts.anchorTail })
    if (opts.since === undefined || !fake.holdNextDelta) return Promise.resolve(answer(opts))
    fake.holdNextDelta = false
    // A thenable the test settles when it chooses: the hook's own .then runs inside release().
    return {
      then(ok?: (v: unknown) => unknown, ko?: (e: unknown) => unknown) {
        return new Promise((resolve, reject) => {
          fake.release = () => {
            fake.release = null
            try { resolve(ok ? ok(answer(opts)) : answer(opts)) } catch (e) { if (ko) resolve(ko(e)); else reject(e) }
          }
        })
      },
    }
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
  fake.rows = []
  fake.holdNextDelta = false
  fake.release = null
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

function Chat({ version }: { version: number }) {
  useSessionHistory('s-race', version, true)
  return null
}
/** Settles the held answer in the layout phase of the commit it first renders in. */
function SettleHeld() {
  useLayoutEffect(() => { fake.release?.() }, [])
  return null
}
function App({ version, settle }: { version: number; settle: boolean }) {
  return [createElement(Chat, { key: 'chat', version }), settle ? createElement(SettleHeld, { key: 'settle' }) : null]
}
const show = async (version: number, settle = false) => {
  await act(async () => { root!.render(createElement(App, { version, settle })) })
  await frames()
}
/** The row index the server slices after for an ask, by its anchor: equal to `since` when they agree. */
const anchoredAt = (ask: Ask) => fake.rows.findIndex((r) => r.msgId === ask.anchorMsgId) + 1 + (ask.anchorTail ?? 0)

describe('useSessionHistory: a read that starts before the last answer is drawn', () => {
  it('names the cursor and the anchor of the same rows', async () => {
    fake.rows = [{ role: 'user', text: 'q', msgId: 'u-1' }]
    await show(0)
    fake.rows = [...fake.rows, { role: 'assistant', text: 'a', msgId: 'a-1' }]
    fake.holdNextDelta = true
    await show(1)
    expect(fake.asks).toEqual([{ since: 1, anchorMsgId: 'u-1', anchorTail: 0 }])
    expect(fake.release, 'the answer of version 1 is still out').not.toBeNull()

    // Version 2 renders; version 1's answer lands in that commit, before its effects read again.
    await show(2, true)
    expect(fake.release, 'the held answer was settled').toBeNull()
    const next = fake.asks[1]
    expect(next, 'version 2 read again').toBeDefined()
    expect({ since: next!.since, anchoredAt: anchoredAt(next!) }).toEqual({ since: 2, anchoredAt: 2 })
    expect(next!.anchorMsgId).toBe('a-1')
  })
})
