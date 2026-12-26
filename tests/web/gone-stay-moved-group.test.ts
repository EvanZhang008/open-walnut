/**
 * The greyed line of a card another's write moved names the group its list draws it in
 * (web/src/components/org/gone-stay.ts movedGroup, goneWords): read with the list's working tasks and the node
 * that may back its own threads. A thread with tasks that says working is in Waiting while neither a task of it
 * nor its node works (src/core/org/thread-groups.ts), and the line read without them said "Moved to WIP"
 * over a card that the list then drew in Waiting. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { groupThreads, setWorkingByTaskRead } from '../../src/core/org/thread-groups'
import { goneShort, goneWords, movedGroup } from '../../web/src/components/org/gone-stay'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'plot-1'
const TASK = 'seeds-1'
const W = { name: 'Garden plot', node: NODE }
/** The card as he read it: an answer for him, of a thread the node handed to a task. */
const BEANS = {
  id: 'th-beans0000001', title: 'bean poles', state: 'answered', tasks: [TASK], createdAt: iso(-30), updatedAt: iso(-5),
  messages: [{ id: 'tm-beans0000001', at: iso(-10), text: 'How are the bean poles?', via: 'chat', answer: { text: 'The bean poles are up.', at: iso(-5) } }],
} as unknown as OrgThread
/** The node took it back: it says working now. */
const WORKS = { ...BEANS, state: 'working', by: `task:${NODE}`, updatedAt: iso(1) } as OrgThread
const at = T0 + 90_000

beforeEach(() => setWorkingByTaskRead(() => true))
afterEach(() => setWorkingByTaskRead(() => false))

/** The group the list draws the card in, with the same lookup and node. */
const listGroup = (working: ReadonlySet<string>, node: string | undefined) =>
  (Object.entries(groupThreads([WORKS], at, working, node)).find(([, rows]) => rows.length)?.[0])

describe('the moved line names the group the list draws the card in', () => {
  it.each([
    ['no task of it and not its node works: Waiting, not Working', new Set<string>(), NODE, 'waiting', 'Moved to Snoozed by Garden plot'],
    ['its node works: Working', new Set([NODE]), NODE, 'working', 'Moved to WIP by Garden plot'],
    ['a task of it works: Working', new Set([TASK]), NODE, 'working', 'Moved to WIP by Garden plot'],
    ['an org lead never backs its own thread: Waiting while only the lead works', new Set([NODE]), undefined, 'waiting', 'Moved to Snoozed by Garden plot'],
  ] as const)('%s', (_name, working, node, group, words) => {
    expect(listGroup(working, node), 'the list').toBe(group)
    expect(movedGroup(WORKS, at, { working, node })).toBe(group)
    expect(goneWords(WORKS, W, at, BEANS, { working, node })).toBe(words)
    expect(goneShort(WORKS, at, BEANS, { working, node })).toBe('Moved')
  })

  it('a question the agent took back says why, before where the card went; one it took back before says nothing more', () => {
    const asks = (voidWhy?: string) => ({ ...BEANS, opener: { id: 'tm-0', at: iso(0), text: 'Beans?', replies: [{ name: 'A1', at: iso(0), filedAt: iso(0), from: 'ask', kind: voidWhy ? 'answer' : 'ask', text: 'Beans?', ...(voidWhy ? { voidWhy } : {}) }] } }) as unknown as OrgThread
    const by = { working: new Set([NODE]), node: NODE }
    const now = { ...WORKS, opener: asks('The seeds were sold').opener } as OrgThread
    expect(goneWords(now, W, at, asks(), by)).toBe('No longer asked: The seeds were sold. Moved to WIP by Garden plot')
    expect(goneWords(now, W, at, now === asks() ? now : asks('The seeds were sold'), by)).toBe('Moved to WIP by Garden plot')
  })

  it('a card closed or snoozed names no group here: its own words say where it went', () => {
    const by = { working: new Set([NODE]), node: NODE }
    expect(movedGroup({ ...WORKS, closed: { how: 'acked', at: iso(1), by: `task:${NODE}` } } as OrgThread, at, by)).toBeNull()
    expect(movedGroup({ ...WORKS, snoozed: { at: iso(1), until: iso(600), by: `task:${NODE}` } } as OrgThread, at, by)).toBeNull()
  })
})
