/**
 * Two things a lead reads first on its Threads list, each held here as its class
 * (web/src/components/org/ThreadOriginFilter.tsx, thread-cards-tree.tsx; a review of the list's
 * navigation at 390 and 359 px):
 *
 *  - the task filter, drawn where the list has no column of places (threads_by_place off), is ONE line that scrolls sideways (ChipGroup `strip`,
 *    web/src/styles/choice-controls.css), never a line per chip: with a chip per task below, each a
 *    long name, the chips took five lines and the first card started half a screen down, on a phone
 *    and in a wide window's 388 px side pane alike. The chip in use is in view when the list opens
 *    and after it is chosen, clear of the strip's faded edges; on a phone every chip takes a finger
 *    (44 px about its middle); the strip marks an edge with more past it; the Tab key reaches every
 *    chip, each brought into the strip; the strip itself never scrolls up and down, and the list
 *    still scrolls under a pointer that starts on it.
 *  - a row of the Tree with something that needs him carries the dot a card's head draws for Needs
 *    you (same colour and size), exactly the rows whose counts say so, and every row's name starts in
 *    one column with or without it.
 * Made-up threads only (thread-look-helpers.ts). Stills go to LOOK_SHOTS, named by LOOK_PHASE.
 */
import fs from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { discoverBrowserFixture } from './codex-test-audit'
import { framesDrawn } from './thread-close-motion-helpers'
import { send } from './thread-reply-card-helpers'
import { RAIL, type View } from './thread-leave-stay-helpers'
import { PHASE, SHOTS, cleanLook, listKey, note, openLook, rowOf, scroller, seedLook, tree, treeKey, type Look, type SeedParts } from './thread-look-helpers'

const TEST_PORT = Number(process.env.PW_TEST_PORT ?? 3457)
const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
let look: Look | undefined

/** Three more tasks below, each with a long name and a thread that asks him (only such a thread comes up to the lead); the first thread's name takes several lines of a row. */
const BELOW = [
  { title: `Water the beds before the heat ${STAMP}`, thread: 'th-0f91000000000', name: 'Which hose for the beds along the south wall, the long one from the shed or the short one by the tap, before the heat' },
  { title: `Mend the shed roof and its gutter ${STAMP}`, thread: 'th-0f92000000000', name: 'Which felt for the roof' },
  { title: `Turn the compost heap twice a week ${STAMP}`, thread: 'th-0f93000000000', name: 'Which fork for the compost' },
]
const CHIPS = `${RAIL} [data-testid="org-threads-origin"]`
const CHIP = `${CHIPS} [data-testid="org-threads-origin-chip"]`

test.setTimeout(300_000)
test.beforeAll(async ({ request }) => {
  let parts: SeedParts | undefined
  look = await seedLook(request, 'Origin strip', STAMP, (p) => { parts = p; return [] })
  const { walnutHome } = await discoverBrowserFixture(TEST_PORT)
  for (const [i, b] of BELOW.entries()) {
    const id = (await send<{ task: { id: string } }>(request, 'post', '/api/tasks', { title: b.title, project: look.project, source: 'local', parent_task_id: look.lead })).task.id
    look.made.push(id)
    await send(request, 'patch', `/api/tasks/${id}`, { threads_on: true })
    const t = parts!.thread(b.thread, b.name, [parts!.q(80 - i, `${b.name}?`, `${b.name}: said once.`)], 40 - i)
    fs.writeFileSync(`${walnutHome}/org/threads/${id}.json`, JSON.stringify({ version: 1, taskId: id, threads: [{ ...t, state: 'needs' }] }))
  }
})
test.afterAll(async ({ request }) => { await cleanLook(request, look) })

const WIDE: View = { width: 1440, height: 900, theme: 'light' }
const PHONE: View = { width: 390, height: 844, theme: 'light' }
const VIEWS: Array<{ name: string; view: View; phone: boolean }> = [
  { name: '390 x 844', view: PHONE, phone: true },
  { name: '359 x 640', view: { width: 359, height: 640, theme: 'light' }, phone: true },
  { name: '1440 x 900', view: WIDE, phone: false },
]

/** A still of the list's first look: the bar row, the chips and the first card, at most 1280 px wide. */
async function firstLook(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await framesDrawn(page, 6)
  const clip = await page.evaluate((rail) => {
    const box = document.querySelector<HTMLElement>(rail)!.getBoundingClientRect()
    const bar = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-list-bar"]`)!.getBoundingClientRect()
    const card = document.querySelector<HTMLElement>(`${rail} [data-testid="org-thread"]`)?.getBoundingClientRect()
    const x = Math.max(0, box.left), top = Math.max(0, bar.top - 8)
    return { x, y: top, width: Math.min(1280, box.right - x, window.innerWidth - x), height: Math.min(window.innerHeight, (card ? card.bottom : bar.bottom) + 8) - top }
  }, RAIL)
  await page.screenshot({ path: `${SHOTS}/${PHASE}-${name}.png`, clip })
}
/** A still of the Tree's part of the window around the rows of the tasks below. */
async function treeShot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await rowOf(page, BELOW[0].thread).scrollIntoViewIfNeeded()
  await framesDrawn(page, 6)
  const r = (await scroller(page).boundingBox())!
  await page.screenshot({ path: `${SHOTS}/${PHASE}-${name}.png`, clip: { x: r.x, y: r.y, width: Math.min(1280, r.width), height: r.height } })
}

/** The strip as drawn: its box, its chips' lines, the chip in use, and where the first card starts. */
const stripOf = (page: Page) => page.evaluate(({ chips, rail }) => {
  const strip = document.querySelector<HTMLElement>(chips)!
  const r1 = (n: number) => Math.round(n * 10) / 10
  const box = strip.getBoundingClientRect()
  const items = Array.from(strip.querySelectorAll<HTMLElement>('.wn-chip'))
  const more = strip.getAttribute('data-strip-more') ?? ''
  const on = items.find((c) => c.getAttribute('aria-pressed') === 'true')?.getBoundingClientRect()
  const cs = getComputedStyle(strip) as CSSStyleDeclaration & { webkitMaskImage?: string }
  return {
    height: r1(box.height), lines: new Set(items.map((c) => Math.round(c.getBoundingClientRect().top))).size, chips: items.length,
    scrollsSideways: strip.scrollWidth - strip.clientWidth, scrollsUpDown: strip.scrollHeight - strip.clientHeight, left: r1(strip.scrollLeft), more,
    fades: (cs.maskImage || cs.webkitMaskImage || 'none') !== 'none', touchAction: cs.touchAction,
    // The chip in use: whole inside the strip (to a pixel: widths are fractions, a scroll place is not), and not under an edge's 36 px fade.
    inUse: on ? { inside: on.left >= box.left - 1 && on.right <= box.right + 1, faded: (more.includes('left') && on.left < box.left + 36) || (more.includes('right') && on.right > box.right - 36) } : null,
    firstCard: r1(document.querySelector<HTMLElement>(`${rail} [data-testid="org-thread"]`)!.getBoundingClientRect().top),
  }
}, { chips: CHIPS, rail: RAIL })

/** Each chip brought into the strip, then a finger 21 px above and below its middle: does it land on that chip? */
const fingers = (page: Page) => page.evaluate((chips) => {
  const strip = document.querySelector<HTMLElement>(chips)!
  const was = strip.scrollLeft
  const out = Array.from(strip.querySelectorAll<HTMLElement>('.wn-chip')).map((c) => {
    strip.scrollLeft = Math.max(0, c.offsetLeft - (strip.clientWidth - c.offsetWidth) / 2)
    const r = c.getBoundingClientRect()
    const x = r.left + r.width / 2, y = r.top + r.height / 2
    const hit = (dy: number) => { const at = document.elementFromPoint(x, y + dy); return !!at && (at === c || c.contains(at)) || `${at?.tagName}.${at?.getAttribute('class')}` }
    return { chip: (c.textContent ?? '').trim(), width: Math.round(r.width), above: hit(-21), middle: hit(0), below: hit(21) }
  })
  strip.scrollLeft = was
  return out
}, CHIPS)

for (const p of VIEWS) {
  test(`the task filter is one line that scrolls sideways: ${p.name}`, async ({ page }) => {
    // The column of places takes the chips' place (threads_by_place, thread-places.spec.ts): the chips are drawn with it off.
    await openLook(page, look!, p.view, p.phone, ['threads_by_place'])
    await expect(page.locator(CHIP)).toHaveCount(2 + 1 + BELOW.length, { timeout: 30_000 })
    await expect.poll(async () => (await stripOf(page)).more, { message: 'the strip marks its right edge' }).toBe('right')
    const open = await stripOf(page)
    // The same chips as they stood before: wrapped, one line per chip that does not fit beside another.
    const wrapped = await page.evaluate(({ chips, rail }) => {
      const strip = document.querySelector<HTMLElement>(chips)!
      strip.classList.remove('wn-chips-strip')
      const top = document.querySelector<HTMLElement>(`${rail} [data-testid="org-thread"]`)!.getBoundingClientRect().top
      strip.classList.add('wn-chips-strip')
      return Math.round(top * 10) / 10
    }, { chips: CHIPS, rail: RAIL })
    note(`strip ${p.name}`, { ...open, firstCardWrapped: wrapped })
    await firstLook(page, `list-${p.view.width}`)

    expect(open.lines, 'every chip stands in one line').toBe(1)
    expect(open.height, 'the line is one finger tall on a phone, one chip tall wider').toBe(p.phone ? 44 : 24)
    expect(open.scrollsSideways, 'more chips than the line holds').toBeGreaterThan(0)
    expect(open.scrollsUpDown, 'the strip never scrolls up and down').toBe(0)
    expect(open.fades, 'the edge with more past it fades').toBe(true)
    expect(open.touchAction, 'a finger on the strip may still move the list').toBe('auto')
    expect(open.inUse, 'All is in use and in view as the list opens').toEqual({ inside: true, faded: false })
    expect(open.firstCard, 'the first card starts higher than under wrapped chips').toBeLessThan(wrapped - 44)

    const taps = p.phone ? await fingers(page) : []
    for (const t of taps) expect(t, `"${t.chip}" takes a finger`).toMatchObject({ above: true, middle: true, below: true })
    for (const t of taps) expect(t.width, `"${t.chip}" is a finger wide`).toBeGreaterThanOrEqual(44)

    // The Tab key walks every chip, each brought whole into the strip.
    await page.locator(CHIP).first().focus()
    for (let i = 0; i < open.chips; i++) {
      if (i) await page.keyboard.press('Tab')
      await expect.poll(() => page.evaluate((chips) => {
        const strip = document.querySelector<HTMLElement>(chips)!
        const el = document.activeElement as HTMLElement | null
        const box = strip.getBoundingClientRect(), r = el?.getBoundingClientRect()
        return { index: Array.from(strip.querySelectorAll('.wn-chip')).indexOf(el as Element), inside: !!r && r.left >= box.left - 1 && r.right <= box.right + 1 }
      }, CHIPS), { message: `Tab reaches chip ${i + 1} inside the strip` }).toEqual({ index: i, inside: true })
    }

    // A pointer that starts on the strip still scrolls the list up and down.
    const box = (await page.locator(CHIPS).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const from = await scroller(page).evaluate((el) => el.scrollTop)
    await page.mouse.wheel(0, 240)
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop), { message: 'the list scrolled under the strip' }).toBeGreaterThan(from)

    // The last chip, chosen: it stays whole in view, clear of a faded edge, and the strip says more is to its left.
    await page.locator(CHIP).last().click()
    await expect(page.locator(CHIP).last()).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => (await stripOf(page)).inUse, { message: 'the chosen chip is in view' }).toEqual({ inside: true, faded: false })
    expect((await stripOf(page)).more, 'more to the left of the last chip').toBe('left')
    // The list opened again (Tree and back draws the filter anew): the chip in use is brought into view.
    await treeKey(page).click()
    await expect(tree(page)).toBeVisible()
    await listKey(page).click()
    await expect(page.locator(CHIPS)).toBeVisible()
    await expect.poll(async () => (await stripOf(page)).inUse, { message: 'the chip in use is in view when the list opens' }).toEqual({ inside: true, faded: false })
    expect((await stripOf(page)).left, 'the strip opened scrolled to its chip').toBeGreaterThan(0)
  })
}

/** Every thread's state as drawn under `scope` (the cards of the List, or the rows of the Tree): its group, its word and its dot. */
const statesOf = (page: Page, scope: string) => page.evaluate(({ rail, scope }) => Array.from(document.querySelectorAll<HTMLElement>(`${rail} ${scope} li[data-thread-id]:not([data-copy])`)).flatMap((li) => {
  const state = li.querySelector<HTMLElement>('[data-testid="org-thread-state"]')
  const dot = state?.querySelector('i')
  const name = li.querySelector('[data-testid="org-thread-title"]')
  if (!state || !dot || !name) return []
  const d = dot.getBoundingClientRect(), n = name.getBoundingClientRect()
  return [{ id: li.dataset.threadId ?? '', group: state.dataset.group ?? '', word: (state.textContent ?? '').trim(), paint: getComputedStyle(dot).backgroundColor, width: d.width, height: d.height, beforeName: d.right <= n.left }]
}), { rail: RAIL, scope })

for (const v of [VIEWS[2], VIEWS[0]]) {
  test(`a Tree row says its thread's state as its card does, a row that needs him with the card's own dot: ${v.name}`, async ({ page }) => {
    await openLook(page, look!, v.view, v.phone)
    // The state every card of the list draws: its group's dot and word.
    await expect(page.locator(`${RAIL} [data-testid="org-thread-state"][data-group="needs"] i`).first()).toBeAttached({ timeout: 30_000 })
    await expect(page.locator(`${RAIL} [data-testid="org-threads"] .is-soon`)).toHaveCount(0, { timeout: 120_000 })
    const cards = new Map((await statesOf(page, '[data-testid="org-threads"]')).map((c) => [c.id, c]))
    await treeKey(page).click()
    await expect(rowOf(page, BELOW[0].thread)).toBeVisible({ timeout: 30_000 })
    const rows = await statesOf(page, '[data-testid="org-threads-tree"]')
    const needs = rows.filter((r) => r.group === 'needs')
    note(`tree ${v.name}`, { rows: rows.length, needs: needs.length })
    await treeShot(page, `tree-${v.view.width}`)

    expect(needs.length, 'a row that needs him').toBeGreaterThan(0)
    expect(rows.length - needs.length, 'a row that does not').toBeGreaterThan(0)
    expect(needs.map((r) => r.id), 'the task below that asks him is one').toContain(BELOW[0].thread)
    // One way of marking: the row's dot and word are its card's, the dot before its name.
    for (const r of rows) {
      const card = cards.get(r.id)
      if (!card) continue
      expect({ group: r.group, word: r.word, paint: r.paint, width: r.width, height: r.height }, `${r.id}: the row's state is its card's`).toEqual({ group: card.group, word: card.word, paint: card.paint, width: card.width, height: card.height })
      expect(r.beforeName, `${r.id}: the dot stands before the name`).toBe(true)
    }
    expect(rows.filter((r) => cards.has(r.id)).length, 'rows read against their cards').toBeGreaterThan(0)
    // No second mark: the dot the retired tree drew on its own is gone.
    await expect(page.locator(`${RAIL} [data-testid="org-request-tree-signal"]`)).toHaveCount(0)
  })
}
