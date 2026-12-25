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
import { createElement, act, useEffect, useLayoutEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

/** What the chat draws: hidden parts in place, its replies as thread cards. */
const on = vi.hoisted(() => ({ hidden: true, cards: false as boolean | undefined }))
const tailRead = vi.fn()
const pageRead = vi.fn()
vi.mock('../../web/src/api/sessions', () => ({ fetchSessionHistory: (...a: unknown[]) => tailRead(...a), fetchSessionHistoryBefore: (...a: unknown[]) => pageRead(...a) }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimental: (id: string) => id === 'chat_hidden_parts' && on.hidden, useExperimentalFlags: () => ({}), experimentalOn: (id: string) => id === 'threads_chat_cards' }))
vi.mock('../../web/src/hooks/useHiddenPartsEngine', () => ({ useHiddenPartsEngine: () => false }))
vi.mock('../../web/src/hooks/useHiddenPartsUnseen', () => ({ useHiddenPartsUnseen: () => true }))
vi.mock('../../web/src/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useWrittenReplies, __resetWrittenRepliesForTesting } = await import('../../web/src/components/sessions/written-replies')
const { chatReadsWritten, forgetWrittenAnswers, writtenReadSent } = await import('../../web/src/cache/written-answers')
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
/** How often the chat was drawn: each draw of a real one draws its rows and their cards. */
let draws = 0
/** Rows the chat shows still wait for their read (the hook's `unread`). */
const unread = { current: false }
/** What runs once, right after a commit and before its effects: a task the browser puts between the two. */
let afterCommit: (() => void) | undefined
function Harness({ sid, rows, from, quiet }: { sid: string; rows: Row[]; from: string | null; quiet: boolean }) {
  draws++
  out = useWrittenReplies(sid, rows, 'Claude Code', quiet, { sid, id: from }, unread, on.cards)
  useLayoutEffect(() => { const run = afterCommit; afterCommit = undefined; run?.() })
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
  // A frame every 16 ms of the test's clock.
  g.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 16)
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  tailRead.mockReset()
  pageRead.mockReset()
  // What a chat read is kept per session for the next chat of it: each test starts with none.
  __resetWrittenRepliesForTesting()
  forgetWrittenAnswers()
  on.hidden = true; on.cards = false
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
  it('while its read is on its way nothing is asked; what it holds is read by it, once its rows are painted', async () => {
    const rows = chat(0, 40)
    const done = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    await advance(3000)
    expect(tailRead).not.toHaveBeenCalled()
    expect(unread.current, 'its rows still wait').toBe(true)
    await act(async () => { done(brought(rows), 'current') })
    await advance(50)
    expect(unread.current).toBe(false)
    expect(out!.byId.get('msg_0')).toBe('Bed 0 is weeded.')
    await advance(3000)
    expect(tailRead).not.toHaveBeenCalled()
    expect(pageRead).not.toHaveBeenCalled()
  })

  it('its answer draws nothing by itself: the rows it brings are drawn once with no text, and their text after the frame an open\'s first screen is noted in', async () => {
    const before = chat(0, 20)
    const after = chat(0, 21)
    const screen = writtenReadSent('s-garden')
    await draw('s-garden', before)
    await act(async () => { screen(brought(before), 'screen') })
    await advance(50)
    expect(unread.current).toBe(false)
    const whole = writtenReadSent('s-garden')
    const drawn = draws
    await act(async () => { whole(brought(after), 'current') })
    expect(draws, 'the rows of before are not drawn again ahead of the new ones').toBe(drawn)
    await draw('s-garden', after)
    expect(draws, 'the new rows, in one draw').toBe(drawn + 1)
    expect(out!.byId.has('msg_20')).toBe(false)
    expect(unread.current, 'and the chat still says it waits for their text').toBe(true)
    // The page notes the first screen in the second frame after its rows (session-open-latency.ts, two requestAnimationFrame).
    let noted = -1
    requestAnimationFrame(() => requestAnimationFrame(() => { noted = draws }))
    // A frame, then the next (a draw asked for in the first is made at its end).
    await advance(17)
    await advance(16)
    expect(noted, 'no draw for the text before that').toBe(drawn + 1)
    await advance(50)
    expect(out!.byId.get('msg_20')).toBe('Bed 20 is weeded.')
    expect(unread.current).toBe(false)
    await advance(3000)
    expect(tailRead).not.toHaveBeenCalled()
  })

  it('a wait that began before the rows were drawn ends with them: their text comes two frames after they do, never at once', async () => {
    const rows = chat(0, 20)
    await draw('s-garden', [])
    await act(async () => { writtenReadSent('s-garden')(brought(rows), 'current') })
    // One frame on; the second comes right after the rows are drawn, before anything counts from them.
    await advance(17)
    afterCommit = () => { vi.advanceTimersByTime(20) }
    await draw('s-garden', rows)
    expect(out!.byId.size, 'the rows are drawn by their words first').toBe(0)
    expect(unread.current).toBe(true)
    let noted = -1
    requestAnimationFrame(() => requestAnimationFrame(() => { noted = out!.byId.size }))
    await advance(17)
    await advance(16)
    expect(noted, 'none in the frame an open\'s first screen is noted in').toBe(0)
    await advance(50)
    expect(out!.byId.get('msg_19')).toBe('Bed 19 is weeded.')
    expect(unread.current).toBe(false)
    await advance(3000)
    expect(tailRead).not.toHaveBeenCalled()
  })

  it("the first screen's text waits for the whole read about to land: its rows come first, and the text is drawn once, for all of them", async () => {
    const first = chat(20, 40)
    const all = chat(0, 40)
    const screen = writtenReadSent('s-garden')
    const whole = writtenReadSent('s-garden')
    await draw('s-garden', first)
    await act(async () => { screen(brought(first), 'screen') })
    await advance(80)
    expect(out!.byId.size, 'no text ahead of the rows on their way').toBe(0)
    const drawn = draws
    await act(async () => { whole(brought(all), 'current') })
    // In, and not on the page yet: its rows are handed to the chat some moments after.
    await advance(60)
    expect(draws, 'nor between its answer and its rows').toBe(drawn)
    await draw('s-garden', all)
    expect(draws, 'the rows').toBe(drawn + 1)
    await advance(50)
    expect(out!.byId.size).toBe(40)
    expect(draws, 'their text, in one draw').toBe(drawn + 2)
    // What the first screen waited out is over too: nothing is drawn again.
    await advance(1000)
    expect(draws).toBe(drawn + 2)
    expect(unread.current).toBe(false)
    expect(tailRead).not.toHaveBeenCalled()
  })

  it('a whole read that takes long holds the text of the first screen up for a moment only', async () => {
    const first = chat(20, 40)
    const all = chat(0, 40)
    const screen = writtenReadSent('s-garden')
    const whole = writtenReadSent('s-garden')
    await draw('s-garden', first)
    await act(async () => { screen(brought(first), 'screen') })
    await advance(200)
    expect(out!.byId.size).toBe(20)
    await advance(3000)
    expect(tailRead).not.toHaveBeenCalled()
    await act(async () => { whole(brought(all), 'current') })
    await draw('s-garden', all)
    await advance(50)
    expect(out!.byId.size).toBe(40)
    expect(unread.current).toBe(false)
  })

  it('a whole read that answers in that moment and changes no row: the text is drawn with it', async () => {
    const rows = chat(0, 20)
    const screen = writtenReadSent('s-garden')
    const whole = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    await act(async () => { screen(brought(rows), 'screen') })
    await advance(60)
    await act(async () => { whole(closed(rows), 'current') })
    await advance(150)
    expect(out!.byId.size).toBe(20)
    expect(out!.asides.get('msg_19'), 'by the whole read, asked last').toEqual([DURATION])
    expect(unread.current).toBe(false)
    expect(tailRead).not.toHaveBeenCalled()
  })

  it('the rows the window draws take their text first, and those above them after its frame: no more rows in a draw than a read of the reader held', async () => {
    const rows = chat(0, 400)
    const from = windowFromId(rows, rows.length - 40)
    await draw('s-garden', rows, from)
    await act(async () => { writtenReadSent('s-garden')(brought(rows), 'current') })
    // A frame at a time: what one asks for is drawn before the next.
    const frame = () => act(async () => { await vi.advanceTimersByTimeAsync(17) })
    await frame(); await frame()
    expect(out!.byId.has('msg_399')).toBe(true)
    expect(out!.read.size, 'the window and its margin').toBeLessThanOrEqual((40 + WRITTEN_MARGIN_ROWS) / 2 + 1)
    expect(unread.current, 'every row it draws is read').toBe(false)
    await frame(); await frame()
    expect(out!.byId.size).toBe(400)
    await advance(3000)
    expect(tailRead).not.toHaveBeenCalled()
    expect(pageRead).not.toHaveBeenCalled()
  })

  it('a host that is still sending answers the whole read with "still loading" a few times: nothing more is asked meanwhile, nor after', async () => {
    const rows = chat(0, 20)
    let whole = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    for (let k = 0; k < 5; k++) {
      await advance(1500)
      // The answer holds what the server had; the chat's history asks again at once (useSessionHistory.ts fetchJoiningLoad).
      await act(async () => { whole(brought(rows.slice(0, 5)), 'stopgap'); whole = writtenReadSent('s-garden') })
    }
    await advance(1500)
    expect(out!.byId.size, 'rows shown while the host is asked say nothing of what was written').toBe(0)
    await act(async () => { whole(brought(rows), 'current') })
    await advance(50)
    expect(out!.byId.get('msg_19')).toBe('Bed 19 is weeded.')
    await advance(5000)
    expect(tailRead).not.toHaveBeenCalled()
    expect(pageRead).not.toHaveBeenCalled()
  })

  it('a read that failed leaves the rows to the reader, as before', async () => {
    const rows = chat(0, 5)
    tailRead.mockImplementation(async () => ({ messages: served(rows) }))
    const done = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    await act(async () => { done([], 'stopgap') })
    await advance(50)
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
    await advance(50)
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
    await advance(50)
    expect(out!.read.has('msg_3')).toBe(true)
    expect(unread.current).toBe(true)
    await advance(300)
    expect(tailRead).toHaveBeenCalledTimes(1)
    expect(unread.current).toBe(false)
  })

  /** The line the engine writes after a turn's last row, some moments later. */
  const DURATION = { who: 'engine', kind: 'system:turn_duration', text: '136 s', after: true }
  const closed = (rows: Row[]) => served(rows).map((m, i) => (i === rows.length - 1 ? { ...m, asides: [DURATION] } : m)) as unknown as Answered

  it('an answer asked before a turn ended still says what its last row was written as: only the lines after it are read again', async () => {
    const rows = chat(0, 5)
    await draw('s-garden', rows.slice(0, -2), null, false)
    // The first screen asked again as the turn ends has the new reply; the whole read asked next goes out before the late lines are looked for.
    const screen = writtenReadSent('s-garden')
    await draw('s-garden', rows, null, true)
    const whole = writtenReadSent('s-garden')
    await act(async () => { screen(brought(rows), 'screen') })
    await advance(250)
    expect(out!.byId.get('msg_4'), 'its text, with the whole read still out').toBe('Bed 4 is weeded.')
    expect(unread.current, 'the lines after it are still to be read').toBe(true)
    tailRead.mockImplementation(async (_sid: string, o: { tail: number }) => ({ messages: closed(rows).slice(-o.tail) }))
    await advance(3000)
    await act(async () => { whole(brought(rows), 'current') })
    await advance(1000)
    expect(out!.asides.get('msg_4')).toEqual([DURATION])
    expect(unread.current).toBe(false)
  })

  it('a whole read asked before a turn ended holds up no read of its last row; one asked after it does', async () => {
    const rows = chat(0, 5)
    const early = writtenReadSent('s-garden')
    await draw('s-garden', rows, null, false)
    await advance(1000)
    expect(tailRead, 'it brings these rows').not.toHaveBeenCalled()
    await draw('s-garden', rows, null, true)
    // The page asks its whole read anew as the turn ends: that one waits its turn behind the first.
    const queued = writtenReadSent('s-garden')
    tailRead.mockImplementation(async () => ({ messages: served(rows) }))
    await advance(300)
    expect(tailRead, 'the lines a turn ends with are not in it').toHaveBeenCalledTimes(1)
    // Once more for a line written late.
    await advance(3000)
    expect(tailRead).toHaveBeenCalledTimes(2)
    await act(async () => { early([], 'stopgap'); queued([], 'stopgap') })
    const more = chat(0, 6)
    writtenReadSent('s-garden')
    await draw('s-garden', more)
    await advance(3000)
    expect(tailRead, 'that one brings them').toHaveBeenCalledTimes(2)
  })

  it('a chat says whether it reads them, before its own reads go out: one that draws cards does, one drawn plain does not, one whose task is not known yet leaves it open', async () => {
    on.hidden = false; on.cards = undefined
    await draw('s-unknown', chat(0, 2))
    expect(chatReadsWritten('s-unknown')).toBe(true)
    on.cards = true
    let atFetch: boolean | undefined
    // The chat's history hook asks in an effect after the commit, as this one.
    function Chat() { useWrittenReplies('s-cards', [], 'Claude Code', true, undefined, undefined, on.cards); useEffect(() => { atFetch = chatReadsWritten('s-cards') }, []); return null }
    await act(async () => { root!.render(createElement(Chat)) })
    expect(atFetch).toBe(true)
    on.cards = false
    await draw('s-plain', chat(0, 2))
    expect(chatReadsWritten('s-plain')).toBe(false)
    await act(async () => { root!.render(createElement(Chat)) })
    expect(chatReadsWritten('s-cards'), 'drawn plain now').toBe(false)
    on.cards = undefined
    await draw('s-cards', chat(0, 2))
    expect(chatReadsWritten('s-cards'), 'what was known of it stands').toBe(false)
  })

  it('a saved first screen that answers after the whole read takes nothing away: it may be from before the last lines were written', async () => {
    const rows = chat(0, 20)
    tailRead.mockImplementation(async () => ({ messages: closed(rows) }))
    const screen = writtenReadSent('s-garden')
    const whole = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    await act(async () => { whole(closed(rows), 'current') })
    await advance(50)
    expect(out!.asides.get('msg_19')).toEqual([DURATION])
    // Saved before the turn's closing line was written, with the same rows.
    await act(async () => { screen(brought(rows), 'screen') })
    await advance(50)
    expect(out!.asides.get('msg_19')).toEqual([DURATION])
    await advance(3000)
    expect(out!.asides.get('msg_19')).toEqual([DURATION])
    expect(tailRead).not.toHaveBeenCalled()
  })

  it('both answers in before the chat draws, in that order too: the whole read is the one read by', async () => {
    const rows = chat(0, 20)
    const screen = writtenReadSent('s-garden')
    const whole = writtenReadSent('s-garden')
    whole(closed(rows), 'current')
    screen(brought(rows), 'screen')
    await draw('s-garden', rows)
    await advance(50)
    expect(out!.asides.get('msg_19')).toEqual([DURATION])
  })

  it("an answer says what stands beside a row once: the lines read since at the turn's end stay when the next message comes", async () => {
    let rows = chat(0, 5)
    // The host is slow from the second read on: what the first one brought must stand meanwhile.
    tailRead.mockImplementationOnce(async () => ({ messages: closed(rows) })).mockImplementation(() => never())
    await draw('s-garden', rows, null, false)
    writtenReadSent('s-garden')(brought(rows), 'current')
    await act(async () => {})
    await advance(500)
    await draw('s-garden', rows, null, true)
    await advance(300)
    expect(tailRead).toHaveBeenCalledTimes(1)
    expect(out!.asides.get('msg_4'), "read at the turn's end").toEqual([DURATION])
    rows = [...rows, { role: 'user', msgId: 'ask_5', text: 'and bed 5?', timestamp: at(5) }]
    await draw('s-garden', rows, null, false)
    expect(out!.asides.get('msg_4')).toEqual([DURATION])
  })

  it("a turn that ends while the whole read is on its way: its closing lines, read since, stay when the next message comes", async () => {
    let rows = chat(0, 5)
    tailRead.mockImplementationOnce(async () => ({ messages: closed(rows) })).mockImplementation(() => never())
    await draw('s-garden', rows, null, false)
    const whole = writtenReadSent('s-garden')
    await advance(250)
    await draw('s-garden', rows, null, true)
    // Asked before the turn ended: it says nothing of what follows the last row, which the reader reads.
    await act(async () => { whole(brought(rows), 'current') })
    await advance(50)
    await advance(300)
    expect(out!.asides.get('msg_4')).toEqual([DURATION])
    rows = [...rows, { role: 'user', msgId: 'ask_5', text: 'and bed 5?', timestamp: at(5) }]
    await draw('s-garden', rows, null, false)
    expect(out!.asides.get('msg_4')).toEqual([DURATION])
  })

  it('a chat left and come back to within the time its answer is held: what was read since that answer stays, also with the host away', async () => {
    const rows = chat(0, 5)
    tailRead.mockImplementationOnce(async () => ({ messages: closed(rows) })).mockImplementation(() => never())
    await draw('s-garden', rows, null, false)
    writtenReadSent('s-garden')(brought(rows), 'current')
    await act(async () => {})
    await advance(500)
    await draw('s-garden', rows, null, true)
    await advance(300)
    expect(out!.asides.get('msg_4')).toEqual([DURATION])
    await act(async () => { root!.unmount() })
    root = createRoot(document.createElement('div'))
    const back = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    expect(out!.asides.get('msg_4'), 'in the first draw').toEqual([DURATION])
    // The host is away: only the copy held of it comes.
    await act(async () => { back(brought(rows), 'stopgap') })
    await advance(50)
    expect(out!.asides.get('msg_4')).toEqual([DURATION])
    expect(unread.current, 'the last row is asked for again, as at any open').toBe(true)
  })

  it('a saved first screen that comes after the reader read the rows itself takes nothing away either', async () => {
    const rows = chat(0, 5)
    tailRead.mockImplementation(async () => ({ messages: closed(rows) }))
    await draw('s-garden', rows)
    await advance(300)
    expect(out!.asides.get('msg_4')).toEqual([DURATION])
    writtenReadSent('s-garden')(brought(rows), 'screen')
    await act(async () => {})
    expect(out!.asides.get('msg_4')).toEqual([DURATION])
  })

  it.each(['answers', 'fails'])("the reader's own read, asked before the whole read and in after it, takes nothing away when it %s", async (end) => {
    const first = chat(20, 40)
    const all = chat(0, 40)
    let answer!: (ok: boolean) => void
    tailRead.mockImplementationOnce(() => new Promise((done, fail) => { answer = (ok) => (ok ? done({ messages: served(first.map((m) => ({ ...m, text: 'as it was' }))) }) : fail(new Error('host away'))) }))
      .mockImplementation(() => never())
    const copy = writtenReadSent('s-garden')
    await draw('s-garden', first)
    await act(async () => { copy(brought(first), 'stopgap') })
    await advance(50)
    await advance(300)
    expect(tailRead).toHaveBeenCalledTimes(1)
    // Asked later, in first: more rows, and the turn's closing line.
    const whole = writtenReadSent('s-garden')
    await act(async () => { whole(closed(all), 'current') })
    await draw('s-garden', all, null)
    await advance(50)
    expect(unread.current).toBe(false)
    await act(async () => { answer(end === 'answers') })
    expect(unread.current, 'every row stays read').toBe(false)
    expect(out!.byId.get('msg_30')).toBe('Bed 30 is weeded.')
    expect(out!.asides.get('msg_39')).toEqual([DURATION])
    await advance(10_000)
    expect(tailRead, 'and nothing is asked again').toHaveBeenCalledTimes(1)
    expect(pageRead).not.toHaveBeenCalled()
  })

  it("a copy shown while its host is asked: the reader still asks for its rows once, and the open is done when the whole read is in", async () => {
    const rows = chat(0, 40)
    // The one read left: between the copy's answer and the page's next ask nothing is on its way. It is slow as the host is.
    tailRead.mockImplementation(() => never())
    const copy = writtenReadSent('s-garden')
    await draw('s-garden', rows)
    await act(async () => { copy(brought(rows), 'stopgap') })
    await advance(50)
    expect(unread.current, 'a copy is not read by').toBe(true)
    await advance(600)
    expect(tailRead).toHaveBeenCalledTimes(1)
    const whole = writtenReadSent('s-garden')
    await advance(1000)
    expect(unread.current).toBe(true)
    await act(async () => { whole(brought(rows), 'current') })
    await advance(50)
    expect(unread.current, 'every row is read, though that read never answered').toBe(false)
    await advance(3000)
    expect(tailRead).toHaveBeenCalledTimes(1)
    expect(pageRead).not.toHaveBeenCalled()
  })
})
