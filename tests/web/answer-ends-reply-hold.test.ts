/**
 * His answer to a decision moves its card once the server took it (useOrgThreads.ts heard), though the hold of the
 * field he typed it in (thread-reply-held.ts) keeps a card 2 s after a send.
 *
 * 2026-11-20, the user, on a card that stayed in Needs you: "why this even keep showing after I replied?". It has left at
 * once since then, until the hold of 2026-12-24 kept it there 2.1 s more (threads-pop-up.spec.ts "his reply moves the
 * card out of Needs you"). A Reply under one box of the card keeps the hold: he may type on there. The real store and
 * the real hold, on one row. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement as h, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = '2026-12-06T09:00:00.000Z'
const ASK = { id: 'th-beans0000001', title: 'Net the beans', state: 'needs', messages: [], createdAt: at, updatedAt: at } as unknown as OrgThread

const server = vi.hoisted(() => ({ reads: 0 }))
vi.mock('@/api/org-threads', () => ({
  // The read after his answer is still on its way: only what the page heard moves the card.
  fetchOrgThreads: () => (server.reads++ ? new Promise(() => {}) : Promise.resolve([{ ...ASK }])),
  patchOrgThread: async () => null,
  splitOrgThread: async () => undefined,
  forgetHeldThreads: () => undefined,
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
vi.mock('@/hooks/useExperimental', () => ({ useExperimental: () => false, experimentalOn: () => false }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
const { useReplyHeld } = await import('../../web/src/components/org/thread-reply-held')

let root: ReturnType<typeof createRoot>, active: Element | null, state: ReturnType<typeof useOrgThreads>, drawn: string[]
function List() {
  state = useOrgThreads('task-garden', true)
  const ref = useRef<HTMLDivElement>(null)
  const held = useReplyHeld(ref, state.threads, state)
  drawn.push(`${state.threads?.[0]?.state ?? 'none'}${held.length ? ', held' : ''}`)
  return h('div', { ref }, h('li', { 'data-testid': 'org-thread', 'data-thread-id': ASK.id }, h('textarea')))
}
const field = () => document.querySelector('textarea') as HTMLTextAreaElement
const fire = (type: string) => act(async () => { field().dispatchEvent(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true })) })

beforeEach(async () => {
  vi.useFakeTimers()
  server.reads = 0
  resetOrgThreadsForTest()
  const { window, document } = parseHTML('<!doctype html><html><body><div id="r"></div></body></html>')
  active = null
  drawn = []
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active ?? document.body })
  Object.assign(globalThis, { window: Object.assign(window, { setTimeout, clearTimeout, getSelection: () => ({ anchorNode: null, anchorOffset: 0, focusNode: null, focusOffset: 0 }) }), document, IS_REACT_ACT_ENVIRONMENT: true })
  root = createRoot(document.getElementById('r') as never)
  await act(async () => { root.render(h(List)); await vi.advanceTimersByTimeAsync(0) })
  // React loaded with no document here, so it hears input the old way.
  Object.assign(field(), { attachEvent() {}, detachEvent() {} })
  // He types his answer and sends it: the send empties the field, the caret still in it.
  active = field()
  await fire('focusin')
  field().value = 'Net them now'
  await fire('input')
  await fire('keydown')
  field().value = ''
  drawn = []
})
afterEach(async () => { await act(async () => { root.unmount() }); vi.useRealTimers() })

describe('an answer that was taken ends the hold of the field it was typed in', () => {
  it('in the commit that moves the card: no draw of it moved and still held', async () => {
    await act(async () => { state.heard(ASK.id, undefined, 'Net them now') })
    expect(state.threads?.[0]?.state).toBe('working')
    expect(drawn.length).toBeGreaterThan(0)
    expect(drawn.filter((d) => d.endsWith('held'))).toEqual([])
  })

  it('his next words already in the field keep it', async () => {
    field().value = 'And the gate'
    await fire('input')
    await act(async () => { state.heard(ASK.id, undefined, 'Net them now') })
    expect(drawn.at(-1)).toMatch(/held$/)
  })

  it('a Reply under one box of it keeps the hold for the words he types on', async () => {
    await act(async () => { state.heard(ASK.id, undefined, 'Which net?', { re: 'tm-1', seen: null, key: 'q:tm-1' }) })
    expect(drawn.at(-1)).toMatch(/held$/)
  })
})
