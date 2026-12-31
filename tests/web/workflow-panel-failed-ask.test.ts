/**
 * A request for the workflow panel that failed (a timeout, a 500, a 502, no network) says nothing of the
 * workflow: a stale panel on screen stays and the panel asks again, a bounded number of times. Only the
 * host's own "none" (204) takes a stale panel away. The page's real fetchWorkflowProgress runs here
 * (web/src/api/sessions.ts), over a stand-in of the request itself.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

const net = vi.hoisted(() => ({ asked: 0, answer: (async () => undefined) as () => Promise<unknown> }))
vi.mock('@/api/client', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  apiGet: async (url: string) => { if (!url.endsWith('/workflow')) return new Promise(() => {}); net.asked += 1; return net.answer() },
}))
vi.mock('../../web/src/hooks/useWebSocket', () => ({ useEvent: () => {} }))

const panel = (workflowName: string, more: object = {}) => ({ sessionId: 's1', workflowName, inFlight: 0, tasks: [], phases: [], agents: [], ...more })

type ReactModule = typeof import('../../web/node_modules/react/index.js')
let React: ReactModule
let root: { render(node: unknown): void; unmount(): void }
let shown: string | undefined
let useBackgroundTasks: typeof import('../../web/src/hooks/useBackgroundTasks').useBackgroundTasks
let ApiError: typeof import('../../web/src/api/client').ApiError

function Panel() {
  shown = useBackgroundTasks('s1', 'box').workflowName
  return null
}
const act = (fn: () => unknown) => React.act(async () => { await fn() })
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const mount = () => act(() => root.render(React.createElement(Panel)))

beforeAll(() => {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  vi.resetModules()
  React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  ;({ useBackgroundTasks } = await import('../../web/src/hooks/useBackgroundTasks'))
  ;({ ApiError } = await import('../../web/src/api/client'))
  root = createRoot(document.createElement('div')) as typeof root
  net.asked = 0
  shown = undefined
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(async () => {
  await act(() => root.unmount())
  vi.useRealTimers()
})

describe('a failed request for the workflow panel', () => {
  it.each([
    ['a 502', () => new ApiError(502, 'Bad Gateway')],
    ['a 500', () => new ApiError(500, 'Internal server error')],
    ['a timeout', () => new Error('Request timed out')],
    ['no network', () => new TypeError('Failed to fetch')],
  ])('%s: the stale panel stays, and a later ask brings the panel of its host', async (_name, failure) => {
    net.answer = async () => panel('old', { stale: true })
    await mount()
    await pass(5_000)
    expect(shown).toBe('old')
    net.answer = async () => { throw failure() }
    await pass(15_000)
    expect(shown).toBe('old')
    net.answer = async () => panel('new')
    await pass(15_000)
    expect(shown).toBe('new')
  })

  it('that keeps failing is asked a bounded number of times', async () => {
    net.answer = async () => { throw new ApiError(500, 'Internal server error') }
    await mount()
    await pass(3_600_000)
    expect(net.asked).toBe(7)
  })

  it('is not a 204: that one still takes the stale panel away', async () => {
    net.answer = async () => panel('old', { stale: true })
    await mount()
    await pass(5_000)
    expect(shown).toBe('old')
    net.answer = async () => undefined
    await pass(15_000)
    expect(shown).toBeUndefined()
  })
})
