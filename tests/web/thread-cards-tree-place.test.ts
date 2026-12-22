/**
 * Where the Tree stands when he comes back to it (web/src/components/org/thread-cards-tree-model.ts
 * placeOf, treeTop, cameFrom). A row takes him to its card in the list; back in the Tree it stands at
 * the scroll position he left, with the row he picked marked. Any other opening starts at the top, so
 * the Tree's first row is whole under the bar row.
 *
 * The guard of the class: every row the Tree can open a card from (a thread, a sub-thread, a named
 * parent, a thread of a task below, a closed one of a task below, a moved or merged one) can be the
 * row he came from. A new kind of row that opens a card and is not marked fails here. Made-up threads only.
 */
import { describe, it, expect } from 'vitest'
import { cameFrom, cardsTreeRows, placeOf, rowCard, treeTop, type CardsTreeRows, type TreePlace } from '../../web/src/components/org/thread-cards-tree-model'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
function thread(id: string, title: string, min: number, extra: Record<string, unknown> = {}): OrgThread {
  return { id, title, state: 'answered', createdAt: at(min), updatedAt: at(min + 1), messages: [{ id: `m-${id}`, at: at(min), text: `${title}?`, via: 'chat' }], ...extra } as unknown as OrgThread
}
const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: at(0), via: 'said' } })
const from = (task: string, title: string) => ({ owner: { task_id: task, title } })
const PARENT = 'tp-abcdef123456'
const all = [
  thread('th-aaaaaa000001', 'Release the catalogue', 1),
  thread('th-aaaaaa000002', 'Pick the cover', 2, under('th-aaaaaa000001')),
  thread('th-aaaaaa000003', 'Book the van', 3, under(PARENT, 'Office move')),
  thread('th-aaaaaa000005', 'Rename the tab', 5, { closed: { how: 'acked', at: at(6), by: 'human' } }),
  thread('th-bbbbbb000001', 'Order the paper', 7, from('task-paper', 'Paper supply')),
  thread('th-bbbbbb000002', 'Check the invoice', 8, { ...from('task-paper', 'Paper supply'), closed: { how: 'acked', at: at(9), by: 'human' } }),
  thread('th-cccccc000001', 'Repaint the gate', 10, { movedTo: { task: 'task-gate', title: 'Gate paint', at: at(11), by: 'agent' }, closed: { how: 'dropped', at: at(11), by: 'agent' } }),
]
const rows = cardsTreeRows(all, true)
/** The id of every row the Tree draws a key for. */
function keys(r: CardsTreeRows): string[] {
  const out: string[] = []
  for (const n of r.tree) { out.push(n.id); for (const b of n.branches) out.push(b.id) }
  for (const g of [...r.below, ...r.belowClosed]) for (const t of g.threads) out.push(t.id)
  for (const t of r.other) out.push(t.id)
  return out
}
const place = (id: string, top = 240, node = 'task-lead'): TreePlace => ({ node, top, id })

describe('where the Tree stands when it opens', () => {
  it('starts at its top with nothing kept, and where he left it after a row took him to its card', () => {
    expect(treeTop(null)).toBe(0)
    expect(treeTop(place('th-aaaaaa000001', 240))).toBe(240)
    expect(treeTop(place('th-aaaaaa000001', -3))).toBe(0)
  })

  it('keeps a place for the node it was left in only', () => {
    const p = place('th-aaaaaa000001')
    expect(placeOf(p, 'task-lead')).toBe(p)
    expect(placeOf(p, 'task-other')).toBeNull()
    expect(placeOf(null, 'task-lead')).toBeNull()
  })
})

describe('the row he came from', () => {
  it('the fixture draws every kind of row', () => {
    expect(rows.tree.some((n) => !n.t && n.id === PARENT), 'a named parent').toBe(true)
    expect(rows.tree.some((n) => n.branches.length > 0 && !!n.t), 'a thread with a sub-thread').toBe(true)
    expect(rows.below.length, 'a thread of a task below').toBeGreaterThan(0)
    expect(rows.belowClosed.length, 'a closed thread of a task below').toBeGreaterThan(0)
    expect(rows.other.length, 'a moved thread').toBeGreaterThan(0)
  })

  it.each(keys(rows).map((id) => [id] as const))('%s: a row that opens a card is marked when he comes back', (id) => {
    // What opens a card and what is marked are one set: a row with no card to open is never marked.
    expect(cameFrom(rows, place(id)) === id).toBe(rowCard(rows, id) !== null)
    expect(cameFrom(rows, place(id))).toBe(id)
  })

  it('marks nothing with no place kept, or when the row he picked is no longer drawn', () => {
    expect(cameFrom(rows, null)).toBeNull()
    expect(cameFrom(rows, place('th-dddddd000009'))).toBeNull()
    expect(cameFrom(cardsTreeRows(all.filter((t) => t.id !== 'th-aaaaaa000005'), true), place('th-aaaaaa000005'))).toBeNull()
  })
})
