/**
 * The workflow panel (web/src/hooks/useBackgroundTasks.ts) while its session's host is reconnecting:
 * the route says "not known yet" (503 host_reconnecting) or gives the host's last panel (`stale`), and
 * the hook asks again until the host has said, so the panel of a session that ran a workflow comes
 * back by itself. "None" (204) is asked once.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const answers = vi.hoisted(() => ({ next: [] as unknown[], asked: 0 }))
const wsEvents = vi.hoisted(() => new Map<string, (data: unknown) => void>())
vi.mock('@/api/sessions', () => ({
  WORKFLOW_NOT_KNOWN_YET: 'not-known-yet',
  fetchWorkflowProgress: async () => { answers.asked += 1; return answers.next.length > 1 ? answers.next.shift() : answers.next[0] },
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { wsEvents.set(name, fn) } }))
vi.mock('../../web/src/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { wsEvents.set(name, fn) } }))
vi.mock('@/utils/log', () => ({ log: { info() {}, warn() {}, debug() {}, error() {} } }))

const LATER = 'not-known-yet'
const panel = (workflowName: string, more: object = {}) => ({ sessionId: 's1', workflowName, inFlight: 0, tasks: [], phases: [], agents: [], ...more })

type ReactModule = typeof import('../../web/node_modules/react/index.js')
let React: ReactModule
let root: { render(node: unknown): void; unmount(): void }
let shown: string | undefined
let useBackgroundTasks: typeof import('../../web/src/hooks/useBackgroundTasks').useBackgroundTasks

function Panel({ sid }: { sid: string }) {
  shown = useBackgroundTasks(sid).workflowName
  return null
}
const act = (fn: () => unknown) => React.act(async () => { await fn() })
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const mount = (sid = 's1') => act(() => root.render(React.createElement(Panel, { sid })))

beforeAll(() => {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  vi.resetModules()
  React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  ;({ useBackgroundTasks } = await import('../../web/src/hooks/useBackgroundTasks'))
  root = createRoot(document.createElement('div')) as typeof root
  answers.asked = 0
  shown = undefined
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  await act(() => root.unmount())
  vi.useRealTimers()
})

describe('the workflow panel while its host is reconnecting', () => {
  it('asks again until the host has said, then shows its panel and asks no more', async () => {
    answers.next = [LATER, LATER, panel('first')]
    await mount()
    expect(shown).toBeUndefined()
    await pass(2_000)
    await pass(3_000)
    expect(shown).toBe('first')
    await pass(60_000)
    expect(answers.asked).toBe(3)
  })

  it('"none" is asked once', async () => {
    answers.next = [null]
    await mount()
    await pass(60_000)
    expect(answers.asked).toBe(1)
  })

  it('a host back within seconds shows its own panel, never the stale one first; one that stays out shows the stale one', async () => {
    answers.next = [panel('old', { stale: true }), panel('new')]
    await mount()
    expect(shown).toBeUndefined()
    await pass(2_000)
    expect(shown).toBe('new')
    await mount('s2')
    answers.next = [panel('old', { stale: true })]
    await mount('s3')
    await pass(2_000)
    expect(shown).toBeUndefined()
    await pass(3_000)
    expect(shown).toBe('old')
    // The host is back at last: its own answer takes the stale one's place.
    answers.next = [panel('new')]
    await pass(15_000)
    expect(shown).toBe('new')
  })

  it('a live event, or leaving the session, ends the asking', async () => {
    answers.next = [LATER]
    await mount()
    await act(() => wsEvents.get('session:background-tasks')!(panel('live')))
    await pass(60_000)
    expect(answers.asked).toBe(1)
    expect(shown).toBe('live')
    await mount('s2')
    await act(() => root.render(null))
    await pass(60_000)
    expect(answers.asked).toBe(2)
  })
})
