/**
 * The new Threads screen (experiment threads_request_view; web/src/components/org/OrgRequestView.tsx),
 * walked with real clicks on the Org page's rail of a lead, on invented garden threads whose requests
 * and replies are stored as threads_requests keeps them:
 *
 *   T12 Rose bed makeover   #57 his long request (a readable version stored), A1 update, A2 answer
 *                           #58 his follow-up to #57, B1 a decision with two choices
 *   T13 Watering            #59 three updates unread for three hours (fold into A(1,2,3))
 *   T14 Seedling frost      #60 "OK, on it" only (no card: In progress)
 *   T15 Leaf spots          #61 his words with a picture, A1 and A2 updates (Acknowledge 2 replies)
 *
 * Off: the screen is the cards as before. On: requests in their groups under thread headers; one
 * thread in two groups; his words whole, his picture drawn; every press (a card's Acknowledge, by
 * keyboard too, "Acknowledge 2 replies", a choice, a Reply) greys its card in place and nothing below
 * it moves, on the press and after the server answered; the "Acknowledge n replies" row stays while
 * a card of its request is greyed; Undo draws the card unread again; a Reply on A1 files under #57;
 * the fold says it shows the newest and opens all its originals; the greyed choice keeps its options
 * with his marked, its receipt and Change answer; the Needs you count follows the server; the thread
 * page names #57 and #58, the follow-up, and Back gives the focus to the thread's title; at the
 * stay's end the list is drawn as the server has it. Never production.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask, send } from './thread-reply-card-helpers'
import { STAMP } from './threads-hold-changes'
import { endTimer, preparePage, type View } from './thread-leave-stay-helpers'
import { loadHome } from './draft-helpers'
import { wordsMark } from '../../../src/core/org/thread-readable'
import { answerMark } from '../../../src/core/org/thread-requests'
import { choseWord } from '../../../web/src/components/org/stay-words'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Rose garden ${STAMP}`
const V: View = { width: 1280, height: 900, theme: 'light' }
const STILLS = process.env.REQUEST_VIEW_STILLS ?? 'test-results/request-view'
const VIDEO = process.env.REQUEST_VIEW_VIDEO === '1'
const PAGE_FLAGS = ['threads_one_card', 'threads_reply_is_card']
const made: string[] = []
let releaseServer: RestoreServerFlags | undefined
let walnutHomeOfRun = ''
const ids = { lead: '' }
const ROSES = 'th-e1a0000000a1'
const WATER = 'th-e1a0000000a2'
const FROST = 'th-e1a0000000a3'
const LEAF = 'th-e1a0000000a4'
const REPLY_WORDS = 'Do the climbers need the same compost?'
const FOLD_WORDS = 'Should valve 3 get a filter?'
let picture = ''
const LONG = 'Last year six of the roses I planted died, four of them from root rot. The bed is on the north side of the house, in the sun only after three in the afternoon, and water stands two days after rain. I want roses that flower again, ideally scented, not taller than 1.5 m. Which ones survive clay soil and minus 20?'

test.describe.configure({ mode: 'default' })
test.setTimeout(300_000)
test.use({ viewport: { width: V.width, height: V.height }, ...(VIDEO ? { video: { mode: 'on', size: { width: V.width, height: V.height } } } : {}) })

const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
const reply = (name: string, minAgo: number, kind: string, text: string, more: Record<string, unknown> = {}) => ({ name, at: at(minAgo), filedAt: at(minAgo), kind, text, from: 'answer', ...more })

function threadsFile(lead: string) {
  const a2 = { text: 'Take **Morden Blush**, **William Baffin** and **Therese Bugnet**: all three take minus 30 and clay. Add 10 litres of compost to each hole.', at: at(20) }
  const roses = {
    id: ROSES, title: `Rose bed makeover ${STAMP}`, titled: true, state: 'needs', tno: 12, createdAt: at(90), updatedAt: at(4),
    ask: 'Order 180 litres of compost or 240?', options: [{ id: 'o-180', label: '180 litres', recommended: true }, { id: 'o-240', label: '240 litres' }], needsAt: at(4),
    messages: [
      { id: 'tm-e1a00001', at: at(90), text: LONG, via: 'chat', readsNothing: true, req: 57, round: 'A', answer: a2, answerFiled: answerMark(a2),
        readable: { title: 'Clay soil, minus 20: which roses survive', summary: 'Six roses died last year, four from root rot. The bed is on the north side of the house, in the sun only after 3 pm, and water stands two days after rain. Wanted: roses that flower again, ideally scented, at most 1.5 m.', lang: 'English', at: at(89), of: wordsMark(LONG) },
        replies: [reply('A1', 60, 'update', 'Checked two nurseries: eleven roses take minus 25.'), reply('A2', 20, 'answer', a2.text)] },
      { id: 'tm-e1a00002', at: at(10), text: 'How much compost for the whole bed?', via: 'chat', readsNothing: true, req: 58, round: 'B', re: 'tm-e1a00001',
        replies: [reply('B1', 4, 'ask', 'The bed is 12 square metres. 180 litres covers it at 15 litres a metre; 240 lets you dig the clay deeper.', { from: 'ask', ask: 'Order 180 litres of compost or 240?', options: ['180 litres', '240 litres'] })] },
    ],
  }
  const water = {
    id: WATER, title: `Watering ${STAMP}`, titled: true, state: 'answered', tno: 13, createdAt: at(400), updatedAt: at(180),
    messages: [{ id: 'tm-e1a00003', at: at(400), text: 'Check every valve of the drip line', via: 'chat', readsNothing: true, req: 59, round: 'A',
      replies: [reply('A1', 200, 'update', 'Valves 1 and 2 are fine.'), reply('A2', 190, 'update', 'Valve 3 flows 40% below last week.'), reply('A3', 180, 'update', 'Valve 3 was clogged; cleaned, all five run normally.')] }],
  }
  const frost = {
    id: FROST, title: `Seedling frost ${STAMP}`, titled: true, state: 'working', tno: 14, createdAt: at(30), updatedAt: at(25),
    messages: [{ id: 'tm-e1a00004', at: at(30), text: 'Fleece or foam cones for the new seedlings?', via: 'chat', readsNothing: true, req: 60, round: 'A',
      replies: [reply('A1', 25, 'working', 'OK, on it.')] }],
  }
  const leaf = {
    id: LEAF, title: `Leaf spots ${STAMP}`, titled: true, state: 'answered', tno: 15, createdAt: at(12), updatedAt: at(5),
    messages: [{ id: 'tm-e1a00005', at: at(12), text: 'Black spots on the lower leaves, see the photo. Spray or cut?', via: 'chat', readsNothing: true, req: 61, round: 'A', images: [picture],
      replies: [reply('A1', 8, 'update', 'It is black spot, a fungus: cut the spotted leaves and bin them.'), reply('A2', 5, 'update', 'Water at the roots in the morning so the leaves dry by noon.')] }],
  }
  return { version: 1, taskId: lead, threads: [roses, water, frost, leaf] }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  // His picture: a file of this machine, as a picture he pasted is kept.
  const dir = path.join(fixtureRoot, 'projects', 'walnut', `request-view-${STAMP}`)
  fs.mkdirSync(dir, { recursive: true })
  picture = path.join(dir, 'leaf.png')
  fs.copyFileSync(fileURLToPath(new URL('../../../web/public/icon-192.png', import.meta.url)), picture)
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the hedge ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify(threadsFile(ids.lead)))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }) => {
  // threads_ack_stays: the server keeps a record of each press, which is what his Undo takes back.
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true })
})

/** threads_box_input held at `on` on the server for one test (a Reply from a card names its request either way). */
async function holdBoxInput(request: import('@playwright/test').APIRequestContext, on: boolean): Promise<RestoreServerFlags> {
  return holdServerFlags(request, walnutHomeOfRun, { threads_box_input: on })
}

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
  if (picture) fs.rmSync(path.dirname(picture), { recursive: true, force: true })
})

type Msg = { id: string; text?: string; re?: string; req?: number; replies?: Array<{ name: string; acted?: { how: string } }> }
async function threadOf(request: import('@playwright/test').APIRequestContext, id: string) {
  return (((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads?: Array<{ id: string; messages: Msg[] }> }).threads ?? []).find((x) => x.id === id)
}
async function repliesOf(request: import('@playwright/test').APIRequestContext, id: string, req: number) {
  const t = await threadOf(request, id)
  return (t?.messages.find((m) => m.req === req && m.replies)?.replies ?? []).map((r) => [r.name, r.acted?.how ?? null])
}

async function openLeadThreads(page: Page): Promise<Locator> {
  await loadHome(page)
  await page.getByTestId('sidebar-org').click()
  await expect(page.getByTestId('org-page')).toBeVisible()
  const key = `project:${PROJECT.trim().toLowerCase()}`
  await page.locator(`[data-testid="org-channel"][data-key="${key}"]`).click()
  const detail = page.getByTestId('org-detail')
  await expect(detail).toHaveAttribute('data-key', key)
  if ((await detail.getByTestId('org-top').getAttribute('data-view')) !== 'threads') await detail.getByTestId('org-top-threads').click()
  return page.getByTestId('org-rail')
}

async function still(page: Page, name: string, el?: Locator): Promise<void> {
  fs.mkdirSync(STILLS, { recursive: true })
  if (el) await el.screenshot({ path: `${STILLS}/${name}.png` })
  else await page.screenshot({ path: `${STILLS}/${name}.png`, clip: { x: 0, y: 0, width: V.width, height: V.height } })
}

const boxOf = async (l: Locator) => { const b = await l.boundingBox(); return b ? { top: Math.round(b.y), height: Math.round(b.height) } : null }
const pause = (page: Page) => page.waitForTimeout(VIDEO ? 1200 : 100)

/**
 * What stands right below `from` on the list: the next request block in the page's order, or, when
 * `from` is the last, the next group. Its top is what a press on `from` must not move.
 */
async function nextBelow(view: Locator, from: Locator): Promise<Locator> {
  const el = await from.elementHandle()
  const hit = await view.evaluate((root, el) => {
    const after = (b: Element) => !b.contains(el!) && !!(el!.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
    const block = [...root.querySelectorAll<HTMLElement>('[data-testid=org-request]')].find(after)
    if (block) return { request: block.dataset.key! }
    const group = [...root.querySelectorAll<HTMLElement>('[data-testid=org-request-group]')].find(after)
    return group ? { group: group.dataset.group! } : null
  }, el)
  expect(hit, 'something stands below the press').not.toBeNull()
  return hit!.request ? view.locator(`[data-testid="org-request"][data-key="${hit!.request}"]`) : view.locator(`[data-testid="org-request-group"][data-group="${hit!.group}"]`)
}

/** The top of `below` is where it was at his press (within 1 px). */
async function holdsStill(below: Locator, top: number, when: string): Promise<void> {
  const now = (await boxOf(below))!
  expect(Math.abs(now.top - top), `what is below the press keeps its top ${when}`).toBeLessThanOrEqual(1)
}

test('off: the Threads view is the cards as before', async ({ page }) => {
  await preparePage(page, V, PAGE_FLAGS, ['threads_request_view'])
  const rail = await openLeadThreads(page)
  await expect(rail.locator(`[data-testid="org-thread"][data-thread-id="${ROSES}"]`).first()).toBeVisible({ timeout: 30_000 })
  await expect(rail.getByTestId('org-requests')).toHaveCount(0)
})

test('on: requests by status under their threads; every press greys its card in place and nothing below moves; Undo, Reply, the fold, the counts and the thread page', async ({ page, request }) => {
  const releaseBox = await holdBoxInput(request, false)
  try {
    await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'], ['threads_box_input'])
    const rail = await openLeadThreads(page)
    const view = rail.locator('[data-testid="org-requests"][data-view="list"]')
    await expect(view).toBeVisible({ timeout: 30_000 })
    const group = (g: string) => view.locator(`[data-testid="org-request-group"][data-group="${g}"]`)
    const req = (no: number) => view.locator(`[data-testid="org-request"][data-no="${no}"]`)
    const cardOf = (no: number, name: string) => req(no).locator(`[data-testid="org-request-card"][data-name="${name}"]`)
    await expect(req(57)).toBeVisible({ timeout: 30_000 })
    // One thread in two groups: #58's decision in Needs you, #57 in For your information.
    await expect(group('needs').locator('[data-testid="org-request"][data-no="58"]')).toHaveCount(1)
    await expect(group('fyi').locator('[data-testid="org-request"][data-no="57"]')).toHaveCount(1)
    await expect(group('fyi').locator(`[data-testid="org-request-thread"][data-thread-id="${ROSES}"] [data-testid="org-request-elsewhere"]`)).toHaveText('1 more request in this thread')
    await expect(group('needs').locator('h4 [data-testid="org-request-count"]')).toHaveText('1 request')
    // Needs you is marked red, as every Needs you mark.
    const [dotColor, red] = await group('needs').locator('.org-request-dot .wn-dot').evaluate((el) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--error)'
      document.body.append(probe)
      const c = getComputedStyle(probe).color
      probe.remove()
      return [getComputedStyle(el).backgroundColor, c]
    })
    expect(dotColor, 'the Needs you dot is red').toBe(red)
    // "OK, on it" makes no card: #60 is In progress with one quiet line.
    await expect(group('working').locator('[data-testid="org-request"][data-no="60"] [data-testid="org-request-card"]')).toHaveCount(0)
    await expect(group('working').locator('[data-testid="org-request"][data-no="60"] [data-testid="org-request-holding"]')).toContainText('OK, on it.')
    // His long words: the readable version first, saying what his words say; his own words whole one click away.
    await expect(req(57).getByTestId('org-request-readable')).toContainText('Clay soil, minus 20')
    await expect(req(57).getByTestId('org-request-readable')).toContainText('on the north side of the house')
    await expect(req(57).getByTestId('org-request-readable')).not.toContainText('faces north')
    await still(page, '1-list')
    await req(57).getByTestId('org-request-words-toggle').click()
    await expect(req(57).getByTestId('org-request-his-words')).toContainText('not taller than 1.5 m')
    await expect(req(57).getByTestId('org-request-his-words')).toContainText('on the north side of the house')
    await pause(page)
    await req(57).getByTestId('org-request-words-toggle').click()
    // His picture is drawn in his words, loaded from this machine.
    const pic = req(61).getByTestId('org-request-his-words').locator('img[src*="/api/local-image"]').first()
    await expect(pic).toBeVisible()
    await expect.poll(() => pic.evaluate((img) => (img as HTMLImageElement).naturalWidth), { timeout: 15_000 }).toBeGreaterThan(0)

    // The fold: A1 to A3 of #59, unread for three hours, are one card saying it shows the newest of 3; all 3 originals one click away.
    const folded = req(59).locator('[data-testid="org-request-card"][data-kind="compact"]')
    await expect(folded).toHaveAttribute('data-name', 'A(1,2,3)')
    await expect(folded.getByTestId('org-request-reply').first()).toContainText('newest of 3')
    await expect(req(59).getByTestId('org-request-ack-all'), 'one card (the fold) has its own Acknowledge, never a second key').toHaveCount(0)
    await folded.getByTestId('org-request-earlier-toggle').click()
    await expect(folded.getByTestId('org-request-earlier-item')).toHaveCount(3)
    await expect(folded.getByTestId('org-request-earlier-item')).toHaveText([/Valves 1 and 2/, /40% below/, /was clogged/])
    await folded.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await pause(page)
    await still(page, '2-fold-expanded', req(59))

    // A card's Acknowledge, by keyboard: A1 of #57 greys in place, keeps its top and height, the
    // "Acknowledge 2 replies" row stays held, nothing below moves, the focus goes on, the server reads A1 alone.
    const a1 = cardOf(57, 'A1')
    await a1.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await pause(page)
    await expect(req(57).getByTestId('org-request-ack-all')).toHaveText('Acknowledge 2 replies')
    const footBefore = (await boxOf(req(57).locator('.org-request-foot').first()))!
    let below = await nextBelow(view, req(57))
    let belowTop = (await boxOf(below))!.top
    const before = (await boxOf(a1))!
    await a1.getByTestId('org-request-ack').focus()
    await page.keyboard.press('Enter')
    await holdsStill(below, belowTop, 'at the press')
    await expect(a1).toHaveAttribute('data-ack-stay-box', '')
    await expect(a1.getByTestId('thread-ack-stay-label')).toHaveText('Acknowledged')
    expect(await page.evaluate(() => document.activeElement?.tagName ?? 'BODY'), 'the focus went on, not to the page').not.toBe('BODY')
    const held = req(57).getByTestId('org-request-foot-held')
    await expect(held, 'the "Acknowledge n replies" row stays while its card is greyed').toBeVisible()
    const footNow = (await boxOf(held))!
    expect(Math.abs(footNow.top - footBefore.top), 'the held row keeps its top').toBeLessThanOrEqual(1)
    expect(Math.abs(footNow.height - footBefore.height), 'the held row keeps its height').toBeLessThanOrEqual(1)
    await expect.poll(() => repliesOf(request, ROSES, 57), { timeout: 30_000 }).toEqual([['A1', 'ack'], ['A2', null]])
    await holdsStill(below, belowTop, 'after the server answered')
    for (const wait of [300, 1500]) {
      await page.waitForTimeout(wait)
      const now = (await boxOf(a1))!
      expect(Math.abs(now.top - before.top), 'its top as at his click').toBeLessThanOrEqual(1)
      expect(Math.abs(now.height - before.height), 'its height as at his click').toBeLessThanOrEqual(1)
    }
    // Reply stays live on the greyed card: a real click opens its field.
    const replyKey = a1.getByTestId('org-request-reply-key')
    await expect(replyKey).toHaveAttribute('data-stay-live', '')
    await replyKey.click()
    await expect(replyKey).toHaveAttribute('aria-expanded', 'true')
    await replyKey.click()
    await expect(replyKey).toHaveAttribute('aria-expanded', 'false')
    await still(page, '3-acknowledged')
    await still(page, '3b-held-foot', req(57))

    // Undo: the server's record of that press taken back; A1 is drawn unread again.
    const undo = a1.getByTestId('thread-ack-stay-undo')
    await expect(undo).toBeVisible({ timeout: 15_000 })
    await undo.click()
    await expect(a1).not.toHaveAttribute('data-ack-stay-box', '')
    await expect(a1).toHaveClass(/is-unread/)
    await expect(a1.getByTestId('org-request-ack')).toBeVisible()
    await expect.poll(() => repliesOf(request, ROSES, 57), { timeout: 30_000 }).toEqual([['A1', null], ['A2', null]])
    await pause(page)

    // Reply on the older card A1: it greys "Replied", its field stays drawn, nothing below moves; the
    // server reads A1 and files his words under #57 (his message names a message of #57).
    below = await nextBelow(view, req(57))
    belowTop = (await boxOf(below))!.top
    await a1.getByTestId('org-request-reply-key').click()
    const field = a1.getByTestId('org-thread-box-follow-input')
    await field.click()
    await page.keyboard.type(REPLY_WORDS)
    // The open field is what stands now; what is below it must not move when it is sent.
    belowTop = (await boxOf(below))!.top
    await page.keyboard.press('Enter')
    await expect(a1).toHaveAttribute('data-ack-stay-box', '')
    await expect(a1.getByTestId('thread-ack-stay-label')).toHaveText('Replied')
    await expect(a1.getByTestId('org-thread-box-follow'), 'the field stays drawn').toBeVisible()
    await holdsStill(below, belowTop, 'at the Reply')
    // A1 alone is read by his Reply (threads_box_input off): A2 of #57 still waits on him.
    await expect.poll(() => repliesOf(request, ROSES, 57), { timeout: 30_000 }).toEqual([['A1', 'reply'], ['A2', null]])
    const sent = (await threadOf(request, ROSES))!.messages.find((m) => m.text === REPLY_WORDS)
    expect(sent?.re, 'his words name a message of #57').toBe('tm-e1a00001')
    await holdsStill(below, belowTop, 'after the server answered the Reply')

    // "Acknowledge 2 replies" on #61: both cards grey in place, nothing below moves, the server reads both.
    const foot = req(61).getByTestId('org-request-ack-all')
    await foot.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await pause(page)
    await expect(foot).toHaveText('Acknowledge 2 replies')
    below = await nextBelow(view, req(61))
    belowTop = (await boxOf(below))!.top
    await foot.click()
    await holdsStill(below, belowTop, 'at "Acknowledge 2 replies"')
    await expect(cardOf(61, 'A1')).toHaveAttribute('data-ack-stay-box', '')
    await expect(cardOf(61, 'A2')).toHaveAttribute('data-ack-stay-box', '')
    await expect(req(61).getByTestId('org-request-foot-held')).toContainText('2 replies acknowledged')
    await expect.poll(() => repliesOf(request, LEAF, 61), { timeout: 30_000 }).toEqual([['A1', 'ack'], ['A2', 'ack']])
    await holdsStill(below, belowTop, 'after the server answered "Acknowledge 2 replies"')

    // His choice on #58's decision: greyed in place, its options drawn with his marked, the receipt and
    // Change answer; nothing below moves; the Needs you count follows the server.
    const decision = req(58).getByTestId('org-request-decision')
    await decision.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await pause(page)
    const dBefore = (await boxOf(decision))!
    below = await nextBelow(view, req(58))
    belowTop = (await boxOf(below))!.top
    await decision.getByTestId('org-answer-option').filter({ hasText: '180 litres' }).click()
    await holdsStill(below, belowTop, 'at his choice')
    await expect(decision).toHaveAttribute('data-ack-stay-box', '')
    await expect(decision.getByTestId('thread-ack-stay-label')).toHaveText(choseWord('180 litres'))
    await expect(decision.getByTestId('org-answer-option')).toHaveCount(2)
    await expect(decision.locator('[data-testid="org-answer-option"][data-chosen="true"]')).toHaveText(/180 litres/)
    await expect(decision.locator('[data-chosen="true"]')).toHaveCount(1)
    await expect(decision.getByTestId('org-request-change')).toBeVisible()
    // Drawn as seen: the receipt and Change answer side by side, never one over the other, and his
    // choice marked apart from the other one (the greyed look takes every ring and fill off).
    const drawn = await decision.evaluate((d) => {
      const r = (el: Element | null) => el!.getBoundingClientRect()
      const a = r(d.querySelector('[data-testid=thread-ack-stay-label]')), b = r(d.querySelector('[data-testid=org-request-change]'))
      const ring = (sel: string) => getComputedStyle(d.querySelector(sel)!).boxShadow
      return { apart: a.right <= b.left || b.right <= a.left, chosen: ring('[data-testid=org-answer-option][data-chosen=true]'), other: ring('[data-testid=org-answer-option]:not([data-chosen])') }
    })
    expect(drawn.apart, 'the receipt and Change answer stand apart').toBe(true)
    expect(drawn.other, 'the other choice keeps its shape').not.toBe('none')
    expect(drawn.chosen, 'his choice is marked apart').not.toBe(drawn.other)
    await expect(group('needs').locator('h4 [data-testid="org-request-count"]'), 'the Needs you count follows the server').toHaveText('0 requests', { timeout: 30_000 })
    await holdsStill(below, belowTop, 'after the server answered his choice')
    const dNow = (await boxOf(decision))!
    expect(Math.abs(dNow.top - dBefore.top), 'the decision keeps its top').toBeLessThanOrEqual(1)
    const status58 = await req(58).getAttribute('data-status')
    expect(status58, 'the server no longer has #58 waiting on him').not.toBe('needs')
    await still(page, '4-chose')
    await still(page, '4b-chose-greyed', decision)

    // The thread page: its title opens the whole thread in order, each request with its status as the list counts it.
    await group('fyi').locator(`[data-testid="org-request-thread"][data-thread-id="${ROSES}"] [data-testid="org-request-thread-open"]`).click()
    const pageView = rail.locator('[data-testid="org-requests"][data-view="thread"]')
    await expect(pageView).toHaveAttribute('data-thread-id', ROSES)
    await expect(pageView.getByTestId('org-request').nth(0)).toHaveAttribute('data-no', '57')
    await expect(pageView.getByTestId('org-request').nth(1)).toHaveAttribute('data-no', '58')
    await expect(pageView.getByTestId('org-request-who').nth(0)).toContainText('#57')
    await expect(pageView.getByTestId('org-request-who').nth(1)).toContainText('#58')
    const page58 = pageView.locator('[data-testid="org-request"][data-no="58"]')
    await expect(page58.getByTestId('org-request-status'), 'the thread page says the status the count reads').toHaveAttribute('data-status', status58!)
    await expect(page58.getByTestId('org-request-follows')).toHaveText('Follow-up to #57')
    // The thread page's copy of the greyed decision marks his choice too, as the server filed it.
    await expect(page58.locator('[data-testid="org-request-decision"] [data-testid="org-answer-option"][data-chosen="true"]')).toHaveText(/180 litres/)
    await pause(page)
    await still(page, '5-thread-page')
    await pageView.getByTestId('org-request-back').click()
    await expect(view).toBeVisible()
    // Back gives the focus to that thread's title in the list.
    await expect.poll(() => page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null
      return a?.dataset.testid === 'org-request-thread-open' ? a.closest<HTMLElement>('[data-testid=org-request-thread]')?.dataset.threadId ?? '' : `not a title: ${a?.tagName}`
    })).toBe(ROSES)

    // The stay's end: the list as the server has it.
    expect(await endTimer(page)).toBeGreaterThan(0)
    await expect(view.locator('[data-ack-stay]')).toHaveCount(0, { timeout: 15_000 })
    // His choice settled #58 and filed no request (2026-12-09: "180 litres" was filed as #61). The one
    // request filed by this walk is his Reply on A1, the next round after #57 (docs/reference/threads.md).
    await expect(group('needs').locator('[data-testid="org-request"][data-no="58"]')).toHaveCount(0)
    const filed = await view.getByTestId('org-request').evaluateAll((els) => els
      .map((e) => ({ no: Number((e as HTMLElement).dataset.no), words: (e.querySelector('[data-testid=org-request-his-words]') as HTMLElement | null)?.innerText.trim() ?? '' }))
      .filter((x) => !(x.no <= 61)))
    expect(filed, 'his Reply alone filed a request').toEqual([{ no: 62, words: REPLY_WORDS }])
    await expect(view.getByTestId('org-request').filter({ has: page.getByTestId('org-request-his-words').getByText('180 litres', { exact: true }) })).toHaveCount(0)
    await pause(page)
    await still(page, '6-after-stay')
  } finally {
    await releaseBox(request)
  }
})

test('on, with threads_box_input on: a Reply on the fold A(1,2,3) files after #59 and reads its three replies alone, nothing below moves', async ({ page, request }) => {
  const releaseBox = await holdBoxInput(request, true)
  try {
    await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view', 'threads_box_input'])
    const rail = await openLeadThreads(page)
    const view = rail.locator('[data-testid="org-requests"][data-view="list"]')
    await expect(view).toBeVisible({ timeout: 30_000 })
    const req = (no: number) => view.locator(`[data-testid="org-request"][data-no="${no}"]`)
    const folded = req(59).locator('[data-testid="org-request-card"][data-kind="compact"]')
    await expect(folded).toHaveAttribute('data-name', 'A(1,2,3)', { timeout: 30_000 })
    const before57 = await repliesOf(request, ROSES, 57)
    await folded.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const below = await nextBelow(view, req(59))
    await folded.getByTestId('org-request-reply-key').click()
    const field = folded.getByTestId('org-thread-box-follow-input')
    await field.click()
    await page.keyboard.type(FOLD_WORDS)
    const belowTop = (await boxOf(below))!.top
    await page.keyboard.press('Enter')
    await expect(folded).toHaveAttribute('data-ack-stay-box', '')
    await expect(folded.getByTestId('thread-ack-stay-label')).toHaveText('Replied')
    await holdsStill(below, belowTop, 'at the Reply on the fold')
    await expect.poll(() => repliesOf(request, WATER, 59), { timeout: 30_000 }).toEqual([['A1', 'reply'], ['A2', 'reply'], ['A3', 'reply']])
    const sent = (await threadOf(request, WATER))!.messages.find((m) => m.text === FOLD_WORDS)
    expect(sent?.re, 'his words name the message of #59').toBe('tm-e1a00003')
    expect(await repliesOf(request, ROSES, 57), 'a Reply on #59 reads nothing of another request').toEqual(before57)
    await holdsStill(below, belowTop, 'after the server answered the Reply on the fold')
    await still(page, '7-fold-replied', req(59))
  } finally {
    await releaseBox(request)
  }
})
