/**
 * How often one Acknowledge of his draws the Threads list, and which cards, on a real server and the real page, with no
 * browser. 2026-12-28, counted in a browser on 42 long cards: 4 to 6 draws of the list a press, each a stall he feels.
 * Three of them brought nothing he could see: the node's own status written again, the greyed set settled as already drawn
 * (ack-stay-store.tsx `asked`), and the read after the server's answer,
 * whose row differed only by what the list says of it for other readers (web/src/api/org-threads.ts LIST_SAYS) and by its
 * place. Counted by draws, which no load of the machine moves. Made-up garden data.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
vi.mock('../../src/constants.js', () => createMockConstants('press-draws-the-list', { IS_EPHEMERAL: true }))
const page = vi.hoisted(() => ({ flags: {} as Record<string, boolean>, bus: new Map<string, Set<(d: unknown) => void>>() }))
vi.mock('@/hooks/useWebSocket', async () => {
  const { useEffect, useRef } = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
  return {
    useEvent: (name: string, fn: (d: unknown) => void) => {
      const ref = useRef(fn); ref.current = fn
      useEffect(() => { const heard = (d: unknown) => ref.current(d); if (!page.bus.has(name)) page.bus.set(name, new Set()); page.bus.get(name)!.add(heard); return () => { page.bus.get(name)!.delete(heard) } }, [name])
    },
    useWebSocket: () => ({}),
  }
})
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => {
  const { experimentalEnabled } = await import('../../src/core/experimental')
  return { ...(await orig<Record<string, unknown>>()), useExperimentalFlags: () => page.flags, useExperimental: (k: string) => experimentalEnabled(page.flags, k as never), experimentOnAt: () => undefined, experimentalOn: (k: string) => experimentalEnabled(page.flags, k as never) }
})
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
import { WALNUT_HOME } from '../../src/constants.js'
import { EXPERIMENTAL_FEATURES } from '../../src/core/experimental.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { installPanelDom, click } from '../web/helpers/panel-dom'

const CARDS = 12
const OFF = ['threads_time_view', 'threads_cards_tree', 'threads_pop_up', 'threads_organize', 'threads_audit', 'threads_light_card']
const rest = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms) })
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const CROPS = ['tomato', 'bean', 'pea', 'squash', 'kale', 'leek']
const threadOf = (n: number) => {
  const crop = CROPS[n % CROPS.length], key = `0000000be${String(n).padStart(3, '0')}`
  return {
    id: `th-${key}`, title: `Water the ${crop} bed ${n}`, titled: true, state: 'answered', createdAt: ago(400 + n * 10), updatedAt: ago(200 + n * 10),
    // Two answers each: his Acknowledge of one leaves the card with the other.
    messages: [1, 2].map((i) => ({
      id: `tm-${key.slice(1)}${i}`, at: ago(390 + n * 10 - i), text: `How much water for the ${crop} bed ${n}, part ${i}?`, via: 'chat', readsNothing: true,
      answer: { text: `Part ${i}: two litres a day for bed ${n}.`, at: ago(380 + n * 10 - i), part: true },
    })),
  }
}

let server: Server, root = '', node = '', host: HTMLElement
let act: typeof import('react').act, draw: (owner: unknown) => void, unmount: () => Promise<void> = async () => {}
const counts = () => ((globalThis as { __walnutRenderCounts?: Record<string, number> }).__walnutRenderCounts ??= {})
/** What was drawn since the last call: the list, and the cards by thread id. */
function drawn(): { list: number; cards: string[] } {
  const c = counts(), out = { list: c['OrgThreads'] ?? 0, cards: Object.keys(c).filter((k) => k.startsWith('ThreadCard@')).map((k) => k.slice('ThreadCard@'.length)).sort() }
  for (const k of Object.keys(c)) delete c[k]
  return out
}

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  page.flags = Object.fromEntries(EXPERIMENTAL_FEATURES.filter((f) => /^(threads|letters_as|chat)/.test(f.id)).map((f) => [f.id, !OFF.includes(f.id)]))
  expect((await fetch(`${root}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: page.flags }) })).status).toBe(200)
  node = (await addTask({ title: 'Garden', project: 'Garden', source: 'local', org_role: 'lead' } as never)).task.id
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: Array.from({ length: CARDS }, (_, i) => threadOf(i + 1)) }))
  const real = globalThis.fetch
  // The first write of a file made by hand stores every thread anew (its numbers, its answers as replies): done before the page is there.
  const settled = await real(`${root}/api/v1/tasks/${node}/threads/${threadOf(CARDS).id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Water the last bed' }) })
  expect(settled.status).toBe(200)
  installPanelDom()
  globalThis.fetch = (async (u: string, o?: RequestInit) => { const url = typeof u === 'string' && u.startsWith('/') ? `${root}${u}` : u; const { signal: _s, ...more } = o ?? {}; return real(url, more) }) as typeof fetch
  const React = await import('../../web/node_modules/react/index.js') as unknown as typeof import('react')
  act = React.act
  const h = React.createElement
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
  const { OrgThreads } = await import('../../web/src/components/org/OrgThreads')
  const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
  const { CHAT_IN_VIEW, ChatBeside } = await import('../../web/src/components/org/thread-chat-beside')
  const followUp = async () => true
  function Pane({ owner }: { owner: unknown }) {
    const state = useOrgThreads(node, true)
    return h(ChatBeside.Provider, { value: CHAT_IN_VIEW }, h(OrgThreads, { name: 'Garden', owner: owner as never, state, onFollowUp: followUp as never, place: 'chat-pane' }))
  }
  host = document.createElement('div'); document.body.appendChild(host)
  const r = createRoot(host as never) as unknown as { render(n: unknown): void; unmount(): void }
  draw = (owner) => r.render(h(MemoryRouter, null, h(Pane, { owner })))
  unmount = async () => { await act(async () => { r.unmount() }); resetOrgThreadsForTest() }
  await act(async () => { draw(await getTask(node)); await rest(500) })
  for (let i = 0; i < 40 && host.querySelectorAll('[data-testid="org-thread"]').length < CARDS; i++) await act(async () => { await rest(100) })
}, 120_000)
afterAll(async () => { await unmount(); await stopServer(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

/** What the server tells the page after a write of his: the node's threads changed, and its task's status. */
const told = async () => {
  await act(async () => { for (const f of [...(page.bus.get('org-threads:changed') ?? [])]) f({ taskId: node }); await rest(300) })
  await act(async () => { draw(await getTask(node)); await rest(100) })
}

it('one Acknowledge draws the list at his press and at the answer, and no card but his', async () => {
  // The list draws again at each wall minute (useMinuteNow): the counted window stays clear of one.
  const second = new Date().getSeconds()
  if (second >= 50) await act(async () => { await rest((61 - second) * 1000) })
  drawn()
  const key = host.querySelector(':is([data-testid="org-response-ack"], [data-testid="org-thread-entry-ack"]):not([disabled])')!
  const card = key.closest('[data-testid="org-thread"]')!.getAttribute('data-thread-id')!
  await act(async () => { click(key); await rest(800) })
  const pressed = drawn()
  await told()
  const after = drawn()
  expect(pressed.cards).toEqual([card])
  expect(after, 'what the server tells the page of his own press is drawn already').toEqual({ list: 0, cards: [] })
  expect(pressed.list, 'his press, its write going out, the answer').toBeLessThanOrEqual(3)
}, 60_000)
