/**
 * The session composer card keeps its G4 milky-glass recipe at the readability
 * floor, in both themes.
 *
 * Origin: "need more fuzzy for the background, the text should be super clear
 * even if there is text in the background". Back then the composer was an
 * overlay the transcript scrolled UNDER, so the card AND a masked wash on the
 * wrapper (for the notes bar / recap tip / send-error rows riding above the
 * card) had to be opaque and blurred enough to keep chrome text crisp over
 * message text.
 *
 * The composer is in flow now (2026-09-18, composer-in-flow-helpers.ts): the
 * scroller ends where it starts and nothing scrolls under those rows, so the
 * wrapper's wash is gone by design and is deliberately NOT asserted here any
 * more. What remains is the card's own material (the recipe the user tuned),
 * and the wrapper must still not carry a blur of its own (a backdrop-filter on
 * the element itself would make it the containing block for every popover it
 * anchors: command palette, file mention, btw).
 *
 * SURFACE NOTE (P1 of "remove the main agent"): the home page's own
 * `.chat-composer-overlay` is GONE — the chat spot is an Ask Walnut session view,
 * so its composer IS a `.session-panel-input`.
 */

import { test, expect } from '@playwright/test'
import { cssColorToRgba } from './css-color'

/** Parse a computed color into [r,g,b,a]; alpha is 1 when opaque. */
const parseColor = cssColorToRgba

/** Readability floor from globals.css: never clearer than 0.84, blur >= 36px. */
const MIN_ALPHA = 0.84
const MIN_BLUR = 36

/** The seeded fixture session, restored as a column the way the session specs do. */
async function openSeededSession(page: import('@playwright/test').Page): Promise<void> {
  await page.addInitScript(() => {
    sessionStorage.setItem('open-walnut-home-session-columns',
      JSON.stringify([{ id: 'pw-normal-session', locked: false }]))
  })
  await page.goto('/')
}

const composer = (page: import('@playwright/test').Page) =>
  page.locator('.session-panel[data-session-id="pw-normal-session"] .session-panel-input').first()

test('session composer card keeps its glass at the readability floor', async ({ page }) => {
  await openSeededSession(page)

  const wrapper = composer(page)
  await expect(wrapper).toBeVisible({ timeout: 15_000 })

  // ── 1. The wrapper element itself must NOT carry a blur (containing-block trap) ──
  const wrapperSelf = await wrapper.evaluate(el => {
    const s = getComputedStyle(el)
    return { blur: s.backdropFilter || s.webkitBackdropFilter, border: s.borderTopWidth, position: s.position }
  })
  expect(wrapperSelf.blur === 'none' || wrapperSelf.blur === '').toBe(true)
  expect(wrapperSelf.border, 'no border-top, the card carries the edge').toBe('0px')
  // In flow, positioned so ChatInput's popovers can anchor to it, never absolute.
  expect(wrapperSelf.position).toBe('relative')

  // ── 2. The composer card's own glass is at the readability floor ──
  const card = wrapper.locator('.chat-input-box')
  await expect(card).toBeVisible()
  const cardGlass = await card.evaluate(el => {
    const s = getComputedStyle(el)
    const before = getComputedStyle(el, '::before')
    return {
      background: s.backgroundColor,
      blur: before.backdropFilter || before.webkitBackdropFilter,
    }
  })
  expect(parseColor(cardGlass.background)[3]).toBeGreaterThanOrEqual(MIN_ALPHA)
  expect(Number(/blur\(([\d.]+)px\)/.exec(cardGlass.blur)?.[1] ?? 0)).toBeGreaterThanOrEqual(MIN_BLUR)
})

test('dark theme keeps the same opacity floor', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => {
    try { localStorage.setItem('open-walnut-theme', 'dark') } catch { /* storage disabled */ }
    document.documentElement.setAttribute('data-theme', 'dark')
  })
  await openSeededSession(page)

  const card = composer(page).locator('.chat-input-box')
  await expect(card).toBeVisible({ timeout: 15_000 })

  // color-mix(... 88%, transparent) must resolve to a real alpha at/above the
  // floor — the dark tokens are a separate code path from the light ones and were
  // the half of the recipe most likely to be left at the old 68%.
  const background = await card.evaluate(el => getComputedStyle(el).backgroundColor)
  expect(parseColor(background)[3], background).toBeGreaterThanOrEqual(MIN_ALPHA)
})

// 2026-11-29, the user: a key that cannot be pressed is never translucent. With nothing typed the
// send key is off: the off key's fill and words (styles/buttons.css), at full strength, its arrow at
// 4.5:1 or more on the box, in both themes.
for (const theme of ['light', 'dark'] as const) {
  test(`${theme}: an empty composer's send key reads off at full strength`, async ({ page }) => {
    if (theme === 'dark') {
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.addInitScript(() => {
        try { localStorage.setItem('open-walnut-theme', 'dark') } catch { /* storage disabled */ }
        document.documentElement.setAttribute('data-theme', 'dark')
      })
    }
    await openSeededSession(page)
    const box = composer(page).locator('.chat-input-box')
    await expect(box).toBeVisible({ timeout: 15_000 })
    const send = composer(page).locator('.wn-input-send').first()
    await expect(send).toBeDisabled()
    await send.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))))
    const look = await send.evaluate((el) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--btn-off-text)'
      probe.style.backgroundColor = 'var(--btn-off-fill)'
      el.parentElement!.append(probe)
      const p = getComputedStyle(probe)
      const want = { color: p.color, fill: p.backgroundColor }
      probe.remove()
      // What lies under the key, outermost first: the page, then each painted box up to the key's parent.
      const under: string[] = []
      for (let n: Element | null = el.parentElement; n; n = n.parentElement) under.unshift(getComputedStyle(n).backgroundColor)
      const cs = getComputedStyle(el)
      let chain = 1
      for (let n: Element | null = el; n; n = n.parentElement) chain *= Number(getComputedStyle(n).opacity)
      return { color: cs.color, fill: cs.backgroundColor, filter: cs.filter, chain, want, under }
    })
    expect(look.color).toBe(look.want.color)
    expect(look.fill).toBe(look.want.fill)
    expect(look.filter).toBe('none')
    expect(look.chain).toBe(1)
    // Its words against the fill as composited over the box: at least 4.5:1.
    const over = (top: number[], bottom: number[]) => top.slice(0, 3).map((c, i) => c * top[3] + bottom[i] * (1 - top[3]))
    let ground = [255, 255, 255]
    for (const c of [...look.under, look.fill]) ground = over(parseColor(c), ground)
    const lum = (rgb: number[]) => {
      const [r, g, b] = rgb.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 })
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [a, b] = [lum(parseColor(look.color)), lum(ground)]
    expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5)
  })
}
