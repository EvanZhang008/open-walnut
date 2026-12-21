/**
 * The approval card's two quiet lines (web/src/components/approvals/approval-marks.tsx), on the
 * real server's records (the fixture's `task-approval` with `hostWord`, and its `asked-again`, which
 * writes the mark the leader writes, store.ts noteAskedAgain):
 *
 *  1. An ask whose task is its host's own word (`requester.hostWord`, an ask the cloud companion
 *     took while the Mac was away): "Task name from build-box (not verified by Walnut)" under who
 *     asks, on the corner card, its two-line form and the dialog's Task row. An ordinary ask beside
 *     it draws no such line anywhere, and Approve on the marked card still answers it.
 *  2. An ask he approved whose command asked the step again as another ask (`askedAgainAs`): opened
 *     afterwards (as the Mac app's notification opens it), its dialog says "Approved", that his
 *     approval did not apply to the new request, and "Open the new request" leads to that one,
 *     whose own buttons answer it. Once that one waits no more, the old one says so, with no link.
 *     An approved ask without the mark keeps the plain "no longer waiting" note.
 *
 * Made-up tasks, hosts and steps only. Record: APR_VIDEO=1 bun x playwright test approval-marks
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { holdApprovalsLock } from './approvals-lock'
import { expectDialogCornerKey } from './dialog-title'
import { isolateUiPrefsContext } from './status-section-helpers'

test.use({ video: process.env.APR_VIDEO || process.env.PW_VIDEO ? 'on' : 'off', viewport: { width: 1440, height: 900 } })
test.describe.configure({ mode: 'serial' })
// A loaded host takes over a minute for the first page (2026-12-15: 60 s ran out in page.goto at load 150).
test.setTimeout(180_000)
test.beforeEach(async ({ context }) => { await isolateUiPrefsContext(context) })
holdApprovalsLock('file', { clear: true })

const STAMP = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
const HOST_WORD = 'Task name from build-box (not verified by Walnut)'
const ASKED_AGAIN = 'Asked again while your Mac was away. Your approval did not apply to the new request.'

let seq = 0
/** A task's ask, open until he answers; with `host`, taken on that host's word when `hostWord`. */
async function taskAsk(request: APIRequestContext, body: { what: string; taskTitle: string; taskId?: string; host?: string; hostWord?: boolean }): Promise<string> {
  const res = await request.post('/api/test/host-fixture', { data: { action: 'task-approval', taskId: `t-marks-${STAMP}-${++seq}`, ...body } })
  expect(res.status(), await res.text()).toBe(200)
  return ((await res.json()) as { approval: { id: string } }).approval.id
}

async function markAskedAgain(request: APIRequestContext, id: string, askedAgainAs: string): Promise<void> {
  const res = await request.post('/api/test/host-fixture', { data: { action: 'asked-again', id, askedAgainAs } })
  expect(res.status(), await res.text()).toBe(200)
}

async function status(request: APIRequestContext, id: string): Promise<{ status: string; askedAgainAs?: string }> {
  const res = await request.get(`/api/v1/approvals/${id}`)
  expect(res.status()).toBe(200)
  return ((await res.json()) as { approval: { status: string; askedAgainAs?: string } }).approval
}

/** Off Home, where no Needs you rows are listed: the corner card is the only place of a request. */
async function offHome(page: Page): Promise<void> {
  await page.goto('/')
  await expect(page.locator('.app-layout, #root').first()).toBeVisible()
  await page.getByTestId('sidebar-core-app-settings').click()
  await expect(page).toHaveURL(/\/settings/)
}

const cardOf = (page: Page, id: string) => page.locator(`[data-testid="approval-card"][data-approval-id="${id}"]`)
const dialog = (page: Page) => page.getByTestId('approval-dialog')

/**
 * Approve on its card, then wait out the window's memory of the answer: an open of it then reads
 * an ask that no longer waits, as a notification opened later does. The store keeps an answer it
 * made for 2.5 s (approvals-store.ts settle) and the corner's receipt shows 1.5 s of it
 * (SETTLED_HOLD_MS), both from the answer: once the receipt is gone, 1.2 s more is past both.
 */
async function approveOnCard(page: Page, request: APIRequestContext, id: string): Promise<void> {
  const card = cardOf(page, id)
  await expect(card).toBeVisible({ timeout: 15_000 })
  await card.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect.poll(async () => (await status(request, id)).status).toBe('approved')
  await expect(card).toHaveCount(0)
  await expect(page.locator(`[data-testid="approval-settled"][data-approval-id="${id}"]`)).toHaveCount(0)
  await page.waitForTimeout(1200)
}

/** What the Mac app's notification click does (desktop/NotificationBridge.swift): open that ask. */
async function openAsNotification(page: Page, id: string): Promise<void> {
  await page.evaluate((x) => window.dispatchEvent(new CustomEvent('walnut:open-approval', { detail: { id: x } })), id)
  await expect(dialog(page).locator(`.approval-dialog[data-approval-id="${id}"]`)).toBeVisible()
}

test('an ask taken on its host\'s word says so under who asks, on every form of the card; an ordinary one does not', async ({ page, request }) => {
  await offHome(page)
  const marked = await taskAsk(request, { what: `Publish the docs site ${STAMP}`, taskTitle: 'Docs refresh', host: 'build-box', hostWord: true })

  // The whole card: the line under the task's name and host, above the buttons.
  const card = cardOf(page, marked)
  await expect(card).toBeVisible({ timeout: 15_000 })
  await expect(card.getByTestId('approval-host-word')).toHaveText(HOST_WORD)
  // The task's link ends in a word joiner (AskerLink), so the two parts are read apart.
  await expect(card.locator('.approval-who')).toContainText('Docs refresh')
  await expect(card.locator('.approval-who')).toContainText('on build-box')
  const who = await card.locator('.approval-who').boundingBox()
  const line = await card.getByTestId('approval-host-word').boundingBox()
  const approve = await card.getByRole('button', { name: 'Approve', exact: true }).boundingBox()
  expect(line!.y).toBeGreaterThanOrEqual(who!.y + who!.height - 1)
  expect(line!.y + line!.height).toBeLessThanOrEqual(approve!.y + 1)

  // Its two-line form keeps it, under the asker's name and the buttons, inside the card.
  await card.getByTestId('approval-minimize').click()
  const short = page.locator(`.approval-card-line[data-approval-id="${marked}"]`)
  await expect(short).toBeVisible()
  await expect(short.getByTestId('approval-host-word')).toHaveText(HOST_WORD)
  const box = (await short.boundingBox())!
  const shortLine = (await short.getByTestId('approval-host-word').boundingBox())!
  expect(shortLine.y + shortLine.height).toBeLessThanOrEqual(box.y + box.height + 1)
  await short.getByTestId('approval-expand').click()
  await expect(card.getByTestId('approval-host-word')).toHaveText(HOST_WORD)

  // The dialog: under the task's name in its Task row, with the reason on hover.
  await card.getByTestId('approval-what').click()
  const d = dialog(page)
  await expect(d.getByTestId('approval-task').getByTestId('approval-host-word')).toHaveText(HOST_WORD)
  await expect(d.getByTestId('approval-host-word')).toHaveAttribute('title', /Walnut has no record of this session/)
  await d.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(d).toHaveCount(0)

  // An ordinary ask beside it: no line on its card or in its dialog.
  const plain = await taskAsk(request, { what: `Rotate the build cache ${STAMP}`, taskTitle: 'Cache cleanup' })
  await openAsNotification(page, plain)
  await expect(d.getByTestId('approval-task')).toContainText('Cache cleanup')
  await expect(d.getByTestId('approval-host-word')).toHaveCount(0)
  await d.getByRole('button', { name: 'Close', exact: true }).click()

  // Approve on the marked card still answers it (the line takes no click).
  await expect(card).toBeVisible()
  await card.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect.poll(async () => (await status(request, marked)).status).toBe('approved')
  await expect(cardOf(page, plain)).toBeVisible()
  await expect(cardOf(page, plain).getByTestId('approval-host-word')).toHaveCount(0)
})

test('an approved ask asked again says his approval did not apply, and leads to the new one while it waits', async ({ page, request }) => {
  await offHome(page)
  // He approves the old ask on its card.
  const task = `t-marks-${STAMP}-preview`
  const old = await taskAsk(request, { what: `Deploy the preview build ${STAMP}`, taskTitle: 'Preview deploy', taskId: task })
  await approveOnCard(page, request, old)

  // The same step asked again on the companion (taken on build-box's word); the leader marks the old one.
  const again = await taskAsk(request, { what: `Deploy the preview build ${STAMP}`, taskTitle: 'Preview deploy', taskId: task, host: 'build-box', hostWord: true })
  await expect(cardOf(page, again)).toBeVisible({ timeout: 15_000 })
  await markAskedAgain(request, old, again)
  expect((await status(request, old)).askedAgainAs).toBe(again)

  // Opened afterwards: Approved, the sentence, and the link to the new one.
  await openAsNotification(page, old)
  const d = dialog(page)
  await expect(d.getByTestId('approval-dialog-settled')).toContainText('Approved')
  // A settled request's first line is its own: the close key is level with it too, and has its room.
  await expectDialogCornerKey(d.locator('.approval-dialog'), d.getByTestId('approval-dialog-settled'), 'a settled approval')
  await expect(d.getByTestId('approval-asked-again')).toContainText(ASKED_AGAIN)
  await expect(d.getByTestId('approval-asked-again')).not.toContainText('no longer waiting')
  await expect(d.getByTestId('approval-dialog-gone')).toHaveCount(0)
  const link = d.getByTestId('approval-asked-again-open')
  await expect(link).toHaveText('Open the new request')

  // The link opens the new request, whose own buttons answer it.
  await link.click()
  await expect(d.locator(`.approval-dialog[data-approval-id="${again}"]`)).toBeVisible()
  await expect(d.getByTestId('approval-host-word')).toHaveText(HOST_WORD)
  await d.getByRole('button', { name: 'Deny', exact: true }).click()
  await expect.poll(async () => (await status(request, again)).status).toBe('denied')
  await expect(cardOf(page, again)).toHaveCount(0)
  // The dialog shows how it settled, then closes by itself; Escape closes it sooner.
  if (await d.count()) await page.keyboard.press('Escape')
  await expect(d).toHaveCount(0)

  // The new one waits no more: the old one says so, and has no link.
  await openAsNotification(page, old)
  await expect(d.getByTestId('approval-asked-again')).toHaveText(`${ASKED_AGAIN} The new request is no longer waiting.`)
  await expect(d.getByTestId('approval-asked-again-open')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(d).toHaveCount(0)

  // An approved ask without the mark keeps the plain note.
  const plain = await taskAsk(request, { what: `Tag the release ${STAMP}`, taskTitle: 'Release tag' })
  await approveOnCard(page, request, plain)
  await openAsNotification(page, plain)
  await expect(d.getByTestId('approval-dialog-gone')).toBeVisible()
  await expect(d.getByTestId('approval-asked-again')).toHaveCount(0)
})
