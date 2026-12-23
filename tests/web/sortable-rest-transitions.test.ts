/**
 * What a sortable list drags shows its own feedback in its first frame: no stylesheet rule gives
 * such an element a transition.
 *
 * Until 2026-12-19 dnd-kit's inline `transition: transform 0ms linear` stood on these elements at
 * rest (a list handed it a new array of the same ids: components/common/SameOrderSortableContext.tsx)
 * and overrode whatever the sheet said. A row's `transition: background 0.15s`, a card's
 * `background 0.12s` and a located phone row's `background 0.2s` so never ran while it stood: a
 * press, a hover and the mark showed at once. With the inline style gone the sheet's transitions
 * would run, and each of those would fade in. They are taken out of the sheet, and this keeps them
 * out: the elements are listed by the file of their `useSortable`, a new hook has to be listed, and
 * a rule whose subject names one of their classes may not declare a transition.
 *
 * During a drag nothing changes: dnd-kit's inline transition is then the only one on the element,
 * as it was (an inline style wins over any rule here).
 *
 * In a browser, on the real elements: tests/e2e/browser/list-feedback-instant.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { scanCss, walk } from './css-scan'
import { subjectOf } from '../../web/css-subject-keys'

const ROOT = path.resolve(import.meta.dirname, '../..')

/**
 * The element each `useSortable` of web/src puts its node ref on, by the file of the hook, in the
 * file's order: the classes that element is drawn with (its own; a state class beside them is
 * found through these, a rule naming one of them).
 */
const SORTABLE: Record<string, string[][]> = {
  'web/src/components/tasks/TodoPanel.tsx': [
    ['todo-panel-item'], // SortableTaskItem: a row of the main list
    [], // SortableGroupItem: a project's group, a div with no class
    ['todo-pinned-card'], // SortableRecentCard: a card of Recent
  ],
  'web/src/components/tasks/FocusSatelliteCards.tsx': [
    ['task-group-chip'], // a folder's chip in a tier
    ['todo-focus-card', 'todo-pinned-card'], // SortableTierCard: a tier's card
  ],
  'web/src/components/tasks/TierProjectLabel.tsx': [['tier-project-label']],
  'web/src/components/tasks/TierSeparatorRow.tsx': [['tier-separator', 'tier-separator-sortable']],
  'web/src/components/tasks/StatusSections.tsx': [['todo-pinned-card', 'status-section-card']], // a card of Watching
  'web/src/components/tasks/TasksPageRail.tsx': [['tp-rail-item', 'wn-nav-item']],
  'web/src/components/org/OrgThreadsWatching.tsx': [['org-thread']], // a watched thread's card
}

/**
 * The transitions such an element still has, each a mark that fades in when its class comes with a
 * draw of the card (a prop). They ran before as well: a draw of a card whose list had the same ids
 * took dnd-kit's inline style off in the same commit that put the class on.
 */
const WITH_A_DRAW = [
  // A card under a reply in the chat, in no sortable list.
  'web/src/styles/chat-thread-refs.css: .chat-thread-ref[data-focused="true"] > * > .org-thread-list > .org-thread { transition: box-shadow 0.3s ease }',
  'web/src/styles/org-threads.css: .org-thread.is-focused { transition: box-shadow 0.3s ease }',
  'web/src/styles/status-sections.css: .status-section-card.is-limit-flash { transition: box-shadow 0.3s }',
]

const sources = walk(path.join(ROOT, 'web/src'), ['.ts', '.tsx']).map((f) => ({ file: path.relative(ROOT, f), text: fs.readFileSync(f, 'utf8') }))
const decls = walk(path.join(ROOT, 'web/src'), ['.css']).flatMap((f) => scanCss(path.relative(ROOT, f), fs.readFileSync(f, 'utf8')))

/** The classes a selector's subject (its last compound) names, its `:not()` and `:has()` left out; none for a pseudo-element. */
function subjectClasses(selector: string): string[] {
  const subject = subjectOf(selector)
  if (subject.includes('::')) return []
  let bare = subject
  for (let was = ''; was !== bare;) { was = bare; bare = bare.replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, '') }
  return [...bare.matchAll(/\.((?:\\.|[\w-])+)/g)].map((m) => m[1]!)
}

const classes = new Set(Object.values(SORTABLE).flat(2))

describe('an element a sortable list drags', () => {
  it('reads a selector\'s subject: its last compound, not an ancestor, a negation, a descendant or a pseudo-element', () => {
    expect(subjectClasses('.a .b.c:hover')).toEqual(['b', 'c'])
    expect(subjectClasses('.a > :is(.b, .c)')).toEqual(['b', 'c'])
    expect(subjectClasses('.a:not(.b):has(.c > .d)')).toEqual(['a'])
    expect(subjectClasses('.a .b::after')).toEqual([])
    expect(subjectClasses('.a-b')).toEqual(['a-b'])
  })

  it('is listed here: every useSortable of web/src', () => {
    const hooks = Object.fromEntries(sources.map(({ file, text }) => [file, [...text.matchAll(/\buseSortable\(/g)].length] as const).filter(([, n]) => n > 0))
    const listed = Object.fromEntries(Object.entries(SORTABLE).map(([file, els]) => [file, els.length]))
    expect(hooks, 'a new useSortable: list the classes of the element its node ref is on (SORTABLE), so no rule gives it a transition').toEqual(listed)
  })

  it('is listed by classes the components write', () => {
    const written = (c: string) => sources.some(({ text }) => new RegExp(`(?<![\\w-])${c}(?![\\w-])`).test(text))
    expect([...classes].filter((c) => !written(c)), 'a class no component writes: renamed, or misspelt here').toEqual([])
  })

  it('has no transition in any stylesheet, but a mark that comes with a draw of its card', () => {
    const found = decls
      .filter((d) => /^transition(-|$)/.test(d.prop) && d.value !== 'none')
      .flatMap((d) => d.selectors.filter((s) => subjectClasses(s).some((c) => classes.has(c))).map((s) => `${d.file}: ${s} { ${d.prop}: ${d.value} }`))
      .sort()
    expect(found, 'nothing overrides a stylesheet transition on a sortable element at rest (dnd-kit\'s inline style stood there until 2026-12-19): '
      + 'one written on it fades its press, hover or mark in. Put the transition on a child, or leave it out').toEqual(WITH_A_DRAW)
  })
})
