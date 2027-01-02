/**
 * What the lighter thread card must do in use (threads_light_card), on made-up threads, real server, real keys:
 *  2. An option picked with an answer begun in the field: the option goes alone, and the words stay in their row, which is the Request's field now.
 *     A picture he had put there goes with them; where that field has words of his already, each stays where he wrote it.
 *  3. What is sent to the whole thread stands in the field's place, with its time; nothing moves; a reload has it once.
 *  4. By conversation has a snoozed thread under "Snoozed", folded, and counts none of it as still to read.
 *  5. A handled Request that is open gets an answer: it stands where it is, and nothing of it is grey.
 *  6. The key goes to a question whose card goes on far below: with its options all in the view, a number picks.
 *  8. The key brought him to a card's one question and he scrolled the mark away: no key of the card acts till he goes to it again.
 *  9. A question another ends under his eyes: the head says so in one line he can read, at 1568 and at 390, over nothing else.
 *  7. The line of a handled update of the agent's shows no marks of its look; a card with only that line has no empty band.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { key, looksThrough, moved, openFoot } from './thread-light-helpers'
import { firstTurnOver, nodeOpens, nodeSays, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Light use ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_time_view: true, threads_sweep: true, threads_light_card: true }
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const id = (kind: string, n: number) => `${kind}-0f5c${STAMP.slice(-4).replace(/[^0-9a-f]/g, '0')}${String(n).padStart(4, '0')}`
const N = { two: 1, pick: 2, thread: 3, aside: 4, again: 5, far: 6, picture1510: 7, both1510: 8, picture390: 9, both390: 10, void1568: 11, void390: 12 } as const
type Name = keyof typeof N
const OPTIONS = ['A new wheel', 'Mend the old one'], QUESTION = 'A new wheel or the old one?', FAR_QUESTION = 'Which tree goes first?', BELL = (w: number) => `A new bell for the ${w} door or the old one?`, SEAT = (w: number) => `A new seat for the ${w} chair or the old one?`
const POST = (w: number) => `A new post for the ${w} gate or the old one?`
// Six short answers: one long one would fold to its opening (long-answer.ts), and the card would end in the view.
const BEDS = Array.from({ length: 6 }, (_, i) => `Bed ${i + 1} is dug and has its string.\n\nThe soil under bed ${i + 1} is dry.`)

/** One Request: his words at `min`, and what he was answered, each `[words, read]`. */
const request = (n: number, req: number, min: number, asked: string, answers: ReadonlyArray<readonly [string, boolean]>, ask?: string) => ({
  id: id('tm', n * 10 + req), at: at(min), text: asked, via: 'chat', readsNothing: true, req, round: String.fromCharCode(64 + req), asks: `About ${asked.split(' ').pop()}`,
  replies: answers.map(([text, read], i) => ({ id: id('rp', n * 100 + req * 10 + i), name: `A${req * 10 + i}`, from: ask ? 'ask' : 'answer', kind: ask ? 'ask' : 'answer', placed: true, text, at: at(min - 1 - i), filedAt: at(min - 1 - i),
    ...(read ? { acted: { at: at(min - 5), how: 'ack' } } : {}), ...(ask ? { ask, askId: id('ak', n), options: OPTIONS } : {}) })),
})
const card = (name: Name, title: string, messages: unknown[], more: object = {}) => ({ id: id('th', N[name]), title, titled: true, by: 'agent', createdAt: at(1600), updatedAt: at(20), latest: 'It is on its way', state: 'answered', messages, ...more })
const asks = (n: number, ask: string, min: number) => ({ state: 'needs', ask, askId: id('ak', n), needsAt: at(min), user_kind: 'user_own', user_kind_why: 'only he knows', options: OPTIONS.map((label, i) => ({ id: `o${i + 1}`, label })) })
const TWO = ['The oven door closes again.', 'The fan is quiet now.'] as const
const threads = () => [
  card('two', 'The old oven', [request(1, 1, 300, 'look at the oven', [[TWO[0], false], [TWO[1], false]])]),
  card('pick', 'Which wheel', [request(2, 1, 200, 'mend the wheel', [['The old one is bent.', false]], QUESTION)], asks(2, QUESTION, 199)),
  card('thread', 'The hen house', [request(3, 1, 180, 'paint the door', [['The door is green.', false]]), request(3, 2, 170, 'oil the lock', [['The lock turns.', false]])]),
  card('aside', 'The pear tree', [request(4, 1, 160, 'cut the pear', [['It waits for frost.', false]])], { snoozed: { until: new Date(NOW + 86_400_000).toISOString(), at: at(10) } }),
  card('again', 'The front steps', [request(5, 1, 150, 'sweep the steps', [['They are swept.', false]]), request(5, 2, 140, 'salt the steps', [['They are salted.', true]])]),
  ...([1510, 390] as const).flatMap((w) => [card(`picture${w}`, `Which bell ${w}`, [request(N[`picture${w}`], 1, 190, 'mend the bell', [['The old one is dull.', false]], BELL(w))], asks(N[`picture${w}`], BELL(w), 189)),
    card(`both${w}`, `Which seat ${w}`, [request(N[`both${w}`], 1, 186, 'mend the seat', [['The old one is torn.', false]], SEAT(w))], asks(N[`both${w}`], SEAT(w), 185))]),
  ...([1568, 390] as const).map((w) => card(`void${w}`, `Which post ${w}`, [request(N[`void${w}`], 1, 182, 'mend the post', [['The old one leans.', false]], POST(w))], asks(N[`void${w}`], POST(w), 181))),
  card('far', 'Plant the hedge', [request(6, 1, 130, 'plant the hedge', [['Both are here.', false]], FAR_QUESTION), ...BEDS.map((said, i) => request(6, i + 2, 120 - i, `dig bed ${i + 1}`, [[said, false]]))], asks(6, FAR_QUESTION, 129)),
]

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const made: string[] = []
let lead = '', sid = '', seeds = '', release: RestoreServerFlags | undefined
test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)
test.beforeAll(async ({ request: api }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(api, walnutHome, FLAGS)
  made.push((await send<{ task: { id: string } }>(api, 'post', '/api/tasks', { title: `Home ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(api, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  sid = await firstTurnOver(api, walnutHome, lead)
  // The end of its first turn may still be on its way into the same file, and would take these out of it.
  await expect.poll(async () => { if ((await threadsOf(api, lead)).some((t) => t.id === id('th', N.two))) return true; writeLeadThreads(walnutHome, lead, threads()); return false }, { timeout: 60_000, intervals: [500] }).toBe(true)
  seeds = await nodeOpens(api, lead, { title: 'The seed list', text: '**The list has 12 seeds.** It is 3 more than last spring.', state: 'answered' })
  await send(api, 'patch', `/api/tasks/${lead}`, { threads_only: true })
})
test.afterAll(async ({ request: api }) => { for (const x of [...made].reverse()) await removeTask(api, x).catch(() => {}); await release?.(api) })

const pane = (page: Page) => page.locator(`.main-page-session-column .session-panel[data-session-id="${sid}"]`)
const of = (page: Page, thread: string) => pane(page).locator(`[data-testid="org-thread"][data-thread-id="${thread}"]:not([data-copy])`).first()
async function start(page: Page, width = 1510): Promise<(name: Name) => ReturnType<typeof of>> {
  await page.setViewportSize({ width, height: 900 })
  await isolateUiPrefs(page)
  await pinPageFlags(page, FLAGS)
  await seedColumns(page, [sid])
  await loadHome(page)
  await expect(of(page, id('th', N.two))).toBeVisible({ timeout: 60_000 })
  return (name) => of(page, id('th', N[name]))
}
const row = async (page: Page, name: Name) => (await threadsOf(page.request, lead)).find((t) => t.id === id('th', N[name])) as unknown as { messages: Array<{ text: string; replies?: Array<{ acted?: { how: string; pick?: { label: string } } }> }> }
const shot = async (page: Page, name: string) => { if (process.env.MY_OUT) await page.screenshot({ path: `${process.env.MY_OUT}/${name}.png` }) }

// Before the tests that act: three numbers here answered three questions, no mark on any.
test('with the mark scrolled away from a card\'s one question, no key acts till he goes to it again', async ({ page }) => {
  const the = await start(page, 1568), decide = pane(page).getByTestId('thread-sweep-decide'), marked = pane(page).locator('[data-light-here]'), note = pane(page).locator('.thread-sweep-note')
  const to = async () => {
    // One press a question, and each of them comes before the first again.
    for (let i = 0; i < 2 * threads().filter((t) => 'needsAt' in t).length && !(await the('pick').evaluate((e) => e.contains(document.activeElement))); i++) { await decide.click(); await framesDrawn(page, 40) }
    await expect(the('pick').locator('[data-light-here]')).toHaveCount(1)
    await expect(the('pick')).toHaveAttribute('data-sweep-keys', 'armed')
  }
  await to()
  await the('pick').hover()
  await page.mouse.wheel(0, -240)
  await expect(marked).toHaveCount(0)
  await framesDrawn(page, 40)
  await expect(the('pick')).toBeFocused()
  await expect(the('pick').getByTestId('org-answer-option').first(), 'the question is in sight').toBeInViewport()
  await expect(the('pick')).toHaveAttribute('data-sweep-keys', 'armed')
  // sweep-keys: Enter and numbers with no answer marked.
  for (const press of ['Enter', '1', '1', '1']) {
    await page.keyboard.press(press)
    await expect(note).toContainText('Go to one with the keys above first')
    await framesDrawn(page, 20)
    await expect(the('pick')).toBeFocused()
    expect(await pane(page).locator('[data-testid="org-answer-option"][data-chosen="true"]').count()).toBe(0)
  }
  await shot(page, '9-1568-no-mark')
  await decide.focus()
  await to()
  await expect(note).toBeEmpty()
})

test('an option goes alone; words he began for an answer of his own stay in their row, not sent', async ({ page }) => {
  const the = await start(page), box = the('pick').locator('[data-decision-box]'), field = box.locator('textarea'), HALF = 'maybe we should wait for'
  await field.click()
  // sweep-keys: words in a field.
  await page.keyboard.type(HALF)
  await framesDrawn(page, 10)
  const still = [box, box.getByTestId('org-answer-option').first(), box.locator('.light-choices'), box.locator('.org-thread-entry-meta')]
  expect(await moved(page, still, async () => { await box.getByRole('button', { name: /Mend the old one/ }).click(); await expect(box.getByRole('button', { name: /Mend the old one/ })).toHaveAttribute('data-chosen', 'true') }, pane(page).getByTestId('threads-only-view'))).toEqual([0, 0, 0, 0])
  await expect(field, 'his words are where he wrote them').toHaveValue(HALF)
  await expect(box.locator('.org-thread-entry-meta')).toContainText('Acknowledged')
  await expect(the('pick').getByTestId('org-thread-box-reply-sent')).toHaveCount(0)
  await expect.poll(async () => (await row(page, 'pick')).messages.map((m) => m.text)).toEqual(['mend the wheel', OPTIONS[1]])
  expect((await row(page, 'pick')).messages[0]!.replies![0]!.acted).toMatchObject({ how: 'choice', pick: { label: OPTIONS[1] } })
  await shot(page, '2-1510')
  await page.reload()
  await expect(pane(page).getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  const kept = await page.evaluate((words) => Object.values(localStorage).filter((v) => v.includes(words)).length, HALF)
  expect(kept, 'never lost').toBeGreaterThan(0)
})

for (const width of [1510, 390] as const) test(`${width}: a picture he put in the field of his own answer is in the same row after he picks an option`, async ({ page }) => {
  const the = await start(page, width), box = the(`picture${width}`).locator('[data-decision-box]'), pictures = box.locator('.chat-attachment-list img'), words = `ring it at ${width}`
  await box.locator('textarea').click()
  // sweep-keys: words in a field.
  await page.keyboard.type(words)
  await box.getByTestId('composer-file-input').setInputFiles({ name: 'bell.png', mimeType: 'image/png', buffer: PNG })
  await expect(box.locator('.chat-image-preview:not(.is-uploading)')).toHaveCount(1)
  await framesDrawn(page, 30)
  await box.getByRole('button', { name: /Mend the old one/ }).click()
  await expect(box.getByTestId('org-decision-own-reply')).toBeVisible()
  await framesDrawn(page, 60)
  await shot(page, `2-${width}-picture`)
  await expect(pictures.filter({ visible: true }), 'in sight where he put it').toHaveCount(1)
  await expect(box.locator('textarea').filter({ visible: true })).toHaveValue(words)
})

for (const width of [1510, 390] as const) test(`${width}: words of his in the Request's own field and in the field of his own answer each stay where they are as he picks`, async ({ page }) => {
  const HALF = `not before spring ${width}`, MINE = `paint the frame ${width}`, key = `draft:thread-follow:${id('th', N[`both${width}`])}:reply:${id('tm', N[`both${width}`] * 10 + 1)}`
  // Begun in the Request's field before the question came.
  await page.addInitScript(([k, v]) => { if (!localStorage.getItem(k!)) localStorage.setItem(k!, v!) }, [key, MINE])
  const the = await start(page, width), card = the(`both${width}`), box = card.locator('[data-decision-box]'), own = card.getByTestId('org-request-own-row').locator('textarea')
  await expect(own).toHaveValue(MINE)
  await box.locator('textarea').click()
  // sweep-keys: words in a field.
  await page.keyboard.type(HALF)
  await framesDrawn(page, 30)
  const still = [box, box.getByTestId('org-answer-option').first(), box.locator('.light-choices'), own]
  const pick = box.getByRole('button', { name: width === 1510 ? /Mend the old one/ : /A new wheel/ })
  expect(await moved(page, still, async () => { await pick.click(); await expect(pick).toHaveAttribute('data-chosen', 'true') })).toEqual([0, 0, 0, 0])
  await framesDrawn(page, 60)
  await shot(page, `2-${width}-both`)
  await expect(box.getByTestId('thread-stay-not-sent')).toHaveText('Not sent')
  await expect(box.locator('textarea'), 'his answer, where he wrote it').toHaveValue(HALF)
  await expect(own, 'his words for the Request, where he wrote them').toHaveValue(MINE)
  await expect(own).toBeEditable()
})

for (const width of [1510, 390]) test(`${width}: what he sends to the whole thread stands in the field's place`, async ({ page }) => {
  const the = await start(page, width), foot = the('thread').getByTestId('org-thread-light-foot'), words = `Tell me the colour at ${width}`
  await foot.scrollIntoViewIfNeeded()
  await looksThrough(the('thread'))
  await openFoot(the('thread'))
  await page.keyboard.type(words)
  await framesDrawn(page, 10)
  const next = the('thread').locator('xpath=following-sibling::*[1]'), still = [the('thread'), foot, key(foot, 'Acknowledge all 2'), ...(await next.count() ? [next] : [])]
  expect(await moved(page, still, async () => { await page.keyboard.press('Enter'); await expect(foot.getByTestId('org-thread-box-reply-sent')).toContainText(/^You \u00b7 .*Tell me the colour/) }), 'nothing moves').toEqual(still.map(() => 0))
  await expect.poll(async () => (await row(page, 'thread')).messages.some((m) => m.text === words)).toBe(true)
  await framesDrawn(page, 30)
  await expect(the('thread').getByText(words), 'once, the server has it too').toHaveCount(1)
  await expect(the('thread').getByRole('button', { name: `Message ${words}` }), 'no second drawing of it').toHaveCount(0)
  await shot(page, `4-${width}`)
  // His next letter goes on in the field, under what he sent.
  await page.keyboard.type('And')
  await expect(foot.locator('textarea')).toHaveValue('And')
  await foot.locator('textarea').fill('')
  await page.reload()
  await expect(the('thread')).toBeVisible({ timeout: 60_000 })
  // Till it is answered it stands open there, never as a line.
  await expect(the('thread').getByText(words), 'a message of the card').toHaveCount(1)
  await expect(the('thread').getByText(words)).toBeVisible()
})

test('by conversation, what he put aside is under Snoozed', async ({ page }) => {
  await start(page)
  await pane(page).getByTestId('org-threads-view-time').first().click()
  await pane(page).getByTestId('org-threads-time-conversation').first().click()
  const line = pane(page).getByTestId('thread-time-rest-wait')
  await expect(line).toHaveText(/^Snoozed.*1$/)
  await expect(pane(page).getByText('It waits for frost.')).toHaveCount(0)
  await line.click()
  await expect(pane(page).getByText('It waits for frost.')).toBeVisible()
  await line.scrollIntoViewIfNeeded()
  await shot(page, '5-1510')
})

test('a handled Request with a new answer stands where he opened it, not grey', async ({ page }) => {
  const the = await start(page), handled = the('again').getByTestId('org-thread-handled')
  await handled.click()
  const list = the('again').getByTestId('org-thread-handled-list'), ink = (el: ReturnType<typeof of>) => el.locator('.org-request-mine .org-thread-words').first().evaluate((e) => getComputedStyle(e).color)
  await expect(list.locator('li.is-request')).toHaveCount(1)
  const grey = await ink(list)
  await nodeSays(page.request, lead, id('th', N.again), { state: 'answered', reply: 'More salt went down at noon.' })
  // He looks at the card: it waits, and the bar says "New".
  await page.getByTestId('thread-light-new').filter({ visible: true }).click()
  await expect(the('again').getByText('More salt went down at noon.')).toBeVisible()
  await framesDrawn(page, 10)
  await shot(page, '7-1510')
  const box = the('again').locator('[data-testid="org-thread-entry"]').filter({ hasText: 'More salt went down at noon.' })
  await expect(box).toHaveCount(1)
  expect(await ink(box)).not.toBe(grey)
})

test('a number picks once every option is in the view, though the card goes on', async ({ page }) => {
  const the = await start(page), decide = pane(page).getByTestId('thread-sweep-decide')
  for (let i = 0; i < 3 && !(await the('far').evaluate((e) => e.contains(document.activeElement))); i++) { await decide.click(); await framesDrawn(page, 40) }
  const options = the('far').getByTestId('org-answer-option')
  await expect(options.last()).toBeInViewport({ ratio: 1 })
  await expect(the('far').getByTestId('org-thread-light-foot')).not.toBeInViewport()
  await expect(the('far')).toHaveAttribute('data-sweep-keys', 'armed')
  await shot(page, '8-1510-before')
  // sweep-keys: the number of an option of the swept card.
  await page.keyboard.press('2')
  await expect(options.nth(1)).toHaveAttribute('data-chosen', 'true')
  await shot(page, '8-1510')
})

test('the line of a handled update shows no marks, and no empty band stands over it', async ({ page }) => {
  await start(page)
  const it = of(page, seeds)
  await it.scrollIntoViewIfNeeded()
  await key(it, 'Acknowledge').first().click()
  await expect(key(it, 'Undo').first()).toBeVisible()
  await page.reload()
  await expect(pane(page).getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  if (!(await it.count())) await pane(page).getByText(/^Done/).first().click()
  await expect(it).toBeVisible()
  // A card he is through with is one line in Done till he opens it.
  if (await key(it, 'Show').count()) await key(it, 'Show').click()
  await expect(it.getByTestId('org-thread-handled')).toBeVisible()
  if (await it.getByTestId('org-thread-handled').getAttribute('aria-expanded') !== 'true') await it.getByTestId('org-thread-handled').click()
  await expect(it).toContainText('The list has 12 seeds.')
  await expect(it).not.toContainText('**')
  await framesDrawn(page, 10)
  await shot(page, '9-1510')
  const gap = await it.evaluate((e) => { const r = (q: string) => e.querySelector(q)!.getBoundingClientRect(); return r('[data-testid="org-thread-handled"]').top - r('[data-testid="org-thread-head"]').bottom })
  expect(gap, 'no band between the name and the line').toBeLessThanOrEqual(12)
})

for (const w of [1568, 390] as const) {
  test(`${w}: a question another ends under his eyes says why at the card's head, in words he can read`, async ({ page }) => {
    const the = (await start(page, w))(`void${w}`)
    await the.scrollIntoViewIfNeeded()
    await expect(the.locator('.thread-light-stay')).toHaveCount(0)
    const ended = await page.request.post('/api/v1/org/organize/outdated', { headers: { 'x-walnut-caller-sid': sid }, data: { node: lead, thread: id('th', N[`void${w}`]), why: 'The old post was sound after all' } })
    expect(ended.ok(), await ended.text()).toBe(true)
    const said = the.locator('.thread-light-head .thread-light-stay')
    await expect(said).toContainText('No longer asked: The old post was sound after all', { timeout: 30_000 })
    await said.evaluate((e) => e.scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 20)
    // In one line, wide enough to read, over neither the title nor the menu.
    const box = async (of: Locator) => (await of.boundingBox())!
    const word = await box(said.locator('.thread-ack-stay-word').first()), label = await box(said.locator('.is-went').first()), head = await box(the.locator('.thread-light-head')), title = await box(the.locator('.thread-light-head .org-thread-title'))
    await shot(page, `void-${w}`)
    expect(word.width).toBeGreaterThan(w === 390 ? 120 : 400)
    expect(word.height, 'one line').toBeLessThan(25)
    expect(label.y).toBeGreaterThanOrEqual(head.y - 1)
    expect(label.y + label.height).toBeLessThanOrEqual(head.y + head.height + 1)
    if (w === 390) expect(label.y, 'under the title').toBeGreaterThanOrEqual(title.y + title.height - 1)
    expect(label.x + label.width).toBeLessThanOrEqual((await box(the.locator('.thread-light-menu'))).x + 1)
  })
}
