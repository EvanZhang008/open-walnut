/**
 * A card in the chat says of its reply what the server says of it, before and after a reload, wide and on a phone:
 *  - news said while the work goes on (a wip line with no needs="nothing") waits for him there as on the Threads page: whole,
 *    with its Acknowledge, which reads that very answer and only greys the card where it stands;
 *  - a question stands beside the one the session asked after it with other choices: both wait for his answer, and the older never says
 *    that he acknowledged it;
 *  - with several waiting, each stands open with its choices on the card of the turn that asked it, and keeps his own pick there.
 * A real mock session writes every reply; the rules: tests/web/chat-card-by-id.test.ts. Invented garden data.
 */
import { expect, test, type Locator } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { asksHim, choseOn, wholeAgain } from './card-look-run'
import { chatsOf, part } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const made: string[] = []
const chatOf = chatsOf(STAMP, made)
let release: RestoreServerFlags | null = null

test.beforeAll(async ({ request }) => {
  test.setTimeout(300_000)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  release = await holdServerFlags(request, walnutHome, { ...LIVE_THREADS_FLAGS })
})
test.afterAll(async ({ request }) => {
  for (const id of made) await removeTask(request, id).catch(() => {})
  if (release) await release(request)
})

const FIRST = 'The shed has its new door.'
const WIP = 'Half of the roof boards are on.'
const ASKED = 'Which paint should the shed door get?'
const AGAIN = 'Slate blue can be washed, moss green cannot: does the door get slate blue?'
const ASK = (q: string, options: string, of = '') => ['<walnut-card open="{it}"/>', q, `<walnut-card thread="{it}"${of} state="needs" ask="${q}" options="${options}" kind="user_own" why="The shed is his own" latest="The paint for the door"/>`]

const BENCH = [
  { q: 'Which wood should the bench seat be?', options: ['Pine', 'Oak'] },
  { q: 'What happens to the old stump beside it?', options: ['Dig it out', 'Leave it'] },
  { q: 'When does the bench go out?', options: ['In March', 'In May'] },
] as const
const HALF = 'Larch, from the old', PLAIN = 'The screws for the bench came today.'

for (const [width, height] of [[1568, 1000], [390, 844]] as const) {
  test(`${width}: news of work going on waits for him, and his Acknowledge greys that card where it stands`, async ({ page }, info) => {
    test.setTimeout(300_000)
    page.setDefaultTimeout(20_000)
    const c = await chatOf(page, `Shed roof ${width}`, [FIRST])
    await c.tell(['<walnut-card open="{it}"/>', WIP, '<walnut-card thread="{it}" state="wip" latest="Half of the boards are on"/>'], 1)
    await expect.poll(c.unread, { timeout: 90_000, message: 'the server: his to read' }).toContain(WIP)
    await page.setViewportSize({ width, height })
    const card = c.card(WIP), ack = card.getByTestId('chat-thread-card-ack')
    for (const when of ['before', 'after a reload']) {
      if (when !== 'before') await page.reload()
      await expect(ack, when).toBeVisible({ timeout: 60_000 })
      await asksHim(card, true)
      await expect(card, when).not.toContainText('No action needed')
      await card.scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath(`${width}-wip-${when.replace(/\W/g, '-')}.png`) })
    }
    const tall = (await card.boundingBox())!.height
    await ack.click()
    await expect(card).toContainText('Acknowledged')
    expect((await card.boundingBox())!.height, 'his press only greys it').toBeCloseTo(tall, 0)
    await expect.poll(c.unread).not.toContain(WIP)
    expect(await c.unread(), 'and reads no other answer').toContain(FIRST)
    await page.reload()
    await wholeAgain(card)
    await expect(card).toContainText('Acknowledged', { timeout: 60_000 })
    // The card above it, which he did nothing on, waits for him still, here and there.
    expect(await c.unread(), JSON.stringify((await c.thread()).messages, null, 1)).toContain(FIRST)
    await asksHim(c.card(FIRST), true)
    await expect(c.card(FIRST)).not.toContainText('Acknowledged')
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath(`${width}-wip-acknowledged-after-a-reload.png`) })
  })

  test(`${width}: a question with another one asked after it still waits for him, and never says that he acknowledged it`, async ({ page }, info) => {
    test.setTimeout(300_000)
    page.setDefaultTimeout(20_000)
    const c = await chatOf(page, `Shed door ${width}`, [FIRST])
    const kept = async (q: string) => (await c.thread()).messages.flatMap((m) => m.replies ?? []).find((r) => r.text.includes(q))
    await c.tell(ASK(ASKED, 'Slate blue; Moss green'), 1)
    await expect.poll(() => kept(ASKED), { timeout: 90_000, message: ASKED }).toBeTruthy()
    // Of the same Request with other choices: an open question leaves only by his answer, its agent's word or one that replaces it.
    const req = (await c.thread()).messages.find((m) => m.replies?.some((r) => r.text.includes(ASKED))) as unknown as { req: number }
    await c.tell(ASK(AGAIN, 'Slate blue; Wait for a sample', ` request="#${req.req}"`), 2)
    await expect.poll(() => kept(AGAIN), { timeout: 90_000, message: AGAIN }).toBeTruthy()
    await page.setViewportSize({ width, height })
    const older = c.card(ASKED), newer = c.card(AGAIN)
    await expect.poll(async () => (await c.thread()).status5.messages[(await kept(ASKED))!.id], { message: 'the server: it waits' }).toBe('decide')
    for (const when of ['before', 'after a reload']) {
      if (when !== 'before') await page.reload()
      await expect(newer.getByRole('button', { name: /Slate blue/ }).first(), when).toBeVisible({ timeout: 60_000 })
      // By his own wheel: a chat opened anew keeps itself at its end, and an older question that is over may be a line of its turn's fold.
      const chat = page.locator('.main-page-session-column .session-history')
      await expect(async () => {
        const line = chat.getByTestId('folded-words').filter({ hasText: ASKED }).locator('> .tool-run-toggle[aria-expanded="false"]')
        if (!await older.count() && await line.count()) await line.first().click({ timeout: 2_000 })
        await chat.hover()
        await page.mouse.wheel(0, (await older.count()) ? (await older.boundingBox())!.y - 160 : -400)
        await expect(older).toBeInViewport({ ratio: 0.95, timeout: 1_000 })
      }, when).toPass({ timeout: 30_000 })
      await expect(older, when).not.toContainText(/newer question|Asked again|Acknowledged/)
      await expect(older.getByRole('button', { name: /Moss green/ }), when).toBeEnabled()
      await page.screenshot({ path: info.outputPath(`${width}-asked-again-${when.replace(/\W/g, '-')}.png`) })
    }
  })

  // 2027-01-01: the one asked first was drawn as handled, and the card before the newest asked it with his pick on another under it.
  test(`${width}: each of three questions waits on the card that asked it, and keeps his own pick there`, async ({ page }, info) => {
    test.setTimeout(420_000)
    page.setDefaultTimeout(20_000)
    const c = await chatOf(page, `Bench parts ${width}`, [FIRST])
    for (const [i, { q, options }] of BENCH.entries()) {
      await c.tell(ASK(q, options.join('; ')), i + 1)
      await expect.poll(async () => (await c.thread()).messages.some((m) => m.replies?.some((r) => r.text.includes(q))), { timeout: 90_000, message: q }).toBe(true)
    }
    await page.setViewportSize({ width, height })
    const chat = page.locator('.main-page-session-column .session-history')
    const option = (at: Locator, label: string) => at.getByRole('button', { name: label }).filter({ visible: true })
    /** What each question's card shows: `picks` in their order, null for one that waits. */
    const stand = async (when: string, picks: readonly (string | null)[]) => {
      for (const [i, { q, options }] of BENCH.entries()) {
        const card = c.card(q), pick = picks[i]!
        if (pick && when.includes('reload')) await wholeAgain(card)
        for (const label of options) await expect(option(card, label), `${when}: ${label} on the card that asked it`).toHaveCount(1)
        for (const { options: others } of BENCH.filter((x) => x.q !== q)) for (const label of others) await expect(card, `${when}: ${label} is none of "${q}"`).not.toContainText(label)
        if (pick) await choseOn(card, pick)
        else {
          for (const label of options) await expect(option(card, label), `${when}: he can pick ${label}`).toBeEnabled()
          await asksHim(card, true)
          await expect(card, `${when}: no pick on "${q}"`).not.toContainText(/Chose|Earlier|Acknowledged|Replied/)
          await expect(card.locator('[data-chosen="true"]'), `${when}: no pick on "${q}"`).toHaveCount(0)
        }
      }
      for (const label of BENCH.flatMap((b) => b.options)) await expect(option(chat, label), `${when}: ${label} once in the chat`).toHaveCount(1)
      await page.screenshot({ path: info.outputPath(`${width}-three-${when.replace(/\W/g, '-')}.png`) })
    }
    await stand('asked', [null, null, null])
    // A reply of the thread that asks nothing comes under them: no question goes on to its card.
    await c.comes(part(PLAIN, 'The screws are in'))
    await expect(c.card(PLAIN)).toBeVisible({ timeout: 90_000 })
    await expect.poll(async () => (await c.unread()).includes(PLAIN), { timeout: 60_000 }).toBe(true)
    await stand('a plain reply under them', [null, null, null])
    await page.reload()
    await expect(c.card(BENCH[2]!.q)).toBeVisible({ timeout: 60_000 })
    await stand('after a reload', [null, null, null])
    // Half an answer to the first stays in its field through his picks on the others.
    const field = c.card(BENCH[0]!.q).locator('textarea:visible').first()
    await field.fill(HALF)
    await option(c.card(BENCH[2]!.q), 'In May').click()
    await stand('the last one answered', [null, null, 'In May'])
    await option(c.card(BENCH[1]!.q), 'Leave it').click()
    await stand('the second one too', [null, 'Leave it', 'In May'])
    await expect(field, 'his half-written answer to the first').toHaveValue(HALF)
    await page.reload()
    await expect(c.card(BENCH[0]!.q)).toBeVisible({ timeout: 60_000 })
    await stand('after the second reload', [null, 'Leave it', 'In May'])
    // An answer in his own words stands on the card of its question too, and on no other.
    await expect(field, 'his half-written answer, after a reload').toHaveValue(HALF)
    await field.press('End')
    await field.pressSequentially(' fence')
    await field.press('Enter')
    for (const when of ['sent', 'after the third reload']) {
      if (when !== 'sent') { await page.reload(); await expect(c.card(BENCH[2]!.q).or(chat.getByTestId('chat-thread-card-fold-key').last()).first()).toBeVisible({ timeout: 60_000 }) }
      for (const [i, { q }] of BENCH.entries()) {
        const card = c.card(q)
        if (when !== 'sent') await wholeAgain(card)
        await expect(card.getByText(`${HALF} fence`).filter({ visible: true }), `${when}: his answer, and "${q}"`).toHaveCount(i ? 0 : 1)
      }
      await page.screenshot({ path: info.outputPath(`${width}-three-${when.replace(/\W/g, '-')}.png`) })
    }
  })
}
