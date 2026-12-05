/**
 * Playwright browser test (WebKit, the Mac app's engine): a session the model's safeguards refuse
 * moves to another model by itself at the first refusal, and its chat says which model and why. That model
 * is for the turn it was switched in for (2026-11-16, model-restore.ts): once the switched model has
 * answered, the session goes back to its own model and says so.
 *
 * Reported 2026-11-11: "API Error: Opus 5.5's safeguards flagged this message" came back turn after
 * turn and the session stayed stuck until the user typed /model. The fixture's mock CLI refuses
 * every line after "safeguard-refuse-unless:opus" in Claude Code 2.1.322's own stream shape until
 * its model contains "opus" (tests/providers/mock-claude.mjs); everything else is the real app and
 * server (src/core/sessions/safeguard-switch.ts).
 */
import fs from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { discoverFixtureRoot, draftComposer, draftSend, loadHome, openDraftOnCwd } from './draft-helpers'

const SCREENSHOT_DIR = '/tmp/safeguard-switch'

test.use({ viewport: { width: 1280, height: 860 } })
test.describe.configure({ timeout: 120_000 })

let fixtureRoot = ''
test.beforeAll(async () => {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true })
  fixtureRoot = await discoverFixtureRoot()
})

test('a refused turn: Walnut switches the model, says so in the chat, and the new model answers', async ({ page }) => {
  await loadHome(page)
  const panel = await openDraftOnCwd(page, `${fixtureRoot}/projects/walnut`, { engine: 'Claude' })
  await draftComposer(page).fill('safeguard-refuse-unless:opus please finish the flag registry')
  const launch = page.waitForRequest((req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/sessions/quick-start')
  await draftSend(panel).click()
  const { sessionId } = (await launch).postDataJSON() as { sessionId: string }
  const session = page.locator(`.session-panel[data-session-id="${sessionId}"]`)
  await expect(session).toBeVisible({ timeout: 30_000 })
  const currentModel = async () => {
    const r = await page.request.get(`/api/v1/sessions/${sessionId}/model-options`)
    return ((await r.json()) as { current?: string | null }).current ?? ''
  }

  // The refusal: Claude Code's own error line, and Walnut moves the session at once (2026-12-05: a
  // session refused once sat there, since nobody sent the second message the switch waited for).
  await expect(session.getByText(/safeguards flagged this message/).first()).toBeVisible({ timeout: 30_000 })
  await page.screenshot({ path: `${SCREENSHOT_DIR}/01-refusal.png` })
  await expect(session.getByText(/Walnut switched this session from .+ to Opus/).first()).toBeVisible({ timeout: 45_000 })
  await page.screenshot({ path: `${SCREENSHOT_DIR}/02-switched.png` })

  // Opus answers the resent words: that turn ends clean on Opus (the switch back follows only a
  // clean turn on the model it switched to), and the session says it is back on its own model.
  await expect(session.getByText(/Walnut moved this session back to .+: \S*opus\S* was for one turn only/i).first()).toBeVisible({ timeout: 45_000 })
  await expect(session.getByText(/please finish the flag registry/).first()).toBeVisible()
  await page.screenshot({ path: `${SCREENSHOT_DIR}/03-answered.png` })
  // Its record follows: back on the session's own model, not Opus. It never picked one, so the switch
  // back asks for the engine's default (the menu's Default row, model-restore.ts ENGINE_DEFAULT_MODEL),
  // or the model the CLI reports for it; either way not Opus. (Its own model is not read up front:
  // the switch starts with the first refusal, so any early read may already see Opus.)
  await expect.poll(currentModel, { timeout: 45_000 }).toMatch(/^(?!.*opus).+$/i)
})
