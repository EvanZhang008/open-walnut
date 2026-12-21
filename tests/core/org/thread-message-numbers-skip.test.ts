/**
 * Cost guard of the message numbering (src/core/org/thread-message-numbers.ts numberItems, run on every
 * write of a node with threads_requests on): a thread the write did not touch whose every message
 * already has its number and id is skipped, with no work per message. On a node of 500 numbered
 * threads, a write that only marks one walks that one and numbers nothing; a write that moves a message
 * between two walks those two. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write.js'
import { numberItems } from '../../../src/core/org/thread-message-numbers.js'
import { Edit } from '../../../src/core/org/thread-requests-edit.js'

const NODE = 'node-garden'
const at = (min: number) => new Date(Date.parse('2026-12-08T08:00:00.000Z') + min * 60_000).toISOString()
const hex = (i: number, w: number) => i.toString(16).padStart(w, '0')

function node(count: number): ThreadsFile {
  const threads = Array.from({ length: count }, (_, i): OrgThread => ({
    id: `th-${hex(i, 12)}`, title: `Bed ${i}`, state: 'answered', createdAt: at(i % 50), updatedAt: at(i % 50), by: 'human',
    messages: [{ id: `tm-${hex(i, 10)}`, at: at(i % 50), text: `Weed bed ${i}?`, via: 'chat', answer: { text: 'Done on Sunday.', at: at(i % 50 + 1) } }],
  } as OrgThread))
  // Numbered once, as the node's first write with the switch on numbers it.
  return withRequests({ version: 1, taskId: NODE, threads: [] }, { version: 1, taskId: NODE, threads }, { node: NODE, marks: FIRST_MARKS, at: at(60) }).file
}

function run(cur: ThreadsFile, next: ThreadsFile) {
  const edits = next.threads.map((t) => new Edit(t))
  const curThreadOf = new Map<string, string>()
  for (const t of cur.threads) for (const m of t.messages) curThreadOf.set(m.id, t.id)
  const r = numberItems(edits, cur, { node: NODE, at: at(70), acting: () => true, live: (t) => t.messages.length > 0 || !!t.opener, curThreadOf, curMsgs: new Set(curThreadOf.keys()), stamps: null })
  return { ...r, edits }
}

describe('a write numbers only the threads it touched', () => {
  it('500 numbered threads, a write that only marks one: one thread walked, nothing numbered', () => {
    const cur = node(500)
    expect(cur.threads.every((t) => t.nextN === 3)).toBe(true)
    const next = { ...cur, threads: cur.threads.map((t, i) => (i === 7 ? { ...t, needsBuzzedAt: at(65) } : t)) }
    const r = run(cur, next)
    expect(r.walked).toBe(1)
    expect(r.edits.filter((e) => e.changed)).toEqual([])
  })

  it('a message moved between two of 500 threads (a merge, a split): two threads walked, not every one (review r2, finding C)', () => {
    const cur = node(500)
    const [a, b] = [cur.threads[3]!, cur.threads[4]!]
    const next = { ...cur, threads: cur.threads.map((t) => (t === a ? { ...a, messages: [] } : t === b ? { ...b, messages: [...b.messages, ...a.messages] } : t)) }
    const r = run(cur, next)
    expect(r.walked).toBeLessThanOrEqual(2)
    const moved = r.edits.find((e) => e.t.id === b.id)!.t.messages.find((m) => m.id === a.messages[0]!.id)!
    expect(moved.was).toEqual({ thread: a.id, n: a.messages[0]!.n })
  })

  it('a copy of every thread (a door that rebuilt them all) is walked, and still numbers nothing', () => {
    const cur = node(50)
    const r = run(cur, { ...cur, threads: cur.threads.map((t) => ({ ...t })) })
    expect(r.walked).toBe(50)
    expect(r.edits.filter((e) => e.changed)).toEqual([])
  })
})
