/**
 * The phone shell (spec 4.1, 4.2, 4.7; C19-C21, C28-C30, C41, C52, C72, C85,
 * C92, C93): the top bar and its safe areas, heights in dvh, toasts inside the
 * screen and one at a time, a phone held sideways, the touch iPad on desktop
 * columns, and the Home Screen app's file links. Playwright draws no notch and
 * no keyboard, so the specs write the CSS variables the phone rules read.
 */
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'
import { pausePageClock } from './page-clock'
import {
  PHONE, expectNoHorizontalOverflow, findSmallTargets, findSmallText, injectSafeArea,
  menuButton, openDrawer, setKeyboardInset,
} from './phone-helpers'

const SHOTS = '/tmp/mobile-web/phone-shell'

test.use({
  viewport: PHONE.viewport,
  screen: PHONE.screen,
  deviceScaleFactor: PHONE.deviceScaleFactor,
  isMobile: true,
  hasTouch: true,
  userAgent: PHONE.userAgent,
})

async function bootHome(page: Page): Promise<string[]> {
  await isolateUiPrefs(page)
  await page.addInitScript(() => {
    try {
      if (sessionStorage.getItem('phone-shell-seeded')) return
      sessionStorage.setItem('phone-shell-seeded', '1')
      localStorage.setItem('open-walnut-home-chat-visible', 'false')
    } catch { /* storage off */ }
  })
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(menuButton(page)).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('.todo-search-input')).toBeVisible({ timeout: 30_000 })
  return errors
}

const bar = (page: Page) => page.locator('.phone-topbar')

async function rect(page: Page, selector: string) {
  const b = await page.locator(selector).first().boundingBox()
  if (!b) throw new Error(`${selector} has no box`)
  return b
}

test('with no safe area the bar is 44 px, fixed, opaque, and its targets are finger sized', async ({ page }, info) => {
  const errors = await bootHome(page)
  const b = await rect(page, '.phone-topbar')
  expect(Math.round(b.y)).toBe(0)
  expect(Math.round(b.height)).toBe(44)
  const style = await bar(page).evaluate((el) => {
    const cs = getComputedStyle(el)
    return { position: cs.position, top: cs.top, bg: cs.backgroundColor, paddingTop: cs.paddingTop }
  })
  expect(style.position).toBe('fixed')
  expect(style.top).toBe('0px')
  expect(style.paddingTop).toBe('0px')
  expect(style.bg).not.toMatch(/rgba\([^)]*,\s*0(\.\d+)?\)|transparent/)
  const m = await menuButton(page).boundingBox()
  expect(m!.width).toBeGreaterThanOrEqual(44)
  expect(m!.height).toBeGreaterThanOrEqual(44)
  expect(await findSmallTargets(page, '.phone-topbar')).toEqual([])
  expect(await findSmallText(page, 12, '.phone-topbar')).toEqual([])
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-bar.png`, scale: 'css' })
  expect(errors).toEqual([])
})

test('a notch and a home indicator: the bar grows by the top inset, the drawer ends above the bottom one', async ({ page }, info) => {
  await bootHome(page)
  await injectSafeArea(page, { top: 47, bottom: 34 })
  await expect.poll(async () => Math.round((await rect(page, '.phone-topbar')).height)).toBe(91)
  expect((await menuButton(page).boundingBox())!.y).toBeGreaterThanOrEqual(47)
  const title = await rect(page, '.phone-topbar-title')
  expect(title.y).toBeGreaterThanOrEqual(47)
  // The page starts under the taller bar.
  expect((await rect(page, '.main-page-todo')).y).toBeGreaterThanOrEqual(91 - 0.5)
  await openDrawer(page)
  const vp = page.viewportSize()!
  const last = await page.locator('#primary-sidebar').evaluate((aside) => {
    const items = Array.from(aside.querySelectorAll<HTMLElement>('a[href], button')).filter((el) => el.getClientRects().length > 0)
    const end = items[items.length - 1]
    aside.scrollTop = aside.scrollHeight
    return end.getBoundingClientRect().bottom
  })
  expect(last).toBeLessThanOrEqual(vp.height - 34 + 0.5)
  await expect.poll(() => page.locator('#primary-sidebar').evaluate((el) => el.getAnimations().length)).toBe(0)
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-notch-drawer.png`, scale: 'css' })
})

test('phone-reachable heights use dvh, and the page never rubber-bands', async ({ page }) => {
  await bootHome(page)
  // Each 100vh rule a phone reaches has a 100dvh twin in a phone media rule.
  const covered = await page.evaluate(() => {
    const wanted = ['.memory-split-view', '.chat-page', '.popout-root', '.cal-page', '.scd-modal',
      '.mail-add-dialog', '.mail-unsub-plan', '.session-control-menu', '.task-kebab-menu', '.dp-popover',
      '.cal-cals-popover', '.cal-item-popover', '.sidebar', '.app-shell']
    const found = new Set<string>()
    const walk = (rules: CSSRuleList, inPhone: boolean) => {
      for (const r of Array.from(rules)) {
        if (r instanceof CSSMediaRule) walk(r.cssRules, inPhone || r.conditionText.includes('max-height: 500px'))
        else if (r instanceof CSSStyleRule && inPhone && r.cssText.includes('100dvh')) {
          for (const w of wanted) if (r.selectorText.includes(w)) found.add(w)
        }
      }
    }
    for (const sheet of Array.from(document.styleSheets)) {
      try { walk(sheet.cssRules, false) } catch { /* cross-origin sheet */ }
    }
    return wanted.filter((w) => !found.has(w))
  })
  expect(covered, 'selectors without a 100dvh phone rule').toEqual([])
  const vpH = page.viewportSize()!.height
  expect((await rect(page, '.app-shell')).height).toBeLessThanOrEqual(vpH + 0.5)
  const over = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).overscrollBehaviorY,
    body: getComputedStyle(document.body).overscrollBehaviorY,
  }))
  expect(over).toEqual({ html: 'none', body: 'none' })
  await openDrawer(page)
  const d = await rect(page, '#primary-sidebar')
  expect(d.y + d.height).toBeLessThanOrEqual(vpH + 0.5)
  expect(d.width).toBeLessThanOrEqual(Math.min(320, page.viewportSize()!.width * 0.85) + 0.5)
})

test('the keyboard inset never moves the bar, and a focused field pulls a panned page back', async ({ page }) => {
  await bootHome(page)
  await page.locator('.todo-search-input').click()
  // On a phone the home field hands focus to the full-screen search.
  await expect(page.locator('.phone-search-input')).toBeFocused()
  const zoom = await page.evaluate(() => ({ scale: window.visualViewport?.scale ?? 1, size: parseFloat(getComputedStyle(document.activeElement as Element).fontSize) }))
  expect(zoom.size).toBeGreaterThanOrEqual(16)
  expect(zoom.scale).toBe(1)
  await setKeyboardInset(page, 336)
  expect(Math.round((await rect(page, '.phone-topbar')).y)).toBe(0)
  await page.evaluate(() => { document.documentElement.style.minHeight = '3000px'; window.scrollTo(0, 120) })
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0)
  await page.evaluate(() => { document.documentElement.style.minHeight = '' })
  await setKeyboardInset(page, 0)
})

/** A socket in the middle, so the spec can hand the page server events. */
async function routeSocket(page: Page): Promise<() => WebSocketRoute | null> {
  let socket: WebSocketRoute | null = null
  await page.routeWebSocket(/\/ws(?:\?|$)/, (route) => { socket = route; route.connectToServer() })
  return () => socket
}

/** A refused agent turn toasts (a routine's notice, or a plain failed turn, only goes to the feed). */
function agentErrorEvent(agentId: string, error: string): string {
  return JSON.stringify({ type: 'event', name: 'agent:error', data: { agentId, error }, seq: -1 })
}

test('toasts stay inside the screen at its top, one at a time, with a 44 px close and swipe up', async ({ page }, info) => {
  const sock = await routeSocket(page)
  await bootHome(page)
  await expect.poll(() => sock() !== null).toBe(true)
  // Freeze the page's timers: these toasts expire after 6 s, and a loaded
  // machine takes longer than that to measure them.
  await page.clock.install()
  await pausePageClock(page)
  sock()!.send(agentErrorEvent('agent-one', '401 unauthorized (first test notice)'))
  sock()!.send(agentErrorEvent('agent-two', '401 unauthorized (second test notice)'))
  const toasts = page.locator('.notification-toaster .notification-toast')
  await expect(toasts).toHaveCount(1, { timeout: 10_000 })
  // The one waiting its turn is counted, not silent.
  await expect(page.getByTestId('notification-toaster-more')).toHaveText('1 more')
  const vp = page.viewportSize()!
  // Measured once its entrance has settled.
  await expect.poll(async () => (await toasts.first().evaluate((el) => el.getAnimations().length))).toBe(0)
  const t = (await toasts.first().boundingBox())!
  expect(t.x).toBeGreaterThanOrEqual(8 - 0.5)
  expect(t.x + t.width).toBeLessThanOrEqual(vp.width - 8 + 0.5)
  // At the top, 8px under the safe area (none here), over the bar, as an iOS notification.
  expect(Math.round(t.y)).toBe(8)
  expect(t.y + t.height).toBeLessThan(vp.height / 2)
  const close = (await toasts.first().locator('.notification-toast-close').boundingBox())!
  expect(close.width).toBeGreaterThanOrEqual(44)
  expect(close.height).toBeGreaterThanOrEqual(44)
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-toast.png`, scale: 'css' })
  await expect(toasts.first()).toContainText('first test notice')
  // The x dismisses it; the queued one takes its place.
  await toasts.first().locator('.notification-toast-close').click()
  await expect(toasts).toHaveCount(1)
  await expect(toasts.first()).toContainText('second test notice')
  // Swipe up, toward the edge it came from, dismisses the next one.
  await expect.poll(async () => (await toasts.first().evaluate((el) => el.getAnimations().length))).toBe(0)
  const t2 = (await toasts.first().boundingBox())!
  const cx = t2.x + t2.width / 2
  const from = t2.y + t2.height - 4
  await page.mouse.move(cx, from)
  await page.mouse.down()
  await page.mouse.move(cx, from - 46, { steps: 5 })
  await page.mouse.up()
  await expect(toasts).toHaveCount(0)
})

test('a phone held sideways is still a phone, and the drawer stays open across the turn', async ({ page }, info) => {
  await bootHome(page)
  await openDrawer(page)
  await page.setViewportSize({ width: 844, height: 390 })
  await expect(bar(page)).toBeVisible()
  await expect(page.locator('#primary-sidebar')).toHaveClass(/\bopen\b/)
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true')
  await menuButton(page).click()
  await expect(page.locator('#primary-sidebar')).not.toHaveClass(/\bopen\b/)
  await expectNoHorizontalOverflow(page)
  await injectSafeArea(page, { left: 47, right: 47 })
  await expect.poll(async () => (await menuButton(page).boundingBox())!.x).toBeGreaterThanOrEqual(47)
  const b = await rect(page, '.phone-topbar')
  const slot = await rect(page, '.phone-topbar-right')
  expect(slot.x + slot.width).toBeLessThanOrEqual(b.width - 47 + 0.5)
  // The search row keeps its 16 px inside the notch's inset, once (the page pads by the inset).
  const field = await rect(page, '.todo-panel-toolbar.page-search-row > :first-child')
  expect(Math.abs(field.x - (47 + 16))).toBeLessThanOrEqual(1)
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-landscape.png`, scale: 'css' })
})

for (const size of [{ width: 375, height: 667 }, { width: 320, height: 568 }]) {
  test(`at ${size.width} x ${size.height} the bar and the drawer fit, with finger targets and legible text`, async ({ page }, info) => {
    await page.setViewportSize(size)
    await bootHome(page)
    await expectNoHorizontalOverflow(page)
    expect(await findSmallTargets(page, '.phone-topbar')).toEqual([])
    expect(await findSmallText(page, 12, '.phone-topbar')).toEqual([])
    await openDrawer(page)
    await expectNoHorizontalOverflow(page)
    expect(await findSmallTargets(page, '#primary-sidebar')).toEqual([])
    await page.screenshot({ path: `${SHOTS}/${info.project.name}-drawer-${size.width}.png`, scale: 'css' })
  })
}

test('standalone: a link to a Walnut file stays in the app (no window.open, no new tab)', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true })
    const w = window as unknown as { __opens: number }
    w.__opens = 0
    window.open = () => { w.__opens += 1; return null }
  })
  await bootHome(page)
  let popups = 0
  page.on('popup', () => { popups += 1 })
  await page.evaluate(() => {
    const a = document.createElement('a')
    a.href = '/api/dashboard'
    a.target = '_blank'
    a.textContent = 'Open the file'
    a.id = 'standalone-file-link'
    a.style.cssText = 'position:fixed;left:100px;top:300px;z-index:99999;padding:16px;background:#fff'
    document.querySelector('.app-shell')!.appendChild(a)
  })
  const download = page.waitForEvent('download', { timeout: 10_000 })
  await page.locator('#standalone-file-link').click()
  expect((await download).suggestedFilename()).toMatch(/^dashboard/)
  expect(popups).toBe(0)
  expect(await page.evaluate(() => (window as unknown as { __opens: number }).__opens)).toBe(0)
  await expect(page).toHaveURL(/\/$/)
})

test.describe('touch iPad, portrait', () => {
  test.use({ viewport: { width: 820, height: 1180 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, screen: { width: 820, height: 1180 } })

  test('runs the desktop columns: no phone bar, the rail beside the page', async ({ page }) => {
    await isolateUiPrefs(page)
    await page.goto('/')
    await expect(page.locator('.todo-search-input')).toBeVisible({ timeout: 30_000 })
    await expect(page.locator('.phone-topbar')).toHaveCount(0)
    const rail = await rect(page, '#primary-sidebar')
    expect(rail.y).toBe(0)
    expect(rail.x).toBe(0)
    expect((await rect(page, '.main-page-todo')).x).toBeGreaterThanOrEqual(rail.width - 1)
  })
})

test('a tap on the page name scrolls the page to the top (Settings, a long page)', async ({ page }) => {
  await bootHome(page)
  await openDrawer(page)
  await page.locator('#primary-sidebar').getByRole('link', { name: 'Settings' }).click()
  await expect(page).toHaveURL(/\/settings/)
  await expect(page.locator('.settings-container')).toBeVisible()
  // The page's scroll box: the largest scrollable element in <main> (what the
  // title tap scrolls too).
  const found = await page.evaluate(() => {
    let best: HTMLElement | null = null
    let area = 0
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('main.main-content *'))) {
      const oy = getComputedStyle(el).overflowY
      if ((oy !== 'auto' && oy !== 'scroll') || el.scrollHeight <= el.clientHeight + 1) continue
      const r = el.getBoundingClientRect()
      if (r.width * r.height > area) { best = el; area = r.width * r.height }
    }
    best?.setAttribute('data-test-scroller', '1')
    return !!best
  })
  test.skip(!found, 'nothing on the Settings page scrolls at this size')
  const scroller = page.locator('[data-test-scroller]')
  await scroller.evaluate((el) => { el.scrollTop = 400 })
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
  await page.locator('.phone-topbar-title').click()
  await expect.poll(() => scroller.evaluate((el) => el.scrollTop), { timeout: 5_000 }).toBe(0)
})

// Standard "Page heads": on a phone the bar names every page, and the page never says its name a
// second time (2026-11-26 at 390 px: the bar read "Walnut" on Org, Memory, Agents and Commands, and
// those pages and Apps wrote their name again under it).
test('the bar names each page once, and the page does not say it again', async ({ page }) => {
  await bootHome(page)
  const bar = page.locator('.phone-topbar-title-text')
  const repeats = (name: string) => page.evaluate((n) => [...document.querySelectorAll<HTMLElement>(
    'main h1, main h2, main h3, main .page-title, main .pane-title',
  )].filter((e) => {
    const r = e.getBoundingClientRect()
    return r.width > 2 && r.height > 2 && getComputedStyle(e).visibility !== 'hidden' && (e.textContent || '').trim() === n
  }).map((e) => e.className), name)
  const check = async (name: string) => {
    await expect(bar).toHaveText(name)
    await expect.poll(() => repeats(name), { message: `${name} says its name under the bar` }).toEqual([])
    // Still a heading for a screen reader.
    await expect(page.getByRole('heading', { name, exact: true }).first()).toBeAttached()
  }
  await openDrawer(page)
  await page.locator('[data-testid="sidebar-org"]').click()
  await expect(page).toHaveURL(/\/org/)
  await check('Org')
  for (const [link, name] of [['Apps', 'Apps'], ['Settings', 'Settings']] as const) {
    await openDrawer(page)
    await page.locator('#primary-sidebar').getByRole('link', { name: link }).click()
    await check(name)
  }
  for (const [id, name] of [['agents', 'Agents'], ['commands', 'Commands'], ['memory', 'Memory']] as const) {
    await openDrawer(page)
    await page.locator('#primary-sidebar').getByRole('link', { name: 'Settings' }).click()
    await page.locator(`[data-testid="settings-nav-${id}"]`).click()
    await check(name)
  }
})

// On a phone the org is renamed in Org settings (its list title is the bar's): the bar follows the
// name, Escape puts the saved name back, and a save the server refuses says so and keeps the words.
test('the org is renamed in Org settings on a phone, and the bar follows its name', async ({ page }) => {
  await bootHome(page)
  await openDrawer(page)
  await page.locator('[data-testid="sidebar-org"]').click()
  const bar = page.locator('.phone-topbar-title-text')
  await expect(bar).toHaveText('Org')
  await page.getByTestId('org-settings').click()
  const field = page.getByTestId('org-name-input')
  await expect(field).toBeVisible()
  expect((await field.boundingBox())!.height).toBeGreaterThanOrEqual(40)
  // Escape: the saved name comes back, the panel stays.
  await field.fill('Draft name')
  await field.press('Escape')
  await expect(field).toHaveValue('Org')
  await expect(page.getByTestId('org-settings-menu')).toBeVisible()
  // A refused save: said under the field, the words kept.
  await page.route('**/api/v1/org/settings', (r) => (r.request().method() === 'PUT' ? r.fulfill({ status: 500, body: '{"error":"no"}' }) : r.continue()))
  await field.fill('Garden team')
  await field.press('Enter')
  await expect(page.getByTestId('org-name-failed')).toBeVisible()
  await expect(field).toHaveValue('Garden team')
  // Saved: the bar names the page as the org is named. Then back to Org.
  await page.unroute('**/api/v1/org/settings')
  await field.press('Enter')
  await expect(bar).toHaveText('Garden team')
  await expect(page.getByTestId('org-name-failed')).toHaveCount(0)
  await field.fill('Org')
  await field.press('Enter')
  await expect(bar).toHaveText('Org')
})

// Standard "Page heads", the search row: on a phone a page whose head is a search field has one
// row 8 px under the bar, the page's 16 px from each side, its keys in that row at 44 px, and no
// key on a row of its own above the field (2026-11-27 at 390 px: the field sat 7 to 52 px under
// the bar, 12 to 28 px from the sides, and Org and Notes put their keys on a row above it). The
// pages come from the drawer and from Settings' list, so a new page whose head is a search is
// checked too.
test('a page whose head is a search keeps one row under the bar: 8 px down, 16 px in, keys at 44 px', async ({ page }) => {
  test.setTimeout(120_000)
  await bootHome(page)
  const measure = () => page.evaluate(() => {
    const bar = document.querySelector('.phone-topbar')!.getBoundingClientRect().bottom
    const seen = (e: Element) => {
      const r = e.getBoundingClientRect()
      if (!(r.width > 4 && r.height > 4 && r.top >= bar - 1 && r.top < bar + 80)) return false
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return !!hit && (e === hit || e.contains(hit) || hit.contains(e))
    }
    const field = [...document.querySelectorAll('main .wn-field')].filter((e) => e.querySelector('input')).find(seen)
    if (!field) return null
    const f = field.getBoundingClientRect()
    const row = field.closest('.page-search-row')
    const above = [...document.querySelectorAll('main button, main a.btn')].filter((e) => {
      const r = e.getBoundingClientRect()
      return r.width > 4 && r.height > 4 && r.top >= bar - 1 && r.bottom <= f.top + 1 && !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('button, a')
    }).map((e) => e.getAttribute('aria-label') || (e.textContent || '').trim())
    if (!row) return { inRow: false, above }
    const gutter = (e: Element | null) => {
      let g = 0
      for (; e && e !== document.documentElement; e = e.parentElement) {
        const cs = getComputedStyle(e)
        g += (e as HTMLElement).offsetWidth - e.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth)
      }
      return g
    }
    const kids = [...row.children].filter((e) => getComputedStyle(e).position !== 'absolute').map((e) => e.getBoundingClientRect()).filter((r) => r.width > 2)
    const gaps = kids.slice(1).map((r, i) => Math.round(r.left - kids[i].right))
    const keys = [...row.querySelectorAll('button, a.btn')].filter((e) => !field.contains(e))
      .map((e) => ({ name: e.getAttribute('aria-label') || (e.textContent || '').trim(), h: Math.round(e.getBoundingClientRect().height), w: Math.round(e.getBoundingClientRect().width) }))
      .filter((k) => k.w > 0)
    return {
      inRow: true, above, keys, gaps,
      // What stands beside the field keeps its width: the field alone gives.
      gives: [...row.children].filter((e) => !e.matches('input') && !e.querySelector('input') && getComputedStyle(e).flexShrink !== '0').map((e) => String(e.className)),
      top: Math.round(f.top - bar),
      left: Math.round(Math.min(...kids.map((r) => r.left))),
      // Less a scroller's scrollbar gutter around it: Chromium keeps one (6 px on Memory) where a
      // phone's overlay scrollbar takes none.
      right: Math.round(innerWidth - Math.max(...kids.map((r) => r.right)) - gutter(row)),
      rule: getComputedStyle(row).borderBottomWidth,
    }
  })
  const checked: string[] = []
  // A link to the page already open leaves the drawer open; a second Menu tap would shut it.
  const drawer = async () => { if (!(await page.locator('.sidebar.open').isVisible())) await openDrawer(page) }
  const check = async (name: string) => {
    await page.waitForTimeout(400)
    let m = await measure()
    await expect.poll(async () => (m = await measure()) !== null, { timeout: 3_000 }).toBe(true).catch(() => {})
    if (!m) return
    checked.push(name)
    expect(m.inRow, `${name}: its search is not in .page-search-row`).toBe(true)
    if (!m.inRow) return
    expect(m.above, `${name}: keys above the search`).toEqual([])
    expect(m.gives, `${name}: a part beside the field that shrinks`).toEqual([])
    expect(Math.abs(m.top! - 8), `${name}: field ${m.top} px under the bar`).toBeLessThanOrEqual(1)
    expect(Math.abs(m.left! - 16), `${name}: row ${m.left} px from the left`).toBeLessThanOrEqual(1)
    expect(Math.abs(m.right! - 16), `${name}: row ${m.right} px from the right`).toBeLessThanOrEqual(1)
    expect(m.rule, `${name}: a line under the search row`).toBe('0px')
    for (const k of m.keys!) {
      expect(k.h, `${name}: key ${k.name} is ${k.w}x${k.h}`).toBeGreaterThanOrEqual(44)
      expect(k.w, `${name}: key ${k.name} is ${k.w}x${k.h}`).toBeGreaterThanOrEqual(44)
    }
    for (const g of m.gaps!) expect(Math.abs(g - 4), `${name}: ${g} px between the row's parts`).toBeLessThanOrEqual(1)
  }
  await check('Home')
  await drawer()
  const links = await page.locator('#primary-sidebar a[href^="/"]').evaluateAll((as) => [...new Set(as.map((a) => (a.getAttribute('aria-label') || a.textContent || '').trim()).filter(Boolean))])
  for (const name of links) {
    await drawer()
    const link = page.locator('#primary-sidebar a[href^="/"]').filter({ hasText: name }).first()
    if (!(await link.isVisible())) continue
    await link.click()
    await check(name)
  }
  await drawer()
  await page.locator('[data-testid="sidebar-org"]').click()
  await check('Org')
  for (const id of ['memory', 'agents', 'commands']) {
    await drawer()
    await page.locator('#primary-sidebar').getByRole('link', { name: 'Settings' }).click()
    await page.locator(`[data-testid="settings-nav-${id}"]`).click()
    await check(id)
  }
  // Home's row at the widths where it folds: the field and its three keys stay whole on one row.
  for (const width of [369, 368, 337, 320]) {
    await page.setViewportSize({ width, height: 844 })
    await drawer()
    await page.locator('#primary-sidebar a[href="/"]').first().click()
    await check(`Home@${width}`)
    // A filter's count on Display (as DisplayMenu draws it) keeps the key 44 px wide.
    await page.locator('.dm-display-btn').evaluate((b) => {
      if (b.querySelector('.tp-badge')) return
      const s = document.createElement('span'); s.className = 'badge badge-accent badge-count tp-badge'; s.textContent = '12'; b.appendChild(s)
    })
    await check(`Home@${width} with a filter`)
    const keys = await page.locator('.todo-panel-toolbar.page-search-row').locator('button:visible').evaluateAll((bs) =>
      bs.filter((b) => !b.closest('.wn-field')).map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0).map((r) => ({ top: Math.round(r.top), right: Math.round(r.right) })))
    expect(keys.length, `Home@${width}: keys in the row`).toBeGreaterThanOrEqual(3)
    expect(Math.max(...keys.map((k) => k.right)), `Home@${width}: a key past the 16 px edge`).toBeLessThanOrEqual(width - 15)
    expect(new Set(keys.map((k) => k.top)).size, `Home@${width}: keys on more than one row`).toBe(1)
  }
  // The pages this rule was written for are among those measured.
  for (const name of ['Home', 'Notes', 'Settings', 'Org', 'memory']) expect(checked, `${name} was not measured`).toContain(name)
})
