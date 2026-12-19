/**
 * The record of a pair just judged (src/core/org/thread-dup-record.ts): both cards as they were, what
 * nominated it, and a node's keeping it apart carried. Pure. Invented data.
 */
import { describe, expect, it } from 'vitest'
import { judgedEntry } from '../../../src/core/org/thread-dup-record.js'
import type { RepeatCandidate } from '../../../src/core/org/thread-audit-rules.js'
import type { JudgedPair } from '../../../src/core/org/thread-audit-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-11-29T12:00:00Z')
const H = 3_600_000
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const thread = (id: string, extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id, title: `Card ${id}`, state: 'answered', createdAt: iso(10 * H), updatedAt: iso(H), messages: [], ...extra } as OrgThread)
const card = (id: string, taskId = 'n1') => ({ id, title: `Card ${id}`, state: 'answered', taskId })
const pair = (x: string, y: string, extra: Partial<JudgedPair> = {}): JudgedPair =>
  ({ verdict: 'same', sig: 's', at: iso(H), reason: 'one gate', cards: [card(x), card(y)], by: 'meaning', ...extra })

describe('a pair just judged', () => {
  const c: RepeatCandidate = { key: 'repeat:th-a1+th-a2', a: { thread: thread('th-a1'), taskId: 'n1', taskTitle: 'Gate VP' }, b: { thread: thread('th-a2'), taskId: 't2' }, why: 'words', score: 20 }

  it('keeps both cards as they were and what nominated it', () => {
    const j = judgedEntry(c, { verdict: 'same', reason: 'one gate' }, 's', iso(0))
    expect(j).toMatchObject({ verdict: 'same', sig: 's', reason: 'one gate', by: 'words', cards: [{ id: 'th-a1', taskId: 'n1', taskTitle: 'Gate VP' }, { id: 'th-a2', taskId: 't2' }] })
    expect(judgedEntry(c, { verdict: 'different', reason: '' }, 's', iso(0)).reason).toBeUndefined()
  })

  it('a pair the node kept apart stays apart, with its outcome', () => {
    const apart = { sig: 's', at: iso(H), by: 'task:n1', reason: 'two gates' }
    const prev = pair('th-a1', 'th-a2', { apart, outcome: { how: 'left', at: iso(H), code: 'kept_apart' } })
    const j = judgedEntry(c, { verdict: 'same', reason: 'one gate' }, 's', iso(0), prev)
    expect(j.apart).toEqual(apart)
    expect(j.outcome).toMatchObject({ code: 'kept_apart' })
  })
})
