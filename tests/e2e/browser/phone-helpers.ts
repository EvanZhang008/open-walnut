/**
 * Shared checks for the phone specs (spec section 7).
 *
 * - findSmallTargets: every visible control a finger can hit must offer a
 *   44 x 44 hit area. The element's own box counts, and so does a `::before`
 *   that extends it: four probes 22 px from the center must land on the
 *   element (elementFromPoint). Inline links in message and note text are
 *   exempt, as is anything aria-hidden.
 * - findSmallText: every visible text node renders at 12 px or more.
 * - injectSafeArea / setKeyboardInset: Playwright draws no notch and no
 *   keyboard, so the specs write the CSS variables the phone rules read.
 * - expectPageNameForReaders: on a phone a title that is the page's name
 *   (`.page-name`, page-head.css) is kept for screen readers only. Playwright
 *   calls that 1 px box visible, so `toBeHidden()` can never pass on it.
 */
import { devices, expect, type Locator, type Page } from '@playwright/test'

export const PHONE = devices['iPhone 15']
export const PHONE_LANDSCAPE = devices['iPhone 15 landscape']

export interface SmallTarget { tag: string; label: string; width: number; height: number; x: number; y: number }

export const TARGET_SELECTOR = 'button, a[href], [role=button], input, select, textarea, [role=menuitem], [role=tab]'
// Message text renders under .markdown-body: its inline links are exempt too.
const EXEMPT_SELECTOR = '.markdown a, .markdown-body a, .note-body a'

/** `covered`: also report a target whose centre another target's ::before reaches over from outside
 *  its own box (the neighbour takes its tap); by default such a target is skipped as on another layer.
 *  `sameLayer`: a coverer inside a dialog or a menu counts when the target is in that dialog or menu
 *  too. Without it every coverer in a dialog is read as a layer above the page, so a check rooted in
 *  a dialog reports none (2026-12-22, a design review of the three sheets of phone-portal-layers). */
export async function findSmallTargets(page: Page, root = 'body', selector = TARGET_SELECTOR, opts: { covered?: boolean; sameLayer?: boolean } = {}): Promise<SmallTarget[]> {
  return page.evaluate(({ sel, exempt, rootSel, covered, sameLayer }) => {
    const out: SmallTarget[] = []
    const scope = document.querySelector(rootSel) ?? document.body
    const vw = window.innerWidth
    const vh = window.innerHeight
    for (const el of Array.from(scope.querySelectorAll<HTMLElement>(sel))) {
      if (el.closest('[aria-hidden="true"], [inert]') || el.closest(exempt)) continue
      if (el instanceof HTMLInputElement && el.type === 'hidden') continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0 || cs.pointerEvents === 'none') continue
      if (r.bottom <= 0 || r.top >= vh || r.right <= 0 || r.left >= vw) continue
      const cx = r.left + r.width / 2
      const cy = r.top + r.height / 2
      // Covered by another layer at its center: not reachable, so not a target now.
      const atCenter = document.elementFromPoint(Math.min(vw - 1, Math.max(0, cx)), Math.min(vh - 1, Math.max(0, cy)))
      const wrapAt = el instanceof HTMLInputElement ? el.closest('label') : null
      if (!atCenter || !(el === atCenter || el.contains(atCenter) || atCenter.contains(el) || (!!wrapAt && wrapAt.contains(atCenter)))) {
        const by = atCenter?.closest(sel)
        // Only a target the coverer reaches past its own box for (its ::before): one drawn over the
        // centre is a layer above (a sticky head the list scrolls under), not a stolen tap.
        const bb = by?.getBoundingClientRect()
        const outset = !!bb && (cx < bb.left || cx > bb.right || cy < bb.top || cy > bb.bottom)
        // A centre its own scroller has scrolled out of sight is not on screen to be tapped.
        let shown = true
        for (let a = el.parentElement; a && shown; a = a.parentElement) {
          if (getComputedStyle(a).overflowY === 'visible') continue
          const ab = a.getBoundingClientRect()
          shown = cy >= ab.top && cy <= ab.bottom && cx >= ab.left && cx <= ab.right
        }
        // A coverer in a dialog or a menu is a layer above the page, unless the target is in it too.
        const layer = by?.closest('dialog, [role=dialog], [role=menu]')
        const above = !!layer && !(sameLayer && layer.contains(el))
        if (covered && by && outset && shown && by !== el && !by.contains(el) && !by.closest('[aria-hidden="true"], [inert]') && !above) {
          const label = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 40)
          const byLabel = (by.getAttribute('aria-label') || by.textContent || '').trim().slice(0, 30)
          out.push({ tag: el.tagName.toLowerCase() + ' covered by ' + by.tagName.toLowerCase(), label: `${label}" by "${byLabel}`, width: Math.round(r.width), height: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top) })
        }
        continue
      }
      if (r.width >= 43.5 && r.height >= 43.5) continue
      // A probe its scrollers have scrolled out of sight lands on what they sit under (a phone's
      // top bar over a history scrolled under it, 2026-12-17: N8's probe 21 px above a Message
      // actions key half under the bar), and a scroll brings it back: like one off screen, not a
      // defect of the box. Only past an edge the scroller can still scroll towards: a box that
      // only clips (overflow hidden, or nothing more to scroll) keeps the probe a defect.
      const scrolledAway: Array<(x: number, y: number) => boolean> = []
      // A key pinned to its place (sticky or fixed, or inside a box that is) does not move with the
      // scroll: a probe of it past the edge stays a defect.
      const pins = (n: Element) => /sticky|fixed/.test(getComputedStyle(n).position)
      let pinned = pins(el)
      for (let a = el.parentElement; a && !pinned; a = a.parentElement) {
        const ov = getComputedStyle(a)
        const ab = a.getBoundingClientRect()
        if (/auto|scroll/.test(ov.overflowY) && a.scrollHeight > a.clientHeight) {
          const up = a.scrollTop > 0, down = a.scrollTop + a.clientHeight < a.scrollHeight - 1
          scrolledAway.push((_x, y) => (up && y < ab.top) || (down && y >= ab.bottom))
        }
        if (/auto|scroll/.test(ov.overflowX) && a.scrollWidth > a.clientWidth) {
          const back = Math.abs(a.scrollLeft) > 0, on = Math.abs(a.scrollLeft) + a.clientWidth < a.scrollWidth - 1
          scrolledAway.push((x) => (back && x < ab.left) || (on && x >= ab.right))
        }
        pinned = pins(a)
      }
      const hits = (x: number, y: number) => {
        if (x < 0 || y < 0 || x >= vw || y >= vh) return true // off screen: not a defect of the box
        if (scrolledAway.some((away) => away(x, y))) return true // scrolled out of sight: the same
        const t = document.elementFromPoint(x, y)
        // A tap anywhere in the label that wraps an input activates it.
        const wrap = el instanceof HTMLInputElement ? el.closest('label') : null
        return !!t && (t === el || el.contains(t) || (!!wrap && wrap.contains(t)))
      }
      // A whole pixel inside the 44 px: elementFromPoint rounds a half pixel up, so a probe 21.5 px
      // below the center of a box in a row of exactly 44 px landed on the next row (2026-11-10, N20).
      const w = Math.max(r.width, 44) / 2 - 1
      const h = Math.max(r.height, 44) / 2 - 1
      if (hits(cx - w, cy) && hits(cx + w, cy) && hits(cx, cy - h) && hits(cx, cy + h)) continue
      const label = (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').trim().slice(0, 40)
      out.push({ tag: el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : ''), label, width: Math.round(r.width), height: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top) })
    }
    return out
  }, { sel: selector, exempt: EXEMPT_SELECTOR, rootSel: root, covered: !!opts.covered, sameLayer: !!opts.sameLayer })
}

export interface SmallText { text: string; size: number; tag: string }

export async function findSmallText(page: Page, min = 12, root = 'body'): Promise<SmallText[]> {
  return page.evaluate(({ minPx, rootSel }) => {
    const out: SmallText[] = []
    const walker = document.createTreeWalker(document.querySelector(rootSel) ?? document.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? '').trim()
      if (!text) continue
      const el = n.parentElement
      if (!el || el.closest('[aria-hidden="true"], script, style, noscript, svg')) continue
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0 || r.bottom <= 0 || r.top >= window.innerHeight) continue
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue
      const size = parseFloat(cs.fontSize)
      if (size < minPx - 0.01) out.push({ text: text.slice(0, 40), size, tag: el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? `.${el.className.split(' ')[0]}` : '') })
    }
    return out
  }, { minPx: min, rootSel: root })
}

/**
 * What sticks out past a scroller's right edge, for a failure message: each element whose box ends
 * past it with no clipping parent in between, by tag, class, test id and its first words.
 */
export async function pastRightEdge(page: Page, root: string): Promise<string[]> {
  return page.locator(root).first().evaluate((pane) => {
    const right = pane.getBoundingClientRect().right
    const out: string[] = []
    for (const el of Array.from(pane.querySelectorAll('*'))) {
      const box = el.getBoundingClientRect()
      if (box.width === 0 || box.right <= right + 0.5) continue
      let p = el.parentElement
      while (p && p !== pane && getComputedStyle(p).overflowX === 'visible') p = p.parentElement
      if (p !== pane) continue
      const id = el.getAttribute('data-testid')
      out.push(`+${Math.round(box.right - right)} ${el.tagName.toLowerCase()}.${String(el.className).slice(0, 50)}${id ? ` [${id}]` : ''} "${(el.textContent ?? '').trim().slice(0, 50)}"`)
    }
    return out.slice(0, 12)
  })
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const m = await page.evaluate(() => ({
    scroll: document.scrollingElement?.scrollWidth ?? document.documentElement.scrollWidth,
    inner: window.innerWidth,
  }))
  expect(m.scroll, `page scrollWidth ${m.scroll} > innerWidth ${m.inner}`).toBeLessThanOrEqual(m.inner)
}

export async function injectSafeArea(page: Page, inset: { top?: number; right?: number; bottom?: number; left?: number }): Promise<void> {
  await page.evaluate((s) => {
    const root = document.documentElement.style
    for (const side of ['top', 'right', 'bottom', 'left'] as const) {
      if (typeof s[side] === 'number') root.setProperty(`--wn-safe-${side}`, `${s[side]}px`)
    }
  }, inset)
}

export async function setKeyboardInset(page: Page, px: number): Promise<void> {
  await page.evaluate((v) => {
    document.documentElement.style.setProperty('--wn-keyboard-inset', `${v}px`)
    document.documentElement.dataset.wnKeyboard = v > 0 ? 'open' : 'closed'
  }, px)
}

/**
 * The page's own title on a phone: still in the page for a screen reader, drawn as a clipped
 * 1 px box, while the top bar shows the name (page-head.css `.page-name`, PhoneTopBar).
 */
export async function expectPageNameForReaders(page: Page, title: Locator, name: string): Promise<void> {
  await expect(title).toBeAttached()
  const box = await title.evaluate((el) => { const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, overflow: getComputedStyle(el).overflow } })
  expect(box.overflow, `the ${name} title is drawn under the bar`).toBe('hidden')
  expect(Math.max(box.w, box.h), `the ${name} title is drawn under the bar`).toBeLessThanOrEqual(1)
  await expect(page.locator('.phone-topbar .phone-topbar-title-text')).toHaveText(name)
}

export const menuButton = (page: Page) => page.locator('.phone-topbar').getByRole('button', { name: 'Menu' })
export const backButton = (page: Page) => page.locator('.phone-topbar').getByRole('button', { name: 'Back' })

export async function openDrawer(page: Page): Promise<void> {
  await menuButton(page).click()
  await expect(page.locator('.sidebar.open')).toBeVisible()
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true')
}

/**
 * Open a home row's task by tapping its title, the way a thumb does: unfold its
 * project (a fresh profile folds every project, and on a phone the whole header
 * row is the fold target), page in more rows until it shows, then tap. The home
 * search is no shortcut here: on a phone it opens a search layer of its own.
 */
export async function openHomeRow(page: Page, project: string, title: string): Promise<void> {
  const header = page.locator('.todo-panel .todo-group-project-header', {
    has: page.locator('.todo-group-project-name', { hasText: new RegExp(`^${project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }),
  }).first()
  await expect(header).toBeVisible({ timeout: 30_000 })
  await header.scrollIntoViewIfNeeded()
  if (/to expand/.test((await header.getAttribute('title')) ?? '')) await header.click({ position: { x: 48, y: 22 } })
  await expect(header).not.toHaveAttribute('title', /to expand/)
  const row = page.locator('.todo-panel .todo-item-title', { hasText: title }).first()
  for (let i = 0; i < 8 && await row.count() === 0; i++) {
    const more = page.locator('.todo-panel').getByRole('button', { name: 'Show more' }).first()
    if (await more.count() === 0) break
    await more.scrollIntoViewIfNeeded()
    await more.click()
  }
  await row.scrollIntoViewIfNeeded()
  await row.click()
}
