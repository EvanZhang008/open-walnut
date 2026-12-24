/**
 * The chat's raw read as the hook runs it (web/src/components/sessions/written-replies.tsx
 * useWrittenReplies), with real React on a DOM, fake clocks and the two history reads faked: it reads
 * only the rows the window draws, a read the server cannot give is retried and then given up, each
 * kind of read counts its own failures, a page that can never be read gives up its rows at once, one
 * the host could not read now is a failed read, and a session change aborts the read on its way.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const tailRead = vi.fn()
const pageRead = vi.fn()
vi.mock('../../web/src/api/sessions', () => ({ fetchSessionHistory: (...a: unknown[]) => tailRead(...a), fetchSessionHistoryBefore: (...a: unknown[]) => pageRead(...a) }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: (id: string) => id === 'chat_hidden_parts', useExperimentalFlags: () => ({}), experimentalOn: () => false }))
vi.mock('../../web/src/hooks/useHiddenPartsEngine', () => ({ useHiddenPartsEngine: () => false }))
vi.mock('../../web/src/hooks/useHiddenPartsUnseen', () => ({ useHiddenPartsUnseen: () => true }))
vi.mock('../../web/src/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useWrittenReplies, __resetWrittenRepliesForTesting } = await import('../../web/src/components/sessions/written-replies')
const { forgetWrittenAnswers, writtenReadSent } = await import('../../web/src/cache/written-answers')
const { WRITTEN_MARGIN_ROWS, WRITTEN_OVERLAP, windowFromId } = await import('../../web/src/components/sessions/written-replies-model')
type Row = import('../../web/src/components/sessions/written-replies-model').WrittenRow
type Replies = NonNullable<ReturnType<typeof useWrittenReplies>>

const T0 = Date.parse('2026-04-01T08:00:00.000Z')
const at = (n: number, s = 0) => new Date(T0 + n * 60_000 + s * 1000).toISOString()
const chat = (from: number, to: number): Row[] => Array.from({ length: to - from }, (_, k) => [
  { role: 'user', text: `ask ${from + k}`, timestamp: at(from + k) },
  { role: 'assistant', msgId: `msg_${from + k}`, text: `reply ${from + k}`, timestamp: at(from + k, 1) },
]).flat()
/** The server's rows for `rows`, each reply with its text as written. */
const served = (rows: Row[]) => rows.map((m) => (m.msgId ? { ...m, rawText: `Bed ${m.msgId.slice(4)} is weeded.` } : m))
const never = (signal?: AbortSignal) => new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted'))))

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let out: Replies | null = null
/** Rows the chat shows still wait for their read (the hook's `unread`). */
const unread = { current: false }
function Harness({ sid, rows, from, quiet }: { sid: string; rows: Row[]; from: string | null; quiet: boolean }) {
  out = useWrittenReplies(sid, rows, 'Claude Code', quiet, { sid, id: from }, unread)
  return null
}
async function draw(sid: string, rows: Row[], from: string | null = null, quiet = true) {
  await act(async () => { root!.render(createElement(Harness, { sid, rows, from, quiet })) })
}
/** The clock moves in steps, each its own act: React runs the effects a timer's state change asks for between them. */
async function advance(ms: number) {
  for (let left = ms; left > 0; left -= 250) await act(async () => { await vi.advanceTimersByTimeAsync(Math.min(250, left)) })
}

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
  tailRead.mockReset()
  pageRead.mockReset()
  // What a chat read is kept per session for the next chat of it: each test starts with none.
  __resetWrittenRepliesForTesting()
  forgetWrittenAnswers()
  out = null
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
})

describe('the chat\'s raw read, as the hook runs it', () => {
  it('reads only the rows the window draws: a chat of 2,000 held rows asks a tail of the window and its margin', async () => {
    const rows = chat(0, 1000)
    tailRead.mockImplementation(async (_sid: string, o: { tail: number }) => ({ messages: served(rows.slice(-o.tail)) }))
    await draw('s-garden', rows, windowFromId(rows, rows.length - 120))
    await advance(1000)
    expect(tailRead).toHaveBeenCalledTimes(1)
    expect(tailRead.mock.calls[0]![1].tail).toBe(120 - 1 + WRITTEN_MARGIN_ROWS + WRITTEN_OVERLAP)
    expect(pageRead).not.toHaveBeenCalled()
    expect(out!.byId.get('msg_999')).toBe('Bed 999 is weeded.')
    // A row far above the window is not read.
    expect(out!.read.has('msg_10')).toBe(false)
  })

  it('says that rows it shows wait for their read, from the first draw until the read answers (a kept place that lands waits on it)', async () => {
    const rows = chat(0, 40)
    let answer!: () => void
    tailRead.mockImplementation((_sid: string, o: { tail: number }) => new Promise((done) => { answer = () => done({ messages: served(rows.slice(-o.tail)) }) }))
    await draw('s-garden', rows, null)
    expect(unread.current).toBe(true)
    await advance(3000)
    expect(tailRead).toHaveBeenCalledTimes(1)
    expect(unread.current).toBe(true)
    await act(async () => { answer() })
    await advance(250)
    expect(unread.current).toBe(false)
    expect(out!.byId.get('msg_39')).toBe('Bed 39 is weeded.')
  })

  it('no window drawn yet: nothing is read', async () => {
    const rows = chat(0, 5)
    await act(async () => { root!.render(createElement(function NoWindow() { out = useWrittenReplies('s-garden', rows, 'Claude Code', true, undefined); return null })) })
    await advance(5000)
    expect(tailRead).not.toHaveBeenCalled()
  })

  it('a tail read that keeps failing is asked again, then its rows fall back with no text', async () => {
    const rows = chat(0, 5)
    tailRead.mockRejectedValue(new Error('host away'))
    await draw('s-garden', rows)
    await advance(60_000)
    expect(tailRead).toHaveBeenCalledTimes(4)
    expect(out!.read.has('msg_4')).toBe(true)
    expect(out!.byId.size).toBe(0)
    await advance(60_000)
    expect(tailRead).toHaveBeenCalledTimes(4)
  })

  it('failed page reads never use up the tail read\'s tries', async () => {
    let rows = chat(0, 60)
    // The tail answer was read from the end of the file only: the rows above it go to pages, which fail.
    tailRead.mockImplementationOnce(async () => ({ messages: served(rows.slice(-20)), windowed: true }))
    pageRead.mockRejectedValue(new Error('host slow'))
    await draw('s-garden', rows)
    await advance(300)
    await advance(300)
    expect(pageRead).toHaveBeenCalledTimes(1)
    // A new reply arrives while the page waits to be asked again: the tail read is due, and fails.
    tailRead.mockRejectedValue(new Error('host away'))
    rows = [...rows, ...chat(60, 61)]
    await draw('s-garden', rows)
    await advance(60_000)
    // Its own four tries, whatever the page used.
    expect(tailRead).toHaveBeenCalledTimes(1 + 4)
  })

  it('a page that can never be read (a journal) gives up every row above at once; one the host could not read now is retried and gives up only its own rows', async () => {
    const rows = chat(0, 60)
    tailRead.mockImplementation(async () => ({ messages: served(rows.slice(-20)), windowed: true }))
    pageRead.mockResolvedValue({ messages: [], reachedStart: false, unavailable: 'journal' })
    await draw('s-garden', rows)
    await advance(10_000)
    expect(pageRead).toHaveBeenCalledTimes(1)
    expect(out!.read.has('msg_0')).toBe(true)
    await act(async () => { root!.unmount() })
    root = createRoot(document.createElement('div'))
    pageRead.mockReset()
    pageRead.mockResolvedValue({ messages: [], reachedStart: false, unavailable: 'unreadable' })
    await draw('s-garden-2', rows)
    await advance(300)
    await advance(300)
    await advance(4000)
    // Asked again once, then its own rows are given up and the next page is for the rows above them.
    expect(pageRead.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(pageRead.mock.calls[0]![2]).toBe(pageRead.mock.calls[1]![2])
    expect(out!.read.has('msg_49')).toBe(true)
    expect(out!.read.has('msg_0')).toBe(false)
    expect(pageRead.mock.calls.at(-1)![2]).not.toBe(pageRead.mock.calls[0]![2])
  })

  it('a session change aborts the read on its way, and its late answer settles nothing', async () => {
    const rows = chat(0, 5)
    let signal: AbortSignal | undefined
    tailRead.mockImplementationOnce((_sid: string, o: { signal: AbortSignal }) => { signal = o.signal; return never(o.signal) })
    await draw('s-garden', rows)
    await advance(300)
    expect(signal?.aborted).toBe(false)
    tailRead.mockImplementation(async () => ({ messages: served(rows) }))
    await draw('s-orchard', rows)
    expect(signal?.aborted).toBe(true)
    await advance(300)
    expect(tailRead).toHaveBeenCalledTimes(2)
    expect(tailRead.mock.calls[1]![0]).toBe('s-orchard')
    expect(out!.byId.get('msg_4')).toBe('Bed 4 is weeded.')
  })
})

/** Rows as an open's own read answers them: each reply with its text as written. */
type Answered = Parameters<ReturnType<typeof writtenReadSent>>[0]
const brought = (rows: Row[]) => served(rows) as unknown as Answered

describe("what the chat's own open brings (cache/written-answers.ts)", () => {
  it('while its read is on its way nothing is asked; what it holds is read by it, in the draw that shows it', async () => {
    const rows = chat(0, 40)
    const done = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    await advance(3000)
    expect(tailRead).not.toHaveBeenCalled()
    expect(unread.current, 'its rows still wait').toBe(true)
    await act(async () => { done(brought(rows), 'current') })
    expect(unread.current).toBe(false)
    expect(out!.byId.get('msg_0')).toBe('Bed 0 is weeded.')
    await advance(3000)
    expect(tailRead).not.toHaveBeenCalled()
    expect(pageRead).not.toHaveBeenCalled()
  })

  it('a read that failed leaves the rows to the reader, as before', async () => {
    const rows = chat(0, 5)
    tailRead.mockImplementation(async () => ({ messages: served(rows) }))
    const done = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    await act(async () => { done([], 'stopgap') })
    await advance(300)
    expect(tailRead).toHaveBeenCalledTimes(1)
    expect(out!.byId.get('msg_4')).toBe('Bed 4 is weeded.')
  })

  it('a row it did not hold still waits for a read of its own, and so does one it held with other words', async () => {
    const rows = chat(0, 40)
    pageRead.mockImplementation(() => never())
    tailRead.mockImplementation(() => never())
    const older = rows.map((m) => (m.msgId === 'msg_39' ? { ...m, text: 'reply 39, cut sho' } : m))
    writtenReadSent('s-garden')(brought(older.slice(-20)), 'current')
    await draw('s-garden', rows)
    expect(unread.current, 'rows wait: the measure of an open counts them').toBe(true)
    expect(out!.read.has('msg_38')).toBe(true)
    expect(out!.read.has('msg_39'), 'other words').toBe(false)
    expect(out!.read.has('msg_0'), 'above what it held').toBe(false)
    await advance(300)
    expect(tailRead).toHaveBeenCalledTimes(1)
  })

  it('an answer asked before a turn ended does not say what was written after the last row: that row is read again', async () => {
    const rows = chat(0, 5)
    tailRead.mockImplementation(async () => ({ messages: served(rows) }))
    await draw('s-garden', rows, null, false)
    const done = writtenReadSent('s-garden')
    await advance(500)
    await draw('s-garden', rows, null, true)
    await act(async () => { done(brought(rows), 'current') })
    expect(out!.read.has('msg_3')).toBe(true)
    expect(unread.current).toBe(true)
    await advance(300)
    expect(tailRead).toHaveBeenCalledTimes(1)
    expect(unread.current).toBe(false)
  })
})
