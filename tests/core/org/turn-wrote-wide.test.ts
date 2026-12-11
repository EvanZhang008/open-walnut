/**
 * The wide read of a chat's thread lines (src/web/routes/reply-threads-json.ts `lines=wide`, asked when
 * a change moved where lines point): its reach (turn-wrote.ts wideReach) begins at the first turn whose
 * marks it can place whole, and its work over LINE_REACH_ROWS rows and 200 marks reads each node's
 * threads once (reply-thread-index.ts placeReplyThreads), whatever the number of rows and marks.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const ctl = vi.hoisted(() => ({ reads: new Map<string, number>(), files: new Map<string, unknown>() }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ experimental: { reply_thread_line: true, reply_turn_threads: true } }) }))
vi.mock('../../../src/core/org/threads-store.js', () => ({
  readThreads: async (node: string) => {
    ctl.reads.set(node, (ctl.reads.get(node) ?? 0) + 1)
    return ctl.files.get(node) ?? { version: 1, taskId: node, threads: [] }
  },
}))

import { MARK_SLACK_MS, wideReach, type TurnRow } from '../../../src/core/org/turn-wrote.js'
import { placeReplyThreads, _resetReplyThreadIndexForTesting, type ReplyRow } from '../../../src/core/org/reply-thread-index.js'
import { LINE_REACH_ROWS } from '../../../src/web/routes/reply-threads-json.js'
import { rowLinesOf } from '../../../src/core/org/row-lines.js'

const SID = 'sid-wide-read'
const T0 = Date.UTC(2026, 0, 1, 9, 0, 0)
const at = (ms: number) => new Date(T0 + ms).toISOString()

/** `turns` turns, each a peer's note and its reply, `gapMs` apart. */
function chatRows(turns: number, gapMs: number): Array<ReplyRow & TurnRow> {
  const rows: Array<ReplyRow & TurnRow> = []
  for (let i = 0; i < turns; i++) {
    rows.push({ role: 'user', text: `a note about bed ${i}`, timestamp: at(i * gapMs), msgId: `row-note-${i}` })
    rows.push({ role: 'assistant', text: `Bed ${i} is weeded.`, timestamp: at(i * gapMs + 1_000), msgId: `row-reply-${i}` })
  }
  return rows
}

beforeEach(() => { ctl.reads.clear(); ctl.files.clear(); _resetReplyThreadIndexForTesting() })

describe('the reach of the wide read', () => {
  it('from the session\'s first row every turn is whole; else from the first turn opening a slack after the first row read', () => {
    const rows = chatRows(10, 60_000)
    expect(wideReach(rows, rows.length, LINE_REACH_ROWS, true)).toEqual({ lo: 0, from: 0 })
    // Not from the start: the first row read may be the end of a turn begun before it.
    expect(wideReach(rows, rows.length, LINE_REACH_ROWS, false)).toEqual({ lo: 0, from: 2 })
    // Only the last 5 rows in reach: rows 15..19, the first opening a slack after row 15 is row 16.
    expect(wideReach(rows, rows.length, 5, false)).toEqual({ lo: 15, from: 16 })
  })

  it('a turn opening within the slack of the first row read is not whole there: the next one is', () => {
    const rows = chatRows(4, MARK_SLACK_MS / 2)
    const r = wideReach(rows, rows.length, rows.length - 1, false)
    expect(r.lo).toBe(1)
    expect(Date.parse(rows[r.from!]!.timestamp) - MARK_SLACK_MS).toBeGreaterThanOrEqual(Date.parse(rows[1]!.timestamp))
  })

  it('no turn opens in reach (one long turn): no row is whole', () => {
    const rows: Array<ReplyRow & TurnRow> = Array.from({ length: 6 }, (_, i) => ({ role: 'assistant', text: `step ${i}`, timestamp: at(i * 60_000), msgId: `row-step-${i}` }))
    expect(wideReach(rows, rows.length, 4, false)).toEqual({ lo: 2 })
  })
})

describe('the work of the wide read', () => {
  it('lines over LINE_REACH_ROWS rows and 200 marks read each node\'s threads once', async () => {
    const rows = chatRows(LINE_REACH_ROWS / 2, 60_000)
    expect(rows.length).toBe(LINE_REACH_ROWS)
    const thread = (id: string, title: string, over: Record<string, unknown> = {}) => ({ id, title, state: 'answered', messages: [], createdAt: at(0), updatedAt: at(0), ...over })
    // 20 threads on the chat's node with 10 marks each, one of them merged into another, one moved to a task below.
    const marks = (k: number) => Array.from({ length: 10 }, (_, j) => ({ sid: SID, at: at((k * 10 + j) * 7 * 60_000 + 1_000), row: `row-reply-${(k * 10 + j) * 7}` }))
    const ids = Array.from({ length: 20 }, (_, k) => `th-${String(k).padStart(2, '0')}a1b2c3d4e`)
    ctl.files.set('node-garden', { version: 1, taskId: 'node-garden', threads: ids.map((id, k) => thread(id, `Bed ${k}`, {
      turnWrites: marks(k),
      ...(k === 1 ? { closed: { how: 'dropped', at: at(0), by: 'task:node-garden', told: true }, mergedInto: { id: ids[0], title: 'Bed 0', at: at(0), by: 'task:node-garden' } } : {}),
      ...(k === 2 ? { movedTo: { task: 'node-shed', at: at(0) } } : {}),
    })) })
    ctl.files.set('node-shed', { version: 1, taskId: 'node-shed', threads: [thread(ids[2]!, 'Bed 2')] })
    const t0 = performance.now()
    const { rows: placed, turnPlaced } = await placeReplyThreads(rows, { chat: 'node-garden', sid: SID, turnThreads: true, fromStart: true }, 60_000)
    const ms = performance.now() - t0
    expect(turnPlaced).toBe(true)
    const lined = placed.filter((r) => r.wrote?.length)
    expect(lined.length).toBe(200)
    // The merged thread's replies list the thread it went into; the moved one's, the task below.
    expect(placed.find((r) => r.msgId === 'row-reply-70')?.wrote?.map((t) => t.id)).toEqual([ids[0]])
    expect(placed.find((r) => r.msgId === 'row-reply-140')?.wrote?.map((t) => ({ id: t.id, node: t.node }))).toEqual([{ id: ids[2], node: 'node-shed' }])
    expect(Object.fromEntries(ctl.reads)).toEqual({ 'node-garden': 1, 'node-shed': 1 })
    // Measured, not bounded: the report says it. The bytes: `rowLines` as the wide read sends them
    // for every row in reach (reply-threads-json.ts linedDelta), short titles as here.
    const bytes = Buffer.byteLength(JSON.stringify(rowLinesOf(placed)))
    console.log(`wide read: ${rows.length} rows, 200 marks, ${ms.toFixed(1)} ms, rowLines ${bytes} bytes`)
  })
})
