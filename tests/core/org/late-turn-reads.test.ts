/**
 * The transcript reads of late turn ends heard together (src/core/org/turn-lines-durable.ts
 * lateRows, lateTurnMessages; src/core/org/turn-end-late.ts inEndOrder).
 *
 * 2026-12-14 17:33Z: the leader lost every host link for a moment; when they came back, 14 turn ends
 * of 12 sessions arrived late within two seconds, and each read its session's transcript tail (a
 * 4 MB window parsed into rows) at once, two of them the same session's twice: the server grew 472
 * MB while one of them ran. Here: concurrent late ends of one session share one read, at most
 * LATE_READS_AT_ONCE sessions of one origin (a host, or here) read at once (the rest wait their turn,
 * first asked first), a read's deadline counts from when it starts, a read that hangs keeps its place
 * at most twice its deadline and holds no other host's reads, a filing whose turn read failed reads
 * in the same line, a filing names the row its own read would (none for an end settled only),
 * what each end hands its filing is what it hands when the ends come one by one, and one session's
 * ends are still handed on in the order they ended. 2026-12-15: an end reads a short tail first and
 * the wide one only for a turn the short one does not hold whole with EDGE_ROWS rows before it (the
 * same answer either way), the two share one deadline (a wide read that fails or is not begun leaves
 * the turn unread, its streamed replies kept), and a wait in line is still no degraded answer.
 * The reads are a fake in the history reader's
 * place (_setTranscriptReadForTesting: counted, held or hung at will); the rows are the parser's
 * own. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Each transcript read: its session and the tail it asked; how many run at once per origin (one that
 * hangs is not counted); each session's host; for a session in `near`, the newest rows a short tail
 * (LATE_FIRST_READ_BYTES) holds of it (else it holds them all).
 */
const fake = {
  rows: new Map<string, unknown[]>(),
  reads: [] as Array<{ sid: string; bytes: number }>,
  near: new Map<string, number>(),
  hosts: new Map<string, string>(),
  inFlight: new Map<string, number>(),
  maxInFlight: new Map<string, number>(),
  hang: new Set<string>(),
  delayMs: 50,
  /** How long a wide read (TAIL_READ_BYTES) takes, when not delayMs. */
  wideDelayMs: undefined as number | undefined,
}
const originOf = (sid: string) => fake.hosts.get(sid) ?? 'local'
async function fakeRead(sid: string, bytes: number): Promise<never[] | null> {
  fake.reads.push({ sid, bytes })
  if (fake.hang.has(sid)) return new Promise(() => {})
  const o = originOf(sid)
  fake.inFlight.set(o, (fake.inFlight.get(o) ?? 0) + 1)
  fake.maxInFlight.set(o, Math.max(fake.maxInFlight.get(o) ?? 0, fake.inFlight.get(o)!))
  try {
    await new Promise((r) => setTimeout(r, bytes === TAIL_READ_BYTES && fake.wideDelayMs !== undefined ? fake.wideDelayMs : fake.delayMs))
    const rows = fake.rows.get(sid) as never[] | undefined
    const near = fake.near.get(sid)
    return rows && near !== undefined && bytes === LATE_FIRST_READ_BYTES ? rows.slice(-near) : rows ?? null
  } finally { fake.inFlight.set(o, fake.inFlight.get(o)! - 1) }
}
const mostAtOnce = () => Math.max(0, ...fake.maxInFlight.values())
/** Timers and the date faked, an hour after the turns ended (the Date-only fake of beforeEach goes first: a second install is ignored). */
function fakeClock(): void { vi.useRealTimers(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); vi.setSystemTime(T0 + 60 * 60_000) }
/** The fake clock on by `ms`, in 10 ms steps, each one's reads and releases run before the next. */
async function step(ms: number): Promise<void> { for (let t = 0; t < ms; t += 10) await vi.advanceTimersByTimeAsync(Math.min(10, ms - t)) }

import { parseSessionMessages } from '../../../src/core/session-history.js'
import { EDGE_ROWS } from '../../../src/core/sessions/turn-end-transcript.js'
import { END_ROW_READ_MS, LATE_FIRST_READ_BYTES, LATE_READS_AT_ONCE, TAIL_READ_BYTES, TURN_READ_MS, _setTranscriptReadForTesting, endReplyRow, endRowId, lateRowFor, lateTurnMessages } from '../../../src/core/org/turn-lines-durable.js'
import { inEndOrder } from '../../../src/core/org/turn-end-late.js'
import type { Task } from '../../../src/core/types.js'

const task = { id: 'garden-1', title: 'Sow the beds', status: 'todo', phase: 'IN_PROGRESS', threads_on: true } as Task
const T0 = Date.UTC(2026, 11, 14, 17, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const sid = (k: number) => `5e55104a-0000-4000-8000-${String(k).padStart(12, '0')}`
const LINE = (k: number, n: number) => `<walnut-card thread="th-00000000${String(k).padStart(2, '0')}b${n}" state="answered" summary="Bed ${n} is sown."/>`
const words = (k: number, n: number) => `Bed ${n} of row ${k} is sown.\n\n${LINE(k, n)}`

/**
 * Session k's transcript: an opening exchange, then three turns of his question, a step, and its answer
 * (turns 1 and 2 end at minutes 19 and 29). The opening keeps turn 1 EDGE_ROWS rows or more from the
 * start, as in a transcript of any length: a turn nearer the start of a short read reads the wide tail.
 */
function transcriptOf(k: number): unknown[] {
  const lines: object[] = [
    { type: 'user', uuid: `u-${k}-p`, timestamp: at(0.2), message: { role: 'user', content: [{ type: 'text', text: 'what is the plan for the garden?' }] } },
    { type: 'assistant', uuid: `a-${k}-p`, timestamp: at(0.5), message: { id: `m-${k}-p`, type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'text', text: 'Three beds, one a day.' }] } },
  ]
  for (const n of [0, 1, 2]) {
    lines.push({ type: 'user', uuid: `u-${k}-${n}`, timestamp: at(n * 10 + 1), message: { role: 'user', content: [{ type: 'text', text: `what about bed ${n}?` }] } })
    lines.push({ type: 'assistant', uuid: `s-${k}-${n}`, timestamp: at(n * 10 + 2), message: { id: `m-${k}-${n}s`, type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'text', text: `Looking at bed ${n}.` }] } })
    lines.push({ type: 'assistant', uuid: `a-${k}-${n}`, timestamp: at(n * 10 + 9), message: { id: `m-${k}-${n}`, type: 'message', role: 'assistant', model: 'claude', content: [{ type: 'text', text: words(k, n) }] } })
  }
  return parseSessionMessages(lines.map((l) => JSON.stringify(l)).join('\n'))
}

const endMs = (n: number) => T0 + (n * 10 + 9) * 60_000
/** What a late end of session k's turn n hands its filing (the hook's late branch). */
const lateOf = (k: number, n: number) => lateTurnMessages({ sessionId: sid(k), task, result: words(k, n) }, n ? endMs(n - 1) : undefined, endMs(n))

/** 14 ends of 12 sessions: every session's newest turn, and the turn before it of the first two, heard first. */
const ENDS = [{ k: 0, n: 1 }, { k: 1, n: 1 }, ...Array.from({ length: 12 }, (_, k) => ({ k, n: 2 }))]

// The reads go to the fake in the place of the history reader (the deadline and the lines are the module's own).
afterAll(() => { _setTranscriptReadForTesting(null) })
beforeEach(() => {
  // Set anew for each test, which also forgets every line and read a test before left (its fake clock gone).
  _setTranscriptReadForTesting({ read: fakeRead, hostOf: (s) => fake.hosts.get(s) })
  fake.rows.clear(); fake.near.clear(); fake.reads.length = 0; fake.hosts.clear(); fake.inFlight.clear(); fake.maxInFlight.clear(); fake.hang.clear(); fake.delayMs = 50; fake.wideDelayMs = undefined
  for (let k = 0; k < 12; k++) fake.rows.set(sid(k), transcriptOf(k))
  // The leader's clock an hour after the turns ended, whatever day the test runs.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0 + 60 * 60_000)
})
afterEach(() => { vi.useRealTimers() })

describe('late turn ends heard together', () => {
  it('14 ends of 12 sessions on two hosts and here: one read per session, at most LATE_READS_AT_ONCE at once per origin, each end handed what it is handed alone', async () => {
    for (let k = 0; k < 8; k++) fake.hosts.set(sid(k), k < 4 ? 'shed-box' : 'barn-box')
    const together = await Promise.all(ENDS.map(({ k, n }) => lateOf(k, n)))
    expect(fake.reads.map((r) => r.sid).sort()).toEqual(Array.from({ length: 12 }, (_, k) => sid(k)).sort())
    // Each turn is in the short tail: no end read the wide one.
    expect(new Set(fake.reads.map((r) => r.bytes))).toEqual(new Set([LATE_FIRST_READ_BYTES]))
    expect([...fake.maxInFlight.keys()].sort()).toEqual(['barn-box', 'local', 'shed-box'])
    for (const [origin, most] of fake.maxInFlight) expect(most, origin).toBeLessThanOrEqual(LATE_READS_AT_ONCE)
    // One by one, as ends heard minutes apart are: the same messages, ids, and words for each.
    fake.reads.length = 0
    const alone: Awaited<ReturnType<typeof lateOf>>[] = []
    for (const { k, n } of ENDS) alone.push(await lateOf(k, n))
    expect(fake.reads).toHaveLength(ENDS.length)
    expect(together).toEqual(alone)
    // And it is the turn: its own messages, with its line, the whole of it.
    expect(together[0]).toMatchObject({ replies: ['Looking at bed 1.', words(0, 1)], replyIds: ['m-0-1s', 'm-0-1'] })
    expect(together[0]!.earlierUnread).toBeUndefined()
  })

  it('a short tail that does not hold the turn whole (cut inside it, or at its opening message) reads the wide one, and hands what the wide one hands', async () => {
    // What each end hands when every tail holds the whole transcript.
    const wide = [await lateOf(0, 2), await lateOf(1, 2), await lateOf(2, 2), await lateOf(3, 1), await lateOf(4, 2)]
    fake.reads.length = 0
    // Session 0: the short tail starts after the turn's opening message; session 1: exactly at it (the
    // turn rule cannot tell it opened there and not mid-way); session 2: one row before it, inside the
    // rows its edge may cut; session 3, turn 1: the short tail holds turn 2 only; session 4: EDGE_ROWS
    // rows before it (whole).
    const TURN_ROWS = 3
    fake.near.set(sid(0), 2); fake.near.set(sid(1), TURN_ROWS); fake.near.set(sid(2), TURN_ROWS + 1); fake.near.set(sid(3), 3); fake.near.set(sid(4), TURN_ROWS + EDGE_ROWS)
    const got = [await lateOf(0, 2), await lateOf(1, 2), await lateOf(2, 2), await lateOf(3, 1), await lateOf(4, 2)]
    // The lines sent in around the turn (`his.other`) are those the read holds; the turn's own are the same in both.
    const own = (all: typeof got) => all.map((l) => (l?.his ? { ...l, his: { own: l.his.own } } : l))
    expect(own(got)).toEqual(own(wide))
    const asked = (k: number) => fake.reads.filter((r) => r.sid === sid(k)).map((r) => r.bytes)
    for (const k of [0, 1, 2, 3]) expect(asked(k), `session ${k}`).toEqual([LATE_FIRST_READ_BYTES, TAIL_READ_BYTES])
    expect(asked(4)).toEqual([LATE_FIRST_READ_BYTES])
    expect(got[4]!.earlierUnread).toBeUndefined()
  })

  it('ends of one session that need the wide tail share its one read', async () => {
    fake.near.set(sid(0), 1)
    await Promise.all([lateOf(0, 1), lateOf(0, 2)])
    expect(fake.reads.filter((r) => r.sid === sid(0)).map((r) => r.bytes)).toEqual([LATE_FIRST_READ_BYTES, TAIL_READ_BYTES])
  })

  it('a filing\'s own read of its reply row: the short tail when it names the row, the wide one when it does not, the same row either way', async () => {
    const shapes = [
      { k: 0, near: 2, end: { replyIds: ['m-0-2'], untilMs: endMs(2) } },
      // Its streamed message lies past the short tail, its words in it: the streamed message names it, as the wide tail says.
      { k: 1, near: 1, end: { replyIds: ['m-1-2s'], words: words(1, 2), untilMs: endMs(2) } },
      { k: 2, near: 1, end: { words: words(2, 2), untilMs: endMs(2) } },
      { k: 3, near: 3, end: { words: words(3, 1), untilMs: endMs(1) } },
    ]
    const wide: Array<string | undefined> = []
    for (const { k, end } of shapes) wide.push(await endReplyRow(sid(k), end))
    fake.reads.length = 0
    for (const { k, near } of shapes) fake.near.set(sid(k), near)
    const got: Array<string | undefined> = []
    for (const { k, end } of shapes) got.push(await endReplyRow(sid(k), end))
    expect(got).toEqual(wide)
    expect(got).toEqual(['m-0-2', 'm-1-2s', 'm-2-2', 'm-3-1'])
    const asked = (k: number) => fake.reads.filter((r) => r.sid === sid(k)).map((r) => r.bytes)
    expect(asked(0)).toEqual([LATE_FIRST_READ_BYTES])
    expect(asked(1)).toEqual([LATE_FIRST_READ_BYTES, TAIL_READ_BYTES])
    expect(asked(2)).toEqual([LATE_FIRST_READ_BYTES])
    expect(asked(3)).toEqual([LATE_FIRST_READ_BYTES, TAIL_READ_BYTES])
  })

  it('an end\'s reply row comes with its turn: what the filing\'s own read would name, with words and without', async () => {
    const got = await lateOf(3, 2)
    const rows = transcriptOf(3)
    expect(got.replyRow).toEqual({
      worded: endRowId(rows as never, { ids: got.replyIds!, words: words(3, 2), untilMs: endMs(2) }),
      unworded: endRowId(rows as never, { ids: got.replyIds!, untilMs: endMs(2) }),
    })
    expect(got.replyRow?.worded).toBe('m-3-2')
  })

  it('the row a filing names from it is what its own read would name, and none for an end settled only (heard again, no words, no ids)', async () => {
    const got = await lateOf(3, 2)
    const untilMs = endMs(2)
    const shapes: Array<{ reply?: string; replyIds?: readonly string[] }> = [
      { reply: words(3, 2), replyIds: got.replyIds! },
      { replyIds: got.replyIds! },
      // The same end heard again (turnEndedWith heardAgain, wordsHeard): settled only, the filing has neither.
      {},
    ]
    for (const shape of shapes) {
      const own = await endReplyRow(sid(3), { ...(shape.replyIds ? { replyIds: shape.replyIds } : {}), ...(shape.reply ? { words: shape.reply } : {}), untilMs })
      expect(lateRowFor(got.replyRow!, shape), JSON.stringify(Object.keys(shape))).toBe(own)
    }
    expect(lateRowFor(got.replyRow!, {})).toBeUndefined()
  })

  it('an end whose read failed: the filing reads its row itself, in the same line', async () => {
    fakeClock()
    fake.rows.delete(sid(5))
    const failed = await (async () => { const p = lateOf(5, 2); await step(100); return p })()
    expect(failed).toMatchObject({ earlierUnread: true, replyRow: { unread: true } })
    // Two reads hold the line; a late filing's read waits behind them, a live one does not.
    fake.delayMs = 1_000
    const holders = [lateOf(0, 2), lateOf(1, 2)]
    const lateRow = endReplyRow(sid(2), { replyIds: ['m-2-2'], untilMs: endMs(2) }, true)
    const liveRow = endReplyRow(sid(3), { replyIds: ['m-3-2'], untilMs: endMs(2) })
    await step(500)
    expect(fake.reads.map((r) => r.sid).sort()).toEqual([sid(5), sid(0), sid(1), sid(3)].sort())
    await step(700)
    expect(fake.reads.map((r) => r.sid)).toContain(sid(2))
    await step(1_500)
    expect(await lateRow).toBe('m-2-2')
    expect(await liveRow).toBe('m-3-2')
    await Promise.all(holders)
  })

  it('an end joins only a read asked after it ended: one heard while its own rows may still be written reads anew', async () => {
    // A read of session 0 asked now, for its turn 2; an end that ends after that read was asked is not answered by it.
    const first = lateOf(0, 2)
    const later = lateTurnMessages({ sessionId: sid(0), task, result: words(0, 2) }, endMs(1), Date.now() + 60_000)
    await Promise.all([first, later])
    expect(fake.reads.filter((r) => r.sid === sid(0))).toHaveLength(2)
  })

  it('one session\'s ends are handed on in the order they ended, whichever read answers first', async () => {
    const handed: string[] = []
    const write = (label: string) => async () => { handed.push(label) }
    // The newer end is heard first and its read is quick; the older end's read is held.
    const ends = [
      { k: 0, n: 2, at: endMs(2) },
      { k: 0, n: 1, at: endMs(1) },
      { k: 1, n: 2, at: endMs(2) },
    ]
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const older = lateOf(0, 1).then(async (r) => { await held; return r })
    const runs = [
      inEndOrder(sid(0), ends[1]!.at, older, write('0:1')),
      inEndOrder(sid(0), ends[0]!.at, lateOf(0, 2), write('0:2')),
      inEndOrder(sid(1), ends[2]!.at, lateOf(1, 2), write('1:2')),
    ]
    await vi.waitFor(() => expect(handed).toContain('1:2'))
    expect(handed).not.toContain('0:2')
    release()
    await Promise.all(runs)
    expect(handed.filter((h) => h.startsWith('0:'))).toEqual(['0:1', '0:2'])
  })

  it('a read that hangs keeps its place at most twice its deadline, and a wait in line is no degraded answer', async () => {
    fakeClock()
    // Two sessions hang (every place here taken); the rest wait in line behind them.
    fake.hang.add(sid(0)); fake.hang.add(sid(1))
    fake.delayMs = TURN_READ_MS - 1_000
    const all = ENDS.filter(({ n }) => n === 2).map(({ k, n }) => lateOf(k, n))
    const settled = new Set<number>()
    all.forEach((p, i) => { void p.then(() => settled.add(i)) })
    await step(TURN_READ_MS - 20)
    expect(settled.size, 'nothing answered before the hung reads\' deadline').toBe(0)
    // Past it the hung ones answer degraded, but keep their places while they run, up to twice the deadline.
    await step(40)
    expect([...settled].sort()).toEqual([0, 1])
    expect(await all[0]).toMatchObject({ earlierUnread: true })
    await step(TURN_READ_MS - 60)
    expect(fake.reads).toHaveLength(2)
    await step(60)
    expect(fake.reads).toHaveLength(4)
    // Ten ends behind two hung places, 7 s a read: the last one waited about 35 s in line.
    await step(6 * TURN_READ_MS)
    const got = await Promise.all(all)
    // Each read that started past the line ran its 7 s under its 8 s deadline: read whole, never cut by the time it waited.
    for (const [i, r] of got.entries()) if (i > 1) expect(r, `session ${i}`).toMatchObject({ replies: [expect.any(String), words(i, 2)] })
    for (const r of got.slice(2)) expect(r.earlierUnread).toBeUndefined()
    expect(fake.reads).toHaveLength(12)
    expect(mostAtOnce()).toBeLessThanOrEqual(LATE_READS_AT_ONCE)
  })

  it('the short and the wide read share one deadline: the wide one gets what is left, and none when too little is', async () => {
    fakeClock()
    // Each session's short tail starts at its turn's opening message: only the wide one holds it whole.
    for (const k of [0, 1, 2]) fake.near.set(sid(k), 3)
    const asked = (k: number) => fake.reads.filter((r) => r.sid === sid(k)).map((r) => r.bytes)
    const run = async (k: number, ms: number) => { const p = lateOf(k, 2); await step(ms); return p }
    // A short read that leaves the wide one 400 ms: it is not begun, and the turn reads as unread: the
    // filing keeps every reply that streamed (the short rows may lack the turn's earlier ones) and
    // reads its row itself.
    fake.delayMs = TURN_READ_MS - 400
    const streamed = { replies: ['Bed 2 first needs compost.', words(0, 2)], replyIds: ['m-0-2x', 'm-0-2'] }
    const cutRun = lateTurnMessages({ sessionId: sid(0), task, result: words(0, 2), ...streamed }, endMs(1), endMs(2))
    await step(TURN_READ_MS + 100)
    expect(asked(0)).toEqual([LATE_FIRST_READ_BYTES])
    expect(await cutRun).toEqual({ ...streamed, earlierUnread: true, replyRow: { unread: true }, his: null })
    // A short read of 5 s leaves 3 s: a wide read of 4 s runs out of it, never the 8 s of a deadline of its own.
    fake.delayMs = 5_000; fake.wideDelayMs = 4_000
    const p = lateOf(1, 2)
    const settled = vi.fn()
    void p.then(settled)
    await step(TURN_READ_MS + 20)
    expect(asked(1)).toEqual([LATE_FIRST_READ_BYTES, TAIL_READ_BYTES])
    expect(settled).toHaveBeenCalled()
    expect(await p).toMatchObject({ earlierUnread: true, replyRow: { unread: true } })
    // Within what is left: the wide read answers whole.
    fake.wideDelayMs = 2_000
    const whole = await run(2, TURN_READ_MS)
    expect(asked(2)).toEqual([LATE_FIRST_READ_BYTES, TAIL_READ_BYTES])
    expect(whole.earlierUnread).toBeUndefined()
    // A filing's own read of its row: one END_ROW_READ_MS for both, the wide one not begun with too little left.
    fake.reads.length = 0; fake.wideDelayMs = undefined; fake.delayMs = END_ROW_READ_MS - 400
    const row = endReplyRow(sid(0), { replyIds: ['m-0-1s'], untilMs: endMs(2) })
    await step(END_ROW_READ_MS + 100)
    expect(await row).toBe('m-0-1s')
    expect(asked(0)).toEqual([LATE_FIRST_READ_BYTES])
    await step(2 * TURN_READ_MS)
  })

  it('a host whose reads hang holds no other host\'s late ends', async () => {
    fakeClock()
    for (let k = 0; k < 12; k++) fake.hosts.set(sid(k), k < 6 ? 'shed-box' : 'barn-box')
    for (let k = 0; k < 6; k++) fake.hang.add(sid(k))
    const all = Array.from({ length: 12 }, (_, k) => lateOf(k, 2))
    const settled = new Set<number>()
    all.forEach((p, k) => { void p.then(() => settled.add(k)) })
    // Six reads of the other host, two at a time, 50 ms each: done in about 150 ms, read whole.
    await step(300)
    expect([...settled].sort((a, b) => a - b)).toEqual([6, 7, 8, 9, 10, 11])
    for (let k = 6; k < 12; k++) expect(await all[k], `session ${k}`).toMatchObject({ replies: [expect.any(String), words(k, 2)] })
    expect(fake.maxInFlight.get('barn-box')).toBeLessThanOrEqual(LATE_READS_AT_ONCE)
    await step(7 * TURN_READ_MS)
    await Promise.all(all)
  })
})
