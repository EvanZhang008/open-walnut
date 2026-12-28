/**
 * What a real use of the lighter thread card found (threads_light_card, 2026-12-28), on made-up threads, real server, real keys:
 *  1. He replies to one answer of a Request: the other, not read yet, keeps its black words, and so it is after a reload.
 *  2. He begins an answer of his own and picks an option: the option goes alone, and his words stay in their row, "Not sent".
 *  3. What he sends to the whole thread stands in the field's place, with its time; nothing moves; a reload has it once.
 *  4. By conversation has the thread he put aside under "Snoozed", folded, and counts none of it as his to read.
 *  5. A handled Request he has open gets an answer: it stands on the card's own ground again.
 *  6. The key goes to a question whose card goes on far below: with its options all in the view, a number picks.
 *  7. The line of a handled update of the agent's shows no marks of its look; a card with only that line has no empty band.
 */
import { expect, test, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { discoverBrowserFixture } from './codex-test-audit'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, key, moved } from './thread-light-helpers'
import { firstTurnOver, nodeOpens, nodeSays, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { isolateUiPrefs } from './todo-panel-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`, PROJECT = `Light use ${STAMP}`
const FLAGS = { ...LIVE_THREADS_FLAGS, threads_request_response: true, threads_conversation_status: true, threads_time_view: true, threads_sweep: true, threads_light_card: true }
const NOW = Date.now(), at = (min: number) => new Date(NOW - min * 60_000).toISOString()
const id = (kind: string, n: number) => `${kind}-0f5c${STAMP.slice(-4).replace(/[^0-9a-f]/g, '0')}${String(n).padStart(4, '0')}`
const N = { two: 1, pick: 2, thread: 3, aside: 4, again: 5, far: 6 } as const
type Name = keyof typeof N
const OPTIONS = ['A new wheel', 'Mend the old one'], QUESTION = 'A new wheel or the old one?', FAR_QUESTION = 'Which tree goes first?'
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
  card('far', 'Plant the hedge', [request(6, 1, 130, 'plant the hedge', [['Both are here.', false]], FAR_QUESTION), ...BEDS.map((said, i) => request(6, i + 2, 120 - i, `dig bed ${i + 1}`, [[said, false]]))], asks(6, FAR_QUESTION, 129)),
]

const made: string[] = []
let lead = '', sid = '', bill = '', release: RestoreServerFlags | undefined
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
  writeLeadThreads(walnutHome, lead, threads())
  bill = await nodeOpens(api, lead, { title: 'The water bill', text: '**The bill is 412.** It is 86 more than last month.', state: 'answered' })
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

test('a reply to one answer greys that one alone', async ({ page }) => {
  const the = await start(page), other = the('two').getByText(TWO[0]), ink = () => other.evaluate((e) => getComputedStyle(e).color), was = await ink()
  await key(answer(the('two'), TWO[1]), 'Reply').click()
  // sweep-keys: the Enter of a field he types in.
  await page.keyboard.type('Thank you')
  await page.keyboard.press('Enter')
  await expect(answer(the('two'), TWO[1])).toContainText('Replied')
  await framesDrawn(page, 10)
  await shot(page, '3-1510')
  expect(await ink(), 'as black as it was').toBe(was)
  await expect(answer(the('two'), TWO[0])).toContainText('Needs you')
})

test('an option goes alone; words he began for an answer of his own stay in their row, not sent', async ({ page }) => {
  const the = await start(page), box = the('pick').locator('[data-decision-box]'), field = box.locator('textarea'), HALF = 'maybe we should wait for'
  await field.click()
  // sweep-keys: words in a field.
  await page.keyboard.type(HALF)
  await framesDrawn(page, 10)
  const still = [box, box.getByTestId('org-answer-option').first(), box.locator('.light-choices'), box.locator('.org-thread-entry-meta')]
  expect(await moved(page, still, async () => { await box.getByRole('button', { name: /Mend the old one/ }).click(); await expect(box.getByTestId('thread-stay-not-sent')).toBeVisible() })).toEqual([0, 0, 0, 0])
  await expect(field, 'his words are where he wrote them').toHaveValue(HALF)
  await expect(box.locator('.org-thread-entry-meta')).toContainText('Replied')
  await expect(the('pick').getByTestId('org-thread-box-reply-sent')).toHaveCount(0)
  await expect.poll(async () => (await row(page, 'pick')).messages.map((m) => m.text)).toEqual(['mend the wheel', OPTIONS[1]])
  expect((await row(page, 'pick')).messages[0]!.replies![0]!.acted).toMatchObject({ how: 'choice', pick: { label: OPTIONS[1] } })
  await shot(page, '2-1510')
  await page.reload()
  await expect(pane(page).getByTestId('org-thread').first()).toBeVisible({ timeout: 60_000 })
  const kept = await page.evaluate((words) => Object.values(localStorage).filter((v) => v.includes(words)).length, HALF)
  expect(kept, 'never lost').toBeGreaterThan(0)
})

for (const width of [1510, 390]) test(`${width}: what he sends to the whole thread stands in the field's place`, async ({ page }) => {
  const the = await start(page, width), foot = the('thread').getByTestId('org-thread-light-foot'), words = `Tell me the total at ${width}`
  await foot.scrollIntoViewIfNeeded()
  await key(foot, 'Reply to thread\u2026').click()
  await page.keyboard.type(words)
  await framesDrawn(page, 10)
  const next = the('thread').locator('xpath=following-sibling::*[1]'), still = [the('thread'), foot, key(foot, 'Acknowledge all 2'), ...(await next.count() ? [next] : [])]
  expect(await moved(page, still, async () => { await page.keyboard.press('Enter'); await expect(foot.getByTestId('org-thread-box-reply-sent')).toContainText(/^You \u00b7 .*Tell me the total/) }), 'nothing moves').toEqual(still.map(() => 0))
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
  // Till it is answered it is in the line of what he wrote last, with any other he sent.
  await the('thread').getByRole('button', { name: /^Message / }).click()
  await expect(the('thread').getByText(words), 'a message of the card').toHaveCount(1)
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

test('a handled Request with a new answer leaves the grey ground', async ({ page }) => {
  const the = await start(page), handled = the('again').getByTestId('org-thread-handled')
  await handled.click()
  await the('again').locator('.is-line .org-request-line-key').click()
  const ground = () => the('again').locator('.light-handled > .org-thread-box:not(.is-line)').evaluate((e) => getComputedStyle(e).backgroundColor), grey = await ground()
  await nodeSays(page.request, lead, id('th', N.again), { state: 'answered', reply: 'More salt went down at noon.' })
  // He looks at the card: it waits behind "1 new".
  await the('again').getByTestId('thread-light-news').click()
  await expect(the('again').getByText('More salt went down at noon.')).toBeVisible()
  await framesDrawn(page, 10)
  await shot(page, '7-1510')
  const box = the('again').locator('[data-testid="org-thread-entry"]').filter({ hasText: 'More salt went down at noon.' })
  const now = await box.evaluate((e) => getComputedStyle(e).backgroundColor), own = await the('again').evaluate((e) => getComputedStyle(e).backgroundColor)
  expect(now).not.toBe(grey)
  expect([own, 'rgba(0, 0, 0, 0)']).toContain(now)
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
  const it = of(page, bill)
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
  await expect(it).toContainText('The bill is 412.')
  await expect(it).not.toContainText('**')
  await framesDrawn(page, 10)
  await shot(page, '9-1510')
  const gap = await it.evaluate((e) => { const r = (q: string) => e.querySelector(q)!.getBoundingClientRect(); return r('[data-testid="org-thread-light-foot"]').top - r('[data-testid="org-thread-head"]').bottom })
  expect(gap, 'one line between the name and the foot').toBeLessThanOrEqual(2)
})
