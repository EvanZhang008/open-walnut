/**
 * A fork whose sources could not be read just now (their host away, the history storage not
 * answering). The server answers the fork's own rows and says why (`earlierNotReadable`,
 * tests/web/routes/sessions-history-fork-unread.test.ts). The page shows the line "Earlier
 * messages can't be loaded right now" above them, asks again by itself on the retry it already
 * has for a failed read, and what the fork inherited takes the line's place with no reload.
 * A page that holds an answer which read the sources keeps it through the failed read.
 *
 * 2026-12-24: such an answer replaced the rows held, so an open fork lost what it inherited and
 * its divider while its source's host was away; a fork opened meanwhile showed its own rows with
 * nothing to say that an earlier part exists.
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
import { holdsSourcesRead, keptOverUnreadSources } from '../../web/src/hooks/history-merge'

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
      if (fake.unread) throw Object.assign(new Error('fork ancestor history unavailable (transient) — retry'), { status: 503 })
      return { messages: fresh(whole.slice(opts.since)), cursor: whole.length, total: whole.length, delta: true, forkBoundaryIndex: fake.inherited.length }
    }
    const ownOnly = { messages: fresh(fake.own), cursor: fake.own.length, total: fake.own.length, delta: false, initialUserText: '' }
    if (fake.unread) return { ...ownOnly, earlierNotReadable: fake.unread }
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
const AWAY = 'Reconnecting to devbox'

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

let root: ReturnType<typeof createRoot> | undefined
beforeEach(() => {
  Object.assign(fake, { asks: [], inherited: [...inherited], own: [...own], unread: null, inSource: false, whole: null, held: undefined, kept: [] })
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

/** What the hook shows: the rows, where the fork begins, which line stands above them, and the banner of a read that failed. */
let shown: { ids: string[]; forkAt?: number; inSource: boolean; unread: string | null; first?: string; stale: string | null } = { ids: [], inSource: false, unread: null, stale: null }
let tryAgain: () => void = () => {}
function Chat({ version }: { version: number }) {
  const h = useSessionHistory(SID, version, true)
  shown = { ids: h.messages.map((m) => m.msgId!), forkAt: h.forkBoundaryIndex, inSource: h.earlierInSource, unread: h.earlierNotReadable, first: h.initialUserText, stale: h.stale }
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
    fake.whole = 'Reconnecting to devbox'
    await pass(1_600)
    await pass(STALE_BANNER_GRACE_MS)
    expect(shown).toMatchObject({ ids: idsOf(own), unread: AWAY, stale: 'Reconnecting to devbox' })

    fake.whole = null
    fake.unread = null
    await pass(10_000)
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null, stale: null })
  })
})

describe('a page that holds what the fork inherited', () => {
  it('keeps it through a failed read of the sources at a turn\'s end, with no line, and catches up when they can be read', async () => {
    await show(0)
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null })
    const good = fake.kept.length

    fake.unread = AWAY
    fake.own = [...own, row('f12', 12)]
    await show(1)
    const asked = fullReads()
    await pass(1_600)
    // The retry's full read came back as the fork's own rows alone: nothing of it is taken.
    expect(fullReads()).toBeGreaterThan(asked)
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null })
    expect(fake.kept.length).toBe(good)

    fake.unread = null
    await pass(1_600)
    expect(shown).toMatchObject({ ids: [...ALL, 'f12'], forkAt: 2, unread: null })
  })

  it('a copy kept from an earlier open stays on screen when the open\'s own read cannot read the sources', async () => {
    fake.held = { messages: [...inherited, ...own], forkBoundaryIndex: 2, msgCount: 4, initialUserText: 'the first message' }
    fake.unread = AWAY
    await show(0)
    expect(fullReads()).toBe(1)
    expect(shown).toMatchObject({ ids: ALL, forkAt: 2, unread: null })
    expect(fake.kept).toEqual([])
  })

  it('a kept tail that begins below the fork\'s start still names the first message the server gave: kept as well', async () => {
    // The last rows of a long fork: the boundary is above them, the first message rides beside them.
    fake.held = { messages: [...own], msgCount: 40, baseOffset: 38, initialUserText: 'the first message' }
    fake.unread = AWAY
    await show(0)
    expect(shown).toMatchObject({ ids: idsOf(own), unread: null, first: 'the first message' })
    expect(fake.kept).toEqual([])
  })

  it('a copy that says its earlier part is in the source keeps that line: no flip to the other and back', async () => {
    fake.held = { messages: [...own], earlierInSource: true, msgCount: 2, initialUserText: '' }
    fake.unread = AWAY
    await show(0)
    expect(shown).toMatchObject({ ids: idsOf(own), inSource: true, unread: null })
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
  const failed = { messages: [row('f10', 10)], cursor: 1, delta: false, initialUserText: '', earlierNotReadable: AWAY }

  it('a reader that holds an answer which read the sources keeps it: the answer becomes a read that failed, with its words', () => {
    for (const held of [{ forkBoundaryIndex: 2 }, { earlierInSource: true }, { initialUserText: 'the first message' }]) {
      expect(holdsSourcesRead(held)).toBe(true)
      const kept = keptOverUnreadSources(failed, held)
      expect(kept).toMatchObject({ messages: [], stale: true, staleReason: AWAY })
      expect(kept.earlierNotReadable).toBeUndefined()
    }
  })

  it('a reader that holds none takes the rows: nothing held, a first screen, a copy of an answer that could not read them', () => {
    for (const held of [undefined, {}, { forkBoundaryIndex: 0 }, { forkBoundaryIndex: undefined, earlierInSource: false, initialUserText: '' }]) {
      if (held) expect(holdsSourcesRead(held)).toBe(false)
      expect(keptOverUnreadSources(failed, held)).toBe(failed)
    }
  })

  it('any other answer passes as it is: one that read the sources, a delta, one that is stale already', () => {
    const held = { forkBoundaryIndex: 2 }
    const good = { messages: [row('p1', 1), row('f10', 10)], forkBoundaryIndex: 1 }
    const delta = { messages: [row('f11', 11)], delta: true, cursor: 3 }
    const stale = { messages: [], stale: true, staleReason: 'Reconnecting to devbox', earlierNotReadable: AWAY }
    for (const answer of [good, delta, stale]) expect(keptOverUnreadSources(answer, held)).toBe(answer)
  })
})

describe('every reader of a full history answer keeps what it holds over one that could not read the sources', () => {
  const WEB_SRC = join(__dirname, '../../web/src')
  const FOLD = /\bfoldFullPayload\(|\bmergeHistoryBackfill\(/
  const isFold = (line: string) => FOLD.test(line) && !/^\s*(?:import|export|\/\/|\*|\/\*)/.test(line)
  /** The folds of a full answer that no keep rule stands before, since the read that brought the answer. */
  function foldsWithoutKeep(src: string): string[] {
    const lines = src.split('\n')
    return lines.flatMap((line, i) => {
      if (!isFold(line)) return []
      let read = i - 1
      while (read >= 0 && !/\bfetch(?:SessionHistory|JoiningLoad)\(/.test(lines[read]!)) read--
      return lines.slice(Math.max(0, read), i).some((l) => /\bkeptOverUnread(?:Sources)?\b/.test(l)) ? [] : [`${i + 1}: ${line.trim()}`]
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
    expect(foldsWithoutKeep(forgets.replace('{\n', '{\n    r = keptOverUnread(r)\n'))).toEqual([])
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
