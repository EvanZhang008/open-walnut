/**
 * Where a turn's thread write lands in the chat (src/core/org/turn-wrote.ts turnReplyRows) and the
 * mark it leaves on the thread (withTurnWrites): pure. Turns are found by the history's one turn rule
 * (lib/turn-end-marker.ts): a message that came while a turn worked is inside it.
 */
import { describe, it, expect } from 'vitest'
import { normalizeTurnWrites, turnReplyRows, withTurnWrites, TURN_WRITES_MAX, type TurnRow } from '../../../src/core/org/turn-wrote.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 9, 0, s)).toISOString()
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
    expect([...turnReplyRows(rows, [{ atMs: ms(3), value: 'a' }])]).toEqual([[6, ['a']]])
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

  it('a stored mark reads back with its op and row, and drops what is not a mark', () => {
    expect(normalizeTurnWrites([{ sid: 's', at: at(1), op: 'thread_update', row: 'msg-1', extra: 1 }, { sid: 's' }, null])).toEqual([{ sid: 's', at: at(1), op: 'thread_update', row: 'msg-1' }])
  })
})
