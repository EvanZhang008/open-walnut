/**
 * The card he types in never moves when a new card arrives above his view (experiment
 * threads_feed_stable, with the Threads switches of the build he runs: the card's field pinned at the
 * list's bottom among them). The Threads only view of a lead, scrolled to the middle of a long list, his
 * caret in a visible card's reply field and keys still coming, while the node opens a tall Needs you
 * card (several paragraphs, 500 px or more) that sorts above everything he sees. The card he types in
 * is cut by the list's top edge with its end in view: what landed above pushes its end below the view
 * before the scroll is put back, where the box pins its field up in the card (2026-12-23: read as the
 * field's own move, the card was held 157 px lower for good; scroll-anchor-rows.ts partSeen).
 * Read every frame from before the write until 3 s after it: the field he types in stays within a
 * pixel, his words are all in it, the focus is still in it, and the new card is drawn above the view.
 * The same arrival is read in four more shapes: in a task's Threads pane beside its chat, at 390 x 844,
 * with a new card of about 500 px, and with the card he types in whole in view (its top not cut).
 * The card he types in grown by an answer to it: thread-typing-own-card.spec.ts.
 * HOLD_RUNS=<n>: how many arrivals each case reads (default 5). HOLD_WIDE=1: the first case at 2504 x 1300. Never production.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { NEEDS, NET_ASK, STAMP, call, nodeThread, type Node } from './threads-hold-changes'
import { keepSocket, settled } from './threads-hold-page'
import { TOP_DOT } from './thread-feed-stable-changes'
import { isolateUiPrefs } from './todo-panel-helpers'
import { loadHome, seedColumns } from './draft-helpers'
import { pinPageFlags } from './page-flags'
import { TYPING_FLAGS, clearYard, paneOf, startFrames, stopFrames, typingYard, type TypingYard } from './thread-typing-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const RUNS = Number(process.env.HOLD_RUNS ?? 5)
const WIDE = process.env.HOLD_WIDE === '1'
const PROJECT = `Orchard typing ${STAMP}`
const LIMIT_PX = 1
let n = 0

test.setTimeout(15 * 60_000)
test.use({ viewport: { width: 1440, height: 900 } })

/** A Needs you card of several paragraphs: 500 px or more tall at any width the list is drawn at. */
async function tallNeeds(request: APIRequestContext, node: Node, paragraphs = 9): Promise<string> {
  const title = `Tall row ${++n} ${STAMP}`
  const body = Array.from({ length: paragraphs }, (_, i) => `Paragraph ${i + 1} of row ${n}: the frost came early to the lower beds, the netting on the east side tore in the wind, and the seedlings by the wall need thinning before the week is out, bed by bed, row by row.`).join('\n\n')
  const reply = `${NET_ASK}\n\n${body}`
  const { thread } = await call<{ thread: { id: string } }>(request, 'post', `/api/v1/tasks/${node.task}/threads/open`, { title, text: `${title}: ${NET_ASK}`, from: 'node', reply, ...NEEDS }, node.sid)
  await call(request, 'patch', `/api/v1/tasks/${node.task}/threads/${thread.id}`, { reply, ...NEEDS }, node.sid)
  return thread.id
}

let yard: TypingYard

test.beforeAll(async ({ request }) => {
  test.setTimeout(600_000)
  yard = await typingYard(request, TEST_PORT, PROJECT)
})
test.afterAll(async ({ request }) => { if (yard) await clearYard(request, yard) })

interface Shape { view: 'only' | 'pane'; size?: { width: number; height: number }; paragraphs: number; atLeast: number; cut: boolean }

async function arrivals(page: Page, request: APIRequestContext, shape: Shape): Promise<void> {
  if (shape.size) await page.setViewportSize(shape.size)
  await isolateUiPrefs(page)
  await pinPageFlags(page, TYPING_FLAGS, [])
  // Motion as he has it.
  await page.addInitScript(() => { try { localStorage.setItem('walnut.motion', 'full') } catch { /* storage blocked */ } })
  await keepSocket(page)
  let node = yard.lead
  let box = '[data-testid="threads-only-view"]'
  if (shape.view === 'pane') ({ node, box } = await paneOf(page, request, yard))
  else { await seedColumns(page, [yard.lead.sid]); await loadHome(page) }
  await expect(page.locator(box)).toBeVisible({ timeout: 30_000 })
  await expect(page.locator(`${box} [data-testid="org-thread"]:not([data-copy])`).first()).toBeVisible({ timeout: 30_000 })
  await settled(page, box)
  await page.locator(box).evaluate((el) => { el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2) })
  await settled(page, box)
  expect(await page.locator(box).evaluate((el) => el.scrollTop)).toBeGreaterThan(100)
  // A reply field whole in view, nearest the middle of the view.
  const marked = await page.evaluate((b) => {
    const v = document.querySelector(b)!.getBoundingClientRect()
    const mid = (v.top + Math.min(v.bottom, window.innerHeight)) / 2
    let best: { el: HTMLElement; d: number } | null = null
    for (const el of document.querySelectorAll<HTMLElement>(`${b} [data-testid="reply-composer"] textarea`)) {
      const f = el.getBoundingClientRect()
      if (f.height < 5 || f.top < v.top + 4 || f.bottom > Math.min(v.bottom, window.innerHeight) - 4) continue
      const d = Math.abs((f.top + f.bottom) / 2 - mid)
      if (!best || d < best.d) best = { el, d }
    }
    if (best) best.el.dataset.holdField = '1'
    return !!best
  }, box)
  expect(marked, 'a reply field in view').toBe(true)
  const field = page.locator(`${box} textarea[data-hold-field="1"]`)
  await field.click()
  let typed = ''
  const worst: number[] = []
  for (let run = 0; run < RUNS; run++) {
    const words = `Net row ${run} before the frost comes and check the east side twice. `
    // His card cut by the list's top edge (or whole in view), the pointer resting on his field.
    const cut = await field.evaluate((el, { b, cut }) => {
      const list = document.querySelector<HTMLElement>(b)!
      const card = el.closest('[data-testid="org-thread"]')!
      // Cut: 30 px of it above the top edge. Whole: its top 20 px below that edge.
      list.scrollTop += Math.round(card.getBoundingClientRect().top - list.getBoundingClientRect().top + (cut ? 30 : -20))
      const v = list.getBoundingClientRect(); const c = card.getBoundingClientRect()
      let pinned = false
      for (let p: Element | null = el; p && p !== card; p = p.parentElement) { const st = getComputedStyle(p); if (st.position === 'sticky' && st.bottom !== 'auto') pinned = true }
      return { above: v.top - c.top, endIn: c.bottom < Math.min(v.bottom, window.innerHeight), pinned, view: Math.round(v.height), card: Math.round(c.height) }
    }, { b: box, cut: shape.cut })
    console.log(`run ${run}: his card ${cut.card} px tall, ${cut.above.toFixed(0)} px of it above a view of ${cut.view} px, its end in view ${cut.endIn}, its field pinned ${cut.pinned}`)
    if (shape.cut) expect(cut.above, `run ${run}: his card is cut by the top edge`).toBeGreaterThan(5)
    else expect(cut.above, `run ${run}: his card's top is in view`).toBeLessThanOrEqual(0)
    // The shape of the fault (2026-12-23): the first case holds it, so a fixture that loses it fails there.
    if (shape.cut && shape.view === 'only' && !shape.size && shape.paragraphs === 9) {
      expect(cut.endIn, `run ${run}: his card ends in view`).toBe(true)
      expect(cut.pinned, `run ${run}: his field is one the list pins at its bottom`).toBe(true)
    }
    await field.hover()
    await settled(page, box)
    await startFrames(page, box, '')
    await page.waitForTimeout(200)
    // His keys keep coming while the card is written and arrives.
    const typing = page.keyboard.type(words, { delay: 45 })
    const fresh = await tallNeeds(request, node, shape.paragraphs)
    await typing
    typed += words
    await expect(page.locator(`${box} [data-testid="org-thread"][data-thread-id="${fresh}"]:not([data-copy])`)).toHaveCount(1, { timeout: 15_000 })
    const dot = await page.locator(`${box} ${TOP_DOT}`).count()
    await page.waitForTimeout(3_000)
    const frames = await stopFrames(page)
    const y0 = frames[0]!.top
    const moved = Math.max(...frames.map((f) => Math.abs(f.top - y0)))
    worst.push(moved)
    const grew = frames.at(-1)!.scrollHeight - frames[0]!.scrollHeight
    const first = frames.find((f) => Math.abs(f.top - y0) >= LIMIT_PX)
    console.log(`run ${run}: top dot ${dot}, worst ${moved.toFixed(1)} px over ${frames.length} frames, the list grew ${grew} px, scroll ${frames[0]!.scrollTop} to ${frames.at(-1)!.scrollTop}, end offset ${(frames.at(-1)!.top - y0).toFixed(1)}${first ? `, first move at +${(first.t - frames[0]!.t).toFixed(0)} ms` : ''}`)
    // The new card stands above the view (drawn, out of sight) or waits: either way not in view.
    const freshIn = await page.evaluate(({ id, b }) => { const v = document.querySelector(b)!.getBoundingClientRect(); return [...document.querySelectorAll(`${b} [data-thread-id="${id}"]`)].some((e) => { const r = e.getBoundingClientRect(); return r.height > 2 && r.bottom > v.top + 1 && r.top < v.bottom - 1 }) }, { id: fresh, b: box })
    expect(freshIn, `run ${run}: the new card is not in view`).toBe(false)
    expect(grew, `run ${run}: the new card is drawn above, ${shape.atLeast} px or more`).toBeGreaterThanOrEqual(shape.atLeast)
    await expect(field).toBeFocused()
    await expect(field).toHaveValue(typed)
  }
  console.log(`worst per run: ${worst.map((w) => w.toFixed(1)).join(', ')}`)
  for (const [run, w] of worst.entries()) expect(w, `run ${run}: the card he types in moved ${w.toFixed(1)} px`).toBeLessThan(LIMIT_PX)
}

const WIDE_SIZE = WIDE ? { width: 2504, height: 1300 } : undefined
test('typing in a card mid-list, cut by the top edge: a tall new card arriving above the view moves the field he types in by less than a pixel', async ({ page, request }) => {
  await arrivals(page, request, { view: 'only', size: WIDE_SIZE, paragraphs: 9, atLeast: 500, cut: true })
})
test('the same in a task\'s Threads pane beside its chat', async ({ page, request }) => {
  await arrivals(page, request, { view: 'pane', paragraphs: 9, atLeast: 500, cut: true })
})
test('the same at 390 x 844', async ({ page, request }) => {
  await arrivals(page, request, { view: 'only', size: { width: 390, height: 844 }, paragraphs: 9, atLeast: 500, cut: true })
})
test('the same with a new card of about 500 px', async ({ page, request }) => {
  await arrivals(page, request, { view: 'only', paragraphs: 3, atLeast: 400, cut: true })
})
test('the same with the card he types in whole in view, its top not cut', async ({ page, request }) => {
  await arrivals(page, request, { view: 'only', paragraphs: 9, atLeast: 500, cut: false })
})
