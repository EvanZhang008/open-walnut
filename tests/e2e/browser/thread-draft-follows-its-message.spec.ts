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
  await field.evaluate(async (el) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 240, height: 120 })
    canvas.getContext('2d')!.fillRect(0, 0, 240, 120)
    const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), 'image/png'))
    const data = new DataTransfer()
    data.items.add(new File([blob], 'Jar.png', { type: 'image/png' }))
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  })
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
  const line = card.getByTestId('org-thread-undo-line')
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
