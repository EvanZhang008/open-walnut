/**
 * An answer he has not had on his screen is read by no press that names more than itself (had-on-screen.ts), at 1568 and 390 px, on
 * today's card and the lighter one, made-up garden threads. He is in the middle of a long answer as another one comes on the card:
 *  1. In the same Request: nothing moves, the name over his words (the card's head; in the lighter look the bar) says "1 new", and no
 *     key for both stands before him.
 *  2. That key brings the new answer to where he reads, clear of the pinned names; then the key for both reads both.
 *  3. In another Request the same, with the card's own key ("Acknowledge 2 requests").
 */
import fs from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { answer, key, moved } from './thread-light-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, type Look } from './thread-look-helpers'
import { threadsOf } from './thread-sweep-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const OUT = process.env.NOT_ON_SCREEN_OUT ?? 'test-results/thread-not-on-screen'
const TODAY = [...new Set([...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view', 'threads_ack_clear'])]
const LOOKS = { today: TODAY, lighter: [...TODAY, 'threads_light_card'] } as const, WIDTHS = [1568, 390] as const, CASES = ['same', 'other'] as const
type LookName = keyof typeof LOOKS
type Case = (typeof CASES)[number]
const n = (look: LookName, w: number, c: Case) => 1 + (look === 'today' ? 0 : 4) + (w === 390 ? 2 : 0) + CASES.indexOf(c)
/** Ids of its own: the seeded threads have th-0fd1 and th-0fd2. */
const idOf = (k: number) => `th-0f6${k}00000000`
const NOTE = (k: number, i: number) => `Note ${i} on tree ${k}: it was looked at on Monday and again on Thursday after the rain, and what was found is written here in one plain sentence.`
const NEW = 'The ladder is back in the shed, and the shed is locked.'
let look: Look | undefined
const undo: RestoreServerFlags[] = []
test.setTimeout(180_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  fs.mkdirSync(OUT, { recursive: true })
  const now = Date.now(), ago = (min: number) => new Date(now - min * 60_000).toISOString()
  look = await seedLook(request, 'Not on screen', STAMP, ({ thread }) => (Object.keys(LOOKS) as LookName[]).flatMap((l) => WIDTHS.flatMap((w) => CASES.map((c) => {
    const k = n(l, w, c), his = (i: number, min: number, replies: unknown[]) => ({ id: `tm-0f6${k}00000${i}`, at: ago(min), text: i === 1 ? `How is tree ${k}?` : `And the ladder by tree ${k}?`, asks: i === 1 ? `Tree ${k}` : `The ladder by tree ${k}`, via: 'chat', readsNothing: true, req: i, round: 'A', replies })
    const long = { id: `rp-0f6${k}000001`, name: 'A1', at: ago(20), filedAt: ago(20), kind: 'answer', from: 'answer', placed: true, text: Array.from({ length: 40 }, (_, i) => NOTE(k, i + 1)).join('\n\n') }
    return thread(idOf(k), `Garden tree ${k}`, [his(1, 30, [long]), ...(c === 'other' ? [his(2, 10, [])] : [])], 2)
  }))) as never)
  const { walnutHome } = await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))
  undo.push(await holdServerFlags(request, walnutHome, { ...TIME_SERVER_ON, threads_request_response: true }))
  await startNode(request, look.lead)
})
test.afterAll(async ({ request }) => { for (const f of undo.reverse()) await f(request); await cleanLook(request, look) })

const shot = (page: Page, name: string) => page.screenshot({ path: `${OUT}/${name}.png` })
const replies = async (page: Page, id: string) => ((await threadsOf(page.request, look!.lead)).find((x) => x.id === id) as unknown as { messages: Array<{ replies?: Array<{ acted?: unknown }> }> }).messages.flatMap((m) => m.replies ?? [])
/** How many answers of the thread he acted on, and how many he did not, as the server holds them. */
const acted = async (page: Page, id: string) => (await replies(page, id)).filter((r) => r.acted).length
const unread = async (page: Page, id: string) => (await replies(page, id)).filter((r) => !r.acted).length
/** The first line of `el` is what shows at its place: no pinned name lies over it. */
const clear = (el: Locator) => el.evaluate((x) => { const r = x.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + 12); return !!hit && x.contains(hit) })

for (const l of Object.keys(LOOKS) as LookName[]) for (const w of WIDTHS) for (const c of CASES) {
  test(`${l}, ${w}: an answer that comes in ${c === 'same' ? 'the same' : 'another'} Request under the one he reads`, async ({ page }) => {
    const k = n(l, w, c), id = idOf(k), name = `${l}-${w}-${c}`
    await preparePage(page, w < 500 ? { width: 1256, height: 775, theme: 'light' } : { width: w, height: 1000, theme: 'light' }, [...LOOKS[l]])
    await openLead(page, look!.project, T.beds[38]!)
    if (w < 500) await page.setViewportSize({ width: w, height: 844 }); else await page.getByTestId('org-rail-fullscreen').click()
    const card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${id}"]`)).first(), head = card.getByTestId('thread-light-news'), inBar = at(page, 'thread-light-new').filter({ visible: true }), both = card.getByRole('button', { name: /^Acknowledge (all )?2/ }).filter({ visible: true })
    // Where he reads: today's card keeps its head over the words, the lighter one has one key for the whole list in the bar.
    const news = l === 'lighter' ? inBar : head
    await card.scrollIntoViewIfNeeded()
    const more = card.getByTestId('org-answer-more')
    if (l === 'lighter') await more.click()
    const middle = card.getByText(NOTE(k, 20))
    await middle.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await page.mouse.move(w / 2, 500)
    await page.mouse.wheel(0, 40)
    await framesDrawn(page, 20)
    await expect(news).toHaveCount(0)
    await shot(page, `${name}-1-before`)
    // The Reply of his Request too, on today's card: no key takes its width.
    const still = [middle, card.getByTestId('org-thread-title').first(), ...(l === 'today' ? [card.locator('.reply-open-plain').first()] : [])]
    expect(await moved(page, still, async () => { await nodeSays(page.request, look!.lead, id, { state: 'answered', reply: NEW, latest: 'The ladder is back' }); await expect(news).toHaveText(l === 'lighter' ? 'New' : '1 new') })).toEqual(still.map(() => 0))
    await expect(both).toHaveCount(0)
    expect(await clear(news), 'the key is clear to press').toBe(true)
    await shot(page, `${name}-2-came`)

    await news.click()
    await expect(answer(card, NEW)).toBeInViewport()
    await framesDrawn(page, 12)
    expect(await clear(answer(card, NEW)), 'no pinned name over it').toBe(true)
    await expect(news).toHaveCount(0)
    expect(await acted(page, id)).toBe(0)
    await expect(both).toHaveCount(1)
    await shot(page, `${name}-3-shown`)
    await both.click()
    await expect.poll(() => acted(page, id), { timeout: 15_000 }).toBe(2)
    await framesDrawn(page, 12)
    await shot(page, `${name}-4-acknowledged`)
  })
}

test('today, 1568: one he scrolled past counts, and no press was needed', async ({ page }) => {
  const k = n('today', 1568, 'same'), card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${idOf(k)}"]`)).first()
  await preparePage(page, { width: 1568, height: 1000, theme: 'light' }, [...TODAY])
  await openLead(page, look!.project, T.beds[38]!)
  await page.getByTestId('org-rail-fullscreen').click()
  await card.scrollIntoViewIfNeeded()
  await nodeSays(page.request, look!.lead, idOf(k), { state: 'answered', reply: 'The first pears are in the box.', latest: 'Pears' })
  await nodeSays(page.request, look!.lead, idOf(k), { state: 'answered', reply: 'The second box is by the door.', latest: 'Second box' })
  await expect(answer(card, 'The second box is by the door.')).toHaveCount(1)
  await answer(card, 'The second box is by the door.').scrollIntoViewIfNeeded()
  await framesDrawn(page, 12)
  await expect(card.getByTestId('thread-light-news')).toHaveCount(0)
  await expect(key(card, `Acknowledge all ${await unread(page, idOf(k))}`)).toHaveCount(1)
})
