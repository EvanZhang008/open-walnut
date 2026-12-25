/**
 * A row a usage limit holds leaves no call waiting in React's queues when it is drawn
 * (limit-row.tsx useLimitLive, through useSetOnChange). At mount an effect clears what was
 * announced of the limit, which is clear already: React kept that call in every such row until
 * the row's next draw, two of them on Home in main CI's WebKit walk of 2026-12-25
 * (tests/e2e/browser/page-held-at-rest.webkit.spec.ts). The announced words still win over the
 * stored ones, and a new stored limit still clears them.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { queuedByComponent, watchQueuedUpdates } from './helpers/queued-updates'

// Before react-dom loads: it looks for the commit hook once, as it loads.
const queued = watchQueuedUpdates()

const heard = new Set<(data: unknown) => void>()
vi.mock('../../web/src/hooks/useWebSocket', async () => {
  const { useEffect } = await import('../../web/node_modules/react/index.js')
  return {
    useEvent: (_name: string, cb: (data: unknown) => void) => {
      useEffect(() => { heard.add(cb); return () => { heard.delete(cb) } })
    },
  }
})

const HOUR = 3_600_000
const task = (hours: number) => ({
  id: 't1', title: 'Refactor', phase: 'IN_PROGRESS',
  user_status: { state: 'waiting', ask: '', limit: { engine: 'claude', window: 'five_hour', auto: true, resetsAt: new Date(Date.now() + hours * HOUR).toISOString() } },
})

afterEach(() => { vi.unstubAllGlobals() })

it('drawn, it holds no call; an announced change wins, and a new limit reads from the stored words again', async () => {
  const { window, document } = parseHTML('<!DOCTYPE html><html><body><div id="app"></div></body></html>')
  vi.stubGlobal('window', Object.assign(window, { setTimeout, clearTimeout }))
  vi.stubGlobal('document', document)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { act, createElement } = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const { TaskLimitPill } = await import('../../web/src/components/tasks/limit-row')
  const app = document.getElementById('app')!
  const root = createRoot(app as unknown as Element)
  const draw = (hours: number) => act(async () => { root.render(createElement(TaskLimitPill, { task: task(hours) as never })) })

  await draw(2)
  expect(app.textContent).toContain('Limited')
  expect(queuedByComponent(queued.read())).toEqual({})

  await act(async () => { for (const cb of [...heard]) cb({ taskId: 't1', usageLimit: { state: 'off' } }) })
  expect(app.textContent).toContain('Auto-continue off')

  await draw(3)
  expect(app.textContent).toContain('Limited')
  expect(app.textContent).not.toContain('Auto-continue off')
  expect(queuedByComponent(queued.read())).toEqual({})
  await act(async () => { root.unmount() })
})
