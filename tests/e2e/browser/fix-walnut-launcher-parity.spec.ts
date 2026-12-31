/**
 * "Fix Walnut" → the launch must follow the SAME launcher settings as a regular
 * quick session.
 *
 * The entry point must not hardcode pinTier:'focus' or reset the model to Auto:
 * that would ignore the launcher default and the checkout dir's remembered model,
 * unlike every other quick-session launch. It skips the path picker, so it must
 * seed the launcher defaults itself (freshLauncherMeta + per-dir launch memory).
 * Repairs have no tier rule of their own, so they stay consistent with other launches.
 *
 * The chat spot is the Ask Walnut slot, so "Fix Walnut" is a row in that slot's
 * ≡ drawer and it opens a pre-armed DRAFT COLUMN. This spec pins the payload
 * (intent + launcher tier) and where the task lands.
 *
 * Drives the real UI (≡ → row click → type → Enter) and asserts on the
 * quick-start payload + the focus API (the same source the tiers render from).
 */

import { test, expect } from '@playwright/test'
import { openAskWalnutDrawer, openChatOnLoad } from './draft-helpers'
import { expectTaskInTier } from './draft-outcome-helpers'

const API = `http://localhost:${process.env.PW_TEST_PORT ?? 3457}`

test('fix walnut inherits the launcher tier instead of carrying its own', async ({ page }) => {
  // Nothing to seed: the launcher tier is not sticky, so the value the repair
  // must inherit is the plain default (DEFAULT_META.pinTier). That default is
  // Focus (the draft column has no tier row and every new task lands there), so
  // this assertion cannot tell "inherited" from "hardcoded to focus" by value
  // alone. What it pins is that the repair
  // sends the launcher's meta at all (a real `pinTier`, not an omitted field the
  // server would fill with ITS default) and that the task lands where the
  // launcher's default says. The model half of the parity (folder launch memory,
  // not a forced Auto) is covered by the draft launch-memory specs.
  // The repair entry ("Fix Walnut") lives in the Ask Walnut drawer; the
  // shared fixture boots with the chat closed (it remembers a closed chat).
  await openChatOnLoad(page)
  await page.goto('/')

  const drawer = await openAskWalnutDrawer(page)
  const chip = drawer.getByRole('button', { name: /fix walnut/i })
  await expect(chip).toBeVisible({ timeout: 15_000 })
  await chip.click()

  // The pre-armed draft column confirms the repair compose opened (and that no
  // path picker did). Scoped to the session strip: the slot can hold a
  // `.draft-session-panel` of its own and sits earlier in the DOM.
  const draft = page.locator('.main-page-session-column .draft-session-panel').first()
  await expect(draft).toBeVisible({ timeout: 10_000 })

  // Capture the launch payload: the repair skips the picker, so the frontend must
  // still send the launcher defaults, including the default tier.
  const launchRequest = page.waitForRequest(req =>
    req.url().includes('/api/sessions/quick-start') && req.method() === 'POST')

  const report = `sticky tier parity probe ${Date.now()}`
  const input = draft.locator('.chat-input-textarea')
  await input.click()
  await input.fill(report)
  await input.press('Enter')

  const payload = (await launchRequest).postDataJSON() as {
    intent?: string
    taskMeta?: { pinTier?: string | null }
  }
  expect(payload.intent).toBe('fix-walnut')
  expect('pinTier' in (payload.taskMeta ?? {}), 'the launcher meta rides the repair launch').toBe(true)
  expect(payload.taskMeta?.pinTier).toBe('focus')

  // Find the task the launch created. Title is server-built as "Fix Walnut: <report>".
  const titleNeedle = report.slice(0, 40)
  const findTask = async (): Promise<{ id: string } | null> => {
    const res = await fetch(`${API}/api/tasks?limit=200`)
    if (!res.ok) return null
    const body = (await res.json()) as { tasks?: Array<{ id: string; title?: string; project?: string }> }
    return body.tasks?.find(t => t.project === 'Walnut' && t.title?.includes(titleNeedle)) ?? null
  }
  await expect.poll(findTask, { timeout: 20_000, message: 'fix-walnut task was never created' })
    .not.toBeNull()
  const taskId = (await findTask())!.id

  // The focus API is exactly what the tier UI renders from: the task must land in
  // the launcher's default tier (Focus).
  await expectTaskInTier(page, taskId, 'focus')

  await page.screenshot({ path: '/tmp/fix-walnut-parity/default-tier.png', fullPage: true })
})
