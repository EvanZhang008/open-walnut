/**
 * On a phone every control on every page takes a finger (C19: 44 px each way, in hit testing).
 *
 * 2026-11-27, the UI audit at 390 px on the user's data: Home, Notes, Mail, Calendar, Routines and
 * Settings passed, because each had been fixed screen by screen, while Org, Memory, Agents,
 * Commands, Apps and the Time page drew 22 to 36 px taps: the shared keys, tabs, segments,
 * disclosures and switches had no phone rule at their definitions. They have one now
 * (buttons.css, choice-controls.css), and this walks every page the router draws, read from the
 * source (the built-in apps in core-app-list.ts, App.tsx's own routes, and every plugin page the
 * Apps page links to), so a new page is checked the day it appears. Each page is read on its first
 * screen and on every screen down its main scroller, and a target whose centre a neighbour's 44 px
 * reaches over (it would take the tap) fails too.
 *
 * One test per page, from the same list (2026-11-30: one test walking all 16 pages took 145 s on a
 * dev host and ran out of its 240 s on every CI run, where runners are about twice as slow), and
 * each read waits on the page itself (its data in, its fonts loaded, its targets still over two
 * frames), never a fixed pause.
 */
import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { isolateUiPrefs } from './todo-panel-helpers'
import { PHONE, TARGET_SELECTOR, findSmallTargets, type SmallTarget } from './phone-helpers'
import { ensureVaultSetUp } from './vault-session-helper'
import { holdVaultLock } from './vault-lock'

// The locked-vault test below needs the fixture's vault set up and not ended by another file's Lock.
holdVaultLock('shared', 'test')

const read = (rel: string) => fs.readFileSync(fileURLToPath(new URL(`../../../${rel}`, import.meta.url)), 'utf8')

test.use({
  viewport: PHONE.viewport,
  screen: PHONE.screen,
  deviceScaleFactor: PHONE.deviceScaleFactor,
  isMobile: true,
  hasTouch: true,
  userAgent: PHONE.userAgent,
})

/** Every page the router draws with no parameter: the built-in apps and App.tsx's own pages. */
function routedPages(): string[] {
  const apps = [...read('web/src/apps/core-app-list.ts').matchAll(/\bpath:\s*'(\/[^']*)'/g)].map((m) => m[1]!)
  const own = [...read('web/src/App.tsx').matchAll(/<Route path="(\/[^"*:]*)" element=\{<(\w+)/g)]
    // A redirect draws nothing of its own (its target is walked under its own name).
    .filter((m) => !/^(Navigate|\w+Redirect)$/.test(m[2]!))
    // Pages only another app opens with a reference in the URL, never from the rail.
    .filter((m) => !['/open-ref', '/connect-extension'].includes(m[1]!))
    .map((m) => m[1]!)
  return [...new Set([...apps, ...own])]
}

/**
 * What the walk reads: every page the router draws, and the Settings panes the audit found (the
 * Calendar pane on 2026-12-13: its "Show all" and "Hide all" were words drawn by hand, 49x17).
 */
const PAGES = [...routedPages(), '/settings#usage', '/settings#hooks', '/settings#calendar']

/**
 * Settings panes whose icon keys a pane rule drew 44 px tall (2026-12-13), each with a key it must
 * show: the Advanced pane's row marks were 24x44, a host row's More 28x44 under a finger. Only
 * their shape is read here: the hosts Overview has small targets of its own, still to fix.
 */
const ICON_KEY_PANES: Record<string, string> = {
  '/settings#advanced': '.settings-row-actions .btn-icon',
  '/settings#remote-hosts': '[data-testid="rh-row-more"]',
}

async function boot(page: Page, url: string): Promise<void> {
  await page.goto(url)
  // The bar holds Menu on a page and Back in a pane (a Settings pane): either way it is up.
  await expect(page.locator('.phone-topbar')).toBeVisible({ timeout: 30_000 })
  // The page's data, then one frame for its layout.
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {})
  await expect(page.locator('body')).not.toContainText(/Loading( \w+)*(?:…|\.\.\.)/, { timeout: 15_000 }).catch(() => {})
  await settled(page)
}

/** The shared targets, and what takes a tap without being one of them: a segment (a label over a
 *  hidden radio, which the shared list skips as invisible), a switch, a summary. */
const TARGETS = `${TARGET_SELECTOR}, [role=radio], [role=switch], label.wn-seg-item, summary`

/** The page drawn as it stands: its fonts loaded, and every target where it was two frames before
 *  (a scroll's rows drawn, the layout's last pass done). A page still moving after 3 s is read as
 *  it is, as the walk read every page after its fixed pause before. */
async function settled(page: Page): Promise<void> {
  await page.evaluate(async (sel) => {
    await document.fonts.ready
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const shape = () => [...document.querySelectorAll(sel)].map((el) => {
      const r = el.getBoundingClientRect()
      return `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`
    }).join(';')
    const end = performance.now() + 3_000
    let was = shape()
    for (;;) {
      await frame()
      await frame()
      const now = shape()
      if (now === was || performance.now() > end) return
      was = now
    }
  }, TARGETS)
}

/**
 * The icon keys of the page that are not a circle, on screen or scrolled away. An icon key keeps
 * its circle on a phone: its 44 px is the family's target, never a height a screen's rule gives it
 * (2026-12-13: 24x44 and 28x44 capsules in three Settings panes). Not a mail action: on a phone it
 * shows its name under its icon, a column by design.
 */
function iconKeyShapes(page: Page): Promise<string[]> {
  return page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.btn.btn-icon:not(.mail-reader-actions .mail-round-btn)')]
    .filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.width > 0 && Math.abs(r.width - r.height) > 1)
    .map(({ el, r }) => `icon key not a circle: .${[...el.classList].join('.')} ${Math.round(r.width)}x${Math.round(r.height)}`))
}

/** The small targets of the page, its first screen and each screen down its tallest scroller. A
 *  target scrolled up to the top bar is read on the screen before (the bar takes its probes). */
async function scanPage(page: Page): Promise<string[]> {
  // A link inside a sentence takes the sentence's line, as the standard's link in text does: the
  // shared check skips what is aria-hidden, so the walk hides those (this page is read, then left).
  // Before every read, not once: a sentence whose data arrives late brings its link with it
  // (2026-12-13: the Usage pane's "Open Sessions" came in after the one pass, on a loaded host).
  const hideSentenceLinks = () => page.evaluate(() => {
    for (const a of document.querySelectorAll<HTMLElement>('a[href]')) {
      const line = a.parentElement?.textContent?.trim().length ?? 0
      if (getComputedStyle(a).display.startsWith('inline') && !getComputedStyle(a).display.includes('flex') && line > (a.textContent?.trim().length ?? 0) + 12) a.setAttribute('aria-hidden', 'true')
    }
    // A card's name whose ::after covers the whole card (the Apps page): the card is its target.
    for (const el of document.querySelectorAll('.apps-card-main')) el.setAttribute('aria-hidden', 'true')
  })
  const out = new Set<string>()
  const add = (list: SmallTarget[], screen: number) => {
    for (const t of list) if (screen === 0 || t.y >= 66) out.add(`${t.tag} "${t.label}" ${t.width}x${t.height}`)
  }
  const shapes = async () => { for (const s of await iconKeyShapes(page)) out.add(s) }
  await shapes()
  await hideSentenceLinks()
  add(await findSmallTargets(page, 'body', TARGETS, { covered: true }), 0)
  for (let screen = 1; screen <= 6; screen++) {
    const moved = await page.evaluate(() => {
      const scrollers = [...document.querySelectorAll<HTMLElement>('.app-shell *')].filter((el) => {
        const cs = getComputedStyle(el)
        return /(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 40 && el.clientHeight > 200
      })
      const main = scrollers.sort((a, b) => b.clientHeight * b.clientWidth - a.clientHeight * a.clientWidth)[0]
      if (!main) return false
      const before = main.scrollTop
      main.scrollTop = before + main.clientHeight - 120
      return main.scrollTop > before
    })
    if (!moved) break
    await settled(page)
    await shapes()
    await hideSentenceLinks()
    add(await findSmallTargets(page, 'body', TARGETS, { covered: true }), screen)
  }
  return [...out]
}

test.beforeEach(async ({ page }) => {
  await isolateUiPrefs(page)
  await page.addInitScript(() => {
    try { localStorage.setItem('open-walnut-home-chat-visible', 'false') } catch { /* storage off */ }
  })
})

test('the walk reads every page the audit found from the router', () => {
  // The source still names the pages the audit found (a rename here would make the walk empty).
  for (const p of ['/', '/notes', '/calendar', '/routines', '/apps', '/settings', '/org', '/agents', '/commands', '/memory']) {
    expect(PAGES, `the walk reads ${p} from the source`).toContain(p)
  }
})

for (const url of PAGES) {
  test(`${url} gives every control a 44 px target on a phone`, async ({ page }) => {
    await boot(page, url)
    expect(await scanPage(page)).toEqual([])
  })
}

for (const [url, key] of Object.entries(ICON_KEY_PANES)) {
  test(`${url} draws its icon keys as circles on a phone`, async ({ page }) => {
    await boot(page, url)
    await expect(page.locator(`${key}:visible`).first()).toBeVisible({ timeout: 20_000 })
    expect(await iconKeyShapes(page)).toEqual([])
  })
}

// A page the walk reads with its data in is not the page a person sees first: the Passwords page
// opens on the master-password screen until the vault is unlocked, and its text actions (Forgot
// master password?) are .btn-link keys. 2026-12-01: CI read that screen (its fixture vault was
// locked) and found a 147x20 key the dev host never drew, because its fixture vault was open.
// So this test sets the vault up and opens the page with no vault session, as a new window does.
test('/passwords locked gives every control of the master-password screen and its recovery step a 44 px target on a phone', async ({ page }) => {
  await page.goto('/')
  await ensureVaultSetUp(page.request, new URL(page.url()).origin)
  await boot(page, '/passwords')
  await expect(page.getByTestId('pw-unlock')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: 'Forgot master password?' })).toBeVisible()
  expect(await scanPage(page), 'the master-password screen').toEqual([])
  await page.getByRole('button', { name: 'Forgot master password?' }).click()
  await settled(page)
  expect(await scanPage(page), 'the recovery step').toEqual([])
})

test('the phone bar holds its keys, and every plugin page the Apps page links to gives every control a 44 px target', async ({ page }) => {
  // The plugin pages: every app page the Apps page links to.
  await boot(page, '/apps')
  const pluginPages = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href^="/apps/"]')]
    .map((a) => a.getAttribute('href') || ''))].filter((h) => /^\/apps\/[^/]+/.test(h)))
  // Every key of the phone's bar sits inside the bar: a key made relative keeps no desktop offset
  // (2026-11-27 review: the Menu key moved 12 px right and down when it stopped being static).
  const outside = await page.evaluate(() => {
    const bar = document.querySelector('.phone-topbar')!.getBoundingClientRect()
    return [...document.querySelectorAll<HTMLElement>('.phone-topbar button')].filter((b) => {
      const r = b.getBoundingClientRect()
      return r.width > 0 && (r.top < bar.top - 0.5 || r.bottom > bar.bottom + 0.5 || r.left < bar.left - 0.5 || r.right > bar.right + 0.5)
    }).map((b) => b.getAttribute('aria-label') || b.textContent || '')
  })
  expect(outside, 'keys that leave the phone bar').toEqual([])
  const found: Record<string, string[]> = {}
  for (const url of pluginPages) {
    await test.step(url, async () => {
      await boot(page, url)
      const small = await scanPage(page)
      if (small.length) found[url] = small
    })
  }
  expect(found).toEqual({})
})
