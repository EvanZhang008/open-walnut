/**
 * The agent answers the card he types in: the field he types in stays where it is (2026-12-25, the user, again and
 * again: the answer is drawn above the field at the card's foot, and the field went down by its height, 73 px at 1440
 * and 52 at 390, as the card's top was what the list held; web/src/hooks/scroll-anchor-field.ts fieldMoved). Half a
 * sentence is typed, the answer is written, and every frame until 1.5 s after it is drawn is read: at 1440 and 390,
 * the field at its own place, pinned at the list's bottom (it stands still by itself), or its card cut by the top
 * edge; an answer taller than the room under the field; a message's own Reply field; and a list shorter than its box.
 * A list of its own: each answer makes a card taller. Never production.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { STAMP, call, longReply } from './threads-hold-changes'
import { settled } from './threads-hold-page'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { TYPING_FLAGS, clearYard, paneOf, startFrames, stopFrames, typingYard, type Frame, type TypingYard } from './thread-typing-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const PROJECT = `Orchard answers ${STAMP}`
const LIMIT_PX = 1
/** How long the field is read for once the answer is drawn. */
const AFTER_MS = 1_500
let n = 0

test.setTimeout(2 * 60_000)
/** A step that finds nothing to act on says so soon: nine cases once waited out five minutes each. */
test.use({ actionTimeout: 15_000 })

let yard: TypingYard

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  yard = await typingYard(request, TEST_PORT, PROJECT)
})
test.afterAll(async ({ request }) => { if (yard) await clearYard(request, yard) })

interface Grown { size: { width: number; height: number }; /** Where the field stands: at its own place, pinned under a card longer than the view, or at its place with the card's top cut. */ stand: 'free' | 'pinned' | 'cut' | 'short'; lines: number; /** In a message's own Reply field. */ reply?: boolean }

/** Until the frames read (thread-typing-helpers.ts startFrames) go `ms` past `from` (0: the first of them). */
const framesRead = (page: Page, from: number, ms: number) => page.waitForFunction(({ from, ms }) => {
  const f = (window as Window & { holdFrames?: Frame[] }).holdFrames ?? []
  return f.length > 0 && f.at(-1)!.t - (from || f[0]!.t) >= ms
}, { from, ms })

/** He types half a sentence in a card, the agent writes an answer to that card: the field's top on every frame. */
async function ownCardGrows(page: Page, request: APIRequestContext, shape: Grown): Promise<void> {
  await page.setViewportSize(shape.size)
  await isolateUiPrefs(page)
  await pinPageFlags(page, TYPING_FLAGS, [])
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  let node = yard.lead
  let box = '[data-testid="threads-only-view"]'
  if (shape.stand === 'short') ({ node, box } = await paneOf(page, request, yard, 1))
  else { await seedColumns(page, [yard.lead.sid]); await loadHome(page) }
  const cards = page.locator(`${box} [data-testid="org-thread"]:not([data-copy])`)
  await expect(cards.first()).toBeVisible({ timeout: 30_000 })
  await settled(page, box)
  const id = (await cards.nth(shape.stand === 'short' ? 0 : 5).getAttribute('data-thread-id'))!
  const card = page.locator(`${box} [data-testid="org-thread"][data-thread-id="${id}"]:not([data-copy])`)
  await card.scrollIntoViewIfNeeded()
  if (shape.reply) await card.getByTestId('org-thread-box-reply').last().click()
  const field = shape.reply ? card.locator('[data-testid="org-thread-box-reply-field"] textarea') : card.locator('.is-card-field textarea')
  await field.click()
  await page.keyboard.type('Net the east row and ')
  await settled(page, box)
  const at = await field.evaluate((el, { b, stand }) => {
    const list = document.querySelector<HTMLElement>(b)!
    const own = el.closest('[data-testid="org-thread"]')!
    const v = list.getBoundingClientRect()
    if (stand === 'free') list.scrollTop += Math.round(el.getBoundingClientRect().bottom - (v.bottom - 150))
    if (stand === 'pinned') list.scrollTop += Math.round(own.getBoundingClientRect().bottom - (v.bottom + 60))
    if (stand === 'cut') list.scrollTop += Math.round(own.getBoundingClientRect().top - (v.top - 60))
    const c = own.getBoundingClientRect(), f = el.getBoundingClientRect()
    return { cardTop: c.top - v.top, cardEnd: v.bottom - c.bottom, field: v.bottom - f.bottom, view: v.height, range: list.scrollHeight - list.clientHeight }
  }, { b: box, stand: shape.stand })
  const place = `card top ${at.cardTop.toFixed(0)} px under the view's top, its end ${at.cardEnd.toFixed(0)} px over the view's end, the field ${at.field.toFixed(0)} px over it, the list ${at.range} px longer than its box`
  expect(at.field, place).toBeGreaterThanOrEqual(0)
  if (shape.stand === 'pinned') expect(at.cardEnd, place).toBeLessThan(-20)
  // A message's own field stands inside the card, wherever the card ends.
  else if (!shape.reply) expect(at.cardEnd, place).toBeGreaterThan(0)
  if (shape.stand === 'cut') expect(at.cardTop, place).toBeLessThan(-20)
  if (shape.stand === 'short') expect(at.range, place).toBe(0)
  await field.hover()
  await settled(page, box)
  await startFrames(page, box, '')
  await framesRead(page, 0, 200)
  const mark = `Checked again ${++n} ${STAMP}`
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${id}`, { reply: `${mark}\n${longReply(n, shape.lines)}`, state: 'answered' }, node.sid)
  await expect(card.getByText(mark).first()).toBeAttached({ timeout: 15_000 })
  await framesRead(page, await page.evaluate(() => performance.now()), AFTER_MS)
  const frames = await stopFrames(page)
  const y0 = frames[0]!.top
  const moved = Math.max(...frames.map((f) => Math.abs(f.top - y0)))
  const tall = await card.evaluate((el) => el.getBoundingClientRect().height)
  const grew = frames.at(-1)!.scrollHeight - frames[0]!.scrollHeight
  console.log(`own card ${shape.size.width} ${shape.stand}${shape.reply ? ' reply' : ''}: ${place}; the card is ${tall.toFixed(0)} px now, the list grew ${grew} px, the field moved ${moved.toFixed(1)} px at most over ${frames.length} frames, end offset ${(frames.at(-1)!.top - y0).toFixed(1)}`)
  await page.screenshot({ path: test.info().outputPath('after.png') })
  await expect(field).toBeFocused()
  await expect(field).toHaveValue('Net the east row and ')
  if (shape.stand !== 'short') expect(grew, 'the answer made his card taller').toBeGreaterThan(20)
  expect(moved, `the field he types in moved ${moved.toFixed(1)} px`).toBeLessThanOrEqual(LIMIT_PX)
}

const WIDE_PAGE = { width: 1440, height: 900 }, PHONE = { width: 390, height: 844 }
for (const [name, shape] of Object.entries<Grown>({
  'at 1440, the field at its own place': { size: WIDE_PAGE, stand: 'free', lines: 2 },
  'at 1440, an answer taller than the room under the field': { size: WIDE_PAGE, stand: 'free', lines: 12 },
  'at 1440, the field pinned at the list\'s bottom': { size: WIDE_PAGE, stand: 'pinned', lines: 2 },
  'at 1440, his card cut by the top edge': { size: WIDE_PAGE, stand: 'cut', lines: 2 },
  'at 1440, in a message\'s own Reply field': { size: WIDE_PAGE, stand: 'free', lines: 2, reply: true },
  'at 1440, a list shorter than its box': { size: WIDE_PAGE, stand: 'short', lines: 2 },
  'at 390, the field at its own place': { size: PHONE, stand: 'free', lines: 2 },
  'at 390, his card cut by the top edge': { size: PHONE, stand: 'cut', lines: 2 },
  'at 390, in a message\'s own Reply field': { size: PHONE, stand: 'free', lines: 2, reply: true },
})) test(`the agent answers the card he types in: the field stays where it is, ${name}`, async ({ page, request }) => { await ownCardGrows(page, request, shape) })
