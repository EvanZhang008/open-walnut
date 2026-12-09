/**
 * Where a thread search hit says its thread stands (web/src/components/tasks/ThreadSearchRows.tsx
 * threadHitBadge, drawn with org/ThreadState.tsx), the one rule for Home, the phone and an agent's
 * Threads view:
 *
 * - A hit is one request of its thread, so the request's Done is never said as the thread's: an
 *   open thread with one done request reads no state (2026-12-09 review: such a hit read "Done").
 *   A wrong state is worse than none.
 * - Where the page draws the thread's card too (the view), the hit says the card's state; elsewhere
 *   only the thread's own Closed.
 * - On a row, Needs you is the row's one signal: its red dot alone, the word only its accessible
 *   name (walnut-ui-requirements rule 17); every other state keeps its dot and word.
 */
import { describe, expect, it } from 'vitest'
import { createElement as h } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { threadHitBadge } from '../../web/src/components/tasks/ThreadSearchRows'
import { threadRowsOf } from '../../web/src/components/tasks/thread-search-hits'
import { ThreadState } from '../../web/src/components/org/ThreadState'
import { GROUP_DOT, type ThreadBadge } from '../../web/src/components/org/thread-badge'

const hitOf = (thread: Record<string, unknown>) => threadRowsOf([{ type: 'thread', title: 'Quince harvest', thread: { node: 'node-orchard', threadId: 'th-quince', ...thread } as never }])[0]
const html = (el: unknown) => renderToStaticMarkup(el as never)
const textOf = (markup: string) => markup.replace(/<[^>]*>/g, '')

describe('a thread hit says only a state its thread is in', () => {
  it('an open thread whose matched request is done reads no state', () => {
    const row = hitOf({ req: 7, status: 'done', closed: false, done: true })
    expect(threadHitBadge(row)).toBeUndefined()
  })

  it('a closed thread reads Closed, in the closed group\'s look', () => {
    expect(threadHitBadge(hitOf({ closed: true, done: true }))).toEqual({ group: 'done', label: 'Closed', dot: GROUP_DOT.done })
  })

  it('where the page draws the thread\'s card, the hit says the card\'s state', () => {
    const working: ThreadBadge = { group: 'working', label: 'Working', dot: GROUP_DOT.working }
    const row = hitOf({ req: 7, status: 'done', closed: false, done: true })
    expect(threadHitBadge(row, new Map([['node-orchard/th-quince', working]]))).toBe(working)
    // A thread the view does not draw (All agents): only what the hit itself knows.
    expect(threadHitBadge(row, new Map([['node-orchard/th-other', working]]))).toBeUndefined()
  })
})

describe('the state on a row says Needs you once', () => {
  const needs: ThreadBadge = { group: 'needs', label: 'Needs you', dot: GROUP_DOT.needs }

  it('on a row, Needs you is its red dot alone, named for a screen reader', () => {
    const out = html(h(ThreadState, { badge: needs, signal: true }))
    expect(textOf(out)).toBe('')
    expect(out).toContain('role="img"')
    expect(out).toContain('aria-label="Needs you"')
    expect((out.match(/<i /g) ?? []).length).toBe(1)
  })

  it('a card keeps the dot and the word', () => {
    expect(textOf(html(h(ThreadState, { badge: needs })))).toBe('Needs you')
  })

  it('every other state on a row keeps its dot and word', () => {
    const closed: ThreadBadge = { group: 'done', label: 'Closed', dot: GROUP_DOT.done }
    const out = html(h(ThreadState, { badge: closed, signal: true }))
    expect(textOf(out)).toBe('Closed')
    expect(out).not.toContain('role="img"')
  })
})
