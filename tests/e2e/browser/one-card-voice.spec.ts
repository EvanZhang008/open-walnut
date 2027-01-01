/**
 * The Card view worked by voice (web/src/components/org/card-voice.ts), and what it does with an answer he is through with. Real
 * server, real keys, invented garden threads; the mic is a tone made in the page and never heard, the engine a stub.
 *
 *  1. V opens the mic of the card's field; its cap stands on it. With nothing said a number picks and Enter acknowledges, and the
 *     next card comes with its mic open.
 *  2. Once he spoke, Enter sends that, on its own thread. V with nothing said ends it, and the next card has no open mic.
 *  3. A card that stays after his press listens on. Where his words could not be made out, no key takes the card away before he was told.
 *  4. Words he spoke to a question whose answer goes out wait with an Undo, which brings them back into the field. New words go behind those
 *     that stand in a field, and after V Enter sends them.
 *  5. An answer he is through with is one line after its minute, as in the List, though its card is all he looks at; the one he has not read stays, whole.
 *  6. He leaves for another view in the middle of a sentence: all he said is in that thread's field there, and back on the card.
 *
 * Stills: LOOK_SHOTS (thread-look-helpers.ts).
 */
import fs from 'node:fs'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { useSyntheticMic } from './fake-mic'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { DRAFTED, FULL, stubEngine } from './send-waits-helpers'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { shot } from './thread-look-helpers'
import { removeTask, send, startNode } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view']
const WIDTHS = [1440, 390] as const
type Width = (typeof WIDTHS)[number]
const BEGUN = 'not before noon', MILL = 'The mill', HOUSE = 'The greenhouse', ROW = '| Pane | State |\n|---|---|\n| North | whole |\n| South | cracked |'
const leads = new Map<Width, { project: string; id: string; made: string[] }>()
const idOf = (w: Width, n: number) => `th-0e${w === 390 ? 'b' : 'a'}${n}00000000`
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  for (const w of WIDTHS) {
    const project = `One card voice ${w} ${STAMP}`, made: string[] = [], k = w === 390 ? 'b' : 'a'
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    leads.set(w, { project, id: lead, made })
    const reply = (t: number, n: number, min: number, o: object) => ({ id: `rp-0fe0000${k}${t}${n}`, name: `A${n}`, at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', placed: true, ...o })
    const asked = (t: number, min: number, asks: string, replies: object[]) => ({ id: `tm-0fe0000${k}${t}1`, at: ago(min), text: asks.toLowerCase(), via: 'chat', readsNothing: true, req: 1, round: 'A', asks, replies })
    const reads = (t: number, title: string, replies: object[]) => ({ id: idOf(w, t), title, titled: true, state: 'answered', createdAt: ago(600), updatedAt: ago(20), messages: [asked(t, 90, `How is ${title.toLowerCase()}?`, replies)] })
    const decides = (t: number, title: string, userKind = 'user_own') => {
      const ask = `What next for ${title.toLowerCase()}?`, options = ['Mend it', 'Leave it']
      return { ...reads(t, title, [reply(t, 1, 20, { kind: 'ask', from: 'ask', text: `About it: ${ask}`, ask, askId: `ak-0fe0000${k}${t}`, options, userKind })]),
        state: 'needs', ask, askId: `ak-0fe0000${k}${t}`, needsAt: ago(20), reply: `About it: ${ask}`, replyAt: ago(20), options: options.map((label, n) => ({ id: `o${n + 1}`, label })), userKind, userKindWhy: 'The test plays a decision only the user makes' }
    }
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: [
      decides(1, 'The gate'), decides(2, 'The pump'), decides(3, 'The shed'), decides(4, 'The hose'), decides(5, 'The path'), decides(9, MILL, 'outward'), decides(10, 'The weir', 'outward'),
      reads(6, 'The hedge', [reply(6, 1, 30, { text: 'The hedge is cut.' })]),
      reads(7, HOUSE, [reply(7, 1, 40, { text: 'The glass came this morning.' }), reply(7, 2, 30, { text: `Two panes are to be set.\n\n${ROW}\n\nThe frame is dry.` })]),
      reads(8, 'The arbor', [reply(8, 1, 38, { text: 'The posts are in.' }), reply(8, 2, 28, { text: 'The roses are tied.' })]),
      reads(0, 'The lane', [reply(0, 1, 26, { text: 'The lane was raked.' })]),
    ] }))
    await startNode(request, lead)
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const l of leads.values()) for (const id of [...l.made].reverse()) await removeTask(request, id) })

const thing = (page: Page) => at(page, 'one-card-list')
const still = (page: Page, name: string, w: Width) => shot(page, at(page, 'org-threads').first(), `${w}-${name}`)
const said = async (request: APIRequestContext, w: Width) => JSON.stringify(((await (await request.get(`/api/v1/tasks/${leads.get(w)!.id}/threads`)).json()) as { threads: Array<{ title: string; messages: Array<{ text: string }> }> }).threads.map((t) => [t.title, ...t.messages.slice(1).map((m) => m.text)]))
async function open(page: Page, w: Width, first = 1): Promise<void> {
  await preparePage(page, { width: w === 390 ? 1256 : w, height: w === 390 ? 775 : 900, theme: 'light' }, FLAGS)
  await openLead(page, leads.get(w)!.project, idOf(w, first))
  if (w === 390) { await page.setViewportSize({ width: w, height: 844 }); await page.getByTestId('org-rail-fullscreen').first().click() }
  await at(page, 'org-threads-view-card').click()
  await expect(thing(page)).toBeVisible()
  await framesDrawn(page, 40)
}

for (const w of WIDTHS) test.describe.serial(`${w}`, () => {
  test('V opens the mic, the next card comes with it, keys go on as they did till he speaks, and V ends it', async ({ page, request }) => {
    await useSyntheticMic(page, { gain: 0.002 })
    const engine = await stubEngine(page)
    // A room where nobody speaks: the engine hears no words in it.
    let quiet = true
    await page.route('**/api/stt/draft', (route) => (quiet ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: '', durationMs: 40 }) }) : route.fallback()))
    await open(page, w)
    const mic = thing(page).locator('.mic-recording'), foot = at(page, 'one-card-did')
    const on = async () => { const was = await thing(page).getAttribute('data-thing'); return was! }
    await expect(thing(page).locator('[data-cap="v"]')).toHaveCount(1)
    await still(page, 'v-cap', w)
    await page.keyboard.press('v')
    await expect(mic).toBeVisible()
    await expect(at(page, 'one-card-body'), 'the keys are the card\u2019s').toBeFocused()
    await still(page, 'v-on', w)

    // Nothing said: a number picks, alone, and the next one listens.
    let was = await on()
    await page.keyboard.press('1')
    await expect(thing(page)).not.toHaveAttribute('data-thing', was)
    await expect(foot).toContainText('Chose Mend it')
    await expect(mic, 'the next one comes with its mic open').toBeVisible()
    await expect.poll(() => said(request, w)).toContain('Mend it')
    expect(await said(request, w)).not.toContain('Voice')

    // He speaks: Enter sends it.
    await framesDrawn(page, 40)
    quiet = false
    await page.evaluate(() => (window as unknown as { __micGain: (g: number) => void }).__micGain(0.3))
    await expect.poll(() => thing(page).locator('textarea:visible').last().inputValue(), { timeout: 30_000 }).not.toBe('')
    await expect(thing(page).locator('.wn-input-send[data-cap="enter"]')).toBeVisible()
    await still(page, 'v-said', w)
    was = await on()
    engine.final = true
    await page.keyboard.press('Enter')
    await expect(thing(page)).not.toHaveAttribute('data-thing', was)
    quiet = true
    await expect(mic, 'and the next one listens').toBeVisible()
    await expect.poll(() => said(request, w), { timeout: 30_000 }).toContain(FULL)

    // A cough is no words: his pick goes alone, and the next one listens.
    await framesDrawn(page, 40)
    await page.evaluate(() => (window as unknown as { __micGain: (g: number) => void }).__micGain(0.3))
    await framesDrawn(page, 30)
    await page.evaluate(() => (window as unknown as { __micGain: (g: number) => void }).__micGain(0.002))
    engine.final = false
    await page.route('**/api/stt/transcribe**', (route) => (quiet ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: '', durationMs: 40 }) }) : route.fallback()))
    was = await on()
    await page.keyboard.press('2')
    await expect(thing(page)).not.toHaveAttribute('data-thing', was, { timeout: 15_000 })
    await expect.poll(() => said(request, w)).toContain('Leave it')
    await expect(at(page, 'one-card-did')).not.toContainText('Voice not sent')
    await expect(mic).toBeVisible()

    // Till he ends one he said nothing in.
    await framesDrawn(page, 40)
    await page.keyboard.press('v')
    await expect(mic).toHaveCount(0)
    was = await on()
    await page.keyboard.press('1')
    await expect(thing(page)).not.toHaveAttribute('data-thing', was)
    await framesDrawn(page, 60)
    await expect(mic, 'off stays off').toHaveCount(0)
  })

  test('a card that stays listens on, and where his words could not be made out it stays for them', async ({ page }) => {
    await useSyntheticMic(page, { gain: 0.002 })
    const engine = await stubEngine(page)
    let quiet = true
    await page.route('**/api/stt/draft', (route) => (quiet ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ text: '', durationMs: 40 }) }) : route.fallback()))
    await open(page, w, 5)
    const mic = thing(page).locator('.mic-recording'), posts = thing(page).getByText('The posts are in.')
    await expect(async () => { if (!(await posts.count())) await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30); await expect(posts).toBeVisible({ timeout: 1_000 }) }).toPass({ timeout: 60_000 })
    await page.keyboard.press('v')
    await expect(mic).toBeVisible()
    await framesDrawn(page, 40)
    await page.keyboard.press('Enter')
    await expect(at(page, 'one-card-did')).toContainText('Acknowledged')
    await framesDrawn(page, 90)
    await expect(mic, 'the same card, its next answer').toBeVisible()
    await still(page, 'v-stays', w)

    quiet = false
    await page.evaluate(() => (window as unknown as { __micGain: (g: number) => void }).__micGain(0.3))
    await expect.poll(() => thing(page).locator('textarea:visible').last().inputValue(), { timeout: 30_000 }).not.toBe('')
    engine.fail = true
    const was = (await thing(page).getAttribute('data-thing'))!
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('.mic-error-retry')).toBeVisible({ timeout: 30_000 })
    await framesDrawn(page, 60)
    await expect(thing(page)).toHaveAttribute('data-thing', was)
    await still(page, 'v-failed', w)
    const covered = () => page.evaluate(() => { const b = document.querySelector('.mic-error-retry')!.closest('.mic-popover')!.getBoundingClientRect(); return [...document.querySelectorAll('[data-testid="one-card-list"] button')].filter((x) => x.getClientRects().length > 0).filter((x) => { const r = x.getBoundingClientRect(); return r.left < b.right - 1 && r.right > b.left + 1 && r.top < b.bottom - 1 && r.bottom > b.top + 1 }).map((x) => x.textContent || x.getAttribute('aria-label')) })
    expect(await covered(), 'what it says lies on no key of the card').toEqual([])
    // No room under the card: it stands over the keys on the field.
    await page.locator('.mic-error-dismiss').click()
    const size = page.viewportSize()!, end = await thing(page).evaluate((el) => { const body = el.parentElement!; return body.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom })
    await page.setViewportSize({ width: size.width, height: Math.round(size.height - Math.max(0, end) - 20) })
    await framesDrawn(page, 30)
    const box = thing(page).locator('textarea:visible').last(), stood = await box.inputValue()
    await page.keyboard.press('v')
    await expect(mic).toBeVisible()
    await expect.poll(() => box.inputValue(), { timeout: 30_000, message: 'he speaks' }).not.toBe(stood)
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('.mic-error-retry')).toBeVisible({ timeout: 30_000 })
    await framesDrawn(page, 30)
    await still(page, 'v-failed-low', w)
    expect(await covered(), 'nor where the card fills the pane').toEqual([])
    await page.setViewportSize(size)
    // What he was shown of them stays in the field, and his next press goes on.
    await expect(thing(page).locator('textarea:visible').last()).not.toHaveValue('')
    await expect(async () => { await page.keyboard.press('ArrowRight'); await expect(thing(page)).not.toHaveAttribute('data-thing', was, { timeout: 1_000 }) }).toPass({ timeout: 20_000 })
    await expect(thing(page)).not.toHaveAttribute('data-thing', was)
  })

  test('words to a question whose answer goes out come back with Undo, new ones go behind them, and after V Enter sends', async ({ page, request }) => {
    await useSyntheticMic(page, { gain: 0.3 })
    const engine = await stubEngine(page)
    await open(page, w, 9)
    const field = thing(page).locator('textarea:visible').last(), goes = at(page, 'one-card-goes'), mill = thing(page).getByText(MILL, { exact: true }).first()
    const show = () => expect(async () => { if (!(await mill.count())) await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30); await expect(mill).toBeVisible({ timeout: 1_000 }) }).toPass({ timeout: 60_000 })
    await show()
    await page.keyboard.press('v')
    await expect.poll(() => field.inputValue(), { timeout: 30_000 }).not.toBe('')
    // The engine still hears it as he takes it back.
    engine.held = true
    await page.keyboard.press('Enter')
    await expect(goes).toBeVisible()
    await page.keyboard.press('z')
    await expect(mill).toBeVisible()
    await framesDrawn(page, 30)
    engine.release()
    await expect(field, 'nothing he said is lost').toHaveValue(FULL, { timeout: 15_000 })
    await still(page, 'v-undone', w)
    await expect(thing(page).locator('.wn-input-send[data-cap="enter"]'), 'Enter never sends what he took back').toHaveCount(0)
    await page.keyboard.press('Enter')
    await framesDrawn(page, 30)
    await expect(goes).toHaveCount(0)
    await expect(field).toHaveValue(FULL)
    expect(await said(request, w), 'nothing of it went').toContain(JSON.stringify([MILL]))

    // Away and back, and he goes on: behind what stands there.
    await field.fill(BEGUN)
    await page.keyboard.press('Escape')
    await page.keyboard.press('ArrowRight')
    await expect(mill).toHaveCount(0)
    await page.keyboard.press('ArrowLeft')
    await expect(mill).toBeVisible()
    await expect(field).toHaveValue(BEGUN)
    if (!(await thing(page).locator('.mic-recording').count())) await page.keyboard.press('v')
    await expect.poll(() => field.inputValue(), { timeout: 30_000 }).toBe(`${BEGUN} ${FULL}`)
    await page.keyboard.press('v')
    await expect(thing(page).locator('.wn-input-send[data-cap="enter"]')).toBeVisible()
    await still(page, 'v-ended', w)
    await page.keyboard.press('Enter')
    await expect(goes).toBeVisible()
    await expect.poll(() => said(request, w), { timeout: 30_000 }).toContain(JSON.stringify([MILL, `${BEGUN} ${FULL}`]))
  })

  test('not heard, tried again and taken back: his words are in the field, and the foot says one thing', async ({ page }) => {
    await useSyntheticMic(page, { gain: 0.3 })
    const engine = await stubEngine(page)
    await open(page, w, 10)
    const weir = thing(page).getByText('The weir', { exact: true }).first(), field = thing(page).locator('textarea:visible').last(), foot = at(page, 'one-card-did'), again = at(page, 'one-card-did-retry')
    await expect(async () => { if (!(await weir.count())) await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30); await expect(weir).toBeVisible({ timeout: 1_000 }) }).toPass({ timeout: 60_000 })
    await page.keyboard.press('v')
    await expect.poll(() => field.inputValue(), { timeout: 30_000 }).not.toBe('')
    engine.fail = true
    await page.keyboard.press('Enter')
    await expect(again).toBeVisible({ timeout: 90_000 })
    await expect(foot).toContainText('Voice not sent')
    await still(page, 'v-not-heard', w)
    engine.fail = false
    await again.click()
    await expect(at(page, 'one-card-goes')).toBeVisible()
    await expect(foot).not.toContainText('Voice not sent')
    await expect(again).toHaveCount(0)
    await still(page, 'v-again', w)
    await page.keyboard.press('z')
    await expect(weir).toBeVisible()
    await expect(field, 'where he looks').toHaveValue(FULL, { timeout: 15_000 })
    await expect(page.getByText(/^Not sent: /)).toHaveCount(0)
    await still(page, 'v-again-undone', w)
  })

  test('an answer he acknowledged is one line after its minute, and the one he has not read stays', async ({ page }) => {
    await open(page, w, 5)
    const answer = thing(page).getByText('Two panes are to be set.')
    await expect(async () => { if (!(await thing(page).getByText('The glass came this morning.').count())) await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30); await expect(thing(page).getByText('The glass came this morning.')).toBeVisible({ timeout: 1_000 }) }).toPass({ timeout: 60_000 })
    await still(page, 'r-before', w)
    await thing(page).locator('.org-request-response').filter({ hasText: 'Two panes are to be set.' }).getByRole('button', { name: 'Acknowledge' }).click()
    await expect(at(page, 'one-card-did')).toContainText('Acknowledged')
    await framesDrawn(page, 60)
    await still(page, 'r-grey', w)
    await expect(answer, 'handled: one line after its minute').toHaveCount(0, { timeout: 90_000 })
    await still(page, 'r-after', w)
    await expect(thing(page).getByText('The glass came this morning.')).toBeVisible()
    // His press on the line shows it again.
    await thing(page).getByText('Acknowledged').first().click()
    await expect(answer).toBeVisible()
  })

  test('he leaves for the List as he speaks, and all he said is in his field there and back on the card', async ({ page }) => {
    await useSyntheticMic(page, { gain: 0.3 })
    const engine = await stubEngine(page)
    await open(page, w, 0)
    const field = (within: Locator) => within.locator('textarea:visible').last(), body = at(page, 'one-card-body')
    await expect(async () => { if (!(await thing(page).getByText('The lane was raked.').count())) await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30); await expect(thing(page).getByText('The lane was raked.')).toBeVisible({ timeout: 500 }) }).toPass({ timeout: 60_000 })
    await body.focus()
    await page.keyboard.press('v')
    await expect(field(thing(page))).toHaveValue(DRAFTED, { timeout: 30_000 })
    engine.held = true
    await at(page, 'org-threads-view-list').click()
    await expect(thing(page)).toHaveCount(0)
    const card = page.locator(`[data-testid="org-thread"][data-thread-id="${idOf(w, 0)}"]`).filter({ visible: true }).first()
    await expect(field(card), 'the start of it is there at once').toHaveValue(DRAFTED)
    await expect.poll(() => engine.parked.length, { timeout: 30_000 }).toBeGreaterThan(0)
    engine.release()
    await expect(field(card)).toHaveValue(FULL)
    await still(page, 'left-list', w)
    await at(page, 'org-threads-view-card').click()
    await expect(field(thing(page))).toHaveValue(FULL)
  })
})
