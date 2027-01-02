/**
 * A task's report asks a question, drawn as a card of its Threads, and asks another one while he types his answer. The card he writes on
 * stays, his caret and every letter with it, above the chat, in the List and on Card; the new question waits beside it. Words he did not
 * send are there, or said with a key that opens them, after a reload. Sent, they go to the question they were written for, and the new one
 * waits on. Real server, real keys, invented garden words. With Threads kept out of it: report-question-next.spec.ts.
 */
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { holdApprovalsLock } from './approvals-lock'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { FULL, stubEngine, useSyntheticMic } from './stt-failure-helpers'
import { PROD } from './thread-leave-stay-helpers'
import { nodeOpens, removeTask, send, startNode, writeLeadThreads } from './thread-reply-card-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const STILLS = process.env.MY_OUT ?? 'test-results/report-question-next-threads'
const FLAGS = [...PROD, 'action_needed_everywhere', 'top_thread', 'ask_threads', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response', 'threads_answer_before_ask', 'threads_ack_clear', 'threads_ack_every_card', 'threads_kept_by_walnut', 'threads_reply_said']
const SIZES = [[1568, 995], [390, 844]] as const
const FIRST = { ask: 'Pine bark or oak bark?', ask_options: [{ label: 'Pine' }, { label: 'Oak' }] }
const SECOND = { ask: 'May I dig out the old rose bed?', ask_options: [{ label: 'Dig it out' }, { label: 'Leave it' }] }
const OVER = 'The bark is ordered already'
const WORDS = 'Yes, the coarse one please', MORE = ', two bags for the long bed'
const made: string[] = []
let release: RestoreServerFlags | undefined

test.describe.configure({ mode: 'parallel' })
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  if (PORT === 3456) throw new Error('These checks write tasks: run them on a test server, never production')
  release = await holdServerFlags(request, (await discoverBrowserFixture(PORT)).walnutHome, { ...LIVE_THREADS_FLAGS, ...Object.fromEntries(FLAGS.map((k) => [k, true])) })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const id of made) await removeTask(request, id) })

interface Row { id: string; title: string; state: string; closed?: { why?: string } }
const rowsOf = async (request: APIRequestContext, task: string): Promise<Row[]> => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Row[] }).threads
const report = async (request: APIRequestContext, { task, sid }: { task: string; sid: string }, q: object) => {
  const res = await request.put(`/api/v1/tasks/${task}/report`, { headers: { 'x-walnut-caller-sid': sid }, data: { state: 'needs', ask_kind: 'single', user_kind: 'user_own', user_kind_why: 'Only he knows the garden', ...q } })
  expect(res.ok(), await res.text()).toBe(true)
}
const panelOf = (page: Page, sid: string) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
type Where = 'top' | 'strip' | 'list' | 'card'
const open = async (page: Page, sid: string, where: Where): Promise<Locator> => {
  const panel = panelOf(page, sid)
  if (where === 'top' || where === 'strip') return panel.getByTestId('session-top')
  const pane = panel.getByTestId('threads-only-view')
  await pane.getByTestId(where === 'list' ? 'org-threads-view-list' : 'org-threads-view-card').click({ timeout: 60_000 })
  return pane
}
/** A task that asks the first question in its report, or (`own`) on a card of its own. */
async function asked(page: Page, request: APIRequestContext, [w, h]: readonly [number, number], where: Where, own = false) {
  const { task: { id: task } } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Long bed ${where} ${w} ${STAMP}`, project: `Garden ${STAMP}`, source: 'local' })
  made.push(task)
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, where === 'strip' ? { threads_on: false } : { threads_on: true, ...(where === 'top' ? {} : { threads_only: true }) })
  if (own) await nodeOpens(request, task, { title: FIRST.ask, text: 'The long bed is raked.', state: 'needs', ask: FIRST.ask, options: FIRST.ask_options.map((o) => o.label), user_kind: 'user_own', user_kind_why: 'Only he knows the garden' })
  else {
    await send(request, 'patch', `/api/tasks/${task}`, { phase: 'NEED_ACTION' })
    await report(request, { task, sid }, FIRST)
  }
  await expect.poll(async () => (await rowsOf(request, task)).map((t) => t.title), { timeout: 60_000 }).toEqual([FIRST.ask])
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page); await pinPageFlags(page, FLAGS, []); await seedColumns(page, [sid]); await loadHome(page)
  const root = await open(page, sid, where), id = (await rowsOf(request, task))[0]!.id
  const ask = ((await (await request.get(`/api/tasks/${task}`)).json()) as { task: { status_report?: { ask_id: string } } }).task.status_report?.ask_id ?? ''
  return { task, sid, root, id, ask }
}
const still = (page: Page, name: string) => page.screenshot({ path: `${STILLS}/${name}.png`, animations: 'disabled' })
/** What is drawn of the question `id`: its card, or on Card the one on show. */
const cardOf = (root: Locator, where: Where, id: string) => (where === 'card' ? root.getByTestId('one-card-list') : root.locator(`[data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`))

const says = async (request: APIRequestContext, sid: string): Promise<string> =>
  ((await (await request.get(`/api/v1/sessions/${sid}/history?tail=80`)).json()) as { messages?: Array<{ text?: string }> }).messages?.map((m) => m.text ?? '').join('\n') ?? ''
const caretOf = (field: Locator) => field.evaluate((el) => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])
const asksNow = async (request: APIRequestContext, task: string) => (await rowsOf(request, task)).filter((t) => !t.closed && t.state === 'needs').map((t) => t.title)
/** The report asks the second question and says that the first is over (`close_why`); `beside`: it says nothing of it, and the first waits on. */
async function moveOn(request: APIRequestContext, at: { task: string; sid: string }, beside = false) {
  await report(request, at, { ...SECOND, ...(beside ? {} : { close_why: OVER }) })
  // On a card of its own each, or, with Threads off, the two of them among the task's own questions.
  if (beside) await expect.poll(async () => {
    const { task } = (await (await request.get(`/api/tasks/${at.task}`)).json()) as { task: { user_status?: { actions?: Array<{ summary: string }> } } }
    return [...new Set([...(task.user_status?.actions ?? []).map((i) => i.summary), ...await asksNow(request, at.task)])].sort()
  }, { timeout: 30_000 }).toEqual([SECOND.ask, FIRST.ask])
  else await expect.poll(async () => (await rowsOf(request, at.task)).find((t) => t.title === FIRST.ask)?.closed?.why, { timeout: 60_000 }).toBeTruthy()
}
/** The field of the panel that holds `words`, where he can send them. */
async function fieldWith(page: Page, sid: string, words: string): Promise<Locator> {
  const all = panelOf(page, sid).locator('textarea:not([aria-disabled="true"])').filter({ visible: true }), values = () => all.evaluateAll((x) => x.map((f) => (f as HTMLTextAreaElement).value))
  await expect.poll(values, { timeout: 20_000 }).toContain(words)
  return all.nth((await values()).indexOf(words))
}
/**
 * His `words` are with the agent and the new one waits. They are stored on the first question's card by the id of that question; a task with
 * no Threads has no such card (`chat`), and is told in the message itself which question they are for.
 */
async function named(request: APIRequestContext, { task, sid, id, ask }: { task: string; sid: string; id: string; ask: string }, words: string, chat = false) {
  await expect.poll(() => says(request, sid), { timeout: 60_000 }).toContain(chat ? `Answer to "${FIRST.ask}": ${words}` : words)
  const { threads } = (await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string; onQuestion?: { askId?: string } }> }> }
  const his = threads.flatMap((t) => t.messages.filter((m) => m.text.includes(words)).map((m) => [t.id, m.onQuestion?.askId]))
  expect(his, 'the card and the question they are stored on').toEqual(chat ? [] : [[id, ask]])
  expect(await asksNow(request, task), 'the new question waits').toEqual([SECOND.ask])
}
const WHERE = ['top', 'strip', 'list', 'card'] as const

for (const [w, h] of SIZES) for (const where of WHERE) test(`the report asks another question as he types: his card, words and caret stay, and they are said after a reload: ${where}, ${w}`, async ({ page, request }) => {
  const { task, sid, root, id, ask } = await asked(page, request, [w, h], where)
  const card = cardOf(root, where, id), field = card.locator('textarea').filter({ visible: true }).first()
  await field.click({ timeout: 60_000 })
  await page.keyboard.type(WORDS)
  // He goes back into his words, and types on in the middle of them as the question changes.
  const at = WORDS.indexOf(' please')
  for (let i = WORDS.length; i > at; i--) await page.keyboard.press('ArrowLeft')
  const typing = page.keyboard.type(MORE, { delay: 90 })
  await moveOn(request, { task, sid })
  await typing
  // The page has heard of it, and its next looks are over.
  await page.keyboard.press('Shift', { delay: 3_000 })
  const whole = WORDS.slice(0, at) + MORE + WORDS.slice(at)
  await still(page, `live-${where}-${w}`)
  await expect(field).toHaveValue(whole)
  await expect(field).toBeFocused()
  expect(await caretOf(field), 'his caret, where he typed').toEqual([at + MORE.length, at + MORE.length])
  await expect(field).toBeInViewport({ ratio: 1 })
  await expect(card).toContainText(FIRST.ask)
  await expect(card).not.toContainText('Dropped by')
  // The new one waits beside it, said in one line over his card.
  if (where === 'strip') await expect(root).toContainText('1 more waits on you')
  if (where === 'top') await expect(root).toContainText('Decision on')
  await page.reload()
  const again = await open(page, sid, where)
  await expect(again).toContainText(SECOND.ask, { timeout: 60_000 })
  if (where === 'strip') {
    // With no Threads there is no other place for them: they stand under the new question, in a field of their own.
    const own = again.getByTestId('ask-words-left').locator('textarea')
    await expect(own).toHaveValue(whole)
    await expect(again.getByTestId('ask-words-left')).toContainText(FIRST.ask)
    await still(page, `reload-${where}-${w}`)
    await own.click()
  } else {
    const left = again.getByTestId('one-card-left-words')
    await expect(left).toContainText('Not sent')
    await expect(left).toContainText(WORDS.slice(0, 20))
    await still(page, `reload-${where}-${w}`)
    await left.getByTestId('one-card-left-open').click()
    await (await fieldWith(page, sid, whole)).click()
    await still(page, `opened-${where}-${w}`)
  }
  await page.keyboard.press('Enter')
  await named(request, { task, sid, id, ask }, whole, where === 'strip')
  await still(page, `sent-${where}-${w}`)
})

for (const [w, h] of SIZES) for (const where of WHERE) test(`another question comes beside the one he answers: his card, words and caret stay, and are there after a reload: ${where}, ${w}`, async ({ page, request }) => {
  const { task, sid, root, id, ask } = await asked(page, request, [w, h], where)
  const card = cardOf(root, where, id), field = card.locator('textarea').filter({ visible: true }).first()
  await field.click({ timeout: 60_000 })
  await page.keyboard.type(WORDS)
  const typing = page.keyboard.type(MORE, { delay: 90 })
  await moveOn(request, { task, sid }, true)
  await typing
  await page.keyboard.press('Shift', { delay: 3_000 })
  await still(page, `beside-${where}-${w}`)
  await expect(field).toHaveValue(WORDS + MORE)
  await expect(field).toBeFocused()
  expect(await caretOf(field)).toEqual([(WORDS + MORE).length, (WORDS + MORE).length])
  await expect(field).toBeInViewport({ ratio: 1 })
  await expect(card).toContainText(FIRST.ask)
  // The bar says that the other one waits, once.
  if (where === 'strip') { await expect(root).toContainText('1 more waits on you'); await expect(root.getByTestId('thread-ask-card-more')).toHaveCount(0) }
  await page.reload()
  const again = await open(page, sid, where)
  await expect(again).toContainText(/Pine bark or oak bark|May I dig out/, { timeout: 60_000 })
  await page.keyboard.press('Shift', { delay: 2_000 })
  await still(page, `beside-reload-${where}-${w}`)
  // The first question waits on: its card is there, or one press of the bar away.
  const his = async () => (await panelOf(page, sid).locator('textarea').filter({ visible: true }).evaluateAll((x) => x.map((f) => (f as HTMLTextAreaElement).value))).includes(WORDS + MORE)
  if ((where === 'top' || where === 'strip') && !await his()) await again.getByRole('button', { name: /^(\d+ more waits? on you|Decision on)/ }).first().click()
  if (where === 'card' && !await his()) await page.keyboard.press('ArrowRight')
  await (await fieldWith(page, sid, WORDS + MORE)).click()
  await page.keyboard.press('Enter')
  await named(request, { task, sid, id, ask }, WORDS + MORE, where === 'strip')
  await still(page, `beside-sent-${where}-${w}`)
})

const DOT = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
for (const [w, h] of SIZES) test(`a picture beside his words is in their field too once the thread asks the question itself, after a reload, ${w}`, async ({ page, request }) => {
  const { task, sid, root, id } = await asked(page, request, [w, h], 'list')
  const field = cardOf(root, 'list', id).locator('textarea').filter({ visible: true }).first(), box = (f: Locator) => f.locator('xpath=ancestor::*[.//*[@data-testid="composer-file-input"]][1]')
  await field.click({ timeout: 60_000 })
  await page.keyboard.type(WORDS)
  await box(field).getByTestId('composer-file-input').first().setInputFiles({ name: 'bark.png', mimeType: 'image/png', buffer: DOT })
  await expect(box(field).locator('.chat-attachment-list, img').first()).toBeVisible()
  await page.keyboard.press('Shift', { delay: 1_500 })
  await moveOn(request, { task, sid }, true)
  await page.reload()
  const again = await open(page, sid, 'list'), his = cardOf(again, 'list', id)
  const own = await fieldWith(page, sid, WORDS)
  await expect(box(own).locator('.chat-attachment-list, img').first(), 'the picture, in the field his words are in').toBeVisible({ timeout: 20_000 })
  await expect(his).toContainText(FIRST.ask)
  await still(page, `picture-reload-list-${w}`)
})

test('the card opened again has them in its field, and they name the question they were written for', async ({ page, request }) => {
  const { task, sid, root, id, ask } = await asked(page, request, SIZES[0], 'list')
  await cardOf(root, 'list', id).locator('textarea').filter({ visible: true }).first().click({ timeout: 60_000 })
  await page.keyboard.type(WORDS)
  await moveOn(request, { task, sid })
  await page.keyboard.press('Shift', { delay: 1_500 })
  const went = new Promise<string | undefined>((done) => page.on('websocket', (ws) => ws.on('framesent', (f) => { const x = String(f.payload); if (x.includes('session:send') && x.includes(WORDS)) done((JSON.parse(x) as { payload: { threadAsk?: string } }).payload.threadAsk) })))
  await page.reload()
  const again = await open(page, sid, 'list')
  await again.getByTestId('one-card-left-open').click({ timeout: 60_000 })
  await cardOf(again, 'list', id).getByText('Reopen', { exact: true }).click()
  await expect.poll(async () => (await rowsOf(request, task)).find((t) => t.id === id)?.closed).toBeFalsy()
  await page.keyboard.press('Shift', { delay: 2_000 })
  await still(page, 'reopened-list-1568')
  await (await fieldWith(page, sid, WORDS)).click()
  await page.keyboard.press('Enter')
  expect(await went, 'the question the send names').toBe(ask)
  // That question ended and was opened again by hand: they stand under it as his reply.
  await expect.poll(() => says(request, sid), { timeout: 60_000 }).toContain(WORDS)
  const { threads } = (await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string; messages: Array<{ text: string; re?: string }> }> }
  expect(threads.flatMap((t) => t.messages.filter((m) => m.text.includes(WORDS)).map((m) => [t.id, m.re]))).toEqual([[id, 'opener']])
  expect(await asksNow(request, task), 'the new question waits').toEqual([SECOND.ask])
})

test('Discard lets them go, and nothing says them after a reload', async ({ page, request }) => {
  const { task, sid, root, id } = await asked(page, request, SIZES[0], 'top')
  await cardOf(root, 'top', id).locator('textarea').filter({ visible: true }).first().click({ timeout: 60_000 })
  await page.keyboard.type(WORDS)
  await moveOn(request, { task, sid })
  await page.keyboard.press('Shift', { delay: 1_500 })
  // He steps on to the new question: what he left on the other is said under it.
  await root.getByTestId('top-thread-prev').click()
  await expect(root).toContainText(SECOND.ask)
  const left = root.getByTestId('one-card-left-words')
  await expect(left).toContainText(WORDS, { timeout: 10_000 })
  await still(page, 'stepped-top-1568')
  await left.getByTestId('one-card-left-drop').click()
  await expect(left).toContainText('Discarded')
  await page.reload()
  const again = await open(page, sid, 'top')
  await expect(again).toContainText(SECOND.ask, { timeout: 60_000 })
  await expect(again.getByTestId('one-card-left-words')).toHaveCount(0)
})

for (const where of WHERE) test(`letters an input method composes, and a recording, hold his card till their words are in: ${where}`, async ({ page, request }) => {
  await useSyntheticMic(page)
  const engine = await stubEngine(page, '')
  const { task, sid, root, id } = await asked(page, request, SIZES[0], where)
  const card = cardOf(root, where, id), field = card.locator('textarea').filter({ visible: true }).first(), mic = card.locator('.mic-btn').filter({ visible: true }).first()
  await field.click({ timeout: 60_000 })
  const cdp = await page.context().newCDPSession(page)
  for (const text of ['n', 'ni']) await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  await moveOn(request, { task, sid })
  await page.keyboard.press('Shift', { delay: 2_000 })
  await cdp.send('Input.imeSetComposition', { text: 'nih', selectionStart: 3, selectionEnd: 3 })
  // "ni", as the input method writes it.
  await cdp.send('Input.insertText', { text: '\u4f60' })
  await expect(field).toHaveValue('\u4f60')
  await expect(field).toBeFocused()
  // Emptied while he speaks: the recording alone holds it.
  await page.keyboard.press('Backspace')
  await mic.click()
  await expect(mic).toHaveClass(/mic-recording/, { timeout: 15_000 })
  await page.keyboard.press('Shift', { delay: 2_500 })
  await expect(mic, 'it records on').toHaveClass(/mic-recording/)
  engine.phase = 'recovered'
  await mic.click()
  await expect(field).toHaveValue(FULL, { timeout: 20_000 })
  await expect(card).toContainText(FIRST.ask)
})

for (const [w, h] of SIZES) for (const where of WHERE) test(`sent from the card he wrote on, they go to the question they are for, and the new one waits: ${where}, ${w}`, async ({ page, request }) => {
  const { task, sid, root, id, ask } = await asked(page, request, [w, h], where)
  const field = cardOf(root, where, id).locator('textarea').filter({ visible: true }).first()
  await field.click({ timeout: 60_000 })
  await page.keyboard.type(WORDS)
  await moveOn(request, { task, sid })
  await page.keyboard.press('Shift', { delay: 2_500 })
  await page.keyboard.type(MORE)
  await page.keyboard.press('Enter')
  await named(request, { task, sid, id, ask }, WORDS + MORE, where === 'strip')
  await page.keyboard.press('Shift', { delay: 3_000 })
  await still(page, `went-${where}-${w}`)
  expect(await asksNow(request, task), 'the new question waits').toEqual([SECOND.ask])
  await expect(root).toContainText(where === 'top' ? 'Decision on' : SECOND.ask)
  await expect(root.getByTestId('one-card-left-words')).toHaveCount(0)
  await expect(root.getByTestId('ask-words-left')).toHaveCount(0)
  // What he answered asks him no more.
  if (where !== 'card') await expect(cardOf(root, where, id).getByTestId('org-answer-option').and(root.locator(':enabled'))).toHaveCount(0)
})

// His mouse rests on an option of the card above the chat, words on it or none: whatever comes waits behind a key, and comes forward as he leaves.
const away = (page: Page, sid: string) => panelOf(page, sid).locator('.session-history').first().hover()
for (const [w, h] of SIZES) for (const beside of [true, false]) test(`his mouse rests on an option as the report asks another question ${beside ? 'beside it' : 'in its place'}: the card stays, and the new one comes as he leaves: strip, ${w}`, async ({ page, request }) => {
  const { task, sid, root, id } = await asked(page, request, [w, h], 'strip'), card = cardOf(root, 'strip', id), option = card.getByTestId('org-answer-option').nth(1)
  await option.hover({ timeout: 60_000 })
  const stood = await option.boundingBox()
  await moveOn(request, { task, sid }, beside)
  await expect(root.getByTestId('action-strip-key')).toContainText('1 more waits on you', { timeout: 30_000 })
  await page.keyboard.press('Shift', { delay: 1_500 })
  await still(page, `rests-${beside ? 'beside' : 'over'}-${w}`)
  await expect(card).toContainText(FIRST.ask)
  expect(await option.boundingBox(), 'the option under his mouse').toEqual(stood)
  await page.mouse.down(); await page.mouse.up()
  if (beside) {
    await expect.poll(() => says(request, sid), { timeout: 60_000 }).toContain('Oak')
    expect(await asksNow(request, task)).toContain(SECOND.ask)
  } else {
    await page.keyboard.press('Shift', { delay: 1_000 })
    await expect(option).toBeDisabled()
    await away(page, sid)
  }
  await expect(root).toContainText(SECOND.ask, { timeout: 30_000 })
  if (!beside) expect(await says(request, sid)).not.toContain('Oak')
  expect(await asksNow(request, task)).toEqual([SECOND.ask])
})
// He wrote in the chat, then rests on an option of the card above it. The turn that reads his words asks something else on that very card: his words
// are filed there with it, and they are none of his doing on the question he looks at.
const AGAIN = [
  { what: 'the turn that reads his words asks on that card', by: 'line', own: true },
  { what: 'the report asks', by: 'report', own: true },
  { what: 'the report, which asked the first, asks', by: 'report', own: false },
] as const
for (const [w, h] of SIZES) for (const { what, by, own } of AGAIN) test(`his mouse rests on an option of the card above the chat as ${what}: the card stays, his press answers his own, and the new one comes as he leaves: top, ${w}`, async ({ page, request }) => {
  const { task, sid, root, id } = await asked(page, request, [w, h], 'top', own), card = cardOf(root, 'top', id), option = card.getByTestId('org-answer-option').nth(1)
  await expect(option).toBeVisible({ timeout: 60_000 })
  await option.hover()
  const stood = await option.boundingBox()
  if (by === 'report') await report(request, { task, sid }, SECOND)
  else await send(request, 'post', `/api/v1/sessions/${sid}/messages`, { text: `snapshot-clean-turn:The bed is raked.\n\n<walnut-card thread="${id}" needs="you" ask="${SECOND.ask}" options="${SECOND.ask_options.map((o) => o.label).join('; ')}" kind="user_own" why="Only he knows the garden" latest="The bed is raked"/>` })
  const all = async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ ask?: string; messages: Array<{ replies?: Array<{ ask?: string }> }>; opener?: { replies?: Array<{ ask?: string }> } }> }).threads.flatMap((t) => [t.ask, ...[t.opener, ...t.messages].flatMap((m) => (m?.replies ?? []).map((r) => r.ask))])
  await expect.poll(all, { timeout: 90_000 }).toContain(SECOND.ask)
  await page.keyboard.press('Shift', { delay: 2_500 })
  await still(page, `again-${by}-${own ? 'own' : 'report'}-${w}`)
  await expect(card.getByTestId('org-answer-option')).toHaveText([/Pine/, /Oak/])
  await expect(root.getByRole('button', { name: /more waits? on you|Decision on/ }).first()).toBeVisible()
  expect(await option.boundingBox(), 'the option under his mouse').toEqual(stood)
  await page.mouse.down(); await page.mouse.up()
  await page.keyboard.press('Shift', { delay: 2_000 })
  expect(await says(request, sid)).not.toMatch(/: Leave it/)
  await expect.poll(() => says(request, sid), { timeout: 60_000 }).toContain('Oak')
  await away(page, sid)
  // On that very card it comes forward; on one of its own, it is one step of the bar away from the answer he just gave.
  if (by === 'line') await expect(root.getByTestId('org-answer-option').and(root.locator(':enabled'))).toHaveText([/Dig it out/, /Leave it/], { timeout: 30_000 })
  else await expect(root).toContainText('Decision on')
})
// Nothing on the card asks him: it shows an answer he has not read. The report's question, which has no message of its own there, comes with a new answer.
for (const [w, h] of SIZES) test(`he is on an answer he has not read as the report asks a question on its card, with a new answer: the card stays, and both come as he leaves: top, ${w}`, async ({ page, request }) => {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString(), id = `th-0000a5${w}00`, SAID = 'The long bed is raked and covered.', NEWS = 'Both sacks are on the bench by the door.', WHY = 'It has not flowered for three years.', at = [ago(50), ago(15)] as const
  const { task: { id: task } } = await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Long bed answer ${w} ${STAMP}`, project: `Garden ${STAMP}`, source: 'local' })
  made.push(task)
  writeLeadThreads((await discoverBrowserFixture(PORT)).walnutHome, task, [{
    id, title: `The long bed ${STAMP}`, titled: true, createdAt: at[0], updatedAt: at[1], latest: 'Raked', state: 'answered', reply: SAID, replyAt: at[1],
    messages: [{ id: `tm-0000a5${w}00`, at: at[0], text: 'Please see to the long bed', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: [{ name: 'A1', id: `rp-0000a5${w}00`, at: at[1], filedAt: at[1], placed: true, kind: 'answer', from: 'answer', text: SAID }] }],
  }])
  const sid = await startNode(request, task)
  await send(request, 'patch', `/api/tasks/${task}`, { threads_on: true })
  await send(request, 'patch', `/api/tasks/${task}`, { phase: 'NEED_ACTION' })
  await page.setViewportSize({ width: w, height: h })
  await isolateUiPrefs(page); await pinPageFlags(page, FLAGS, []); await seedColumns(page, [sid]); await loadHome(page)
  const root = await open(page, sid, 'top'), card = cardOf(root, 'top', id), field = card.locator('textarea').filter({ visible: true }).first()
  await expect(card).toContainText(SAID, { timeout: 60_000 })
  if (w === SIZES[0][0]) await card.getByText(SAID).filter({ visible: true }).first().hover(); else await field.click()
  const stood = await card.boundingBox()
  await report(request, { task, sid }, { ...SECOND, ask_more: WHY })
  const res = await request.patch(`/api/v1/tasks/${task}/threads/${id}`, { headers: { 'x-walnut-caller-sid': sid }, data: { reply: NEWS, latest: 'The sacks are here' } })
  expect(res.ok(), await res.text()).toBe(true)
  const held = async () => ((await (await request.get(`/api/v1/tasks/${task}/threads`)).json()) as { threads: Array<{ id: string; heldAsk?: { ask: string } }> }).threads.map((t) => [t.id, t.heldAsk?.ask])
  await expect.poll(held, { timeout: 60_000, message: 'its card holds the question' }).toEqual([[id, SECOND.ask]])
  await expect(root.getByTestId('top-thread-more-asked')).toContainText(/2 more/, { timeout: 30_000 })
  await page.keyboard.press('Shift', { delay: 1_500 })
  await still(page, `answer-${w}`)
  await expect(card).toContainText(SAID)
  await expect(root).not.toContainText(SECOND.ask)
  await expect(root.getByTestId('org-answer-option')).toHaveCount(0)
  expect(await card.boundingBox(), 'the card under his hand').toEqual(stood)
  if (w !== SIZES[0][0]) await field.blur()
  await away(page, sid)
  await expect(root).toContainText(SECOND.ask, { timeout: 30_000 })
  await expect(root.getByTestId('org-answer-option')).toHaveText([/Dig it out/, /Leave it/])
  await expect(card.getByText(WHY).filter({ visible: true }).first(), 'with what the agent said of it').toBeVisible()
  await still(page, `answer-left-${w}`)
})
test.describe('with an approval', () => {
  holdApprovalsLock('test')
  for (const where of ['top', 'strip'] as const) test(`an approval comes while his mouse rests on an option: nothing moves, a key says it waits, and it is there as he leaves: ${where}`, async ({ page, request }) => {
    const { sid, root, id } = await asked(page, request, SIZES[0], where), option = cardOf(root, where, id).getByTestId('org-answer-option').nth(1)
    await option.hover({ timeout: 60_000 })
    const stood = await option.boundingBox()
    const put = await request.post('/api/v1/approvals', { headers: { 'x-walnut-caller-sid': sid }, data: { what: `Turn on the sprinkler ${STAMP}`, cwd: '/tmp', command: 'sprinkler-test.sh' } })
    expect(put.ok(), await put.text()).toBe(true)
    await expect(root.getByTestId('action-strip-key')).toContainText('1 more waits on you', { timeout: 60_000 })
    await page.keyboard.press('Shift', { delay: 1_500 })
    await still(page, `approval-${where}`)
    expect(await option.boundingBox(), 'the option under his mouse').toEqual(stood)
    await expect(root).not.toContainText('Turn on the sprinkler')
    await away(page, sid)
    await expect(root).toContainText('Turn on the sprinkler', { timeout: 10_000 })
  })
})
