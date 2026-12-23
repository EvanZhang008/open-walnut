/**
 * Which rows a page may name by their answer's tag (web/src/hooks/history-answer-tag.ts): the real
 * useSessionHistory over the real kept rows (memory and IndexedDB), and a server that keeps the rule of
 * src/web/routes/history-answer-tag.ts. Named for rows that are not that answer's, `unchanged` would
 * pass old rows off as current. So the server here notes the rows of every answer it tagged, and a read
 * that names one while the page keeps other rows fails the test, whatever way the rows were changed.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

type Row = { role: string; text: string; msgId: string; timestamp: string }
type Ask = { sid: string; since?: number; tail?: number; have?: string; source?: string }
const TAIL = 4
const fake = vi.hoisted(() => ({
  /** Each session's transcript, the rows of a fork's parent, and how many newest rows a read can reach (0: all). */
  rows: {} as Record<string, unknown[]>,
  parent: {} as Record<string, unknown[]>,
  window: 0,
  asks: [] as Array<{ sid: string; since?: number; tail?: number; have?: string; source?: string }>,
  recorded: [] as Array<{ outcome: string; unchanged?: boolean }>,
  tagged: new Map<string, string>(),
  kept: (() => undefined) as (sid: string) => { messages: unknown[] } | undefined,
  wrong: [] as string[],
  /** Holds a full read's answer, once worked out, until it settles; and a server that knows no tags. */
  gate: null as Promise<void> | null,
  untagged: false,
  heard: new Map<string, Set<(data: unknown) => void>>(),
}))
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T
vi.mock('@/api/ws', () => ({
  wsClient: {
    onEvent: (name: string, cb: (data: unknown) => void) => { fake.heard.set(name, (fake.heard.get(name) ?? new Set()).add(cb)) },
    offEvent: () => {}, subscribeAll: () => {}, sendRpc: async () => ({}),
  },
}))
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 4,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: async (sid: string, opts: { source?: string; since?: number; tail?: number; have?: string } = {}) => {
    fake.asks.push({ sid, ...opts })
    if (opts.source) return { messages: [] }
    const own = fake.rows[sid] ?? []
    const reach = fake.window ? own.slice(-fake.window) : own
    const all = [...(fake.parent[sid] ?? []), ...reach]
    if (opts.since !== undefined) return copy({ messages: all.slice(opts.since), cursor: all.length, total: all.length, delta: true })
    const rows = opts.tail === undefined ? all : all.slice(-opts.tail)
    const answer = copy({
      messages: rows, cursor: all.length, total: all.length, delta: false,
      ...(fake.parent[sid] ? { forkBoundaryIndex: Math.max(0, fake.parent[sid]!.length - (all.length - rows.length)) } : {}),
      ...(reach.length < own.length ? { windowed: true } : {}),
    })
    const sent = async <A,>(a: A): Promise<A> => { if (fake.gate) await fake.gate; return a }
    if (opts.have === undefined || fake.untagged) return sent(answer)
    const tag = `tag of ${JSON.stringify(answer)}`
    fake.tagged.set(tag, JSON.stringify(rows))
    if (opts.have && fake.tagged.get(opts.have) !== JSON.stringify(fake.kept(sid)?.messages)) fake.wrong.push(`${sid} named ${opts.have}`)
    return sent(opts.have === tag ? { ...answer, messages: [], unchanged: true, tag } : { ...answer, tag })
  },
  fetchSessionHistoryBefore: async (sid: string, before: string) => {
    const older = (fake.rows[sid] as Row[]).filter((r) => r.timestamp < before)
    return { messages: copy(older.slice(-2)), reachedStart: older.length <= 2 }
  },
}))
vi.mock('@/api/session-open-prime', () => ({ takeSessionOpenHistory: () => null }))
vi.mock('@/utils/session-open-latency', async (orig) => ({
  ...(await orig<typeof import('../../web/src/utils/session-open-latency')>()),
  noteSessionOpenSource: () => {},
  noteSessionReadHeld: () => () => {},
  sessionOpenCurrentRecorder: () => Object.assign((change: { outcome: string; unchanged?: boolean }) => { fake.recorded.push(change) }, { drop: () => {} }),
  sessionOpenStageRecorder: () => () => {},
}))

const cache = await import('../../web/src/cache/session-cache')
const idb = await import('../../web/src/cache/history-idb')
const { useSessionHistory } = await import('../../web/src/hooks/useSessionHistory')
const keptNow = (sid: string) => cache.getHistoryCache(sid)

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
const row = (i: number, text = `row ${i}`): Row => ({ role: i % 2 ? 'assistant' : 'user', text, msgId: `m-${i}`, timestamp: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString() })
const rows = (n: number) => Array.from({ length: n }, (_, i) => row(i))
const wait = async (ms = 60) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)) }) }

let root: ReturnType<typeof createRoot> | undefined
let shown: ReturnType<typeof useSessionHistory>
let S = ''
let seq = 0
beforeEach(() => {
  cache.__resetForTesting()
  S = `s-tag-${++seq}`
  Object.assign(fake, { rows: { [S]: rows(3) }, parent: {}, window: 0, asks: [], recorded: [], wrong: [], kept: keptNow, gate: null, untagged: false })
})
afterEach(async () => {
  await close()
  expect(fake.wrong, 'a tag named for rows that are not its answer\'s').toEqual([])
})
function Chat({ sid, version, visible }: { sid: string; version: number; visible: boolean }) {
  shown = useSessionHistory(sid, version, visible)
  return null
}
async function show(sid = S, version = 0, visible = true): Promise<void> {
  root ??= createRoot(document.createElement('div'))
  await act(async () => { root!.render(createElement(Chat, { sid, version, visible })) })
  await wait()
}
async function close(): Promise<void> { await act(async () => { root?.unmount() }); root = undefined }
/** The chat opened again: what its full read named, with the rows it then shows. */
async function reopen(sid = S): Promise<Ask> {
  await close()
  fake.asks = []
  fake.recorded = []
  await show(sid)
  const full = fake.asks.filter((a) => !a.source && a.since === undefined)
  expect(full).toHaveLength(1)
  return full[0]!
}
const texts = () => shown.messages.map((m) => m.text)
const newest = (n = TAIL, sid = S) => (fake.rows[sid] as Row[]).slice(-n).map((r) => r.text)

describe('a chat opened again', () => {
  it('with the rows its last full read brought: names them, gets none, and shows them', async () => {
    await show()
    expect(await reopen()).toMatchObject({ have: expect.stringContaining('tag of') })
    expect(texts()).toEqual(newest())
    expect(fake.recorded).toEqual([expect.objectContaining({ outcome: 'current', unchanged: true, rowsBefore: 3, rowsAfter: 3, keptRows: 3 })])
    // And the next one names them still.
    expect((await reopen()).have).toContain('tag of')
    expect(fake.recorded[0]?.unchanged).toBe(true)
  })

  it('and something was written that no event told of: named, and the answer is whole', async () => {
    await show()
    fake.rows[S] = [...rows(2), row(2, 'reworded')]
    expect((await reopen()).have).toContain('tag of')
    expect(texts()).toEqual(newest())
    expect(fake.recorded[0]?.unchanged).toBeUndefined()
  })

  it('after a turn end its open chat read as a delta: names nothing', async () => {
    await show()
    fake.rows[S] = rows(5)
    await show(S, 1)
    expect(texts()).toEqual(['row 0', 'row 1', 'row 2', 'row 3', 'row 4'])
    expect((await reopen()).have).toBe('')
    expect(texts()).toEqual(['row 0', 'row 1', 'row 2', 'row 3', 'row 4'])
  })

  it('after an event brought rows to a chat no one shows: names nothing', async () => {
    await show()
    await close()
    fake.rows[S] = rows(5)
    for (const cb of fake.heard.get('session:batch-completed') ?? []) cb({ sessionId: S })
    await vi.waitFor(() => expect(cache.getHistoryCache(S)?.messages).toHaveLength(5), { timeout: 5_000 })
    expect((await reopen()).have).toBe('')
    expect(texts()).toEqual(['row 0', 'row 1', 'row 2', 'row 3', 'row 4'])
  })

  it('after an event that brought no rows: names them still', async () => {
    await show()
    await close()
    fake.asks = []
    for (const cb of fake.heard.get('session:batch-completed') ?? []) cb({ sessionId: S })
    await vi.waitFor(() => expect(fake.asks.filter((a) => a.since === 3)).toHaveLength(1), { timeout: 5_000 })
    await wait()
    expect((await reopen()).have).toContain('tag of')
    expect(fake.recorded[0]?.unchanged).toBe(true)
    expect(texts()).toEqual(newest())
  })

  it('out of sight: asks once it is shown, for the rows it drew, whatever the kept ones became', async () => {
    await show()
    await close()
    const drawn = cache.getHistoryCache(S)!
    fake.asks = []
    fake.recorded = []
    await show(S, 0, false)
    expect(fake.asks).toEqual([])
    // A row that came and was taken back (a rewind) while the read was held: the transcript is the one named.
    cache.setHistoryCache(S, { messages: rows(4) as never, msgCount: 4 })
    fake.kept = () => drawn
    await show(S, 0, true)
    expect(fake.asks.map((a) => a.have)).toEqual([drawn.answer!.tag])
    expect(fake.recorded[0]?.unchanged).toBe(true)
    expect(texts()).toEqual(['row 0', 'row 1', 'row 2'])
    // What it keeps is that answer again, with its own rows.
    fake.kept = keptNow
    expect((await reopen()).have).toBe(drawn.answer!.tag)
  })

  it('and rows changed while its read was on its way: ends as with the whole answer, and names no other rows', async () => {
    const run = async (untagged: boolean) => {
      S = `${S}-${untagged ? 'whole' : 'tagged'}`
      Object.assign(fake, { rows: { [S]: rows(3) }, untagged, asks: [], recorded: [] })
      await show()
      await close()
      let land = () => {}
      fake.gate = new Promise<void>((r) => { land = r })
      await show()
      expect(fake.recorded).toHaveLength(1)
      const newer = { ...cache.getHistoryCache(S)!, messages: rows(5) as never[], msgCount: 5 }
      cache.setHistoryCache(S, newer)
      fake.rows[S] = rows(5)
      land()
      fake.gate = null
      await wait()
      const landed = { unchanged: fake.recorded[1]?.unchanged, texts: texts(), kept: cache.getHistoryCache(S)!.messages.map((m) => m.text) }
      // The next open names an answer only with that answer's rows (afterEach), and ends on the newest.
      await reopen()
      return { ...landed, next: texts() }
    }
    const whole = await run(true)
    const tagged = await run(false)
    expect(tagged).toEqual({ ...whole, unchanged: true })
    expect(tagged.next).toEqual(newest())
  })

  it('after its rows were changed by a writer that kept the rest of the entry: names nothing', async () => {
    await show()
    await close()
    const entry = cache.getHistoryCache(S)!
    expect(entry.answer?.tag).toContain('tag of')
    cache.setHistoryCache(S, { ...entry, messages: entry.messages.map((m, i) => (i === 1 ? { ...m, text: 'edited' } : m)) })
    expect((await reopen()).have).toBe('')
    expect(texts()).toEqual(newest())
  })

  it('after "Load earlier" brought the whole history: names nothing', async () => {
    fake.rows[S] = rows(9)
    await show()
    expect(texts()).toEqual(newest())
    await act(async () => { shown.loadFullHistory() })
    await wait()
    expect(texts()).toHaveLength(9)
    expect((await reopen()).have).toBe('')
    expect(texts()).toHaveLength(9)
  })

  it('after an older page of a windowed history: names nothing, and its rows stay', async () => {
    fake.rows[S] = rows(9)
    fake.window = TAIL
    await show()
    await act(async () => { shown.loadFullHistory() })
    await wait()
    expect(texts()).toEqual(newest(6))
    // Nor does the read that answered under those rows let the next open name them.
    for (let i = 0; i < 2; i++) {
      expect((await reopen()).have).toBe('')
      expect(texts()).toEqual(newest(6))
    }
  })

  it('after another session was shown in its place: each names its own answer', async () => {
    const other = `${S}-b`
    fake.rows[other] = [row(0, 'other')]
    await show()
    await show(other)
    expect(texts()).toEqual(['other'])
    fake.asks = []
    await show(S)
    expect(fake.asks.find((a) => a.sid === S && !a.source)?.have).toContain('row 2')
    expect(texts()).toEqual(newest())
    await show(other)
    expect(fake.asks.find((a) => a.sid === other && !a.source)?.have).toContain('other')
    expect(texts()).toEqual(['other'])
  })

  it("a fork whose parent's rows changed: named, and the answer is whole", async () => {
    fake.parent[S] = [row(90, 'parent')]
    await show()
    expect((await reopen()).have).toContain('parent')
    expect(fake.recorded[0]?.unchanged).toBe(true)
    fake.parent[S] = [row(90, 'parent, reworded')]
    await reopen()
    expect(fake.recorded[0]?.unchanged).toBeUndefined()
    expect(texts()[0]).toBe('parent, reworded')
  })
})

describe('a page loaded again, with the rows IndexedDB kept', () => {
  const reload = async () => {
    await close()
    idb.flushHistoryWrites()
    await wait()
    cache.__resetForTesting()
    // The page asks after it took the stored entry into memory (what fake.kept reads).
  }

  it('names the answer that brought them', async () => {
    await show()
    await reload()
    expect((await reopen()).have).toContain('tag of')
    expect(texts()).toEqual(newest())
    expect(fake.recorded[0]?.unchanged).toBe(true)
  })

  it('stored by another window since: names the answer of the rows it reads, or nothing for rows with none', async () => {
    await show()
    await close()
    idb.flushHistoryWrites()
    await wait()
    vi.resetModules()
    const other = { cache: await import('../../web/src/cache/session-cache'), idb: await import('../../web/src/cache/history-idb') }
    expect(other.cache).not.toBe(cache)
    const { fetchSessionHistory } = await import('@/api/sessions')
    const stores = async (entry: Parameters<typeof cache.setHistoryCache>[1]) => {
      other.cache.setHistoryCache(S, entry)
      other.idb.flushHistoryWrites()
      await wait()
    }
    // The other window opened the chat after more was written.
    fake.rows[S] = rows(4)
    const theirs = await fetchSessionHistory(S, { tail: TAIL, have: '' })
    await stores({ messages: theirs.messages, msgCount: 4, answer: { tag: theirs.tag!, rows: theirs.messages } })
    // This one still holds its own rows and their tag: they are not the answer any more.
    expect((await reopen()).have).toContain('row 2')
    expect(fake.recorded[0]?.unchanged).toBeUndefined()
    expect(texts()).toEqual(newest())
    await reload()
    expect((await reopen()).have).toBe(theirs.tag)
    expect(fake.recorded[0]?.unchanged).toBe(true)
    // Then a turn end brought the other window a row, over the stored entry that had a tag.
    await reload()
    fake.rows[S] = rows(5)
    await stores({ messages: rows(5) as never, msgCount: 5 })
    expect((await reopen()).have).toBe('')
    expect(texts()).toEqual(newest(5))
  })

  it('stored before answers had tags: names nothing', async () => {
    cache.setHistoryCache(S, { messages: copy(rows(3)) as never, msgCount: 3 })
    await reload()
    expect((await reopen()).have).toBe('')
    expect(texts()).toEqual(newest())
  })

  it('keeps one whole answer longer than the tail, and names nothing for rows it cut', async () => {
    const stored = async (n: number) => {
      const messages = rows(n) as never[]
      const sid = `${S}-${n}`
      cache.setHistoryCache(sid, { messages, msgCount: n, answer: { tag: 't', rows: messages } })
      idb.flushHistoryWrites()
      await wait()
      const e = await idb.idbGetHistory(sid)
      return { rows: e?.messages.length, same: e?.answer?.rows === e?.messages, tag: e?.answer?.tag }
    }
    expect(await stored(450)).toEqual({ rows: 450, same: true, tag: 't' })
    expect(await stored(600)).toEqual({ rows: 600, same: true, tag: 't' })
    expect(await stored(601)).toEqual({ rows: 400, same: false, tag: undefined })
  })
})
