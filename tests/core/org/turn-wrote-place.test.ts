/**
 * Where a turn's thread write lands (src/core/org/turn-wrote.ts turnReplyRows), the cases a wrong
 * line hides in: a later turn that opened before the write, a later turn's row showing an earlier
 * call's id, and the work one read does for many marks. The three ordinary cases keep their line.
 */
import { describe, it, expect, vi } from 'vitest'
import { turnReplyRows, type TurnRow } from '../../../src/core/org/turn-wrote.js'

// Seconds after 09:00, fractions kept.
const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 9, 0, 0) + s * 1000).toISOString()
const ms = (s: number) => Date.parse(at(s))
const mcpUpdate = [{ name: 'mcp__walnut__thread_update', input: { id: 'th-1', reply: 'Water at dawn.' } }]

describe('turnReplyRows, the op rule: a later turn opened before the write', () => {
  it('turn A called the op and answered, turn B opened and its script wrote: A\'s reply shows no line', () => {
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note: the roses', timestamp: at(-5) },
      { role: 'assistant', text: '', timestamp: at(0), tools: mcpUpdate },
      { role: 'assistant', text: 'The roses are answered.', timestamp: at(1) },
      { role: 'user', text: 'a notice: water the beds', timestamp: at(2) },
      { role: 'assistant', text: '', timestamp: at(3), tools: [{ name: 'Bash', input: { command: 'bash water-beds.sh' } }] },
    ]
    // B still works: its script's write at 6 is not A's.
    expect(turnReplyRows(rows, [{ atMs: ms(6), value: 'b', op: 'thread_update' }]).size).toBe(0)
    // B answered, and its background command wrote after that: still not A's, nor anyone's.
    const answered = [...rows, { role: 'assistant', text: 'Watering has started.', timestamp: at(4) }]
    expect(turnReplyRows(answered, [{ atMs: ms(6), value: 'b', op: 'thread_update' }]).size).toBe(0)
  })
})

describe('turnReplyRows, the call id rule: only a row by the mark, past the first row', () => {
  const call = 'oc-0123456789abcdef'
  const opResult = [{ name: 'Bash', input: { command: `walnut tools call op_result '{"call_id":"${call}"}'` }, result: `call ${call}: done` }]

  it('a later turn\'s op_result showing an earlier turn\'s call id gets no line of that turn', () => {
    // A is off the page; B opens it and reads A's lost call.
    const page: TurnRow[] = [
      { role: 'user', text: 'a peer note', timestamp: at(100) },
      { role: 'assistant', text: '', timestamp: at(101), tools: opResult },
      { role: 'assistant', text: 'That call went through.', timestamp: at(103) },
    ]
    expect(turnReplyRows(page, [{ atMs: ms(99), value: 'a', op: 'thread_update', call }]).size).toBe(0)
    // A on the page, its own result cut: B's read 20 s later does not count; A's own call row places it.
    const whole: TurnRow[] = [
      { role: 'user', text: 'a peer note', timestamp: at(0) },
      { role: 'assistant', text: '', timestamp: at(9), tools: mcpUpdate },
      { role: 'assistant', text: 'The roses are answered.', timestamp: at(11) },
      { role: 'user', text: 'another note', timestamp: at(20) },
      { role: 'assistant', text: '', timestamp: at(30), tools: opResult },
      { role: 'assistant', text: 'That call went through.', timestamp: at(32) },
    ]
    expect([...turnReplyRows(whole, [{ atMs: ms(10), value: 'a', op: 'thread_update', call }], { fromStart: true })]).toEqual([[2, ['a']]])
  })
})

describe('turnReplyRows, the work of one read', () => {
  it('rows with large tool inputs and many marks: no input is stringified, the rows are read once whatever the marks', () => {
    const big = 'w'.repeat(4096)
    const plain: TurnRow[] = []
    for (let i = 0; i < 200; i++) {
      if (i % 10 === 0) plain.push({ role: 'user', text: 'a peer note', timestamp: at(i) })
      else if (i % 10 === 9) plain.push({ role: 'assistant', text: 'The beds are watered.', timestamp: at(i) })
      else plain.push({ role: 'assistant', text: '', timestamp: at(i), tools: [{ name: i % 2 ? 'Write' : 'Bash', input: { content: big, command: `echo ${big}` } }] })
    }
    let toolReads = 0
    const rows = plain.map((r) => new Proxy(r, { get: (o, k) => { if (k === 'tools') toolReads++; return Reflect.get(o, k) } }))
    const marks = (n: number) => Array.from({ length: n }, (_, k) => ({ atMs: ms(10 + k), value: `t${k}`, op: 'thread_update', call: `oc-${String(k).padStart(32, '0')}` }))
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      turnReplyRows(rows, marks(1))
      const one = toolReads
      toolReads = 0
      turnReplyRows(rows, marks(100))
      expect(toolReads).toBe(one)
      expect(toolReads).toBeLessThanOrEqual(rows.length * 4)
      expect(stringify).not.toHaveBeenCalled()
    } finally {
      stringify.mockRestore()
    }
  })
})

describe('turnReplyRows, the three ordinary cases keep their line', () => {
  it('a turn whose reply carries a card line: the mark names its reply row', () => {
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note', timestamp: at(0) },
      { role: 'assistant', text: 'The hedge needs your pick.', timestamp: at(2), msgId: 'msg-hedge' },
      { role: 'user', text: 'his next message', timestamp: at(3) },
      { role: 'assistant', text: 'Noted.', timestamp: at(4) },
    ]
    expect([...turnReplyRows(rows, [{ atMs: ms(5), value: 'a', row: 'msg-hedge' }])]).toEqual([[1, ['a']]])
  })

  it('a turn that calls thread_update once through the MCP tool and then answers', () => {
    const rows: TurnRow[] = [
      { role: 'user', text: 'a peer note: the roses', timestamp: at(0) },
      { role: 'assistant', text: '', timestamp: at(6), tools: mcpUpdate },
      { role: 'assistant', text: 'The roses are answered.', timestamp: at(8) },
      { role: 'user', text: 'another note', timestamp: at(20) },
      { role: 'assistant', text: 'Noted.', timestamp: at(22) },
    ]
    expect([...turnReplyRows(rows, [{ atMs: ms(6.3), value: 'a', op: 'thread_update', call: 'oc-00000000000000000000000000000001' }])]).toEqual([[2, ['a']]])
  })

  it('the Stop check\'s hold answered in the same turn', () => {
    const rows: TurnRow[] = [
      { role: 'user', text: 'a notice', timestamp: at(0) },
      { role: 'assistant', text: 'Watering now.', timestamp: at(6) },
      { role: 'user', text: 'a Stop hook note', timestamp: at(7), injected: true },
      { role: 'assistant', text: 'The beds are watered; the roses need your pick.', timestamp: at(9) },
    ]
    expect([...turnReplyRows(rows, [{ atMs: ms(7.5), value: 'a' }], { fromStart: true })]).toEqual([[3, ['a']]])
  })
})
