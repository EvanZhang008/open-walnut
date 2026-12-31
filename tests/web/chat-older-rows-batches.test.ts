/**
 * A chat opened on a long talk draws the rows above its first ones in few batches.
 *
 * Its first rows come at once, the older ones a batch a frame (SessionChatHistory.tsx
 * WINDOW_STEP_ROWS). Every batch that puts rows on the page renders and lays out the whole chat
 * again, whatever it brings (the folds already there are drawn once more; which part costs most is
 * not profiled), so many small batches cost more than fewer large ones.
 * 2026-12-28, measured on a talk of forty messages a turn, most of them words: the words of a turn
 * stand in the open from the first batch that reaches them (they waited in a shut fold for the
 * whole turn before), so 30 batches drew rows where 12 had, and the last row came 0.5 to 2 s later.
 *
 * What is counted is batches and draws, never a time: how many batches changed what is on the page,
 * how often a fold was drawn, and that no batch brings more than half a turn's rows (a whole turn
 * is what one brought before). The bound of 20 batches is a line between the 15 this draws and the
 * 30 a dozen rows a batch drew, not a measured cost. Real: SessionPanel and SessionChatHistory on a DOM (helpers/panel-rig.ts).
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { countBodyRuns } from './helpers/commit-read'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom } from './helpers/panel-dom'
import { addSession, net, resetNet, type FakeRow } from './helpers/panel-net'
import { advance, holdTimers, releaseTimers } from './helpers/panel-clock'
import type { PanelRig } from './helpers/panel-rig'
import { act } from '../../web/node_modules/react/index.js'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-01T09:29:58.000Z') })
// Before react-dom loads (the rig brings it): it looks for the listener once.
const runs = countBodyRuns()
const { loadPanelModules, mountPanelRig, STEP_SPAN_MS } = await import('./helpers/panel-rig')
holdTimers(STEP_SPAN_MS)
installPanelDom()
await loadPanelModules()

const TEST_MS = 240_000
const SID = 'sess-garden-long'
const TURN = 40
/** Twelve turns; the chat draws the newest ten by itself. */
const ROWS = 12 * TURN
const OLDEST_DRAWN = ROWS - 10 * TURN
const at = (k: number) => new Date(Date.parse('2026-04-01T08:00:00.000Z') + k * 1000).toISOString()
/** Lines that go on to a call, and lines that go on to none: the second stand in the open, the first in the folds between them. A turn ends in words. */
const calls = (k: number) => k % TURN !== 0 && k % TURN !== TURN - 1 && (k * 7) % 16 < 7
const toolsOf = (k: number): Pick<FakeRow, 'tools'> => calls(k) ? { tools: [{ name: 'Read', toolUseId: `read-${k}`, input: { file_path: `/garden/bed-${k}.txt` }, result: 'Weeds.' }] } : {}
const said = (k: number) => k % TURN === 0 ? `What does bed ${k / TURN} need?` : `Step ${k}: pull the weeds by hand. ${'and carry them to the heap by the gate '.repeat((k * 7) % 16)}`

let rig: PanelRig
beforeAll(async () => {
  resetNet()
  rig = await mountPanelRig({ columns: [] })
}, TEST_MS)
afterAll(async () => {
  runs.stop()
  await rig?.unmount()
  releaseTimers()
  vi.useRealTimers()
})

it('the older rows of a talk of words come in few batches, none larger than half a turn', async () => {
  addSession(SID, SID)
  net.histories.set(SID, Array.from({ length: ROWS }, (_, k): FakeRow => ({ role: k % TURN === 0 ? 'user' : 'assistant', msgId: `${SID}-m${k}`, timestamp: at(k), text: said(k), rawText: said(k), ...toolsOf(k) })))
  /** The rows in the open after each batch, the first ones first. */
  const drawn: string[][] = []
  await rig.setColumnsNow([SID])
  runs.take()
  let folds = 0
  for (let ms = 0; ms < 8_000 && drawn.at(-1)?.[0] !== `${SID}-m${OLDEST_DRAWN}`; ms++) {
    await act(async () => { await advance(1) })
    folds += runs.take().all.ProcessFoldRow ?? 0
    const rows = [...rig.panel(`home:${SID}`)?.querySelectorAll('.session-history [data-message-id]') ?? []].map((el) => el.getAttribute('data-message-id')!)
    if (rows.length > 0 && String(rows) !== String(drawn.at(-1))) drawn.push(rows)
  }
  const batches = drawn.slice(1).map((rows, i) => rows.length - drawn[i]!.length)
  const lines = rig.panel(`home:${SID}`)!.querySelectorAll('.session-history [data-testid="turn-fold"]').length
  const read = `batches ${batches.length} (rows in the open each: ${batches.join(' ')}), folds drawn ${folds} times for ${lines} folds`
  console.log(`[older rows] ${read}`)
  expect(drawn[0]!.length, 'the first rows come alone').toBeLessThan(TURN)
  expect(drawn.at(-1)![0], 'and all ten turns in the end').toBe(`${SID}-m${OLDEST_DRAWN}`)
  expect(batches.length, read).toBeLessThanOrEqual(20)
  expect(folds / lines, read).toBeLessThanOrEqual(12)
  expect(Math.max(...batches), read).toBeLessThanOrEqual(TURN / 2)
}, TEST_MS)
