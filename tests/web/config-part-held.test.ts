/**
 * A view that mounts after the page has the config draws its part at once and asks nothing
 * (web/src/hooks/useConfigPart.ts); a change the server tells of, or a reconnect, asks once for every view.
 *
 * 2026-12-24: each opened draft column sent GET /api/config again, on a path that sends nothing by contract.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement as h } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const net = vi.hoisted(() => ({ asks: [] as Array<{ answer: (c: unknown) => void; fail: () => void }>, heard: new Map<string, Array<() => void>>() }))
vi.mock('@/api/config', () => ({ fetchConfig: () => new Promise((resolve, reject) => { net.asks.push({ answer: resolve, fail: () => reject(new Error('offline')) }) }) }))
vi.mock('@/api/ws', () => ({ wsClient: { onEvent: (name: string, fn: () => void) => { net.heard.set(name, [...(net.heard.get(name) ?? []), fn]) }, subscribeAll: () => () => {} } }))

const { resetConfigPartForTest } = await import('../../web/src/hooks/useConfigPart')
const { useGlobalClaudeLaunchDefaults, useGlobalDefaultEngine } = await import('../../web/src/utils/launch-source')
const { useEnabledModes } = await import('../../web/src/hooks/useEnabledModes')

const CONFIG = { defaults: { engine: 'codex' }, session: { enabled_modes: ['plan', 'accept'] } }
let roots: Array<ReturnType<typeof createRoot>> = []
/** A view that shows the three parts a draft column reads: what each of its draws said. */
async function mount(): Promise<string[]> {
  const draws: string[] = []
  const Draft = () => { draws.push(`${useGlobalDefaultEngine()} ${useEnabledModes().join('+')} ${JSON.stringify(useGlobalClaudeLaunchDefaults())}`); return null }
  const root = createRoot(document.createElement('div'))
  roots.push(root)
  await act(async () => { root.render(h(Draft)) })
  return draws
}
const answer = (c: unknown) => act(async () => { net.asks.shift()!.answer(structuredClone(c)) })
const tell = (name: string) => act(async () => { for (const fn of net.heard.get(name) ?? []) fn() })

beforeAll(() => {
  const { window, document } = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(() => { net.asks = []; resetConfigPartForTest() })
afterEach(async () => { await act(async () => { for (const r of roots) r.unmount() }); roots = [] })

describe('a part of the config', () => {
  it('is asked for once by the first view; a view that mounts any time later draws it in its first draw and asks nothing', async () => {
    const first = await mount()
    expect(net.asks).toHaveLength(1)
    expect(first).toEqual(['claude plan+auto+bypass {}'])
    await answer(CONFIG)
    expect(first.at(-1)).toBe('codex plan+accept {}')
    const later = await mount()
    expect(net.asks).toHaveLength(0)
    expect(later).toEqual(['codex plan+accept {}'])
  })

  it('a change or a reconnect asks once for all views; an answer that changes no part of theirs draws none of them', async () => {
    const [a, b] = [await mount(), await mount()]
    await answer(CONFIG)
    const drawn = [a.length, b.length]
    for (const name of ['config:changed', '_ws:reconnected']) {
      await tell(name)
      expect(net.asks, name).toHaveLength(1)
      await answer({ ...CONFIG, ui: { theme: 'dark' } })
      expect([a.length, b.length], name).toEqual(drawn)
    }
    await tell('config:changed')
    await answer({ ...CONFIG, defaults: { engine: 'claude' } })
    expect([a.at(-1), b.at(-1)]).toEqual(['claude plan+accept {}', 'claude plan+accept {}'])
  })

  it('an answer that a newer ask overtook says nothing', async () => {
    const draws = await mount()
    await tell('config:changed')
    const [old, now] = net.asks.splice(0)
    await act(async () => { now!.answer(CONFIG) })
    await act(async () => { old!.answer({ defaults: { engine: 'claude' } }) })
    expect(draws.at(-1)).toBe('codex plan+accept {}')
  })

  it('changed with no view on the page, or never answered: the next view asks', async () => {
    await mount()
    await answer(CONFIG)
    await act(async () => { roots.pop()!.unmount() })
    await tell('config:changed')
    expect(net.asks).toHaveLength(0)
    await mount()
    expect(net.asks).toHaveLength(1)
    await act(async () => { net.asks.shift()!.fail() })
    await mount()
    expect(net.asks).toHaveLength(1)
  })

  it('a read after a change that failed: the views keep what they show, and the next view asks for the new one', async () => {
    const draws = await mount()
    await answer(CONFIG)
    await tell('config:changed')
    await act(async () => { net.asks.shift()!.fail() })
    expect(draws.at(-1)).toBe('codex plan+accept {}')
    const later = await mount()
    expect(net.asks).toHaveLength(1)
    await answer({ ...CONFIG, defaults: { engine: 'claude' } })
    expect([draws.at(-1), later.at(-1)]).toEqual(['claude plan+accept {}', 'claude plan+accept {}'])
    await mount()
    expect(net.asks).toHaveLength(0)
  })
})
