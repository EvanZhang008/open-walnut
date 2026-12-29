/**
 * The empty line of a Threads pane marks the pane, its column and the split (threads-empty-mark.ts), which narrow by the
 * mark (session-threads.css): only while no card stands in the pane, never past the line's own life, and never in the
 * middle of a commit whose close motion is about to put the leaving card back (review r1: laid out narrow for that moment,
 * the chat beside it lost his place). Made-up data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { installPanelDom } from './helpers/panel-dom'

let root: { render(n: unknown): void; unmount(): void } | null = null
let changed: Array<() => void> = []
/** What was marked each time the list went on to read where its cards stand (useThreadsHold's place). */
let read: string[][] = []
const marked = () => [...document.querySelectorAll('[data-threads-empty]')].map((e) => e.className)
const ALL = ['session-panel-split', 'session-panel-diff-col', 'session-threads-pane']
const BESIDE = '<div class="session-panel-split"><div class="session-panel-diff-col"><div class="session-threads-pane"><div id="list"></div></div></div><div class="session-panel-diff-col session-panel-code-col"></div></div>'

installPanelDom()
globalThis.MutationObserver = class { constructor(private fn: () => void) {} observe() { changed.push(this.fn) } disconnect() { changed = changed.filter((f) => f !== this.fn) } takeRecords() { return [] } } as never
// Once there is a document, and before any case's clock.
const React = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { ThreadsEmpty } = await import('../../web/src/components/org/OrgThreadsByState')
const { useThreadsEmptyMark } = await import('../../web/src/components/org/threads-empty-mark')
beforeEach(() => { read = [] })
afterEach(() => { React.act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

/** A list as OrgThreads draws it: a card or the empty line, `back` run where the close motion puts a leaving card back. */
async function list(page: string, strict = false): Promise<(state: { card?: boolean; line?: boolean; back?: () => void }) => void> {
  document.body.innerHTML = page
  function List({ card, line, back }: { card?: boolean; line?: boolean; back?: () => void }) {
    React.useLayoutEffect(() => { back?.() })
    const ref = useThreadsEmptyMark()
    React.useLayoutEffect(() => { read.push(marked()) })
    return React.createElement(React.Fragment, null, card ? React.createElement('div', { className: 'org-thread', key: 'card' }) : null, line ? React.createElement(ThreadsEmpty, { line: ref, key: 'line' }) : null)
  }
  root = createRoot(document.getElementById('list') as never) as never
  return (state) => React.act(() => root!.render(strict ? React.createElement(React.StrictMode, null, React.createElement(List, state)) : React.createElement(List, state)))
}
const card = () => Object.assign(document.createElement('div'), { className: 'org-thread' })

it('marks the pane, its own column and the split, and takes the marks off as the line goes', async () => {
  const draw = await list(BESIDE)
  draw({ line: true })
  expect(marked()).toEqual(ALL)
  draw({ card: true })
  expect(read.at(-1), 'the first card is read in the whole pane').toEqual([])
  expect(changed, 'no line, no watcher').toEqual([])
})

it('a card the close motion puts back in the same commit is seen before anything is read', async () => {
  const draw = await list(BESIDE)
  draw({ card: true })
  const leaving = card()
  draw({ line: true, back: () => { document.getElementById('list')!.appendChild(leaving) } })
  expect(read.at(-1), 'no mark while the card fades').toEqual([])
  // The motion takes it out at the end of its fade: no commit, the watcher says it.
  leaving.remove(); changed.forEach((f) => f())
  expect(marked()).toEqual(ALL)
})

it('a card that comes in while the line stays takes the mark off in that commit', async () => {
  const draw = await list(BESIDE)
  draw({ line: true })
  draw({ line: true, card: true })
  expect(read.at(-1)).toEqual([])
})

it('marks the pane alone where it stands beside no chat, and leaves nothing as the list goes', async () => {
  const draw = await list('<div class="sheet"><div class="session-threads-pane"><div id="list"></div></div></div>')
  draw({ line: true })
  expect(marked()).toEqual(['session-threads-pane'])
  React.act(() => root!.unmount()); root = null
  expect(marked()).toEqual([])
  expect(changed).toEqual([])
})

// A development build (StrictMode) lets a new line's ref go and gives it again, with no draw of the list after it
// (review of the series, 2026-12-29: 280 px at the commit, 720 px a frame later on a dev server).
it('a line whose ref is taken away and given again in the same commit keeps its mark', async () => {
  const draw = await list(BESIDE, true)
  draw({ card: true })
  draw({ line: true })
  await Promise.resolve()
  expect(marked()).toEqual(ALL)
  draw({ card: true })
  await Promise.resolve()
  expect(marked()).toEqual([])
  expect(changed, 'no line, no watcher').toEqual([])
})

it('a page that cannot watch still marks and unmarks at each draw of the list', async () => {
  const watcher = globalThis.MutationObserver
  delete (globalThis as { MutationObserver?: unknown }).MutationObserver
  try {
    const draw = await list(BESIDE)
    draw({ line: true })
    expect(marked()).toEqual(ALL)
    draw({ card: true })
    expect(marked()).toEqual([])
  } finally { globalThis.MutationObserver = watcher }
})

it('the list looks after its close motion and before its hold', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/OrgThreads.tsx'), 'utf8')
  const at = ['  useLeaveMotion(', '= useThreadsEmptyMark(', '= useThreadsHold('].map((s) => source.indexOf(s))
  expect(at.every((i) => i > 0)).toBe(true)
  expect(at).toEqual([...at].sort((a, b) => a - b))
})
