/**
 * The keys of the Threads list's bar row on a phone, and the Organize menu they open
 * (web/src/components/org/ThreadListBar.tsx, ThreadOrganizeMenu.tsx; the family rules are in
 * web/src/styles/choice-controls.css, buttons.css and overlay-family.css). A review of real stills at
 * 390 px found two things, each held here as its class:
 *
 *  - keys standing side by side in one line read as one line: the List / Tree switch and the Organize
 *    key are drawn at one height, on one middle line, and each still takes a finger (44 px about its
 *    middle, reached by a real probe above and below it, never a neighbour's). The keys take no line
 *    of their own: they stand at the right of the row's FIRST line, the count's, and the row is that
 *    line alone, whatever needs him (to read or to decide: one count);
 *  - the Organize menu is never taller than the room the window gives it: its box is inside the
 *    window and under the phone's top bar, it scrolls inside itself when it must, its first and last
 *    rows can be reached, and Escape gives the focus back to the Organize key with no menu left.
 *
 * At 390 x 844, 359 x 780, 359 x 640 and a phone held sideways (844 x 390, a touch screen). Made-up threads only
 * (thread-look-helpers.ts). Stills go to LOOK_SHOTS, named by LOOK_PHASE.
 */
import { expect, test, type Locator, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'
import { RAIL, type View } from './thread-leave-stay-helpers'
import { PHASE, SHOTS, cleanLook, note, openLook, seedLook, type Look } from './thread-look-helpers'
import { KEYS_BESIDE, ORGANIZE_WORD, firstLineOf, firstLineSays, keysBesideFirstLine, type FirstLine } from './thread-clear-all-top-helpers'

const STAMP = `${Date.now().toString(36)}${process.pid.toString(36)}`
let look: Look | undefined

test.setTimeout(300_000)
test.beforeAll(async ({ request }) => { look = await seedLook(request, 'Bar phone keys', STAMP) })
test.afterAll(async ({ request }) => { await cleanLook(request, look) })

const PHONES: Array<{ name: string; view: View }> = [
  { name: '390 x 844', view: { width: 390, height: 844, theme: 'light' } },
  { name: '359 x 780', view: { width: 359, height: 780, theme: 'light' } },
  { name: '359 x 640', view: { width: 359, height: 640, theme: 'light' } },
]
const SIDEWAYS: View = { width: 844, height: 390, theme: 'light' }

/** A still of the bar row and the first card under it, whole, nothing cropped away. */
async function barShot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await framesDrawn(page, 6)
  const clip = await page.evaluate((rail) => {
    const bar = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-list-bar"]`)!.getBoundingClientRect()
    const card = document.querySelector<HTMLElement>(`${rail} [data-testid="org-thread"]`)?.getBoundingClientRect()
    const top = Math.max(0, bar.top - 8)
    return { x: 0, y: top, width: Math.min(1280, window.innerWidth), height: Math.min(window.innerHeight, (card ? card.bottom : bar.bottom) + 8) - top }
  }, RAIL)
  await page.screenshot({ path: `${SHOTS}/${PHASE}-${name}.png`, clip })
}

/** Every key of the keys' line: its drawn box, and whether a finger 21 px above and below its middle still lands on it. */
const keysOf = (page: Page) => page.evaluate((rail) => {
  const line = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-list-bar-keys"]`)!
  const bar = document.querySelector<HTMLElement>(`${rail} [data-testid="thread-list-bar"]`)!
  const r1 = (n: number) => Math.round(n * 10) / 10
  const probe = (el: Element) => {
    const r = el.getBoundingClientRect()
    const x = r.left + r.width / 2, y = r.top + r.height / 2
    const hit = (dy: number) => { const at = document.elementFromPoint(x, y + dy); return !!at && (at === el || el.contains(at)) || `${at?.tagName}.${at?.getAttribute('class')}` }
    return { above: hit(-21), middle: hit(0), below: hit(21) }
  }
  // What a key draws: its box, less the padding its ground does not paint (a ground clipped to the
  // content box: the switch's track, whose padding is only the room for its targets).
  const drawn = Array.from(line.children).map((el) => {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    const bare = cs.backgroundClip === 'content-box'
    const top = r.top + (bare ? parseFloat(cs.paddingTop) : 0), bottom = r.bottom - (bare ? parseFloat(cs.paddingBottom) : 0)
    return { key: el.classList.contains('wn-seg') ? 'switch' : (el.textContent ?? '').trim(), top: r1(top), height: r1(bottom - top), middle: r1((top + bottom) / 2), box: r1(r.height) }
  })
  const taps = Array.from(line.querySelectorAll('.wn-seg-item, .btn')).map((el) => ({ key: (el.textContent ?? '').trim(), height: r1(el.getBoundingClientRect().height), width: r1(el.getBoundingClientRect().width), ...probe(el) }))
  const strip = line.querySelector<HTMLElement>('.wn-seg')
  // The count key at the row's left, and the row's width inside its padding (what its layout follows).
  const countKey = bar.querySelector<HTMLElement>('[data-testid="thread-sweep-key"]')
  const count = countKey?.getBoundingClientRect()
  const organize = line.querySelector<HTMLElement>('[data-testid="thread-organize-key"]')
  const shown = (el: Element | null | undefined) => !!el && el.getBoundingClientRect().width > 1
  // Whether a key's words are cut in its own box, and whether two keys' boxes meet.
  const pressed = [countKey, ...Array.from(line.querySelectorAll<HTMLElement>('.wn-seg-item, .btn'))].filter((el): el is HTMLElement => !!el && el.getBoundingClientRect().width > 0)
  const cut = pressed.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => (el.textContent ?? '').trim())
  const rowBox = bar.getBoundingClientRect()
  const out = pressed.filter((el) => { const r = el.getBoundingClientRect(); return r.left < rowBox.left - 0.5 || r.right > rowBox.right + 0.5 }).map((el) => (el.textContent ?? '').trim())
  const meet: string[] = []
  for (let i = 0; i < pressed.length; i++) for (let j = i + 1; j < pressed.length; j++) {
    const a = pressed[i]!, b = pressed[j]!
    // The two segments of List / Tree are one control, drawn touching.
    if (a.classList.contains('wn-seg-item') && b.classList.contains('wn-seg-item')) continue
    const x = a.getBoundingClientRect(), y = b.getBoundingClientRect()
    if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 0.5 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 0.5) meet.push(`${(a.textContent ?? '').trim()} / ${(b.textContent ?? '').trim()}`)
  }
  // The row's lines: the middle lines of all it draws (the count key, each line under the count, the keys).
  const parts = [countKey, ...Array.from(bar.querySelectorAll('.thread-sweep > p')), line].filter((el): el is HTMLElement => !!el && el.getBoundingClientRect().height > 0)
  const lines = new Set(parts.map((el) => { const r = el.getBoundingClientRect(); return Math.round(r.top + r.height / 2) })).size
  const pad = getComputedStyle(bar)
  return {
    bar: r1(bar.getBoundingClientRect().height), lines, line: r1(line.getBoundingClientRect().height), drawn, taps,
    inner: r1(bar.getBoundingClientRect().width - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight)),
    count: countKey && count ? { middle: r1(count.top + count.height / 2), right: r1(count.right), words: (countKey.textContent ?? '').trim(), name: countKey.getAttribute('aria-label') ?? '', arrow: shown(countKey.querySelector('.thread-sweep-go')), tap: probe(countKey) } : null,
    cut, out, meet,
    organize: organize ? { name: organize.getAttribute('aria-label') ?? (organize.textContent ?? '').trim(), word: shown(organize.querySelector('.btn-reserve')), icon: shown(organize.querySelector('.org-organize-icon')) } : null, keysLeft: r1(line.getBoundingClientRect().left),
    // The switch's own scroller never scrolls up and down (its targets fit inside it).
    stripScrolls: strip ? strip.scrollHeight - strip.clientHeight : 0,
    wraps: line.scrollWidth - line.clientWidth,
  }
}, RAIL)

/**
 * The row's rule on a phone, read from one drawing of it: the keys take no line of their own; a line
 * is a finger tall. So the row is one line, the count's, with the keys at its right (the one rule of
 * the row, read by firstLineOf for every spec that checks it). `width`: the phone's.
 */
function rowHolds(at: Awaited<ReturnType<typeof keysOf>>, line: FirstLine, width: number): void {
  expect(at.drawn.length, 'the switch and the Organize key stand in the line').toBeGreaterThanOrEqual(2)
  const heights = at.drawn.map((d) => d.height)
  expect.soft(Math.max(...heights) - Math.min(...heights), `the keys' drawn heights differ by (px): ${JSON.stringify(at.drawn)}`).toBeLessThanOrEqual(0.5)
  const middles = at.drawn.map((d) => d.middle)
  expect.soft(Math.max(...middles) - Math.min(...middles), 'the keys stand on one middle line').toBeLessThanOrEqual(0.5)
  // No key's box (its drawing and the room of its targets) is taller than the line: the line does not grow for a key.
  expect.soft(Math.max(...at.drawn.map((d) => d.box)), 'the tallest key\'s box against the line').toBeLessThanOrEqual(at.line + 0.5)
  for (const t of at.taps) {
    expect.soft([t.above, t.middle, t.below], `"${t.key}" takes a finger 44 px tall about its middle`).toEqual([true, true, true])
    expect.soft(t.width, `"${t.key}" is a finger wide`).toBeGreaterThanOrEqual(44)
  }
  // Nothing he presses is cut, out of the row or over another key.
  expect.soft(at.cut, 'keys whose words are cut').toEqual([])
  expect.soft(at.out, 'keys that run out of the row').toEqual([])
  expect.soft(at.meet, 'keys whose boxes meet').toEqual([])
  // From the keys' threshold up (a phone at 390) the keys stand at the right of the row's first line, on
  // its middle line and clear of its key; under it (a row narrower than a phone at 359) on the line under the count.
  // The keys take no line of their own at either width (2026-12-23: at 359 they did, and the row with
  // nothing but a count was 98 px, not 52): the row has the count's line alone, a finger tall, inside
  // the row's 8 px of padding.
  expect.soft(at.count, 'the fixture has cards that need him: the count key is in the row').not.toBeNull()
  expect.soft(at.inner, `a phone ${width} px wide holds the keys beside the row's first line`).toBeGreaterThanOrEqual(KEYS_BESIDE)
  expect.soft(at.lines, 'the row\'s lines: the count\'s with the keys in it').toBe(1)
  expect.soft(at.bar, 'a row of one line is this tall (px)').toBe(8 + 44)
  if (at.count) {
    // The count key shows that it goes somewhere: an arrow after its words, and a name that says what a press does.
    expect.soft(at.count.arrow, 'the count key draws its arrow').toBe(true)
    expect.soft(at.count.name, 'the count key\'s name starts with the words it shows').toContain(at.count.words)
    expect.soft(at.count.name, 'the count key\'s name says where a press goes').toMatch(/go to the next card$/)
    expect.soft([at.count.tap.above, at.count.tap.middle, at.count.tap.below], 'the count key takes a finger 44 px tall about its middle').toEqual([true, true, true])
    // Organize keeps its name at every width; its word shows exactly where the count's line has room for it.
    expect.soft(at.organize?.name, 'the Organize key keeps its name').toBe('Organize')
    expect.soft(at.organize && [at.organize.word, at.organize.icon], `a row ${at.inner} px wide: Organize says its word from the word's threshold, and is its icon under it`).toEqual(at.inner >= ORGANIZE_WORD ? [true, false] : [false, true])
    if (keysBesideFirstLine(line)) {
      expect.soft(line.apart, firstLineSays(line)).toBeLessThanOrEqual(0.5)
      expect.soft(line.clear, 'the keys start clear of the count key (px)').toBeGreaterThanOrEqual(8)
    } else expect.soft(at.drawn[0]!.top - at.count.middle, `a row ${at.inner} px wide: the keys stand on the line under the count`).toBeGreaterThanOrEqual(22)
  }
  expect.soft(at.stripScrolls, 'the switch scrolls up and down by (px)').toBeLessThanOrEqual(0)
  expect.soft(at.wraps, 'the keys\' line is cut sideways by (px)').toBeLessThanOrEqual(0)
}

for (const p of PHONES) {
  test(`the keys of one line are drawn at one height and each takes a finger: ${p.name}`, async ({ page }) => {
    await openLook(page, look!, p.view, true)
    const at = await keysOf(page)
    const line = await firstLineOf(page)
    note(`keys ${p.name}`, at)
    await barShot(page, `bar-${p.view.width}x${p.view.height}`)
    rowHolds(at, line, p.view.width)
    expect(test.info().errors, 'see the soft failures above').toEqual([])
  })
}

const key = (page: Page) => page.locator(`${RAIL} [data-testid="thread-organize-key"]`)
async function openMenu(page: Page): Promise<Locator> {
  await key(page).click()
  const menu = page.getByTestId('thread-organize-menu')
  await expect(menu.getByTestId('thread-organize-row').first()).toBeVisible({ timeout: 30_000 })
  await framesDrawn(page, 8)
  return menu
}

/** The menu's box against the window, the top bar and the part of the window the phone shows. */
const menuAt = (page: Page) => page.evaluate(() => {
  const menu = document.querySelector<HTMLElement>('[data-testid="thread-organize-menu"]')!
  const m = menu.getBoundingClientRect()
  const bar = document.querySelector<HTMLElement>('.phone-topbar')?.getBoundingClientRect()
  const vv = window.visualViewport
  const r1 = (n: number) => Math.round(n * 10) / 10
  const focus = document.activeElement as HTMLElement | null
  const f = focus && menu.contains(focus) ? focus.getBoundingClientRect() : null
  return {
    window: { width: window.innerWidth, height: window.innerHeight }, seen: vv ? r1(vv.height + vv.offsetTop) : window.innerHeight,
    topBar: bar ? r1(bar.bottom) : 0, top: r1(m.top), bottom: r1(m.bottom), left: r1(m.left), right: r1(m.right), height: r1(m.height),
    inside: menu.scrollHeight - menu.clientHeight, scrolled: r1(menu.scrollTop), overflow: getComputedStyle(menu).overflowY,
    focus: f ? { testid: focus!.getAttribute('data-testid'), top: r1(f.top), bottom: r1(f.bottom) } : null,
  }
})

async function menuFits(page: Page, name: string): Promise<void> {
  const menu = await openMenu(page)
  const at = await menuAt(page)
  note(`menu ${name}`, at)
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${PHASE}-menu-${name}.png` })
  expect.soft(at.top, 'the menu starts under the top bar').toBeGreaterThanOrEqual(at.topBar - 0.5)
  expect.soft(at.bottom, 'the menu ends inside the window').toBeLessThanOrEqual(Math.min(at.window.height, at.seen) + 0.5)
  expect.soft(at.left, 'the menu starts inside the window').toBeGreaterThanOrEqual(0)
  expect.soft(at.right, 'the menu ends inside the window').toBeLessThanOrEqual(at.window.width + 0.5)
  if (at.inside > 0) expect.soft(at.overflow, 'a menu taller than its room scrolls inside itself').toBe('auto')
  // Its last control, then its first: each is whole inside the menu's box, so inside the window.
  for (const [press, which] of [['End', 'last'], ['Home', 'first']] as const) {
    await page.keyboard.press(press)
    await framesDrawn(page, 6)
    const to = await menuAt(page)
    note(`menu ${name} ${which}`, to)
    expect.soft(to.focus, `the ${which} control holds the focus`).not.toBeNull()
    if (to.focus) {
      expect.soft(to.focus.top, `the ${which} control starts inside the menu`).toBeGreaterThanOrEqual(to.top - 0.5)
      expect.soft(to.focus.bottom, `the ${which} control ends inside the menu`).toBeLessThanOrEqual(to.bottom + 0.5)
      expect.soft(to.focus.bottom, `the ${which} control ends inside the window`).toBeLessThanOrEqual(to.window.height + 0.5)
    }
    if (which === 'last' && SHOTS && at.inside > 0) await page.screenshot({ path: `${SHOTS}/${PHASE}-menu-${name}-end.png` })
  }
  // The foot under the rows is reached by scrolling the menu to its end.
  await menu.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await framesDrawn(page, 4)
  const foot = await menu.getByTestId('thread-organize-foot').evaluate((el) => { const r = el.getBoundingClientRect(); const m = el.parentElement!.getBoundingClientRect(); return { under: Math.round((r.bottom - m.bottom) * 10) / 10 } })
  expect.soft(foot.under, 'the foot ends under the menu\'s box by (px)').toBeLessThanOrEqual(0.5)
  // Escape: no menu, and the focus is on the Organize key, on no row of a closed menu.
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  const back = await page.evaluate(() => ({ on: document.activeElement?.getAttribute('data-testid') ?? null, rows: document.querySelectorAll('[data-testid="thread-organize-row"]').length }))
  expect.soft(back, 'the focus is back on the Organize key and no row is left').toEqual({ on: 'thread-organize-key', rows: 0 })
  expect(test.info().errors, 'see the soft failures above').toEqual([])
}

for (const p of PHONES) {
  test(`the Organize menu is inside the window and every row can be reached: ${p.name}`, async ({ page }) => {
    await openLook(page, look!, p.view, true)
    await menuFits(page, `${p.view.width}x${p.view.height}`)
  })
}

test.describe('a phone held sideways', () => {
  test.use({ hasTouch: true })
  test('the Organize menu is inside the window and every row can be reached: 844 x 390', async ({ page }) => {
    await openLook(page, look!, SIDEWAYS, true)
    await menuFits(page, '844x390')
  })
})
