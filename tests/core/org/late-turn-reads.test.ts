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
 * ends are still handed on in the order they ended. The reads are a fake in the history reader's
 * place (_setTranscriptReadForTesting: counted, held or hung at will); the rows are the parser's
 * own. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Each transcript read: its session; how many run at once per origin (one that hangs is not counted); each session's host. */
const fake = {
  rows: new Map<string, unknown[]>(),
  reads: [] as Array<{ sid: string }>,
  hosts: new Map<string, string>(),
  inFlight: new Map<string, number>(),
  maxInFlight: new Map<string, number>(),
  hang: new Set<string>(),
  delayMs: 50,
}
const originOf = (sid: string) => fake.hosts.get(sid) ?? 'local'
async function fakeRead(sid: string): Promise<never[] | null> {
  fake.reads.push({ sid })
  if (fake.hang.has(sid)) return new Promise(() => {})
  const o = originOf(sid)
  fake.inFlight.set(o, (fake.inFlight.get(o) ?? 0) + 1)
  fake.maxInFlight.set(o, Math.max(fake.maxInFlight.get(o) ?? 0, fake.inFlight.get(o)!))
  try {
    await new Promise((r) => setTimeout(r, fake.delayMs))
    return (fake.rows.get(sid) as never[] | undefined) ?? null
  } finally { fake.inFlight.set(o, fake.inFlight.get(o)! - 1) }
}
const mostAtOnce = () => Math.max(0, ...fake.maxInFlight.values())
/** Timers and the date faked, an hour after the turns ended (the Date-only fake of beforeEach goes first: a second install is ignored). */
function fakeClock(): void { vi.useRealTimers(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }); vi.setSystemTime(T0 + 60 * 60_000) }
/** The fake clock on by `ms`, in 10 ms steps, each one's reads and releases run before the next. */
async function step(ms: number): Promise<void> { for (let t = 0; t < ms; t += 10) await vi.advanceTimersByTimeAsync(Math.min(10, ms - t)) }

import { parseSessionMessages } from '../../../src/core/session-history.js'
import { LATE_READS_AT_ONCE, TURN_READ_MS, _setTranscriptReadForTesting, endReplyRow, endRowId, lateRowFor, lateTurnMessages } from '../../../src/core/org/turn-lines-durable.js'
import { inEndOrder } from '../../../src/core/org/turn-end-late.js'
import type { Task } from '../../../src/core/types.js'

const task = { id: 'garden-1', title: 'Sow the beds', status: 'todo', phase: 'IN_PROGRESS', threads_on: true } as Task
const T0 = Date.UTC(2026, 11, 14, 17, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const sid = (k: number) => `5e55104a-0000-4000-8000-${String(k).padStart(12, '0')}`
const LINE = (k: number, n: number) => `<walnut-card thread="th-00000000${String(k).padStart(2, '0')}b${n}" state="answered" summary="Bed ${n} is sown."/>`
const words = (k: number, n: number) => `Bed ${n} of row ${k} is sown.\n\n${LINE(k, n)}`

/** Session k's transcript: three turns of his question, a step, and its answer (turns 1 and 2 end at minutes 20 and 30). */
function transcriptOf(k: number): unknown[] {
  const lines: object[] = []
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
  fake.rows.clear(); fake.reads.length = 0; fake.hosts.clear(); fake.inFlight.clear(); fake.maxInFlight.clear(); fake.hang.clear(); fake.delayMs = 50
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
    await step(6 * TURN_READ_MS)
    const got = await Promise.all(all)
    // Each read that started past the line ran its 7 s under its 8 s deadline: read whole, never cut by the time it waited.
    for (const [i, r] of got.entries()) if (i > 1) expect(r, `session ${i}`).toMatchObject({ replies: [expect.any(String), words(i, 2)] })
    expect(mostAtOnce()).toBeLessThanOrEqual(LATE_READS_AT_ONCE)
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
