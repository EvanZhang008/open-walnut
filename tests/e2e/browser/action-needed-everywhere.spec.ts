/**
 * Action needed in two places, one record (experiment action_needed_everywhere): a task's row and
 * the strip under its session's title bar, so an open ask is visible where the session is read.
 * Each item is answered in one of them and goes from the other:
 *   - a decision letter answered in the session's strip: gone from its row; the VP's Threads keep
 *     their usual layout, with no team asks on top
 *   - an approval approved in the session's strip: gone from its row
 *   - the session's own live question: the strip points at its card below, never a second answer;
 *     answered on the row, it leaves the strip
 *   - three asks: the strip shows one at a time, "1/3", and pages; a snooze in one place reads in
 *     the others, and an unsnooze elsewhere is not held back by a place's own earlier snooze
 *   - a reply typed on the row (the thread card's own words box) answers a letter: its task gets
 *     the words, and its page stays marked answered on the row and in the strip
 *   - a card's buttons come first and its box under them, in a wide column and a narrow one
 *   - the switch off: no strip
 * Real: the fixture server, the mock CLI's prompt, the approvals and inbox routes, the status sync.
 */
import { expectFamily } from './ask-card-family'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdApprovalsLock } from './approvals-lock'
import { loadHome, seedColumns } from './draft-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'
import { asksOf, endRunningTurn, pageToAsk, presetPanelDesign, setStatusSectionOpen, showSectionCard, startRunningTurn } from './status-section-helpers'
import { holdServerFlags, serverFlags } from './server-flags'
import { pinPageFlags } from './page-flags'
import { PROD } from './thread-leave-stay-helpers'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { withAfterPick } from '../../helpers/choice-card'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
const PROJECT = `Everywhere ${STAMP}`
const FLAG = 'action_needed_everywhere'
const made: string[] = []
const ids = { lead: '', approval: '', approvalSid: '', question: '', questionSid: '', letter: '', letterSid: '', letterId: '' }
let cwd = ''
// Every flag it sets is put back exactly as it was, unset included (server-flags.ts).
const flagLedger = serverFlags()

test.describe.configure({ mode: 'serial' })
test.setTimeout(240_000)
test.use({ viewport: { width: 1280, height: 900 }, video: process.env.PW_VIDEO ? 'on' : 'off' })
holdApprovalsLock('file')

async function post<T>(request: APIRequestContext, url: string, data: unknown, headers?: Record<string, string>): Promise<T> {
  const res = await request.post(url, { data, ...(headers ? { headers } : {}) })
  expect(res.ok(), `${url}: ${await res.text()}`).toBe(true)
  return (await res.json()) as T
}

async function createTask(request: APIRequestContext, title: string, parent?: string): Promise<string> {
  const { task } = await post<{ task: { id: string } }>(request, '/api/tasks', { title, project: PROJECT, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })
  made.push(task.id)
  return task.id
}

async function startSession(request: APIRequestContext, taskId: string, message: string, mode?: string): Promise<string> {
  const { sessionId } = await post<{ sessionId: string }>(request, '/api/sessions/quick-start', { cwd, message, taskId, ...(mode ? { mode } : {}) })
  return sessionId
}

async function setFlag(request: APIRequestContext, on: boolean): Promise<void> {
  await flagLedger.set(request, { [FLAG]: on })
}

type Status = { state?: string; actions?: Array<{ kind: string; id: string }> }
async function statusOf(request: APIRequestContext, id: string): Promise<Status> {
  return ((await (await request.get(`/api/tasks/${id}`)).json()).task?.user_status ?? {}) as Status
}
const kinds = async (request: APIRequestContext, id: string) => (await statusOf(request, id)).actions?.map((a) => a.kind).join(',') ?? ''

const line = (scope: Locator, kind: string) => scope.locator(`[data-testid="action-item"][data-kind="${kind}"]`)
const panelOf = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
const stripOf = (page: Page, sid: string) => panelOf(page, sid).getByTestId('session-action-needed')

async function openHome(page: Page, sid: string): Promise<void> {
  await isolateUiPrefs(page)
  await presetPanelDesign(page, 'status')
  await seedColumns(page, [sid])
  await loadHome(page)
  await setStatusSectionOpen(page, 'needs', true)
  await expect(panelOf(page, sid)).toBeVisible({ timeout: 30_000 })
}

async function toThreads(page: Page): Promise<void> {
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  await page.getByTestId('org-search').fill(PROJECT)
  await page.locator(`[data-testid="org-channel"][data-key="project:${PROJECT.trim().toLowerCase()}"]`).click()
  await expect(page.getByTestId('org-detail-title')).toHaveText(`${PROJECT} VP`)
  // A lead opens on its Threads.
  if ((await page.getByTestId('org-top-threads').getAttribute('aria-selected')) !== 'true') await page.getByTestId('org-top-threads').click()
  await expect(page.getByTestId('org-threads')).toBeVisible()
}

async function toHome(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Home', exact: true }).first().click()
  await expect(page.locator('.main-page-session-column').first()).toBeVisible({ timeout: 30_000 })
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(420_000)
  if (TEST_PORT === 3456) throw new Error('These checks write tasks, approvals and settings: run them on a test server, never production')
  const { fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  cwd = `${fixtureRoot}/projects/walnut`
  await setFlag(request, true)
  ids.approval = await createTask(request, `Ship the build ${STAMP}`)
  ids.question = await createTask(request, `Choose a target ${STAMP}`)
  ids.letter = await createTask(request, `Shelf labels ${STAMP}`)
  const contact = await post<{ task: { id: string } }>(request, '/api/v1/org/contact', { to: PROJECT })
  ids.lead = contact.task.id
  made.push(ids.lead)
  ids.approvalSid = await startRunningTurn(request, ids.approval)
  ids.questionSid = await startSession(request, ids.question, 'status-permission-test:AskUserQuestion', 'default')
  ids.letterSid = await startSession(request, ids.letter, `Labels ready ${STAMP}`)
  const sent = await request.post('/api/v1/human-inbox', {
    headers: { 'x-walnut-caller-sid': ids.letterSid },
    data: { subject: `Sign the rye order ${STAMP}?`, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: 'Pick one. Both choices were tested and cost the same; the work waits on this pick.', actions: [{ id: 'sign', label: 'Sign it' }, { id: 'wait', label: 'Not yet' }] },
  })
  expect(sent.status(), await sent.text()).toBe(201)
  ids.letterId = ((await sent.json()) as { id: string }).id
  await expect.poll(() => kinds(request, ids.question), { timeout: 90_000 }).toBe('question')
  await expect.poll(() => kinds(request, ids.letter), { timeout: 60_000 }).toBe('letter')
})

test.afterAll(async ({ request }) => {
  await flagLedger.restore(request)
  if (ids.approvalSid) await endRunningTurn(request, ids.approvalSid)
  for (const id of made) {
    const task = (await (await request.get(`/api/tasks/${id}`)).json()).task as { session_id?: string } | undefined
    if (task?.session_id) await request.post(`/api/v1/sessions/${task.session_id}/terminate`, { data: { force: true } })
    for (let i = 0; i < 10; i++) {
      const res = await request.delete(`/api/tasks/${id}?force=true`)
      if (res.ok() || res.status() === 404) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
})

test('a letter answered in the session\'s strip leaves its row; the VP\'s Threads show no team asks', async ({ page, request }) => {
  await openHome(page, ids.letterSid)
  const card = await showSectionCard(page, 'needs', ids.letter)
  await expect(line(asksOf(card), 'letter').getByRole('button', { name: 'Sign it' })).toBeVisible({ timeout: 30_000 })
  const strip = stripOf(page, ids.letterSid)
  await expect(line(strip, 'letter').getByRole('button', { name: 'Sign it' })).toBeVisible()
  // The strip sits under the title bar, above the chat.
  const header = (await panelOf(page, ids.letterSid).locator('.session-panel-header').boundingBox())!
  const box = (await strip.boundingBox())!
  expect(box.y).toBeGreaterThanOrEqual(header.y + header.height - 1)
  expect(box.y).toBeLessThan(header.y + header.height + 80)

  // The VP's Threads are the user's own threads only: no team asks put on top of them.
  await toThreads(page)
  await expect(page.getByTestId('org-threads').getByTestId('action-item')).toHaveCount(0)
  await expect(page.getByText('From your team')).toHaveCount(0)
  await toHome(page)

  await line(stripOf(page, ids.letterSid), 'letter').getByRole('button', { name: 'Sign it' }).click()
  await expect.poll(async () => ((await (await request.get(`/api/v1/human-inbox/${ids.letterId}`)).json()).letter?.answered?.actionId ?? ''), { timeout: 30_000 }).toBe('sign')
  await expect(stripOf(page, ids.letterSid)).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator(`[data-testid="action-needed"][data-action-task="${ids.letter}"]`)).toHaveCount(0, { timeout: 30_000 })
})

test('an approval approved in the session\'s strip leaves its row', async ({ page, request }) => {
  await openHome(page, ids.approvalSid)
  const asked = await post<{ approval: { id: string }; waitToken: string }>(request, '/api/v1/approvals',
    { what: `Deploy build 1182 to staging ${STAMP}`, cwd, command: 'deploy.sh' }, { 'x-walnut-caller-sid': ids.approvalSid })
  await expect.poll(() => kinds(request, ids.approval), { timeout: 30_000 }).toBe('approval')
  const card = await showSectionCard(page, 'needs', ids.approval)
  await expect(line(asksOf(card), 'approval')).toBeVisible()
  const strip = stripOf(page, ids.approvalSid)
  await expect(line(strip, 'approval').getByTestId('action-summary')).toHaveText(`Deploy build 1182 to staging ${STAMP}`)
  await line(strip, 'approval').getByRole('button', { name: 'Approve' }).click()
  const waited = await post<{ approval: { status: string } }>(request, `/api/v1/approvals/${asked.approval.id}/wait`, { token: asked.waitToken, wait_ms: 10_000 })
  expect(waited.approval.status).toBe('approved')
  await expect(strip).toHaveCount(0, { timeout: 30_000 })
  await expect(page.locator(`[data-testid="action-needed"][data-action-task="${ids.approval}"]`)).toHaveCount(0, { timeout: 30_000 })
})

test('the session\'s own question points at its card below; answered on the row, it leaves the strip', async ({ page, request }) => {
  await openHome(page, ids.questionSid)
  const strip = stripOf(page, ids.questionSid)
  const item = line(strip, 'question')
  // One answer per panel: the strip names it and points below, the chat's card answers it.
  await expect(item.getByTestId('action-summary')).toContainText('Which validation target?')
  await expect(item.locator('.nfc-answer-opt')).toHaveCount(0)
  await item.getByTestId('action-answer-below').click()
  const promptCard = panelOf(page, ids.questionSid).locator('[data-prompt-pending="true"]')
  await expect(promptCard).toBeInViewport({ timeout: 10_000 })

  const card = await showSectionCard(page, 'needs', ids.question)
  const row = line(asksOf(card), 'question')
  await row.locator('.nfc-answer-opt', { hasText: 'Local' }).click()
  await row.getByRole('button', { name: 'Submit' }).click()
  await expect.poll(async () => ((await (await request.get(`/api/sessions/${ids.questionSid}`)).json()).session?.pendingPermission ?? null), { timeout: 30_000 }).toBeNull()
  await expect(stripOf(page, ids.questionSid)).toHaveCount(0, { timeout: 30_000 })
})

async function sendLetter(request: APIRequestContext, subject: string, actions: Array<{ id: string; label: string }>): Promise<string> {
  const sent = await request.post('/api/v1/human-inbox', {
    headers: { 'x-walnut-caller-sid': ids.letterSid },
    data: { subject, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: withAfterPick('Pick one. Both choices were tested and cost the same; the work waits on this pick.'), actions },
  })
  expect(sent.status(), await sent.text()).toBe(201)
  return ((await sent.json()) as { id: string }).id
}

test('three asks: the strip shows one at a time and pages; a snooze in the strip takes it off the strip and greys the row, an unsnooze on the row brings it back', async ({ page, request }) => {
  const renew = await sendLetter(request, `Renew the seed list ${STAMP}?`, [{ id: 'yes', label: 'Renew' }, { id: 'no', label: 'Leave it as is' }])
  await sendLetter(request, `Paint the lighthouse model ${STAMP}?`, [{ id: 'white', label: 'White' }, { id: 'grey', label: 'Grey' }])
  await sendLetter(request, `Keep the oven timer ${STAMP}?`, [{ id: 'keep', label: 'Keep' }, { id: 'give', label: 'Give back' }])
  await expect.poll(() => kinds(request, ids.letter), { timeout: 60_000 }).toBe('letter,letter,letter')
  await openHome(page, ids.letterSid)
  const strip = stripOf(page, ids.letterSid)
  await expect(strip.getByTestId('action-item')).toHaveCount(1)
  await expect(strip.getByTestId('action-page-at')).toHaveText('1/3')
  await expect(strip.getByTestId('action-needed-more')).toHaveCount(0)
  await strip.getByTestId('action-page-next').click()
  await expect(strip.getByTestId('action-page-at')).toHaveText('2/3')
  await strip.getByTestId('action-page-prev').click()
  await expect(strip.getByTestId('action-page-at')).toHaveText('1/3')

  // Snooze the first in the strip: a snoozed item must not keep showing, so it leaves the top of
  // the chat until its time, and the row shows it snoozed (the same item).
  const first = strip.getByTestId('action-item').first()
  const firstId = (await first.getAttribute('data-item-id'))!
  await first.getByTestId('action-snooze').click()
  await page.locator('.snooze-row[data-snooze="one-hour"]').click()
  await expect(strip.locator(`[data-testid="action-item"][data-item-id="${firstId}"]`)).toHaveCount(0, { timeout: 30_000 })
  await expect(strip.getByTestId('action-page-at')).toHaveText('1/2')
  const card = await showSectionCard(page, 'needs', ids.letter)
  const onRow = await pageToAsk(asksOf(card), asksOf(card).locator(`[data-testid="action-item"][data-item-id="${firstId}"]`))
  await expect(onRow.getByTestId('action-snoozed-until')).toContainText('Snoozed until', { timeout: 30_000 })
  // Unsnooze it on the row: the strip's line is back too, not held by its own earlier snooze.
  await onRow.getByTestId('action-unsnooze').click()
  await expect(strip.locator(`[data-testid="action-item"][data-item-id="${firstId}"]`).getByTestId('action-snooze')).toBeVisible({ timeout: 30_000 })
  await expect(strip.locator(`[data-testid="action-item"][data-item-id="${firstId}"]`).getByTestId('action-snoozed-until')).toHaveCount(0)
  expect(renew).toBeTruthy()
})

test('a reply typed on the row answers the letter: its task gets the words, and it leaves the strip', async ({ page, request }) => {
  await openHome(page, ids.letterSid)
  const card = await showSectionCard(page, 'needs', ids.letter)
  const item = await pageToAsk(asksOf(card), asksOf(card).locator('[data-testid="action-item"][data-kind="letter"]', { hasText: `Paint the lighthouse model ${STAMP}?` }))
  const itemId = (await item.getAttribute('data-item-id'))!
  // The row and the strip show the same page of the task's asks.
  const strip = stripOf(page, ids.letterSid)
  await expect(strip.locator(`[data-item-id="${itemId}"]`)).toBeVisible()
  // The same box a thread card answers with, shown at once: no click opens it.
  const words = `Neither: keep it the colour it is now ${STAMP}`
  await item.getByTestId('org-answer-input').fill(words)
  await item.getByTestId('org-answer-send').click()
  // Answered: its page stays in both places, marked with the words, while other asks are open.
  await expect(asksOf(card).locator(`[data-item-id="${itemId}"]`).getByTestId('action-answered')).toContainText(words, { timeout: 30_000 })
  await expect(strip.locator(`[data-item-id="${itemId}"]`).getByTestId('action-answered')).toContainText(words, { timeout: 30_000 })
  await expect(asksOf(card).locator(`[data-item-id="${itemId}"]`).getByTestId('org-answer-input')).toHaveCount(0)
  // The task's session gets his words, and the letter no longer waits on him.
  await expect.poll(async () => {
    const res = await request.get(`/api/v1/sessions/${ids.letterSid}/history?tail=80`)
    return ((await res.json()) as { messages?: Array<{ text?: string }> }).messages?.map((m) => m.text ?? '').join('\n') ?? ''
  }, { timeout: 60_000 }).toContain(words)
  await expect.poll(async () => ((await statusOf(request, ids.letter)).actions ?? []).some((a) => a.id === itemId), { timeout: 30_000 }).toBe(false)
})

// A card's buttons come first, its box under them (decided 2026-11-20).
test('a card\'s buttons come before its box: above it, wide or narrow', async ({ page }) => {
  // Wide: one session column beside the task list.
  await openHome(page, ids.letterSid)
  let strip = stripOf(page, ids.letterSid)
  let items = strip.getByTestId('action-item')
  await expect(items.first()).toBeVisible({ timeout: 30_000 })
  for (const item of await items.all()) {
    const box = (await item.locator('.org-answer-words').boundingBox())!
    const button = (await item.getByTestId('org-answer-option').first().boundingBox())!
    expect(button.y + button.height, 'its buttons above its box').toBeLessThanOrEqual(box.y + 1)
    await expectFamily(item, 'wide strip card')
    // No heading, kind or age: what it asks, a line of why, the box and its buttons.
    await expect(item.getByTestId('action-kind')).toHaveCount(0)
  }
  await page.screenshot({ path: `test-results/strip-wide-${test.info().project.name}.png`, clip: (await strip.boundingBox())! })

  // Narrow: the same column at a third of a smaller window.
  await page.setViewportSize({ width: 820, height: 900 })
  strip = stripOf(page, ids.letterSid)
  items = strip.getByTestId('action-item')
  await expect.poll(async () => (await strip.boundingBox())?.width ?? 0).toBeLessThan(600)
  for (const item of await items.all()) {
    const box = (await item.locator('.org-answer-words').boundingBox())!
    const button = (await item.getByTestId('org-answer-option').first().boundingBox())!
    expect(button.y + button.height, 'its buttons above its box').toBeLessThanOrEqual(box.y + 1)
    await expectFamily(item, 'narrow strip card')
  }
  await page.screenshot({ path: `test-results/strip-narrow-${test.info().project.name}.png`, clip: (await strip.boundingBox())! })
  await page.setViewportSize({ width: 1280, height: 900 })
})

test('what a refused close left him: read beside the open question with no box of its own; after it, each thing has a box that ends that one alone', async ({ page, request }) => {
  const shed = await createTask(request, `Garden shed ${STAMP}`)
  const sid = await startSession(request, shed, `Shed ready ${STAMP}`)
  const from = { 'x-walnut-caller-sid': sid }
  await expect.poll(async () => (await (await request.get(`/api/tasks/${shed}`)).json()).task?.phase, { timeout: 90_000 }).toBe('NEED_ACTION')
  const bed = `Which bed for the radish ${STAMP}?`
  const asked = await request.put(`/api/v1/tasks/${shed}/report`, { headers: from, data: { state: 'needs', ask: bed, ask_kind: 'text', ask_more: 'The radish seed is on the bench, and both beds are dug.', user_kind: 'user_own', user_kind_why: 'He works in the garden himself' } })
  expect(asked.ok(), await asked.text()).toBe(true)
  const actionsOf = async () => ((await statusOf(request, shed)).actions ?? []) as unknown
  await expect.poll(actionsOf, { timeout: 60_000 }).toMatchObject([{ summary: bed }])
  const noted = await request.put(`/api/tasks/${shed}/note`, { data: { content: '## Progress\n- [WAIT] You: order the netting by Friday\n- [WAIT] You: oil the hinge\n' } })
  expect(noted.ok(), await noted.text()).toBe(true)
  const closed = await request.post(`/api/v1/tasks/${shed}/complete`, { headers: from, data: {} })
  expect(closed.status(), await closed.text()).toBe(409)
  await expect.poll(actionsOf, { timeout: 60_000 }).toMatchObject([{ summary: bed, also: ['order the netting by Friday', 'oil the hinge'] }])

  await openHome(page, sid)
  const strip = stripOf(page, sid)
  // One card, one box: the question's. The two steps are a line of it.
  await expect(strip.getByTestId('action-item')).toHaveCount(1, { timeout: 30_000 })
  await expect(strip.getByTestId('action-summary')).toHaveText(bed)
  await expect(strip.getByTestId('action-left-too')).toHaveText('Also left for you when this task was closed: order the netting by Friday; oil the hinge')
  await expect(strip.getByTestId('action-page-at')).toHaveCount(0)
  await expect(strip.getByTestId('org-answer-input')).toHaveCount(1)
  if (process.env.HOLD_SHOTS) await strip.screenshot({ path: `${process.env.HOLD_SHOTS}/hold-with-question.png` })
  const answeredAt = Date.now()
  await strip.getByTestId('org-answer-input').fill('The north bed')
  await strip.getByTestId('org-answer-send').click()
  // The turn his answer started has ended; then its session reports, which is what says the question is over.
  await expect.poll(async () => { const { task } = await (await request.get(`/api/tasks/${shed}`)).json(); return task?.phase === 'NEED_ACTION' && Date.parse(task.phase_changed_at) > answeredAt }, { timeout: 90_000 }).toBe(true)
  const works = await request.put(`/api/v1/tasks/${shed}/report`, { headers: from, data: { state: 'working', next: 'Dig the north bed' } })
  expect(works.ok(), await works.text()).toBe(true)

  // The question is over: the two steps are two cards, each with its own box.
  await expect.poll(actionsOf, { timeout: 90_000 }).toMatchObject([{ hold: expect.stringMatching(/^hold-/) }, { hold: expect.stringMatching(/^hold-/) }])
  await expect(page.getByText('Also left for you when this task was closed')).toHaveCount(0)
  const netting = strip.locator('[data-testid="action-item"]', { hasText: 'order the netting by Friday' })
  await pageToAsk(strip, netting)
  await expect(netting.getByTestId('action-summary')).toHaveText('Left for you when this task was closed: order the netting by Friday', { timeout: 60_000 })
  await expect(netting.getByTestId('action-left-too')).toHaveCount(0)
  if (process.env.HOLD_SHOTS) await strip.screenshot({ path: `${process.env.HOLD_SHOTS}/hold-after-question.png` })
  await netting.getByTestId('org-answer-input').fill('Ordered, it comes on Thursday')
  await netting.getByTestId('org-answer-send').click()
  const open = async () => ((await (await request.get(`/api/tasks/${shed}`)).json()).task?.result_report?.owed ?? {}) as { items?: string[]; settled?: unknown }
  await expect.poll(async () => (await open()).items, { timeout: 30_000 }).not.toContain('[WAIT] You: order the netting by Friday')
  expect((await open()).items).toContain('[WAIT] You: oil the hinge')
  expect((await open()).settled).toBeUndefined()
  await expect.poll(actionsOf, { timeout: 60_000 }).toMatchObject([{ kind: 'ask', summary: 'Left for you when this task was closed: oil the hinge' }])
})

/** The choices a card asks him with now: those of one he just answered stay a while, greyed. */
const ASKED_OPTIONS = '[data-testid="org-answer-option"]:not([data-ack-stay-box] *, [data-ack-stay] *)'
type HeldAsk = { summary: string; also?: string[]; hold?: string }
/** A task whose report asked him `ask` with those choices, and whose close was refused over it and two steps of its note. */
async function refusedOver(request: APIRequestContext, title: string, ask: string, picks: string[], more = 'The seed is on the bench, and both beds are dug.', parent?: string, others = true) {
  const task = await createTask(request, title, parent)
  const sid = await startSession(request, task, `${title} ready`)
  const from = { 'x-walnut-caller-sid': sid }
  await expect.poll(async () => (await (await request.get(`/api/tasks/${task}`)).json()).task?.phase, { timeout: 90_000 }).toBe('NEED_ACTION')
  const report = async (words: string, options: string[], why: string) => {
    const res = await request.put(`/api/v1/tasks/${task}/report`, { headers: from, data: { state: 'needs', ask: words, ask_kind: 'single', ask_options: options, ask_more: why, user_kind: 'user_own', user_kind_why: 'He works in the garden himself' } })
    expect(res.ok(), await res.text()).toBe(true)
  }
  const asks = async () => ((await statusOf(request, task)).actions ?? []) as unknown as HeldAsk[]
  await report(ask, picks, more)
  await expect.poll(asks, { timeout: 60_000 }).toMatchObject([{ summary: ask }])
  if (others) {
    const noted = await request.put(`/api/tasks/${task}/note`, { data: { content: '## Progress\n- [WAIT] You: order the netting by Friday\n- [WAIT] You: oil the hinge\n' } })
    expect(noted.ok(), await noted.text()).toBe(true)
  }
  const closed = await request.post(`/api/v1/tasks/${task}/complete`, { headers: from, data: {} })
  expect(closed.status(), await closed.text()).toBe(409)
  await expect.poll(asks, { timeout: 60_000 }).toMatchObject([{ summary: ask, ...(others ? { also: ['order the netting by Friday', 'oil the hinge'] } : {}) }])
  const owed = async () => ((await (await request.get(`/api/tasks/${task}`)).json()).task?.result_report?.owed?.items ?? []) as string[]
  return { task, sid, report, asks, owed }
}

test('its report asks another thing: each question is a card of its own words, choices and box, and a press on one answers that one', async ({ page, request }) => {
  const bed = `Which bed for the sorrel ${STAMP}?`, day = `Which day suits you for the hoeing ${STAMP}?`
  const t = await refusedOver(request, `Sorrel bed ${STAMP}`, bed, ['The north bed', 'The south bed'])
  await openHome(page, t.sid)
  const strip = stripOf(page, t.sid), item = strip.getByTestId('action-item')
  await expect(item.getByTestId('action-summary')).toHaveText(bed, { timeout: 30_000 })
  await t.report(day, ['Saturday', 'Sunday'], 'The ground is soft until Monday.')
  await expect.poll(t.asks, { timeout: 60_000 }).toMatchObject([{ summary: day }, { summary: bed, hold: expect.stringMatching(/^ask-/) }])
  const cardOf = (words: string) => strip.locator('[data-testid="action-item"]', { hasText: words })
  const draws = async (words: string, why: string, picks: string[]) => {
    await pageToAsk(strip, cardOf(words))
    await expect(item).toHaveCount(1)
    await expect(item.getByTestId('action-summary')).toHaveText(words)
    await expect(item.getByTestId('action-detail')).toHaveText(why)
    await expect(item.getByTestId('org-answer-option')).toHaveText(picks)
    await expect(item.getByTestId('org-answer-input')).toHaveCount(1)
  }
  await draws(day, 'The ground is soft until Monday.', ['Saturday', 'Sunday'])
  await draws(bed, 'The seed is on the bench, and both beds are dug.', ['The north bed', 'The south bed'])
  if (process.env.HOLD_SHOTS) await strip.screenshot({ path: `${process.env.HOLD_SHOTS}/two-questions-old.png` })
  await item.getByTestId('org-answer-option').filter({ hasText: 'The south bed' }).click()
  await expect.poll(t.owed, { timeout: 30_000 }).not.toContain(bed)
  await expect.poll(async () => (await t.asks()).map((a) => a.summary), { timeout: 90_000 }).toEqual([day])
})

test('a card he answered stays greyed without what else the close left, and no reload is needed', async ({ page, request }) => {
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_time_view', 'threads_choice_reads_box', 'threads_requests']
  const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
  try {
    const LINE = 'Also left for you when this task was closed'
    for (const how of ['press', 'words'] as const) {
      const bed = `Which bed for the ${how === 'press' ? 'chervil' : 'lovage'} ${STAMP}?`
      const t = await refusedOver(request, `Herbs by ${how} ${STAMP}`, bed, ['The north bed', 'The south bed'])
      expect((await request.patch(`/api/tasks/${t.task}`, { data: { threads_on: true, threads_only: true } })).ok()).toBe(true)
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])
      await seedColumns(page, [t.sid])
      await loadHome(page)
      const pane = panelOf(page, t.sid).getByTestId('threads-only-view')
      await pane.getByTestId('org-threads-view-list').click()
      const card = pane.locator('[data-testid="org-thread"]:not([data-copy])', { hasText: bed }).first(), box = card.locator('[data-decision-box]').last()
      await expect(box).toContainText(LINE, { timeout: 60_000 })
      if (how === 'press') await box.getByTestId('org-answer-option').filter({ hasText: 'The south bed' }).click()
      else { const field = box.locator('textarea').first(); await field.fill('Neither, wait for the rain'); await field.press('Enter') }
      // Greyed where it stands, the whole card: nothing else on it is his to do.
      await expect(card).toHaveAttribute('data-ack-stay', '', { timeout: 15_000 })
      if (process.env.HOLD_SHOTS) await card.screenshot({ path: `${process.env.HOLD_SHOTS}/greyed-${how}.png` })
      await expect(card).not.toContainText(LINE)
      // Still the greyed card, once the things are asks of their own.
      await expect.poll(async () => (await t.asks()).filter((a) => a.hold).length, { timeout: 90_000 }).toBeGreaterThan(0)
      await expect(card).toHaveAttribute('data-ack-stay', '')
      await expect(card).not.toContainText(LINE)
    }
  } finally { await release(request) }
})

for (const width of [1568, 390]) {
  test(`another question comes while he types under the first, at ${width}: its card keeps asking it with his words, and what he sends ends that one alone`, async ({ page, request }) => {
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_time_view', 'threads_choice_reads_box', 'threads_requests']
    const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
    try {
      const bed = `Which bed for the violas ${width} ${STAMP}?`, day = `Which day suits you for the raking ${width} ${STAMP}?`
      const t = await refusedOver(request, `Violas ${width} ${STAMP}`, bed, ['The north bed', 'The south bed'])
      expect((await request.patch(`/api/tasks/${t.task}`, { data: { threads_on: true, threads_only: true } })).ok()).toBe(true)
      await page.setViewportSize({ width, height: 900 })
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])
      await seedColumns(page, [t.sid])
      await loadHome(page)
      const pane = panelOf(page, t.sid).getByTestId('threads-only-view')
      await pane.getByTestId('org-threads-view-list').click()
      const cardOf = (words: string) => pane.locator('[data-testid="org-thread"]:not([data-copy])', { hasText: words }).first()
      const field = cardOf(bed).locator('[data-decision-box]').last().locator('textarea').first()
      await field.click()
      await field.pressSequentially('The north bed, ')
      await t.report(day, ['Saturday', 'Sunday'], 'The ground is soft until Monday.')
      await expect(cardOf(day)).toBeVisible({ timeout: 60_000 })
      await expect.poll(async () => (await t.asks()).map((a) => a.summary), { timeout: 60_000 }).toEqual([day, bed])
      await expect(field).toHaveValue('The north bed, ')
      await expect(field).toBeFocused()
      await expect(cardOf(bed)).not.toContainText('Dropped')
      await field.pressSequentially('it is dry')
      await field.press('Enter')
      await expect.poll(t.owed, { timeout: 30_000 }).not.toContain(bed)
      await expect.poll(async () => (await t.asks()).map((a) => a.summary), { timeout: 90_000 }).toEqual([day])
    } finally { await release(request) }
  })
}

for (const { how, width } of [{ how: 'press', width: 1568 }, { how: 'words', width: 390 }] as const) {
  test(`he stops the turn before his answer is read (${how}, at ${width}): the card he answered asks again where it stands, and his second answer ends it on his task and on its lead's card`, async ({ page, request }) => {
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    test.setTimeout(600_000)
    const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_time_view', 'threads_choice_reads_box', 'threads_requests', 'asks_once_across_org']
    const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
    try {
      const bed = `Which bed for the asters ${width} ${STAMP}?`, picks = ['The north bed', 'The south bed'], kind = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
      const shed = await createTask(request, `Shed ${width} ${STAMP}`), lead = await startSession(request, shed, `Shed ${width} ready`)
      const headers = { 'x-walnut-caller-sid': lead }
      const opened = await request.post(`/api/v1/tasks/${shed}/threads/open`, { headers, data: { title: `The asters ${width}`, text: 'The asters came up.', reply: 'Looking at it.', from: 'task', state: 'answered' } })
      expect(opened.status(), await opened.text()).toBe(201)
      const card = ((await opened.json()) as { thread: { id: string } }).thread.id
      const put = await request.patch(`/api/v1/tasks/${shed}/threads/${card}`, { headers, data: { state: 'needs', ask: bed, reply: 'Both beds are dug.', options: picks.map((label) => ({ label })), ...kind } })
      expect(put.ok(), await put.text()).toBe(true)
      type Card = { id: string; state: string; closed?: object; messages: object[] }
      const leads = async () => ((await (await request.get(`/api/v1/tasks/${shed}/threads?rows=whole&limit=100`)).json()) as { threads: Card[] }).threads.find((x) => x.id === card)!.state
      const t = await refusedOver(request, `Asters ${width} ${STAMP}`, bed, picks, undefined, shed)
      expect((await request.patch(`/api/tasks/${t.task}`, { data: { threads_on: true, threads_only: true } })).ok()).toBe(true)
      const report = async (data: object) => { const r = await request.put(`/api/v1/tasks/${t.task}/report`, { headers: { 'x-walnut-caller-sid': t.sid }, data }); expect(r.ok(), await r.text()).toBe(true) }
      await report({ state: 'needs', ask: bed, ask_kind: 'single', ask_options: picks, ask_more: 'Both beds are dug.', ...kind, same_as: card })
      const says = async (text: string) => { const r = await request.post(`/api/v1/sessions/${t.sid}/messages`, { data: { text } }); expect(r.status(), await r.text()).toBe(202) }
      const running = async () => ((await (await request.get(`/api/sessions/${t.sid}`)).json()) as { session?: { work_status?: string; process_status?: string } }).session?.process_status
      await says('The gate squeaks again, by the way.')
      await expect.poll(running, { timeout: 60_000 }).not.toBe('running')
      await report({ state: 'working', next: 'Sweep the path meanwhile' })
      await expect.poll(t.owed, { timeout: 30_000 }).toContain(bed)
      await page.setViewportSize({ width, height: 900 })
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])
      await seedColumns(page, [t.sid])
      await loadHome(page)
      const panel = panelOf(page, t.sid), pane = panel.getByTestId('threads-only-view')
      await pane.getByTestId('org-threads-view-list').click()
      const own = pane.locator('[data-testid="org-thread"]:not([data-copy])', { hasText: bed }).first()
      const answers = async (pick: string) => {
        const box = own.locator('[data-decision-box]').last()
        await expect(box.getByTestId('org-answer-option').filter({ hasText: pick })).toBeEnabled({ timeout: 60_000 })
        if (how === 'press') await box.getByTestId('org-answer-option').filter({ hasText: pick }).click({ timeout: 60_000 })
        else { const field = box.locator('textarea').first(); await field.fill(`${pick}, it is dry`); await field.press('Enter') }
        await expect.poll(async () => [(await t.owed()).includes(bed), await leads()], { timeout: 30_000 }).toEqual([false, 'working'])
      }
      await expect(own.locator('[data-decision-box]').last().getByTestId('org-answer-option')).toHaveCount(2, { timeout: 90_000 })
      for (const [n, pick] of [picks[0]!, picks[1]!].entries()) {
        // A stopped mock session runs no slow turn: this short one ends its process, and the next starts anew.
        if (n) {
          await says('The rake is in the shed.')
          await expect.poll(running, { timeout: 60_000 }).not.toBe('running')
          await expect(own.locator('[data-decision-box]').last().getByTestId('org-answer-option').first()).toBeEnabled({ timeout: 60_000 })
        }
        // The task goes to work on something else first, so his answer waits in its queue. A task at work asks nothing, so he
        // answers on the page as it was a moment before: what it reads of its threads is kept back until then.
        let hears = () => {}
        const late = new Promise<void>((r) => { hears = r }), reads = (url: URL) => url.pathname === `/api/v1/tasks/${t.task}/threads`
        await page.route(reads, async (route) => { await late; await route.fallback().catch(() => {}) })
        await says('slow:900000 Rake the path first.')
        await answers(pick).finally(hears)
        await page.unroute(reads)
        // What he took back before is in his input again, where Send stands in the place of Stop: he clears it.
        await panel.getByRole('textbox', { name: 'Send a message to this session' }).fill('')
        await panel.locator('.chat-stop-btn-icon').first().click()
        await expect.poll(async () => [(await t.owed()).includes(bed), await leads()], { message: `taken back, time ${n + 1}`, timeout: 60_000 }).toEqual([true, 'needs'])
        // No reload and no other page: the choices and the field are his again where they were, each time.
        const box = own.locator('[data-decision-box]').last()
        for (const p of picks) await expect(box.getByTestId('org-answer-option').filter({ hasText: p })).toBeEnabled({ timeout: 30_000 })
        await expect(own.locator('[data-ack-stay-box]')).toHaveCount(0)
      }
      await answers(picks[1]!)
      await expect.poll(async () => (await t.asks()).some((a) => a.summary === bed), { timeout: 60_000 }).toBe(false)
    } finally { await release(request) }
  })
}

for (const width of [1568, 390]) {
  test(`its report asks one thing and a card of its own another, at ${width}: over the chat, each names the other as a decision that waits`, async ({ page, request }) => {
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    test.setTimeout(300_000)
    const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_requests']
    const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
    try {
      const task = await createTask(request, `Asters and gate ${width} ${STAMP}`), sid = await startSession(request, task, `Asters and gate ${width} ready`)
      const headers = { 'x-walnut-caller-sid': sid }, kind = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
      const opened = await request.post(`/api/v1/tasks/${task}/threads/open`, { headers, data: { title: 'The gate', text: 'The gate squeaks.', reply: 'Looking at it.', from: 'task', state: 'answered' } })
      expect(opened.status(), await opened.text()).toBe(201)
      const card = ((await opened.json()) as { thread: { id: string } }).thread.id
      const put = await request.patch(`/api/v1/tasks/${task}/threads/${card}`, { headers, data: { state: 'needs', ask: 'Oil the gate or change it?', reply: 'Both take an hour.', options: [{ label: 'Oil it' }, { label: 'Change it' }], ...kind } })
      expect(put.ok(), await put.text()).toBe(true)
      const report = await request.put(`/api/v1/tasks/${task}/report`, { headers, data: { state: 'needs', ask: 'Which bed for the asters?', ask_kind: 'single', ask_options: ['The north bed', 'The south bed'], ...kind } })
      expect(report.ok(), await report.text()).toBe(true)
      await page.setViewportSize({ width, height: 900 })
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])
      await seedColumns(page, [sid])
      await loadHome(page)
      const top = panelOf(page, sid).getByTestId('top-thread'), key = top.getByTestId('top-thread-elsewhere')
      await expect(top.getByTestId('top-thread-pos')).toHaveText('1 / 2', { timeout: 90_000 })
      await expect(key).toHaveText('Decision on 2 / 2')
      await page.screenshot({ path: test.info().outputPath(`two-decisions-${width}.png`) })
      await key.click()
      await expect(top.getByTestId('top-thread-pos')).toHaveText('2 / 2')
      await expect(key).toHaveText('Decision on 1 / 2')
    } finally { await release(request) }
  })
}

for (const [width, height] of [[1568, 980], [390, 844]] as const) {
  // Only the chat open: the card on its top says what else waits, with one key.
  test(`the card on top of a chat, a question or a letter, says how much else a close left him, ${width} wide`, async ({ page, request }) => {
    test.setTimeout(480_000)
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_time_view', 'threads_choice_reads_box', 'threads_requests']
    const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
    try {
      const picks = ['The north bed', 'The south bed'], q = await refusedOver(request, `Fennel ${width} ${STAMP}`, `Which bed for the fennel ${width} ${STAMP}?`, picks)
      expect((await request.patch(`/api/tasks/${q.task}`, { data: { threads_on: true } })).ok()).toBe(true)
      const lt = await createTask(request, `Barley ${width} ${STAMP}`), ltSid = await startSession(request, lt, `Barley ready ${width} ${STAMP}`), headers = { 'x-walnut-caller-sid': ltSid }
      await expect.poll(async () => (await (await request.get(`/api/tasks/${lt}`)).json()).task?.phase, { timeout: 90_000 }).toBe('NEED_ACTION')
      expect((await request.patch(`/api/tasks/${lt}`, { data: { threads_on: true } })).ok()).toBe(true)
      const sent = await request.post('/api/v1/human-inbox', { headers, data: { subject: `Sign the barley order ${width} ${STAMP}?`, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: 'Pick one. Both were tested and cost the same; the work waits on this.', actions: [{ id: 'a', label: 'Sign it' }, { id: 'b', label: 'Not yet' }] } })
      expect(sent.status(), await sent.text()).toBe(201)
      expect((await request.put(`/api/tasks/${lt}/note`, { data: { content: '## Progress\n- [WAIT] You: order the netting by Friday\n- [WAIT] You: oil the hinge\n' } })).ok()).toBe(true)
      expect((await request.post(`/api/v1/tasks/${lt}/complete`, { headers, data: {} })).status()).toBe(409)
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])
      const topOf = async (sid: string): Promise<Locator> => {
        await page.setViewportSize({ width: 1568, height: 980 })
        await seedColumns(page, [sid])
        await loadHome(page)
        await page.setViewportSize({ width, height })
        return panelOf(page, sid).getByTestId('session-top')
      }
      const letter = await topOf(ltSid)
      await expect(letter.getByTestId('action-strip-key')).toHaveText('2 more wait on you', { timeout: 90_000 })
      await page.screenshot({ path: test.info().outputPath(`top-letter-${width}.png`) })
      // Beside a question they have no box yet: the same key, which opens the card whole with their words under its choices.
      const question = await topOf(q.sid), key = question.getByTestId('top-thread-more-asked')
      await expect(key).toHaveText('2 more wait on you', { timeout: 90_000 })
      await expect(key).toBeInViewport()
      await page.screenshot({ path: test.info().outputPath(`top-question-${width}.png`) })
      await key.click()
      const card = page.locator('[data-testid="org-thread"]:not([data-copy])', { hasText: `Which bed for the fennel ${width}` }), left = card.getByTestId('action-left-too').locator('visible=true').first()
      await expect(left).toHaveText('Also left for you when this task was closed: order the netting by Friday; oil the hinge', { timeout: 30_000 })
      await page.screenshot({ path: test.info().outputPath(`whole-question-${width}.png`) })
      await card.getByTestId('org-answer-option').filter({ hasText: picks[0]!, visible: true }).first().click()
      await expect.poll(async () => (await q.owed()).length, { timeout: 60_000 }).toBe(2)
      await expect(card.getByTestId('action-left-too').locator('visible=true')).toHaveCount(0, { timeout: 60_000 })
    } finally { await release(request) }
  })
}

for (const [width, height] of [[1568, 980], [390, 844]] as const) {
  test(`he takes an answer back before the task read it, the page open, ${width} wide: the letter asks again where it stood, with no reload`, async ({ page, request }) => {
    test.setTimeout(480_000)
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_time_view', 'threads_choice_reads_box', 'threads_requests', 'letters_as_threads']
    const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
    try {
      // At work on something else, so his answer waits in its queue.
      const works = async (sid: string) => { const r = await request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: 'slow:900000 Rake the path first.' } }); expect(r.status(), await r.text()).toBe(202) }
      const at = async (name: string, on: boolean) => {
        const task = await createTask(request, `${name} ${width} ${STAMP}`), sid = await startSession(request, task, `${name} ready ${width} ${STAMP}`), headers = { 'x-walnut-caller-sid': sid }
        await expect.poll(async () => (await (await request.get(`/api/tasks/${task}`)).json()).task?.phase, { timeout: 90_000 }).toBe('NEED_ACTION')
        expect((await request.patch(`/api/tasks/${task}`, { data: { threads_on: on } })).ok()).toBe(true)
        return { task, sid, headers }
      }
      const shown = async (sid: string): Promise<Locator> => {
        await page.setViewportSize({ width: 1568, height: 980 })
        await seedColumns(page, [sid])
        await loadHome(page)
        await page.setViewportSize({ width, height })
        return panelOf(page, sid)
      }
      const stops = async (panel: Locator) => { await panel.getByRole('textbox', { name: 'Send a message to this session' }).fill(''); await panel.locator('.chat-stop-btn-icon').first().click() }
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])

      // Its task keeps threads, so the letter waits on a card, or does not, and the letter itself waits above the chat.
      for (const [how, on] of [['press', true], ['words', true], ['press', false], ['words', false]] as const) {
        const name = `${how}${on ? '' : ', no threads'}`, w = await at(`Barley by ${name}`, on), subject = `Sign the barley order by ${name} ${width} ${STAMP}?`
        const sent = await request.post('/api/v1/human-inbox', { headers: w.headers, data: { subject, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: 'Pick one. Both were tested and cost the same; the work waits on this.', actions: [{ id: 'a', label: 'Sign it' }, { id: 'b', label: 'Not yet' }] } })
        expect(sent.status(), await sent.text()).toBe(201)
        const pane = await shown(w.sid), card = pane.getByTestId('session-top'), options = card.locator(ASKED_OPTIONS).locator('visible=true')
        await expect(options).toHaveText(['Sign it', 'Not yet'], { timeout: 90_000 })
        await works(w.sid)
        const input = pane.getByRole('textbox', { name: 'Send a message to this session' })
        if (how === 'press') await options.filter({ hasText: 'Sign it' }).click()
        else { const field = card.locator('textarea').locator('visible=true').first(); await field.fill('Sign half of it'); await field.press('Enter') }
        await expect(options).toHaveCount(0, { timeout: 60_000 })
        // In the chat it stands as what he picked or typed, waiting to be read.
        await expect(pane.getByText(how === 'press' ? 'Sign it' : 'Sign half of it', { exact: true }).locator('visible=true').last()).toBeVisible()
        await expect(pane.getByText('[Letter reply]')).toHaveCount(0)
        await page.screenshot({ path: test.info().outputPath(`letter-${how}-${on ? 'on' : 'off'}-answered-${width}.png`) })
        // Put away as answered, it comes back to the inbox to ask.
        const { id: letterId } = await sent.json() as { id: string }
        if (how === 'press') expect((await request.post(`/api/v1/human-inbox/${letterId}/archive`, { data: { archived: true } })).ok()).toBe(true)
        await stops(pane)
        // At once, not when the minute of the answer he gave is over.
        await expect(options).toHaveText(['Sign it', 'Not yet'], { timeout: 20_000 })
        await expect(options.first()).toBeEnabled()
        // His words are in his input again, and nothing Walnut wrote around them.
        await expect(input).toHaveValue(how === 'press' ? 'Sign it' : 'Sign half of it')
        await page.screenshot({ path: test.info().outputPath(`letter-${how}-${on ? 'on' : 'off'}-back-${width}.png`) })
        if (width < 600) continue // A phone's chat covers the way to the inbox, which reads the same letter at any width.
        // Opened in the inbox it asks there too, and the card behind it, which reads the same letter, goes on asking.
        await page.getByRole('button', { name: /^Notifications/ }).locator('visible=true').first().click()
        const panel = page.locator('.notification-panel'), reader = page.locator('.hib-reader')
        await panel.locator('.nfc-rail-btn').filter({ hasText: 'Inbox' }).click()
        const row = panel.locator('.hib-row').filter({ hasText: subject })
        await expect(row.getByTestId('letter-badge')).toHaveText('Action needed')
        await row.locator('.hib-subject').click()
        await expect(reader.locator('.hib-action-btn')).toHaveText([/Sign it$/, /Not yet$/], { timeout: 20_000 })
        await expect(reader.locator('.hib-action-btn').first()).toBeEnabled()
        await page.screenshot({ path: test.info().outputPath(`letter-${how}-${on ? 'on' : 'off'}-opened-${width}.png`) })
        await expect(reader.getByText('Replied', { exact: true }).locator('visible=true')).toHaveCount(0)
        await page.keyboard.press('Escape')
        if (await panel.isVisible()) await panel.getByRole('button', { name: 'Close', exact: true }).first().click()
        await expect(options).toHaveText(['Sign it', 'Not yet'])
        expect((await request.post(`/api/v1/tasks/${w.task}/complete`, { headers: w.headers, data: {} })).status(), 'the letter still waits on him').toBe(409)
      }
    } finally { await release(request) }
  })
}

/** Where each line queued for the session is on its way: `taken` by the turn, `written` behind it. A Stop before then keeps his words as not sent, with a Retry, and gives none back. */
const linesOf = (request: APIRequestContext, sid: string) => async (): Promise<string[]> =>
  ((await (await request.get(`/api/v1/sessions/${sid}/queue`)).json()) as { messages: Array<{ stage: string }> }).messages.map((m) => m.stage)
/** What the page sends can be kept back a moment. Call it before the page loads. */
async function sendsHeld(page: Page): Promise<{ hold: () => void; go: () => void }> {
  let kept: Array<() => void> | null = null
  const pass = (send: () => void): void => { if (kept) kept.push(send); else send() }
  await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => { const server = ws.connectToServer(); ws.onMessage((m) => pass(() => server.send(m))) })
  await page.route('**/api/v1/human-inbox/*/answer', (r) => pass(() => { void r.continue() }))
  return { hold: () => { kept = [] }, go: () => { const all = kept ?? []; kept = null; for (const send of all) send() } }
}
/**
 * `answers` waits in the session's queue behind a turn at work on something else. A turn takes the question off the chat's top, so he
 * answers first and the turn begins before his answer arrives.
 */
async function behindATurn(request: APIRequestContext, sid: string, sends: { hold: () => void; go: () => void }, answers: () => Promise<void>): Promise<void> {
  sends.hold()
  await answers()
  const r = await request.post(`/api/v1/sessions/${sid}/messages`, { data: { text: 'slow:900000 Rake the path first.' }, headers: { 'x-walnut-caller-sid': sid } })
  expect(r.status(), await r.text()).toBe(202)
  await expect.poll(linesOf(request, sid), { timeout: 60_000 }).toEqual(['taken'])
  sends.go()
  await expect.poll(linesOf(request, sid), { timeout: 30_000 }).toEqual(['taken', 'written'])
}

// A Stop gives him his unread answer back in the message box. Answered otherwise where it was asked, those words are what he
// decided against, one press of Enter from being sent: they leave the box, and what he typed beside them stays.
for (const [width, height] of [[1568, 980], [390, 844]] as const) {
  test(`an answer he took back leaves the message box once he answers otherwise, ${width} wide: a letter and a question on a card, his own words beside it kept, a reload between`, async ({ page, request }) => {
    test.setTimeout(480_000)
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_time_view', 'threads_choice_reads_box', 'threads_requests', 'letters_as_threads']
    const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
    try {
      const shown = async (sid: string): Promise<Locator> => {
        await page.setViewportSize({ width: 1568, height: 980 })
        await seedColumns(page, [sid])
        await loadHome(page)
        await page.setViewportSize({ width, height })
        return panelOf(page, sid)
      }
      const sends = await sendsHeld(page)
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])
      const task = await createTask(request, `Millet ${width} ${STAMP}`), sid = await startSession(request, task, `Millet ready ${width} ${STAMP}`)
      await expect.poll(async () => (await (await request.get(`/api/tasks/${task}`)).json()).task?.phase, { timeout: 90_000 }).toBe('NEED_ACTION')
      expect((await request.patch(`/api/tasks/${task}`, { data: { threads_on: true } })).ok()).toBe(true)
      const sent = await request.post('/api/v1/human-inbox', { headers: { 'x-walnut-caller-sid': sid }, data: { subject: `Sign the millet order ${width} ${STAMP}?`, type: 'action_required', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes', markdown: 'Pick one. Both cost the same.', actions: [{ id: 'a', label: 'Sign it' }, { id: 'b', label: 'Not yet' }] } })
      expect(sent.status(), await sent.text()).toBe(201)
      const { id: letterId } = await sent.json() as { id: string }
      const t = await refusedOver(request, `Millet beds ${width} ${STAMP}`, `Which bed for the millet ${width} ${STAMP}?`, ['The north bed', 'The south bed'], undefined, undefined, false)
      expect((await request.patch(`/api/tasks/${t.task}`, { data: { threads_on: true } })).ok()).toBe(true)

      // A question of the task's own report, on its card, answered in words both times.
      const other = await createTask(request, `Millet rows ${width} ${STAMP}`), r = { task: other, sid: await startSession(request, other, `Millet rows ready ${width} ${STAMP}`) }
      await expect.poll(async () => (await (await request.get(`/api/tasks/${other}`)).json()).task?.phase, { timeout: 90_000 }).toBe('NEED_ACTION')
      expect((await request.patch(`/api/tasks/${other}`, { data: { threads_on: true } })).ok()).toBe(true)
      const report = await request.put(`/api/v1/tasks/${other}/report`, { headers: { 'x-walnut-caller-sid': r.sid }, data: { state: 'needs', ask: `Which rows for the millet ${width} ${STAMP}?`, ask_kind: 'single', ask_options: ['The east bed', 'The west bed'], ask_more: 'Both are dug.', user_kind: 'user_own', user_kind_why: 'The spec plays a decision only the user makes' } })
      expect(report.ok(), await report.text()).toBe(true)

      for (const q of [
        { how: 'letter', sid, picks: ['Sign it', 'Not yet'], elsewhere: () => request.post(`/api/v1/human-inbox/${letterId}/answer`, { data: { actionId: 'b' } }) },
        { how: 'card', sid: t.sid, picks: ['The north bed', 'The south bed'], elsewhere: undefined },
        { how: 'typed', sid: r.sid, picks: ['The east bed', 'The west bed'], elsewhere: undefined },
      ]) {
        let pane = await shown(q.sid)
        const options = () => pane.getByTestId('session-top').locator(ASKED_OPTIONS).locator('visible=true')
        const input = () => pane.getByRole('textbox', { name: 'Send a message to this session' })
        await expect(options()).toHaveText(q.picks, { timeout: 90_000 })
        const types = async (words: string) => { const field = pane.getByTestId('session-top').locator('textarea').locator('visible=true').first(); await field.fill(words); await field.press('Enter') }
        await behindATurn(request, q.sid, sends, () => (q.how === 'typed' ? types(q.picks[0]!) : options().first().click()))
        await expect(options()).toHaveCount(0, { timeout: 60_000 })
        await pane.locator('.chat-stop-btn-icon').first().click()
        await expect(input()).toHaveValue(new RegExp(`${q.picks[0]}$`), { timeout: 30_000 })
        const back = await input().inputValue()
        await expect(options()).toHaveText(q.picks, { timeout: 60_000 })
        await input().press('End')
        for (let n = 0; n < 2; n++) await input().press('Shift+Enter')
        await input().pressSequentially('And oil the hinge.')
        await expect(input()).toHaveValue(`${back}\n\nAnd oil the hinge.`)
        await page.screenshot({ path: test.info().outputPath(`given-back-${q.how}-${width}.png`) })
        pane = await shown(q.sid)
        await expect(input()).toHaveValue(`${back}\n\nAnd oil the hinge.`, { timeout: 60_000 })
        await expect(options()).toHaveText(q.picks, { timeout: 60_000 })
        // The phone's width: he answers the letter on another device, this page only open.
        if (width < 600 && q.elsewhere) expect((await q.elsewhere()).ok()).toBe(true)
        else if (q.how === 'typed') await types('The west bed, it is wide')
        else await options().last().click()
        await expect(input()).toHaveValue('And oil the hinge.', { timeout: 30_000 })
        await page.screenshot({ path: test.info().outputPath(`given-back-${q.how}-answered-${width}.png`) })
        // And so it stays, on a page loaded again.
        pane = await shown(q.sid)
        await expect(input()).toHaveValue('And oil the hinge.', { timeout: 60_000 })
      }
    } finally { await release(request) }
  })
}

// Both windows hold the words a Stop gave back, each with its caret in the box, so neither follows what the other stores.
for (const both of [false, true]) test(`an answer he took back, two windows open on its task: he answers otherwise in one, and ${both ? 'what he typed in each stays in it' : 'what he typed there stays, a reload included'}`, async ({ page, request, context }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_time_view', 'threads_choice_reads_box', 'threads_requests', 'letters_as_threads']
  const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
  try {
    const t = await refusedOver(request, `Rye beds ${both} ${STAMP}`, `Which bed for the rye ${both} ${STAMP}?`, ['The north bed', 'The south bed'], undefined, undefined, false)
    expect((await request.patch(`/api/tasks/${t.task}`, { data: { threads_on: true } })).ok()).toBe(true)
    const second = await context.newPage(), shown = async (p: Page): Promise<Locator> => { await seedColumns(p, [t.sid]); await loadHome(p); return panelOf(p, t.sid) }
    for (const p of [page, second]) { await p.setViewportSize({ width: 1568, height: 980 }); await isolateUiPrefs(p); await pinPageFlags(p, THREADS, []) }
    const sends = await sendsHeld(page)
    let one = await shown(page)
    const two = await shown(second)
    // The window opened last is in front, and one behind it draws no frame for a click to wait on.
    await page.bringToFront()
    const input = (panel: Locator) => panel.getByRole('textbox', { name: 'Send a message to this session' }), options = one.getByTestId('session-top').locator(ASKED_OPTIONS).locator('visible=true')
    await expect(options).toHaveText(['The north bed', 'The south bed'], { timeout: 90_000 })
    await behindATurn(request, t.sid, sends, () => options.first().click())
    await expect(options).toHaveCount(0, { timeout: 60_000 })
    await input(two).focus()
    await one.locator('.chat-stop-btn-icon').first().click()
    for (const panel of [one, two]) await expect(input(panel)).toHaveValue(/The north bed$/, { timeout: 30_000 })
    await expect(options).toHaveText(['The north bed', 'The south bed'], { timeout: 60_000 })
    await input(one).press('End')
    for (let n = 0; n < 2; n++) await input(one).press('Shift+Enter')
    await input(one).pressSequentially('And oil the hinge.')
    // Stored, and the other window has not followed it.
    await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `draft:session:${t.sid}`), { timeout: 10_000 }).toMatch(/The north bed\n\nAnd oil the hinge\.$/)
    if (both) {
      await input(two).press('End')
      for (let n = 0; n < 2; n++) await input(two).press('Shift+Enter')
      await input(two).pressSequentially('The soil is dry.')
      await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `draft:session:${t.sid}`), { timeout: 10_000 }).toMatch(/The north bed\n\nThe soil is dry\.$/)
    }
    await options.last().click()
    await expect(input(one)).toHaveValue('And oil the hinge.', { timeout: 30_000 })
    await expect(input(two)).toHaveValue(both ? 'The soil is dry.' : 'And oil the hinge.', { timeout: 30_000 })
    // The second window wrote the draft last: the first keeps what it holds. The draft holds one of the two, so a reload is no part of this.
    if (both) { await expect(input(one)).toHaveValue('And oil the hinge.'); return }
    one = await shown(page)
    await expect(input(one)).toHaveValue('And oil the hinge.', { timeout: 60_000 })
    await second.close()
  } finally { await release(request) }
})

for (const alone of [true, false]) {
  test(`he writes in the chat, answers on the card and takes that answer back, ${alone ? 'the one thing left' : 'two other things left beside it'}: the card asks again, and the top counts it once`, async ({ page, request }) => {
    test.setTimeout(480_000)
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_time_view', 'threads_choice_reads_box', 'threads_requests']
    const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
    try {
      const bed = `Which bed for the sage ${alone} ${STAMP}?`, t = await refusedOver(request, `Sage ${alone} ${STAMP}`, bed, ['The north bed', 'The south bed'], undefined, undefined, !alone)
      expect((await request.patch(`/api/tasks/${t.task}`, { data: { threads_on: true } })).ok()).toBe(true)
      const says = async (text: string) => { const r = await request.post(`/api/v1/sessions/${t.sid}/messages`, { data: { text } }); expect(r.status(), await r.text()).toBe(202) }
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])
      await seedColumns(page, [t.sid])
      await loadHome(page)
      const panel = panelOf(page, t.sid), top = panel.getByTestId('session-top'), options = top.locator(ASKED_OPTIONS).locator('visible=true')
      await expect(options).toHaveText(['The north bed', 'The south bed'], { timeout: 90_000 })
      await says('The gate squeaks again, by the way.')
      await expect(panel.getByText('I processed your message: The gate squeaks again').first()).toBeVisible({ timeout: 90_000 })
      await expect.poll(async () => (await (await request.get(`/api/tasks/${t.task}`)).json()).task?.phase, { timeout: 90_000 }).toBe('NEED_ACTION')
      await says('slow:900000 Rake the path first.')
      await expect(options).toHaveCount(2)
      await options.first().click()
      await expect(options).toHaveCount(0, { timeout: 60_000 })
      await panel.locator('.chat-stop-btn-icon').first().click()
      await expect(options).toHaveText(['The north bed', 'The south bed'], { timeout: 60_000 })
      await expect.poll(t.owed, { timeout: 60_000 }).toHaveLength(alone ? 1 : 3)
      const said = panel.getByText(/\d+ more waits? on you/).locator('visible=true')
      await page.screenshot({ path: test.info().outputPath(`count-${alone}.png`) })
      const counted = () => expect.poll(() => said.allInnerTexts(), { timeout: 60_000 }).toEqual(alone ? [] : ['2 more wait on you'])
      await counted()
      await loadHome(page)
      await expect(options).toHaveText(['The north bed', 'The south bed'], { timeout: 90_000 })
      await counted()
    } finally { await release(request) }
  })
}

for (const width of [1568, 390]) {
  test(`its Threads are off and its report asks one thing, then another, at ${width}: each has a box with its choices over the chat, after a reload too, and a press on one leaves the other`, async ({ page, request }) => {
    const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
    test.setTimeout(300_000)
    const THREADS = [...PROD, 'ask_threads', 'threads_leave_at_once', 'threads_requests']
    const release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(THREADS.map((k) => [k, true])) })
    try {
      const task = await createTask(request, `Lupins ${width} ${STAMP}`), sid = await startSession(request, task, `Lupins ${width} ready`)
      expect((await request.patch(`/api/tasks/${task}`, { data: { threads_on: false } })).ok()).toBe(true)
      const asks = [{ ask: 'Which bed for the lupins?', picks: ['The north bed', 'The south bed'] }, { ask: 'Which day for the raking?', picks: ['Saturday', 'Sunday'] }] as const
      for (const q of asks) {
        const report = await request.put(`/api/v1/tasks/${task}/report`, { headers: { 'x-walnut-caller-sid': sid }, data: { state: 'needs', ask: q.ask, ask_kind: 'single', ask_options: q.picks, user_kind: 'user_own', user_kind_why: 'a choice about the garden plan' } })
        expect(report.ok(), await report.text()).toBe(true)
      }
      await page.setViewportSize({ width, height: 900 })
      await isolateUiPrefs(page)
      await pinPageFlags(page, THREADS, [])
      await seedColumns(page, [sid])
      await loadHome(page)
      const panel = panelOf(page, sid), top = panel.getByTestId('org-thread'), strip = stripOf(page, sid), item = strip.getByTestId('action-item')
      const waits = async () => (await statusOf(request, task) as { actions?: Array<{ kind: string; summary: string }> }).actions?.filter((a) => a.kind === 'ask').map((a) => a.summary).sort() ?? []
      const draws = async (box: Locator, picks: readonly string[]) => {
        await expect(box.getByTestId('org-answer-option')).toHaveText([...picks], { timeout: 60_000 })
        for (const option of await box.getByTestId('org-answer-option').all()) await expect(option).toBeVisible()
      }
      await expect.poll(waits, { timeout: 60_000 }).toEqual(asks.map((q) => q.ask).sort())
      // The newest has its box; the older one is a press away, in its own.
      await expect(top.getByTestId('org-thread-title')).toHaveText(asks[1].ask, { timeout: 60_000 })
      await draws(top, asks[1].picks)
      await panel.getByTestId('action-strip-key').click({ timeout: 15_000 })
      await expect(item.getByTestId('action-summary')).toHaveText(asks[0].ask)
      await draws(item, asks[0].picks)
      await page.screenshot({ path: test.info().outputPath(`off-both-${width}.png`) })
      await panel.getByRole('button', { name: 'Show', exact: true }).click({ timeout: 15_000 })
      await top.getByTestId('org-answer-option').filter({ hasText: asks[1].picks[0] }).click({ timeout: 15_000 })
      await expect.poll(waits, { timeout: 60_000 }).toEqual([asks[0].ask])
      await page.reload()
      const older = panel.getByTestId('org-answer-option').filter({ hasText: asks[0].picks[0] })
      await expect(older).toBeVisible({ timeout: 60_000 })
      await expect(panel).toContainText(asks[0].ask)
      await page.screenshot({ path: test.info().outputPath(`off-left-${width}.png`) })
      await older.click({ timeout: 15_000 })
      await expect.poll(waits, { timeout: 60_000 }).toEqual([])
    } finally { await release(request) }
  })
}

test('the switch off: no strip', async ({ page, request }) => {
  await setFlag(request, false)
  await openHome(page, ids.letterSid)
  const card = await showSectionCard(page, 'needs', ids.letter)
  await expect(asksOf(card).getByRole('button', { name: 'Renew', exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(stripOf(page, ids.letterSid)).toHaveCount(0)
  await setFlag(request, true)
})
