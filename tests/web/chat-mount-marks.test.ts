/**
 * What a chat marks in its first draw stays marked: a mount clears nothing.
 *
 * The chat has one list of what starts over when it is moved to another session
 * (web/src/components/sessions/SessionChatHistory.tsx). It ran at every mount as well, from an effect, so
 * after the first draw and its layout effects. That was harmless while the first draw was empty. With the
 * rows and the live reply the page holds in it, the mark of the row the running turn starts at was set in
 * that commit and then cleared: an older question passed for this turn's, and a running chat whose own
 * question had not reached the transcript yet showed the reply with no question above it, and did not
 * read again.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

/** The row each look at the live blocks took the running turn to start at. */
const marks = vi.hoisted(() => [] as number[])
vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/stream/render-filter', async (real) => {
  const filter = await real<typeof import('../../web/src/stream/render-filter')>()
  return { ...filter, computeRenderFilter: (input: Parameters<typeof filter.computeRenderFilter>[0]) => { marks.push(input.watermark); return filter.computeRenderFilter(input) } }
})

import { installPanelDom } from './helpers/panel-dom'
import { addSession, emit, net, type FakeRow } from './helpers/panel-net'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import type { PanelRig } from './helpers/panel-rig'

const HOME = 'sess-orchard-home'
const NODE = 'sess-orchard-node'
const ASKED = 'Check the pump again.'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T10:29:58.000Z') })
const { loadPanelModules, mountPanelRig, STEP_SPAN_MS } = await import('./helpers/panel-rig')
holdTimers(STEP_SPAN_MS)
installPanelDom()
await loadPanelModules()
const { seedSessionStatus } = await import('../../web/src/stores/session-status-store')

let rig: PanelRig
beforeAll(async () => {
  addSession(HOME, 'reed')
  rig = await mountPanelRig({ columns: [HOME] })
}, 120_000)
afterAll(async () => { net.hold = null; await rig?.unmount(); releaseTimers(); vi.useRealTimers() })

const row = (i: number, role: string, text: string, agoMs: number): FakeRow => ({ role, msgId: `${NODE}-m${i}`, timestamp: new Date(Date.now() - agoMs).toISOString(), text })

it('a running chat opened again before its question reached the transcript reads once more, and shows the question', async () => {
  const node = addSession(NODE, 'lily')
  node.record = { process_status: 'running', work_status: 'in_progress' }
  seedSessionStatus({ claudeSessionId: NODE, process_status: 'running' } as never, 'rest:session')
  const before = [row(0, 'user', 'Is the pond full?', 3_600_000), row(1, 'assistant', 'It was half full.', 3_500_000)]
  net.histories.set(NODE, before)
  await rig.go(`/org?node=${NODE}`)
  await rig.go('/')
  // The turn starts while the chat is away: the page hears its reply, and holds rows without its question.
  await rig.run(() => { emit('session:text-delta', { sessionId: NODE, delta: 'The pump is checked.', msgId: 'live-1' }) })

  let reads = 0
  net.hold = (url) => {
    // The open's own read still finds the transcript without the question; it is there for the next one.
    if (url.includes(`/${NODE}/history`) && ++reads > 1) net.histories.set(NODE, [...before, row(2, 'user', ASKED, 60_000)])
    return undefined
  }
  marks.length = 0
  await rig.go(`/org?node=${NODE}`)
  net.hold = null

  const chat = rig.panel(`org:${NODE}`)!.querySelector('.session-history')!.textContent!
  expect(chat, 'the reply so far').toContain('The pump is checked.')
  expect(marks.at(-1), 'the row the running turn starts at: below the rows held').toBe(2)
  expect(reads, 'reads of the history: the open\'s own, and the one for the question').toBe(2)
  expect(chat.split(ASKED).length - 1, 'times the question is shown').toBe(1)
}, 120_000)
