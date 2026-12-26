/**
 * Words he has not sent belong to the message he was writing on, with their picture and what he had before
 * him as he began (thread-box-draft.ts messageOf). An agent merges that thread into another while they wait:
 *
 *   1. a Reply under a question that still waits is in the box of that question on the kept card, a reload later too;
 *   2. words from the merged card's field are under the message he had before him, go to it, and leave an
 *      unread answer of the kept thread unread;
 *   3. the picture pasted beside them is there with them;
 *   4. after the Undo they are on their own card again, and only there;
 *   5. a second window with his caret in them loses nothing.
 *
 * Real browser and server, invented orchard data, at 1440 and 390 px.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { call } from './threads-hold-changes'
import { pastePicture } from './paste-picture'
import { pinPageFlags } from './page-flags'
import { PROD, cardSel, openCard, openLead, preparePage, type View } from './thread-leave-stay-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Orchard drafts ${STAMP}`
const SHOTS = process.env.THREAD_DRAFT_SHOTS ?? 'test-results/thread-draft-follows'
const V: View = { width: 1440, height: 900, theme: 'light' }
const FLAGS = [...PROD, 'threads_compact', 'threads_organize', 'threads_cards_tree', 'threads_conversation_status', 'threads_requests', 'threads_holding_ack', 'threads_leave_at_once', 'threads_keys_below', 'threads_time_view', 'threads_choice_reads_box', 'threads_request_response']
const SERVER_ON = { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_layers: true, threads_compact: true, threads_organize: true, threads_kept_by_walnut: true, threads_card_stream: true, threads_box_input: true, threads_conversation_status: true, threads_requests: true, threads_holding_ack: true, threads_ack_stays: true, threads_reply_said: true, threads_request_response: true }
const id = (k: string) => `th-0e7${k}`.padEnd(15, '0')
const made: string[] = []
let lead = '', sid = ''
let release: RestoreServerFlags | undefined

interface Msg { id: string; text: string; readAt?: string; re?: string }
interface Row { id: string; closed?: unknown; messages: Msg[]; undoable?: Array<{ kind: string; at: string; thread?: string }> }
const row = async (r: APIRequestContext, x: string) => ((await (await r.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads: Row[] }).threads.find((t) => t.id === x)!
const url = (x: string) => `/api/v1/tasks/${lead}/threads/${x}`
const merge = (r: APIRequestContext, from: string, into: string) => call(r, 'patch', url(from), { merge_into: into, left_open: 'none' }, sid)

/** The kept card's line of the merge of the thread named `title`: its own, or the one under the card's title. */
const mergeLine = (card: Locator, title: string) => card.locator('[data-testid="org-thread-merged-in"], [data-testid="org-thread-undo-line"]').filter({ hasText: title })

test.setTimeout(240_000)
test.use({ viewport: { width: V.width, height: V.height } })

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  release = await holdServerFlags(request, walnutHome, SERVER_ON)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Orchard work ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  const now = Date.now()
  const ago = (min: number) => new Date(now - min * 60_000).toISOString()
  let n = 0
  const waits = (min: number, asked: string) => ({ id: `tm-0e70${(++n).toString(16).padStart(6, '0')}`, at: ago(min), text: asked, via: 'chat', readsNothing: true })
  const q = (min: number, asked: string, said: string) => ({ ...waits(min, asked), answer: { text: said, at: ago(min - 1), part: true } })
  const th = (k: string, title: string, messages: unknown[], state = 'answered') => ({ id: id(k), title, titled: true, state, createdAt: ago(690), updatedAt: ago(90), messages })
  const seed = [
    th('a1', 'Apple tree', [q(480, 'Is the apple tree healthy?', 'It is.'), waits(300, 'Is the apple tree pruned?')], 'open'),
    th('a2', 'Pear tree', [q(490, 'Is the pear tree alive?', 'It is.'), waits(302, 'Is the pear tree staked?')], 'open'),
    th('b1', 'Quince wall', [q(450, 'Is the wall wired?', 'Three wires are up.')]),
    th('b2', 'Quince soil', [q(440, 'Is the soil fed?', 'Fed last week.')]),
    th('c1', 'Plum jam', [q(430, 'How much jam?', 'Nine jars.')]),
    th('c2', 'Plum harvest', [q(420, 'Are the plums in?', 'Two crates are in.')]),
    th('d1', 'Cherry net', [q(410, 'Is the net on?', 'The net is on.')]),
    th('d2', 'Cherry birds', [q(400, 'Are birds in?', 'Two blackbirds came.')]),
    th('e1', 'Fig fence', [q(390, 'Is the fence up?', 'Since Friday.')]),
    th('e2', 'Fig shade', [q(380, 'Is there shade?', 'After two.')]),
  ]
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: seed }))
  await expect.poll(async () => ((await (await request.get(`/api/v1/tasks/${lead}/threads`)).json()) as { threads?: Row[] }).threads?.length, { timeout: 60_000 }).toBe(seed.length)
  sid = await startNode(request, lead)
  fs.mkdirSync(SHOTS, { recursive: true })
})
test.afterAll(async ({ request }) => { await release?.(request); for (const x of made) await removeTask(request, x) })

async function open(page: Page, first: string): Promise<void> {
  await preparePage(page, V, FLAGS)
  await pinPageFlags(page, FLAGS, [], { show_hidden_lines: false })
  await openLead(page, PROJECT, first)
}
/** The words of every field the card shows. */
const shows = (page: Page, x: string) => page.locator(cardSel(x)).locator('textarea').evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetHeight > 0).map((e) => (e as HTMLTextAreaElement).value).filter(Boolean))
/** The Reply field under the box that holds the message `words` are of. */
const replyOf = (card: Locator, words: RegExp) => card.getByTestId('org-thread-entry').filter({ hasText: words }).getByTestId('org-thread-box-reply-field')
const saved = (page: Page, words: string) => expect.poll(() => page.evaluate((w) => Object.keys(localStorage).some((k) => k.startsWith('draft:thread-follow:') && localStorage.getItem(k) === w), words)).toBe(true)
/** The card as it stands, at both widths he reads it at. */
async function shot(page: Page, x: string, name: string): Promise<void> {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : V.height })
    await framesDrawn(page, 10)
    if (width === 390) { await page.getByTestId('org-rail-fullscreen').click(); await framesDrawn(page, 10) }
    await page.locator(cardSel(x)).evaluate((el) => (Array.from(el.querySelectorAll('textarea')).find((f) => f.value) ?? el).scrollIntoView({ block: 'center' }))
    await framesDrawn(page, 6)
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png` })
    if (width === 390) await page.getByTestId('org-rail-fullscreen').click()
  }
  await page.setViewportSize({ width: V.width, height: V.height })
}
/** Types in the card's own field, and leaves it. */
async function typeOnCard(page: Page, x: string, words: string): Promise<Locator> {
  const field = (await openCard(page, x)).locator('textarea').last()
  await field.fill(words)
  await saved(page, words)
  return field
}

/** A thread the agent opens itself (thread_create): no message of his is on it. */
async function opened(r: APIRequestContext, title: string, reply: string): Promise<string> {
  return (await call<{ thread: { id: string } }>(r, 'post', `/api/v1/tasks/${lead}/threads/open`, { title, text: `${title}: he asked to hear about it.`, from: 'node', reply, separate_reason: 'Its own matter.', state: 'answered' }, sid)).thread.id
}

test('1. a Reply under a question that still waits is in that question\'s box after the merge', async ({ page, request }) => {
  await open(page, id('a1'))
  const card = await openCard(page, id('a1'))
  const waiting = (await row(request, id('a1'))).messages[1]!
  const box = card.getByTestId('org-thread-entry').filter({ hasText: waiting.text })
  // Drawn as one line at first: opened as he would.
  if ((await box.getAttribute('class'))?.includes('is-line')) { await box.locator('button').first().click(); await framesDrawn(page, 10) }
  await box.getByTestId('org-thread-box-reply').click()
  await box.locator('textarea').fill('Only the low branch')
  await saved(page, 'Only the low branch')
  await box.locator('textarea').blur()
  await merge(request, id('a1'), id('a2'))
  await openCard(page, id('a2'))
  await expect.poll(() => shows(page, id('a2')), { timeout: 30_000 }).toEqual(['Only the low branch'])
  const field = replyOf(page.locator(cardSel(id('a2'))), /apple tree pruned/)
  await expect(field.locator('textarea')).toHaveValue('Only the low branch')
  await shot(page, id('a2'), 'waiting-question')
  await page.reload()
  await openCard(page, id('a2'))
  await expect.poll(() => shows(page, id('a2')), { timeout: 30_000 }).toEqual(['Only the low branch'])
  // Sent, they are a Follow up of his own question, not of the other one in that box.
  await field.getByTestId('org-thread-box-follow-send').click()
  await expect.poll(async () => (await row(request, id('a2'))).messages.find((m) => m.text === 'Only the low branch')?.re, { timeout: 30_000 }).toBe(waiting.id)
})

test('2. words from the merged card\'s field go to the message he had before him, and read nothing else', async ({ page, request }) => {
  await open(page, id('b1'))
  await (await typeOnCard(page, id('b1'), 'Add a fourth wire')).blur()
  const wall = (await row(request, id('b1'))).messages[0]!, soil = (await row(request, id('b2'))).messages[0]!
  await merge(request, id('b1'), id('b2'))
  const kept = await openCard(page, id('b2'))
  const field = replyOf(kept, /wall wired/)
  await expect(field.locator('textarea')).toHaveValue('Add a fourth wire', { timeout: 30_000 })
  await shot(page, id('b2'), 'card-field')
  await field.getByTestId('org-thread-box-follow-send').click()
  await expect.poll(async () => (await row(request, id('b2'))).messages.find((m) => m.text === 'Add a fourth wire')?.re, { timeout: 30_000 }).toBe(wall.id)
  const now = (await row(request, id('b2'))).messages
  expect([!!now.find((m) => m.id === wall.id)?.readAt, !!now.find((m) => m.id === soil.id)?.readAt]).toEqual([true, false])
})

test('3 and 4. a picture goes with the words; after the Undo both are on their own card again', async ({ page, request }) => {
  await open(page, id('c1'))
  const field = await typeOnCard(page, id('c1'), 'Label the jars')
  await pastePicture(field)
  const picture = (x: string) => page.locator(cardSel(x)).locator('.org-thread-follow img')
  await expect(picture(id('c1'))).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('walnut.attachments:draft:thread-follow:')))).toBe(true)
  await field.blur()
  await merge(request, id('c1'), id('c2'))
  const kept = await openCard(page, id('c2'))
  await expect(replyOf(kept, /How much jam/).locator('textarea')).toHaveValue('Label the jars', { timeout: 30_000 })
  await expect(picture(id('c2'))).toHaveCount(1)
  await shot(page, id('c2'), 'picture')
  await kept.getByTestId('org-thread-undo-change').click()
  await expect(page.locator(cardSel(id('c1')))).toBeVisible({ timeout: 30_000 })
  await openCard(page, id('c1'))
  await expect.poll(() => shows(page, id('c1')), { timeout: 30_000 }).toEqual(['Label the jars'])
  await expect(picture(id('c1'))).toHaveCount(1)
  expect(await shows(page, id('c2'))).toEqual([])
  await expect(picture(id('c2'))).toHaveCount(0)
  await shot(page, id('c1'), 'undone')
  // Merged again and sent from there: the picture goes with the words, and neither is kept as unsent.
  await merge(request, id('c1'), id('c2'))
  const again = replyOf(await openCard(page, id('c2')), /How much jam/)
  await expect(again.locator('textarea')).toHaveValue('Label the jars', { timeout: 30_000 })
  await expect(picture(id('c2'))).toHaveCount(1)
  await again.getByTestId('org-thread-box-follow-send').click()
  await expect.poll(async () => JSON.stringify((await row(request, id('c2'))).messages.filter((m) => m.text.startsWith('Label the jars'))), { timeout: 30_000 }).toMatch(/\.(png|jpe?g|webp)/)
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('walnut.attachments:draft:thread-follow:')))).toBe(false)
})

test('5. another window with his caret in the words keeps them', async ({ page, request, context }) => {
  await open(page, id('d1'))
  await typeOnCard(page, id('d1'), 'Buy wire')
  // The second window has no caret in them; the first has.
  const other = await context.newPage()
  await other.setViewportSize({ width: V.width, height: V.height })
  await open(other, id('d2'))
  await page.bringToFront()
  const typed = page.locator(cardSel(id('d1'))).locator('textarea').last()
  await typed.focus()
  await merge(request, id('d1'), id('d2'))
  await openCard(other, id('d2'))
  await expect.poll(() => shows(other, id('d2')), { timeout: 30_000 }).toEqual(['Buy wire'])
  expect(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement | null)?.value), 'under his caret').toBe('Buy wire')
  await page.keyboard.type(' and nails')
  await expect.poll(() => shows(other, id('d2')), { timeout: 30_000 }).toEqual(['Buy wire and nails'])
})

test('6. his Undo moves nothing under its line', async ({ page, request }) => {
  await merge(request, id('e1'), id('e2'))
  await open(page, id('e2'))
  const card = await openCard(page, id('e2'))
  const line = mergeLine(card, 'Fig fence')
  // Narrow, so the line takes two rows and the words after it one.
  await page.setViewportSize({ width: 390, height: 844 })
  await framesDrawn(page, 10)
  await page.getByTestId('org-rail-fullscreen').click()
  await line.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 10)
  const under = async () => (await line.evaluate((el) => el.getBoundingClientRect().bottom))
  const before = await under()
  await line.getByTestId('org-thread-undo-change').click()
  await expect(line).toHaveAttribute('data-undone', '')
  await framesDrawn(page, 10)
  expect(Math.abs((await under()) - before)).toBeLessThanOrEqual(1)
})

test('7. threads the agent opened: his words, a Reply and a picture alone are all on the kept card, and on their own again after the Undo', async ({ page, request }) => {
  const a = await opened(request, 'Barrel level', 'The barrel is half full.'), b = await opened(request, 'Barrel lid', 'The lid is tight.')
  const c = await opened(request, 'Barrel tap', 'The tap drips.')
  await open(page, a)
  const card = await openCard(page, a)
  await typeOnCard(page, a, 'Fill it on Sunday')
  await card.getByTestId('org-thread-box-reply').first().click()
  await card.getByTestId('org-thread-box-reply-field').locator('textarea').fill('Paint the shed')
  await saved(page, 'Paint the shed')
  await card.getByTestId('org-thread-box-reply-field').locator('textarea').blur()
  const tap = (await openCard(page, c)).locator('textarea').last()
  await pastePicture(tap)
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('walnut.attachments:draft:thread-follow:')).length)).toBe(1)
  await tap.blur()
  await merge(request, a, b)
  await merge(request, c, b)
  const all = async () => (await shows(page, b)).sort()
  const picture = page.locator(cardSel(b)).locator('.org-thread-follow img')
  await openCard(page, b)
  await expect.poll(all, { timeout: 30_000 }).toEqual(['Fill it on Sunday', 'Paint the shed'])
  await expect(picture).toHaveCount(1)
  await page.reload()
  await openCard(page, b)
  await expect.poll(all, { timeout: 30_000 }).toEqual(['Fill it on Sunday', 'Paint the shed'])
  await expect(picture).toHaveCount(1)
  await shot(page, b, 'agent-opened')
  // One sent: it is filed here, reads nothing, and the other stays where it was.
  const field = page.locator(cardSel(b)).getByTestId('org-thread-box-reply-field').filter({ has: page.locator('textarea') })
  const at = (words: string) => field.evaluateAll((els, w) => els.findIndex((e) => e.querySelector('textarea')!.value === w), words)
  await field.nth(await at('Fill it on Sunday')).getByTestId('org-thread-box-follow-send').click()
  await expect.poll(async () => (await row(request, b)).messages.map((m) => m.text), { timeout: 30_000 }).toEqual(['Fill it on Sunday'])
  await expect.poll(all).toEqual(['Paint the shed'])
  await framesDrawn(page, 10)
  await shot(page, b, 'agent-opened-sent')
  // The Undo of the last merge: the picture is on its own card, the words of the other one are still here.
  await mergeLine(page.locator(cardSel(b)), 'Barrel tap').getByTestId('org-thread-undo-change').click()
  // The merged card stands grey till then, with his words: the Undo is over once its line says so.
  await expect(mergeLine(page.locator(cardSel(b)), 'Barrel tap')).toHaveAttribute('data-undone', '', { timeout: 30_000 })
  // The Undo is pressed at the card's end, so the thread that comes back would stand in what he sees: it waits behind the list's dot.
  const back = page.locator(`[data-testid="thread-feed-dot"][data-ids*="${c}"]`)
  await expect(page.locator(cardSel(c)).or(back).first()).toBeVisible({ timeout: 30_000 })
  if (await back.count()) await back.first().click()
  await expect(page.locator(cardSel(c))).toBeVisible({ timeout: 30_000 })
  await openCard(page, c)
  await expect(page.locator(cardSel(c)).locator('.org-thread-follow img')).toHaveCount(1)
  await expect(picture).toHaveCount(0)
  expect(await all()).toEqual(['Paint the shed'])
})

test('8. two threads the agent opened, merged and undone: his words are back on their own card, after a reload too', async ({ page, request }) => {
  const a = await opened(request, 'Well level', 'The well is half full.'), b = await opened(request, 'Well lid', 'The well lid is tight.')
  await open(page, a)
  await (await typeOnCard(page, a, 'Lower the bucket')).blur()
  await merge(request, a, b)
  await openCard(page, b)
  await expect.poll(() => shows(page, b), { timeout: 30_000 }).toEqual(['Lower the bucket'])
  await mergeLine(page.locator(cardSel(b)), 'Well level').getByTestId('org-thread-undo-change').click()
  // The merged card stands grey till then, with his words: the Undo is over once its line says so.
  await expect(mergeLine(page.locator(cardSel(b)), 'Well level')).toHaveAttribute('data-undone', '', { timeout: 30_000 })
  await expect(page.locator(cardSel(a))).toBeVisible({ timeout: 30_000 })
  await openCard(page, a)
  await expect.poll(() => shows(page, a), { timeout: 30_000 }).toEqual(['Lower the bucket'])
  expect(await shows(page, b)).toEqual([])
  await page.reload()
  await openCard(page, a)
  await expect.poll(() => shows(page, a), { timeout: 30_000 }).toEqual(['Lower the bucket'])
  await shot(page, a, 'agent-opened-undone')
})

test('9. words at a card\'s end stand on the white of its own field, and stay in sight as the whole card greys', async ({ page, request }) => {
  const a = await opened(request, 'Hedge height', 'The hedge is two metres.'), b = await opened(request, 'Hedge trim', 'Trimmed on Monday.'), c = await opened(request, 'Hedge gap', 'One gap by the gate.')
  await open(page, a)
  await (await typeOnCard(page, a, 'Plant one more')).blur()
  await merge(request, a, b)
  await merge(request, c, b)
  const kept = page.locator(cardSel(b)), left = kept.locator('.org-thread-box-reply textarea')
  await openCard(page, b)
  await expect(left).toHaveValue('Plant one more', { timeout: 30_000 })
  const fill = (el: Element) => getComputedStyle(el.closest('.wn-input')!).backgroundColor
  expect(await left.evaluate(fill)).toBe(await kept.locator('.is-card-field textarea').evaluate(fill))
  // Its messages have no title, so the card's key counts none of them (f8c8100048, 2026-12-26).
  await kept.getByRole('button', { name: 'Acknowledge all', exact: true }).click()
  await expect(kept).toHaveAttribute('data-ack-stay', '')
  await expect(left).toBeVisible()
  await expect(left).toHaveValue('Plant one more')
  await shot(page, b, 'agent-opened-greyed')
})
