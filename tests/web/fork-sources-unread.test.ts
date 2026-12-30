/**
 * A fork whose sources could not be read just now (their host away, the history storage not
 * answering). The server answers the fork's own rows and says why (`earlierNotReadable`,
 * tests/web/routes/sessions-history-fork-unread.test.ts). The page shows the line "Earlier
 * messages can't be loaded right now" above them, asks again by itself on the retry it already
 * has for a failed read, and what the fork inherited takes the line's place with no reload.
 * A page that holds an answer which read the sources keeps what it holds through the failed read,
 * and takes from it only the fork's rows that follow the last row both hold; when the two share no
 * row (a fork that ran no turn answers none), the answer is the fork's part below what it inherited.
 *
 * Why each part of the rule is needed: if such an answer replaced the rows held, an open fork would
 * lose what it inherited and its divider while its source's host is away, and a fork opened meanwhile
 * would show its own rows with nothing to say that an earlier part exists. If the rows held were kept
 * and nothing of the answer taken, a fork would show no new turn until its sources can be read again.
 * If an answer that shares no row with the page were to stand, a fork that has not run yet would lose
 * what it inherited, on screen and in the copy kept.
 *
 * The real useSessionHistory, rendered the way tests/web/turn-end-read-hook.test.ts renders it.
 * Mocked: the history API (answers as the server gives them) and the page's kept copies.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { boundaryAfterFold, earlierAfterFold, foldFullPayload, holdsSourcesRead, keptOverUnreadSources } from '../../web/src/hooks/history-merge'
import { HISTORY_STORAGE_UNREADABLE } from '../../src/core/history-remote/stored-history-words'

type Row = { msgId: string; role: string; text: string; timestamp: string }
type Kept = { messages: Row[]; forkBoundaryIndex?: number; earlierInSource?: boolean; msgCount: number; baseOffset?: number; initialUserText?: string }
const fake = vi.hoisted(() => ({
  /** Every ask of the history, in order: a delta has `since`, the first screen a `source`. */
  asks: [] as Array<{ since?: number; source?: string }>,
  /** What the fork inherited, and its own rows below it. */
  inherited: [] as Row[],
  own: [] as Row[],
  /** Why the fork's sources cannot be read now; null when they can. */
  unread: null as string | null,
  /** Each answer words that reason anew: the same sentence, then a raw detail of its own. */
  rewords: false,
  /** The sources can be read, but not at the fork point: the earlier part is in the source. */
  inSource: false,
  /** Why the fork's own transcript cannot be read now either (the answer is the copy the server kept); null when it can. */
  whole: null as string | null,
  /** What the page held of the fork before it was opened, and every copy it kept since. */
  held: undefined as Kept | undefined,
  kept: [] as Kept[],
}))
const SID = 'fork-1'
vi.mock('@/api/sessions', () => ({
  HISTORY_TAIL_LIMIT: 400,
  HISTORY_LOADING_JOIN_BUDGET_MS: 600_000,
  HISTORY_LOADING_JOIN_GAP_MS: 1_000,
  fetchSessionHistory: async (_sessionId: string, opts: { since?: number; source?: string } = {}) => {
    fake.asks.push({ since: opts.since, source: opts.source })
    // Rows are parsed anew for every answer.
    const fresh = (rows: Row[]) => rows.map((m) => ({ ...m }))
    if (opts.source === 'streams') return { messages: [], total: 0 }
    if (fake.whole) return { messages: [], stale: true, staleReason: fake.whole, ...(opts.since !== undefined ? { delta: true } : {}) }
    const whole = [...fake.inherited, ...fake.own]
    if (opts.since !== undefined) {
      // A delta while the sources cannot be read: no rows in another cursor space (503).
      if (fake.unread) throw Object.assign(new Error('The original session could not be read. Its messages show here by themselves once it can be read.'), { status: 503 })
      return { messages: fresh(whole.slice(opts.since)), cursor: whole.length, total: whole.length, delta: true, forkBoundaryIndex: fake.inherited.length }
    }
    const ownOnly = { messages: fresh(fake.own), cursor: fake.own.length, total: fake.own.length, delta: false, initialUserText: '' }
    if (fake.unread) return { ...ownOnly, earlierNotReadable: fake.rewords ? `${fake.unread} request ${fake.asks.length}` : fake.unread }
    if (fake.inSource) return { ...ownOnly, earlierInSource: true }
    return { messages: fresh(whole), cursor: whole.length, total: whole.length, delta: false, forkBoundaryIndex: fake.inherited.length, initialUserText: 'the first message' }
  },
  fetchSessionHistoryBefore: async () => ({ messages: [], reachedStart: true }),
}))
vi.mock('@/cache/session-cache', () => ({
  trackSession: () => {},
  getHistoryCache: () => fake.held,
  setHistoryCache: (_sid: string, entry: Kept) => { fake.kept.push(entry) },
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

const { useSessionHistory, STALE_BANNER_GRACE_MS } = await import('../../web/src/hooks/useSessionHistory')

const row = (id: string, minute: number): Row => ({
  msgId: id, role: minute % 2 ? 'assistant' : 'user', text: `row ${id}`,
  timestamp: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
})
const inherited = [row('p1', 1), row('p2', 2)]
const own = [row('f10', 10), row('f11', 11)]
const AWAY = 'Reconnecting to box-one'

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | undefined
beforeEach(() => {
  Object.assign(fake, { asks: [], inherited: [...inherited], own: [...own], unread: null, rewords: false, inSource: false, whole: null, held: undefined, kept: [] })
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

/** What the hook shows: the rows, where the fork begins, which line stands above them, the banner of a read that failed, and whether "Load earlier" is offered. */
let shown: { ids: string[]; forkAt?: number; inSource: boolean; unread: string | null; first?: string; stale: string | null; older: boolean } = { ids: [], inSource: false, unread: null, stale: null, older: false }
let tryAgain: () => void = () => {}
function Chat({ version }: { version: number }) {
  const h = useSessionHistory(SID, version, true)
  shown = { ids: h.messages.map((m) => m.msgId!), forkAt: h.forkBoundaryIndex, inSource: h.earlierInSource, unread: h.earlierNotReadable, first: h.initialUserText, stale: h.stale, older: h.olderHidden > 0 || h.olderWindowed }
  tryAgain = h.retryEarlier
  return null
}
const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const show = async (version: number) => {
  await act(async () => { root!.render(createElement(Chat, { version })) })
  await pass(50)
}
/** The full reads asked so far: neither a delta nor the first screen. */
const fullReads = () => fake.asks.filter((a) => a.since === undefined && a.source === undefined).length
const idsOf = (rows: Row[]) => rows.map((m) => m.msgId)
const ALL = idsOf([...inherited, ...own])

describe('a fork opened while its sources cannot be read', () => {
  it('shows its own rows and says so; it asks again by itself, and what it inherited comes above them with no reload', async () => {
    fake.unread = AWAY
    await show(0)
    expect(shown).toMatchObject({ ids: idsOf(own), unread: AWAY, inSource: false, first: '' })
    expect(shown.forkAt).toBeUndefined()

    // Still away at the next try, and nothing new in the fork: the rows and the copy kept of them stand.
    const asked = fullReads()
    const kept = fake.kept.length
    await pass(1_600)
    expect(fullReads()).toBeGreaterThan(asked)
    expect(fake.kept.length).toBe(kept)
    expect(shown).toMatchObject({ ids: idsOf(own), unread: AWAY })

    // The host is back: the next try brings what the fork inherited, the divider in its place, the line gone.
    fake.unread = null
    await pass(1_600)
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null, inSource: false, first: 'the first message' })
    expect(fake.kept.at(-1)).toMatchObject({ forkBoundaryIndex: 2 })

    // Nothing is left to ask for.
    const done = fullReads()
    await pass(30_000)
    expect(fullReads()).toBe(done)
  })

  // 2026-12-24 review: the reason was compared whole, raw detail included. A storage that words its
  // detail anew at every try (a request id) restarted the early retries each time: a full read
  // every 1.5 s for as long as the page was open.
  it('a reason that only words its detail anew is the same reason: the tries slow down, and the words shown stay', async () => {
    fake.unread = HISTORY_STORAGE_UNREADABLE
    fake.rewords = true
    await show(0)
    const first = shown.unread
    expect(first).toContain(HISTORY_STORAGE_UNREADABLE)
    // The early tries (five in the first 8 s), then one every 10 s.
    await pass(8_000)
    const early = fullReads()
    await pass(30_000)
    expect(fullReads() - early).toBeLessThanOrEqual(4)
    expect(fullReads() - early).toBeGreaterThanOrEqual(2)
    expect(shown).toMatchObject({ ids: idsOf(own), unread: first })
  })

  it('"Try again" asks at once, and the rows come as soon as the sources can be read', async () => {
    fake.unread = AWAY
    await show(0)
    const asked = fullReads()
    await act(async () => { tryAgain() })
    expect(fullReads()).toBe(asked + 1)
    expect(shown.unread).toBe(AWAY)

    fake.unread = null
    await act(async () => { tryAgain() })
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null })
  })

  it('a source that can be read again, but not at the fork point: the line that its earlier part is in the source takes this one\'s place', async () => {
    fake.unread = AWAY
    await show(0)
    fake.unread = null
    fake.inSource = true
    await act(async () => { tryAgain() })
    expect(shown).toMatchObject({ ids: idsOf(own), unread: null, inSource: true })
  })

  it('a turn that ends meanwhile shows in the fork\'s own rows, the line still above them', async () => {
    fake.unread = AWAY
    await show(0)
    fake.own = [...own, row('f12', 12)]
    await show(1)
    await pass(1_600)
    expect(shown).toMatchObject({ ids: [...idsOf(own), 'f12'], unread: AWAY })
  })

  it('a read that fails as a whole while the line stands is told as a failed read is, and both end when it works again', async () => {
    fake.unread = AWAY
    await show(0)
    expect(shown).toMatchObject({ ids: idsOf(own), unread: AWAY, stale: null })

    // Now the fork's own transcript cannot be read either: the answer is the copy the server kept.
    fake.whole = 'Reconnecting to box-one'
    await pass(1_600)
    await pass(STALE_BANNER_GRACE_MS)
    expect(shown).toMatchObject({ ids: idsOf(own), unread: AWAY, stale: 'Reconnecting to box-one' })

    fake.whole = null
    fake.unread = null
    await pass(10_000)
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null, stale: null })
  })
})

describe('a page that holds what the fork inherited', () => {
  it('keeps it through a failed read of the sources at a turn\'s end and shows the turn below it, with no line; the next delta is placed when they can be read', async () => {
    await show(0)
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null })

    fake.unread = AWAY
    fake.own = [...own, row('f12', 12)]
    await show(1)
    const asked = fullReads()
    await pass(1_600)
    // The delta was refused (503) and the retry's full read came back as the fork's own rows alone:
    // the new row joins below the rows held, which stay, with the fork's place and its first message.
    expect(fullReads()).toBeGreaterThan(asked)
    expect(shown).toMatchObject({ ids: [...ALL, 'f12'], forkAt: 2, unread: null, stale: null, first: 'the first message' })
    expect(idsOf(fake.kept.at(-1)!.messages)).toEqual([...ALL, 'f12'])
    expect(fake.kept.at(-1)).toMatchObject({ forkBoundaryIndex: 2, initialUserText: 'the first message' })

    // Nothing is left to ask for while nothing happens.
    const done = fullReads()
    await pass(30_000)
    expect(fullReads()).toBe(done)

    // The sources can be read again: the next turn's delta is placed below what is held.
    fake.unread = null
    fake.own = [...fake.own, row('f13', 13)]
    await show(2)
    await pass(1_600)
    expect(shown).toMatchObject({ ids: [...ALL, 'f12', 'f13'], forkAt: 2, unread: null, stale: null })
  })

  it('a turn the fork took back meanwhile leaves the rows held: only what the answer still holds stays below the row both hold', async () => {
    fake.own = [...own, row('f12', 12), row('f13', 13)]
    await show(0)
    expect(shown.ids).toEqual([...ALL, 'f12', 'f13'])

    // A rewind in the fork took f12 and f13 back, and a new message followed, while the sources are away.
    fake.unread = AWAY
    fake.own = [...own, row('f14', 14)]
    await show(1)
    await pass(1_600)
    expect(shown).toMatchObject({ ids: [...ALL, 'f14'], forkAt: 2, unread: null })
  })

  it('a copy kept from an earlier open stays on screen when the open\'s own read cannot read the sources, and a row written since joins it', async () => {
    fake.held = { messages: [...inherited, ...own], forkBoundaryIndex: 2, msgCount: 4, initialUserText: 'the first message' }
    fake.unread = AWAY
    fake.own = [...own, row('f12', 12)]
    await show(0)
    expect(fullReads()).toBe(1)
    expect(shown).toMatchObject({ ids: [...ALL, 'f12'], forkAt: 2, unread: null, first: 'the first message' })
    expect(idsOf(fake.kept.at(-1)!.messages)).toEqual([...ALL, 'f12'])
    expect(fake.kept.at(-1)).toMatchObject({ forkBoundaryIndex: 2, initialUserText: 'the first message' })
  })

  it('a fork that ran no turn keeps what it inherited when its sources cannot be read, on screen and in the copy kept', async () => {
    // Open, at the next read: the answer holds no row, and says nothing of what the page holds.
    fake.own = []
    await show(0)
    expect(shown).toMatchObject({ ids: idsOf(inherited), forkAt: 2, unread: null })
    fake.unread = AWAY
    await show(1)
    const asked = fullReads()
    await pass(1_600)
    expect(fullReads()).toBeGreaterThan(asked)
    expect(shown).toMatchObject({ ids: idsOf(inherited), forkAt: 2, unread: null, stale: null, first: 'the first message' })
    expect(fake.kept.every((k) => k.messages.length > 0), 'no copy kept is emptied').toBe(true)

    // Opened again from the copy kept, its sources still away (2026-12-24: the copy gave way to no row at all).
    await act(async () => { root!.unmount() })
    root = createRoot(document.createElement('div'))
    Object.assign(fake, { asks: [], kept: [], held: { messages: [...inherited], forkBoundaryIndex: 2, msgCount: 2, initialUserText: 'the first message' } })
    await show(2)
    expect(fullReads()).toBe(1)
    expect(shown).toMatchObject({ ids: idsOf(inherited), forkAt: 2, unread: null, first: 'the first message' })
    expect(fake.kept.every((k) => k.messages.length > 0), 'no copy kept is emptied').toBe(true)

    // Its first turn, the sources still away: the turn shows below what it inherited.
    fake.own = [row('f10', 10), row('f11', 11)]
    await show(3)
    await pass(1_600)
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null })
  })

  it('a kept tail that begins below the fork\'s start still names the first message the server gave: kept as well, and earlier rows stay one "Load earlier" away', async () => {
    // The last rows of a long fork: the boundary is above them, the first message rides beside them.
    fake.held = { messages: [...own], msgCount: 40, baseOffset: 38, initialUserText: 'the first message' }
    fake.unread = AWAY
    await show(0)
    expect(shown).toMatchObject({ ids: idsOf(own), unread: null, first: 'the first message', older: true })
    expect(fake.kept.at(-1)).toMatchObject({ initialUserText: 'the first message' })
  })

  it('a copy that says its earlier part is in the source keeps that line, and takes the fork\'s rows: no flip to the other line and back', async () => {
    fake.held = { messages: [...own], earlierInSource: true, msgCount: 2, initialUserText: '' }
    fake.unread = AWAY
    fake.own = [...own, row('f12', 12)]
    await show(0)
    expect(shown).toMatchObject({ ids: [...idsOf(own), 'f12'], inSource: true, unread: null })
  })

  it('a copy of the fork\'s own rows alone, kept from a read that could not read them either, gives way to the answer and its line', async () => {
    fake.held = { messages: [...own], msgCount: 2, initialUserText: '' }
    fake.unread = AWAY
    fake.own = [...own, row('f12', 12)]
    await show(0)
    expect(shown).toMatchObject({ ids: [...idsOf(own), 'f12'], unread: AWAY })
  })
})

describe('keptOverUnreadSources', () => {
  const p1 = row('p1', 1), p2 = row('p2', 2), f10 = row('f10', 10), f11 = row('f11', 11), f12 = row('f12', 12)
  const unread = (...rows: Row[]) => ({ messages: rows, cursor: rows.length, delta: false, initialUserText: '', earlierNotReadable: AWAY })
  /** What a reader shows once it folded the answer in, as every reader of a full answer does. */
  const folded = (held: { messages: Row[]; forkBoundaryIndex?: number; earlierInSource?: boolean; initialUserText?: string }, answer: ReturnType<typeof unread>) => {
    const kept = keptOverUnreadSources(answer, held)
    const fold = foldFullPayload(held.messages, kept, { acrossGap: true, heldBoundary: held.forkBoundaryIndex })
    return {
      ids: idsOf(fold.messages), forkAt: boundaryAfterFold(kept.forkBoundaryIndex, fold.kept, held.forkBoundaryIndex),
      unread: kept.earlierNotReadable, first: kept.initialUserText, inSource: earlierAfterFold(kept, fold.kept, !!held.earlierInSource),
    }
  }

  it('a reader that holds an answer which read the sources keeps its rows and takes the answer from the last row both hold', () => {
    const held = { messages: [p1, p2, f10, f11], forkBoundaryIndex: 2, initialUserText: 'the first message' }
    expect(holdsSourcesRead(held)).toBe(true)
    const kept = keptOverUnreadSources(unread(f10, f11, f12), held)
    expect(kept).toMatchObject({ windowed: true })
    expect(idsOf(kept.messages)).toEqual(['f11', 'f12'])
    // It says nothing of the sources: no line, no first message of its own, no cursor of another list.
    expect(kept.earlierNotReadable).toBeUndefined()
    expect(kept.initialUserText).toBeUndefined()
    expect(kept.cursor).toBeUndefined()
    expect(folded(held, unread(f10, f11, f12))).toEqual({ ids: ['p1', 'p2', 'f10', 'f11', 'f12'], forkAt: 2, unread: undefined, first: undefined, inSource: false })
    // Nothing new: the rows held, as they are.
    expect(folded(held, unread(f10, f11))).toMatchObject({ ids: ['p1', 'p2', 'f10', 'f11'], forkAt: 2 })
    // Rows the fork no longer holds below the shared one go (a rewind), what follows it comes.
    expect(folded(held, unread(f10, f12))).toMatchObject({ ids: ['p1', 'p2', 'f10', 'f12'], forkAt: 2 })
  })

  it('the fork\'s place stays where it is held, whether the shared row is below it, on it or above it', () => {
    // On it: the fork's first own row is the last one both hold.
    expect(folded({ messages: [p1, p2, f10], forkBoundaryIndex: 2 }, unread(f10, f11))).toMatchObject({ ids: ['p1', 'p2', 'f10', 'f11'], forkAt: 2 })
    // Above it: the fork had no row of its own yet, and its copy ends with p2.
    expect(folded({ messages: [p1, p2], forkBoundaryIndex: 2 }, unread(p2, f10))).toMatchObject({ ids: ['p1', 'p2', 'f10'], forkAt: 2 })
    // A tail held from below the fork's start says no place, and gets none.
    expect(folded({ messages: [f10, f11], initialUserText: 'the first message' }, unread(f10, f11, f12))).toMatchObject({ ids: ['f10', 'f11', 'f12'], forkAt: undefined })
  })

  it('a reader told that the earlier part is in the source takes the fork\'s rows and keeps that line', () => {
    const kept = keptOverUnreadSources(unread(f10, f11, f12), { messages: [f10, f11], earlierInSource: true })
    expect(kept).toMatchObject({ earlierInSource: true, cursor: 3 })
    expect(idsOf(kept.messages)).toEqual(['f10', 'f11', 'f12'])
    expect(kept.windowed).toBeUndefined()
    expect(kept.earlierNotReadable).toBeUndefined()
  })

  it('no row of the answer is held: it is the fork\'s part below what the reader holds above the fork\'s place', () => {
    // A fork that ran no turn answers no row: what it inherited stays, as it is (2026-12-24: it left the screen and the copy kept).
    expect(folded({ messages: [p1, p2], forkBoundaryIndex: 2, initialUserText: 'the first message' }, unread())).toEqual({ ids: ['p1', 'p2'], forkAt: 2, unread: undefined, first: undefined, inSource: false })
    // Its first send still waits, above a copy not written yet: that line opens its part.
    const queued = row('q1', 20)
    expect(folded({ messages: [p1, p2], forkBoundaryIndex: 2 }, unread(queued))).toMatchObject({ ids: ['p1', 'p2', 'q1'], forkAt: 2, unread: undefined })
    // Every row the reader held of the fork's own went (a rewind), and new ones followed.
    expect(folded({ messages: [p1, p2, f10], forkBoundaryIndex: 2 }, unread(f11, f12))).toMatchObject({ ids: ['p1', 'p2', 'f11', 'f12'], forkAt: 2, unread: undefined })
    // And all of them went, with nothing new.
    expect(folded({ messages: [p1, p2, f10], forkBoundaryIndex: 2 }, unread())).toMatchObject({ ids: ['p1', 'p2'], forkAt: 2 })
  })

  it('an answer that shares no row with a reader which holds no place where the fork begins, or that brings only the end of the fork\'s part, stands as it is', () => {
    const bare = { role: 'assistant', text: 'no id', timestamp: p2.timestamp } as Row
    // A tail held from below the fork's start: nothing it holds is inherited, and the fork's new rows show.
    const tail = { messages: [f10], initialUserText: 'the first message' }
    const fresh = unread(f11, f12)
    expect(keptOverUnreadSources(fresh, tail)).toBe(fresh)
    // 400 rows and more were written since: the answer is their end, 800 counted.
    const far = { ...unread(f11, f12), cursor: 800 }
    expect(keptOverUnreadSources(far, tail)).toBe(far)
    // The same for a reader that holds where the fork begins: laid below what it inherited, the rows
    // between would be missing with nothing to say so (2026-12-24, the rule's first form asked only
    // for `windowed`, which no answer of this kind carries).
    const slice = { ...unread(f11, f12), cursor: 900 }
    expect(keptOverUnreadSources(slice, { messages: [p1, p2], forkBoundaryIndex: 2 })).toBe(slice)
    const windowed = { ...unread(f11, f12), windowed: true }
    expect(keptOverUnreadSources(windowed, { messages: [p1, p2, f10], forkBoundaryIndex: 2 })).toBe(windowed)
    // The row above the fork's place has no id to lay the answer after.
    const one = unread(f11)
    expect(keptOverUnreadSources(one, { messages: [p1, bare], forkBoundaryIndex: 2 })).toBe(one)
  })

  it('an answer with no row, for a reader that holds no place to keep its rows above, is a read that failed: its rows stay, and it asks again', () => {
    const bare = { role: 'assistant', text: 'no id', timestamp: p2.timestamp } as Row
    const failed = { messages: [], stale: true, staleReason: AWAY, earlierNotReadable: undefined }
    expect(keptOverUnreadSources(unread(), { messages: [f10], initialUserText: 'the first message' })).toMatchObject(failed)
    expect(keptOverUnreadSources(unread(), { messages: [p1, bare], forkBoundaryIndex: 2 })).toMatchObject(failed)
  })

  it('a line the fork queued above its copy, held below the copy, gives way to the answer: it comes as the message it became', () => {
    // The page opened in the fork's first turn: the server's join showed the line below the copy. In the
    // fork's transcript it stands first, then the copy (p2 is its last row), then the message delivered.
    const queued = row('q1', 20)
    expect(folded({ messages: [p1, p2, queued], forkBoundaryIndex: 2 }, unread(queued, p2, f10))).toMatchObject({ ids: ['p1', 'p2', 'f10'], forkAt: 2, unread: undefined })
    // Still waiting, the copy not written: it stays where it is held.
    expect(folded({ messages: [p1, p2, queued], forkBoundaryIndex: 2 }, unread(queued))).toMatchObject({ ids: ['p1', 'p2', 'q1'], forkAt: 2 })
  })

  it('a reader that holds inherited rows under the line that the earlier part is in the source keeps both', () => {
    // A fork of a fork, paged to the middle one's start, whose own source cannot be read at the fork point.
    const held = { messages: [p1, p2, f10], forkBoundaryIndex: 2, earlierInSource: true }
    expect(folded(held, unread(f10, f11))).toMatchObject({ ids: ['p1', 'p2', 'f10', 'f11'], forkAt: 2, unread: undefined, inSource: true })
    expect(folded(held, unread())).toMatchObject({ ids: ['p1', 'p2'], forkAt: 2, inSource: true })
    // The stretch begins with the first row held: that line is still said of it.
    expect(folded({ messages: [p1, f10], forkBoundaryIndex: 1, earlierInSource: true }, unread(p1, f11))).toMatchObject({ ids: ['p1', 'f11'], forkAt: 1, inSource: true })
  })

  it('the reader that takes the answer for the whole list gets a read that failed, with its words', () => {
    const kept = keptOverUnreadSources(unread(f10, f11, f12), { messages: [f11], initialUserText: 'the first message' }, true)
    expect(kept).toMatchObject({ messages: [], stale: true, staleReason: AWAY })
    expect(kept.earlierNotReadable).toBeUndefined()
  })

  it('a reader that holds none takes the rows: nothing held, a first screen, a copy of an answer that could not read them', () => {
    const failed = unread(f10)
    for (const held of [undefined, {}, { messages: [f10], forkBoundaryIndex: 0 }, { messages: [f10], forkBoundaryIndex: undefined, earlierInSource: false, initialUserText: '' }]) {
      if (held) expect(holdsSourcesRead(held)).toBe(false)
      expect(keptOverUnreadSources(failed, held)).toBe(failed)
    }
  })

  it('any other answer passes as it is: one that read the sources, a delta, one that is stale already', () => {
    const held = { messages: [p1, f10], forkBoundaryIndex: 1 }
    const good = { messages: [p1, f10, f11], forkBoundaryIndex: 1 }
    const delta = { messages: [f11], delta: true, cursor: 3 }
    const stale = { messages: [], stale: true, staleReason: 'Reconnecting to box-one', earlierNotReadable: AWAY }
    for (const answer of [good, delta, stale]) expect(keptOverUnreadSources(answer, held)).toBe(answer)
  })
})

describe('every reader of a full history answer keeps what it holds over one that could not read the sources', () => {
  const WEB_SRC = join(__dirname, '../../web/src')
  const FOLD = /\bfoldFullPayload\(|\bmergeHistoryBackfill\(/
  const isFold = (line: string) => FOLD.test(line) && !/^\s*(?:import|export|\/\/|\*|\/\*)/.test(line)
  /**
   * The folds of a full answer that no keep rule stands before, since the read that brought the
   * answer, and those that follow the rule with no look at what it made of the answer: for a reader
   * that cannot place it the rule answers a read that failed (`stale`, no rows), and a fold of that
   * empties what the reader holds.
   */
  function foldsWithoutKeep(src: string): string[] {
    const lines = src.split('\n')
    return lines.flatMap((line, i) => {
      if (!isFold(line)) return []
      let read = i - 1
      while (read >= 0 && !/\bfetch(?:SessionHistory|JoiningLoad)\(/.test(lines[read]!)) read--
      const since = lines.slice(Math.max(0, read), i)
      const rule = since.findIndex((l) => /\bkeptOverUnread(?:Sources)?\b/.test(l))
      if (rule < 0) return [`${i + 1}: ${line.trim()}`]
      return since.slice(rule + 1).some((l) => /\.stale\b/.test(l)) ? [] : [`${i + 1}: ${line.trim()} (no look at a failed read)`]
    })
  }

  it.each([['hooks/useSessionHistory.ts', 6], ['cache/session-cache.ts', 2]] as const)('%s folds one in only after the rule', (file, atLeast) => {
    const src = readFileSync(join(WEB_SRC, file), 'utf8')
    expect(src.split('\n').filter(isFold).length, 'the scan is live').toBeGreaterThanOrEqual(atLeast)
    expect(foldsWithoutKeep(src)).toEqual([])
    // In the answer's own handler, never a `.then` of its own before it: that runs the handler one
    // step later, and a read that starts in between asks again for the rows the answer brought
    // (tests/web/history-read-before-render.test.ts).
    expect(src).not.toMatch(/\.then\(\s*keptOverUnread\w*\s*\)/)
  })

  it('the scan tells a fold that forgets the rule from one that has it', () => {
    const forgets = 'fetchSessionHistory(sid)\n  .then((r) => {\n    const folded = foldFullPayload(held, r)'
    expect(foldsWithoutKeep(forgets)).toEqual(['3: const folded = foldFullPayload(held, r)'])
    const ruled = forgets.replace('{\n', '{\n    r = keptOverUnread(r)\n')
    expect(foldsWithoutKeep(ruled)).toEqual(['4: const folded = foldFullPayload(held, r) (no look at a failed read)'])
    expect(foldsWithoutKeep(ruled.replace('    const folded', '    if (r.stale) return\n    const folded'))).toEqual([])
  })

  it('no other file of the page folds a full answer into rows it holds', () => {
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name) && readFileSync(p, 'utf8').split('\n').some(isFold)) files.push(relative(WEB_SRC, p).split(sep).join('/'))
      }
    }
    walk(WEB_SRC)
    // A new reader that folds one in joins this list, and the scan above, with the rule.
    expect(files.sort()).toEqual(['cache/session-cache.ts', 'hooks/useSessionHistory.ts'])
  })
})
