/**
 * The answer reader keeps the settled rows it paged back through (src/core/org/thread-answer-row-cache.ts),
 * so a node's next turn end pages only what is newer, and what it reads is what a fresh read gives.
 *
 * 2026-12-12 07:35Z, the Mac: two leads with messages waiting since the day before ended 11 turns
 * each in the ten minutes after a restart; every turn end read their chats about eight older pages
 * back (56 pages, each up to 16 MB of transcript parsed), and one pass grew the server by 293 MB.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/constants.js', async () => (await import('../../helpers/mock-constants.js')).createMockConstants('thread-answer-row-cache'))

type Row = { role: 'user' | 'assistant'; text: string; timestamp: string; msgId: string; sentBy?: 'person' }

const fake = vi.hoisted(() => ({
  rows: [] as Row[],
  /** Every older page asked for: its `before`. */
  olderPages: [] as string[],
  /** Each page waits for this first (a read still paging). */
  hold: null as Promise<void> | null,
  /** A page was asked for while `hold` was set. */
  entered: false,
  /** Older pages come back empty though older rows exist (a window read that failed mid-page). */
  emptyOlder: false,
}))

const PAGE = 200
const PAGE_MAX = 600

vi.mock('../../../src/core/session-projection.js', () => ({
  // The page rules of buildSessionTranscriptNow / transcriptSliceBounds, every row a text row.
  buildSessionTranscript: async (_sid: string, opts: { before?: string; beforeId?: string; since?: string }) => {
    if (fake.hold) { fake.entered = true; await fake.hold }
    if (opts.before && fake.emptyOlder) { fake.olderPages.push(opts.before); return { version: 1, sessionId: _sid, exportedAt: '', truncated: true, messages: [] } }
    const h = fake.rows
    let end = h.length
    const at = opts.beforeId === undefined ? -1 : h.map((r) => r.msgId).lastIndexOf(opts.beforeId)
    if (at >= 0) end = at
    else if (opts.before) while (end > 0 && h[end - 1].timestamp >= opts.before) end--
    let start = Math.max(0, end - PAGE)
    if (opts.since) {
      const floor = Math.max(0, end - PAGE_MAX)
      while (start > floor && h[start - 1].timestamp >= opts.since) start--
    }
    if (opts.before) fake.olderPages.push(opts.before)
    return { version: 1, sessionId: _sid, exportedAt: '', truncated: start > 0, messages: h.slice(start, end).map((r) => ({ ...r })) }
  },
}))

const SID = 'sess-orchard'
const MIN = 60_000
const iso = (ms: number) => new Date(ms).toISOString()
let NOW = 0
/** `h` hours back, between two rows (a read from exactly a row's time holds no row before it). */
const back = (h: number) => iso(NOW - h * 60 * MIN - 10_000)

/** A chat of 20 hours, a row every 30 s, the newest two minutes ago. */
function chat(): Row[] {
  const out: Row[] = []
  const n = 2400
  for (let i = 0; i < n; i++) {
    const ts = iso(NOW - 2 * MIN - (n - 1 - i) * 30_000)
    out.push(i % 2 ? { role: 'assistant', text: `Row ${i} of the orchard is pruned.`, timestamp: ts, msgId: `r${i}` } : { role: 'user', sentBy: 'person', text: `prune row ${i}`, timestamp: ts, msgId: `r${i}` })
  }
  return out
}

async function load() {
  vi.resetModules()
  const answers = await import('../../../src/core/org/thread-answers.js')
  const cache = await import('../../../src/core/org/thread-answer-row-cache.js')
  return { answers, cache }
}

/** The ids a read gives from `since` on, and how many older pages it read. */
async function read(mod: Awaited<ReturnType<typeof load>>, since: string) {
  const before = fake.olderPages.length
  const rows = await mod.answers.rowsSince(SID, since)
  return { rows, ids: rows.filter((r) => r.timestamp >= since).map((r) => r.msgId), pages: fake.olderPages.length - before, older: rows.filter((r) => r.timestamp < since).length }
}

/** What a read with nothing kept gives: the same module, its kept rows dropped. */
async function freshRead(mod: Awaited<ReturnType<typeof load>>, since: string) {
  mod.cache._resetHeldRowsForTesting()
  return read(mod, since)
}

describe('the answer reader keeps the rows it paged back through', () => {
  beforeEach(() => {
    NOW = Date.now()
    fake.rows = chat()
    fake.olderPages = []
    fake.hold = null
    fake.entered = false
    fake.emptyOlder = false
  })
  afterEach(() => { vi.useRealTimers() })

  it('a rewind while a read pages keeps nothing of that read', async () => {
    const mod = await load()
    let release!: () => void
    fake.hold = new Promise<void>((r) => { release = r })
    const reading = read(mod, back(15))
    await vi.waitFor(() => expect(fake.entered).toBe(true))
    mod.cache.dropHeldRows(SID)
    release()
    await reading
    expect(mod.cache.heldRows(SID)).toBeUndefined()
    // The next read is a fresh one and is kept.
    fake.hold = null
    await read(mod, back(15))
    expect(mod.cache.heldRows(SID)).toBeDefined()
  })

  it('an empty older page that says older rows exist reaches nothing, and keeps no claim to them', async () => {
    const mod = await load()
    fake.emptyOlder = true
    const since = back(15)
    const got = await mod.answers._rowsSinceReadForTesting(SID, since)
    expect(got.reached).toBe(false)
    const held = mod.cache.heldRows(SID)
    expect(!held || held.covers > since).toBe(true)
  })

  it('a newest page whose first row the kept ones do not hold pages on, and reads what a fresh read reads', async () => {
    const mod = await load()
    const since = back(15)
    await read(mod, since)
    // 700 rows since, every one stamped early (before the kept rows end): the newest page starts after them in the chat.
    const early = Date.parse(fake.rows[fake.rows.length - 200]!.timestamp)
    for (let k = 0; k < 700; k++) fake.rows.push({ role: 'assistant', text: `Late row ${k}.`, timestamp: iso(early + k), msgId: `late${k}` })
    const got = await read(mod, since)
    expect(got.ids).toContain('late0')
    expect(got.ids).toEqual((await freshRead(mod, since)).ids)
  })

  it('a turn end after a deep read pages nothing older, and gives every row a fresh read gives', async () => {
    const mod = await load()
    const since = back(15)
    const first = await read(mod, since)
    expect(first.pages).toBeGreaterThanOrEqual(2)
    for (let i = 0; i < 5; i++) {
      const again = await read(mod, since)
      expect(again.pages).toBe(0)
      // The start of the turn its first rows belong to is still there (turnOpensCards walks back to it).
      expect(again.older).toBeGreaterThan(0)
      expect(again.ids).toEqual(first.ids)
    }
    expect((await freshRead(mod, since)).ids).toEqual(first.ids)
  })

  it('rows written since the last read are read, and the newest half hour is never served from what was kept', async () => {
    const mod = await load()
    const since = back(15)
    await read(mod, since)
    // A row of the last half hour reads differently now (a host wrote it late), and new rows came in.
    const late = fake.rows.length - 20
    fake.rows[late] = { ...fake.rows[late]!, text: 'Row late: the pear trees too.' }
    for (let k = 0; k < 3; k++) fake.rows.push({ role: 'assistant', text: `New row ${k}.`, timestamp: iso(NOW - MIN + k * 1000), msgId: `n${k}` })
    const again = await read(mod, since)
    expect(again.pages).toBe(0)
    expect(again.ids.slice(-3)).toEqual(['n0', 'n1', 'n2'])
    expect(again.rows.find((r) => r.msgId === fake.rows[late]!.msgId)?.text).toBe('Row late: the pear trees too.')
    expect(again.ids).toEqual((await freshRead(mod, since)).ids)
  })

  it('a read further back than what was kept reads fresh, keeps the deeper rows, and a shallower read after it still joins them', async () => {
    const mod = await load()
    await read(mod, back(8))
    const deeper = back(16)
    // Kept rows that stop short of `since` are not joined: paging on below them by time could cut the
    // chat where a fresh read does not.
    const got = await read(mod, deeper)
    expect(got.pages).toBeGreaterThan(0)
    expect(got.ids).toEqual((await freshRead(mod, deeper)).ids)
    await read(mod, deeper)
    // A shallower read joins and keeps the deeper span: the deeper one after it pages nothing.
    expect((await read(mod, back(8))).pages).toBe(0)
    expect((await read(mod, deeper)).pages).toBe(0)
  })

  it('what was kept runs out with the reach: six hours after the deep read, the chat is paged again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const mod = await load()
    const { REACH_KEEP_MS } = await import('../../../src/core/org/thread-answer-reach.js')
    const since = back(15)
    await read(mod, since)
    // Turn ends every 20 minutes keep it in use, up to the reach's time.
    for (let t = 20 * MIN; t < REACH_KEEP_MS; t += 20 * MIN) {
      vi.setSystemTime(NOW + t)
      expect((await read(mod, since)).pages).toBe(0)
    }
    vi.setSystemTime(NOW + REACH_KEEP_MS)
    expect((await read(mod, since)).pages).toBeGreaterThan(0)
  })

  it('a chat nobody read for half an hour is let go', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const mod = await load()
    const since = back(15)
    await read(mod, since)
    vi.setSystemTime(NOW + 31 * MIN)
    expect((await read(mod, since)).pages).toBeGreaterThan(0)
  })

  it('a chat longer than the page limit reaches: the next read joins the rows the limit stopped at, cut there as a fresh read is', async () => {
    // Fifty hours of chat, a row every 30 s: eight pages of 600 rows reach back 40 hours.
    fake.rows = []
    for (let i = 0; i < 6000; i++) fake.rows.push({ role: 'assistant', text: `Long row ${i}.`, timestamp: iso(NOW - 2 * MIN - (5999 - i) * 30_000), msgId: `l${i}` })
    const mod = await load()
    const since = back(45)
    const first = await mod.answers._rowsSinceReadForTesting(SID, since)
    expect([first.reached, first.cut]).toEqual([false, true])
    const before = fake.olderPages.length
    const again = await mod.answers._rowsSinceReadForTesting(SID, since)
    // 2026-12-12, the Mac: such a chat read all eight pages again at every turn end.
    expect(fake.olderPages.length - before).toBe(0)
    expect([again.reached, again.cut]).toEqual([false, true])
    mod.cache._resetHeldRowsForTesting()
    const fresh = await mod.answers._rowsSinceReadForTesting(SID, since)
    expect([fresh.reached, fresh.cut]).toEqual([false, true])
    // Every row the fresh read holds, the joined one holds too, in the same order.
    const ids = again.rows.map((r) => r.msgId)
    const at = ids.indexOf(fresh.rows[0]!.msgId)
    expect(at).toBeGreaterThanOrEqual(0)
    expect(ids.slice(at)).toEqual(fresh.rows.map((r) => r.msgId))
  })

  it('a cut read the text cap trimmed is joined: each later turn end pages only below the kept rows, down to where the limit stopped', async () => {
    fake.rows = []
    const words = 'x'.repeat(1000)
    for (let i = 0; i < 6000; i++) fake.rows.push({ role: 'assistant', text: `Long row ${i}. ${words}`, timestamp: iso(NOW - 2 * MIN - (5999 - i) * 30_000), msgId: `l${i}` })
    const mod = await load()
    const since = back(45)
    await mod.answers._rowsSinceReadForTesting(SID, since)
    const held = mod.cache.heldRows(SID)!
    expect(held.chars).toBeLessThanOrEqual(mod.cache.CHAT_CHARS_MAX)
    expect([typeof held.limit, typeof held.trimmed]).toEqual(['string', 'string'])
    let again = await mod.answers._rowsSinceReadForTesting(SID, since)
    for (let i = 0; i < 4; i++) {
      const before = fake.olderPages.length
      again = await mod.answers._rowsSinceReadForTesting(SID, since)
      // 2026-12-30, the Mac: a chat of 5,600 rows read all eight pages again at every turn end.
      expect(fake.olderPages.length - before, `turn end ${i}`).toBeLessThanOrEqual(3)
      // The start does not creep back from one read to the next.
      expect(mod.cache.heldRows(SID)!.limit, `turn end ${i}`).toBe(held.limit)
    }
    // A read from further back stops at the same place, cut.
    const deeper = await mod.answers._rowsSinceReadForTesting(SID, back(49))
    expect([deeper.reached, deeper.cut, deeper.rows[0]!.msgId]).toEqual([false, true, again.rows[0]!.msgId])
    // A read from inside the span reaches its `since`, not cut.
    const nearer = await mod.answers._rowsSinceReadForTesting(SID, back(39))
    expect([nearer.reached, nearer.cut]).toEqual([true, false])
    // And the limit is still known after it.
    const pages = fake.olderPages.length
    again = await mod.answers._rowsSinceReadForTesting(SID, since)
    expect(fake.olderPages.length - pages).toBeLessThanOrEqual(3)
    mod.cache._resetHeldRowsForTesting()
    const fresh = await mod.answers._rowsSinceReadForTesting(SID, since)
    expect([again.reached, again.cut]).toEqual([fresh.reached, fresh.cut])
    expect(again.rows.map((r) => r.msgId)).toEqual(fresh.rows.map((r) => r.msgId))
  })

  it('a read the text cap trimmed is joined: each later turn end pages only below the kept rows, and reads what a fresh read reads', async () => {
    // A chat with more text since `since` than the cap keeps read every page again at each turn end.
    // 2026-12-16, the Mac: a lead's chat of 3,583 rows read seven pages at each of 11 turn ends, joining none.
    const words = 'y'.repeat(2500)
    fake.rows = chat().map((r) => ({ ...r, text: `${r.text} ${words}` }))
    const mod = await load()
    const since = back(19)
    const first = await read(mod, since)
    const held = mod.cache.heldRows(SID)!
    expect(held.trimmed).toBeDefined()
    expect(held.covers > since).toBe(true)
    expect(first.pages).toBeGreaterThanOrEqual(4)
    for (let i = 0; i < 4; i++) {
      const again = await read(mod, since)
      // The trimmed front only (and the page below it for its turn's start), never the whole chat again.
      expect(again.pages, `turn end ${i}`).toBeLessThanOrEqual(2)
      expect(again.ids, `turn end ${i}`).toEqual(first.ids.concat(Array.from({ length: i }, (_, k) => `n${k}`)))
      fake.rows.push({ role: 'assistant', text: `New row ${i}. ${words}`, timestamp: iso(NOW - MIN + i * 1000), msgId: `n${i}` })
    }
    const joined = await mod.answers._rowsSinceReadForTesting(SID, since)
    const kept = mod.cache.heldRows(SID)!
    mod.cache._resetHeldRowsForTesting()
    const fresh = await mod.answers._rowsSinceReadForTesting(SID, since)
    // From `since` on, the same rows; before it, the start of the turn they begin in, as far as each read's last page went.
    const from = (rows: readonly { timestamp: string; msgId?: string }[]) => rows.filter((r) => r.timestamp >= since).map((r) => r.msgId)
    expect(from(joined.rows)).toEqual(from(fresh.rows))
    expect(joined.rows.some((r) => r.timestamp < since)).toBe(fresh.rows.some((r) => r.timestamp < since))
    expect([joined.reached, joined.cut]).toEqual([fresh.reached, fresh.cut])
    expect(kept.chars).toBeLessThanOrEqual(mod.cache.CHAT_CHARS_MAX)
  })

  it('a read that fits one page keeps nothing', async () => {
    const mod = await load()
    await read(mod, iso(NOW - 30 * MIN))
    expect(mod.cache.heldRows(SID)).toBeUndefined()
  })
})

describe('the kept text is capped', () => {
  const row = (i: number, chars: number, at: number): Row => ({ role: 'assistant', text: 'x'.repeat(chars), timestamp: iso(at), msgId: `c${i}` })

  it('one chat keeps its newest rows within its cap, and its kept span starts at the first of them', async () => {
    const { cache } = await load()
    const now = Date.now()
    const rows = Array.from({ length: 10 }, (_, i) => row(i, cache.CHAT_CHARS_MAX / 4, now - 3 * 3600_000 + i * 60_000))
    cache.keepRows('big', rows as never, { covers: iso(now - 4 * 3600_000), startedMs: now })
    const held = cache.heldRows('big')!
    expect(held.chars).toBeLessThanOrEqual(cache.CHAT_CHARS_MAX)
    expect(held.rows.at(-1)!.msgId).toBe('c9')
    expect(held.covers).toBe(held.rows[0]!.timestamp)
    // Kept rows are frozen: a reader cannot change what the next one gets.
    expect(Object.isFrozen(held.rows[0])).toBe(true)
  })

  it('a kept row holds the fields the answers read and nothing else of the projected row, so a tool\'s output takes no room', async () => {
    const { cache } = await load()
    const now = Date.now()
    const plain = Array.from({ length: 8 }, (_, i) => row(i, 100, now - 3 * 3600_000 + i * 60_000))
    const heavy = plain.map((r) => ({ ...r, kind: 'tool', resultPreview: 'z'.repeat(cache.CHAT_CHARS_MAX / 4), added: [{ text: 'z'.repeat(1000) }] }))
    cache.keepRows('tools', heavy as never, { covers: iso(now - 4 * 3600_000), startedMs: now })
    const held = cache.heldRows('tools')!
    expect(held.rows).toEqual(plain.map((r) => ({ ...r, kind: 'tool' })))
    expect(held.trimmed).toBeUndefined()
    expect(held.chars).toBeLessThan(8 * 300)
  })

  it('a kept row still says where a turn began and what a Stop hook did to the reply above: a topic\'s reader ends the turn by them', async () => {
    const { cache } = await load()
    const now = Date.now()
    const rows = [
      { ...row(0, 10, now - 3 * 3600_000), opensTurn: true },
      { ...row(1, 10, now - 3 * 3600_000 + 60_000), opensTurn: true, afterStop: true, wholeAgain: true },
    ]
    cache.keepRows('turns', rows as never, { covers: iso(now - 4 * 3600_000), startedMs: now })
    expect(cache.heldRows('turns')!.rows).toEqual(rows)
  })

  it('all chats together stay within the total, the least recently read going first', async () => {
    const { cache } = await load()
    const now = Date.now()
    const per = Math.floor(cache.CHAT_CHARS_MAX / 2)
    const n = Math.ceil(cache.TOTAL_CHARS_MAX / per) + 2
    for (let s = 0; s < n; s++) cache.keepRows(`s${s}`, [row(s, per - 100, now - 3600_000)] as never, { covers: iso(now - 2 * 3600_000), startedMs: now })
    expect(cache.heldRows('s0')).toBeUndefined()
    expect(cache.heldRows(`s${n - 1}`)).toBeDefined()
  })
})

/**
 * The class: whatever reads came before, a read that joins kept rows gives what a fresh read gives.
 * Chats of history messages that draw one to three rows each (one time, one msgId per message, as
 * the projection draws a message's text and tools), some stamped out of order, paged by message
 * as transcriptSliceBounds pages them; reads from mixed `since` values, the chat growing between.
 */
describe('a read that joins kept rows reads what a fresh read reads', () => {
  type Msg = { ts: number; id: string; rows: number }
  let history: Msg[] = []
  const RUN_MAX = 8
  const rowsOf = (ms: Msg[]): Row[] => ms.flatMap((m) => Array.from({ length: m.rows }, (_, k) => ({ role: 'assistant' as const, text: `${m.id} part ${k}`, timestamp: iso(m.ts), msgId: m.id })))

  beforeEach(() => {
    vi.doMock('../../../src/core/session-projection.js', () => ({
      buildSessionTranscript: async (_sid: string, opts: { before?: string; beforeId?: string; since?: string }) => {
        const h = history
        let end = h.length
        // By the row's place when the reader names it (transcriptSliceBounds' rowPlace), else by time.
        let at = -1
        if (opts.beforeId !== undefined) for (let k = h.length - 1; k >= 0 && at < 0; k--) if (h[k]!.id === opts.beforeId) at = k
        if (at >= 0) end = at
        else if (opts.before) while (end > 0 && iso(h[end - 1]!.ts) >= opts.before) end--
        let start = Math.max(0, end - PAGE)
        if (opts.since) {
          const floor = Math.max(0, end - PAGE_MAX)
          while (start > floor && iso(h[start - 1]!.ts) >= opts.since) start--
        }
        for (let b = 0; start > 0 && start < end && b < RUN_MAX && h[start - 1]!.ts === h[start]!.ts; b++) start--
        if (opts.before) fake.olderPages.push(opts.before)
        return { version: 1, sessionId: _sid, exportedAt: '', truncated: start > 0, messages: rowsOf(h.slice(start, end)) }
      },
    }))
  })
  afterEach(() => { vi.doUnmock('../../../src/core/session-projection.js') })

  /** A seeded generator: the same chats on every run. */
  function rng(seed: number) {
    let x = seed
    return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648 }
  }

  function grow(rand: () => number, n: number, startMs: number, stepMs: number, early: number): void {
    let ts = startMs
    for (let i = 0; i < n; i++) {
      const r = rand()
      // Mostly forward; some share the time before (a run); `early` of them are stamped a little early.
      ts = r < 0.1 ? ts : r < 0.1 + early ? ts - Math.floor(rand() * stepMs) : ts + stepMs + Math.floor(rand() * stepMs)
      history.push({ ts, id: `m${history.length}`, rows: 1 + Math.floor(rand() * 3) })
    }
  }

  // In order or with some rows stamped early. Pages end by the next one's place (`beforeId`): by time
  // alone, a row stamped later than the one after it fell between two pages, and a read that kept such
  // a page held the gap for hours (this test, seed 7, before the reader paged by place).
  for (const [seed, early] of [[1, 0], [7, 0], [42, 0], [2026, 0], [1, 0.08], [7, 0.08], [42, 0.08], [2026, 0.08]] as const) {
    it(`seed ${seed}${early ? ', some rows stamped early' : ''}: every read equals a fresh read from its \`since\` on, once each, with the same flags`, async () => {
      NOW = Date.now()
      fake.olderPages = []
      history = []
      const rand = rng(seed)
      grow(rand, 2400, NOW - 20 * 60 * MIN, 20_000, early)
      const mod = await load()
      let pagesJoined = 0
      for (let i = 0; i < 24; i++) {
        const since = back([0.4, 3, 8, 12, 15, 16, 18][Math.floor(rand() * 7)]!)
        const before = fake.olderPages.length
        const got = await mod.answers._rowsSinceReadForTesting(SID, since)
        pagesJoined += fake.olderPages.length - before
        const held = mod.cache.heldRows(SID)
        mod.cache._resetHeldRowsForTesting()
        const fresh = await mod.answers._rowsSinceReadForTesting(SID, since)
        // Put back what the joined read kept: the next read joins it, as the server's would.
        if (held) mod.cache.keepRows(SID, held.rows, { covers: held.covers, startedMs: Date.parse(held.upTo) + 30 * MIN, bornMs: held.bornMs, limit: held.limit })
        const from = (rows: readonly Row[]) => rows.filter((r) => r.timestamp >= since).map((r) => r.text)
        expect(from(got.rows as Row[]), `read ${i}`).toEqual(from(fresh.rows as Row[]))
        // Each row once: a page cut by time could hold a row the next page held too.
        expect(new Set(from(got.rows as Row[])).size, `read ${i}`).toBe(from(got.rows as Row[]).length)
        expect([got.reached, got.cut], `read ${i}`).toEqual([fresh.reached, fresh.cut])
        if (fresh.rows.some((r) => r.timestamp < since)) expect(got.rows.some((r) => r.timestamp < since), `read ${i}`).toBe(true)
        if (rand() < 0.4) grow(rand, 1 + Math.floor(rand() * 30), Date.now() - 60_000, 1000, early)
      }
      // The joined reads paged less than fresh ones would have: the point of keeping them.
      expect(pagesJoined).toBeLessThan(fake.olderPages.length - pagesJoined)
    })
  }

  it('a rewind of the chat drops what was kept', async () => {
    NOW = Date.now()
    history = []
    grow(rng(3), 2400, NOW - 20 * 60 * MIN, 20_000, 0)
    const mod = await load()
    await mod.answers._rowsSinceReadForTesting(SID, back(15))
    expect(mod.cache.heldRows(SID)).toBeDefined()
    const { invalidateSessionHistoryCaches } = await import('../../../src/core/session-history.js')
    await invalidateSessionHistoryCaches(SID)
    expect(mod.cache.heldRows(SID)).toBeUndefined()
  })
})
