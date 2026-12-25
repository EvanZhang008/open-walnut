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
import { nodeOpens, nodeSays } from './thread-reply-card-helpers'
import { T, cleanLook, seedLook, shot, type Look } from './thread-look-helpers'
import { TIME_FLAGS, TIME_SERVER_ON, at, items } from './thread-time-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
const FLAGS = [...TIME_FLAGS, 'threads_request_response', 'threads_conversation_status', 'threads_time_view']
const WIDTHS = [1440, 390] as const
/** One his question opened, for the updates that come under it. */
const ASKED = { 1440: 'th-0fb100000000', 390: 'th-0fb200000000' }
const SAID = ['One of three beds gets the noon water.', 'Two of three beds get the noon water.', 'The pipe for the last bed is on order.', 'The pipe is in: all three beds get the noon water.']
let look: Look | undefined
let release: RestoreServerFlags | undefined
const opened: Partial<Record<(typeof WIDTHS)[number], string>> = {}
test.setTimeout(240_000)
test.beforeAll(async ({ request }) => {
  test.setTimeout(240_000)
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  look = await seedLook(request, 'One press', STAMP, ({ thread }) => WIDTHS.map((w, i) => thread(ASKED[w], `Noon water ${w}`, [{ id: `tm-0fb000000${i}a1`, at: ago(30), text: 'Can all three beds get water at noon?', via: 'chat', readsNothing: true, req: 1, round: 'A' }], 30)))
  release = await holdServerFlags(request, (await discoverBrowserFixture(Number(process.env.PW_TEST_PORT ?? 3457))).walnutHome, { ...TIME_SERVER_ON, threads_request_response: true })
  for (const w of WIDTHS) {
    opened[w] = await nodeOpens(request, look.lead, { title: `Water at noon too ${w}`, text: SAID[0] })
    for (const words of SAID.slice(1)) await nodeSays(request, look.lead, opened[w]!, { reply: words, state: 'working' })
    for (const words of SAID) await nodeSays(request, look.lead, ASKED[w], { reply: words, state: 'working' })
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

async function open(page: Page, width: number): Promise<void> {
  await preparePage(page, width < 500 ? { width: 1256, height: 775, theme: 'light' } : { width, height: 900, theme: 'light' }, FLAGS)
  await openLead(page, look!.project, T.beds[38]!)
  if (width < 500) await page.setViewportSize({ width, height: 844 })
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
      const key = acks.first()
      await key.scrollIntoViewIfNeeded()
      // The words his key stands with: the message's own part of the item, or the item where it has one message.
      const words = await key.evaluate((el, item) => (el.closest('[data-testid="org-request-response"], [data-testid="org-thread-entry"]') ?? el.closest(item))!.textContent ?? '', '[data-testid="thread-time-item"]')
      const drawn = SAID.filter((s) => words.includes(s))
      expect(drawn.length, `one message by the key: ${words}`).toBe(1)
      await key.click()
      await expect.poll(() => read(request, id), { message: 'that one alone is read' }).toEqual({ ...before, [drawn[0]!]: true })
      const undo = mine.getByRole('button', { name: 'Undo', exact: true })
      await expect(undo, 'its Undo is there').toHaveCount(1)
      await undo.click()
      await expect.poll(() => read(request, id), { message: 'his Undo gives that one back' }).toEqual(before)
    })
  }
}
