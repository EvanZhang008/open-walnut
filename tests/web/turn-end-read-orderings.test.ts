/**
 * An open chat reads its session at each turn's end alone (web/src/cache/session-cache.ts
 * readsTurnEnds), so it must read it in every order the turn's end, its own mount and its first
 * read's answer can come in, and read a delta whenever a read already gave it a cursor, 0 included.
 *
 * 2026-12-13 (task 9bceb9f2), tests/e2e/browser/history-keeps-shown.spec.ts red on main's CI: a
 * column whose first read answered empty (cursor 0) treated its turn end as a first load, so it
 * sent no delta; only the session cache's background `?since=0` read had, and that read was left
 * to the chat by de4086f03f. The decision is web/src/hooks/turn-end-read.ts; the hook takes every
 * answered cursor through adoptCursor, which marks it known.
 */
import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { bumpReadOf } from '../../web/src/hooks/turn-end-read'

const ws = vi.hoisted(() => ({ handlers: new Map<string, Array<(data: unknown) => void>>() }))
const api = vi.hoisted(() => ({ fetchSessionHistory: vi.fn(async () => ({ messages: [], total: 0, delta: true })) }))

vi.mock('@/api/ws', () => ({
  wsClient: {
    onEvent: (name: string, cb: (data: unknown) => void) => { ws.handlers.set(name, [...(ws.handlers.get(name) ?? []), cb]) },
    offEvent: () => {},
    subscribeAll: () => () => {},
    onConnectionChange: () => () => {},
    sendRpc: async () => null,
  },
}))
vi.mock('@/api/sessions', async (orig) => ({ ...(await orig<Record<string, unknown>>()), fetchSessionHistory: api.fetchSessionHistory }))

const { __resetForTesting, readsTurnEnds, trackSession } = await import('@/cache/session-cache')

const SID = 'session-turn-end-orderings'
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve() }

type Step = 'mount' | 'answer' | 'turnEnd'
type Read = 'cache-delta' | 'chat-delta' | 'chat-first-load'

/** Every order of the three steps (an answer only comes after the chat mounted). */
function orders(): Step[][] {
  const all: Step[][] = []
  const steps: Step[] = ['mount', 'answer', 'turnEnd']
  const walk = (left: Step[], acc: Step[]) => {
    if (!left.length) { all.push(acc); return }
    for (const s of left) walk(left.filter((x) => x !== s), [...acc, s])
  }
  walk(steps, [])
  return all.filter((o) => o.indexOf('mount') < o.indexOf('answer'))
}

/**
 * Plays one order against the real session cache and the chat's real bump decision, for a
 * session whose first read answers EMPTY (the column of the CI failure). Returns the reads
 * that covered the turn's end.
 */
async function play(order: Step[], firstAnswerRows: number): Promise<Read[]> {
  const reads: Read[] = []
  let release: (() => void) | undefined
  const cursor = { at: 0, known: false }
  for (const step of order) {
    if (step === 'mount') {
      release = readsTurnEnds(SID)
    } else if (step === 'answer') {
      cursor.at = firstAnswerRows
      cursor.known = true
    } else {
      api.fetchSessionHistory.mockClear()
      for (const cb of ws.handlers.get('session:batch-completed') ?? []) cb({ sessionId: SID, count: 1 })
      await settle()
      if (api.fetchSessionHistory.mock.calls.length) reads.push('cache-delta')
      // A mounted chat bumps its history at the turn's end; a chat mounted later reads it in its first load.
      if (release) reads.push(bumpReadOf(1, cursor) === 'delta' ? 'chat-delta' : 'chat-first-load')
    }
  }
  release?.()
  return reads
}

beforeEach(() => {
  __resetForTesting()
  api.fetchSessionHistory.mockClear()
  trackSession(SID)
})

describe('a turn\'s end is read in every order of the chat\'s mount, its first answer and the event', () => {
  for (const rows of [0, 4]) {
    for (const order of orders()) {
      it(`${order.join(' → ')} (first answer holds ${rows} rows)`, async () => {
        const reads = await play(order, rows)
        const answeredFirst = order.indexOf('answer') < order.indexOf('turnEnd')
        const mountedFirst = order.indexOf('mount') < order.indexOf('turnEnd')
        if (!mountedFirst) {
          // Nobody shown reads it: the cache does, and the chat's own first load comes later.
          expect(reads).toEqual(['cache-delta'])
        } else if (answeredFirst) {
          // The chat holds a cursor a read gave it, 0 or more: one delta after it, and only that.
          expect(reads).toEqual(['chat-delta'])
        } else {
          // The first read is still on its way: the chat's first load again, which holds the turn.
          expect(reads).toEqual(['chat-first-load'])
        }
      })
    }
  }
})

describe('the bump decision', () => {
  it('a known cursor reads a delta, 0 included; an unknown 0 is still the first load', () => {
    expect(bumpReadOf(1, { at: 0, known: true })).toBe('delta')
    expect(bumpReadOf(1, { at: 3, known: true })).toBe('delta')
    expect(bumpReadOf(1, { at: 0, known: false })).toBe('first-load')
    expect(bumpReadOf(0, { at: 3, known: true })).toBe('first-load')
  })

  // A new site that takes a cursor from an answer without marking it known would bring the CI
  // failure back for that path: every answered cursor goes through adoptCursor. This scan cannot
  // see an answer path that never touches the cursor (an early return on an empty answer): the
  // real hook's own case in tests/web/turn-end-read-hook.test.ts covers that.
  it('useSessionHistory takes every answered cursor through adoptCursor and decides by bumpReadOf', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/hooks/useSessionHistory.ts'), 'utf8')
    const direct = src.split('\n').filter((l) => /cursorRef\.current = /.test(l) && !/cursorRef\.current = 0;/.test(l) && !/const adoptCursor/.test(l))
    expect(direct, 'set the cursor of an answer with adoptCursor(...)').toEqual([])
    expect(src).toContain('bumpReadOf(')
    expect(src).toContain('cursorKnownRef.current')
  })
})
