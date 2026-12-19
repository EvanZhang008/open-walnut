/**
 * A write of a card the node's list draws from a task below names that task, from the card itself
 * (its row's `owner`: web/src/components/org/useLeaveCard.ts patchCard, WriteOpts.owner, then
 * web/src/api/thread-owner.ts ownerField), so the server writes its record, never the node's own by the
 * same id. Never looked up by id over the list: one id can be drawn twice, the node's own card and the
 * task's card, and the node's own card must name none (an older server reads it as before). Made-up ids.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrgThread, OrgThreadPatch } from '../../web/src/api/org-threads'
import { onlyRowOwner, ownerField } from '../../web/src/api/thread-owner'
import { runThreadsCompact, undoThreadsCompact } from '../../web/src/api/org-threads-compact'
import { patchCard } from '../../web/src/components/org/useLeaveCard'
import type { OrgThreadsState, WriteOpts } from '../../web/src/components/org/org-threads-state'

const own = { id: 'th-aa0001', title: 'Seed trays', state: 'answered', messages: [] } as unknown as OrgThread
const below = { ...own, owner: { task_id: 'task-trays', title: 'Order the seed trays' } } as unknown as OrgThread

/** A list holding both cards of one id, recording what each write was sent with. */
function listOfBoth(): { state: OrgThreadsState; sent: WriteOpts[] } {
  const sent: WriteOpts[] = []
  const state = { threads: [own, below], error: null, heard: () => {}, split: async () => true, update: async (_id: string, _p: OrgThreadPatch, _card?: string, opts?: WriteOpts) => { sent.push(opts ?? {}); return true } } as unknown as OrgThreadsState
  return { state, sent }
}

describe('a card names the task whose record it drew', () => {
  it('the task\'s card sends its owner, the node\'s own card of the same id sends none', async () => {
    const { state, sent } = listOfBoth()
    await patchCard(state, 'th-aa0001', { snooze: '2026-01-02T00:00:00.000Z' }, false, undefined, undefined, undefined, 'task-trays')
    await patchCard(state, 'th-aa0001', { snooze: '2026-01-02T00:00:00.000Z' }, false)
    expect(sent.map((o) => o.owner)).toEqual(['task-trays', undefined])
  })

  it('ownerField names a task below only, never the node itself', () => {
    expect(ownerField('task-trays', 'node-vp')).toEqual({ owner: 'task-trays' })
    expect(ownerField('node-vp', 'node-vp')).toEqual({})
    expect(ownerField(undefined, 'node-vp')).toEqual({})
  })

  it('a write whose caller named no owner (an Undo, a Reopen) names the one row of that id, never one of two', () => {
    expect(onlyRowOwner([below], 'th-aa0001', 'node-vp')).toBe('task-trays')
    expect(onlyRowOwner([own, below], 'th-aa0001', 'node-vp')).toBeUndefined()
    expect(onlyRowOwner([own], 'th-aa0001', 'node-vp')).toBeUndefined()
    expect(onlyRowOwner([below], 'th-aa0001', 'task-trays')).toBeUndefined()
    expect(onlyRowOwner(null, 'th-aa0001', 'node-vp')).toBeUndefined()
  })

  it('the store sends the owner its caller named first, else the one row\'s, and never picks one row of two by id', () => {
    const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../web/src/components/org/useOrgThreads.ts'), 'utf8')
    expect(src).toMatch(/ownerField\(opts\?\.owner \?\? onlyRowOwner\(/)
    expect(src).not.toMatch(/\.find\([^)]*=>[^)]*\.id === threadId[^)]*\.owner/)
  })

  afterEach(() => { vi.unstubAllGlobals() })

  it('a card\'s Compact and its Undo name the task whose record it drew, and the node\'s own name none', async () => {
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: { body?: string }) => {
      bodies.push(JSON.parse(init?.body ?? '{}'))
      return new Response(JSON.stringify({ compacted: [], skipped: [], undone: true }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    await runThreadsCompact('node-vp', 'th-aa0001', 'task-trays')
    await undoThreadsCompact('node-vp', 'th-aa0001', undefined, 'task-trays')
    await runThreadsCompact('node-vp', 'th-aa0001', 'node-vp')
    await undoThreadsCompact('node-vp', 'th-aa0001')
    expect(bodies.map((b) => (b as { owner?: string }).owner)).toEqual(['task-trays', 'task-trays', undefined, undefined])
  })
})
