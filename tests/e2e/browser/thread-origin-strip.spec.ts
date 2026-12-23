/**
 * Two things a lead reads first on its Threads list, each held here as its class
 * (web/src/components/org/ThreadOriginFilter.tsx, request-view-tree.tsx; a review of the list's
 * navigation at 390 and 359 px):
 *
 *  - the task filter on a phone is ONE line that scrolls sideways (ChipGroup `strip`,
 *    web/src/styles/choice-controls.css), never a line per chip: with a chip per task below, each a
 *    long name, the chips took five lines and the first card started half a screen down. The chip in
 *    use is in view when the list opens and after it is chosen, clear of the strip's faded edges;
 *    every chip takes a finger (44 px about its middle); the strip marks an edge with more past it;
 *    the Tab key reaches every chip, each brought into the strip; the strip itself never scrolls up
 *    and down, and the list still scrolls under a pointer that starts on it. Wider than a phone the
 *    chips wrap as before.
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

/** Three more tasks below, each with a long name; the first asks him, the others only tell him. */
const BELOW = [
  { title: `Water the beds before the heat ${STAMP}`, thread: 'th-0f91000000000', name: 'Which hose for the beds', needs: true },
  { title: `Mend the shed roof and its gutter ${STAMP}`, thread: 'th-0f92000000000', name: 'Roof felt is on', needs: false },
  { title: `Turn the compost heap twice a week ${STAMP}`, thread: 'th-0f93000000000', name: 'Compost is turned', needs: false },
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
    fs.writeFileSync(`${walnutHome}/org/threads/${id}.json`, JSON.stringify({ version: 1, taskId: id, threads: [b.needs ? { ...t, state: 'needs' } : t] }))
  }
})
test.afterAll(async ({ request }) => { await cleanLook(request, look) })

const PHONES: Array<{ name: string; view: View }> = [
  { name: '390 x 844', view: { width: 390, height: 844, theme: 'light' } },
  { name: '359 x 640', view: { width: 359, height: 640, theme: 'light' } },
]
const WIDE: View = { width: 1440, height: 900, theme: 'light' }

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
    // The chip in use: whole inside the strip, and not under an edge's 36 px fade.
    inUse: on ? { inside: on.left >= box.left - 0.5 && on.right <= box.right + 0.5, faded: (more.includes('left') && on.left < box.left + 36) || (more.includes('right') && on.right > box.right - 36) } : null,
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
    const hit = (dy: number) => { const at = document.elementFromPoint(x, y + dy); return !!at && (at === c || c.contains(at)) }
    return { chip: (c.textContent ?? '').trim(), width: Math.round(r.width), above: hit(-21), middle: hit(0), below: hit(21) }
  })
  strip.scrollLeft = was
  return out
}, CHIPS)

for (const p of PHONES) {
  test(`the task filter is one line that scrolls sideways on a phone: ${p.name}`, async ({ page }) => {
    await openLook(page, look!, p.view, true)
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
    expect(open.height, 'the line is one finger tall').toBe(44)
    expect(open.scrollsSideways, 'more chips than the line holds').toBeGreaterThan(0)
    expect(open.scrollsUpDown, 'the strip never scrolls up and down').toBe(0)
    expect(open.fades, 'the edge with more past it fades').toBe(true)
    expect(open.touchAction, 'a finger on the strip may still move the list').toBe('auto')
    expect(open.inUse, 'All is in use and in view as the list opens').toEqual({ inside: true, faded: false })
    expect(open.firstCard, 'the first card starts higher than under wrapped chips').toBeLessThan(wrapped - 44)

    const taps = await fingers(page)
    for (const t of taps) expect(t, `"${t.chip}" takes a finger`).toMatchObject({ above: true, middle: true, below: true })
    for (const t of taps) expect(t.width, `"${t.chip}" is a finger wide`).toBeGreaterThanOrEqual(44)

    // The Tab key walks every chip, each brought whole into the strip.
    await page.locator(CHIP).first().focus()
    for (let i = 0; i < open.chips; i++) {
      if (i) await page.keyboard.press('Tab')
      const at = await page.evaluate((chips) => {
        const strip = document.querySelector<HTMLElement>(chips)!
        const el = document.activeElement as HTMLElement | null
        const box = strip.getBoundingClientRect(), r = el?.getBoundingClientRect()
        return { index: Array.from(strip.querySelectorAll('.wn-chip')).indexOf(el as Element), inside: !!r && r.left >= box.left - 0.5 && r.right <= box.right + 0.5 }
      }, CHIPS)
      expect(at, `Tab reaches chip ${i + 1} inside the strip`).toEqual({ index: i, inside: true })
    }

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

    // A pointer that starts on the strip still scrolls the list up and down.
    await page.locator(CHIP).first().click()
    await expect(page.locator(CHIP).first()).toHaveAttribute('aria-pressed', 'true')
    const box = (await page.locator(CHIPS).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const from = await scroller(page).evaluate((el) => el.scrollTop)
    await page.mouse.wheel(0, 240)
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop), { message: 'the list scrolled under the strip' }).toBeGreaterThan(from)
  })
}

test('wider than a phone the task filter wraps as before, with no strip', async ({ page }) => {
  await openLook(page, look!, WIDE)
  await expect(page.locator(CHIP)).toHaveCount(2 + 1 + BELOW.length, { timeout: 30_000 })
  const at = await stripOf(page)
  note('strip 1440', at)
  await firstLook(page, 'list-1440')
  expect(at.scrollsSideways, 'nothing to scroll').toBe(0)
  expect(at.more, 'no edge mark').toBe('')
  expect(await page.locator(CHIPS).evaluate((el) => getComputedStyle(el).flexWrap), 'the chips wrap').toBe('wrap')
})

/** Every row of the Tree: its counts, whether it carries the dot, and where its name starts inside its key. */
const rowsOf = (page: Page) => page.evaluate((rail) => Array.from(document.querySelectorAll<HTMLElement>(`${rail} [data-testid="org-threads-tree"] [data-testid="org-request-tree-open"]`)).map((key) => {
  const dot = key.querySelector<HTMLElement>('[data-testid="org-request-tree-signal"] i')
  const name = key.querySelector<HTMLElement>('.org-request-tree-title, .org-request-tree-name')!
  const d = dot?.getBoundingClientRect(), n = name.getBoundingClientRect()
  return {
    id: key.closest('[data-thread-id]')?.getAttribute('data-thread-id') ?? '', counts: key.querySelector('[data-testid="org-request-tree-counts"]')?.textContent ?? '',
    dot: d ? { paint: getComputedStyle(dot!).backgroundColor, width: d.width, height: d.height, beforeName: d.right <= n.left, onNameLine: d.top >= n.top - 1 && d.bottom <= n.bottom + 1 } : null,
    nameAt: Math.round((n.left - key.getBoundingClientRect().left) * 10) / 10,
  }
}), RAIL)

for (const v of [{ name: '1440 x 900', view: WIDE, phone: false }, { name: '390 x 844', view: PHONES[0].view, phone: true }]) {
  test(`a Tree row that needs him carries the card's Needs you dot, and names stay in one column: ${v.name}`, async ({ page }) => {
    await openLook(page, look!, v.view, v.phone)
    // The dot a card's head draws for Needs you, read off a card of the list.
    const card = page.locator(`${RAIL} [data-testid="org-thread-state"][data-group="needs"] i`).first()
    await expect(card).toBeAttached({ timeout: 30_000 })
    const cardDot = await card.evaluate((el) => ({ paint: getComputedStyle(el).backgroundColor, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))
    await treeKey(page).click()
    await expect(rowOf(page, BELOW[0].thread)).toBeVisible({ timeout: 30_000 })
    const rows = await rowsOf(page)
    const needs = rows.filter((r) => /\bneeds? you\b/.test(r.counts))
    note(`tree ${v.name}`, { rows: rows.length, needs: needs.length, cardDot, nameAt: [...new Set(rows.map((r) => r.nameAt))] })
    await treeShot(page, `tree-${v.view.width}`)

    expect(needs.length, 'a row that needs him').toBeGreaterThan(0)
    expect(rows.length - needs.length, 'a row that does not').toBeGreaterThan(0)
    expect(needs.map((r) => r.id), 'the task below that asks him is one').toContain(BELOW[0].thread)
    for (const r of rows) {
      if (/\bneeds? you\b/.test(r.counts)) expect(r.dot, `"${r.counts}" (${r.id}) carries the card's dot before its name`).toEqual({ ...cardDot, beforeName: true, onNameLine: true })
      else expect(r.dot, `"${r.counts}" (${r.id}) carries no dot`).toBeNull()
    }
    expect(new Set(rows.map((r) => r.nameAt)).size, 'every name starts at one place in its key').toBe(1)
  })
}
