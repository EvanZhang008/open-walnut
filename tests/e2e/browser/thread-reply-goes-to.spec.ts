/**
 * A reply under a card of a task below, in the lead's Threads, says where it goes: it is sent to that
 * task and does not show in the lead's chat, so the card must name the task that receives it
 * (web/src/components/org/thread-card-answer.tsx GoesTo, PoppedThreadCard.tsx).
 *
 *  1. The task's card on the lead's Threads: under its box, "Goes to <the task>" before the user types.
 *  2. The user sends a reply: the sent words on the card, with the line naming the task they went to.
 * The fixture is shared: this file makes its own project and tasks, and puts the flags back.
 */
import fs from 'node:fs'
import { expect, test } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pinPageFlags } from './page-flags'
import { restoreOneCard, setOneCard, type OneCardWas } from './one-card-helpers'
import { card, openLead, popUpFlag, removeTask, send, startSession } from './lead-threads-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard ${STAMP}`
const TASK = `Prune the apple trees ${STAMP}`
const SHOTS = `${process.env.WALNUT_TASK_DIR ?? 'test-results'}/shots`
const made: string[] = []
let oneCardWas: OneCardWas | null = null
const ids = { lead: '', leadSid: '', owner: '', ownerSid: '', his: '', card: '' }

test.describe.configure({ mode: 'serial' })
test.setTimeout(180_000)
test.use({ viewport: { width: 1280, height: 800 } })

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
  ids.owner = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: TASK, project: PROJECT, source: 'local', parent_task_id: ids.lead })).task.id
  made.push(ids.owner)
  const on = await request.patch(`/api/tasks/${ids.owner}`, { data: { threads_on: true } })
  expect(on.ok(), await on.text()).toBe(true)
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  ids.leadSid = await startSession(request, ids.lead, fixtureRoot)
  ids.ownerSid = await startSession(request, ids.owner, fixtureRoot)
  // The user's ask to the lead, handed to the task, set aside while the task works.
  const handed = 'The task prunes the tall trees.'
  ids.his = (await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.lead}/threads/open`, {
    title: `Prune the tall apple trees ${STAMP}`, text: handed, reply: handed, state: 'answered', from: 'node', tasks: [ids.owner],
  }, ids.leadSid)).thread.id
  await send(request, 'patch', `/api/v1/tasks/${ids.lead}/threads/${ids.his}`, { state: 'pending' }, ids.leadSid)
  // The task's own card with a result for the user, on that subject: it is listed on the lead's Threads.
  ids.card = (await send<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${ids.owner}/threads/open`, {
    title: `Tall apple trees pruned up to the ladder's reach ${STAMP}`, text: 'Pruning the tall trees.', state: 'answered', from: 'node',
    reply: 'The six tall trees are pruned as far as the short ladder reaches; the tops still need the long ladder.',
    separate_reason: 'The task reports its own result on the pruning it did',
  }, ids.ownerSid)).thread.id
})

test.afterAll(async ({ request }) => {
  await restoreOneCard(request, oneCardWas)
  await popUpFlag(request, false)
  for (const id of made) await removeTask(request, id)
})

test('the box under a task\'s card on the lead says where the reply goes, and the sent words name it', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await isolateUiPrefs(page)
  // A card the user sends from stays where it is, greyed, only with these on. Off, it goes to "in progress" half a second after the send,
  // the words with it, and the picture below would be taken before or after that by chance, which makes the test flaky.
  await pinPageFlags(page, ['threads_ack_stays', 'threads_ack_clear'])
  await loadHome(page)
  await openLead(page, PROJECT)
  const theirs = card(page, ids.card)
  await expect(theirs).toBeVisible({ timeout: 20_000 })
  await expect(theirs).toHaveAttribute('data-owner', ids.owner)

  // 1. Before the user types: the box says its words go to that task.
  const goesTo = theirs.getByTestId('org-thread-goes-to')
  await expect(goesTo).toHaveText(`Goes to ${TASK}`)
  await expect(goesTo).toHaveAttribute('data-task-id', ids.owner)
  // The lead's own cards say nothing of the kind: words sent there go to the lead.
  await expect(page.getByTestId('org-rail').getByTestId('org-thread-goes-to')).toHaveCount(1)
  fs.mkdirSync(SHOTS, { recursive: true })
  await theirs.screenshot({ path: `${SHOTS}/thread-reply-goes-to-1-before-${test.info().project.name}.png` })

  // 2. The user sends a reply: the words stay on the card, with the line naming the task.
  const words = `Use the long ladder from the shed for the tops ${STAMP}`
  await theirs.getByTestId('org-thread-popped-input').click()
  await page.keyboard.type(words, { delay: 2 })
  await theirs.getByTestId('org-thread-popped-send').click()
  // Once, wherever the card says them: in the line under the field they were sent from, or as a message of the card
  // (sent-in-place.ts: the line under the card gives them up to the place they were sent from).
  await expect(theirs.getByText(words).filter({ visible: true })).toHaveCount(1, { timeout: 20_000 })
  // The line drawn is not the server's write: poll the server until it holds the words.
  await expect.poll(async () => ((await (await page.request.get(`/api/v1/tasks/${ids.owner}/threads/${ids.card}`)).json()).thread as { messages: Array<{ text: string }> }).messages.map((m) => m.text), { timeout: 20_000 }).toContain(words)
  // The server has them and the list read it: the card stands greyed where the reply was sent from, the words and the task's name on it.
  await expect(theirs).toHaveAttribute('data-ack-stay', '', { timeout: 10_000 })
  await expect(theirs).toContainText(words)
  await expect(theirs).toContainText(TASK)
  await theirs.screenshot({ path: `${SHOTS}/thread-reply-goes-to-2-sent-${test.info().project.name}.png` })
  expect(pageErrors).toEqual([])
})
