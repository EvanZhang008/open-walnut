/**
 * The new Threads screen (experiment threads_request_view; web/src/components/org/OrgRequestView.tsx),
 * walked with real clicks on the Org page's rail of a lead, on invented garden threads whose requests
 * and replies are stored as threads_requests keeps them:
 *
 *   T12 Rose bed makeover   #57 his long request (a readable version stored), A1 update, A2 answer
 *                           #58 his follow-up, B1 a decision with two choices
 *   T13 Watering            #59 three updates unread for three hours (fold into A(1,2,3))
 *   T14 Seedling frost      #60 "OK, on it" only (no card: In progress)
 *
 * Off: the screen is the cards as before. On: requests in their groups under thread headers; one
 * thread in two groups; his words whole; an Acknowledge greys its card in place (same top and height)
 * and the server marks that reply alone; the folded A(1,2,3) opens its originals; his choice greys the
 * decision in place saying what he chose; the thread page opens from the title; at the stay's end the
 * list is drawn as the server has it. Never production.
 */
import fs from 'node:fs'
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
        readable: { title: 'Clay soil, minus 20: which roses survive', summary: 'Six roses died last year, four from root rot. The bed faces north, gets sun only after 3 pm, and water stands two days after rain. Wanted: roses that flower again, ideally scented, at most 1.5 m.', lang: 'English', at: at(89), of: wordsMark(LONG) },
        replies: [reply('A1', 60, 'update', 'Checked two nurseries: eleven roses take minus 25.'), reply('A2', 20, 'answer', a2.text)] },
      { id: 'tm-e1a00002', at: at(10), text: 'How much compost for the whole bed?', via: 'chat', readsNothing: true, req: 58, round: 'B',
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
  return { version: 1, taskId: lead, threads: [roses, water, frost] }
}

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  if (TEST_PORT === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome, fixtureRoot } = await discoverBrowserFixture(TEST_PORT)
  walnutHomeOfRun = walnutHome
  fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Prune the hedge ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  ids.lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(ids.lead)
  fs.writeFileSync(`${walnutHome}/org/threads/${ids.lead}.json`, JSON.stringify(threadsFile(ids.lead)))
  await send(request, 'post', '/api/sessions/quick-start', { cwd: `${fixtureRoot}/projects/walnut`, message: 'snapshot-clean-turn:Started.', taskId: ids.lead })
  await expect.poll(async () => (await (await request.get(`/api/tasks/${ids.lead}`)).json()).task?.session_id ?? '', { timeout: 90_000 }).not.toBe('')
})

test.beforeEach(async ({ request }) => {
  releaseServer = await holdServerFlags(request, walnutHomeOfRun, { threads_requests: true, threads_reply_is_card: true, threads_one_card: true })
})

test.afterEach(async ({ request }) => {
  await releaseServer?.(request)
  releaseServer = undefined
})

test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id)
})

type Req = { req?: number; replies?: Array<{ name: string; acted?: { how: string } }> }
async function repliesOf(request: import('@playwright/test').APIRequestContext, id: string, req: number) {
  const t = (((await (await request.get(`/api/v1/tasks/${ids.lead}/threads`)).json()) as { threads?: Array<{ id: string; messages: Req[] }> }).threads ?? []).find((x) => x.id === id)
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

test('off: the Threads view is the cards as before', async ({ page }) => {
  await preparePage(page, V, PAGE_FLAGS, ['threads_request_view'])
  const rail = await openLeadThreads(page)
  await expect(rail.locator(`[data-testid="org-thread"][data-thread-id="${ROSES}"]`).first()).toBeVisible({ timeout: 30_000 })
  await expect(rail.getByTestId('org-requests')).toHaveCount(0)
})

test('on: requests by status under their threads; an Acknowledge or a choice greys its card in place; the fold and the thread page', async ({ page, request }) => {
  await preparePage(page, V, [...PAGE_FLAGS, 'threads_request_view'])
  const rail = await openLeadThreads(page)
  const view = rail.getByTestId('org-requests')
  await expect(view).toBeVisible({ timeout: 30_000 })
  const group = (g: string) => view.locator(`[data-testid="org-request-group"][data-group="${g}"]`)
  const req = (no: number) => view.locator(`[data-testid="org-request"][data-no="${no}"]`)
  await expect(req(57)).toBeVisible({ timeout: 30_000 })
  // One thread in two groups: #58's decision in Needs you, #57 in For your information.
  await expect(group('needs').locator('[data-testid="org-request"][data-no="58"]')).toHaveCount(1)
  await expect(group('fyi').locator('[data-testid="org-request"][data-no="57"]')).toHaveCount(1)
  await expect(group('fyi').locator(`[data-testid="org-request-thread"][data-thread-id="${ROSES}"] [data-testid="org-request-elsewhere"]`)).toHaveText('1 request in another group')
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
  // His long words: the readable version first, his own words whole one click away.
  await expect(req(57).getByTestId('org-request-readable')).toContainText('Clay soil, minus 20')
  await still(page, '1-list')
  await req(57).getByTestId('org-request-words-toggle').click()
  await expect(req(57).getByTestId('org-request-his-words')).toContainText('not taller than 1.5 m')
  await pause(page)
  await req(57).getByTestId('org-request-words-toggle').click()

  // Unread for three hours: A1 to A3 of #59 fold into one card, its originals one click away.
  const folded = req(59).locator('[data-testid="org-request-card"][data-kind="compact"]')
  await expect(folded).toHaveAttribute('data-name', 'A(1,2,3)')
  await folded.getByTestId('org-request-earlier-toggle').click()
  await expect(folded.getByTestId('org-request-earlier-item')).toHaveCount(2)
  await folded.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await pause(page)
  await still(page, '2-folded', req(59))

  // Acknowledge A1 of #57: it greys in place, keeps its top and height, and the server reads A1 alone.
  const a1 = req(57).locator('[data-testid="org-request-card"][data-name="A1"]')
  await a1.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await pause(page)
  const before = (await boxOf(a1))!
  await a1.getByTestId('org-request-ack').click()
  await expect(a1).toHaveAttribute('data-ack-stay', '')
  await expect(a1.getByTestId('thread-ack-stay-label')).toHaveText('Acknowledged')
  await expect.poll(() => repliesOf(request, ROSES, 57), { timeout: 30_000 }).toEqual([['A1', 'ack'], ['A2', null]])
  for (const wait of [300, 1500]) {
    await page.waitForTimeout(wait)
    const now = (await boxOf(a1))!
    expect(Math.abs(now.top - before.top), 'its top as at his click').toBeLessThanOrEqual(1)
    expect(Math.abs(now.height - before.height), 'its height as at his click').toBeLessThanOrEqual(1)
  }
  await still(page, '3-acknowledged')

  // His choice on #58's decision: greyed in place, saying what he chose; no card leaves.
  const decision = req(58).getByTestId('org-request-decision')
  await decision.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await pause(page)
  const dBefore = (await boxOf(decision))!
  await decision.getByTestId('org-answer-option').filter({ hasText: '180 litres' }).click()
  await expect(decision).toHaveAttribute('data-ack-stay', '')
  await expect(decision.getByTestId('thread-ack-stay-label')).toHaveText(choseWord('180 litres'))
  await page.waitForTimeout(1500)
  const dNow = (await boxOf(decision))!
  expect(Math.abs(dNow.top - dBefore.top), 'the decision keeps its top').toBeLessThanOrEqual(1)
  await still(page, '4-chose')

  // The thread page: its title opens the whole thread in order, each request with its status.
  await group('fyi').locator(`[data-testid="org-request-thread"][data-thread-id="${ROSES}"] [data-testid="org-request-thread-open"]`).click()
  const pageView = rail.locator('[data-testid="org-requests"][data-view="thread"]')
  await expect(pageView).toHaveAttribute('data-thread-id', ROSES)
  // In order, #57 then #58; his choice is an act on #58, never a request of its own.
  await expect(pageView.getByTestId('org-request').nth(0)).toHaveAttribute('data-no', '57')
  await expect(pageView.getByTestId('org-request').nth(1)).toHaveAttribute('data-no', '58')
  await expect(pageView.getByTestId('org-request-status').nth(0)).toHaveText('For your information')
  console.log('thread page requests:', await pageView.getByTestId('org-request').evaluateAll((els) => els.map((e) => `${(e as HTMLElement).dataset.no}:${(e as HTMLElement).dataset.status}`)))
  await pause(page)
  await still(page, '5-thread-page')
  await pageView.getByTestId('org-request-back').click()
  await expect(rail.locator('[data-testid="org-requests"][data-view="list"]')).toBeVisible()

  // The stay's end: the list as the server has it. A1 read leaves #57 with A2 alone, still For your information.
  expect(await endTimer(page)).toBeGreaterThan(0)
  await expect(view.locator('[data-ack-stay]')).toHaveCount(0, { timeout: 15_000 })
  await expect(group('fyi').locator('[data-testid="org-request"][data-no="57"] [data-testid="org-request-card"]')).toHaveCount(1)
  await expect(group('fyi').locator('[data-testid="org-request"][data-no="57"] [data-testid="org-request-card"]')).toHaveAttribute('data-name', 'A2')
  // His choice settled #58 and filed no request (2026-12-09: "180 litres" was filed as #61).
  await expect(group('needs').locator('[data-testid="org-request"][data-no="58"]')).toHaveCount(0)
  expect(await view.getByTestId('org-request').evaluateAll((els) => els.map((e) => Number((e as HTMLElement).dataset.no)).filter((no) => no > 60))).toEqual([])
  await pause(page)
  await still(page, '6-after-stay')
})
