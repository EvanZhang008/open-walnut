/**
 * A chat opened stops changing soon after its full read is drawn: nothing on the way is a wait of a
 * fixed length, or a step more than its rows need. Through a real session panel and its chat.
 *
 * 2026-12-23 (task 9bceb9f2): an open drew its full read, and its rows went on changing. The read of
 * the replies as written waited out a burst of rows (250 ms) at every open, though an open's rows
 * come with its full read. Now it goes at once when the window's rows are all drawn. While rows still
 * open it is not sent early (its answer is one more long draw for a click to wait out): it waits out
 * its burst as before.
 *
 * Real: SessionPanel, SessionChatHistory and their hooks, on a DOM (helpers/panel-rig.ts). The
 * page's clock (performance.now) is held, so a draw is cut only where the test cuts it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
// The chat reads its replies as written, as with the user's experiments on.
vi.mock('@/hooks/useExperimental', async (orig) => {
  const real = await orig<{ useExperimental: (id: string) => boolean }>()
  return { ...real, useExperimental: (id: string) => real.useExperimental(id) || id === 'chat_hidden_parts' }
})

/** Each gives one reader of the chat's history its rows again, as a new list (what the window's pass runs for). */
const landAgain = vi.hoisted(() => new Set<(next: (n: number) => number) => void>())
vi.mock('@/hooks/useSessionHistory', async (orig) => {
  const real = await orig<typeof import('@/hooks/useSessionHistory')>()
  const { useMemo, useState } = await import('../../web/node_modules/react/index.js')
  return {
    ...real,
    useSessionHistory: (...args: Parameters<typeof real.useSessionHistory>) => {
      const got = real.useSessionHistory(...args)
      const [times, setTimes] = useState(0)
      landAgain.add(setTimes)
      const messages = useMemo(() => (times ? [...got.messages] : got.messages), [got.messages, times])
      return { ...got, messages }
    },
  }
})

/** The rows each pass of the chat opened above what it had drawn. */
const opened = vi.hoisted(() => ({ rows: [] as number[] }))
/** The page's clock (ms). `cut`: the next step's draw runs past React's slice, so React stops in it,
 *  and this runs there, before React goes on. */
const page = vi.hoisted(() => ({ now: 0, cut: null as null | (() => void) }))
vi.mock('@/components/sessions/render-window', async (orig) => {
  const real = await orig<typeof import('@/components/sessions/render-window')>()
  return {
    ...real,
    computeRenderWindow: (...args: Parameters<typeof real.computeRenderWindow>) => {
      const w = real.computeRenderWindow(...args)
      if (w.before != null && w.start < w.before) {
        opened.rows.push(w.before - w.start)
        if (page.cut) { queueMicrotask(page.cut); page.cut = null; page.now += 1_000 }
      }
      return w
    },
  }
})

import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet, type FakeRow } from './helpers/panel-net'
import { advance, holdTimers, releaseTimers } from './helpers/panel-clock'
import { STEP_SPAN_MS, type PanelRig } from './helpers/panel-rig'
import { act } from '../../web/node_modules/react/index.js'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-01T09:29:58.000Z') })
holdTimers(STEP_SPAN_MS)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
await loadPanelModules()
const { flushSync } = await import('../../web/node_modules/react-dom/index.js')

const TEST_MS = 240_000
const T0 = Date.parse('2026-04-01T08:00:00.000Z')

/** `turns` turns of `each` rows: an ask and its answers. The chat's window is the last ten turns. */
function garden(sid: string, turns: number, each: number): FakeRow[] {
  let k = 0
  const at = () => new Date(T0 + k++ * 1000).toISOString()
  return Array.from({ length: turns }, (_, t) => [
    { role: 'user', msgId: `${sid}-ask-${t}`, timestamp: at(), text: `What does bed ${t} need?` },
    ...Array.from({ length: each - 1 }, (_, n) => {
      const text = `Bed ${t}, step ${n}: pull the weeds by hand.`
      return { role: 'assistant', msgId: `${sid}-re-${t}-${n}`, timestamp: at(), text, rawText: text }
    }),
  ]).flat()
}

let rig: PanelRig
const panelOf = (sid: string) => rig.panel(`home:${sid}`)
const shows = (sid: string, row: string) => panelOf(sid)?.querySelector(`[data-message-id="${sid}-${row}"]`) != null
const rawReads = (sid: string, from: number) => net.fetched.slice(from).filter((u) => u.includes(`/api/sessions/${sid}/history?`) && /[?&]raw=1(&|$)/.test(u)).length

/** The app's time one ms at a time until `done`; how much it took, at most `most`. */
async function until(done: () => boolean, most: number): Promise<number> {
  for (let ms = 0; ms < most; ms++) {
    if (done()) return ms
    await act(async () => { await advance(1) })
  }
  return most
}

/** Opens the chat of a bed of `turns` turns of `each` rows, up to its first rows on screen. */
async function open(bed: string, turns: number, each: number): Promise<{ sid: string; from: number }> {
  const sid = `sess-garden-${bed}`
  addSession(sid, bed)
  net.histories.set(sid, garden(sid, turns, each))
  opened.rows = []
  const from = net.fetched.length
  await rig.setColumnsNow([sid])
  expect(await until(() => shows(sid, `re-${turns - 1}-${each - 2}`), 5_000), 'its rows showed').toBeLessThan(5_000)
  return { sid, from }
}

beforeAll(async () => {
  resetNet()
  rig = await mountPanelRig({ columns: [] })
  page.now = performance.now()
  vi.spyOn(performance, 'now').mockImplementation(() => page.now)
}, TEST_MS)

afterAll(async () => {
  vi.restoreAllMocks()
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

describe('a chat opened: its rows stop changing soon after its full read', () => {
  it('its rows open a dozen a step whatever turns they are of, and the few left at the end go along', async () => {
    const { sid } = await open('pumpkin', 12, 8)
    expect(await until(() => shows(sid, 'ask-2'), 5_000), 'the whole window is drawn').toBeLessThan(5_000)
    expect(opened.rows, 'the 40 rows above the first 40').toEqual([12, 12, 16])
    await rig.setColumns([])
  }, TEST_MS)

  it('a step set aside for a more urgent draw opens its rows once', async () => {
    const { sid } = await open('marrow', 12, 40)
    const before = opened.rows.length
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    // Outside act, React draws a step in slices, as in the browser; only a synchronous change (a
    // press's) sets it aside.
    g.IS_REACT_ACT_ENVIRONMENT = false
    let cut = false
    page.cut = () => { cut = true; flushSync(() => { for (const land of landAgain) land((n) => n + 1) }) }
    for (let ms = 0; ms < 1_000 && !cut; ms++) await advance(1)
    // React draws both, on the event loop; the page's time stands still, so no next step begins.
    for (let i = 0; i < 50; i++) await advance(0)
    g.IS_REACT_ACT_ENVIRONMENT = true
    expect(cut, 'a step was cut').toBe(true)
    expect(opened.rows.length - before, 'steps opened: the one set aside, and none by the urgent draw').toBe(1)
    expect(await until(() => shows(sid, 'ask-2'), 5_000), 'and the window goes on opening').toBeLessThan(5_000)
    await rig.setColumns([])
  }, TEST_MS)

  it('its replies as written are read as soon as its rows are all drawn, once', async () => {
    const { sid, from } = await open('radish', 2, 40)
    await until(() => shows(sid, 'ask-0'), 1_000)
    expect(shows(sid, 'ask-0'), 'its rows are all drawn').toBe(true)
    const waited = await until(() => rawReads(sid, from) > 0, 1_000)
    expect(waited, 'ms of the page after its rows were drawn until the read went').toBeLessThanOrEqual(50) // wall-clock-ok: the page's own time, stepped a ms at a time by until()
    await rig.rest()
    expect(rawReads(sid, from), 'one read for the open').toBe(1)
    await rig.setColumns([])
  }, TEST_MS)

  it('while its rows still open they are not read', async () => {
    const { sid, from } = await open('turnip', 12, 40)
    expect(shows(sid, 'ask-2'), 'its rows still open').toBe(false)
    await until(() => rawReads(sid, from) > 0 || shows(sid, 'ask-2'), 5_000)
    expect(rawReads(sid, from), 'reads before its rows were all drawn').toBe(0)
    await rig.rest()
    expect(rawReads(sid, from), 'one read for the open').toBe(1)
    await rig.setColumns([])
  }, TEST_MS)
})
