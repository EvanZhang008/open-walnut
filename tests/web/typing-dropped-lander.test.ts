/**
 * What a timer left waiting for his typing (laterWhenNotTyping, web/src/utils/typing-now.ts),
 * mounted with real React beside a value held for the typing (hooks/useHeldWhileTyping.ts).
 *
 * Review r4 B1. The task list arms its delayed order in an effect and returns the timer's drop
 * (TodoPanel.tsx): a plain timer was cancelled when the effect ran again. Through the typing's
 * news the drop did not hold at the bound: the hold's release hears the news first and draws at
 * once, that draw runs the effect's cleanup, the cleanup drops the timer, and the news then
 * reached the timer all the same, because it is told to a copy of the listeners. The old order
 * landed: one more draw of the whole list between two keys, and rows moved to an order worked
 * out from the list before.
 *
 * Review r4 S3, measured here (a stand-in under act, not a browser): what waited lands beside
 * the hold's release, not in it. At a pause that is one draw for everything timers left waiting,
 * ahead of the release's own; at the bound the same after it. A registry answer that waited is
 * one more (its readers are told through useSyncExternalStore, which React draws on its own).
 */
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const FRAME_MS = 16
const g = globalThis as unknown as Record<string, unknown>
type Typing = typeof import('../../web/src/utils/typing-now')

/** A fresh React, typing watch and hold for each test, on a page of its own. */
async function page() {
  vi.resetModules()
  const kept = { window: g.window, document: g.document }
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  const React = await import('../../web/node_modules/react/index.js')
  const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
  const typing: Typing = await import('../../web/src/utils/typing-now')
  const { useHeldWhileTyping } = await import('../../web/src/hooks/useHeldWhileTyping')
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  const act = (fn: () => void | Promise<void>) => React.act(async () => { await fn() })
  const key = () => act(() => { typing.typed() })
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms).then(() => {}))
  /** Keys half a quiet gap apart until the burst is as old as its bound: the bound is told after the next frame. */
  const keysToTheBound = async () => {
    const step = typing.TYPING_QUIET_MS / 2
    for (let i = 0; i < Math.ceil(typing.TYPING_HOLD_MAX_MS / step); i++) { await wait(step); await key() }
  }
  return {
    React, typing, useHeldWhileTyping, act, key, wait, keysToTheBound,
    mount: (what: () => unknown) => act(() => { root.render(React.createElement(what as never)) }),
    text: () => host.textContent ?? '',
    close: async () => { await act(() => { root.unmount() }); typing.resetTypingForTests(); g.window = kept.window; g.document = kept.document },
  }
}

let p: Awaited<ReturnType<typeof page>>
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
  p = await page()
})
afterEach(async () => { await p.close(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('a timer its effect dropped never lands, though the drop comes as the news is told', () => {
  /** The shape of the task list's delayed order: an effect of the value on show leaves a timer and returns its drop. */
  function orderPanel() {
    const { useEffect, useState, createElement } = p.React
    const at = { landed: [] as string[], draws: 0, set: (_v: string) => {} }
    function Panel() {
      const [live, setLive] = useState('A')
      at.set = setLive
      const shown = p.useHeldWhileTyping(live, 0, true)
      useEffect(() => p.typing.laterWhenNotTyping(() => { at.landed.push(shown) }, 300), [shown])
      at.draws++
      return createElement('div', null, shown)
    }
    return { at, Panel }
  }

  it('at the bound: the draw that shows the new value drops the old one\'s timer, and it does not land', async () => {
    const { at, Panel } = orderPanel()
    await p.mount(Panel)
    await p.key()
    // A's timer comes due inside the burst and waits for the typing.
    await p.wait(400)
    await p.key()
    expect(at.landed).toEqual([])
    // The server's write, held while he types.
    await p.act(() => { at.set('B') })
    expect(p.text()).toBe('A')
    await p.keysToTheBound()
    expect(p.text(), 'not before the frame after the key that reached it').toBe('A')
    await p.wait(FRAME_MS + 1)
    expect(p.text(), 'the bound shows what was held').toBe('B')
    expect(at.landed, 'A\'s timer was dropped by the cleanup of the draw that showed B').toEqual([])
    // He stops. B's timer, armed in that draw and due inside the burst that went on, lands once.
    await p.wait(p.typing.TYPING_QUIET_MS + 1)
    expect(p.typing.typingNow()).toBe(false)
    expect(at.landed).toEqual(['B'])
  })

  // Not the bound's fault, and not changed: at a pause the release is a draw React makes later (a
  // transition a key can still take back), so the old value's timer is not dropped by it and
  // lands first, while the old value is still on show (review r4 S3; the count is measured below).
  it('at a pause the old value\'s timer lands ahead of the release, on the value it was armed for', async () => {
    const { at, Panel } = orderPanel()
    await p.mount(Panel)
    await p.key()
    await p.wait(400)
    await p.key()
    await p.act(() => { at.set('B') })
    await p.wait(p.typing.TYPING_QUIET_MS + 1)
    expect(p.text()).toBe('B')
    // A landed while A was still on show (the release had not drawn yet); B's timer is armed by
    // the release's draw and lands 300 ms later, with nobody typing.
    expect(at.landed).toEqual(['A'])
    await p.wait(300)
    expect(at.landed).toEqual(['A', 'B'])
  })
})

describe('what waited lands beside the release: how many draws (review r4 S3, measured)', () => {
  /** A held value, and two states that timers set (the list's order and its fade are two such). */
  function batchPanel() {
    const { useState, createElement } = p.React
    const at = { draws: 0, set: (_v: string) => {}, arm: () => {} }
    function Panel() {
      const [live, setLive] = useState('A')
      const [order, setOrder] = useState(0)
      const [fading, setFading] = useState(false)
      at.set = setLive
      at.arm = () => {
        p.typing.laterWhenNotTyping(() => setOrder((n: number) => n + 1), 100)
        p.typing.laterWhenNotTyping(() => setFading(true), 100)
      }
      const shown = p.useHeldWhileTyping(live, 0, true)
      at.draws++
      return createElement('div', null, `${shown} ${order} ${fading}`)
    }
    return { at, Panel }
  }

  it('a pause with a held value alone: one draw', async () => {
    const { at, Panel } = batchPanel()
    await p.mount(Panel)
    await p.key()
    await p.act(() => { at.set('B') })
    const before = at.draws
    await p.wait(p.typing.TYPING_QUIET_MS + 1)
    expect(p.text()).toBe('B 0 false')
    expect(at.draws - before).toBe(1)
  })

  it('a pause with a held value and two timers that waited: two draws, one for both timers and one for the release', async () => {
    const { at, Panel } = batchPanel()
    await p.mount(Panel)
    await p.key()
    await p.act(() => { at.arm(); at.set('B') })
    await p.wait(200)
    await p.key()
    expect(p.text(), 'both timers came due inside the burst, and wait').toBe('A 0 false')
    const before = at.draws
    await p.wait(p.typing.TYPING_QUIET_MS + 1)
    expect(p.text()).toBe('B 1 true')
    expect(at.draws - before, 'draws at the pause').toBe(2)
  })

  it('the bound with the same: two draws', async () => {
    const { at, Panel } = batchPanel()
    await p.mount(Panel)
    await p.key()
    await p.act(() => { at.arm(); at.set('B') })
    await p.wait(200)
    await p.keysToTheBound()
    expect(p.text()).toBe('A 0 false')
    const before = at.draws
    await p.wait(FRAME_MS + 1)
    expect(p.text()).toBe('B 1 true')
    expect(at.draws - before, 'draws at the bound').toBe(2)
  })
})
