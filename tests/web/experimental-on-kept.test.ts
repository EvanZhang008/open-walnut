/**
 * The moments the server recorded for an experiment (config.yaml `experimental_on`) are kept with the
 * switches in the page's one localStorage entry (web/src/hooks/useExperimental.ts), so a cold load
 * knows at its first render what the last visit knew (2026-12-08, review round 2 of the one
 * Acknowledge rule: with the moment unknown until /api/config answered, the results group's cards
 * were drawn folded and their holding boxes with no Acknowledge, then everything drew again).
 *
 * Fails when: the first render with a kept moment does not read the switch in force
 * (`holdingAckRead()`, experimentOnAt) before any fetch answers; an entry an older build wrote (the
 * switches alone) reads a moment; an answer does not refresh the kept moments; the kept entry no
 * longer reads as switches to an older build (it reads switches by id: experimentalEnabled).
 * Runs the real hook and the web's switch reader over a stub localStorage and a server that answers
 * when the test says. Invented data.
 */
import { beforeAll, beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { experimentalEnabled } from '../../src/core/experimental'

const server = vi.hoisted(() => {
  const reads: Array<(config: Record<string, unknown>) => void> = []
  return { reads, get: (path: string) => new Promise((resolve, reject) => {
    if (path !== '/api/config') { reject(new Error(`unexpected GET ${path}`)); return }
    reads.push((config) => resolve({ config }))
  }) }
})
const ws = vi.hoisted(() => ({ client: { state: 'connected', onEvent() {}, offEvent() {}, subscribeAll() { return () => {} }, onConnectionChange() {}, offConnectionChange() {} } }))

vi.mock('@/api/client', () => ({ apiGet: vi.fn(server.get), apiPut: vi.fn(), apiPost: vi.fn() }))
vi.mock('@/api/ws', () => ({ wsClient: ws.client }))
vi.mock('@/api/leader-presence', () => ({ noteReplicaConfig: () => {} }))
// An ordinary tab (not a test run): it keeps its last read.
vi.mock('@/api/test-run', () => ({ testRunLabel: () => '' }))

const KEY = 'walnut:experimental-flags'
const MOMENT = '2026-12-04T23:00:00.000Z'
const SWITCHES = { every_experiment: true, threads_holding_ack: true, threads_card_boxes: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true }
const store = new Map<string, string>()

type Hook = typeof import('../../web/src/hooks/useExperimental')
let hook: Hook
let holdingAckRead: () => boolean
let React: typeof import('../../web/node_modules/react/index.js')
let root: { render(node: unknown): void; unmount(): void }
let host: HTMLElement

beforeAll(() => {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
})

/** A new page: fresh modules over what localStorage holds now. */
async function load(): Promise<void> {
  vi.resetModules()
  server.reads.length = 0
  hook = await import('../../web/src/hooks/useExperimental')
  await import('../../web/src/components/org/holding-ack-switch')
  ;({ holdingAckRead } = await import('../../src/core/org/thread-view'))
  React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host) as typeof root
}

/** A view that reads the flags (as the Threads list does, so a moment that moves redraws it): what each render saw. */
async function mount(): Promise<boolean[]> {
  const seen: boolean[] = []
  const Probe = () => { hook.useExperimentalFlags(); seen.push(holdingAckRead()); return null }
  await React.act(async () => { root.render(React.createElement(Probe)) })
  return seen
}

beforeEach(() => {
  store.clear()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
})
afterEach(async () => {
  await React.act(async () => { root.unmount() })
  host.remove()
  delete (globalThis as { localStorage?: unknown }).localStorage
})

describe('experimental_on is kept with the switches', () => {
  it('a kept moment: the switch is in force at the first render, before any answer', async () => {
    store.set(KEY, JSON.stringify({ ...SWITCHES, experimental_on: { threads_holding_ack: MOMENT } }))
    await load()
    expect(hook.experimentOnAt('threads_holding_ack')).toBe(MOMENT)
    expect(holdingAckRead()).toBe(true)
    const seen = await mount()
    expect(server.reads).toHaveLength(1)
    expect(seen[0]).toBe(true)
    expect(seen.every(Boolean)).toBe(true)
  })

  it('an entry an older build wrote (switches alone): no moment until the answer, as before; the answer keeps it', async () => {
    store.set(KEY, JSON.stringify(SWITCHES))
    await load()
    expect(hook.experimentOnAt('threads_holding_ack')).toBeUndefined()
    const seen = await mount()
    expect(seen[0]).toBe(false)
    await React.act(async () => { server.reads[0]!({ experimental: SWITCHES, experimental_on: { threads_holding_ack: MOMENT } }); await new Promise((r) => setTimeout(r, 0)) })
    expect(seen.at(-1)).toBe(true)
    expect(JSON.parse(store.get(KEY)!)).toEqual({ ...SWITCHES, experimental_on: { threads_holding_ack: MOMENT } })
    // The next visit knows it at once.
    await React.act(async () => { root.unmount() })
    host.remove()
    await load()
    expect(holdingAckRead()).toBe(true)
  })

  it('every answer refreshes the kept moments: a moment the server took away is gone from the entry', async () => {
    store.set(KEY, JSON.stringify({ ...SWITCHES, experimental_on: { threads_holding_ack: MOMENT } }))
    await load()
    const seen = await mount()
    await React.act(async () => { server.reads[0]!({ experimental: { ...SWITCHES, threads_holding_ack: false } }); await new Promise((r) => setTimeout(r, 0)) })
    expect(seen.at(-1)).toBe(false)
    expect(JSON.parse(store.get(KEY)!).experimental_on).toEqual({})
    expect(hook.experimentOnAt('threads_holding_ack')).toBeUndefined()
  })

  it('the kept entry still reads as switches to a build that reads switches by id (an older one)', () => {
    const entry = { ...SWITCHES, experimental_on: { threads_holding_ack: MOMENT } } as unknown as Record<string, boolean>
    for (const id of ['threads_holding_ack', 'threads_card_boxes', 'threads_reply_is_card'] as const) expect(experimentalEnabled(entry, id), id).toBe(true)
  })
})
