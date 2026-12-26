/**
 * What a chat shows at its end is the same while its window has drawn its newest rows alone as once
 * it has drawn them all: nothing there may ask the page for an older row (SessionChatHistory.tsx).
 *
 * The outline's rail takes a backing when a row of its chat wears a question's bar. It asked for such
 * a row in the page, so a chat whose question stood above its first rows came up with the look of a
 * chat without one, and changed it under the reader when the window reached the question.
 *
 * Real: SessionPanel, SessionChatHistory and the line of steps, on a DOM (helpers/panel-rig.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))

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
const at = (k: number) => new Date(T0 + k * 1000).toISOString()
const ROWS = 400

/** 400 rows: ten turns of an ask and 39 answers. */
const garden = (sid: string): FakeRow[] => Array.from({ length: ROWS }, (_, k) => {
  const text = k % 40 === 0 ? `What does bed ${k / 40} need?` : `Step ${k}: pull the weeds by hand.`
  return { role: k % 40 === 0 ? 'user' : 'assistant', msgId: `${sid}-m${k}`, timestamp: at(k), text, rawText: text }
})

let rig: PanelRig
beforeAll(async () => {
  resetNet()
  rig = await mountPanelRig({ columns: [] })
}, TEST_MS)
afterAll(async () => {
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

/** Opens the chat and reads `look` at every ms until all its rows are drawn: rows drawn, and the look. */
async function looksWhileItGrows(sid: string, look: (panel: HTMLElement) => string | null): Promise<Array<{ first: number; look: string }>> {
  const seen: Array<{ first: number; look: string }> = []
  await rig.setColumnsNow([sid])
  for (let ms = 0; ms < 8_000 && seen.at(-1)?.first !== 0; ms++) {
    await act(async () => { await advance(1) })
    const panel = rig.panel(`home:${sid}`)
    const says = panel && look(panel)
    const top = panel?.querySelector('[data-message-id]')?.getAttribute('data-message-id')
    if (says && top) seen.push({ first: Number(top.slice(`${sid}-m`.length)), look: says })
  }
  await rig.setColumns([])
  return seen
}

describe("a chat's look at its end does not wait for its older rows", () => {
  // Every question put away: the question map goes, and the outline of the pins takes its corner.
  it.each([
    ['a question above the first rows drawn', 200, 'over bars'],
    ['a question among the first rows drawn', 360, 'over bars'],
    ['no question', null, 'plain'],
  ])("the outline's rail: %s", async (_name, asked, want) => {
    const sid = `sess-rail-${asked ?? 'none'}`
    const pin = { msgId: `${sid}-m390`, label: 'Step 390', role: 'assistant', timestamp: at(390), pinnedAt: at(500) }
    addSession(sid, sid).record = {
      pinnedMessages: [pin],
      ...(asked === null ? {} : {
        threadAnchors: [{ msgId: `${sid}-m${asked}`, parent: `${sid}-m${asked - 5}`, source: 'selection', at: at(asked) }],
        threadMeta: [{ headId: `${sid}-m${asked}`, status: 'resolved', hidden: true, updatedAt: at(asked) }],
      }),
    }
    net.histories.set(sid, garden(sid))
    const seen = await looksWhileItGrows(sid, (panel) => {
      const toc = panel.querySelector('.session-toc')
      return toc && (toc.classList.contains('is-over-bars') ? 'over bars' : 'plain')
    })
    // Read with the newest rows alone, and with every row.
    expect(seen[0]!.first, 'the first rows drawn are the newest').toBeGreaterThan(300)
    expect(seen.at(-1)!.first, 'and at last all of them').toBe(0)
    expect([...new Set(seen.map((s) => s.look))]).toEqual([want])
  }, TEST_MS)
})
