/**
 * The growing tail read's own rules (src/core/sessions/transcript-tail-window.ts), on rows built in
 * the test. The route-level cases, through the companion's transcript route, are in
 * tests/web/routes/companion-whale-transcript-pages.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readTailWindowPage, tailPageBounds, tailReadOf, windowCut, type TailRead } from '../../../src/core/sessions/transcript-tail-window.js'
import type { TranscriptRow } from '../../../src/core/sessions/transcript-from-jsonl.js'

const ts = (i: number) => new Date(Date.UTC(2026, 11, 11, 2, 0, i)).toISOString()
const rows = (from: number, to: number): TranscriptRow[] =>
  Array.from({ length: to - from }, (_, k) => ({ role: k % 2 ? 'assistant' : 'user', text: `row ${from + k}`, timestamp: ts(from + k) }))

describe('the page bounds of a tail window', () => {
  it('a poll whose window starts before `since` has reached it, also when the page starts at the window\'s first row', () => {
    const r = rows(100, 112)
    expect(tailPageBounds(r, { since: ts(105) }).full).toBe(true)
    // The window starts after `since`: rows between may be missing, read on.
    expect(tailPageBounds(r, { since: ts(90) }).full).toBe(false)
  })

  it('a page asked with since says whether it reaches it; one asked without says nothing', async () => {
    const window = (cut: boolean) => async (): Promise<TailRead | null> => ({ rows: rows(100, 112), cut })
    expect((await readTailWindowPage('s', { since: ts(105) }, window(true), [1]))?.sinceReached).toBe(true)
    // The largest window still starts after `since`: the rows in between are not in the page.
    expect((await readTailWindowPage('s', { since: ts(90) }, window(true), [1]))?.sinceReached).toBe(false)
    // A window that is the whole file holds every row there is.
    expect((await readTailWindowPage('s', { since: ts(90) }, window(false), [1]))?.sinceReached).toBe(true)
    expect(await readTailWindowPage('s', {}, window(true), [1])).not.toHaveProperty('sinceReached')
  })

  it('an older page holds only rows strictly older than the cursor', () => {
    const b = tailPageBounds(rows(0, 100), { before: ts(60), visible: 10 })
    expect(b.end).toBe(60)
    expect(b.end - b.start).toBe(10)
    expect(b.full).toBe(true)
  })
})

describe('the growing read', () => {
  const steps = [1, 2, 3]

  it('a larger window that fails leaves the page to the one read before it', async () => {
    const read = async (n: number): Promise<TailRead | null> => {
      if (n > 1) throw new Error('bridge request timed out')
      return { rows: rows(100, 110), cut: true }
    }
    const page = await readTailWindowPage('s', { visible: 50 }, read, steps)
    expect(page?.messages.map((m) => m.text).at(-1)).toBe('row 109')
    expect(page?.truncated).toBe(true)
  })

  it('a file with no lines is read once', async () => {
    const reads: number[] = []
    expect(await readTailWindowPage('s', { visible: 20 }, async (n) => { reads.push(n); return null }, steps)).toBeNull()
    expect(reads).toEqual([1])
  })

  it('the first window failing is the read\'s failure', async () => {
    await expect(readTailWindowPage('s', {}, async () => { throw new Error('refused') }, steps)).rejects.toThrow('refused')
  })

  it('a window that held no whole line (its newest line larger than it) grows instead of ending the read', async () => {
    const read = async (n: number): Promise<TailRead | null> => (n === 1 ? { rows: [], cut: true } : { rows: rows(0, 5), cut: false })
    const page = await readTailWindowPage('s', { visible: 20 }, read, steps)
    expect(page?.messages).toHaveLength(5)
    expect(page?.truncated).toBe(false)
  })

  it('a cut window that holds no row is no page, asked with `visible` or without: the next window is read', async () => {
    const reads: number[] = []
    const read = async (n: number): Promise<TailRead | null> => { reads.push(n); return n === 1 ? { rows: [], cut: true } : { rows: rows(0, 5), cut: true } }
    const page = await readTailWindowPage('s', {}, read, steps)
    expect(reads).toEqual([1, 2])
    expect(page?.messages).toHaveLength(5)
    expect(page?.truncated).toBe(true)
    // No window held a row: the page is empty and says rows exist above it (its reader serves the copy, marked).
    const none = await readTailWindowPage('s', {}, async () => ({ rows: [], cut: true }), steps)
    expect(none).toMatchObject({ messages: [], truncated: true })
  })

  it('stops growing past its time budget and answers from what it read', async () => {
    let clock = 0
    const read = async (): Promise<TailRead | null> => { clock += 9_000; return { rows: rows(0, 4), cut: true } }
    const reads: number[] = []
    const page = await readTailWindowPage('s', { visible: 50 }, async (n) => { reads.push(n); return read() }, steps, () => clock)
    expect(reads).toEqual([1])
    expect(page?.messages).toHaveLength(4)
  })

  it('a daemon from before `cut` is judged from the size it sent', () => {
    expect(windowCut('x'.repeat(600), undefined, 1000)).toBe(true)
    expect(windowCut('x'.repeat(100), undefined, 1000)).toBe(false)
    expect(windowCut('x'.repeat(100), true, 1000)).toBe(true)
  })
})

// 2026-12-11: the last 512 KB of a busy stream file is minutes of token deltas; read as whole, a client drops the rows it has.
describe('one tail read as the growing read takes it', () => {
  const L = (o: unknown): string => JSON.stringify(o) + '\n'
  const MAIN = L({ type: 'user', subtype: 'walnut-injected', message: { role: 'user', content: 'tidy the marina records' }, walnutMessageId: 'qm-1', timestamp: ts(1) })
    + L({ type: 'assistant', message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: 'done' }] }, timestamp: ts(2) })
  const WINDOW = 512 * 1024
  const status = (size: number) => async () => ({ ok: true, exists: true, alive: true, mtime: ts(2), size })
  const texts = (r: TailRead | null) => r?.rows.map((m) => m.text)

  it('the process manager\'s own word decides, and nothing else is asked', async () => {
    let asked = 0
    const never = async () => { asked++; return { ok: true, exists: true, mtime: 'x', size: 1 } }
    const cut = await tailReadOf({ main: MAIN, cut: true }, WINDOW, never)
    expect(texts(cut)).toEqual(['tidy the marina records', 'done'])
    expect(cut?.cut).toBe(true)
    expect((await tailReadOf({ main: MAIN, cut: false }, WINDOW, never))?.cut).toBe(false)
    expect(asked).toBe(0)
  })

  it('no word and a window close to the size asked: cut, with no size asked', async () => {
    let asked = 0
    const filler = L({ type: 'assistant', message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(4000) }] }, timestamp: ts(3) })
    const read = await tailReadOf({ main: filler.repeat(80) }, WINDOW, async () => { asked++; return {} })
    expect(read?.cut).toBe(true)
    expect(asked).toBe(0)
  })

  it('no word and a short window: the size of the file, asked after the window, decides', async () => {
    expect((await tailReadOf({ main: MAIN }, WINDOW, status(31 * 1024 * 1024)))?.cut).toBe(true)
    expect((await tailReadOf({ main: MAIN }, WINDOW, status(WINDOW + 1)))?.cut).toBe(true)
    expect((await tailReadOf({ main: MAIN }, WINDOW, status(WINDOW)))?.cut).toBe(false)
  })

  it('no word from the process manager and none from its status is never "whole": a session it no longer holds, a file it could not stat, a refusal, a timeout', async () => {
    expect((await tailReadOf({ main: MAIN }, WINDOW, async () => ({ ok: true, exists: false })))?.cut).toBe(true)
    // `status` answers size 0 and no mtime for a file it could not stat.
    expect((await tailReadOf({ main: MAIN }, WINDOW, async () => ({ ok: true, exists: true, mtime: null, size: 0 })))?.cut).toBe(true)
    expect((await tailReadOf({ main: MAIN }, WINDOW, async () => ({ ok: false, error: 'status: not permitted over bridge' })))?.cut).toBe(true)
    expect((await tailReadOf({ main: MAIN }, WINDOW, async () => { throw new Error('bridge request timed out') }))?.cut).toBe(true)
    // A `cut` that is not a boolean is no word.
    expect((await tailReadOf({ main: MAIN, cut: 'no' }, WINDOW, async () => ({ ok: true, exists: false })))?.cut).toBe(true)
  })

  it('nobody to ask: the size of what was sent decides alone', async () => {
    expect((await tailReadOf({ main: MAIN }, WINDOW))?.cut).toBe(false)
  })

  it('no text: no lines, unless the process manager says the window was cut (a larger one is read then), and no size is asked', async () => {
    let asked = 0
    const never = async () => { asked++; return {} }
    expect(await tailReadOf({ main: '', cut: false }, WINDOW, never)).toBeNull()
    expect(await tailReadOf({}, WINDOW, never)).toBeNull()
    expect(await tailReadOf({ main: '', cut: true }, WINDOW, never)).toEqual({ rows: [], cut: true })
    expect(asked).toBe(0)
  })
})

// 2026-12-12 review: a line without a `timestamp` (an older CLI, another writer) took the time of
// the read, a later one on every poll: a phone found none of the rows it held in the page and
// replaced them all, and an older page held rows "newer" than its cursor.
describe('a row\'s time comes from the window\'s lines, never from the clock', () => {
  const L = (o: unknown): string => JSON.stringify(o) + '\n'
  const WINDOW = 512 * 1024
  const at = (s: number, ms = 0) => new Date(Date.UTC(2026, 11, 11, 2, 0, s, ms)).toISOString()
  const marker = (words: string, timestamp: string) => L({ type: 'user', subtype: 'walnut-injected', message: { role: 'user', content: words }, walnutMessageId: `qm-${words}`, timestamp })
  /** A line as a writer without times prints it: a reply's words, or a tool call beside them. */
  const said = (words: string, tool?: string, timestamp?: string) => L({
    type: 'assistant', parent_tool_use_id: null, ...(timestamp ? { timestamp } : {}),
    message: { id: `m-${words}`, role: 'assistant', content: [{ type: 'text', text: words }, ...(tool ? [{ type: 'tool_use', id: `tu-${words}`, name: tool, input: {} }] : [])] },
  })
  const parse = async (main: string, cut: boolean) => (await tailReadOf({ main, cut }, WINDOW))!
  const timed = (r: TailRead) => r.rows.map((m) => [m.text, m.timestamp])

  afterEach(() => { vi.useRealTimers() })

  it('a line with its own time keeps it; one without takes the nearest stamped line before it plus 1 ms per row, and never reaches the next stamped line', async () => {
    const main = marker('ask one', at(10)) + said('reply one', 'Bash') + said('reply two')
      + said('stamped reply', undefined, at(20))
      // Three rows in the 2 ms before the next stamped line: the third stops 1 ms before it.
      + marker('ask two', at(30)) + said('a', 'Bash') + said('b') + marker('ask three', at(30, 3)) + said('c')
    expect(timed(await parse(main, false))).toEqual([
      ['ask one', at(10)], ['reply one', at(10, 1)], ['Bash', at(10, 2)], ['reply two', at(10, 3)],
      ['stamped reply', at(20)],
      ['ask two', at(30)], ['a', at(30, 1)], ['Bash', at(30, 2)], ['b', at(30, 2)], ['ask three', at(30, 3)], ['c', at(30, 4)],
    ])
  })

  it('the same row has the same time on every read, whatever the clock says, and it is never the time of the read', async () => {
    const main = said('before any stamp') + marker('ask', at(10)) + said('reply', 'Bash') + said('more')
    vi.useFakeTimers({ toFake: ['Date'] })
    const reads: Array<[string, TailRead, TailRead]> = []
    for (const now of ['2026-12-12T09:00:00.000Z', '2026-12-12T10:30:00.000Z']) {
      vi.setSystemTime(new Date(now))
      reads.push([now, await parse(main, false), await parse(main, true)])
    }
    expect(reads[1][1]).toEqual(reads[0][1])
    expect(reads[1][2]).toEqual(reads[0][2])
    for (const [now, whole, cut] of reads) {
      for (const m of [...whole.rows, ...cut.rows]) expect(m.timestamp < now.slice(0, 10), `${m.text} at ${m.timestamp}`).toBe(true)
    }
    // Times never decrease in file order.
    const times = reads[0][1].rows.map((m) => m.timestamp)
    expect([...times].sort()).toEqual(times)
  })

  it('lines before the first stamped line: in a whole file they count back from it, in a cut window they are no rows of it', async () => {
    const main = said('first', 'Read') + said('second') + marker('ask', at(10)) + said('reply')
    expect(timed(await parse(main, false))).toEqual([
      ['first', at(9, 997)], ['Read', at(9, 998)], ['second', at(9, 999)], ['ask', at(10)], ['reply', at(10, 1)],
    ])
    const cut = await parse(main, true)
    expect(timed(cut)).toEqual([['ask', at(10)], ['reply', at(10, 1)]])
    expect(cut.cut).toBe(true)
  })

  it('a window with no stamped line: cut, it holds no row (a larger one is read); the whole file, its rows count from the epoch', async () => {
    const main = said('first') + said('second', 'Bash')
    expect(await parse(main, true)).toEqual({ rows: [], cut: true })
    expect(timed(await parse(main, false))).toEqual([
      ['first', '1970-01-01T00:00:00.000Z'], ['second', '1970-01-01T00:00:00.001Z'], ['Bash', '1970-01-01T00:00:00.002Z'],
    ])
  })

  it('the growing read does not take a cut window\'s rows before its first stamped line for the page: it reads on, and both pages of a conversation hold each row once', async () => {
    // The whole file: three turns of a writer without times. The first window is cut inside turn two.
    const turn = (n: number) => marker(`ask ${n}`, at(n * 10)) + said(`reply ${n}.a`, 'Bash') + said(`reply ${n}.b`)
    const whole = turn(1) + turn(2) + turn(3)
    const cutInTurnTwo = said('reply 2.b') + turn(3)
    const read = async (n: number): Promise<TailRead | null> => (n === 1 ? parse(cutInTurnTwo, true) : parse(whole, false))
    const steps = [1, 2]
    const newest = (await readTailWindowPage('rt', { visible: 3 }, read, steps))!
    // Three text rows, all of turn three: the row of turn two in the first window has no time there.
    expect(newest.messages.map((m) => m.text)).toEqual(['ask 3', 'reply 3.a', 'Bash', 'reply 3.b'])
    expect(newest.truncated).toBe(true)
    const older = (await readTailWindowPage('rt', { before: newest.messages[0].timestamp, visible: 50 }, read, steps))!
    expect(older.messages.map((m) => m.text)).toEqual(['ask 1', 'reply 1.a', 'Bash', 'reply 1.b', 'ask 2', 'reply 2.a', 'Bash', 'reply 2.b'])
    for (const m of older.messages) expect(m.timestamp < newest.messages[0].timestamp).toBe(true)
    // And an older page asked with a cursor inside a turn: the rows before it, none after.
    const inside = (await readTailWindowPage('rt', { before: at(20, 2), visible: 50 }, read, steps))!
    expect(inside.messages.map((m) => m.text).slice(-2)).toEqual(['ask 2', 'reply 2.a'])
  })
})
