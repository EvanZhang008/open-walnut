/**
 * The thread lines of held chat rows (src/core/org/row-lines.ts): what a delta read carries for the
 * rows a client already holds, and how the client folds it in. The guard reads the fields the history
 * route's thread step sets on a row from reply-thread-index.ts itself, so a new one with no live path
 * (a row on screen that learns it only after a reload) fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { applyRowLines, ROW_LINE_FIELDS, rowLinesOf } from '../../src/core/org/row-lines.js'
import { planDeltaMerge } from '../../web/src/hooks/history-merge'
import type { SessionHistoryMessage } from '../../web/src/types/session'

const ROOT = path.resolve(__dirname, '../..')

describe('row lines', () => {
  it('every field the thread step sets on a row reaches a held row (ROW_LINE_FIELDS)', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/org/reply-thread-index.ts'), 'utf8')
    const set = new Set<string>()
    // Each assignment that gives a served row a field: `out[i] = { ...row, <field> }` (or several).
    for (const m of src.matchAll(/\[\w+\]\s*=\s*\{\s*\.\.\.row,\s*([^}]+)\}/g)) {
      for (const part of m[1]!.split(',')) {
        const name = /^\s*(\w+)/.exec(part)?.[1]
        if (name) set.add(name)
      }
    }
    expect(set.size).toBeGreaterThan(0)
    expect([...set].sort()).toEqual([...ROW_LINE_FIELDS].sort())
  })

  it('collects only rows with a message id and a line', () => {
    const lines = rowLinesOf([
      { msgId: 'm1', wrote: [{ id: 'th-a', title: 'Beds' }] },
      { msgId: 'm2' },
      { thread: { id: 'th-b' } },
      { msgId: 'm3', thread: { id: 'th-c', title: 'Seeds' }, wrote: [] },
    ])
    expect(lines).toEqual([{ msgId: 'm1', wrote: [{ id: 'th-a', title: 'Beds' }] }, { msgId: 'm3', thread: { id: 'th-c', title: 'Seeds' } }])
  })

  it('folds lines into held rows by id, keeps the rest, and keeps the array when nothing changed', () => {
    const rows = [{ msgId: 'm1', text: 'a' }, { msgId: 'm2', text: 'b', thread: { id: 'th-x' } }, { text: 'c' }]
    const out = applyRowLines(rows, [{ msgId: 'm1', wrote: [{ id: 'th-a' }] }, { msgId: 'gone', wrote: [{ id: 'th-z' }] }])
    expect(out).not.toBe(rows)
    expect(out[0]).toEqual({ msgId: 'm1', text: 'a', wrote: [{ id: 'th-a' }] })
    expect(out[1]).toBe(rows[1])
    expect(out[2]).toBe(rows[2])
    // The same lines again: nothing changes, the same array comes back (no row draws again).
    expect(applyRowLines(out, [{ msgId: 'm1', wrote: [{ id: 'th-a' }] }])).toBe(out)
    expect(applyRowLines(rows, undefined)).toBe(rows)
    // A line that leaves a field out keeps the row's own (its thread stays).
    expect(applyRowLines(rows, [{ msgId: 'm2', wrote: [{ id: 'th-y' }] }])[1]).toEqual({ msgId: 'm2', text: 'b', thread: { id: 'th-x' }, wrote: [{ id: 'th-y' }] })
  })

  it('a delta folds the held rows\' lines in, an empty one too (the client merge, web/src/hooks/history-merge.ts)', () => {
    const msg = (id: string): SessionHistoryMessage => ({ role: 'assistant', text: `text-${id}`, timestamp: '', msgId: id })
    const base = [msg('a'), msg('b')]
    const lines = [{ msgId: 'b', wrote: [{ id: 'th-hedge', title: 'Hedge' }] }]
    const empty = planDeltaMerge(base, { messages: [], cursor: 2, rowLines: lines }, 2)
    expect(empty.kind).toBe('merged')
    if (empty.kind === 'merged') expect(empty.messages[1]?.wrote).toEqual([{ id: 'th-hedge', title: 'Hedge' }])
    const more = planDeltaMerge(base, { messages: [msg('c')], cursor: 3, rowLines: lines }, 2)
    if (more.kind !== 'merged') throw new Error(more.kind)
    expect(more.messages.map((m) => [m.msgId, m.wrote?.length ?? 0])).toEqual([['a', 0], ['b', 1], ['c', 0]])
    // No lines: today's merge, untouched.
    expect(planDeltaMerge(base, { messages: [], cursor: 2 }, 2)).toEqual({ kind: 'unchanged', cursor: 2 })
  })
})
