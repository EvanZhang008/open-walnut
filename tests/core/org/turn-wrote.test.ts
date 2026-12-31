/**
 * Where a turn's thread write lands in the chat (src/core/org/turn-wrote.ts turnReplyRows) and the
 * mark it leaves on the thread (withTurnWrites): pure. Turns are found by the history's one turn rule
 * (lib/turn-end-marker.ts): a message that came while a turn worked is inside it.
 */
import { describe, it, expect } from 'vitest'
import { lineReach, noteTurnMarked, normalizeTurnWrites, onlyMarksMoved, opTurn, turnMarkedBy, turnReplyRows, withTurnMarks, withTurnWrites, writtenByTurn, TURN_WRITES_MAX, type TurnRow } from '../../../src/core/org/turn-wrote.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

// Seconds after 09:00, fractions kept (Date.UTC would drop them).
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 9, 0, 0) + s * 1000).toISOString()
const ms = (s: number) => Date.parse(at(s))
const bash = (op: string) => [{ name: 'Bash', input: { command: `walnut tools call ${op} '{"id":"th-1","reply":"Water at dawn."}'` } }]

describe('turnReplyRows', () => {
  it('a message delivered mid-turn and a sent-back Stop note stay inside the turn: the line is on its final answer', () => {
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note: the hose task finished', timestamp: at(0) },
      { role: 'assistant', text: 'Let me check the log.', timestamp: at(1) },
      { role: 'assistant', text: '', timestamp: at(2), tools: [{ name: 'Read', input: { file_path: 'garden.log' } }] },
      { role: 'user', text: 'his message, sent while it worked', timestamp: at(4) },
      { role: 'assistant', text: 'The hose is fixed and the beds are watered.', timestamp: at(6) },
      { role: 'user', text: 'a Stop hook note', timestamp: at(7), injected: true },
      { role: 'assistant', text: 'Done.', timestamp: at(8) },
    ]
    // The rows are the whole session: no turn before the first could hold the mark.
    expect([...turnReplyRows(rows, [{ atMs: ms(3), value: 'a' }], { fromStart: true })]).toEqual([[6, ['a']]])
  })

  it('a host a few seconds ahead: the op 1 s into the turn is placed by its own row, never on the turn before', () => {
    // The transcript's clock runs 3 s ahead of this server's: the op's row says 11, the mark says 8.
    const rows: TurnRow[] = [
      { role: 'user', text: 'a notice', timestamp: at(0) },
      { role: 'assistant', text: 'Noted.', timestamp: at(6) },
      { role: 'user', text: 'a peer note', timestamp: at(10) },
      { role: 'assistant', text: '', timestamp: at(11), tools: bash('thread_update') },
      { role: 'assistant', text: 'The roses are answered.', timestamp: at(14) },
    ]
    expect([...turnReplyRows(rows, [{ atMs: ms(8), value: 'a', op: 'thread_update' }])]).toEqual([[4, ['a']]])
    // The same op as an MCP tool call.
    const mcp = rows.map((r, i) => (i === 3 ? { ...r, tools: [{ name: 'mcp__walnut__thread_update', input: { id: 'th-1' } }] } : r))
    expect([...turnReplyRows(mcp, [{ atMs: ms(8), value: 'a', op: 'thread_update' }])]).toEqual([[4, ['a']]])
    // No row of the op to read: within a few seconds of two turns, it is no one's.
    const bare = rows.map((r, i) => (i === 3 ? { ...r, tools: [{ name: 'Read', input: {} }] } : r))
    expect(turnReplyRows(bare, [{ atMs: ms(8), value: 'a', op: 'thread_update' }]).size).toBe(0)
    // The turn before far enough away: the one turn near the mark is it.
    const far = bare.map((r, i) => (i < 2 ? { ...r, timestamp: at(i - 60) } : r))
    expect([...turnReplyRows(far, [{ atMs: ms(8), value: 'a' }])]).toEqual([[4, ['a']]])
  })

  it('a mark naming its turn\'s reply row is placed by it, whatever its time', () => {
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note', timestamp: at(0) },
      { role: 'assistant', text: 'The shed is fixed.', timestamp: at(1), msgId: 'msg-shed' },
      { role: 'user', text: 'another note', timestamp: at(1) },
      { role: 'assistant', text: 'Got it.', timestamp: at(2), msgId: 'msg-other' },
    ]
    expect([...turnReplyRows(rows, [{ atMs: ms(1), value: 'a', row: 'msg-shed' }])]).toEqual([[1, ['a']]])
  })

  it('a turn with no words, or one still working, gets no line', () => {
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note', timestamp: at(0) },
      { role: 'assistant', text: '', timestamp: at(1), tools: bash('thread_update') },
    ]
    expect(turnReplyRows(rows, [{ atMs: ms(1), value: 'a', op: 'thread_update' }]).size).toBe(0)
    expect(turnReplyRows(rows, [{ atMs: ms(1), value: 'a' }]).size).toBe(0)
  })

  it('a window that starts mid-turn places no line by time on the turn it cannot see begin', () => {
    // The turn began before the first row read; his message came while it worked.
    const rows: TurnRow[] = [
      { role: 'assistant', text: '', timestamp: at(10), tools: [{ name: 'Read', input: {} }] },
      { role: 'user', text: 'his message', timestamp: at(12) },
      { role: 'assistant', text: 'The pears are ripe.', timestamp: at(14) },
    ]
    expect(turnReplyRows(rows, [{ atMs: ms(11), value: 'a' }, { atMs: ms(13), value: 'b' }]).size).toBe(0)
  })

  it('a turn the CLI began on a hidden line is its own turn; a mark before the rows or with no time goes nowhere', () => {
    const rows: TurnRow[] = [
      { role: 'user', text: 'his question', timestamp: at(0) },
      { role: 'assistant', text: 'an answer', timestamp: at(2) },
      { role: 'assistant', text: 'a background agent ended', timestamp: at(30), opensTurn: true },
      { role: 'assistant', text: 'its reply', timestamp: at(32) },
    ]
    expect([...turnReplyRows(rows, [{ atMs: ms(31), value: 'c' }])]).toEqual([[3, ['c']]])
    expect(turnReplyRows(rows, [{ atMs: ms(-30), value: 'x' }, { atMs: Number.NaN, value: 'z' }]).size).toBe(0)
  })
})

describe('turnReplyRows, a mark that cannot be told goes nowhere', () => {
  const script = [{ name: 'Bash', input: { command: 'bash water-beds.sh' } }]

  it('a page that opens on turn B: no mark of the turn A before it lands on B', () => {
    // Turn A ended just before the page's first row; B opens the page and runs a while.
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note: the seeds came', timestamp: at(100) },
      { role: 'assistant', text: '', timestamp: at(102), tools: bash('thread_update') },
      { role: 'assistant', text: 'The seeds are in the shed.', timestamp: at(130), msgId: 'msg-b' },
    ]
    // A's card mark names A's reply, which is not on the page: nowhere, even at a time inside B.
    expect(turnReplyRows(rows, [{ atMs: ms(99), value: 'a-card', row: 'msg-a' }, { atMs: ms(110), value: 'a-late', row: 'msg-a' }]).size).toBe(0)
    // A's Stop mark (no row, no op) and an op mark whose call row is off the page: too near the first row.
    expect(turnReplyRows(rows, [{ atMs: ms(99.8), value: 'a-stop' }, { atMs: ms(99.7), value: 'a-op', op: 'thread_update' }]).size).toBe(0)
    // B's own write, well inside the page, is still B's.
    expect([...turnReplyRows(rows, [{ atMs: ms(110), value: 'b' }])]).toEqual([[2, ['b']]])
  })

  it('a host 3 s behind: a Stop mark at A\'s end is never put on B because B\'s rows span it', () => {
    // Server clock: A ends 5.0, the Stop check marks 5.2, B opens 7.0. The transcript says 2.0 and 4.0.
    const rows: TurnRow[] = [
      { role: 'user', text: 'a notice', timestamp: at(-10) },
      { role: 'assistant', text: 'The beds are weeded.', timestamp: at(2) },
      { role: 'user', text: 'a peer note', timestamp: at(4) },
      { role: 'assistant', text: '', timestamp: at(5), tools: [{ name: 'Read', input: {} }] },
      { role: 'assistant', text: 'The hedge is trimmed.', timestamp: at(8) },
    ]
    expect(turnReplyRows(rows, [{ atMs: ms(5.2), value: 'a' }]).size).toBe(0)
    // B far enough away: the one turn within the slack is A.
    const later = rows.map((r, i) => (i >= 2 ? { ...r, timestamp: at(i + 12) } : r))
    expect([...turnReplyRows(later, [{ atMs: ms(5.2), value: 'a' }])]).toEqual([[1, ['a']]])
  })

  it('an op mark whose own call is not read gets no line, never the next turn\'s call of the same op', () => {
    // A runs a script that calls the op (no row names it); B calls the same op 5 s after the mark.
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note: water the beds', timestamp: at(0) },
      { role: 'assistant', text: '', timestamp: at(10), tools: script },
      { role: 'assistant', text: 'The beds are watered.', timestamp: at(12) },
      { role: 'user', text: 'another note', timestamp: at(14) },
      { role: 'assistant', text: '', timestamp: at(16), tools: bash('thread_update') },
      { role: 'assistant', text: 'The roses are answered.', timestamp: at(18) },
    ]
    expect(turnReplyRows(rows, [{ atMs: ms(11), value: 'a', op: 'thread_update' }]).size).toBe(0)
    // A subagent's call: A's Task row, the call in its own transcript.
    const sub = rows.map((r, i) => (i === 1 ? { ...r, tools: [{ name: 'Task', input: { prompt: 'water the beds' } }] } : r))
    expect(turnReplyRows(sub, [{ atMs: ms(11), value: 'a', op: 'thread_update' }]).size).toBe(0)
    // A call that waited long: its row is far before the mark, B's call just after it.
    const waited: TurnRow[] = [
      { role: 'user', text: 'a peer note', timestamp: at(0) },
      { role: 'assistant', text: '', timestamp: at(1), tools: bash('thread_update') },
      { role: 'assistant', text: 'The roses are answered.', timestamp: at(16) },
      { role: 'user', text: 'another note', timestamp: at(17) },
      { role: 'assistant', text: '', timestamp: at(19), tools: bash('thread_update') },
      { role: 'assistant', text: 'The tulips are answered.', timestamp: at(21) },
    ]
    expect(turnReplyRows(waited, [{ atMs: ms(15), value: 'a', op: 'thread_update' }]).size).toBe(0)
  })

  it('an op mark with its call id is placed by the row that shows it, exactly', () => {
    const call = 'oc-0123456789abcdef'
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note', timestamp: at(0) },
      { role: 'assistant', text: '', timestamp: at(1), tools: [{ name: 'Bash', input: { command: `walnut tools call thread_update '{"id":"th-1","_call_id":"${call}"}'` } }] },
      { role: 'assistant', text: 'The roses are answered.', timestamp: at(16) },
      { role: 'user', text: 'another note', timestamp: at(17) },
      { role: 'assistant', text: '', timestamp: at(19), tools: bash('thread_update') },
      { role: 'assistant', text: 'The tulips are answered.', timestamp: at(21) },
    ]
    expect([...turnReplyRows(rows, [{ atMs: ms(15), value: 'a', op: 'thread_update', call }])]).toEqual([[2, ['a']]])
    // Shown in a tool's output too; a call id no row shows falls to the op rule (here: none).
    const inResult = rows.map((r, i) => (i === 1 ? { ...r, tools: [{ name: 'Bash', input: { command: 'walnut tools call thread_update @a.json' }, result: `call ${call}` }] } : r))
    expect([...turnReplyRows(inResult, [{ atMs: ms(15), value: 'a', op: 'thread_update', call }])]).toEqual([[2, ['a']]])
    expect(turnReplyRows(rows, [{ atMs: ms(15), value: 'a', op: 'thread_update', call: 'oc-ffffffffffffffff' }]).size).toBe(0)
  })
})

describe('the op door', () => {
  it('reads the call id from the request\'s op id, and only a call id', () => {
    expect(opTurn({ sid: 's1' }, 'thread_update', 'oc-0123456789abcdef-1a2b3c4d-0')).toEqual({ sid: 's1', op: 'thread_update', call: 'oc-0123456789abcdef' })
    expect(opTurn({ sid: 's1' }, 'thread_update', 'web-click-42')).toEqual({ sid: 's1', op: 'thread_update' })
    expect(opTurn({ sid: 's1' }, 'thread_update')).toEqual({ sid: 's1', op: 'thread_update' })
    expect(opTurn({}, 'thread_update', 'oc-0123456789abcdef-1a2b3c4d-0')).toBeNull()
  })
})

describe('lineReach (the rows a delta places)', () => {
  // An earlier turn, then a turn of 1,000 rows whose write is in its first rows; its reply comes last.
  const call = 'oc-hedgerow0000001'
  const long: TurnRow[] = [
    { role: 'user', text: 'his question', timestamp: at(0) },
    { role: 'assistant', text: 'An earlier answer.', timestamp: at(1) },
    { role: 'user', text: 'a peer note', timestamp: at(100) },
    { role: 'assistant', text: '', timestamp: at(101), tools: [{ name: 'Bash', input: { command: `walnut tools call thread_update '{"_call_id":"${call}"}'` } }] },
    ...Array.from({ length: 1_000 }, (_, i): TurnRow => (i % 2
      ? { role: 'assistant', text: `Step ${i}.`, timestamp: at(102 + i / 100) }
      : { role: 'assistant', text: '', timestamp: at(102 + i / 100), tools: [{ name: 'Read', input: { file_path: `bed-${i}.txt` } }] })),
    { role: 'assistant', text: 'The hedge is trimmed.', timestamp: at(120) },
  ]
  const reply = long.length - 1

  it('a turn of 1,000 rows whose write is in its first rows: the delta bringing its reply reads from the turn\'s opening and places the line', () => {
    const { lo, whole } = lineReach(long, reply, 3_000)
    expect(whole).toBe(2)
    // The rows of the few seconds before the opening are read too, so a mark just after it is placed.
    expect(lo).toBe(1)
    const placed = turnReplyRows(long.slice(lo), [{ atMs: ms(101.5), value: 'a', op: 'thread_update', call }])
    expect([...placed]).toEqual([[reply - lo, ['a']]])
  })

  it('walks back at most its bound, and says when the opening lies further back', () => {
    expect(lineReach(long, reply, 500)).toEqual({ lo: reply - 500 })
    expect(lineReach(long, 0, 3_000)).toEqual({ lo: 0 })
    // A delta that opens a new turn reads from the opening of the turn the client was in.
    expect(lineReach(long, 2, 3_000)).toEqual({ lo: 0, whole: 0 })
  })
})

describe('the session a change names (turnMarkedBy)', () => {
  it('a change event emitted from a timer started inside a marked write carries no wroteBy', async () => {
    let later: Promise<string | undefined> | undefined
    const inside = await writtenByTurn({ sid: 's1', op: 'thread_update' }, async () => {
      noteTurnMarked()
      // A bus subscriber's timer (thread-follow, turn-queued) started inside the write keeps its store.
      later = new Promise((resolve) => setTimeout(() => resolve(turnMarkedBy()), 5))
      return turnMarkedBy()
    })
    expect(inside).toBe('s1')
    expect(await later).toBeUndefined()
    // A door that marked nothing names no session, nor does code outside any door.
    expect(await writtenByTurn({ sid: 's1' }, async () => turnMarkedBy())).toBeUndefined()
    expect(turnMarkedBy()).toBeUndefined()
  })
})

describe('withTurnWrites', () => {
  const thread = (id: string, over: Partial<OrgThread> = {}): OrgThread => ({ id, title: id, state: 'working', messages: [], createdAt: at(0), updatedAt: at(0), ...over })
  const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'node', threads })

  it('marks only the threads the write changed for him, once per turn, keeping the newest', () => {
    const cur = file([thread('th-a'), thread('th-b', { reply: 'same', state: 'answered' })])
    const made = file([thread('th-a', { reply: 'new words', state: 'answered' }), thread('th-b', { reply: 'same', state: 'answered', title: 'renamed' }), thread('th-c')])
    const turn = { sid: 's1', at: at(5), op: 'thread_update' }
    const out = withTurnWrites(cur, made, turn)
    expect(out.threads.map((t) => t.turnWrites)).toEqual([[turn], undefined, [turn]])
    expect(withTurnWrites(cur, out, turn).threads[0]!.turnWrites).toEqual([turn])
    const full = file([thread('th-a', { reply: 'x', turnWrites: Array.from({ length: TURN_WRITES_MAX }, (_, i) => ({ sid: 's0', at: at(i) })) })])
    const next = withTurnWrites(full, file([thread('th-a', { reply: 'y', turnWrites: full.threads[0]!.turnWrites })]), turn).threads[0]!.turnWrites!
    expect(next).toHaveLength(TURN_WRITES_MAX)
    expect(next[next.length - 1]).toEqual(turn)
  })

  it('a mark only ever adds a line: the end\'s mark replaces only a mark of its own reply row', () => {
    const stop = { sid: 's1', at: at(20) }
    const op = { sid: 's1', at: at(15), op: 'thread_update', call: 'oc-0123456789abcdef' }
    // The turn before's end mark, stored a few seconds after the end recorded for that turn.
    const before = { sid: 's1', at: at(13), row: 'msg-turn-1' }
    const other = { sid: 's2', at: at(18) }
    const cur = file([thread('th-a', { reply: 'old', turnWrites: [before, op, other, stop] })])
    const made = file([thread('th-a', { reply: 'new words', turnWrites: [before, op, other, stop] })])
    const end = { sid: 's1', at: at(30), row: 'msg-turn-2' }
    // Another row's end mark, the op's mark by its call and the Stop check's time-only mark all stay.
    expect(withTurnWrites(cur, made, end).threads[0]!.turnWrites).toEqual([before, op, other, stop, end])
    // A mark with no row takes no other's place either, but the same door's mark at its very time.
    expect(withTurnWrites(cur, made, { sid: 's1', at: at(30) }).threads[0]!.turnWrites).toEqual([before, op, other, stop, { sid: 's1', at: at(30) }])
    expect(withTurnWrites(cur, made, { sid: 's1', at: at(20) }).threads[0]!.turnWrites).toEqual([before, op, other, { sid: 's1', at: at(20) }])
    // The same row again (an end heard twice at another time): one mark.
    expect(withTurnWrites(cur, made, { sid: 's1', at: at(31), row: 'msg-turn-1' }).threads[0]!.turnWrites).toEqual([op, other, stop, { sid: 's1', at: at(31), row: 'msg-turn-1' }])
    // Another session's mark of the same row is its own.
    expect(withTurnWrites(cur, made, { sid: 's2', at: at(31), row: 'msg-turn-1' }).threads[0]!.turnWrites).toEqual([before, op, other, stop, { sid: 's2', at: at(31), row: 'msg-turn-1' }])
  })

  it('a line\'s own merge or close: its thread is marked though closed; any other closed thread is not', () => {
    const f = file([thread('th-a', { closed: at(1), mergedInto: { id: 'th-b', at: at(1) } } as Partial<OrgThread>), thread('th-c', { closed: at(1) } as Partial<OrgThread>), thread('th-b')])
    const end = { sid: 's1', at: at(30), row: 'msg-turn-2' }
    expect(withTurnMarks(f, ['th-a', 'th-c', 'th-b'], end).marked).toEqual(['th-b'])
    expect(withTurnMarks(f, ['th-a', 'th-c', 'th-b'], end, { closing: new Set(['th-a', 'th-c']) }).marked).toEqual(['th-a', 'th-c', 'th-b'])
  })

  it('onlyMarksMoved: a write of marks alone, and one that changed anything else', () => {
    const f = file([thread('th-a'), thread('th-b')])
    const marked = withTurnMarks(f, ['th-a'], { sid: 's1', at: at(30), row: 'msg-1' }).file
    expect(onlyMarksMoved(f, marked)).toBe(true)
    expect(onlyMarksMoved(f, f)).toBe(true)
    expect(onlyMarksMoved(f, { ...marked, threads: [{ ...marked.threads[0]!, reply: 'filed' }, marked.threads[1]!] })).toBe(false)
    expect(onlyMarksMoved(f, { ...marked, threads: [marked.threads[0]!] })).toBe(false)
    expect(onlyMarksMoved(f, { ...marked, version: 2 } as ThreadsFile)).toBe(false)
  })

  it('a stored mark reads back with its op, row and call, and drops what is not a mark', () => {
    expect(normalizeTurnWrites([{ sid: 's', at: at(1), op: 'thread_update', row: 'msg-1', call: 'oc-0123456789abcdef', extra: 1 }, { sid: 's' }, null])).toEqual([{ sid: 's', at: at(1), op: 'thread_update', row: 'msg-1', call: 'oc-0123456789abcdef' }])
  })
})
