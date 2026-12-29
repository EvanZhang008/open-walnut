/**
 * Mail and Calendar start fresh in a focus space: the space opens no mail of Main's and has its own
 * open mail, its own mail being written and its own calendar view; back in Main, and back in the
 * space, each is as it was left. One mailbox and one calendar are under both.
 */
import { expect, test, type Page } from '@playwright/test'
import { MailFixtureServer, openMail, showAllMail } from './mail-review-helpers'

const WRITER = 'fixture:ctx-writer@example.invalid'
const MAIN_MAIL = 'INBOX:1:31'
const SPACE_MAIL = 'INBOX:1:30'

const server = new MailFixtureServer()
let port = 0

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1440, height: 900 } })
test.beforeAll(async () => {
  test.setTimeout(300_000)
  port = (await server.start({ PW_MAIL_DENSE: '', PW_MAIL_CTX: '1', PW_MAIL_FOCUS_SPACES: '1' })).port
})
test.afterAll(async () => { await server.stop() })
test.beforeEach(async ({ page }) => { await showAllMail(page) })

const row = (page: Page, id: string) => page.locator(`.mail-row[data-account-id="${WRITER}"][data-message-id="${id}"]`)
const subject = (page: Page) => page.getByTestId('mail-reader-subject')

/** The same routes the quick bar and the space menu press, so a press never waits on a menu here. */
async function spaces(page: Page, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<{ space?: { id: string } }> {
  const answer = await page.request.fetch(`http://127.0.0.1:${port}/api/v1/focus-spaces${path}`, { method, ...(body ? { data: body } : {}) })
  expect(answer.ok(), `${method} ${path}: ${answer.status()}`).toBe(true)
  return await answer.json() as { space?: { id: string } }
}

test('a mail link opens its mail once, not again on the way back from a space', async ({ page }) => {
  await openMail(page, port)
  const { space } = await spaces(page, 'POST', '', { name: 'Linked', projects: ['Work'] })
  // The address a task's backlink opens.
  await page.goto(`http://127.0.0.1:${port}/mail?${new URLSearchParams({ account: WRITER, message: MAIN_MAIL })}`)
  await expect(subject(page)).toBeVisible()
  const linked = await subject(page).innerText()
  await row(page, SPACE_MAIL).click()
  await expect(subject(page)).not.toHaveText(linked)
  const other = await subject(page).innerText()

  await spaces(page, 'PUT', '/active', { spaceId: space!.id })
  await expect(subject(page)).toHaveCount(0)
  const reads: string[] = []
  page.on('request', (r) => { if (decodeURIComponent(r.url()).includes(`/messages/${WRITER}/${MAIN_MAIL}`)) reads.push(r.url()) })
  await spaces(page, 'DELETE', '/active')
  await expect(subject(page)).toHaveText(other)
  await page.waitForLoadState('networkidle')
  await expect(subject(page)).toHaveText(other)
  expect(reads).toEqual([])
})

test('Mail and Calendar are the space\'s own, and Main\'s are as they were', async ({ page }) => {
  await openMail(page, port)
  await row(page, MAIN_MAIL).click()
  const inMain = await subject(page).innerText()

  const { space } = await spaces(page, 'POST', '', { name: 'Reading', projects: ['Work'] })
  const enter = () => spaces(page, 'PUT', '/active', { spaceId: space!.id })
  const leave = () => spaces(page, 'DELETE', '/active')

  await enter()
  await expect(subject(page)).toHaveCount(0)
  await row(page, SPACE_MAIL).click()
  await expect(subject(page)).toBeVisible()
  const inSpace = await subject(page).innerText()
  expect(inSpace).not.toBe(inMain)

  await leave()
  await expect(subject(page)).toHaveText(inMain)
  await enter()
  await expect(subject(page)).toHaveText(inSpace)

  // A mail being written stays in the space it was started in, words and all.
  await page.getByTestId('mail-compose-new').first().click()
  await page.getByTestId('mail-compose-subject').fill('Notes for the reading group')
  await leave()
  await expect(subject(page)).toHaveText(inMain)
  await expect(page.getByTestId('mail-composer')).toHaveCount(0)
  await enter()
  await expect(page.getByTestId('mail-compose-subject')).toHaveValue('Notes for the reading group')

  // Calendar: the space's month view leaves Main's week alone.
  await page.getByTestId('sidebar-core-app-calendar').click()
  const view = (name: string) => page.locator('.cal-view-switch').getByRole('radio', { name, exact: true })
  await expect(view('Week')).toHaveAttribute('aria-checked', 'true')
  await view('Month').click()
  await expect(view('Month')).toHaveAttribute('aria-checked', 'true')
  await leave()
  await expect(view('Week')).toHaveAttribute('aria-checked', 'true')
  await enter()
  await expect(view('Month')).toHaveAttribute('aria-checked', 'true')

  if (process.env.PW_SHOT_DIR) await page.screenshot({ path: `${process.env.PW_SHOT_DIR}/focus-calendar.png` })
})
