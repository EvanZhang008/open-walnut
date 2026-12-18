/**
 * The card a row of the Threads list's Tree opens (web/src/components/org/thread-cards-tree.tsx
 * rowCard): a thread's own card, a sub-thread's own, a named parent's (no card of its own) its first
 * sub-thread's, and none for an id the tree does not hold. Made-up threads only.
 */
import { describe, it, expect } from 'vitest'
import { rowCard } from '../../web/src/components/org/thread-cards-tree'
import { threadTree, type TreeNode } from '../../web/src/components/org/request-view-tree-model'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
function thread(id: string, title: string, min: number, branchOf?: { id: string; name?: string }): OrgThread {
  return {
    id, title, state: 'answered', createdAt: at(min), updatedAt: at(min + 1),
    messages: [{ id: `m-${id}`, at: at(min), text: `${title}?`, via: 'chat' }],
    ...(branchOf ? { branchOf: { ...branchOf, by: 'node', at: at(0), via: 'said' } } : {}),
  } as unknown as OrgThread
}

describe('rowCard', () => {
  const all = [
    thread('th-aaaaaa000001', 'Release the catalogue', 1),
    thread('th-aaaaaa000002', 'Pick the cover', 2, { id: 'th-aaaaaa000001' }),
    thread('th-aaaaaa000003', 'Book the van', 3, { id: 'tp-abcdef123456', name: 'Office move' }),
    thread('th-aaaaaa000004', 'Measure the desks', 4, { id: 'tp-abcdef123456', name: 'Office move' }),
    thread('th-aaaaaa000005', 'Rename the tab', 5),
  ]
  const tree: TreeNode[] = threadTree(all, true)

  it('a thread opens its own card', () => {
    expect(rowCard(tree, 'th-aaaaaa000001')).toBe('th-aaaaaa000001')
    expect(rowCard(tree, 'th-aaaaaa000005')).toBe('th-aaaaaa000005')
  })
  it('a sub-thread opens its own card', () => {
    expect(rowCard(tree, 'th-aaaaaa000002')).toBe('th-aaaaaa000002')
    expect(rowCard(tree, 'th-aaaaaa000004')).toBe('th-aaaaaa000004')
  })
  it('a named parent opens its first (oldest) sub-thread', () => {
    expect(tree.some((n) => n.id === 'tp-abcdef123456' && !n.t)).toBe(true)
    expect(rowCard(tree, 'tp-abcdef123456')).toBe('th-aaaaaa000003')
  })
  it('an id not in the tree opens nothing', () => {
    expect(rowCard(tree, 'th-aaaaaa000009')).toBeNull()
    expect(rowCard([], 'th-aaaaaa000001')).toBeNull()
  })
})
