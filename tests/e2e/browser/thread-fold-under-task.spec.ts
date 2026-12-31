/**
 * One subject shows once on a lead's Threads (src/core/org/thread-subject-pairs.ts subjectPairs).
 *
 * A request handed to a task can have a result on the lead's card while the task's own card asks
 * for a pick. With both cards up, an answer on the lead's card would leave the task's card waiting.
 *
 *  1. While the task asks the user, the lead's Threads show the task's card alone for the user (it
 *     names the task and carries the choices); the lead's result waits with the in-progress ones
 *     and says which task asks about it.
 *  2. The user clicks a choice on the task's card: nothing is left to answer, and the lead's result
 *     does not come back; its card says the task was answered.
 * The fixture is shared: this file makes its own project and tasks, and puts the flags back.
 * Chinese test data is written with \u escapes (the two thread titles).
 */
import { expect, test } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { restoreOneCard, setOneCard, type OneCardWas } from './one-card-helpers'
import { card, openLead, popUpFlag, removeTask, send, shot, startSession } from './lead-threads-helpers'
import { withAfterPick } from '../../helpers/choice-card'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Fold ${STAMP}`
const made: string[] = []
let oneCardWas: OneCardWas | null = null
const ids = { lead: '', leadSid: '', owner: '', ownerSid: '', his: '', ask: '' }
const HIS_REQUEST = `\u65b0\u82b1\u56ed\u6807\u724c\u6837\u5f0f\uff0c\u8981 10 \u4e2a\u8bbe\u8ba1\u9009 ${STAMP}`
const TASK_ASKS = `\u65b0\u5efa\u82b1\u56ed\u6807\u724c\uff1a10 \u4e2a\u65b9\u6848\uff0c\u8bf7\u6311\u4e00\u4e2a ${STAMP}`
const KIND = { user_kind: 'user_own', user_kind_why: 'A look of a garden sign that only the user picks' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ video: 'on', viewport: { width: 1280, height: 800 } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(170_000)
  oneCardWas = await setOneCard(request, true)
  await popUpFlag(request, true)
  // A project with two or more teams gets a lead (org_contact).
  for (const title of [`Side work ${STAMP}`, `More work ${STAMP}`]) {
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title, project: PROJECT, source: 'local' })).task.id)
  }
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  ids.owner = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Sign designs ${STAMP}`, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.owner)
  const on = await request.patch(`/api/tasks/${ids.owner}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  ids.leadSid = await startSession(request, ids.lead, fixtureRoot)
  ids.ownerSid = await startSession(request, ids.owner, fixtureRoot)
  const PICKS = [{ id: 'a', label: 'Design 9 (recommended)', recommended: true }, { id: 'b', label: 'Design 3' }]
  // The user's request to the lead, handed to the task.
  ids.his = (await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.lead}/threads/open`, {
    title: HIS_REQUEST, text: 'The designs are being made by the task.', reply: 'The designs are being made by the task.', state: 'answered', from: 'node', tasks: [ids.owner],
  }, ids.leadSid)).thread.id
  // The task's own card asks the user to pick one of the designs.
  ids.ask = (await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: TASK_ASKS, text: 'Ten designs, one page.', state: 'needs', from: 'node',
    reply: withAfterPick('Pick one of the ten designs; I recommend 9, the widest on the garden gate.'),
    options: PICKS,
    separate_reason: 'The task asks its own pick of the designs it made', ...KIND,
  }, ids.ownerSid)).thread.id
  // The lead hears of the task's ask and writes the result on the request: a result, beside the task's ask.
  await send(request, 'patch', `/api/v1/tasks/${ids.lead}/threads/${ids.his}`, {
    reply: 'Ten designs are on one page, made at the garden gate size: /tmp/signs/ten.html', state: 'answered',
  }, ids.leadSid)
})

test.afterAll(async ({ request }) => {
  await restoreOneCard(request, oneCardWas)
  await popUpFlag(request, false)
  for (const id of made) await removeTask(request, id)
})

test('one subject, one card: the task\'s ask holds the lead\'s result, and an answer there never brings it back', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await isolateUiPrefs(page)
  await loadHome(page)
  await openLead(page, PROJECT)
  const rail = page.getByTestId('org-rail')
  const forHim = rail.locator('[data-testid="org-thread"][data-group="needs"], [data-testid="org-thread"][data-group="read"]')

  // 1. The task's card, naming the task and carrying the choices, is the one card for the user.
  const ask = card(page, ids.ask)
  await expect(ask).toBeVisible({ timeout: 20_000 })
  await expect(ask).toHaveAttribute('data-owner', ids.owner)
  // A label's own "(recommended)" shows as the Recommended mark at the button's
  // right (data-recommended), not in its words; the answer sent keeps the label as written.
  const best = ask.locator('[data-testid="org-answer-option"][data-recommended="true"]')
  await expect(best).toHaveText('Design 9')
  await expect(ask).not.toContainText('(recommended)')
  await expect(forHim).toHaveCount(1)
  // The lead's result waits with the in-progress ones and says which task asks about it.
  await rail.getByTestId('org-threads-hidden').click()
  const own = card(page, ids.his)
  await expect(own).toBeVisible()
  await expect(own).toHaveAttribute('data-asked-in', ids.owner)
  await expect(own.getByTestId('org-thread-asked-in')).toContainText('asks you about this now: answer on its card')
  await page.waitForTimeout(1_500)
  await shot(page, 'thread-fold-under-task', '1-one-card')

  // 2. The user clicks a choice on the task's card: nothing is left to answer, and the result stays behind it.
  // The recommended button, which reads "Design 9" (checked above); its name also holds the mark.
  await best.click()
  await expect(forHim).toHaveCount(0, { timeout: 20_000 })
  await expect(own.getByTestId('org-thread-asked-in')).toHaveAttribute('data-answered', 'true', { timeout: 20_000 })
  await expect(own.getByTestId('org-thread-asked-in')).toContainText('You answered')
  // It holds: nothing has come back for the user a few seconds later.
  await page.waitForTimeout(3_000)
  await expect(forHim).toHaveCount(0)
  await shot(page, 'thread-fold-under-task', '2-answered')
  await page.waitForTimeout(1_500)
  expect(pageErrors).toEqual([])
})
