/**
 * The empty line of a Threads pane marks the pane, its column and the split (threads-empty-mark.ts), which narrow by the
 * mark (session-threads.css): only while no card stands in the pane, and never past its own life. Made-up data.
 */
import { afterEach, beforeAll, expect, it } from 'vitest'
import { installPanelDom } from './helpers/panel-dom'

let React: typeof import('react'), root: { render(n: unknown): void; unmount(): void } | null = null
let changed: Array<() => void> = []
beforeAll(async () => {
  installPanelDom()
  globalThis.MutationObserver = class { constructor(private fn: () => void) {} observe() { changed.push(this.fn) } disconnect() { changed = changed.filter((f) => f !== this.fn) } takeRecords() { return [] } } as never
  React = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
})
afterEach(() => { React.act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

async function line(inside: string): Promise<{ marked: () => string[]; pane: Element }> {
  document.body.innerHTML = inside
  const { ThreadsEmpty } = await import('../../web/src/components/org/OrgThreadsByState')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  root = createRoot(document.getElementById('list') as never) as never
  React.act(() => root!.render(React.createElement(ThreadsEmpty)))
  return { pane: document.querySelector('.session-threads-pane')!, marked: () => [...document.querySelectorAll('[data-threads-empty]')].map((e) => e.className) }
}
const BESIDE = '<div class="session-panel-split"><div class="session-panel-diff-col"><div class="session-threads-pane"><div id="list"></div></div></div><div class="session-panel-diff-col session-panel-code-col"></div></div>'

it('marks the pane, its own column and the split, and takes the marks off as it goes', async () => {
  const { marked } = await line(BESIDE)
  expect(marked()).toEqual(['session-panel-split', 'session-panel-diff-col', 'session-threads-pane'])
  React.act(() => root!.render(null))
  expect(marked()).toEqual([])
  expect(changed, 'a pane with cards is not watched').toEqual([])
})

it('marks nothing while a card stands in the pane, one still leaving too', async () => {
  const { marked, pane } = await line(BESIDE.replace('<div id="list">', '<div class="org-thread"></div><div id="list">'))
  expect(marked()).toEqual([])
  pane.querySelector('.org-thread')!.remove(); changed.forEach((f) => f())
  expect(marked()).toHaveLength(3)
  pane.appendChild(Object.assign(document.createElement('div'), { className: 'org-thread' })); changed.forEach((f) => f())
  expect(marked()).toEqual([])
})

it('marks the pane alone where it stands beside no chat', async () => {
  const { marked } = await line('<div class="sheet"><div class="session-threads-pane"><div id="list"></div></div></div>')
  expect(marked()).toEqual(['session-threads-pane'])
})
