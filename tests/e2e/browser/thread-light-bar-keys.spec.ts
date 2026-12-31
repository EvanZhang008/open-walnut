/**
 * The keys on the answer the bar of lighter cards brought him to (threads_light_card; thread-sweep-frame.tsx markedIn), at 1510 and
 * 390 px, invented garden data, one card with answers he has not read over a question:
 *  0. With the mark gone (after a scroll) no key of the card acts.
 *  1. "1 to decide" goes to the question, the answers out of the window over it. Enter reads nothing, says so, and the page stays;
 *     a number then picks among that question's options.
 *  2. "6 to acknowledge" goes to one answer: Enter reads that one alone and goes on to the next.
 *  3. While the mark stands the key says which one he is at, "2 of 6 to acknowledge", in the width it had.
 *  4. A message of his the server did not take: "Not sent" with Retry and Dismiss under its field, "1 not sent" on the bar, after a
 *     reload too; the key goes to it; Retry sends it, Dismiss drops it, and the key goes with them.
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { cardSel, openLead, preparePage } from './thread-leave-stay-helpers'
import { scroller, setScroll } from './thread-look-helpers'
import { firstTurnOver, removeTask, send, writeLeadThreads } from './thread-reply-card-helpers'
import { holdSweepMoment, threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.LIGHT_BAR_KEYS_OUT ?? 'test-results/thread-light-bar-keys'
const FLAGS = [...new Set([...TIME_FLAGS, 'threads_sweep', 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear', 'threads_fold_by_state', 'threads_light_card'])]
const WIDTHS = [1510, 390] as const
type Width = (typeof WIDTHS)[number]
type Name = 'hedge' | 'pond'
const NOW = Date.now(), ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const id = (kind: string, w: Width, n: number) => `${kind}-${(0xe5b00000 + w * 4096 + n).toString(16).padStart(12, '0')}`
const ID = (name: Name, w: Width) => id('th', w, name === 'hedge' ? 1 : 2)
const BEDS = [1, 2, 3, 4, 5], said = (n: number) => `Bed ${n} is dug and has its string.`, POND = 'The pond is clean.'
const QUESTION = 'Which tree goes first?', TREES = ['The old pear', 'The crooked plum']
const lead = {} as Record<Width, string>, project = (w: Width) => `Garden keys ${w} ${STAMP}`
const made: string[] = [], undo: Array<(request: APIRequestContext) => Promise<unknown>> = []
// In the file's order: what one sends or reads is on the cards of the next.
test.describe.configure({ mode: 'default' })
test.setTimeout(180_000)

/** One Request: his words, and the one answer to them. */
const request = (w: Width, n: number, req: number, min: number, asked: string, text: string, ask?: string) => ({
  id: id('tm', w, n * 100 + req), at: ago(min), text: asked, via: 'chat', readsNothing: true, req, round: String.fromCharCode(64 + req), asks: asked,
  replies: [{ id: id('rp', w, n * 100 + req), name: `A${req}`, from: ask ? 'ask' : 'answer', kind: ask ? 'ask' : 'answer', placed: true, text, at: ago(min - 1), filedAt: ago(min - 1), ...(ask ? { ask, askId: id('ak', w, n), options: TREES } : {}) }],
})
const card = (name: Name, w: Width, title: string, messages: unknown[], more: object = {}) => ({ id: ID(name, w), title, titled: true, by: 'agent', createdAt: ago(1600), updatedAt: ago(name === 'hedge' ? 20 : 30), latest: 'It is on its way', state: 'answered', messages, ...more })

test.beforeAll(async ({ request: api }) => {
  test.setTimeout(300_000)
  const port = Number(process.env.PW_TEST_PORT ?? 3457)
  if (port === 3456) throw new Error('This spec writes tasks and threads: run it on a test server, never production')
  const { walnutHome: home } = await discoverBrowserFixture(port)
  undo.push(await holdServerFlags(api, home, { ...TIME_SERVER_ON, threads_request_response: true, threads_reply_is_card: true, threads_sweep: true }), await holdSweepMoment(api, home))
  fs.mkdirSync(OUT, { recursive: true })
  for (const w of WIDTHS) {
    made.push((await send<{ task: { id: string } }>(api, 'post', '/api/tasks', { title: `Dig ${w} ${STAMP}`, project: project(w), source: 'local' })).task.id)
    lead[w] = (await send<{ task: { id: string } }>(api, 'post', '/api/v1/org/contact', { to: project(w) })).task.id
    made.push(lead[w])
    await firstTurnOver(api, home, lead[w])
    writeLeadThreads(home, lead[w], [
      card('hedge', w, 'Plant the hedge', [...BEDS.map((n) => request(w, 1, n, 140 - n, `Dig bed ${n}`, `${said(n)}\n\nThe soil under bed ${n} is dry.\n\nIt was raked twice.`)), request(w, 1, 6, 120, 'Plant the trees', 'Both trees are here.', QUESTION)],
        { state: 'needs', ask: QUESTION, askId: id('ak', w, 1), needsAt: ago(119), user_kind: 'user_own', user_kind_why: 'only he knows', options: TREES.map((label, i) => ({ id: `o${i + 1}`, label })) }),
      card('pond', w, 'Clean the pond', [request(w, 2, 1, 300, 'Clean the pond', POND)]),
    ])
    await expect.poll(async () => (await threadsOf(api, lead[w])).length, { timeout: 30_000 }).toBe(2)
  }
})
test.afterAll(async ({ request: api }) => { for (const x of made.reverse()) await removeTask(api, x); for (const f of undo) await f(api) })

const decide = (p: Page) => at(p, 'thread-sweep-decide'), ack = (p: Page) => at(p, 'thread-sweep-ack'), marked = (p: Page) => p.locator('[data-testid="org-rail"] [data-light-here]')
const the = (p: Page, name: Name, w: Width): Locator => p.locator(cardSel(ID(name, w)))
/** Which answers of the card he has acted on, as the server has it. */
const read = async (p: Page, name: Name, w: Width) => ((await threadsOf(p.request, lead[w])).find((t) => t.id === ID(name, w)) as unknown as { messages: Array<{ replies?: Array<{ text: string; acted?: unknown }> }> }).messages.flatMap((m) => m.replies ?? []).filter((r) => r.acted).map((r) => r.text.split('\n')[0])
const armed = (p: Page, name: Name, w: Width) => expect(the(p, name, w)).toHaveAttribute('data-sweep-keys', 'armed', { timeout: 15_000 })
const shot = (p: Page, name: string) => p.screenshot({ path: `${OUT}/${name}.png` })
async function open(page: Page, w: Width): Promise<void> {
  const narrow = w < 500
  await preparePage(page, narrow ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 620, theme: 'light' }, FLAGS)
  if (!narrow) await page.addInitScript(() => { try { localStorage.setItem('open-walnut-org-rail-w-vp', '75') } catch { /* storage blocked */ } })
  await openLead(page, project(w), ID('pond', w))
  if (narrow) await page.setViewportSize({ width: w, height: 700 })
  if (narrow) await page.getByTestId('org-rail-fullscreen').click()
  await framesDrawn(page, 8)
  // From the list's start: a key goes on from where he is.
  await setScroll(page, 0)
}

for (const w of WIDTHS) {
  // Scrolling away clears the mark while the card keeps the focus, so a key must not act then: one Enter would read every answer of the card.
  test(`${w}: scrolled on from the marked one, Enter and the numbers act on nothing and say so`, async ({ page }) => {
    await open(page, w)
    for (const n of [1, 2, 3]) { await ack(page).click(); await expect(marked(page)).toContainText(said(n)); await framesDrawn(page, 20) }
    await armed(page, 'hedge', w)
    await scroller(page).hover()
    await page.mouse.wheel(0, 260)
    await expect(marked(page)).toHaveCount(0)
    await expect(the(page, 'hedge', w)).toBeFocused()
    for (const press of ['Enter', '1']) {
      await page.keyboard.press(press)
      await expect(page.locator('[data-testid="org-rail"] .thread-sweep-note')).toContainText('Go to one with the keys above first')
      await framesDrawn(page, 20)
      expect(await read(page, 'hedge', w)).toEqual([])
    }
  })

  test(`${w}: on a question Enter reads nothing and the page stays; a number picks among its own options`, async ({ page }) => {
    await open(page, w)
    await decide(page).click()
    await expect(marked(page)).toContainText(TREES[1]!)
    await expect(decide(page)).toHaveAttribute('aria-label', /^1 of 1 to decide:/)
    await armed(page, 'hedge', w)
    await framesDrawn(page, 20)
    await expect(the(page, 'hedge', w).getByText(said(1)), 'an answer he has not seen, over the window').not.toBeInViewport()
    await expect(the(page, 'hedge', w).getByTestId('org-thread-light-foot'), 'the card\'s end is in the view').toBeInViewport()
    await expect(page.getByText('Enter Acknowledge')).toHaveCount(0)
    const top = await scroller(page).evaluate((e) => e.scrollTop)
    // sweep-keys: Enter on the marked question.
    await page.keyboard.press('Enter')
    await expect(page.locator('[data-testid="org-rail"] .thread-sweep-note')).toHaveText('Nothing here to acknowledge')
    expect(await page.locator('[data-testid="org-rail"] .thread-sweep-note').evaluate((el) => { const r = el.getBoundingClientRect(), top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { whole: el.scrollWidth <= el.clientWidth + 1 && r.right <= window.innerWidth, over: top && el.contains(top) ? 'all else' : top?.className ?? 'nothing' } })).toEqual({ whole: true, over: 'all else' })
    await framesDrawn(page, 30)
    await shot(page, `${w}-enter-on-question`)
    expect(await read(page, 'hedge', w)).toEqual([])
    expect(await scroller(page).evaluate((e) => e.scrollTop), 'the page is where it was').toBe(top)
    await expect(marked(page)).toContainText(TREES[1]!)
    await expect(the(page, 'hedge', w)).toBeFocused()
    // sweep-keys: the number of an option of that question.
    await page.keyboard.press('2')
    await expect(the(page, 'hedge', w).getByTestId('org-answer-option').nth(1)).toHaveAttribute('data-chosen', 'true')
    await expect.poll(() => read(page, 'hedge', w)).toEqual(['Both trees are here.'])
    await expect(marked(page), 'then to the next that waits for him').toHaveAttribute('data-each', 'read')
  })

  test(`${w}: on an answer Enter acknowledges that one alone, and goes on to the next`, async ({ page }) => {
    await open(page, w)
    await ack(page).click()
    await expect(marked(page)).toContainText(said(1))
    await armed(page, 'hedge', w)
    // sweep-keys: a number has nothing to choose on an answer.
    await page.keyboard.press('1')
    await page.keyboard.press('Enter')
    await expect.poll(async () => (await read(page, 'hedge', w)).filter((x) => x!.startsWith('Bed'))).toEqual([said(1)])
    await expect(marked(page)).toContainText(said(2))
    await expect(ack(page)).toHaveAttribute('aria-label', /^1 of 5 to acknowledge/)
    await armed(page, 'hedge', w)
    await framesDrawn(page, 10)
    await shot(page, `${w}-next`)
    await page.keyboard.press('Enter')
    await expect(marked(page)).toContainText(said(3))
    await expect.poll(async () => (await read(page, 'hedge', w)).filter((x) => x!.startsWith('Bed'))).toEqual([said(1), said(2)])
    expect(await read(page, 'pond', w)).toEqual([])
  })
}

for (const w of WIDTHS) test(`${w}: the key says which one he is at while the mark stands, on one line, and nothing beside it moves`, async ({ page }) => {
  await open(page, w)
  const line = page.locator('[data-testid="org-rail"] .thread-light-keys-line'), boxes = () => line.evaluate((el) => [...el.querySelectorAll('.thread-light-key, .thread-light-clear')].map((k) => { const r = k.getBoundingClientRect(); return [r.left, r.width, r.height].map((x) => Math.round(x * 10) / 10) }))
  const words = () => ack(page).locator('.thread-light-key-words').innerText(), was = await boxes(), total = Number((await words()).split(' ')[0])
  expect(await words()).toBe(`${total} to acknowledge`)
  for (let i = 1; i <= Math.min(3, total); i++) { await ack(page).click(); await expect.poll(words).toBe(`${i} of ${total} to acknowledge`) }
  await framesDrawn(page, 10)
  await shot(page, `${w}-turn`)
  expect(await boxes(), '0 px').toEqual(was)
  expect(await line.evaluate((el) => { const r = el.getBoundingClientRect(); return [...el.querySelectorAll('.thread-light-key, .thread-light-clear')].every((k) => { const b = k.getBoundingClientRect(); return b.left >= r.left - 0.5 && b.right <= r.right + 10.5 }) }), 'all of it fits the line').toBe(true)
  await scroller(page).hover()
  await page.mouse.wheel(0, (await scroller(page).evaluate((e) => e.scrollTop)) > 400 ? -900 : 900)
  await expect.poll(words, { message: 'the mark is gone' }).toBe(`${total} to acknowledge`)
})

/** Refuses what he sends while `on`. */
async function refusing(page: Page): Promise<{ on: boolean }> {
  const is = { on: true }
  await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
    const server = socket.connectToServer()
    socket.onMessage((message) => {
      let frame: { type?: string; method?: string; id?: string } = {}
      try { frame = JSON.parse(String(message)) } catch { /* not JSON */ }
      if (is.on && frame.type === 'req' && frame.method === 'session:send') { socket.send(JSON.stringify({ type: 'res', id: frame.id, ok: false, error: 'Connection refused.' })); return }
      server.send(message)
    })
    server.onMessage((message) => socket.send(message))
  })
  return is
}

for (const w of WIDTHS) test(`${w}: a message that was not sent has a key of its own on the bar, after a reload too, till it is sent or dropped`, async ({ page }) => {
  const refuse = await refusing(page), words = `Is it deep enough at ${w}?`, lost = at(page, 'thread-sweep-not-sent')
  await open(page, w)
  const pond = the(page, 'pond', w), field = pond.getByRole('textbox').first(), row = pond.getByTestId('light-not-sent-row')
  const write = async (text: string) => { await pond.getByRole('button', { name: 'Reply', exact: true }).first().click(); await field.fill(text); await field.press('Enter') } // sweep-keys: his field's own Enter
  await expect(lost, 'none: no key').toHaveCount(0)
  const keys = () => page.locator('[data-testid="org-rail"] .thread-light-key:not(.is-lost)').evaluateAll((all) => all.map((k) => { const r = k.getBoundingClientRect(); return [r.left, r.width] }))
  const was = await keys()
  await write(words)
  await expect(row).toContainText('Not sent')
  await expect(lost).toHaveText('1 not sent')
  await expect(field).toHaveValue(words)
  expect(await keys(), 'the two beside it stand where they stood').toEqual(was)
  await framesDrawn(page, 10)
  await shot(page, `${w}-not-sent`)
  const line = await page.locator('[data-testid="org-rail"] .thread-light-keys-line').evaluate((el) => { const r = el.getBoundingClientRect(), all = [...el.querySelectorAll('.thread-light-key, .thread-light-clear')].filter((k) => getComputedStyle(k).visibility !== 'hidden').map((k) => k.getBoundingClientRect()); return { in: all.every((b) => b.right <= r.right + 10.5), apart: all.every((a, i) => all.slice(i + 1).every((b) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5)), one: Math.max(...all.map((b) => b.top + b.height / 2)) - Math.min(...all.map((b) => b.top + b.height / 2)) < 4 } })
  expect(line, 'on one line, none on another').toEqual({ in: true, apart: true, one: true })

  await page.waitForFunction((x) => Object.values(localStorage).some((v) => v === x), words)
  await page.reload()
  await expect(lost).toHaveText('1 not sent', { timeout: 60_000 })
  await expect(row).toContainText('Not sent')
  await setScroll(page, 0)
  await lost.click()
  await expect(field).toBeInViewport({ ratio: 1 })
  await framesDrawn(page, 20)
  await shot(page, `${w}-not-sent-after-reload`)
  expect(await read(page, 'pond', w), 'going there reads nothing').toEqual([])

  await row.getByRole('button', { name: 'Retry' }).click()
  await expect(row, 'refused again').toBeVisible()
  await expect(field).toHaveValue(words)
  await row.getByRole('button', { name: 'Dismiss' }).click()
  await expect(row).toHaveCount(0)
  await expect(lost).toHaveCount(0)
  expect(await page.evaluate((x) => Object.values(localStorage).filter((v) => v.includes(x)).length, words), 'dropped').toBe(0)

  const again = `And how cold at ${w}?`
  if (!(await field.isVisible())) await pond.getByRole('button', { name: 'Reply', exact: true }).first().click()
  await field.fill(again)
  await field.press('Enter')
  await expect(lost).toHaveText('1 not sent')
  refuse.on = false
  await row.getByRole('button', { name: 'Retry' }).click()
  await expect(lost).toHaveCount(0)
  await expect(row).toHaveCount(0)
  await expect(pond).toContainText(again)
  await expect.poll(async () => (await threadsOf(page.request, lead[w])).some((t) => (t as unknown as { messages: Array<{ text: string }> }).messages.some((m) => m.text === again)), { timeout: 20_000 }).toBe(true)
})
