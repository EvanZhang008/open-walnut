/**
 * The app's opener of a found thread (web/src/components/org/ThreadLinkOpener.tsx) opens the task
 * unless that task's Threads pane is ON SCREEN; a pane mounted in a hidden column is not.
 *
 * 2026-12-15, a walk on the deployed build: Enter on a link to another task's thread opened nothing
 * in 1 of 4 rounds. A pane of that task was mounted in a hidden column; the opener took it for one
 * on screen, brought the card into view where nobody could see it, and never opened the task. The
 * helper's own test is tests/web/threads-pane-shown.test.ts; this one holds the opener to it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const calls = vi.hoisted(() => [] as Array<[string, string | undefined, string | undefined]>)
vi.mock('../../web/src/components/org/open-thread', () => ({
  useOpenThread: () => (node: string, thread?: string, here?: string) => { calls.push([node, thread, here]) },
}))
vi.mock('../../web/src/components/org/ThreadLinksSwitch', () => ({ ThreadLinksSwitch: () => null }))
vi.mock('@/utils/open-anywhere', () => ({ raiseAppWindow: () => {} }))
vi.mock('@/utils/thread-link-open', () => ({ OPEN_THREAD_EVENT: 'walnut:open-thread-link', OPEN_THREAD_CHANNEL: 'walnut-open-thread' }))

const g = globalThis as unknown as Record<string, unknown>
const GLOBALS = ['window', 'document', 'CustomEvent', 'Event', 'Node', 'Element', 'HTMLElement', 'navigator', 'CSS', 'BroadcastChannel', 'IS_REACT_ACT_ENVIRONMENT']
const saved: Record<string, unknown> = {}
const { window, document } = parseHTML('<!doctype html><html><body></body></html>')
for (const k of GLOBALS) saved[k] = g[k]
const w = window as unknown as Record<string, unknown>
Object.assign(g, {
  window, document, CustomEvent: w.CustomEvent, Event: w.Event, Node: w.Node, Element: w.Element, HTMLElement: w.HTMLElement,
  navigator: w.navigator ?? { userAgent: 'node' }, CSS: { escape: (v: string) => v }, BroadcastChannel: undefined, IS_REACT_ACT_ENVIRONMENT: true,
})
const doc = document as unknown as Document
const { ThreadLinkOpener } = await import('../../web/src/components/org/ThreadLinkOpener')

const THREAD = 'th-00c4f44e3149'
const NODE = 'task-compost'

function pane(visible: boolean): Element {
  const el = doc.createElement('div')
  el.setAttribute('data-testid', 'session-threads-pane')
  el.setAttribute('data-threads-node', NODE)
  Object.assign(el, { checkVisibility: () => visible })
  doc.body.appendChild(el)
  return el
}

const ask = () => (window as unknown as Window).dispatchEvent(new (w.CustomEvent as typeof CustomEvent)('walnut:open-thread-link', { detail: { threadId: THREAD, node: NODE } }))

let root: ReturnType<typeof createRoot>
beforeAll(async () => {
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root.render(createElement(ThreadLinkOpener)) })
})

afterAll(async () => {
  await act(async () => { root.unmount() })
  for (const k of GLOBALS) g[k] = saved[k]
})

describe('a found thread whose task has a Threads pane mounted', () => {
  it('a hidden pane is not on screen: the task opens', async () => {
    const hidden = pane(false)
    calls.length = 0
    await act(async () => { ask() })
    expect(calls).toEqual([[NODE, THREAD, undefined]])
    hidden.remove()
  })

  it('a pane in Home while another page shows (moved out of the window, its style visible): the task opens', async () => {
    const away = doc.createElement('div')
    away.className = 'main-page-wrapper main-page-wrapper-hidden'
    doc.body.appendChild(away)
    away.appendChild(pane(true))
    calls.length = 0
    await act(async () => { ask() })
    expect(calls).toEqual([[NODE, THREAD, undefined]])
    away.remove()
  })

  it('a pane on screen brings the card into view there and opens nothing else', async () => {
    const shown = pane(true)
    calls.length = 0
    await act(async () => { ask() })
    expect(calls).toEqual([[NODE, THREAD, NODE]])
    shown.remove()
  })
})
