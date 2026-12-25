/**
 * The queue of a session is read once for each queue event, by the panel that draws its bubbles
 * (2026-12-02, task 9bceb9f2): on the Org page a send made `session:get-queue` four times within a
 * millisecond, because the node's follow-up sender, the top thread and the task bar each ran the
 * whole send hook (queue sync included) to use its `send` alone. And a read that answered with
 * what the panel already held still drew the panel once more, for an updater that returned its own
 * state.
 *
 * The real useSessionSend and useQueueSync, mounted by react-dom on a linkedom document; only the
 * socket is stubbed (it counts the queue reads and keeps the listeners of its events).
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { parseHTML } from 'linkedom'

const server = vi.hoisted(() => ({
  reads: [] as string[],
  sends: [] as Array<Record<string, unknown>>,
  refuse: false,
  /** How long the answer to a send takes, as over a real socket; 0: at once. */
  sendMs: 0,
  queue: [] as Array<Record<string, unknown>>,
  listeners: new Map<string, Set<(data: unknown) => void>>(),
}))
vi.mock('@/api/client', () => ({
  apiGet: vi.fn(async () => ({})), apiPut: vi.fn(async () => ({})), apiPost: vi.fn(async () => ({})),
}))
vi.mock('@/api/ws', () => ({
  wsClient: new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'state') return 'connected'
      if (prop === 'onEvent') return (name: string, cb: (data: unknown) => void) => { (server.listeners.get(name) ?? server.listeners.set(name, new Set()).get(name)!).add(cb) }
      if (prop === 'offEvent') return (name: string, cb: (data: unknown) => void) => { server.listeners.get(name)?.delete(cb) }
      if (prop !== 'sendRpc') return () => () => {}
      return async (method: string, payload: Record<string, unknown>) => {
        if (method === 'session:get-queue') { server.reads.push(payload.sessionId as string); return { messages: server.queue } }
        if (method === 'session:send' && server.refuse) throw new Error('Not sent: the garden gate is shut.')
        if (method === 'session:send' && server.sendMs) await new Promise((done) => setTimeout(done, server.sendMs))
        if (method === 'session:send') { server.sends.push(payload); return { messageId: `qm-${server.sends.length}` } }
        return {}
      }
    },
  }),
}))

import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { useSessionSend } from '../../web/src/hooks/useSessionSend'
import { clientBudgets } from '../../web/src/utils/client-budgets'
import { useQueueSync } from '../../web/src/hooks/useQueueSync'
import type { OptimisticMessage } from '../../web/src/components/sessions/SessionChatHistory'

let doc: Document
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
  const home = { pathname: '/', search: '', href: 'http://localhost/' }
  try { Object.defineProperty(dom.window, 'location', { configurable: true, value: home }) } catch { (dom.window as unknown as Record<string, unknown>).location = home }
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  server.reads.length = 0
  server.sends.length = 0
  server.sendMs = 0
  server.queue = []
  server.listeners.clear()
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

async function wait(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
function emit(name: string, data: unknown) { for (const cb of [...(server.listeners.get(name) ?? [])]) cb(data) }

type Hook = ReturnType<typeof useSessionSend>
function mount(element: () => ReturnType<typeof createElement>): { unmount: () => Promise<void> } {
  const el = doc.createElement('div')
  doc.body.appendChild(el)
  let root: Root | null = createRoot(el as unknown as Element)
  act(() => { root!.render(element()) })
  return { unmount: async () => { await act(async () => { root?.unmount(); root = null }) } }
}

describe('a session read by several hooks of one page', () => {
  it('reads its queue once on a mount, and once for a queue event, when only the panel draws the bubbles', async () => {
    const hooks: Record<string, Hook> = {}
    // The panel (draws the bubbles) and three hosts that only send: the node, the top thread, the task bar.
    const Panel = () => { hooks.panel = useSessionSend('s1', { autoResend: true }); return null }
    const Sender = (props: { name: string }) => { hooks[props.name] = useSessionSend('s1', { sendOnly: true }); return null }
    const m = mount(() => createElement('div', null, createElement(Panel), createElement(Sender, { name: 'node' }), createElement(Sender, { name: 'top' }), createElement(Sender, { name: 'bar' })))
    await wait(50)
    expect(server.reads, 'the mount of the page: one read, the panel\'s').toEqual(['s1'])

    server.reads.length = 0
    act(() => { emit('session:messages-delivered', { sessionId: 's1', count: 1, messageIds: ['qm-1'] }) })
    await wait(600)
    expect(server.reads, 'a queue event: one read').toEqual(['s1'])
    await m.unmount()
  })

  it('a sender that only sends still sends (its words reach the server under the session)', async () => {
    const hooks: Record<string, Hook> = {}
    const Sender = () => { hooks.sender = useSessionSend('s1', { sendOnly: true }); return null }
    const m = mount(() => createElement(Sender))
    await act(async () => { await hooks.sender!.send('s1', 'Follow up on the notes', undefined, { threadId: 'th-1' }) })
    expect(server.sends).toHaveLength(1)
    expect(server.sends[0]).toMatchObject({ sessionId: 's1', message: 'Follow up on the notes', threadId: 'th-1' })
    await m.unmount()
  })
})

describe('a send made on a card of the chat (chat-row-sends.ts)', () => {
  const rows = (h: Hook | undefined) => h!.optimisticMsgs.map((m) => [m.text, m.queueId.startsWith('temp-') ? 'temp' : m.queueId, m.status, !!m.adopted])
  it('is a row of the panel that draws the chat, under the server\'s id once it answered; a plain send elsewhere draws none', async () => {
    const hooks: Record<string, Hook> = {}
    const Panel = () => { hooks.panel = useSessionSend('s1', { autoResend: true }); return null }
    const Card = () => { hooks.card = useSessionSend('s1', { sendOnly: true }); return null }
    const m = mount(() => createElement('div', null, createElement(Panel), createElement(Card)))
    await wait(50)
    await act(async () => { await hooks.card!.send('s1', 'Said in the Threads list', undefined, { threadId: 'th-1' }) })
    expect(rows(hooks.panel)).toEqual([])
    await act(async () => { await hooks.card!.send('s1', 'Is the hose long enough?', undefined, { threadId: 'th-1', chatRow: () => {} }) })
    expect(rows(hooks.panel)).toEqual([['Is the hose long enough?', 'qm-2', 'received', true]])
    await m.unmount()
  })
  it('one the server refuses leaves the chat: its words are back in the card\'s field', async () => {
    const hooks: Record<string, Hook> = {}
    const Panel = () => { hooks.panel = useSessionSend('s1', {}); return null }
    const Card = () => { hooks.card = useSessionSend('s1', { sendOnly: true }); return null }
    const m = mount(() => createElement('div', null, createElement(Panel), createElement(Card)))
    await wait(50)
    server.refuse = true
    let ok = true
    await act(async () => { ok = await hooks.card!.send('s1', 'Is the hose long enough?', undefined, { threadId: 'th-1', chatRow: () => {} }) })
    server.refuse = false
    expect(ok).toBe(false)
    expect(rows(hooks.panel)).toEqual([])
    await m.unmount()
  })
})

describe('when a send says its own message was on screen (ownWords, client-budgets.ts)', () => {
  it('only for a message somebody draws: the panel\'s own, or a card\'s reply its chat was told of', async () => {
    const hooks: Record<string, Hook> = {}
    const drew: string[] = []
    server.sendMs = 20 // the message is on screen before its send is answered
    let sending = ''
    const start = vi.spyOn(clientBudgets(), 'start').mockImplementation(() => { const by = sending; return { mark: () => {}, done: () => {}, drew: (field) => { drew.push(`${by} ${field}`) } } })
    const Panel = () => { hooks.panel = useSessionSend('s1', { autoResend: true }); return null }
    const Sender = () => { hooks.sender = useSessionSend('s1', { sendOnly: true }); return null }
    const Alone = () => { hooks.alone = useSessionSend('s2', { sendOnly: true }); return null }
    const Plain = () => { hooks.plain = useSessionSend('s1'); return null }
    const m = mount(() => createElement('div', null, createElement(Panel), createElement(Sender), createElement(Alone), createElement(Plain)))
    await wait(50)
    const send = async (by: string, hook: Hook, sid: string, opts?: Parameters<Hook['send']>[3]) => {
      sending = by
      await act(async () => { void hook.send(sid, `Said by the ${by}`, undefined, opts) })
      await wait(50)
    }
    await send('panel', hooks.panel!, 's1')
    expect(drew).toEqual(['panel ownWords'])
    await send('sender', hooks.sender!, 's1', { threadId: 'th-1' })
    expect(drew, 'a caller that only sends draws no message').toEqual(['panel ownWords'])
    await send('plain', hooks.plain!, 's1', { threadId: 'th-1' })
    expect(drew, 'nor is one known to be drawn by a caller that names no option').toEqual(['panel ownWords'])
    await send('card', hooks.sender!, 's1', { threadId: 'th-1', chatRow: () => {} })
    expect(drew, 'a card\'s reply stands in its chat').toEqual(['panel ownWords', 'card ownWords'])
    await send('unheard card', hooks.alone!, 's2', { threadId: 'th-2', chatRow: () => {} })
    expect(drew, 'no panel draws that chat').toHaveLength(2)
    start.mockRestore()
    await m.unmount()
  })
})

describe('useQueueSync', () => {
  const bubble = (over: Partial<OptimisticMessage>): OptimisticMessage => ({ role: 'user', text: 'hi', timestamp: '2026-12-02T00:00:00.000Z', queueId: 'qm-1', status: 'delivered', ...over }) as OptimisticMessage

  /** A panel's bubbles in a ref, with the setter counted. */
  function mountSync(initial: OptimisticMessage[]) {
    const state = { msgs: initial, sets: 0 }
    const sync: { current: ReturnType<typeof useQueueSync> | null } = { current: null }
    const Host = () => {
      const ref = { current: state.msgs }
      sync.current = useQueueSync('s1', state.msgs, ref, ((next: unknown) => { state.sets++; state.msgs = typeof next === 'function' ? (next as (p: OptimisticMessage[]) => OptimisticMessage[])(state.msgs) : (next as OptimisticMessage[]) }) as never, () => null)
      return null
    }
    const m = mount(() => createElement(Host))
    return { state, sync, ...m }
  }

  it('an answer that changes nothing sets nothing (no updater that draws the panel to learn it)', async () => {
    const t = mountSync([bubble({ status: 'delivered' })])
    await wait(10)
    const before = t.state.sets
    act(() => { t.sync.current!.request('test') })
    await wait(600)
    expect(server.reads.length).toBeGreaterThan(0)
    expect(t.state.sets, 'the queue answered what the panel already shows').toBe(before)
    await t.unmount()
  })

  it('an answer that moves a bubble sets it', async () => {
    const t = mountSync([bubble({ status: 'received' })])
    await wait(10)
    const before = t.state.sets
    server.queue = []
    act(() => { t.sync.current!.request('test') })
    await vi.waitFor(() => expect(t.state.msgs[0]?.status).toBe('delivered'), { timeout: 3000 })
    // The row is gone from the queue and was known when the read began: the message was delivered.
    expect(t.state.sets).toBe(before + 1)
    expect(t.state.msgs[0]?.status).toBe('delivered')
    await t.unmount()
  })
})
