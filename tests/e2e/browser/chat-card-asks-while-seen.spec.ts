/**
 * A card in the chat that asks him keeps its options for as long as it is on his screen (chat-card-ask-held.ts), at 1568 and 390 px, on
 * today's card and the lighter one: another reply of its thread comes under it, and
 *  1. the card he looks at stays as it is, frame by frame: its options, its height, its place. No "Updated", no line of the other reply;
 *  2. his pick there answers the question once: the card says what he chose, the one below asks no more, and its reply, never on his
 *     screen, keeps its Acknowledge, on the server too;
 *  3. once the card has left his screen, the newest one alone asks.
 * A real mock session writes every reply and the server files them. Invented garden data.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags'
import { choseOn } from './card-look-run'
import { chatsOf, part, wheelTo } from './chat-card-news-helpers'
import { discoverBrowserFixture } from './codex-test-audit'
import { pinPageFlags } from './page-flags'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { removeTask } from './thread-reply-card-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FIRST = ['The barrel leaks near the tap.', ...Array.from({ length: 30 }, (_, i) => `Stave ${i + 1} of the barrel was tapped and it is sound.`)].join('\n\n'), NEXT = 'The hoop of the barrel is loose as well.', ASK = 'Which lid does the barrel get?'
const WHY = ['The old lid split in the frost.', ...Array.from({ length: 14 }, (_, i) => `Lid ${i + 1} at the yard was tried on the barrel, and how it sits on the rim is written here in one plain sentence.`)].join('\n\n')
const QUESTION = `state="needs" ask="${ASK}" options="A tin lid; A wood lid" kind="user_own" why="His own barrel"`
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

type Watching = Window & { __faces?: string[] }
/** From here on every frame's look of the card that says `words` is kept, each one once: its place, its height, its words. By its words, for its row is drawn anew as a turn ends; the first that says them, for the newest card says the question's again. */
const watch = (page: Page, words: string) => page.evaluate((said) => {
  const w = window as Watching, all: string[] = (w.__faces = [])
  const face = () => {
    const el = [...document.querySelectorAll<HTMLElement>('.session-history [data-testid="chat-thread-card"]')].find((x) => x.innerText.includes(said))
    const r = el?.getBoundingClientRect()
    // The lighter card's way on to the newer one may come: it takes no room.
    return el && r ? `${Math.round(r.top)} ${Math.round(r.height)} ${el.innerText.replace(/\s+/g, ' ').replace(' Newer reply', '')}` : 'not drawn'
  }
  const each = () => { if (w.__faces !== all) return; const now = face(); if (all.at(-1) !== now) all.push(now); requestAnimationFrame(each) }
  each()
}, words)
const faces = (page: Page) => page.evaluate(() => { const w = window as Watching, all = w.__faces ?? []; delete w.__faces; return all.map((x) => x.length > 460 ? `${x.slice(0, 160)} ... ${x.slice(-280)}` : x) })

for (const look of ['today', 'lighter'] as const) for (const [width, height] of [[1568, 900], [390, 844]] as const) for (const then of ['picks', 'goes on'] as const) {
  test(`${look}, ${width}: the options he looks at stay as another reply comes under them, and he ${then}`, async ({ page }, info) => {
    test.setTimeout(300_000)
    page.setDefaultTimeout(20_000)
    await pinPageFlags(page, { threads_light_card: look === 'lighter' })
    const c = await chatOf(page, `Asks ${look} ${width} ${then}`, [FIRST])
    await page.setViewportSize({ width, height })
    const hist = c.panel.locator('.session-history'), asked = hist.getByTestId('chat-thread-card').filter({ hasText: 'The old lid split' }).first(), lower = c.card(NEXT)
    const options = (card: Locator) => card.getByTestId('org-answer-option').filter({ visible: true })
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) })
    const acts = async () => (await c.thread()).messages.flatMap((m) => m.replies ?? []).map((r) => r as unknown as { kind: string; acted?: { how: string; pick?: { label: string } } }).filter((r) => r.kind === 'ask')
    await c.comes(part(WHY, 'Waits on your pick', QUESTION))
    await expect(options(asked)).toHaveCount(2, { timeout: 90_000 })
    await wheelTo(page, hist, asked, 14)
    await shot('1-asks')
    await watch(page, 'The old lid split')
    await c.comes(part(NEXT, 'The hoop is loose'))
    await expect(lower).toHaveCount(1, { timeout: 60_000 })
    await expect.poll(async () => (await c.unread()).includes(NEXT), { timeout: 60_000 }).toBe(true)
    await expect(options(lower), 'the newest card asks too').toHaveCount(2, { timeout: 30_000 })
    await shot('2-came')
    expect(await faces(page), 'one look all the while: place, height, words').toHaveLength(1)
    await expect(options(asked)).toHaveCount(2)
    await expect(lower, 'under his view').toHaveAttribute('data-not-on-screen', '')

    if (then === 'picks') {
      await options(asked).filter({ hasText: 'A wood lid' }).click()
      await choseOn(asked, 'A wood lid', look === 'lighter')
      await expect.poll(async () => (await acts()).map((r) => [r.acted?.how, r.acted?.pick?.label]), { timeout: 30_000, message: 'answered once' }).toEqual([['choice', 'A wood lid']])
      await shot('3-picked')
      await choseOn(asked, 'A wood lid', look === 'lighter')
      await wheelTo(page, hist, lower, 14)
      await expect(lower, 'it asks no more').not.toContainText('Needs you to decide')
      await expect(lower.locator('[data-testid="org-answer-option"]:not([disabled]):not([aria-disabled="true"])').filter({ visible: true })).toHaveCount(0)
      await expect(lower.getByTestId('chat-thread-card-ack').filter({ visible: true }), 'its own words are still his to read').toHaveCount(1)
      expect(await c.unread(), 'and unread on the server').toContain(NEXT)
      await shot('4-below')
      return
    }
    // Up to the first reply, the card he looked at under his view.
    await wheelTo(page, hist, c.card('Stave 20 of the barrel').getByText('Stave 22 of the barrel'), 14)
    await expect(asked).not.toBeInViewport()
    await expect(options(asked), 'out of his sight, the newest alone asks').toHaveCount(0)
    await expect(options(lower)).toHaveCount(2)
    await wheelTo(page, hist, lower, 14)
    await shot('3-newest')
  })
}
