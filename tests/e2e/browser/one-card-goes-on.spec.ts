/**
 * How the Card view goes on after each press on a card that stays (web/src/components/org/OneCardView.tsx). Real server, real keys,
 * invented garden threads.
 *
 *  1. A whole thread with several answers he has not read: his Acknowledge on one of them brings the next one below it, never one above.
 *  2. What the foot says he did is what stands, after an Undo and the same press again; Z takes it back at every width.
 *  3. What he picked is said at the foot beside answers it read too, and as he comes back those are read.
 *  4. An option counts at his one press, though new words came on the card meanwhile: they come in sight after it, unread.
 *  5. A card with words he began opens at them.
 *
 * Stills: LOOK_SHOTS (thread-look-helpers.ts).
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { storedThreads } from '../../helpers/numbered-threads.js'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { shot } from './thread-look-helpers'
import { nodeSays, removeTask, send, startNode } from './thread-reply-card-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_card_view']
const WIDTHS = [1440, 390] as const
type Width = (typeof WIDTHS)[number]
const PARTS = 7, LINES = Array.from({ length: 9 }, (_, n) => `Row ${n + 1} was walked from the wall to the lane, and each tree on it was looked at twice.`).join('\n\n')
const leads = new Map<Width, { project: string; id: string; made: string[] }>()
const idOf = (w: Width, n: number) => `th-0c${w === 390 ? 'b' : 'a'}${n}00000000`
let release: RestoreServerFlags | undefined
test.setTimeout(240_000)

test.beforeAll(async ({ request }) => {
  test.setTimeout(400_000)
  if (PORT === 3456) throw new Error('never production')
  const { walnutHome } = await discoverBrowserFixture(PORT)
  release = await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  for (const w of WIDTHS) {
    const project = `One card goes on ${w} ${STAMP}`, made: string[] = [], k = w === 390 ? 'b' : 'a'
    made.push((await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: 'Garden', project, source: 'local' })).task.id)
    const lead = (await send<{ task: { id: string } }>(request, 'post', '/api/v1/org/contact', { to: project })).task.id
    made.push(lead)
    leads.set(w, { project, id: lead, made })
    const reply = (t: number, n: number, min: number, o: object) => ({ id: `rp-0fc0000${k}${t}${n}`, name: `A${n}`, at: ago(min), filedAt: ago(min), kind: 'answer', from: 'answer', placed: true, ...o })
    const asked = (t: number, min: number, asks: string, replies: object[]) => ({ id: `tm-0fc0000${k}${t}1`, at: ago(min), text: asks.toLowerCase(), via: 'chat', readsNothing: true, req: 1, round: 'A', asks, replies })
    const reads = (t: number, title: string, replies: object[]) => ({ id: idOf(w, t), title, titled: true, state: 'answered', createdAt: ago(600), updatedAt: ago(20), messages: [asked(t, 90, `How is ${title.toLowerCase()}?`, replies)] })
    const decides = (t: number, title: string, before = '') => {
      const ask = `What next for ${title.toLowerCase()}?`, options = ['Mend it', 'Leave it'], userKind = 'user_own', text = `${before}About it: ${ask}`
      return { ...reads(t, title, [reply(t, 1, 20, { kind: 'ask', from: 'ask', text, ask, askId: `ak-0fc0000${k}${t}`, options, userKind })]),
        state: 'needs', ask, askId: `ak-0fc0000${k}${t}`, needsAt: ago(20), reply: text, replyAt: ago(20), options: options.map((label, n) => ({ id: `o${n + 1}`, label })), userKind, userKindWhy: 'The test plays a decision only the user makes' }
    }
    fs.mkdirSync(`${walnutHome}/org/threads`, { recursive: true })
    fs.writeFileSync(`${walnutHome}/org/threads/${lead}.json`, storedThreads({ version: 1, taskId: lead, threads: [
      reads(1, 'The orchard', Array.from({ length: PARTS }, (_, n) => reply(1, n + 1, 60 - n * 5, { text: `Part ${n + 1} of the orchard.\n\n${LINES}` }))),
      reads(8, 'The copse', Array.from({ length: PARTS }, (_, n) => reply(8, n + 1, 60 - n * 5, { text: `Part ${n + 1} of the copse.\n\n${LINES}` }))),
      decides(2, 'The pump', `${LINES}\n\n`),
      // A short answer between two long ones.
      reads(6, 'The fence', [reply(6, 1, 60, { text: `Long one of the fence.\n\n${LINES}` }), reply(6, 2, 50, { text: 'Short one of the fence.' }), reply(6, 3, 40, { text: `Last one of the fence.\n\n${LINES}` })]),
      decides(7, 'The pier', `${LINES}\n\n`),
      // Its question stands far under a long answer.
      (() => { const t = decides(9, 'The quay'), m = t.messages[0]! as { replies: object[] }; return { ...t, messages: [{ ...m, replies: [reply(9, 2, 40, { text: `The quay was swept.\n\n${LINES}\n\n${LINES}` }), ...m.replies] }] } })(),
      // Two answers he has not read, then the question of the same Request.
      ...([[4, 'The pond'], [5, 'The brook']] as const).map(([n, title]) => { const t = decides(n, title), m = t.messages[0]! as { replies: object[] }; return { ...t, messages: [{ ...m, replies: [reply(n, 2, 40, { text: `${title} was drained.` }), reply(n, 3, 30, { text: 'The clay has two cracks.' }), ...m.replies] }] } }),
      { ...reads(3, 'The meadow', []), messages: Array.from({ length: PARTS }, (_, n) => ({ ...asked(3, 90 - n * 5, `How is strip ${n + 1}?`, [reply(3, n + 1, 60 - n * 5, { text: `Part ${n + 1} of the meadow.\n\n${LINES}` })]), id: `tm-0fc0000${k}3${n + 1}`, req: n + 1 })) },
      // Much he is done with, and one answer more.
      { ...reads(0, 'The grove', []), messages: Array.from({ length: 12 }, (_, n) => { const last = n === 11, min = 400 - n * 30, text = `Tree ${n + 1} of the grove is sound.`; return { ...asked(0, min, `How is tree ${n + 1}?`, [reply(0, n + 1, min - 10, { text, ...(last ? {} : { acted: { how: 'ack', at: ago(min - 15), by: 'human' } }) })]), id: `tm-0fc0000${k}0${n + 1}`, req: n + 1, ownAnswer: true, answer: { text, at: ago(min - 10) }, answerFiled: 'made-up', ...(last ? {} : { readAt: ago(min - 15) }) } }) },
    ] }))
    await startNode(request, lead)
  }
})
test.afterAll(async ({ request }) => { await release?.(request); for (const l of leads.values()) for (const id of [...l.made].reverse()) await removeTask(request, id) })

const thing = (page: Page) => at(page, 'one-card-list')
const still = (page: Page, name: string, w: Width) => shot(page, at(page, 'org-threads').first(), `${w}-${name}`)
async function open(page: Page, w: Width, first = 1): Promise<void> {
  await preparePage(page, { width: w === 390 ? 1256 : w, height: w === 390 ? 775 : 900, theme: 'light' }, FLAGS)
  await openLead(page, leads.get(w)!.project, idOf(w, first))
  if (w === 390) { await page.setViewportSize({ width: w, height: 844 }); await page.getByTestId('org-rail-fullscreen').first().click() }
  await at(page, 'org-threads-view-card').click()
  await expect(thing(page)).toBeVisible()
  await framesDrawn(page, 40)
}

const part = (page: Page, words: string) => thing(page).locator('.org-request-response').filter({ hasText: words })
const ackOf = (page: Page, words: string) => part(page, words).getByRole('button', { name: 'Acknowledge' })
/** How far under the top of the card's pane `words` begins. */
const under = (page: Page, words: string) => part(page, words).evaluate((el) => Math.round(el.getBoundingClientRect().top - el.closest('[data-testid="one-card-body"]')!.getBoundingClientRect().top))
const go = (page: Page, words: string) => expect(async () => { if (!(await thing(page).innerText()).includes(words)) { await page.keyboard.press('ArrowRight'); await framesDrawn(page, 30) } expect(await thing(page).innerText()).toContain(words) }).toPass({ timeout: 60_000 })

for (const w of WIDTHS) test.describe.serial(`${w}`, () => {
  for (const [n, name, way] of [[3, 'meadow', 'thread'], [1, 'orchard', 'thread'], [8, 'copse', 'request']] as const) test(`his Acknowledge far down brings the next one below it, and the foot says what stands (${name}, ${way})`, async ({ page }) => {
    await open(page, w, n)
    await at(page, `org-threads-card-${way}`).click()
    await go(page, `Part 1 of the ${name}.`)
    const did = at(page, 'one-card-did'), six = `Part 6 of the ${name}.`, five = `Part 5 of the ${name}.`
    for (let p = 1; p <= 5; p++) { await part(page, `Part ${p} of the ${name}.`).evaluate((el) => el.scrollIntoView()); await framesDrawn(page, 10); await ackOf(page, `Part ${p} of the ${name}.`).scrollIntoViewIfNeeded(); await framesDrawn(page, 10) }
    for (const round of [1, 2]) {
      await ackOf(page, five).click()
      await expect.poll(() => under(page, six), { message: `round ${round}: the one below is there, from its start` }).toBeLessThan(510)
      await framesDrawn(page, 40)
      expect(await under(page, six), 'and it stays there').toBeGreaterThan(0)
      await expect(did).toContainText('Acknowledged')
      if (round === 1) await still(page, `g-next-${name}-${way}`, w)
      await page.keyboard.press('z')
      await expect(ackOf(page, five), 'taken back').toHaveCount(1)
      await expect(did).not.toContainText('Acknowledged')
    }
    // Enter is for what he sees, never for one far above.
    await ackOf(page, five).click()
    await expect(ackOf(page, five)).toHaveCount(0)
    await expect(async () => { if (await ackOf(page, six).count()) await page.keyboard.press('Enter'); await framesDrawn(page, 20); expect(await ackOf(page, six).count()).toBe(0) }).toPass({ timeout: 20_000 })
    await expect(ackOf(page, `Part 1 of the ${name}.`)).toHaveCount(1)
  })

  for (const way of ['thread', 'request'] as const) test(`the foot holds one line for one press, after an Undo and the same press again, and Z acts with the focus nowhere (${way})`, async ({ page }) => {
    await open(page, w, 0)
    await at(page, `org-threads-card-${way}`).click()
    const last = 'Tree 12 of the grove is sound.', did = at(page, 'one-card-did')
    await go(page, last)
    for (const round of [1, 2, 3]) {
      await ackOf(page, last).click()
      await expect(did).toContainText('Acknowledged')
      await expect(thing(page), 'the next card is there').not.toContainText(last)
      await framesDrawn(page, 90)
      if (round === 1) await at(page, 'one-card-back').last().click()
      else { await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); await page.keyboard.press('z') }
      await expect(ackOf(page, last), `round ${round}: taken back`).toHaveCount(1)
      await framesDrawn(page, 90)
      await expect(did, `round ${round}: nothing he did stands`).not.toContainText('Acknowledged')
    }
  })

  test('the next one is the one below what he pressed, though the end of a long one still stands over it', async ({ page }) => {
    await open(page, w, 6)
    await at(page, 'org-threads-card-thread').click()
    await go(page, 'Long one of the fence.')
    await framesDrawn(page, 20)
    const body = at(page, 'one-card-body'), key = ackOf(page, 'Short one of the fence.')
    // Its key at the very foot of what he sees, the long one's end over it.
    await key.evaluate((el) => { const b = el.closest('[data-testid="one-card-body"]')!; b.scrollTop += el.getBoundingClientRect().bottom - b.getBoundingClientRect().bottom + 30 })
    await framesDrawn(page, 20)
    const was = await body.evaluate((el) => el.scrollTop)
    await key.click()
    await expect.poll(() => under(page, 'Last one of the fence.')).toBeLessThan(200)
    expect(await body.evaluate((el) => el.scrollTop), 'down, never up').toBeGreaterThan(was)
  })

  for (const [n, name, way] of [[4, 'pond', 'request'], [5, 'brook', 'thread']] as const) test(`what he picked is said at the foot, and what he had read by it is read as he comes back (${way})`, async ({ page }) => {
    await open(page, w, n)
    // The way that is on already, pressed: the arrows are the card's all the same.
    await at(page, `org-threads-card-${way}`).click()
    await at(page, `org-threads-card-${way}`).click()
    await go(page, `What next for the ${name}?`)
    await expect(at(page, `org-threads-card-${way}`)).toHaveAttribute('aria-checked', 'true')
    await thing(page).locator('.org-answer-options button').first().click()
    await expect(at(page, 'one-card-did')).toContainText('Chose Mend it')
    await expect(thing(page)).not.toContainText(`What next for the ${name}?`)
    await at(page, 'one-card-back').click()
    await expect(thing(page).locator('.org-answer-options button').first()).toHaveAttribute('data-chosen', 'true')
    await expect(thing(page).getByText('The clay has two cracks.')).toBeVisible()
    await expect(thing(page).getByRole('button', { name: /^Acknowledge/ }), 'read with his pick').toHaveCount(0)
    await still(page, `g-back-${way}`, w)
  })

  test('a card with words he began opens at them, from the next card and from the List', async ({ page }) => {
    await open(page, w, 9)
    await at(page, 'org-threads-card-request').click()
    await go(page, 'What next for the quay?')
    await expect(at(page, 'one-card-below'), 'its field is not in sight from the start').toContainText('below')
    await page.keyboard.press('0')
    await page.keyboard.type('half a sentence')
    await page.keyboard.press('Escape')
    const field = thing(page).locator('textarea:visible').last()
    const seen = (after: string) => expect.poll(() => field.evaluate((el) => { const a = el.getBoundingClientRect(), b = el.closest('[data-testid="one-card-body"]')!.getBoundingClientRect(); return [(el as HTMLTextAreaElement).value, a.bottom <= b.bottom && a.top >= b.top] }), { message: after }).toEqual(['half a sentence', true])
    await page.keyboard.press('ArrowRight')
    await expect(thing(page)).not.toContainText('What next for the quay?')
    await page.keyboard.press('ArrowLeft')
    await seen('the next card and back')
    await still(page, 'g-begun', w)
    await at(page, 'org-threads-view-list').click()
    await at(page, 'org-threads-view-card').click()
    await seen('the List and back')
    await field.fill('')
  })

  for (const [n, name, way] of [[2, 'pump', 'thread'], [7, 'pier', 'request']] as const) test(`an option he picks as new words wait under it counts at once, and those words come after it, unread (${way})`, async ({ page, request }) => {
    await open(page, w, n)
    // The scroll is over at once then: the words stand before him while his press is still on its way.
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await at(page, `org-threads-card-${way}`).click()
    await go(page, `What next for the ${name}?`)
    const belt = `The belt of the ${name} is new.`, did = at(page, 'one-card-did')
    await nodeSays(request, leads.get(w)!.id, idOf(w, n), { reply: `${belt}\n\n${LINES}` })
    await expect(at(page, 'one-card-fresh')).toContainText('1 new', { timeout: 30_000 })
    await thing(page).locator('.org-answer-options button').filter({ hasText: 'Leave it' }).click()
    await expect(thing(page).locator('.org-answer-options button[data-chosen]')).toContainText('Leave it')
    await expect(did).toContainText('Chose Leave it')
    await expect.poll(() => under(page, belt)).toBeLessThan(200)
    await expect(at(page, 'one-card-fresh')).toHaveCount(0)
    await expect(ackOf(page, belt), 'not read by his pick').toHaveCount(1)
    await still(page, `g-news-${way}`, w)
    // The last thing he does there is what the foot says, with its own way back.
    await ackOf(page, belt).click()
    await expect(did).toContainText('Acknowledged')
    await expect(at(page, 'one-card-back').last()).toHaveText('Undo')
  })
})
