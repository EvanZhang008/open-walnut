/**
 * A chat's panel draws for its own task, and its message box does not: the box is handed the same props while
 * they say the same (steady-props.ts), and a node the panel puts in it, the controls row or the note's band,
 * draws in its own place (composer-slots.tsx).
 *
 * 2026-12-29: a write of a chat's own task drew the box, and a new mode of its session drew it three times, for
 * three props the panel made anew at each of its draws. The second half holds what he sees: the row, the note and the "+" menu still follow
 * the session, though the box does not draw for them.
 *
 * Real SessionPanel and ChatInput under React (helpers/panel-rig.ts); invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { installPanelDom, click } from './helpers/panel-dom'
import { addSession, emit, resetNet, taskOf, type FakeSession } from './helpers/panel-net'
import { holdTimers, releaseTimers } from './helpers/panel-clock'
import { STEP_SPAN_MS, bodyRuns, type PanelRig } from './helpers/panel-rig'

vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-17T10:29:58.000Z') })
holdTimers(STEP_SPAN_MS)
installPanelDom()
const { loadPanelModules, mountPanelRig } = await import('./helpers/panel-rig')
await loadPanelModules()

const TEST_MS = 60_000
const SID = 'sess-bed-kale'
const PANEL = `home:${SID}`
let rig: PanelRig
let mine: FakeSession

beforeAll(async () => {
  resetNet()
  mine = addSession(SID, 'kale'); addSession('sess-bed-leek', 'leek')
  rig = await mountPanelRig({ columns: [SID] })
  await rig.rest()
}, TEST_MS)
afterAll(async () => { await rig?.unmount(); releaseTimers(); vi.useRealTimers() })

/** What `what` drew: the message box, and the panel itself (or the test would pass for a write nobody heard). */
async function draws(what: () => void): Promise<{ box: number; panel: boolean }> {
  rig.take()
  await rig.run(what)
  const got = rig.take()
  return { box: got.bodies.ChatInput ?? 0, panel: bodyRuns(got, PANEL) > 0 }
}
/** The session's record says something else now, and the panel reads it again. */
const record = (more: Record<string, unknown>) => draws(() => { mine.record = { ...mine.record, ...more }; emit('_ws:reconnected', {}) })
const taskSays = (more: Record<string, unknown>) => draws(() => emit('task:updated', { task: { ...taskOf(mine), ...more, updated_at: new Date().toISOString() } }))
const box = () => rig.panel(PANEL)!.querySelector('.chat-input-box')!
const textOf = (sel: string) => box().querySelector(sel)?.textContent ?? null

describe('a chat\'s own task or session changes: its panel draws, its message box does not', () => {
  it('the task\'s phase, and its title', async () => {
    expect(await taskSays({ phase: 'NEED_ACTION' })).toEqual({ box: 0, panel: true })
    expect(await taskSays({ phase: 'NEED_ACTION', title: 'Water the kale bed twice' })).toEqual({ box: 0, panel: true })
  }, TEST_MS)

  it('the permission mode: the row shows the new one', async () => {
    expect(textOf('[data-control-id="mode"]')).toContain('Default')
    expect(await record({ mode: 'plan' })).toEqual({ box: 0, panel: true })
    expect(textOf('[data-control-id="mode"]')).toContain('Plan')
  }, TEST_MS)

  it('the "+" menu, open: its Reply style follows the session', async () => {
    await rig.run(() => click(box().querySelector('.chat-plus-btn')!))
    const row = () => rig.host.ownerDocument.querySelector('[data-add-control="output"][role="menuitem"]')?.textContent
    expect(row()).toBe('Reply style: Rich')
    await record({ output_mode: 'markdown' })
    expect(row()).toBe('Reply style: Markdown')
    await rig.run(() => click(box().querySelector('.chat-plus-btn')!))
  }, TEST_MS)

  it('a note written elsewhere: its band stands over the box, and follows its words', async () => {
    expect(textOf('.session-notes')).toBeNull()
    await record({ human_note: 'mulch on Friday' })
    expect(textOf('.session-notes')).toContain('mulch on Friday')
    expect(await record({ human_note: 'mulch on Sunday' })).toEqual({ box: 0, panel: true })
    expect(textOf('.session-notes')).toContain('mulch on Sunday')
  }, TEST_MS)
})
