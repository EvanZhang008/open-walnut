/**
 * A streamed word draws no shut fold's line again.
 *
 * A chat draws its history on each streamed word, and hands every fold of a finished turn its steps
 * and its failure count as new objects. The fold's line says none of that while it is shut: how
 * long the turn worked, how many steps, how many failed, each a plain value (TurnFolds.tsx
 * ProcessFoldLine). Drawn for the objects, a chat read back through its history drew eighty lines,
 * each with its chevron, for every word, also in the task that mounts another page
 * (tests/e2e/browser/page-switch-working-draws.ts counts that task).
 *
 * Counted with real React on a real chat (helpers/panel-rig.ts), for any number of turns. The fold
 * still opens on its newest steps, and its line still changes with what it says.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { countBodyRuns } from './helpers/commit-read'
import { installPanelDom } from './helpers/panel-dom'
import { addSession, emit, net, resetNet, type FakeRow } from './helpers/panel-net'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import type { PanelRig } from './helpers/panel-rig'

const CHAT = 'sess-garden-folds'
const TURNS = 7

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T10:29:58.000Z') })
// Before react-dom is imported, which the rig's own file does (helpers/commit-read.ts).
const bodies = countBodyRuns()
const { loadPanelModules, mountPanelRig, STEP_SPAN_MS } = await import('./helpers/panel-rig')
holdTimers(STEP_SPAN_MS)
installPanelDom()
await loadPanelModules()

let rig: PanelRig
const at = (minute: number) => new Date(Date.UTC(2026, 11, 17, 9, minute)).toISOString()

beforeAll(async () => {
  resetNet()
  addSession(CHAT, 'tomato')
  net.histories.set(CHAT, Array.from({ length: TURNS }, (_, n): FakeRow[] => [
    { role: 'user', msgId: `ask-${n}`, timestamp: at(n * 3), text: `Is bed ${n + 1} watered?` },
    { role: 'assistant', msgId: `look-${n}`, timestamp: at(n * 3 + 1), text: '', tools: [{ name: 'Bash', input: { command: `gauge bed-${n}` }, toolUseId: `gauge-${n}`, result: 'dry' }] },
    { role: 'assistant', msgId: `say-${n}`, timestamp: at(n * 3 + 2), text: `Bed ${n + 1} is dry.` },
  ]).flat())
  rig = await mountPanelRig({ columns: [CHAT] })
})

afterAll(async () => {
  await rig?.unmount()
  bodies.stop()
  releaseTimers()
  vi.useRealTimers()
})

const folds = () => [...rig.panel(`home:${CHAT}`)!.querySelectorAll('[data-fold-id]')] as HTMLElement[]
const word = (text: string) => rig.run(() => { emit('session:text-delta', { sessionId: CHAT, delta: text, msgId: 'say-live' }) })

it('words streamed into a chat of finished turns draw none of its shut folds\' lines', async () => {
  expect(folds(), 'each finished turn folds its steps').toHaveLength(TURNS)
  // The first word starts the turn; the words after it are the ones counted.
  await word('The beds ')
  bodies.take()
  for (const text of ['by the shed ', 'need water ', 'today.']) await word(text)
  const { all } = bodies.take()
  console.log(`FOLD-LINES ${JSON.stringify({ history: all.SessionChatHistory ?? 0, folds: all.ProcessFoldRow ?? 0, lines: all.FoldRow ?? 0 })}`)
  expect(all.SessionChatHistory ?? 0, 'the words reached the chat').toBeGreaterThanOrEqual(3)
  expect(all.FoldRow ?? 0, 'fold lines drawn for the words').toBe(0)
}, 120_000)

it('a fold that was shut while words came opens on its steps, and only its own line draws', async () => {
  const fold = folds()[2]!
  expect(fold.querySelector('.process-fold-body')).toBeNull()
  bodies.take()
  await rig.run(() => { fold.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
  expect(fold.getAttribute('data-open')).toBe('true')
  expect(fold.querySelector('.process-fold-body')!.textContent, 'the step it holds').toContain('gauge bed-2')
  expect(bodies.take().all.FoldRow, 'lines drawn for the press').toBe(1)
}, 120_000)
