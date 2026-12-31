import { bunRuntime } from '../../helpers/bun-runtime.js'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import fs from 'node:fs/promises'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { reservePort } from './fixture-port'
import { AGENTS, NEW_NAME, OLD_LABEL, exampleA, exampleADone, exampleB, exampleC, writeExample } from './agents-follow-card-data'

/**
 * Settings > Phones & Cloud's "Agent move progress" card, end to end in a real browser, on its own server
 * (agents-follow-card-server.ts) whose home holds the switch and its follow record of the design's examples:
 *
 *   1. Example A in progress: one row under "Your Walnut runs on", its summary and one amber status; Details opens
 *      the dialog with every agent in order. The record moves on to done while the dialog is open: the card reads
 *      it within one 5 s poll, and Open agent opens that agent's task on Home and closes the dialog.
 *   2. Example B: all moved, the records four ways; "What stayed (2)" unfolds its two pieces.
 *   3. Example C: every outcome, a red page status, each row's status in order.
 *   4. The experiment switchable_leader off (its own switch in Settings > Experimental): no card.
 *
 * Navigation by real clicks after the first load. Screenshots go to $WALNUT_TASK_DIR/shots/agents-follow.
 */

const SHOTS = `${process.env.WALNUT_TASK_DIR ?? '/tmp'}/shots/agents-follow`
const POLL = { timeout: 20_000 }

interface Fixture { port: number; apiPort: number; home: string }

let child: ChildProcessWithoutNullStreams | null = null
let fixture: Fixture | null = null
let output = ''
/** This machine, as the card names it: on a Mac "This Mac", on any other runner the switch's name for it, never its host name. */
let here = ''

test.setTimeout(240_000)
test.describe.configure({ mode: 'serial' })
test.use({ viewport: { width: 1280, height: 860 } })

function waitForReady(): Promise<Fixture> {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error(`Agents follow fixture did not start\n${output.slice(-8000)}`)), 180_000)
    const timer = setInterval(() => {
      const match = /AGENTS_FOLLOW_READY (\{.*\})/.exec(output)
      if (match) {
        clearInterval(timer)
        clearTimeout(deadline)
        resolve(JSON.parse(match[1]!) as Fixture)
      } else if (child?.exitCode !== null && child?.exitCode !== undefined) {
        clearInterval(timer)
        clearTimeout(deadline)
        reject(new Error(`Agents follow fixture exited early (${child.exitCode})\n${output.slice(-8000)}`))
      }
    }, 250)
  })
}

const base = () => `http://127.0.0.1:${fixture!.port}`
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()
/** The card's words with plain spaces (it keeps a time with its AM/PM, and a number with its noun). */
const words = async (l: Locator) => ((await l.textContent()) ?? '').replace(/\u00a0/g, ' ')
const shot = async (l: Locator, name: string) => {
  await fs.mkdir(SHOTS, { recursive: true })
  // Settings mounts a tab's pane again as its landing tab settles: a shot taken across that remount finds its element
  // gone, so it is taken again on the pane that stays.
  for (let i = 0; ; i++) {
    try {
      await l.screenshot({ path: `${SHOTS}/${name}.png`, scale: 'css' })
      return
    } catch (err) {
      if (i >= 2 || !String(err).includes('not attached')) throw err
    }
  }
}

const card = (page: Page) => page.getByTestId('agents-follow')
const row = (page: Page) => page.getByTestId('agents-follow-row')
const dialog = (page: Page) => page.getByTestId('agents-follow-dialog')
const agentRow = (page: Page, id: string) => dialog(page).locator(`[data-testid="agents-follow-agent"][data-task="${id}"]`)

async function openSettings(page: Page): Promise<void> {
  await page.getByRole('link', { name: /settings/i }).first().click()
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible({ timeout: 30_000 })
}

async function openPhonesCloud(page: Page): Promise<void> {
  await openSettings(page)
  const nav = page.getByTestId('settings-nav-devices')
  await nav.click()
  await expect(nav).toHaveAttribute('aria-current', 'page')
}

/** The switch's line: "<old machine's label> to <this machine>, today 9:00 PM" (a run just after midnight: yesterday). */
const which = () => new RegExp(`^${OLD_LABEL} to ${here}, (today|yesterday) \\d{1,2}:\\d{2} [AP]M · `)

test.beforeAll(async () => {
  test.setTimeout(240_000)
  const port = await reservePort()
  child = spawn(bunRuntime(), ['tests/e2e/browser/agents-follow-card-server.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, PW_AGENTS_FOLLOW_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (chunk) => { output = `${output}${String(chunk)}`.slice(-20_000) })
  child.stderr.on('data', (chunk) => { output = `${output}${String(chunk)}`.slice(-20_000) })
  fixture = await waitForReady()
})

test.afterAll(async () => {
  if (!child) return
  child.kill('SIGTERM')
  await new Promise((resolve) => setTimeout(resolve, 2000))
  if (child.exitCode === null) child.kill('SIGKILL')
})

test('example A: one row in progress, Details lists every agent, the done record comes in, Open agent opens the task', async ({ page }) => {
  const at = minutesAgo(8)
  await writeExample(fixture!.home, exampleA(at))
  const answer = await (await page.request.get(`${base()}/api/leader/agents-follow`)).json() as { here: { mac: boolean; name: string } }
  here = answer.here.mac ? 'This Mac' : NEW_NAME
  // The system's host name never shows (a container's id on a Linux runner).
  expect(here).not.toBe(answer.here.name)

  await page.goto(`${base()}/`)
  await openPhonesCloud(page)

  // One row right under "Your Walnut runs on": the summary, one amber status, Details.
  await expect(row(page)).toBeVisible({ timeout: 30_000 })
  expect(await page.evaluate(() => document.querySelector('.pc-head [data-testid="walnut-servers"]')?.nextElementSibling?.getAttribute('data-testid'))).toBe('agents-follow')
  await expect(row(page).locator('.settings-row-label')).toHaveText('Agent move progress')
  const help = row(page).locator('.settings-row-help').first()
  await expect.poll(() => words(help)).toMatch(which())
  expect(await words(help)).toMatch(/· 1 of 6 moved, 1 not moved, 4 still to go$/)
  const status = row(page).locator('.wn-notice-status')
  await expect(status).toHaveCount(1)
  await expect(status).toHaveAttribute('data-tone', 'warn')
  await expect(status).toHaveText('1 not moved')
  await expect(card(page).locator('[data-testid="agents-follow-agent"]')).toHaveCount(0)
  await shot(card(page), 'a-in-progress-row')

  // Details: every agent, not moved first, then the ones still going in the record's order, then moved.
  await row(page).getByRole('button', { name: 'Details', exact: true }).click()
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page).getByRole('heading', { name: 'Agent move progress' })).toBeVisible()
  const agents = dialog(page).getByTestId('agents-follow-agent')
  await expect(agents).toHaveCount(6)
  await expect.poll(async () => (await agents.evaluateAll((els) => els.map((e) => e.getAttribute('data-task'))))).toEqual([
    AGENTS.walnutVp.id, AGENTS.research.id, AGENTS.calendar.id, AGENTS.homeVp.id, AGENTS.mail.id, AGENTS.finance.id,
  ])
  const vp = agentRow(page, AGENTS.walnutVp.id)
  expect(await words(vp.locator('.settings-row-help').first())).toBe(`1 try · Still answering on ${OLD_LABEL} · Refused before its old session was stopped: its model is not offered on ${here}`)
  await expect(vp.locator('.wn-notice-status')).toHaveText('Not moved')
  await expect(vp.getByRole('button', { name: 'Open agent' })).toBeVisible()
  expect(await words(agentRow(page, AGENTS.calendar.id).locator('.settings-row-help').first())).toBe('1 try · Waits for its current turn to end; a turn is never cut, so it moves right after')
  expect(await words(agentRow(page, AGENTS.homeVp.id).locator('.settings-row-help').first())).toBe(`1 try · Walnut restarted during the move; tries again in a minute, and after 3 tries it stays on ${OLD_LABEL}`)
  await expect(agentRow(page, AGENTS.mail.id).locator('.wn-notice-status')).toHaveText('Queued')
  await expect(agentRow(page, AGENTS.finance.id).locator('.wn-notice-status')).toHaveText('Moved')
  // Only the one that ended without moving can be opened.
  await expect(dialog(page).getByRole('button', { name: 'Open agent' })).toHaveCount(1)
  await shot(dialog(page), 'a-in-progress-dialog')

  // The move ends while the dialog is open: the next read (5 s) says so, in the dialog and on the page row.
  await writeExample(fixture!.home, exampleADone(at, minutesAgo(1)))
  const dialogSummary = dialog(page).locator('.settings-group-description')
  await expect.poll(() => words(dialogSummary), POLL).toMatch(new RegExp(`· Done at \\d{1,2}:\\d{2} [AP]M: 5 of 6 moved, Walnut VP still answering on ${OLD_LABEL}$`))
  await expect(dialog(page).getByTestId('agents-follow-agent').locator('.wn-notice-status', { hasText: /^Moved$/ })).toHaveCount(5)
  await shot(dialog(page), 'a-done-dialog')

  // Open agent: the dialog closes and the task opens on Home, selected in the task panel.
  await vp.getByRole('button', { name: 'Open agent' }).click()
  await expect(dialog(page)).toHaveCount(0)
  await expect.poll(() => new URL(page.url()).pathname).toBe('/')
  await expect(page.locator(`.todo-panel [data-task-id="${AGENTS.walnutVp.id}"]`)
    .and(page.locator('.task-focused, .todo-pinned-card-active'))).toHaveCount(1, { timeout: 15_000 })

  // Back in Settings, the page row says the move is done, with the one left named.
  await openPhonesCloud(page)
  await expect.poll(() => words(help), POLL).toMatch(new RegExp(`· Done at \\d{1,2}:\\d{2} [AP]M: 5 of 6 moved, Walnut VP still answering on ${OLD_LABEL}$`))
  await expect(status).toHaveText('1 not moved')
  await shot(card(page), 'a-done-row')
})

test('example B: all moved, the records four ways; What stayed (2) unfolds its two pieces', async ({ page }) => {
  await writeExample(fixture!.home, exampleB(minutesAgo(10), minutesAgo(2)))
  await page.goto(`${base()}/`)
  await openPhonesCloud(page)
  const help = row(page).locator('.settings-row-help').first()
  await expect.poll(() => words(help), POLL).toMatch(new RegExp(`· Done at \\d{1,2}:\\d{2} [AP]M: all 6 moved · Records: some stayed on ${OLD_LABEL} for 2, none came for 1, not known for 1$`))
  expect(await words(help)).toMatch(which())
  // Nothing left behind: no status, only Details.
  await expect(row(page).locator('.wn-notice-status')).toHaveCount(0)
  await shot(card(page), 'b-row')

  await row(page).getByRole('button', { name: 'Details', exact: true }).click()
  await expect(dialog(page).getByTestId('agents-follow-agent')).toHaveCount(6)
  const line = (id: string) => words(agentRow(page, id).locator('.settings-row-help').first())
  expect(await line(AGENTS.walnutVp.id)).toBe('1 try · Continues the old session · Records: all came, 4 memory files')
  expect(await line(AGENTS.calendar.id)).toBe(`1 try · Old session as text · Records: some stayed on ${OLD_LABEL}, 2 memory files came`)
  expect(await line(AGENTS.homeVp.id)).toBe(`2 tries · Continues the old session · Records: some stayed on ${OLD_LABEL} (scheduled tasks), 3 memory files came`)
  expect(await line(AGENTS.mail.id)).toBe(`1 try · Old session as text · Records: none came, ${OLD_LABEL} could not be reached during the move`)
  expect(await line(AGENTS.research.id)).toBe('1 try · Session and records: not known, the move’s record does not say')
  expect(await line(AGENTS.finance.id)).toBe('1 try · Old session as text · Records: all came, it had no memory files')
  await expect(dialog(page).getByRole('button', { name: 'Open agent' })).toHaveCount(0)

  // One fold, on the agent that left two pieces behind; it opens to list them.
  const fold = dialog(page).getByTestId('agents-follow-stayed')
  await expect(fold).toHaveCount(1)
  const calendarFold = agentRow(page, AGENTS.calendar.id).getByTestId('agents-follow-stayed')
  await expect(calendarFold).toHaveText('What stayed (2)')
  await expect(calendarFold).toHaveAttribute('aria-expanded', 'false')
  await shot(dialog(page), 'b-dialog')
  await calendarFold.click()
  await expect(calendarFold).toHaveAttribute('aria-expanded', 'true')
  const list = agentRow(page, AGENTS.calendar.id).getByTestId('agents-follow-stayed-list')
  await expect(list.locator('.settings-row-more-line')).toHaveText(['Memory file notes/trip.md', 'Plan calendar-cleanup.md'])
  await shot(dialog(page), 'b-dialog-what-stayed')

  // Escape closes it, and the focus is back on Details.
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
  await expect(row(page).getByRole('button', { name: 'Details', exact: true })).toBeFocused()
})

test('example C: every outcome, a red status on the page, each row in order', async ({ page }) => {
  await writeExample(fixture!.home, exampleC(minutesAgo(6)))
  await page.goto(`${base()}/`)
  await openPhonesCloud(page)
  const help = row(page).locator('.settings-row-help').first()
  await expect.poll(() => words(help), POLL).toMatch(/· 1 of 7 moved, 2 not moved, 1 not known, 1 still being checked, 2 needed no move$/)
  const status = row(page).locator('.wn-notice-status')
  await expect(status).toHaveAttribute('data-tone', 'error')
  expect(await words(status)).toBe('2 not moved, 1 not known')
  await shot(card(page), 'c-row')

  await row(page).getByRole('button', { name: 'Details', exact: true }).click()
  const agents = dialog(page).getByTestId('agents-follow-agent')
  await expect(agents).toHaveCount(7)
  const statuses = await agents.locator('.wn-notice-status').evaluateAll((els) => els.map((e) => `${e.textContent?.replace(/\u00a0/g, ' ')}|${e.getAttribute('data-tone')}`))
  expect(statuses).toEqual([
    'Not known|error', 'Not moved|warn', 'Not moved|warn', 'Checking|muted', 'Moved|ok', 'No move needed|muted', 'No move needed|muted',
  ])
  const line = (id: string) => words(agentRow(page, id).locator('.settings-row-help').first())
  expect(await line(AGENTS.mail.id)).toBe('Not tried · Its session could not be read in 3 rounds, a minute apart, so it is not known which machine it runs on')
  expect(await line(AGENTS.homeVp.id)).toBe(`1 try · Back on its old session on ${OLD_LABEL} · Its old session was stopped for the move, then the move failed: the task’s history could not be written on ${here}`)
  expect(await line(AGENTS.research.id)).toBe('Not tried yet · Its session could not be read (round 2 of 3, a minute apart); if round 3 fails too, it shows as Not known')
  expect(await line(AGENTS.notes.id)).toBe('Not tried · It has no session any more, so there was nothing to move')
  expect(await line(AGENTS.travel.id)).toBe(`Not tried · Its session runs on Studio Mac, not ${OLD_LABEL}, so it stays there`)
  // Every one that ended without moving can be opened: not known, not moved twice, no move needed twice.
  await expect(dialog(page).getByRole('button', { name: 'Open agent' })).toHaveCount(5)
  await shot(dialog(page), 'c-dialog')
  await dialog(page).getByTestId('agents-follow-dialog-close').click()
  await expect(dialog(page)).toHaveCount(0)
})

test('with the experiment switchable_leader off there is no card', async ({ page }) => {
  await writeExample(fixture!.home, exampleC(minutesAgo(6)))
  await page.goto(`${base()}/`)
  await openPhonesCloud(page)
  await expect(row(page)).toBeVisible({ timeout: 30_000 })

  await page.getByTestId('settings-nav-experimental').click()
  const toggle = page.locator('#experimental-switchable_leader')
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', 'false')
  await expect.poll(async () => (await (await page.request.get(`${base()}/api/config`)).json()).config.experimental.switchable_leader).toBe(false)

  const nav = page.getByTestId('settings-nav-devices')
  await nav.click()
  await expect(nav).toHaveAttribute('aria-current', 'page')
  await expect(page.locator('.pc-head')).toBeVisible()
  await expect(card(page)).toHaveCount(0)
  // The route is gone with it: a reload reads a 404 and shows no card either.
  expect((await page.request.get(`${base()}/api/leader/agents-follow`)).status()).toBe(404)
  await page.reload()
  await expect(page.locator('.pc-head')).toBeVisible({ timeout: 45_000 })
  await expect(card(page)).toHaveCount(0)
  await shot(page.locator('.pc-head'), 'off-no-card')
})
