/**
 * Guard: a chat card's seen mark is read and written at the task whose thread it is (2026-12-23 review: a
 * thread of a task below, listed in its lead's chat, was marked at the lead; the server knows no such
 * thread there, so the card turned white again after every press).
 */
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { codeOf } from '../helpers/greyable-files'

const code = codeOf(path.resolve(import.meta.dirname, '../../web/src/components/sessions/chat-thread-card.tsx'))

describe('a chat card keeps its seen marks where its thread is kept', () => {
  it('the owner of a thread of a task below comes first, then the task whose list holds it', () => {
    expect(code).toMatch(/const marksAt = t\?\.owner\?\.task_id \?\? holder;/)
  })
  it('every read and write of a mark names that task', () => {
    const reads = [...code.matchAll(/useCardSeen(?:Marks|Since)\(([^)]*)\)/g)].map((m) => m[1])
    expect(reads.length).toBeGreaterThanOrEqual(2)
    for (const r of reads) expect(r).toMatch(/^t \? marksAt : undefined/)
    const writes = [...code.matchAll(/(?:un)?markCardSeenHere\((\w+), seenCard\)/g)].map((m) => m[1])
    expect(writes.length).toBeGreaterThanOrEqual(4)
    for (const w of writes) expect(['chat', 'marksAt']).toContain(w)
    for (const m of code.matchAll(/const chat = (\w+);/g)) expect(m[1]).toBe('marksAt')
  })
})
