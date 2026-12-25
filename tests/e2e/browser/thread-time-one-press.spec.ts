/**
 * In By conversation his Acknowledge reads what that item says and nothing else on the thread (2026-12-25: one press on the
 * newest update read an older one too, which stood on another item and never asked him again), and what he pressed has its
 * Undo there. Threads as an agent writes them, one update after another, at 1440 and 390 px; invented garden data.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { holdServerFlags, type RestoreServerFlags } from './server-flags'
import { framesDrawn } from './thread-close-motion-helpers'
import { openLead, preparePage } from './thread-leave-stay-helpers'
import { nodeOpens, nodeSays, startNode } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const WIDTHS = [1440, 390] as const
/** One his question opened, for the updates that come under it. */
const ASKED = { 1440: 'th-0f9100000000', 390: 'th-0f9200000000' }
/** One question with one answer: a card of one message. */
const ONE = { 1440: 'th-0f9300000000', 390: 'th-0f9400000000' }
const SAID = ['One of three beds gets the noon water.', 'Two of three beds get the noon water.', 'The pipe for the last bed is on order.', 'The pipe is in: all three beds get the noon water.']
let look: Look | undefined
let release: RestoreServerFlags | undefined
const opened: Partial<Record<(typeof WIDTHS)[number], string>> = {}
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  look = await seedLook(request, 'One press', STAMP, ({ thread }) => [ASKED, ONE].flatMap((ids, k) => WIDTHS.map((w, i) => thread(ids[w], `${k ? 'One bed' : 'Noon water'} ${w}`, [{ id: `tm-0f900000${k}${i}a1`, at: ago(30), text: 'Can all three beds get water at noon?', via: 'chat', readsNothing: true, req: 1, round: 'A' }], 30))))
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  await startNode(request, look.lead)
  for (const w of WIDTHS) {
    opened[w] = await nodeOpens(request, look.lead, { title: `Water at noon too ${w}`, text: 'The water at noon.', reply: SAID[0], state: 'answered' })
    for (const words of SAID.slice(1)) await nodeSays(request, look.lead, opened[w]!, { reply: words, state: 'answered' })
    for (const words of SAID) await nodeSays(request, look.lead, ASKED[w], { reply: words, state: 'answered' })
    await nodeSays(request, look.lead, ONE[w], { reply: SAID[0], state: 'answered' })
  }
})
test.afterAll(async ({ request }) => { await release?.(request); await cleanLook(request, look) })

type Kept = { text: string; name?: string; from?: string; acted?: { how: string } }
/** What the node said on the thread as it is stored, and whether he read it. */
async function read(request: APIRequestContext, id: string): Promise<Record<string, boolean>> {
  const { threads } = (await (await request.get(`/api/v1/tasks/${look!.lead}/threads`)).json()) as { threads: Array<{ id: string; opener?: { replies?: Kept[] }; messages: Array<{ replies?: Kept[] }> }> }
  const t = threads.find((x) => x.id === id)!
  const all = [...(t.opener?.replies ?? []), ...t.messages.flatMap((m) => m.replies ?? [])]
  return Object.fromEntries(SAID.flatMap((s) => { const of = all.filter((r) => r.text.includes(s)); return of.length ? [[s, of.every((r) => !!r.acted)]] : [] }))
}

async function open(page: Page, width: number, where: 'time' | 'list' = 'time'): Promise<void> {
  await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 900, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
  if (where === 'list') { await framesDrawn(page, 8); return }
  await at(page, 'org-threads-view-time').click()
  await at(page, 'org-threads-time-conversation').click()
  await framesDrawn(page, 8)
}

for (const width of WIDTHS) {
  for (const who of ['his question', 'the agent'] as const) {
    test(`${width}: on a thread ${who} opened, each Acknowledge reads the words beside it alone, and its Undo gives those back`, async ({ page, request }) => {
      const id = who === 'the agent' ? opened[width]! : ASKED[width]
      const before = await read(request, id)
      expect(Object.keys(before).length, `the thread keeps what was said: ${JSON.stringify(before)}`).toBe(SAID.length)
      await open(page, width)
      const mine = items(page).and(page.locator(`[data-thread-id="${id}"]`))
      const acks = mine.getByRole('button', { name: 'Acknowledge', exact: true })
      await expect(acks.first()).toBeVisible()
      await shot(page, at(page, 'org-threads').first(), `one-press-${who === 'the agent' ? 'agent' : 'his'}-${width}`)
      const n = await acks.count()
      const key = acks.first()
      await key.scrollIntoViewIfNeeded()
      // The words his key stands with: the message's own part of the item, or the item where it has one message.
      const words = await key.evaluate((el, item) => (el.closest('[data-testid="org-request-response"], [data-testid="org-thread-entry"]') ?? el.closest(item))!.textContent ?? '', '[data-testid="thread-time-item"]')
      const drawn = SAID.filter((s) => words.includes(s))
      expect(drawn.length, `words by the key: ${words}`).toBeGreaterThan(0)
      expect(drawn.length, `not the whole thread by one key: ${words}`).toBeLessThan(SAID.length)
      await key.click()
      await expect.poll(() => read(request, id), { message: 'what stands by the key is read, and nothing else' }).toEqual({ ...before, ...Object.fromEntries(drawn.map((w) => [w, true])) })
      expect(await mine.evaluateAll((all, said) => { const text = all.map((el) => el.textContent ?? '').join('\n'); return said.map((w) => text.split(w).length - 1) }, SAID), 'each update is drawn once').toEqual(SAID.map(() => 1))
      const undo = mine.getByRole('button', { name: 'Undo', exact: true })
      await expect(undo, 'its Undo is there').toHaveCount(1)
      await undo.click()
      await expect.poll(() => read(request, id), { message: 'his Undo gives those back' }).toEqual(before)

      // One after another until none is left: the last one greys the thread whole, and each keeps its own Undo.
      await expect(acks, 'its key is back').toHaveCount(n)
      for (let i = n; i > 0; i--) { await acks.first().click(); await expect(acks, `${i} to press`).toHaveCount(i - 1) }
      await expect.poll(async () => Object.values(await read(request, id)).every(Boolean), { message: 'all of it is read' }).toBe(true)
      await framesDrawn(page, 8)
      await undo.last().scrollIntoViewIfNeeded()
      await shot(page, at(page, 'org-threads').first(), `one-press-all-${who === 'the agent' ? 'agent' : 'his'}-${width}`)
      await expect(undo, 'each its own Undo').toHaveCount(n)
      const all = await read(request, id)
      await undo.first().click()
      await expect.poll(async () => { const now = await read(request, id); return Object.keys(all).filter((k) => !now[k]).sort() }, { message: 'his Undo gives back what stood by the first key' }).toEqual([...drawn].sort())
    })
  }
}

/** In the List: what the page says of each update once he has pressed them all and taken one press back is what is stored. */
for (const width of WIDTHS) {
  test(`${width}: in the List, on a thread the agent opened, all read and one press taken back: the page says what is stored`, async ({ page, request }) => {
    const id = opened[width]!
    await open(page, width, 'list')
    const card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${id}"]`)).first()
    await card.scrollIntoViewIfNeeded()
    const acks = card.getByRole('button', { name: 'Acknowledge', exact: true }), undo = card.getByRole('button', { name: 'Undo', exact: true })
    await expect(acks.first()).toBeVisible()
    for (let i = await acks.count(); i > 0; i--) { await acks.first().click(); await expect(acks, `${i} to press`).toHaveCount(i - 1) }
    await expect.poll(async () => Object.values(await read(request, id)).every(Boolean), { message: 'all of it is read' }).toBe(true)
    await framesDrawn(page, 8)
    await shot(page, at(page, 'org-threads').first(), `one-press-list-all-${width}`)
    await undo.first().click()
    await expect.poll(async () => Object.values(await read(request, id)).every(Boolean), { message: 'one press is taken back' }).toBe(false)
    await framesDrawn(page, 20)
    await shot(page, at(page, 'org-threads').first(), `one-press-list-back-${width}`)
    // The words that stand with an Acknowledge on the page are the ones not read in the store.
    const live = (await acks.evaluateAll((all) => all.map((el) => el.closest('[data-testid="org-request-response"], [data-testid="org-thread-entry"]')!.textContent ?? ''))).join('\n')
    const stored = await read(request, id)
    expect(SAID.filter((w) => live.includes(w)), 'an Acknowledge stands by what is not read, and by nothing else').toEqual(SAID.filter((w) => !stored[w]))
  })
}

/** A card of one message: his press greys the whole card, and its Undo stands on it. */
for (const width of WIDTHS) {
  test(`${width}: in the List, a card of one message keeps its Undo once he has read it`, async ({ page, request }) => {
    const id = ONE[width]
    await open(page, width, 'list')
    const card = at(page, 'org-thread').and(page.locator(`[data-thread-id="${id}"]`)).first()
    await card.scrollIntoViewIfNeeded()
    await card.getByRole('button', { name: 'Acknowledge', exact: true }).click()
    await expect.poll(() => read(request, id)).toEqual({ [SAID[0]!]: true })
    await framesDrawn(page, 20)
    await shot(page, at(page, 'org-threads').first(), `one-message-${width}`)
    const undo = card.getByRole('button', { name: 'Undo', exact: true })
    await expect(undo).toHaveCount(1)
    await undo.click()
    await expect.poll(() => read(request, id)).toEqual({ [SAID[0]!]: false })
    await expect(card.getByRole('button', { name: 'Acknowledge', exact: true })).toHaveCount(1)
  })
}
