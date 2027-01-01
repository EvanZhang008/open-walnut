/**
 * The question a task asks in its report (the card above its chat, and under its row) is over, and another one asked, while he types his
 * answer (web/src/components/actions/ask-words.tsx). His words, his caret and what he types on with stand in a field of their own under
 * the new question, which says what they were written for; the new question's field gets none of them. They are there after a reload,
 * and go by his press alone, to the question they name, while the new one waits on. Letters an input method still composes, and a
 * recording, hold the card on the question they are for. A question that comes beside his leaves the card where he writes, and the same
 * question under another id keeps its field. Real server, real keys, invented garden words.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { holdApprovalsLock } from './approvals-lock'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { presetPanelDesign, setStatusSectionOpen, showSectionCard, asksOf } from './status-section-helpers'
import { FULL, stubEngine, useSyntheticMic } from './stt-failure-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.MY_OUT ?? 'test-results/report-question-next'
const SIZES = [[1568, 995], [800, 600], [390, 844]] as const
const FIRST = { ask: 'Pine bark or oak bark?', ask_options: [{ label: 'Pine' }, { label: 'Oak' }] }
// The report says that the first is over, or that one would wait on beside it (core/open-ask-kept.ts).
const SECOND = { ask: 'May I dig out the old rose bed?', ask_options: [{ label: 'Dig it out' }, { label: 'Leave it' }], close_why: 'The bark is ordered already' }
const WORDS = 'Yes, the coarse one please', MORE = ', two bags for the long bed'
const made: string[] = []
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'parallel' })
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('These checks write tasks: run them on a test server, never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(PORT)).walnutHome, { action_needed_everywhere: true, top_thread: true, task_threads: true })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of made) await removeTask(request, id) })

type Item = { id: string; kind: string; summary: string; decision?: string }
const asks = async (request: APIRequestContext, task: string): Promise<Item[]> =>
  (((await (await request.get(`/api/tasks/${task}`)).json()).task?.user_status?.actions ?? []) as Item[]).filter((i) => i.kind === 'ask')
/** The task's agent asks `q` in its report, by its session `sid`. */
const report = async (request: APIRequestContext, { task, sid }: { task: string; sid: string }, q: object) => {
  const res = await request.put(`/api/v1/tasks/${task}/report`, { headers: { 'x-walnut-caller-sid': sid }, data: { state: 'needs', ask_kind: 'single', user_kind: 'user_own', user_kind_why: 'Only he knows the garden', ...q } })
  expect(res.ok(), await res.text()).toBe(true)
}
/** It asks the second question, and says the first is over: two questions of a task wait side by side else. */
const askNext = async (request: APIRequestContext, at: { task: string; sid: string }) => {
  const { task } = await (await request.get(`/api/tasks/${at.task}`)).json() as { task: { status_report: { ask_id: string } } }
  await report(request, at, { ...SECOND, close_why: `${task.status_report.ask_id}: The next question takes its place.` })
}
const says = async (request: APIRequestContext, sid: string): Promise<string> =>
  ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ text?: string }> }).messages?.map((m) => m.text ?? '').join('\n') ?? ''

interface Stage { task: string; sid: string; strip: Locator; card: Locator; field: Locator; left: Locator; own: Locator }
/** A task with Threads `on` or off whose report asks the first question, its chat open at `w` x `h`. */
async function asked(page: Page, request: APIRequestContext, [w, h]: readonly [number, number], on: boolean): Promise<Stage> {
  const { task: { id: task } } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Long bed ${made.length} ${STAMP}`, project: `Garden ${STAMP}`, source: 'local' })
  made.push(task)
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: on })
  await send(request, 'patch', `/api/tasks/${task}`, { phase: 'NEED_ACTION' })
  await report(request, { task, sid }, FIRST)
  await expect.poll(async () => (await asks(request, task)).map((i) => i.summary), { timeout: 60_000 }).toEqual([FIRST.ask])
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page)
  await seedColumns(page, [sid])
  await loadHome(page)
  const on1 = await stage(page, task, sid)
  // The page hears of a change from here on: one made as it still loads is no part of this walk.
  await page.keyboard.press('Shift', { delay: 1_500 })
  return on1
}
async function stage(page: Page, task: string, sid: string): Promise<Stage> {
  const strip = page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`).getByTestId('session-action-needed')
  await expect(strip).toBeVisible({ timeout: 60_000 })
  const card = strip.getByTestId('action-item'), left = strip.getByTestId('ask-words-left')
  return { task, sid, strip, card, field: card.locator('.org-answer-words textarea'), left, own: left.locator('textarea') }
}
const still = (page: Page, name: string) => page.screenshot({ path: `${STILLS}/${name}.png`, animations: 'disabled' })
const caretOf = (field: Locator) => field.evaluate((el) => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])

for (const [w, h] of SIZES) for (const on of [true, false]) test(`the report asks another question as he types: his words and his caret stay, Threads ${on ? 'on' : 'off'}, ${w} x ${h}`, async ({ page, request }) => {
  const { task, sid, card, field, left, own } = await asked(page, request, [w, h], on)
  await field.click()
  await page.keyboard.type(WORDS)
  // He goes back into his words, and types on in the middle of them as the question changes.
  const at = WORDS.indexOf(' please')
  for (let i = WORDS.length; i > at; i--) await page.keyboard.press('ArrowLeft')
  const typing = page.keyboard.type(MORE, { delay: 90 })
  await askNext(request, { task, sid })
  await typing
  await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
  const whole = WORDS.slice(0, at) + MORE + WORDS.slice(at)
  await still(page, `live-${w}-${on ? 'on' : 'off'}`)
  await expect(own).toHaveValue(whole)
  await expect(own).toBeFocused()
  expect(await caretOf(own), 'his caret, where he typed').toEqual([at + MORE.length, at + MORE.length])
  await expect(own).toBeInViewport({ ratio: 1 })
  await expect(left).toContainText(FIRST.ask)
  await expect(left).toContainText('no longer open')
  await expect(field, 'the new question gets none of them').toHaveValue('')
  await expect(card.getByText(SECOND.ask).first()).toBeInViewport({ ratio: 1 })
  // After a reload they are where they were.
  await page.reload()
  const again = await stage(page, task, sid)
  await expect(again.card).toContainText(SECOND.ask, { timeout: 30_000 })
  await expect(again.own).toHaveValue(whole)
  await expect(again.field).toHaveValue('')
  await still(page, `reload-${w}-${on ? 'on' : 'off'}`)
  // By his press they go to the question they name, and the new one waits on.
  await again.own.click()
  await page.keyboard.press('Enter')
  await expect(again.own).toHaveValue('', { timeout: 15_000 })
  await still(page, `went-${w}-${on ? 'on' : 'off'}`)
  await expect.poll(() => says(request, sid), { timeout: 60_000 }).toContain(`Answer to "${FIRST.ask}": ${whole}`)
  await page.keyboard.press('Shift', { delay: 2_000 })
  await still(page, `sent-${w}-${on ? 'on' : 'off'}`)
  expect((await asks(request, task)).map((i) => i.summary), 'the new question waits').toEqual([SECOND.ask])
  await expect(again.card).toContainText(SECOND.ask)
  await expect(again.card.getByTestId('org-answer-option').first()).toBeEnabled()
})

for (const [w, h] of [SIZES[0], SIZES[2]]) test(`his caret in the empty field as the question changes: what he types lands in that field, never on a choice, ${w}`, async ({ page, request }) => {
  const { task, sid, card, field, own } = await asked(page, request, [w, h], false)
  await field.click()
  await askNext(request, { task, sid })
  await expect(card).toContainText(SECOND.ask, { timeout: 30_000 })
  await page.keyboard.type(WORDS, { delay: 20 })
  await expect(own).toHaveValue(WORDS)
  await expect(field).toHaveValue('')
  expect((await asks(request, task)).map((i) => i.summary)).toEqual([SECOND.ask])
})

for (const [w, h] of [SIZES[0], SIZES[2]]) for (const on of [true, false]) test(`letters an input method composes hold the card till they are written, Threads ${on ? 'on' : 'off'}, ${w}`, async ({ page, request }) => {
  const { task, sid, card, field, own } = await asked(page, request, [w, h], on)
  await field.click()
  await page.keyboard.type('Pine, ')
  const cdp = await page.context().newCDPSession(page)
  for (const text of ['n', 'ni']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  await askNext(request, { task, sid })
  await expect.poll(async () => (await asks(request, task)).map((i) => i.summary), { timeout: 60_000 }).toEqual([SECOND.ask])
  await page.keyboard.press('Shift', { delay: 2_000 })
  await expect(card, 'the card he composes in').toContainText(FIRST.ask)
  await cdp.send('Input.imeSetComposition', { text: 'nih', selectionStart: 3, selectionEnd: 3 })
  // "ni", as the input method writes it.
  await cdp.send('Input.insertText', { text: '\u4f60' })
  await expect(card).toContainText(SECOND.ask, { timeout: 10_000 })
  await page.keyboard.type(WORDS, { delay: 20 })
  await expect(own).toHaveValue(`Pine, \u4f60${WORDS}`)
  await expect(field).toHaveValue('')
})

for (const [w, h] of [SIZES[0], SIZES[2]]) for (const on of [true, false]) test(`a recording for his answer goes on, and its words stay with his question, Threads ${on ? 'on' : 'off'}, ${w}`, async ({ page, request }) => {
  await useSyntheticMic(page)
  const engine = await stubEngine(page, '')
  const { task, sid, card, field, own } = await asked(page, request, [w, h], on)
  const mic = card.locator('.org-answer-words .mic-btn')
  await mic.click()
  await expect(mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
  await askNext(request, { task, sid })
  await expect.poll(async () => (await asks(request, task)).map((i) => i.summary), { timeout: 60_000 }).toEqual([SECOND.ask])
  await page.keyboard.press('Shift', { delay: 2_000 })
  await expect(card).toContainText(FIRST.ask)
  await expect(mic, 'it records on').toHaveClass(/mic-recording/)
  engine.phase = 'recovered'
  await mic.click()
  await expect(card).toContainText(SECOND.ask, { timeout: 20_000 })
  await expect(own).toHaveValue(FULL, { timeout: 20_000 })
  await expect(field).toHaveValue('')
})

test('the same question under another id, as its report is older than the task\'s last move, keeps its field as he types', async ({ page, request }) => {
  const { task, sid, card, field, left } = await asked(page, request, SIZES[0], false)
  // The end of its first turn may move the task after its report: asked again until the question goes by its own id.
  await expect(async () => { await report(request, { task, sid }, FIRST); expect((await asks(request, task)).map((i) => i.decision)).toEqual([undefined]) }).toPass({ timeout: 60_000 })
  await expect(card).toHaveAttribute('data-item-id', (await asks(request, task))[0]!.id, { timeout: 30_000 })
  const [was] = await asks(request, task)
  await field.click()
  await page.keyboard.type(WORDS)
  // A move right after the report is taken for the report's own (user-status.ts REPORT_CLOCK_SLACK_MS): moved till it is older than that.
  await expect(async () => {
    for (const phase of ['IN_PROGRESS', 'NEED_ACTION']) await send(request, 'patch', `/api/tasks/${task}`, { phase })
    expect((await asks(request, task)).map((i) => [i.summary, i.id === was!.id])).toEqual([[FIRST.ask, false]])
  }).toPass({ timeout: 60_000, intervals: [1_000] })
  await expect(card).not.toHaveAttribute('data-item-id', was!.id, { timeout: 30_000 })
  await page.keyboard.type(MORE, { delay: 20 })
  await expect(field).toHaveValue(WORDS + MORE)
  await expect(left).toHaveCount(0)
  await page.reload()
  const again = await stage(page, task, await page.locator('.main-page-session-column .session-panel').first().getAttribute('data-session-id') as string)
  await expect(again.field).toHaveValue(WORDS + MORE)
  await expect(again.left).toHaveCount(0)
})

for (const on of [true, false]) test(`another question beside his leaves the card where he writes, Threads ${on ? 'on' : 'off'}`, async ({ page, request }) => {
  const { task, sid, card, field, left } = await asked(page, request, SIZES[0], on)
  await field.click()
  await page.keyboard.type(WORDS)
  await report(request, { task, sid }, SECOND)
  await expect.poll(async () => (await asks(request, task)).map((i) => i.summary).sort(), { timeout: 60_000 }).toEqual([SECOND.ask, FIRST.ask].sort())
  await page.keyboard.type(MORE, { delay: 90 })
  await expect(card).toContainText(FIRST.ask)
  await expect(field).toHaveValue(WORDS + MORE)
  await expect(field).toBeFocused()
  await expect(left).toHaveCount(0)
  await still(page, `beside-${on ? 'on' : 'off'}`)
  await page.keyboard.press('Enter')
  await expect.poll(() => says(request, sid), { timeout: 60_000 }).toContain(`Answer to "${FIRST.ask}": ${WORDS}${MORE}`)
  await expect.poll(async () => (await asks(request, task)).map((i) => i.summary), { timeout: 60_000, message: 'the other one waits' }).toEqual([SECOND.ask])
})

test.describe('with an approval of its own', () => {
  holdApprovalsLock('test')
  test('an approval that comes beside the question he answers leaves the card where he writes', async ({ page, request }) => {
    const { task, sid, card, field, strip } = await asked(page, request, SIZES[0], false)
    await field.click()
    await page.keyboard.type(WORDS)
const put = await request.post('/api/v1/approvals', { headers: { 'x-walnut-caller-sid': sid }, data: { what: `Turn on the sprinkler ${STAMP}`, cwd: '/tmp', command: 'sprinkler-test.sh' } })
    expect(put.ok(), await put.text()).toBe(true)
    await expect(strip).toHaveAttribute('data-pages', '2', { timeout: 60_000 })
    await page.keyboard.type(MORE, { delay: 20 })
    await expect(field).toHaveValue(WORDS + MORE)
    await expect(field).toBeFocused()
    await expect(card).toContainText(FIRST.ask)
    // His own step goes on to the other, and back to his words.
    await strip.getByTestId('action-page-prev').click()
    await expect(card).toContainText('Turn on the sprinkler')
    await strip.getByTestId('action-page-next').click()
    await expect(field).toHaveValue(WORDS + MORE)
    expect((await asks(request, task)).map((i) => i.summary)).toEqual([FIRST.ask])
  })
})

test('under the task\'s row his words stand the same way', async ({ page, request }) => {
  const { task, sid } = await asked(page, request, SIZES[0], false)
  await presetPanelDesign(page, 'status')
  await page.reload()
  await setStatusSectionOpen(page, 'needs', true)
  const row = asksOf(await showSectionCard(page, 'needs', task))
  await row.locator('.org-answer-words textarea').click()
  await page.keyboard.type(WORDS)
  await askNext(request, { task, sid })
  await expect(row.getByTestId('action-item')).toContainText(SECOND.ask, { timeout: 30_000 })
  await page.keyboard.type(MORE, { delay: 20 })
  await expect(row.getByTestId('ask-words-left').locator('textarea')).toHaveValue(WORDS + MORE)
  await still(page, 'row')
})
