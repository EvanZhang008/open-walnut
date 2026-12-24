/**
 * A relative in the Threads list's Tree (web/src/components/org/thread-cards-tree-model.ts relativeIn).
 *
 * The Tree keeps a family (a parent and its sub-threads) together, in the group of its first member,
 * so a group also draws members the List draws in another group. A group's head counted only its own
 * cards while the rows under it held the relatives too: the head of Needs you read 26 over 42 rows,
 * and the two numbers did not agree. So:
 *   - one rule says which row is a relative where it is drawn: the list the List draws it in is not
 *     the list the Tree draws it in (never a second grouping: the List's lists are given to it);
 *   - a head counts its own cards, the List's number, and says the relatives after it
 *     ("26 + 16 related"); own + related is the rows drawn; with no relative the head is as before;
 *   - a relative's row is drawn as every other row (it says its own state): the Tree marks no row.
 * Made-up threads only.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { createElement } from '../../web/node_modules/react/index.js'
import { renderToStaticMarkup } from '../../web/node_modules/react-dom/server.node.js'
import { countedIn, inFamilies, parentsHere, relativeIn } from '../../web/src/components/org/thread-cards-tree-model'
import { GroupCount, relatedWords } from '../../web/src/components/org/ThreadGroupHead'
import type { OrgThread } from '../../web/src/api/org-threads'
import { THREAD_GROUPS, groupThreads, type ThreadGroup } from '../../src/core/org/thread-groups'

const at = (min: number) => new Date(Date.UTC(2026, 0, 1, 0, min)).toISOString()
const NOW = Date.parse(at(600))
function thread(id: string, title: string, min: number, extra: Record<string, unknown> = {}): OrgThread {
  return {
    id, title, state: 'answered', createdAt: at(min), updatedAt: at(min + 1),
    messages: [{ id: `m-${id}`, at: at(min), text: `${title}?`, via: 'chat' }],
    ...extra,
  } as unknown as OrgThread
}
const under = (id: string, name?: string) => ({ branchOf: { id, ...(name ? { name } : {}), by: 'node', at: at(0), via: 'said' } })
const closed = (min: number) => ({ closed: { how: 'acked', at: at(min), by: 'human' } })

/** The List's groups of `all`, as the list makes them (thread-groups.ts groupThreads). */
const listOf = (all: readonly OrgThread[]) => groupThreads(all as never, NOW) as unknown as Record<ThreadGroup, OrgThread[]>
const treeOf = (all: readonly OrgThread[]) => inFamilies(listOf(all), THREAD_GROUPS, parentsHere(all, true))
const groupOf = (lists: Record<ThreadGroup, OrgThread[]>, id: string) => THREAD_GROUPS.find((g) => lists[g].some((t) => t.id === id))!
const idsOf = (set: ReadonlySet<OrgThread>) => [...set].map((t) => t.id).sort()

type Make = (id: string, title: string, min: number, extra?: Record<string, unknown>) => OrgThread
/** A thread the List draws in each group the made-up states reach: read from the List's own grouping, never assumed. */
const MAKE = new Map<ThreadGroup, Make>()
for (const state of ['needs', 'answered', 'working', 'pending', 'new'] as const) for (const shut of [false, true]) {
  const make: Make = (id, title, min, extra) => thread(id, title, min, { state, ...(shut ? closed(min + 2) : {}), ...extra })
  const g = groupOf(listOf([make('th-aaaaaa000009', 'Alone', 5)]), 'th-aaaaaa000009')
  if (!MAKE.has(g)) MAKE.set(g, make)
}
const MADE = [...MAKE.keys()]
const PAIRS = MADE.flatMap((p) => MADE.map((c) => [p, c] as const))

describe('which row is a relative where the Tree draws it', () => {
  it('the made-up threads reach the group that needs him, one at work and others', () => {
    expect(MADE).toEqual(expect.arrayContaining(['needs', 'working']))
    expect(MADE.length).toBeGreaterThanOrEqual(4)
  })

  it('the rule: the list the List draws it in is not the list it is drawn in', () => {
    expect(relativeIn('needs', 'needs')).toBe(false)
    expect(relativeIn('working', 'needs')).toBe(true)
    expect(relativeIn('open', 'closed')).toBe(true)
  })

  it('a family across two groups: the parent needs him, its sub-thread is at work and stands with it as a relative', () => {
    const parent = MAKE.get('needs')!('th-aaaaaa000001', 'Plan the fair', 10)
    const sub = MAKE.get('working')!('th-aaaaaa000002', 'Pick the hall', 20, under(parent.id))
    const alone = MAKE.get('working')!('th-aaaaaa000003', 'Water the plants', 30)
    const tree = treeOf([parent, sub, alone])
    expect(tree.lists.needs.map((t) => t.id)).toEqual([parent.id, sub.id])
    expect(tree.lists.working.map((t) => t.id)).toEqual([alone.id])
    expect(idsOf(tree.relative)).toEqual([sub.id])
    expect(countedIn(tree.lists.needs, tree.relative)).toEqual({ own: [parent], related: 1 })
    // A group with no relative is counted as it is: the very list.
    expect(countedIn(tree.lists.working, tree.relative).own).toBe(tree.lists.working)
    expect(countedIn(tree.lists.working, tree.relative).related).toBe(0)
  })

  it('a family whose head is the relative: the sub-thread needs him, its parent at work leads it there', () => {
    const parent = MAKE.get('working')!('th-aaaaaa000001', 'Plan the fair', 10)
    const sub = MAKE.get('needs')!('th-aaaaaa000002', 'Pick the hall', 20, under(parent.id))
    const tree = treeOf([parent, sub])
    // The parent leads its family, in the group of the sub-thread that needs him.
    expect(tree.lists.needs.map((t) => t.id)).toEqual([parent.id, sub.id])
    expect(idsOf(tree.relative)).toEqual([parent.id])
    // The sub-thread is indented and is no relative: it is the one of this group.
    expect(tree.child.has(sub)).toBe(true)
    expect(tree.relative.has(sub)).toBe(false)
    expect(countedIn(tree.lists.needs, tree.relative)).toEqual({ own: [sub], related: 1 })
  })

  it('no relative: threads alone, and a family whose members the List draws in one group', () => {
    const parent = MAKE.get('needs')!('th-aaaaaa000001', 'Plan the fair', 10)
    const sub = MAKE.get('needs')!('th-aaaaaa000002', 'Pick the hall', 20, under(parent.id))
    const alone = MAKE.get('working')!('th-aaaaaa000003', 'Water the plants', 30)
    const tree = treeOf([parent, sub, alone])
    expect(tree.relative.size).toBe(0)
    for (const g of THREAD_GROUPS) expect(countedIn(tree.lists[g], tree.relative)).toEqual({ own: tree.lists[g], related: 0 })
    // The List and the Time views hand no relatives: every list is counted as it is.
    expect(countedIn(tree.lists.needs, null).own).toBe(tree.lists.needs)
    expect(countedIn(tree.lists.needs, undefined)).toEqual({ own: tree.lists.needs, related: 0 })
  })

  it('a named parent (a name, no row of its own): its sub-threads stand where the first of them stands, the others as relatives', () => {
    const NAME = 'tp-aaaaaa0000aa'
    const first = MAKE.get('needs')!('th-aaaaaa000001', 'Book the van', 10, under(NAME, 'Office move'))
    const second = MAKE.get('working')!('th-aaaaaa000002', 'Measure the desks', 20, under(NAME, 'Office move'))
    const tree = treeOf([first, second])
    expect(tree.lists.needs.map((t) => t.id)).toEqual([first.id, second.id])
    expect(tree.named.get(first)).toBe('Office move')
    expect(idsOf(tree.relative)).toEqual([second.id])
    expect(countedIn(tree.lists.needs, tree.relative)).toEqual({ own: [first], related: 1 })
  })

  it.each(PAIRS)('a parent in %s with a sub-thread in %s: each head\'s own cards and relatives are the rows drawn, the own ones the List\'s', (p, c) => {
    const parent = MAKE.get(p)!('th-aaaaaa000001', 'Plan the fair', 10)
    const sub = MAKE.get(c)!('th-aaaaaa000002', 'Pick the hall', 20, under(parent.id))
    const other = MAKE.get(c)!('th-aaaaaa000003', 'Water the plants', 30)
    const also = MAKE.get(p)!('th-aaaaaa000004', 'Mend the gate', 40)
    const all = [parent, sub, other, also]
    const list = listOf(all)
    const tree = treeOf(all)
    let rows = 0
    for (const g of THREAD_GROUPS) {
      const { own, related } = countedIn(tree.lists[g], tree.relative)
      expect(own.length + related, `${g}: own and related are the rows drawn`).toBe(tree.lists[g].length)
      // Its own cards are cards the List draws in this group.
      for (const t of own) expect(list[g].includes(t), `${g}: ${t.id} is the List's card of this group`).toBe(true)
      // A relative is drawn in a group the List does not draw it in, and it is in a family.
      for (const t of tree.lists[g]) expect(tree.relative.has(t), `${t.id} in ${g}`).toBe(groupOf(list, t.id) !== g)
      rows += tree.lists[g].length
    }
    expect(rows, 'every thread has one row').toBe(all.length)
    for (const t of tree.relative) expect([parent.id, sub.id], 'only a member of a family is a relative').toContain(t.id)
    expect(tree.relative.size, 'one relative when the List draws the two apart, none when together').toBe(p === c ? 0 : 1)
    // The group that needs him comes first, so a family with a member there stands there: its head's own cards are the List's whole group.
    expect(idsOf(new Set(countedIn(tree.lists.needs, tree.relative).own))).toEqual(idsOf(new Set(list.needs)))
  })
})

describe('the head of a group', () => {
  const count = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(GroupCount as never, props))
  const cards = Array.from({ length: 26 }, (_, i) => ({ id: `th-bbbbbb${String(i).padStart(6, '0')}` }))

  it('says the relatives after its count, in words: "26 + 16 related"', () => {
    expect(relatedWords(16)).toBe('+ 16 related')
    const html = count({ count: 26, cards, related: 16 })
    expect(html).toMatch(/^<span class="org-thread-group-count" data-testid="org-thread-group-count">26<\/span><span class="org-thread-group-related" data-testid="org-thread-group-related" title="[^"]+">\+ 16 related<\/span>$/)
    // The count of what needs him is the first number there too.
    expect(count({ count: 30, cards, needs: 26, related: 16 })).toContain('>26</span><span class="org-thread-group-related"')
  })

  it('with no relative it is exactly the head as before: the count alone', () => {
    const before = '<span class="org-thread-group-count" data-testid="org-thread-group-count">26</span>'
    expect(count({ count: 26, cards })).toBe(before)
    expect(count({ count: 26, cards, related: 0 })).toBe(before)
  })
})

describe('one rule, read by the head; the rows are as they were', () => {
  const root = process.cwd()
  const codeOf = (rel: string) => readFileSync(join(root, rel), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const ORG = 'web/src/components/org'

  it('the rule is asked once, where the families are placed, and the head reads what it marked', () => {
    const model = codeOf(`${ORG}/thread-cards-tree-model.ts`)
    expect(model.split('relativeIn(').length - 1, 'one call of relativeIn').toBe(1)
    expect(model).toMatch(/if \(relativeIn\(ownList\.get\(m\) \?\? k, k\)\) relative\.add\(m\);/)
    // The list hands the marked rows to its groups, which count them apart.
    expect(codeOf(`${ORG}/OrgThreads.tsx`)).toMatch(/<OrgThreadsByState [^\n]*\brelatives=\{drawn\.families\?\.relative\}/)
    expect(codeOf(`${ORG}/OrgThreadsByState.tsx`)).toMatch(/const \{ own, related \} = countedIn\(list, relatives\);/)
    // No other file decides it.
    for (const f of ['OrgThreadsByState.tsx', 'OrgThreads.tsx', 'ThreadGroupHead.tsx', 'thread-tree-row.ts', 'thread-cards-tree.tsx', 'thread-fold.tsx']) expect(codeOf(`${ORG}/${f}`).includes('relativeIn('), f).toBe(false)
  })

  it('a relative\'s row is drawn as every other row: no mark on it and no look of its own (grey says he pressed it, and he did not)', () => {
    // The row's look says nothing of relatives, the row carries no mark, and no sheet styles one.
    expect(codeOf(`${ORG}/thread-tree-row.ts`)).not.toMatch(/\brelative\??:/)
    expect(codeOf(`${ORG}/thread-fold.tsx`)).not.toMatch(/data-relative/)
    for (const sheet of ['org-requests.css', 'org-threads.css']) expect(readFileSync(join(root, 'web/src/styles', sheet), 'utf8'), sheet).not.toMatch(/data-relative/)
  })

  it('the second number is plain words in the muted colour: no fill, no edge, no dot', () => {
    const head = readFileSync(join(root, 'web/src/styles/org-threads.css'), 'utf8').split('\n').find((l) => l.startsWith('.org-thread-group-related {'))!
    expect(head).toMatch(/color: var\(--fg-muted\)/)
    expect(head).not.toMatch(/background|border|--error|--accent/)
  })
})
