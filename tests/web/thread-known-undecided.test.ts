/**
 * A card he acknowledged whose decision his question set aside (experiment threads_answer_before_ask):
 * the server keeps it open (thread-ack-outcome.ts `undecided`), so the card says it waits on his
 * decision, never that it closes in a few minutes. Drawn with real React. Invented garden data.
 */
import { expect, it } from 'vitest'
import { createElement as h } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.js'
import type { OrgThread } from '../../web/src/api/org-threads'

const { KnownBlock, WAITS_ON_HIS_DECISION } = await import('../../web/src/components/org/ThreadKnown')

const drawn = (awaits: OrgThread['awaits']): string => renderToStaticMarkup(h(KnownBlock, {
  t: {
    id: 'th-basil0000001', title: 'Basil pots', state: 'pending', messages: [], createdAt: '2026-12-22T18:00:00Z', updatedAt: '2026-12-22T19:10:00Z',
    ackedAt: '2026-12-22T19:00:00Z', ackPlaced: { to: 'waiting', by: 'walnut', at: '2026-12-22T19:10:00Z' }, awaits,
  } as unknown as OrgThread,
  tasks: [], name: 'Garden helper',
}))

it('still undecided: it waits on his decision; with nothing left on it, it says it closes', () => {
  const undecided = drawn({ tasks: [], replies: false, letter: false, undecided: true })
  expect(undecided).toContain(WAITS_ON_HIS_DECISION)
  expect(undecided).not.toContain('closes in a few minutes')
  const over = drawn({ tasks: [], replies: false, letter: false })
  expect(over).toContain('closes in a few minutes')
  expect(over).not.toContain(WAITS_ON_HIS_DECISION)
})
