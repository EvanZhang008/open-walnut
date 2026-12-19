/**
 * The first run list follows a Try again's answer: once it lands (failed again, or connected) the
 * row scrolls into view, once; the frames of the new attempt before it ('connecting') do not.
 *
 * An answer that says the same failure again keeps the store's entry and draws nothing, so it is
 * heard as a frame of the host (onHostFrame). A frame is told before the render it asks for, so
 * the state is read from the store then: the last render would still say the failure the person
 * retried, and scroll on the first frame of the new attempt (web/src/components/first-run/use-follow-answer.ts).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { HostStatus } from '@/api/hosts'

// The server's answer to a re-read of the list: the latest frame it sent.
const server = vi.hoisted(() => ({ latest: null as unknown }))
vi.mock('@/api/hosts', () => ({
  fetchHostStatus: async () => (server.latest ? [structuredClone(server.latest)] : []),
  connectHost: async () => undefined, checkHostReadiness: async () => undefined,
}))
const ws = vi.hoisted(() => {
  const handlers = new Map<string, Set<(data: unknown) => void>>()
  return {
    wsClient: {
      state: 'connected', onConnectionChange() {}, offConnectionChange() {}, subscribeAll: () => () => {},
      onEvent(name: string, cb: (data: unknown) => void) { (handlers.get(name) ?? handlers.set(name, new Set()).get(name)!).add(cb) },
      offEvent(name: string, cb: (data: unknown) => void) { handlers.get(name)?.delete(cb) },
    },
    emit(name: string, data: unknown) { server.latest = data; for (const cb of handlers.get(name) ?? []) cb(structuredClone(data)) },
  }
})
vi.mock('@/api/ws', () => ({ wsClient: ws.wsClient }))

const store = await import('../../web/src/hooks/useHostStatus')
const { useFollowAnswer } = await import('../../web/src/components/first-run/use-follow-answer')
const { addedRowState } = await import('../../web/src/components/first-run/first-run-model')

const T0 = 1_900_000_000_000
let at = T0
const ROW = { alias: 'devbox', name: 'Dev box', address: 'alice@devbox.example.com', waits: false }
const base = { host: 'devbox', label: 'Dev box', hostname: 'devbox.example.com', steps: [], phaseElapsedMs: 0, connectElapsedMs: 0 }
const failed = (): HostStatus => ({ ...base, connected: false, phase: 'failed', phaseLabel: '', kind: 'auth', error: 'Permission denied (publickey).', retryable: true, at: ++at, serverNow: at } as unknown as HostStatus)
const connecting = (): HostStatus => ({ ...base, connected: false, phase: 'ssh', phaseLabel: 'Opening an SSH connection to Dev box', attemptStartedAt: at, at: ++at, serverNow: at } as unknown as HostStatus)
const connected = (): HostStatus => ({ ...base, connected: true, phase: 'connected', phaseLabel: '', connectedAt: at, at: ++at, serverNow: at } as unknown as HostStatus)

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let scrolls = 0
let follow: { current: boolean }
const el = { current: { scrollIntoView: () => { scrolls++ } } as unknown as HTMLElement }

function Row() {
  const status = store.useHostStatus(ROW.alias)
  const stateType = addedRowState(ROW, status, store.serverNow()).type
  follow = useFollowAnswer(ROW, stateType, el)
  return null
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  store.__resetHostStatusForTests()
  at = T0
  server.latest = null
  scrolls = 0
  ws.emit('host:status', failed())
  root = createRoot(document.createElement('div'))
  await act(async () => { root!.render(createElement(Row)) })
  // The row reads the list once when it subscribes: the host is still the failure the person sees.
  await act(async () => { await store.hydrateHostStatus() })
  expect(addedRowState(ROW, store.getHostStatus('devbox'), store.serverNow()).type).toBe('failed')
})
afterEach(async () => {
  await act(async () => { root!.unmount() })
  root = null
})

// Each frame is told before React draws what it changed (act holds the draw until its callback
// ends), as in the page, where the draw comes after the socket message: what the row does on the
// frame itself is checked inside, before the draw.
const push = (f: HostStatus, during?: () => void) => act(async () => { ws.emit('host:status', f); during?.() })
const seed = (f: HostStatus, during?: () => void) => act(async () => { server.latest = f; store.seedHostStatus(f); during?.() })
const noScroll = () => expect(scrolls).toBe(0)

describe('the first run row follows the answer of a Try again', () => {
  it('the attempt connects and fails the same way again: one scroll, at the failure', async () => {
    follow.current = true
    await seed(connecting(), noScroll)
    await push(connecting(), noScroll)
    expect(scrolls).toBe(0)
    await push(failed())
    expect(scrolls).toBe(1)
    await push(failed())
    expect(scrolls).toBe(1)
  })

  it('the same failure again with no attempt between (only its clock newer): one scroll', async () => {
    follow.current = true
    await push(failed())
    expect(scrolls).toBe(1)
  })

  it('the attempt connects: one scroll, at the connect', async () => {
    follow.current = true
    await push(connecting(), noScroll)
    expect(scrolls).toBe(0)
    await push(connected())
    expect(scrolls).toBe(1)
  })

  it('no Try again, no scroll', async () => {
    await push(failed())
    await push(connected())
    expect(scrolls).toBe(0)
  })
})
