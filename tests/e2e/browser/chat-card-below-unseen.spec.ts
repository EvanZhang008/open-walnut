/**
 * What he does on a card in the chat is of that card alone (had-on-screen.ts, chat-thread-card-model.ts pressKey), at 1568 and 390 px,
 * on today's card and the lighter one. He reads a long answer to its end; another answer of the same thread comes under it, never on
 * his screen; both rows carry one time, as rows without a time of their own do. He acts on the long one:
 *  - his Acknowledge, and his Reply with Enter, grey that card. The one below keeps its key and asks for him, the message box goes on
 *    saying a reply is not read yet, and the server holds it unread: at once, a while later, and after a reload.
 *  - once it has been on his screen, his next click takes the box's line away; its own Acknowledge reads it.
 * A real mock session writes every reply and the server files them. Invented garden data.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { chatsOf } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FIRST = 'The beds are staked.', TOP = 'The long bed was walked from end to end.', NEXT = 'The ladder is back in the shed, and the shed is locked.'
const LONG = [TOP, ...Array.from({ length: 24 }, (_, i) => `Row ${i + 1} of the long bed was looked at on Monday and again after the rain, and what was found is written here in one plain sentence.`)].join('\n\n')
const LINE = 'New reply above, not read yet'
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

const part = (words: string, latest: string) => ['<walnut-card open="{it}"/>', words, `<walnut-card thread="{it}" state="done" latest="${latest}"/>`]

/** His wheel over the chat till `el` ends `room` px over the message box, whose glass the chat runs on behind. */
async function wheelTo(page: Page, hist: Locator, el: Locator, room: number) {
  const box = (await hist.boundingBox())!, end = box.y + box.height - await hist.evaluate((e) => parseFloat(getComputedStyle(e).getPropertyValue('--sp-composer-h')) || 0)
  await page.mouse.move(box.x + 12, box.y + box.height / 3)
  const off = async () => { const r = (await el.boundingBox())!; return Math.round(r.y + r.height + room - end) }
  await expect(async () => {
    const by = await off()
    if (Math.abs(by) > 10) await page.mouse.wheel(0, by)
    await framesDrawn(page, 6)
    expect(Math.abs(await off())).toBeLessThan(11)
  }).toPass({ timeout: 20_000 })
}

for (const look of ['today', 'lighter'] as const) for (const [width, height] of [[1568, 900], [390, 844]] as const) for (const act of ['Acknowledge', 'Reply'] as const) {
  test(`${look}, ${width}: his ${act} on a card leaves the one under it, never on his screen, to be read`, async ({ page }, info) => {
    test.setTimeout(300_000)
    page.setDefaultTimeout(20_000)
    await pinPageFlags(page, { threads_light_card: look === 'lighter' })
    const c = await chatOf(page, `Below ${look} ${width} ${act}`, [FIRST])
    await page.setViewportSize({ width, height })
    const hist = c.panel.locator('.session-history'), upper = c.card(TOP), lower = c.card(NEXT), field = c.panel.locator('.session-panel-input textarea').first()
    const keyOf = (card: Locator) => card.getByTestId('chat-thread-card-ack').filter({ visible: true })
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) })
    await c.comes(part(LONG, 'The long bed'))
    await expect(keyOf(upper)).toHaveCount(1, { timeout: 90_000 })
    // To its end, its keys well over the message box: what comes next stands under his view.
    await wheelTo(page, hist, upper, 14)
    await c.comes(part(NEXT, 'The ladder is back'))
    await expect.poll(async () => (await c.unread()).filter((x) => x === NEXT), { timeout: 60_000, message: 'the server has it, to be read' }).toHaveLength(1)
    await expect(keyOf(lower)).toHaveCount(1, { timeout: 30_000 })
    await wheelTo(page, hist, upper, 14)
    await expect(lower, 'under his view').toHaveAttribute('data-not-on-screen', '')
    await expect(field).toHaveAttribute('placeholder', LINE, { timeout: 30_000 })
    await shot('1-came')
    const top = () => upper.evaluate((e) => Math.round(e.getBoundingClientRect().top)), at = await top()

    /** The card he acted on is grey; the one below is his still, on the page and on the server. */
    const stands = async (when: string) => {
      await expect(upper, `${when}: what he acted on`).toHaveAttribute('data-ack-stay-box', '')
      await expect(lower, `${when}: the one below is not grey`).not.toHaveAttribute('data-ack-stay-box')
      await expect(keyOf(lower), `${when}: it keeps its key`).toHaveCount(1)
      await expect(lower, when).toContainText('Needs you')
      await expect(lower, when).not.toContainText(/Acknowledged|Replied|Undo/)
      await expect(field, `${when}: the box goes on saying it`).toHaveAttribute('placeholder', LINE)
      expect(await c.unread(), `${when}: the server holds it unread`).toContain(NEXT)
      expect((await c.unread()).filter((x) => x.startsWith(TOP)), `${when}: and the other read`).toEqual([])
    }
    if (act === 'Acknowledge') await keyOf(upper).click()
    else {
      await upper.getByTestId('chat-thread-card-reply').click()
      await upper.locator('textarea:visible').first().fill('and mend the third stake')
      await page.keyboard.press('Enter')
    }
    await expect(upper).toContainText(act === 'Reply' ? 'Replied' : 'Acknowledged')
    await expect.poll(async () => (await c.unread()).filter((x) => x.startsWith(TOP)), { message: 'filed' }).toEqual([])
    await stands('at once')
    if (act === 'Acknowledge') expect(await top(), 'his press moves nothing').toBe(at)
    await shot('2-pressed')
    await wheelTo(page, hist, lower, 40)
    await expect(lower).not.toHaveAttribute('data-not-on-screen')
    await stands('in his sight')
    await shot('3-below')
    if (act === 'Reply') {
      // Read again minutes later: a row its record gives no time takes the time of the read, so its answer is told by the row's own id.
      await page.route(/\/api\/sessions\/[^/]+\/history/, async (r) => {
        const res = await r.fetch(), body = await res.json().catch(() => null) as { messages?: Array<{ timestamp?: string }> } | null
        for (const m of body?.messages ?? []) if (m.timestamp) m.timestamp = new Date(Date.parse(m.timestamp) + 5 * 60_000).toISOString()
        await (body ? r.fulfill({ response: res, json: body }) : r.fulfill({ response: res }))
      })
      await page.reload()
      await expect(upper).toBeVisible({ timeout: 60_000 })
      await expect(keyOf(lower)).toHaveCount(1, { timeout: 60_000 })
      await expect(upper, 'after a reload: what he replied on').toHaveAttribute('data-ack-stay-box', '')
      await expect(upper).toContainText('Replied')
      await expect(upper).not.toContainText('Not on the card')
      await expect(lower, 'after a reload: the one below').not.toHaveAttribute('data-ack-stay-box')
      await shot('4-loaded-again')
      return
    }
    // It has been before him now: his next click reads the chat, and its own key reads it.
    await keyOf(lower).click()
    await expect(lower).toHaveAttribute('data-ack-stay-box', '')
    await expect(field).not.toHaveAttribute('placeholder', LINE)
    await expect.poll(async () => (await c.unread()).filter((x) => x === NEXT), { message: 'read on the server too' }).toEqual([])
    await page.reload()
    for (const card of [upper, lower]) await expect(card, 'after a reload the same').toHaveAttribute('data-ack-stay-box', '', { timeout: 60_000 })
  })
}
