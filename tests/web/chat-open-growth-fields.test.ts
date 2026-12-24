/**
 * An open's `current` row says how its chat drew the rows above its first ones: the rows it owed at
 * the first step, how many steps it took, how long from the first to the last, and how much of that
 * it waited (session-open-latency.ts growthTimes). Three chats of 400 rows opened together share the
 * page's one line of steps (growth-turns.ts), and their numbers add up to the steps that line ran.
 *
 * 2026-12-24 (task 9bceb9f2): three columns stood still seconds after their last answer, and the row
 * could not say whether they owed more rows, took slower steps, or waited for each other.
 *
 * Real: SessionPanel, SessionChatHistory, the line of steps and the measurement, on a DOM
 * (helpers/panel-rig.ts). The page's clock is the held timers' own.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
const said = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>> }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, warn: () => {}, error: () => {},
  info: (tag: string, message: string, data?: Record<string, unknown>) => { if (tag === 'session-open' && message.startsWith('current ')) said.rows.push(data!) } } }))
/** The steps the page's line ran, by chat. */
const ran = vi.hoisted(() => ({ steps: [] as string[] }))
vi.mock('@/components/sessions/growth-turns', async (orig) => {
  const real = await orig<typeof import('@/components/sessions/growth-turns')>()
  return { ...real, takeGrowthTurn: (owner: object, key: string, run: () => boolean, opts?: { first?: boolean }) =>
    real.takeGrowthTurn(owner, key, () => { const began = run(); if (began) ran.steps.push(key.slice(0, key.lastIndexOf(':'))); return began }, opts) }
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

const TEST_MS = 240_000
const T0 = Date.parse('2026-04-01T08:00:00.000Z')

/** 400 rows: ten turns of an ask and 39 answers, all of them the chat's window. */
function garden(sid: string, rows = 400): FakeRow[] {
  return Array.from({ length: rows }, (_, k) => {
    const text = k % 40 === 0 ? `What does bed ${k / 40} need?` : `Step ${k}: pull the weeds by hand.`
    return { role: k % 40 === 0 ? 'user' : 'assistant', msgId: `${sid}-m${k}`, timestamp: new Date(T0 + k * 1000).toISOString(), text, rawText: text }
  })
}

let rig: PanelRig
let now = 0
/**
 * The page's time one ms at a time until each of `sids` has its row. This DOM tells no observer of
 * new content, so the open's look for its first messages comes from the window's scroll event.
 */
async function untilCurrent(sids: string[]): Promise<Array<Record<string, number>>> {
  for (let ms = 0; ms < 8_000 && !sids.every((sid) => said.rows.some((r) => r.sessionId === sid)); ms++) {
    now += 1
    if (ms % 16 === 0) window.dispatchEvent(new Event('scroll'))
    await act(async () => { await advance(1) })
  }
  return sids.map((sid) => said.rows.find((r) => r.sessionId === sid) as Record<string, number>)
}

beforeAll(async () => {
  resetNet()
  now = performance.now()
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  // The panels and their messages are in the window; every other box stays as the DOM has it.
  const boxOf = Element.prototype.getBoundingClientRect
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.matches('.session-panel, .markdown-body') ? { x: 0, y: 0, left: 0, top: 0, right: 500, bottom: 800, width: 500, height: 800 } as DOMRect : boxOf.call(this)
  })
  rig = await mountPanelRig({ columns: [] })
}, TEST_MS)

afterAll(async () => {
  vi.restoreAllMocks()
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

describe("an open's row says how its chat drew its older rows", () => {
  it('three chats of 400 rows opened together: each says its own, and the steps add up to the page\'s', async () => {
    const sids = ['sess-bed-kale', 'sess-bed-leek', 'sess-bed-mint']
    for (const sid of sids) { addSession(sid, sid); net.histories.set(sid, garden(sid)) }
    said.rows = []; ran.steps = []
    await rig.setColumnsNow(sids)
    const rows = await untilCurrent(sids)
    for (const [i, row] of rows.entries()) {
      expect(row, `${sids[i]} was current`).toBeDefined()
      expect(row, sids[i]).toMatchObject({ growthOwedRows: 360, growthSteps: 30, measurementVersion: 3 })
      expect(ran.steps.filter((s) => s === sids[i]), 'steps the line ran for it').toHaveLength(row.growthSteps!)
      // The waits are inside the growth, and the growth inside the open.
      expect(row.growthWaitMs).toBeGreaterThan(0)
      expect(row.growthWaitMs).toBeLessThanOrEqual(row.growthMs!)
      expect(row.growthMs).toBeLessThanOrEqual(row.currentMs!)
    }
    expect(rows.reduce((n, r) => n + r.growthSteps!, 0), 'all the steps of the page').toBe(ran.steps.length)
    // Turn about: a chat's 29 waits after its first step hold the other two chats' steps.
    expect(Math.min(...rows.map((r) => r.growthWaitMs!))).toBeGreaterThan(29 * 3)
    await rig.setColumns([])
  }, TEST_MS)

  it('a chat that owes no rows says nothing of growth', async () => {
    const sid = 'sess-bed-rue'
    addSession(sid, sid)
    net.histories.set(sid, garden(sid, 30))
    said.rows = []; ran.steps = []
    await rig.setColumnsNow([sid])
    const [row] = await untilCurrent([sid])
    expect(row, 'it was current').toBeDefined()
    expect(ran.steps).toEqual([])
    expect(Object.keys(row!).filter((k) => k.startsWith('growth'))).toEqual([])
    await rig.setColumns([])
  }, TEST_MS)
})
