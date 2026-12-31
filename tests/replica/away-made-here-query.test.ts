/**
 * Whether a task made on this host while the primary is away is in a list (replica/away-reads.ts
 * createdMatches): judged by the route's own parser and filters, so whoever asks for it a second later, by a
 * tag or a word, finds it, and a query this file cannot judge leaves it out.
 */
import { describe, expect, it } from 'vitest'
import type { Request } from 'express'
import { createdMatches } from '../../src/replica/away-reads.js'

const MADE = {
  id: 'made-here-1', title: 'Water bed 1', description: 'Bed 1 is dry', project: 'Garden beds', phase: 'TODO', status: 'todo', priority: 'none',
  tags: ['source:garden', 'garden:bed-1', 'dry'], pinned: false, created_at: '2026-12-31T12:00:00.000Z', updated_at: '2026-12-31T12:00:00.000Z',
}
const asked = (query: Record<string, string>) => createdMatches({ query } as unknown as Request, MADE)

describe('a task made here in a list asked for by a query', () => {
  it.each([
    [{}, true], [{ tags_any: 'garden:bed-1', fields: 'full', limit: '5' }, true], [{ tags_any: 'garden:bed-2,garden:bed-1' }, true],
    [{ tags_any: 'dry' }, true], [{ tags_any: 'garden:bed-2' }, false], [{ project: 'Garden beds' }, true], [{ project: 'Inbox' }, false],
    [{ ids: 'made-here-1' }, true], [{ ids: 'other' }, false], [{ pinned: 'true' }, false], [{ phase: 'TODO' }, true], [{ phase: 'COMPLETE' }, false],
    [{ include_completed: 'true', completedWithinDays: '3' }, true],
    // A query the route has not, or one it refuses: not known here.
    [{ made_up: 'x' }, false], [{ limit: 'many' }, false],
  ] as Array<[Record<string, string>, boolean]>)('%j: %s', (query, inList) => { expect(asked(query)).toBe(inList) })
})
