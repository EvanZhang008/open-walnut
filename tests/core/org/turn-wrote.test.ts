/**
 * Where a turn's thread write lands in the chat (src/core/org/turn-wrote.ts turnReplyRows) and the
 * mark it leaves on the thread (withTurnWrites): pure.
 */
import { describe, it, expect } from 'vitest'
import { turnReplyRows, withTurnWrites, TURN_WRITES_MAX, type TurnRow } from '../../../src/core/org/turn-wrote.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 9, 0, s)).toISOString()
const ms = (s: number) => Date.parse(at(s))

const rows: TurnRow[] = [
  { role: 'user', text: 'his question', timestamp: at(0) },
  { role: 'assistant', text: 'an answer', timestamp: at(2) },
  { role: 'user', text: 'a peer note', timestamp: at(10) },
  { role: 'assistant', text: 'looking', timestamp: at(11) },
  { role: 'user', text: 'tool output', timestamp: at(12), injected: true },
  { role: 'assistant', text: 'the reply', timestamp: at(14) },
  { role: 'assistant', text: 'a background agent ended', timestamp: at(30), opensTurn: true },
  { role: 'assistant', text: '', timestamp: at(31) },
  { role: 'assistant', text: 'its reply', timestamp: at(32) },
  { role: 'user', text: 'a notice', timestamp: at(40) },
]

describe('turnReplyRows', () => {
  it('a mark goes on the last words of the turn holding its time, an injected row inside the turn', () => {
    const out = turnReplyRows(rows, [{ atMs: ms(12), value: 'a' }, { atMs: ms(13), value: 'a' }, { atMs: ms(16), value: 'b' }])
    expect([...out]).toEqual([[5, ['a', 'b']]])
  })

  it('a turn the CLI began on a hidden line is its own turn', () => {
    expect([...turnReplyRows(rows, [{ atMs: ms(31), value: 'c' }])]).toEqual([[8, ['c']]])
    // A card line applied after that turn's end, before the next message: still that turn.
    expect([...turnReplyRows(rows, [{ atMs: ms(35), value: 'c' }])]).toEqual([[8, ['c']]])
  })

  it('a mark before the first row, or in a turn with no words, goes nowhere', () => {
    expect(turnReplyRows(rows, [{ atMs: ms(-5), value: 'x' }, { atMs: ms(45), value: 'y' }, { atMs: Number.NaN, value: 'z' }]).size).toBe(0)
  })
})

describe('withTurnWrites', () => {
  const thread = (id: string, over: Partial<OrgThread> = {}): OrgThread => ({ id, title: id, state: 'working', messages: [], createdAt: at(0), updatedAt: at(0), ...over })
  const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'node', threads })

  it('marks only the threads the write changed for him, once per turn, keeping the newest', () => {
    const cur = file([thread('th-a'), thread('th-b', { reply: 'same', state: 'answered' })])
    const made = file([thread('th-a', { reply: 'new words', state: 'answered' }), thread('th-b', { reply: 'same', state: 'answered', title: 'renamed' }), thread('th-c')])
    const turn = { sid: 's1', at: at(5) }
    const out = withTurnWrites(cur, made, turn)
    expect(out.threads.map((t) => t.turnWrites)).toEqual([[turn], undefined, [turn]])
    expect(withTurnWrites(cur, out, turn).threads[0]!.turnWrites).toEqual([turn])
    const full = file([thread('th-a', { reply: 'x', turnWrites: Array.from({ length: TURN_WRITES_MAX }, (_, i) => ({ sid: 's0', at: at(i) })) })])
    const next = withTurnWrites(full, file([thread('th-a', { reply: 'y', turnWrites: full.threads[0]!.turnWrites })]), turn).threads[0]!.turnWrites!
    expect(next).toHaveLength(TURN_WRITES_MAX)
    expect(next[next.length - 1]).toEqual(turn)
  })
})
