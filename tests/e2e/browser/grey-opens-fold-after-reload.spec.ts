/**
 * Parts of a card that the user is done with are folded again when he comes back to the page, even those he had opened by hand
 * (since 2026-12-29): leaving the page and returning resets grey parts to hidden. What is not done with (a reply field) is there
 * as he left it (web/src/components/org/card-opens.ts).
 *
 * Made-up garden threads on a lead's Threads, in the four looks a card has: lighter Requests, Requests, boxes, and a card without
 * boxes. In each he opens every part a hand can open, and goes four ways: another page of Walnut and back, the tab hidden and shown,
 * his own reload, and the page moving itself to a newer build while hidden.
 *
 * GREY_WALK=<file>: every part and way is written there as one line too (the table of a build before a fix).
 * The way of the newer build needs the hashed production build: PW_BUILT_SPA=1.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { MIN, findsTheBuild, hidesOnDemand, markFirstPage, movesItself, serveAnotherBuild, setHidden } from './self-move-helpers'
import { holdServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { PROD, RAIL, cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { removeTask, send } from './thread-reply-card-helpers'
import { ago, cardBase, holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON } from './thread-time-helpers'

const WALK = process.env.GREY_WALK ?? ''
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PROJECT = `Grey opens ${STAMP}`
const ID = (card: string) => `th-0fd${card}`.padEnd(15, '0')
const made: string[] = [], undo: Array<(request: APIRequestContext) => Promise<unknown>> = []
let lead = ''

const NEWEST = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_organize', 'threads_request_response', 'threads_conversation_status', 'threads_ack_stays', 'threads_ack_clear', 'threads_fold_by_state', 'threads_box_input', 'threads_time_view'])].filter((x) => x !== 'threads_light_card')
// Not every experiment: with that on a card is drawn as the newest look, whatever is named here.
const BOXES = [...PROD.filter((x) => !['every_experiment', 'threads_fold_by_state'].includes(x)), 'brief_off']
const LOOKS = {
  lighter: { on: [...NEWEST, 'threads_light_card'], off: [] },
  requests: { on: NEWEST, off: ['threads_light_card'] },
  boxes: { on: BOXES, off: ['every_experiment', 'threads_fold_by_state', 'threads_request_response', 'threads_light_card'] },
  plain: { on: BOXES.filter((x) => !['threads_card_boxes', 'threads_reply_is_card'].includes(x)), off: ['every_experiment', 'threads_fold_by_state', 'threads_request_response', 'threads_light_card', 'threads_card_boxes', 'threads_reply_is_card', 'threads_keys_below', 'threads_conversation_status'] },
} as const
type Look = keyof typeof LOOKS
type Way = 'page' | 'tab' | 'reload' | 'build'

/** Message `n` of card `c`: his words with one answer, handled or not. */
const asked = (c: string, n: number, min: number, done: boolean) => {
  const text = `Job ${n} is done. ${'The tools are back in the shed, and the path is swept. '.repeat(6)}`
  return { id: `tm-0fd${c}00000${n}0`, at: ago(min), text: `Please do job ${n}.`, asks: `Job ${n} of card ${c}`, via: 'chat', readsNothing: true, req: n, round: 'A', ...(done ? { readAt: ago(min - 2) } : {}),
    replies: [{ id: `rp-0fd${c}00000${n}`, name: 'A1', at: ago(min - 1), filedAt: ago(min - 1), kind: 'answer', from: 'answer', placed: true, text, ...(done ? { acted: { how: 'ack', at: ago(min - 2) } } : {}) }], answer: { text, at: ago(min - 1) } }
}
const card = (c: string, title: string, idle: number, count: number, done: number, more: object = {}) =>
  ({ ...cardBase(STAMP, ID(c), title, 'answered', idle), messages: Array.from({ length: count }, (_, i) => asked(c, i + 1, 60 + idle - i * 3, i < done)), ...more })
/** One Request he wrote in four times: three of its answers are handled. */
const side = (c: string) => ({ ...cardBase(STAMP, ID(c), 'The shed', 'answered', 40), messages: Array.from({ length: 4 }, (_, i) => {
  const min = 90 - i * 10, done = i < 3, text = `Job ${i + 1} is done. ${'The shed is dry. '.repeat(4)}`
  return { id: `tm-0fd${c}00000${i + 1}0`, at: ago(min), text: `Look at the shed again, part ${i + 1}.`, via: 'chat', by: 'human', ownAnswer: true, req: i + 1, round: 'A', ...(i ? { sameAs: `tm-0fd${c}0000010` } : { asks: 'The shed' }), ...(done ? { readAt: ago(min - 6) } : {}),
    replies: [{ id: `rp-0fd${c}00000${i + 1}`, name: `A${i + 1}`, at: ago(min - 2), filedAt: ago(min - 2), kind: 'answer', from: 'answer', placed: true, text, ...(done ? { acted: { how: 'ack', at: ago(min - 6) } } : {}) }], answer: { text, at: ago(min - 2) } }
}) })
const THREADS = () => [
  card('a1', 'Garden jobs', 20, 5, 3), side('a2'), card('a4', 'Reply begun', 26, 3, 0), card('a5', 'Reply empty', 27, 3, 0),
  // Acknowledged on his phone, one for each look that walks it.
  card('b1', 'Phone, lighter', 21, 3, 0), card('b2', 'Phone, requests', 22, 3, 0),
  card('a6', 'All handled', 28, 3, 3), card('a7', 'Watched, new', 29, 5, 3, { watched: { at: ago(300), by: 'human' } }), card('a8', 'Watched, handled', 30, 3, 3, { watched: { at: ago(299), by: 'human' } }),
]

test.setTimeout(6 * MIN)
test.use({ actionTimeout: 20_000 })
test.beforeAll(async ({ request }) => {
  test.setTimeout(4 * MIN)
  const port = Number(process.env.PW_TEST_PORT ?? 3457)
  if (port === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome: home } = await discoverBrowserFixture(port)
  undo.push(await holdServerFlags(request, home, { ...TIME_SERVER_ON, threads_request_response: true, threads_reply_is_card: true, threads_sweep: true }), await holdSweepMoment(request, home))
  made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: `Grey ${STAMP}`, project: PROJECT, source: 'local' })).task.id)
  lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: PROJECT })).task.id
  made.push(lead)
  fs.mkdirSync(`${home}/org/threads`, { recursive: true })
  fs.writeFileSync(`${home}/org/threads/${lead}.json`, JSON.stringify({ version: 1, taskId: lead, threads: THREADS() }))
  await expect.poll(async () => (await threadsOf(request, lead)).length, { timeout: 30_000 }).toBe(THREADS().length)
})
test.afterAll(async ({ request }) => { for (const id of made) await removeTask(request, id); for (const f of undo) await f(request) })

const one = (page: Page, c: string) => page.locator(cardSel(ID(c)))
const copyOf = (page: Page, c: string) => page.locator(`${RAIL} [data-testid="org-thread"][data-copy="watching"][data-thread-id="${ID(c)}"]`)
/** Every group of the list open, so each card is on the page: a folded group is his way through the list, no part of a card. */
async function groupsOpen(page: Page): Promise<void> {
  const shut = page.locator(`${RAIL} section[data-testid="org-thread-group"][data-open="false"] [data-testid="org-thread-group-head"]`)
  for (let i = 0; i < 12 && await shut.count(); i++) { await shut.first().click(); await framesDrawn(page, 4) }
}
const expanded = async (key: Locator): Promise<boolean> => (await key.count()) > 0 && (await key.first().getAttribute('aria-expanded')) === 'true'

interface Part {
  /** The card it is on, and the words that say which part it is. */
  on: string; says: string
  /** It draws what he is done with. */
  grey: boolean
  open: (page: Page) => Promise<void>; isOpen: (page: Page) => Promise<boolean>
  /** Ways that cannot be walked with it open, and why. */
  not?: Partial<Record<Way, string>>
}
const key = (on: string, says: string, testId: string, grey: boolean): Part =>
  ({ on, says, grey, open: (page) => one(page, on).getByTestId(testId).first().click(), isOpen: (page) => expanded(one(page, on).getByTestId(testId)) })
/** The one line of handled Requests, and each of them whole under it (Expand all). */
const handledLine = (says: string, testId: string, light: boolean): Part => ({ ...key('a1', says, testId, true), open: async (page) => {
  if (light) await one(page, 'a1').getByTestId(testId).click()
  await one(page, 'a1').getByTestId('org-request-all').click()
} })
const reply = (on: string, says: string, words: string, more: Partial<Part> = {}): Part => ({
  on, says, grey: false, ...more,
  open: async (page) => { await one(page, on).getByTestId('org-thread-reply-key').click(); if (words) await page.keyboard.type(words) },
  isOpen: async (page) => (await one(page, on).locator('.light-foot-field textarea').count()) > 0 && (await one(page, on).locator('.light-foot-field textarea').inputValue()) === words,
})
const watching = (on: string, says: string, grey: boolean): Part =>
  ({ on, says, grey, open: (page) => copyOf(page, on).getByTestId('org-thread-state').first().click(), isOpen: async (page) => (await copyOf(page, on).count()) > 0 && (await copyOf(page, on).getAttribute('data-folded')) !== 'true' })
const folded: Part = { on: 'a6', says: 'card folded by its state', grey: true, open: (page) => one(page, 'a6').getByTestId('org-thread-show').click(), isOpen: async (page) => (await one(page, 'a6').count()) > 0 && (await one(page, 'a6').getByTestId('org-thread-folded').count()) === 0 }
const COPIES = [watching('a7', 'Watching row, something new', false), watching('a8', 'Watching row, all handled', true)]
const PARTS: Record<Look, readonly Part[]> = {
  lighter: [handledLine('line of handled Requests', 'org-thread-handled', true), key('a2', 'handled line in a Request', 'org-request-read', true), folded, ...COPIES,
    reply('a4', 'reply, words not sent', 'And the gate?', { not: { build: 'a page with words not sent never moves itself (hidden-page-moves-itself.spec.ts)' } }), reply('a5', 'reply, no words', '')],
  requests: [handledLine('Acknowledged line', 'org-request-read', false), key('a2', 'Acknowledged line in a Request', 'org-request-read', true), folded, ...COPIES],
  boxes: [key('a1', 'Load earlier', 'org-thread-history', true), ...COPIES],
  plain: [key('a1', 'Conversation', 'org-thread-history', true), ...COPIES],
}

/** The handled jobs of the card that stand whole on the page: what a grey part draws. */
const handledDrawn = (page: Page, p: Part): Promise<string> => (p.says.startsWith('Watching') ? copyOf(page, p.on) : one(page, p.on)).evaluateAll((all, done) =>
  [...new Set(all.flatMap((el) => [...(el as HTMLElement).innerText.matchAll(/Job (\d) is done/g)].map((m) => Number(m[1]))))].filter((n) => n <= done).sort().join(','), { a1: 3, a2: 3, a6: 3, a7: 3, a8: 3 }[p.on] ?? 0)

async function goAndComeBack(page: Page, way: Way): Promise<void> {
  if (way === 'page') {
    await page.locator('.sidebar-nav a[href="/"]').first().click()
    await expect(page.getByTestId('org-page')).toBeHidden({ timeout: 15_000 })
    await framesDrawn(page, 20)
    await page.getByTestId('sidebar-org').click()
  } else if (way === 'tab') {
    await setHidden(page, true)
    await page.clock.runFor(5_000)
    await setHidden(page, false)
  } else if (way === 'reload') await page.reload()
  else {
    // The reply he opened last has the cursor, and a page does not move itself from under one: he pressed elsewhere since.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await movesItself(page)
    await setHidden(page, false)
  }
  await expect(one(page, 'a1')).toBeVisible({ timeout: MIN })
  await expect.poll(() => page.locator(`${RAIL} .is-soon`).count(), { timeout: 30_000 }).toBe(0)
  await framesDrawn(page, 40)
}

for (const look of Object.keys(LOOKS) as Look[]) for (const way of ['page', 'tab', 'reload', 'build'] as const) {
  test(`${look}, ${way}: what he is done with comes back folded, and what he is not done with as he left it`, async ({ page }) => {
    test.skip(way === 'build' && process.env.PW_BUILT_SPA !== '1', 'Bundle drift needs the hashed production build')
    const { on, off } = LOOKS[look], lines: string[] = []
    page.on('console', (m) => { lines.push(m.text()) })
    if (way === 'tab' || way === 'build') await hidesOnDemand(page)
    await preparePage(page, { width: 1568, height: 900, theme: 'light' }, on, off)
    if (way === 'build') await serveAnotherBuild(page, { ...Object.fromEntries(on.map((f) => [f, true])), ...Object.fromEntries(off.map((f) => [f, false])) })
    await openLead(page, PROJECT, ID('a1'))
    await groupsOpen(page)
    await markFirstPage(page)
    if (way === 'build') await findsTheBuild(page, lines)

    const parts = PARTS[look].filter((p) => !p.not?.[way]), drawn = new Map<Part, string>()
    for (const p of parts) {
      expect(await p.isOpen(page), `${p.says}: shut as he comes`).toBe(false)
      await p.open(page)
      await framesDrawn(page, 6)
      expect(await p.isOpen(page), `${p.says}: he opened it`).toBe(true)
      drawn.set(p, await handledDrawn(page, p))
    }
    await goAndComeBack(page, way)
    await groupsOpen(page)

    const found: Array<[Part, boolean, string]> = []
    for (const p of parts) {
      const open = await p.isOpen(page), after = await handledDrawn(page, p)
      if (WALK) fs.appendFileSync(WALK, `${JSON.stringify({ look, way, part: p.says, grey: p.grey, handledOpen: drawn.get(p), after: open ? 'open' : 'folded', handledAfter: after })}\n`)
      found.push([p, open, after])
    }
    if (WALK) for (const p of PARTS[look].filter((x) => x.not?.[way])) fs.appendFileSync(WALK, `${JSON.stringify({ look, way, part: p.says, notWalked: p.not![way] })}\n`)
    for (const [p, open, after] of found) {
      if (p.grey) expect(after, `${p.says}: what he is done with is out of sight`).toBe('')
      if (p.grey) expect(open, p.says).toBe(false)
      // The page was never drawn anew, and something in the row is for him: he finds it as he left it.
      if (!p.grey && p.says.startsWith('Watching') && way === 'tab') expect(open, `${p.says}: as he left it`).toBe(true)
      if (!p.grey && !p.says.startsWith('Watching') && (way === 'reload' || way === 'build')) expect(open, `${p.says}: as he left it`).toBe(true)
    }
  })
}

const PHONE = { lighter: 'b1', requests: 'b2' } as const
for (const look of ['lighter', 'requests'] as const) test(`${look}: acknowledged on his phone while the tab is hidden, a message is in its line as he comes back, and what he has not read stands where it stood`, async ({ page, request }) => {
  const { on, off } = LOOKS[look]
  await hidesOnDemand(page)
  await preparePage(page, { width: 1568, height: 900, theme: 'light' }, on, off)
  await openLead(page, PROJECT, ID(PHONE[look]))
  await groupsOpen(page)
  const mine = one(page, PHONE[look]), job = (n: number) => mine.getByText(`Job ${n} is done.`).filter({ visible: true }).first()
  await job(3).evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await framesDrawn(page, 40)
  for (const n of [1, 2, 3]) await expect(job(n), 'whole before he goes').toHaveCount(1)
  // As the page names one: the answer by its number, and his message.
  const onHisPhone = async (n: number) => {
    const m = (await threadsOf(request, lead)).find((t) => t.id === ID(PHONE[look]))!.messages[n - 1] as unknown as { id: string; answer: { at: string; text: string } }
    await send(request, 'patch', `/api/v1/tasks/${lead}/threads/${ID(PHONE[look])}`, { ack_answers: [{ id: `#${n} A1`, at: m.answer.at, words: m.answer.text }, { id: m.id, at: m.answer.at }] })
  }
  const top = async () => (await job(3).boundingBox())!.y, before = await top()
  await setHidden(page, true)
  await onHisPhone(1)
  await page.clock.runFor(3_000)
  await setHidden(page, false)
  await page.clock.runFor(1_500)
  await expect(job(1), 'handled on his phone').toHaveCount(0, { timeout: 10_000 })
  for (const n of [2, 3]) await expect(job(n), 'not read yet').toHaveCount(1)
  await framesDrawn(page, 40)
  expect(Math.abs(await top() - before), 'the line he reads moved (px)').toBeLessThanOrEqual(1)
  // Later ones come while he looks: grey, and whole.
  await onHisPhone(2)
  await page.clock.runFor(3_000)
  await framesDrawn(page, 40)
  await expect(job(2), 'handled while he looks').toHaveCount(1)
})

test('he read inside what is folded now: the page that moved itself puts the list back and stays on', async ({ page }) => {
  test.skip(process.env.PW_BUILT_SPA !== '1', 'Bundle drift needs the hashed production build')
  const { on, off } = LOOKS.plain, lines: string[] = []
  page.on('console', (m) => { lines.push(m.text()) })
  await hidesOnDemand(page)
  await preparePage(page, { width: 1568, height: 700, theme: 'light' }, on, off)
  await serveAnotherBuild(page, { ...Object.fromEntries(on.map((f) => [f, true])), ...Object.fromEntries(off.map((f) => [f, false])) })
  await openLead(page, PROJECT, ID('a1'))
  await markFirstPage(page)
  await findsTheBuild(page, lines)
  const conversation = one(page, 'a1').getByTestId('org-thread-history')
  await conversation.click()
  await framesDrawn(page, 10)
  // The card's name is far above the view: what he reads is one of its handled messages.
  const above = await one(page, 'a1').evaluate((el) => {
    const box = el.closest('.org-rail-body')!
    box.scrollTop += el.getBoundingClientRect().bottom - box.getBoundingClientRect().top - 250
    return Math.round(box.getBoundingClientRect().top - el.getBoundingClientRect().top)
  })
  expect(above).toBeGreaterThan(300)
  await framesDrawn(page, 40)
  await movesItself(page)
  await setHidden(page, false)
  await expect(one(page, 'a1')).toBeAttached({ timeout: MIN })
  await page.clock.runFor(11_000)
  await expect.poll(() => lines.filter((l) => l.includes('moved to a newer build by itself')).length, { timeout: 20_000, message: 'the page judged its own move' }).toBeGreaterThan(0)
  const said = lines.filter((l) => l.includes('moved to a newer build by itself')).join(' | '), turnedOff = await page.evaluate(() => localStorage.getItem('walnut.selfMove.off'))
  if (WALK) fs.appendFileSync(WALK, `${JSON.stringify({ look: 'plain', way: 'build', part: 'read inside the Conversation', grey: true, after: (await expanded(conversation)) ? 'open' : 'folded', above, said, turnedOff })}\n`)
  expect(turnedOff, said).toBeNull()
  expect(await expanded(conversation)).toBe(false)
})
