/**
 * The Undo line of a card (web/src/components/org/ThreadUndoLine.tsx) when it holds two changes: the one
 * he took back is said, and the other's Undo is on the same line at once, never the first one again while
 * the list is still being read. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/hooks/useEntityLabels', () => ({ useTaskLabel: () => undefined }))

const { window } = parseHTML('<!doctype html><html><body></body></html>')
Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { ThreadUndoLine } = await import('../../web/src/components/org/ThreadUndoLine')

const take = (thread: string, title: string, min: number) => ({ kind: 'take' as const, at: `2026-12-20T08:${min}:00.000Z`, by: 'agent', thread, title })
const FENCE = take('th-0000000a0001', 'Fence', 20), SEEDS = take('th-0000000a0002', 'Seeds', 10)
const card = (undoable: unknown[]) => ({ id: 'th-0000000a0009', title: 'Soil', state: 'working', messages: [], undoable })

let host: HTMLElement
let root: { render: (x: unknown) => void; unmount: () => void }
beforeEach(() => { host = window.document.createElement('div') as unknown as HTMLElement; window.document.body.appendChild(host as never); root = createRoot(host as never) as never })
afterEach(async () => { await act(async () => root.unmount()) })

describe('a card two messages were moved to', () => {
  it('after one Undo the other is there at once, with its own Undo', async () => {
    const takeBack = vi.fn(async () => true)
    const state = { takeBack } as never
    const draw = (undoable: unknown[]) => act(async () => root.render(createElement(ThreadUndoLine, { t: card(undoable), state } as never)))
    const words = () => host.textContent!.replace(/\s+/g, ' ').trim()
    const press = () => act(async () => { host.querySelector('button')!.dispatchEvent(new window.Event('click', { bubbles: true }) as never) })
    await draw([FENCE, SEEDS])
    expect(words()).toBe('1 message moved here from \u201cFence\u201d by Walnut \u00b7 Undo')
    await press()
    // The list as it was, its read not in yet.
    expect(words()).toBe('That message is back in \u201cFence\u201d \u00b7 1 message moved here from \u201cSeeds\u201d by Walnut \u00b7 Undo')
    await draw([SEEDS])
    expect(words()).toBe('That message is back in \u201cFence\u201d \u00b7 1 message moved here from \u201cSeeds\u201d by Walnut \u00b7 Undo')
    await press()
    expect(takeBack.mock.calls.map((c) => (c as unknown as [string, { thread: string }])[1].thread)).toEqual([FENCE.thread, SEEDS.thread])
    await draw([])
    expect(words()).toBe('That message is back in \u201cSeeds\u201d')
  })
})
