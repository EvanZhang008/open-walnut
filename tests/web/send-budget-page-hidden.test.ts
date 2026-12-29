/**
 * The `send` budget against what the person could see (web/src/utils/client-budgets.ts, the real
 * useSessionSend). His words are on the page in the commit of the send, whatever the page is; only a
 * frame shows them, and a page in the background draws none. 2026-12-29: over-budget lines of minutes,
 * most answered by the server in about 31 ms. A send that begins while the page is hidden (voice mode
 * listens in a background tab) wrote just such a line: the frame it waits for comes when he is back.
 * Such a send is no sample, as one the page was hidden during is none. A send on a page he looks at
 * that the page or the server holds is a sample still, over its budget.
 *
 * The page's frames are the test's own: callbacks wait while it is hidden, and run each 16 ms else.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { parseHTML } from 'linkedom'

const net = vi.hoisted(() => ({
  /** How long the server takes to answer a send. */
  answerMs: 30,
  lines: [] as Array<{ message: string; data: Record<string, unknown> }>,
  /** The `send` samples the page reported. */
  samples: 0,
}))
vi.mock('@/utils/log', () => {
  const quiet = () => {}
  return { log: { debug: quiet, warn: quiet, error: quiet, info: (tag: string, message: string, data: Record<string, unknown>) => { if (tag === 'budget') net.lines.push({ message, data }) } } }
})
vi.mock('@/api/ws', () => ({
  wsClient: new Proxy({}, {
    get: (_t, prop) => {
      if (prop === 'state') return 'connected'
      if (prop !== 'sendRpc') return () => () => {}
      return async (method: string) => {
        if (method !== 'session:send') return { messages: [] }
        await new Promise((r) => setTimeout(r, net.answerMs))
        return { messageId: 'qm-garden-1' }
      }
    },
  }),
}))

import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { useSessionSend } from '../../web/src/hooks/useSessionSend'
import { clientBudgets, initClientBudgets } from '../../web/src/utils/client-budgets'
import { flushFrameTimingWaits } from '../../web/src/utils/frame-timing'

const WORDS = 'Move the seed trays to the south window'
let doc: Document
let hidden = false
let holdFrames = false
let frames: FrameRequestCallback[] = []

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  // One clock for the file: the budgets are the page's one set, and remember when it was last hidden.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  // Their task after a frame is a timer of 0 ms here, so that clock runs it.
  vi.stubGlobal('MessageChannel', class {
    port1: { onmessage: (() => void) | null } = { onmessage: null }
    port2 = { postMessage: () => { setTimeout(() => this.port1.onmessage?.(), 0) } }
  })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  doc = dom.document as unknown as Document
  Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') })
  initClientBudgets((report) => { net.samples += report.stats.send?.n ?? 0 })
})
beforeEach(() => {
  hidden = false; holdFrames = false; frames = []
  clientBudgets().flush('live')
  net.answerMs = 30; net.lines.length = 0; net.samples = 0
})
afterAll(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

/** A chat that draws its sends, or a card's field (`sendOnly`) whose words the chat beside it draws. */
function mount(from: 'chat' | 'card') {
  const el = doc.createElement('div')
  doc.body.appendChild(el)
  const root: Root = createRoot(el as unknown as Element)
  const hooks: { chat?: ReturnType<typeof useSessionSend>; card?: ReturnType<typeof useSessionSend> } = {}
  const Chat = () => {
    hooks.chat = useSessionSend('garden', { autoResend: true })
    return createElement('ul', null, hooks.chat.optimisticMsgs.map((m) => createElement('li', { key: m.queueId }, m.text)))
  }
  const Card = () => { hooks.card = useSessionSend('garden', { sendOnly: true }); return null }
  const start = performance.now()
  const at: { inPage: number | null; seen: number | null } = { inPage: null, seen: null }
  const look = () => {
    if (at.inPage === null && (el.textContent ?? '').includes(WORDS)) at.inPage = Math.round(performance.now() - sentAt)
  }
  let sentAt = start
  return {
    at,
    render: () => act(async () => { root.render(createElement('div', null, createElement(Chat), createElement(Card))) }),
    async send() {
      sentAt = performance.now()
      await act(async () => {
        void (from === 'chat' ? hooks.chat!.send('garden', WORDS) : hooks.card!.send('garden', WORDS, undefined, { chatRow: () => {} }))
      })
      look()
    },
    /** `ms` of the page's life: a frame each 16 ms while it is shown and nothing holds it. */
    async run(ms: number) {
      const step = hidden || holdFrames ? ms : 16
      for (let done = 0; done < ms; done += step) {
        await act(async () => { await vi.advanceTimersByTimeAsync(step) })
        look()
        if (hidden || holdFrames) continue
        await act(async () => { for (const cb of frames.splice(0)) cb(performance.now()); await vi.advanceTimersByTimeAsync(0) })
        if (at.seen === null && at.inPage !== null) at.seen = Math.round(performance.now() - sentAt)
      }
    },
    /** The page goes to the background, or comes back. */
    hide(v: boolean) { hidden = v; doc.dispatchEvent(new (doc.defaultView as unknown as { Event: typeof Event }).Event('visibilitychange')) },
    unmount: () => act(async () => { root.unmount() }),
  }
}

/** What the page took of its sends: how many samples, and each line over the budget. */
function measured() {
  flushFrameTimingWaits() // a line waits up to a second for the browser's own report of its frames
  clientBudgets().flush('live')
  return { samples: net.samples, over: net.lines.filter((l) => l.message === 'send over budget').map((l) => l.data) }
}

describe.each(['chat', 'card'] as const)('a send from the %s', (from) => {
  it('on a page he looks at: his words are in the page at once, and no line', async () => {
    const p = mount(from); await p.render()
    await p.send(); await p.run(400)
    expect(p.at.inPage).toBe(0)
    expect(p.at.seen).toBeLessThanOrEqual(17)
    expect(measured()).toEqual({ samples: 1, over: [] })
    await p.unmount()
  })

  it('begun while the page is hidden: his words are in the page at once, in its first frame when he is back, and it is no sample', async () => {
    const p = mount(from); await p.render()
    p.hide(true); await p.run(5_000)
    await p.send(); await p.run(90_000)
    expect(p.at).toEqual({ inPage: 0, seen: null })
    p.hide(false); await p.run(64)
    expect(p.at.seen).toBeLessThanOrEqual(90_017)
    expect(measured()).toEqual({ samples: 0, over: [] })
    await p.unmount()
  })

  it('and he leaves before its answer: no sample, his words in the page all along', async () => {
    const p = mount(from); await p.render()
    await p.send(); await p.run(10)
    p.hide(true); await p.run(60_000)
    p.hide(false); await p.run(64)
    expect(p.at.inPage).toBe(0)
    expect(measured()).toEqual({ samples: 0, over: [] })
    await p.unmount()
  })

  it('answered late by the server (a restart) on a page he looks at: his words stand at once, and the line says the answer took it', async () => {
    const p = mount(from); await p.render()
    net.answerMs = 20_000
    await p.send(); await p.run(20_200)
    expect(p.at.seen).toBeLessThanOrEqual(17)
    const { samples, over } = measured()
    expect([samples, over.length]).toEqual([1, 1])
    expect(over[0]).toMatchObject({ budget: 200, steps: { rpc: 20_000 } })
    expect(over[0]!.paint).toBeLessThan(50)
    expect(over[0]!.ownWords).toBeLessThan(50)
    await p.unmount()
  })

  it('on a page he looks at that draws no frame for a while: a sample still, over its budget, with when his words were drawn', async () => {
    const p = mount(from); await p.render()
    holdFrames = true
    await p.send(); await p.run(900)
    holdFrames = false; await p.run(64)
    expect(p.at.inPage).toBe(0)
    const { samples, over } = measured()
    expect([samples, over.length]).toEqual([1, 1])
    expect(over[0]!.ms).toBeGreaterThan(900)
    expect(over[0]!.ownWords).toBeGreaterThan(900)
    await p.unmount()
  })
})
