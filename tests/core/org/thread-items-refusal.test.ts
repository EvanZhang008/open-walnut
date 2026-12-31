/**
 * The door that sets a thread's message fields by id (src/web/routes/thread-items-v1.ts; review r1 of
 * stage 1, finding 1): never 200 for a change that was not stored. Its refusal
 * (thread-message-fields.ts itemsRefusal) is read under the node's lock, inside the write: a thread
 * that moved to another node (the copy it left, or its pointer) or was merged into another answers
 * 409 naming where it is; a message gone since the caller read it, 404. After the write, the answer
 * is 200 only when the stored thread holds what was set (stampsHeld). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { moveThreadOut, relocateThreadOut, mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write.js'
import { itemsRefusal, stampsHeld, type ItemStamps } from '../../../src/core/org/thread-message-fields.js'

const NODE = 'node-garden'
const A = 'th-abcabc000011'
const B = 'th-abcabc000012'
const at = (min: number) => new Date(Date.parse('2026-12-08T08:00:00.000Z') + min * 60_000).toISOString()
const thread = (id: string, min: number, text: string): OrgThread => ({
  id, title: text, state: 'answered', createdAt: at(min), updatedAt: at(min), by: 'human',
  messages: [{ id: `tm-${id.slice(3)}`, at: at(min), text, via: 'chat', answer: { text: 'Yes, this week.', at: at(min + 1) } }],
} as OrgThread)

/** Two numbered threads, each with his question and its answer as a reply. */
function numbered(): ThreadsFile {
  return withRequests({ version: 1, taskId: NODE, threads: [] }, { version: 1, taskId: NODE, threads: [thread(A, 1, 'Prune the roses?'), thread(B, 5, 'Feed the roses?')] }, { node: NODE, marks: FIRST_MARKS, at: at(10) }).file
}
const replyOf = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!.messages[0]!.replies![0]!.id!
const stamps = (f: ThreadsFile, id = A): ItemStamps => ({ thread: id, by: 'human', replies: [{ id: replyOf(f, id), tldr: 'Prune now' }] })

describe('what the door is refused, under the lock', () => {
  it('a well-formed call on a live thread: none', () => {
    const f = numbered()
    expect(itemsRefusal(f.threads, stamps(f))).toBeNull()
  })

  it('a thread moved to another node, by the copy it left or its pointer: 409 naming where it went', () => {
    const f = numbered()
    for (const out of [moveThreadOut(f, A, { task: 'node-shed', title: 'Shed' }, 'agent', at(20)).file, relocateThreadOut(f, A, { task: 'node-shed', title: 'Shed' }, 'agent', at(20)).file]) {
      const r = itemsRefusal(out.threads, stamps(f))
      expect(r).toMatchObject({ status: 409, code: 'thread_changed' })
      expect(r!.message).toContain('node-shed')
    }
  })

  it('a thread merged into another since the caller read it: 409 naming the thread it went into', () => {
    const f = numbered()
    const merged = mergeThreads(f, A, B, 'human', at(20)).file
    const r = itemsRefusal(merged.threads, stamps(f))
    expect(r).toMatchObject({ status: 409, code: 'thread_changed' })
    expect(r!.message).toContain(B)
  })

  it('a reply-to naming a message no live thread of the node holds: 400 naming it (review r3, finding 3)', () => {
    const f = numbered()
    const r = replyOf(f, A)
    expect(itemsRefusal(f.threads, { thread: A, by: 'human', replies: [{ id: r, replyTo: { thread: B, id: replyOf(f, B) } }] })).toBeNull()
    expect(itemsRefusal(f.threads, { thread: A, by: 'human', messages: [{ id: `tm-${A.slice(3)}`, replyTo: { thread: B, id: `tm-${B.slice(3)}` } }] })).toBeNull()
    const nowhere = itemsRefusal(f.threads, { thread: A, by: 'human', replies: [{ id: r, replyTo: { thread: B, id: 'rp-0000000000ff' } }] })
    expect(nowhere).toMatchObject({ status: 400, code: 'bad_input' })
    expect(nowhere!.message).toContain('rp-0000000000ff')
    const merged = mergeThreads(f, B, A, 'human', at(20)).file
    expect(itemsRefusal(merged.threads, { thread: A, by: 'human', replies: [{ id: replyOf(merged, A), replyTo: { thread: B, id: replyOf(f, B) } }] })).toMatchObject({ status: 400 })
  })

  it('a reply gone since the caller read it: 404 naming it', () => {
    const f = numbered()
    const gone = { ...f, threads: f.threads.map((t) => (t.id === A ? { ...t, messages: t.messages.map((m) => ({ ...m, replies: [] })) } : t)) }
    expect(itemsRefusal(gone.threads, stamps(f))).toMatchObject({ status: 404, code: 'no_message' })
  })
})

describe('the answer is 200 only for what was stored', () => {
  it('stored: held; on a thread whose write dropped them (it moved away), not held', () => {
    const f = numbered()
    const s = stamps(f)
    const set = withRequests(f, f, { node: NODE, marks: FIRST_MARKS, at: at(11), items: s }).file
    expect(stampsHeld(set.threads.find((t) => t.id === A), s)).toBe(true)
    const moved = moveThreadOut(f, A, { task: 'node-shed', title: 'Shed' }, 'agent', at(20)).file
    const dropped = withRequests(moved, moved, { node: NODE, marks: FIRST_MARKS, at: at(21), items: s }).file
    expect(stampsHeld(dropped.threads.find((t) => t.id === A), s)).toBe(false)
  })

  it('the route refuses inside the locked write, and answers only once the stored thread holds the change', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../../src/web/routes/thread-items-v1.ts'), 'utf8')
    // The one write both doors take (this route and the thread PATCH's snooze_replies): writeItemStamps.
    const helper = src.slice(src.indexOf('export async function writeItemStamps('))
    const write = helper.slice(helper.indexOf('await writeThreadsFor('))
    expect(write).toMatch(/^await writeThreadsFor\(taskId, \(cur\) => \{\n\s*refuse\(cur\.threads\)/)
    expect(write.indexOf('heldOrRefused(thread, stamps)')).toBeGreaterThan(0)
    expect(write.indexOf('heldOrRefused(thread, stamps)')).toBeLessThan(write.indexOf('return thread'))
    expect(src.slice(src.indexOf('export function heldOrRefused('))).toMatch(/^export function heldOrRefused\([^)]*\): void \{\n\s*if \(!stampsHeld\(thread, stamps\)\) throw/)
    const route = src.slice(src.indexOf(".post('/org/thread-items'"))
    expect(route.indexOf('await writeItemStamps(node, stamps)')).toBeGreaterThan(0)
    // Its answer, the thread or (kept private from the caller: thread-kept-gate.ts) its id alone, comes after the write.
    expect(route.indexOf('await writeItemStamps(node, stamps)')).toBeLessThan(route.indexOf('res.json(await shownUnlessKept('))
    expect(src).not.toMatch(/readThreads\(task\.id\)\)\.threads\.find\(\(x\) => x\.id === id\)/)
    // The thread PATCH writes a snooze alone through the same helper, never a write of its own (with other fields: patchThread's `items`).
    const patch = fs.readFileSync(path.resolve(__dirname, '../../../src/web/routes/org-threads-v1.ts'), 'utf8')
    expect(patch).toMatch(/itemsDoor!\.writeItemStamps\(there\.node, snoozes!\)/)
    expect(patch).toMatch(/itemsDoor!\.writeItemStamps\(task\.id, snoozes!\)/)
    expect(patch).not.toMatch(/writeThreadsFor\(/)
  })
})
