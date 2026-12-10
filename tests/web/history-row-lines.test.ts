/**
 * The thread lines of held chat rows (src/core/org/row-lines.ts): what a delta read carries for the
 * rows a client already holds, and how the client folds it in. The guard reads the fields of the row
 * type itself (every field of reply-thread-index.ts ReplyRow typed as a thread reference), so a new one
 * with no live path (a row on screen that learns it only after a reload) fails here, however it is set.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { applyRowLines, ROW_LINE_FIELDS, rowLinesOf } from '../../src/core/org/row-lines.js'
import { planDeltaMerge } from '../../web/src/hooks/history-merge'
import type { SessionHistoryMessage } from '../../web/src/types/session'

const ROOT = path.resolve(__dirname, '../..')

describe('row lines', () => {
  it('every field of the row typed as a thread reference reaches a held row (ROW_LINE_FIELDS)', () => {
    const file = path.join(ROOT, 'src/core/org/reply-thread-index.ts')
    const sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
    const row = sf.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === 'ReplyRow')
    expect(row, 'ReplyRow is declared in reply-thread-index.ts').toBeTruthy()
    const fields = row!.members
      .filter((m): m is ts.PropertySignature => ts.isPropertySignature(m) && !!m.type && /\bReplyThread\b/.test(m.type.getText(sf)))
      .map((m) => m.name.getText(sf))
    expect(fields.length).toBeGreaterThan(0)
    expect(fields.sort()).toEqual([...ROW_LINE_FIELDS].sort())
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

  it('a tool row sharing the reply\'s message id never takes its line', () => {
    const tool = { name: 'Bash', input: { command: 'walnut tools call thread_update' } }
    const placed = [{ msgId: 'm1', tools: [tool] }, { msgId: 'm1', wrote: [{ id: 'th-pond', title: 'Pond' }] }]
    const lines = rowLinesOf(placed)
    expect(lines).toEqual([{ msgId: 'm1', wrote: [{ id: 'th-pond', title: 'Pond' }] }])
    const held = [{ msgId: 'm1', tools: [tool] }, { msgId: 'm1', text: 'The pond is clear.' }]
    const out = applyRowLines(held, lines)
    expect(out[0]).toBe(held[0])
    expect(out[1]).toEqual({ msgId: 'm1', text: 'The pond is clear.', wrote: [{ id: 'th-pond', title: 'Pond' }] })
    // A line placed on a tool row (its own thread) goes to that row only.
    const onTool = rowLinesOf([{ msgId: 'm1', tools: [tool], thread: { id: 'th-x' } }])
    expect(onTool).toEqual([{ msgId: 'm1', tools: true, thread: { id: 'th-x' } }])
    expect(applyRowLines(held, onTool).map((r) => (r as { thread?: unknown }).thread)).toEqual([{ id: 'th-x' }, undefined])
  })

  it('from the turn\'s first row on, a held row no line names loses its wrote: a line moved to the turn\'s last words shows once', () => {
    const msg = (id: string, over: Partial<SessionHistoryMessage> = {}): SessionHistoryMessage => ({ role: 'assistant', text: `text-${id}`, timestamp: '', msgId: id, ...over })
    const beds = [{ id: 'th-beds', title: 'Beds' }]
    // An earlier turn's reply (before `from`), the turn's opening, its interim reply that held the line mid-turn.
    const base = [msg('old', { wrote: [{ id: 'th-old' }] }), msg('open', { role: 'user' }), msg('interim', { wrote: beds })]
    const end = planDeltaMerge(base, { messages: [msg('final', { wrote: beds })], cursor: 4, rowLinesFrom: 'open' }, 3)
    if (end.kind !== 'merged') throw new Error(end.kind)
    expect(end.messages.map((m) => [m.msgId, m.wrote?.map((t) => t.id) ?? []])).toEqual([['old', ['th-old']], ['open', []], ['interim', []], ['final', ['th-beds']]])
    expect('wrote' in end.messages[2]!).toBe(false)
    // A line the delta names in that span stays; with no `from`, nothing is cleared (a read that fell back, or a turn too long to see whole).
    expect(applyRowLines(base, [{ msgId: 'interim', wrote: beds }], 'open')).toBe(base)
    expect(applyRowLines(base, [], undefined)).toBe(base)
  })
})
