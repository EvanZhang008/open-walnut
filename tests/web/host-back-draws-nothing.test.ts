/**
 * useHostBack (web/src/hooks/useHostStatus.ts) calls back once when a host's link comes back, and
 * draws nothing for it: every open chat's history uses it (SessionChatHistory reads its history
 * again then), and with a hook state the link going and coming back drew every chat again in one
 * synchronous pass (2026-12-15, five heavy chats: 600 ms of CPU in one task as the host came back,
 * which the next key waited on; tests/e2e/browser/background-reread-typing.spec.ts).
 */
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import type { HostStatus } from '@/api/hosts'

vi.mock('@/api/hosts', () => ({
  fetchHostStatus: vi.fn(() => new Promise(() => {})),
  connectHost: vi.fn(),
  checkHostReadiness: vi.fn(),
}))
vi.mock('@/api/ws', () => ({
  wsClient: { state: 'connected', onEvent() {}, offEvent() {}, onConnectionChange() {}, offConnectionChange() {}, subscribeAll: () => () => {} },
}))

type ReactModule = typeof import('../../web/node_modules/react/index.js')
let React: ReactModule
let root: { render(node: unknown): void; unmount(): void }
let el: HTMLElement
let hosts: typeof import('../../web/src/hooks/useHostStatus')
let draws: number
let backs: number

function Chat({ host }: { host: string }) {
  hosts.useHostBack(host, () => { backs += 1 })
  draws += 1
  return null
}

function frame(host: string, at: number, connected: boolean): HostStatus {
  return { host, label: host, phase: connected ? 'connected' : 'failed', connected, at, serverNow: at } as unknown as HostStatus
}

beforeAll(() => {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
})

beforeEach(async () => {
  vi.resetModules()
  React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  hosts = await import('../../web/src/hooks/useHostStatus')
  draws = 0
  backs = 0
  el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el) as typeof root
  await React.act(async () => {
    hosts.seedHostStatus(frame('box', 1, true))
    root.render(React.createElement(Chat, { host: 'box' }))
  })
})

afterEach(async () => {
  await React.act(async () => { root.unmount() })
  el.remove()
})

const act = (fn: () => void) => React.act(async () => { fn() })

describe('useHostBack', () => {
  it('calls back once when the link comes back, and draws nothing for the link going or coming', async () => {
    const drawn = draws
    await act(() => hosts.seedHostStatus(frame('box', 2, false)))
    expect(backs).toBe(0)
    await act(() => hosts.seedHostStatus(frame('box', 3, true)))
    expect(backs).toBe(1)
    // Another frame of a link that stayed up is not a return.
    await act(() => hosts.seedHostStatus(frame('box', 4, true)))
    expect(backs).toBe(1)
    await act(() => hosts.seedHostStatus(frame('box', 5, false)))
    await act(() => hosts.seedHostStatus(frame('box', 6, true)))
    expect(backs).toBe(2)
    expect(draws).toBe(drawn)
  })

  it('a link first seen up is not a return; another host coming back is not this one', async () => {
    await act(() => hosts.seedHostStatus(frame('other', 1, false)))
    await act(() => hosts.seedHostStatus(frame('other', 2, true)))
    expect(backs).toBe(0)
  })

  it('a mount that starts while its host is down calls back when it comes up', async () => {
    await act(() => hosts.seedHostStatus(frame('late', 1, false)))
    await act(() => root.render(React.createElement(Chat, { host: 'late', key: 'late' })))
    await act(() => hosts.seedHostStatus(frame('late', 2, true)))
    expect(backs).toBe(1)
  })

  it('a reader that throws keeps the return from no other reader', async () => {
    function Throws() {
      hosts.useHostBack('box', () => { throw new Error('reader failed') })
      return null
    }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await act(() => root.render(React.createElement(React.Fragment, null, React.createElement(Throws), React.createElement(Chat, { host: 'box' }))))
    await act(() => hosts.seedHostStatus(frame('box', 2, false)))
    await act(() => hosts.seedHostStatus(frame('box', 3, true)))
    expect(backs).toBe(1)
    warn.mockRestore()
  })

  it('a mount that starts before its host has any status calls back once it went down and came up', async () => {
    await act(() => root.render(React.createElement(Chat, { host: 'later', key: 'later' })))
    await act(() => hosts.seedHostStatus(frame('later', 1, true)))
    expect(backs).toBe(0)
    await act(() => hosts.seedHostStatus(frame('later', 2, false)))
    await act(() => hosts.seedHostStatus(frame('later', 3, true)))
    expect(backs).toBe(1)
  })
})
