/**
 * A message written while the session compacts says at once that it waits for the compaction
 * (web SessionChatHistory.tsx compactingNow, experiment compaction_hold_note). 2026-12-11: four of
 * his lines waited 67 to 165 s behind a 161 s auto-compaction with nothing under them.
 *
 * Real pipeline: the mock CLI streams an auto-compaction (`compaction-test:25:1000`), held open behind
 * a gate file the spec opens once it has checked the note, and queues a user line that lands
 * meanwhile, naming it `queued` as Claude Code does. The gate keeps the compaction in flight however
 * slowly the page opens (compaction-one-row.spec.ts saw only the finished turn, 2026-12-12).
 */
import { test, expect, type Page, type APIRequestContext } from '@playwright/test'
import fs from 'node:fs/promises'
import { sessionComposer } from './session-composer'
import { holdServerFlags } from './server-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { gateFiles } from './gate-files'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)

const SHOTS = process.env.COMPACTION_HOLD_SHOTS ?? 'test-results/compaction-hold-note'
const NOTE = 'The session is compacting its context'
const gates = gateFiles(`${process.pid}-${Date.now()}`, 'compaction-hold-note')

async function sendViaRpc(page: Page, method: string, payload: Record<string, unknown>): Promise<void> {
  await page.evaluate(async ({ method, payload }) => {
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${proto}://${window.location.host}/ws`)
    await new Promise<void>((resolve, reject) => { ws.onopen = () => resolve(); ws.onerror = () => reject(new Error('ws failed')) })
    const id = `pw-hold-${Math.random().toString(36).slice(2)}`
    ws.send(JSON.stringify({ type: 'req', id, method, payload }))
    await new Promise<void>((resolve) => {
      ws.onmessage = (ev) => { try { const p = JSON.parse(ev.data as string); if (p.type === 'res' && p.id === id) resolve() } catch { /* ignore */ } }
      setTimeout(resolve, 3000)
    })
    ws.close()
  }, { method, payload })
}

async function waitForSessionId(request: APIRequestContext, taskId: string): Promise<string> {
  for (let i = 0; i < 80; i++) {
    const res = await request.get(`/api/sessions/task/${taskId}`)
    if (res.ok()) {
      const sid = ((await res.json()) as { sessions?: Array<{ claudeSessionId: string }> }).sessions?.[0]?.claudeSessionId
      if (sid) return sid
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`no session appeared for task ${taskId}`)
}

test('a message written while the session compacts says it waits for the compaction, until it ends', async ({ page, request }) => {
  test.setTimeout(240_000)
  await fs.mkdir(SHOTS, { recursive: true })
  // Held, so no other worker turns it off meanwhile.
  const restoreFlags = await holdServerFlags(request, (await discoverBrowserFixture(TEST_PORT)).walnutHome, { compaction_hold_note: true })
  try {
  const created = await request.post('/api/tasks', { data: { title: 'Compaction hold note', project: 'Walnut' } })
  expect(created.ok()).toBe(true)
  const taskId = ((await created.json()) as { task: { id: string } }).task.id

  const gate = await gates.make('boundary')
  await page.goto('/')
  await sendViaRpc(page, 'session:start', { taskId, project: 'Walnut', message: `compaction-test:25:1000 gate:${gate}` })
  const sid = await waitForSessionId(request, taskId)

  // Open the task from the list, as he does.
  const task = page.locator(`.todo-panel-item[data-task-id="${taskId}"]`)
  await expect(async () => {
    await page.locator('.todo-search-input').fill(taskId)
    await expect(task).toBeVisible({ timeout: 3_000 })
  }).toPass({ timeout: 30_000 })
  await task.locator('.todo-item-title').click()
  const panel = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
  await expect(panel).toBeVisible({ timeout: 20_000 })
  await expect(panel.locator('.session-history')).toContainText(/compacting the context|Compacting context/, { timeout: 25_000 })

  const input = sessionComposer(panel).first()
  await input.click()
  await input.fill('why such a large gap?')
  const sentAt = Date.now()
  await input.press('Enter')

  // The note is under his bubble within a few seconds, not after a minute.
  const note = panel.getByText(NOTE)
  await expect(note).toBeVisible({ timeout: 8_000 })
  const shownAfterMs = Date.now() - sentAt
  console.log(`compaction hold note shown ${shownAfterMs} ms after the send`)
  // Only the compaction says why: no "not sent yet" note with a Send now that cannot help.
  await expect(panel.getByRole('button', { name: 'Send now' })).toHaveCount(0)
  await panel.screenshot({ path: `${SHOTS}/note-while-compacting.png` })

  // The compaction ends: the note goes, and the message is read.
  gates.open(gate)
  const endsAt = Date.now()
  await expect(panel.locator('.session-history')).toContainText('Context compacted', { timeout: 90_000 })
  console.log(`compaction outcome row shown ${Date.now() - endsAt} ms after its gate opened`)
  await expect(note).toHaveCount(0, { timeout: 10_000 })
  await panel.screenshot({ path: `${SHOTS}/after-compaction.png` })
  } finally { gates.clear(); await restoreFlags(request) }
})
