/**
 * The Threads tab's number with no list drawn (thread-needs-him.ts useNeedsHimCount) counts a card he
 * put off again when its time comes, with nothing else on the page drawn: the number was read by the
 * wall clock at a draw, so it stood until something else drew the tab (2026-12-23).
 */
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({ threads_sweep: true }), useExperimental: () => true, experimentalOn: () => false }))

let mod: typeof import('../../web/src/components/org/thread-needs-him')
let doc: Document
beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
  doc = dom.document as unknown as Document
  mod = await import('../../web/src/components/org/thread-needs-him')
})
afterEach(() => { vi.useRealTimers() })

const NOW = Date.UTC(2026, 11, 23, 10, 0, 30)
const at = (min: number) => new Date(NOW + min * 60_000).toISOString()
/** A decision he put off until `until`. */
const putOff = (until: string): OrgThread => ({
  id: 'th-00000000ad01', title: 'Plan the herb border', state: 'needs', openedBy: 'node', reply: 'Dig it now or in spring?', replyAt: at(-60),
  options: [{ id: 'o1', label: 'Now' }], messages: [], tasks: [], artifacts: [], createdAt: at(-60), updatedAt: at(-50), snoozed: { until, at: at(-40) },
} as unknown as OrgThread)

it('a put-off card is counted again at the minute its time comes, drawn by the clock alone', () => {
  vi.useFakeTimers({ now: NOW })
  const rows = [putOff(at(2))]
  const seen: Array<number | null> = []
  const Tab = () => { seen.push(mod.useNeedsHimCount('node-1', rows)); return null }
  const host = doc.createElement('div')
  doc.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  act(() => { root.render(createElement(Tab)) })
  expect(seen).toEqual([0])
  act(() => { vi.advanceTimersByTime(60_000) })
  expect(seen, 'a minute that changes nothing draws nothing').toEqual([0])
  act(() => { vi.advanceTimersByTime(120_000) })
  expect(seen).toEqual([0, 1])
  act(() => root.unmount())
})
