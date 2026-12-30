/**
 * The update notice sits in the rail (covers nothing), its buttons take the click where
 * they are drawn, and its × keeps it away for 30 minutes through reloads, new windows and
 * newer updates (2026-10-27 user report: the pill covered the page, came back after every
 * deploy, and only a strip below "Reload" was clickable).
 */
import fs from 'node:fs'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { isolatePrefs } from './host-problems-helpers'
import { loadApp } from './host-problems-fixture-helpers'
import { healthyGitSync } from './host-attention-helpers'
import { dismissUpdateNotice, peekUpdateNotice } from './update-notice-helpers'
import { popoutFromKebab } from './session-kebab-helpers'
import { taskRowFromSearch } from './home-search-open'

const SHOTS = 'test-results/update-notice-dock'
const STATUS = /\/api\/system\/desktop-update(\?|$)/
const pill = (page: Page) => page.locator('.stale-build-pill')
const action = (page: Page) => page.locator('.stale-build-pill-action')
const later = (page: Page) => page.locator('.stale-build-pill-later')

test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })
test.describe.configure({ timeout: 120_000 })
test.beforeAll(() => { fs.mkdirSync(SHOTS, { recursive: true }) })

let token = '12:old:new'
test.beforeEach(async ({ page }) => {
  token = '12:old:new'
  await isolatePrefs(page)
  await healthyGitSync(page)
  await page.context().addInitScript(() => {
    Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { walnutChrome: { postMessage() {} } } } })
  })
  await page.context().route(STATUS, r => r.fulfill({ json: { available: true, token } }))
})

/** Every point across the button's drawn box hits the button itself, and the cursor there is a hand. */
async function expectHitWhereDrawn(page: Page, button: Locator, over?: Locator, fractions = [0.1, 0.3, 0.5, 0.7, 0.9]): Promise<void> {
  const box = (await button.boundingBox())!
  // The collapsed rail's × badge is drawn over the Restart button's corner, and takes the click there.
  const top = over ? await over.boundingBox() : null
  expect(box.height).toBeGreaterThanOrEqual(16)
  for (const fy of fractions) {
    for (const fx of fractions) {
      const x = box.x + box.width * fx, y = box.y + box.height * fy
      if (top && x >= top.x - 1 && x <= top.x + top.width + 1 && y >= top.y - 1 && y <= top.y + top.height + 1) continue
      const hit = await page.evaluate(([x, y]) => {
        const el = document.elementFromPoint(x, y)
        const b = el?.closest('button')
        return { cls: b?.className ?? el?.className ?? null, cursor: el ? getComputedStyle(el).cursor : null }
      }, [x, y])
      const want = await button.getAttribute('class')
      expect(hit.cls, `hit at ${fx},${fy}`).toBe(want)
      expect(hit.cursor, `cursor at ${fx},${fy}`).toBe('pointer')
    }
  }
}

/** The collapsed rail's words as drawn: how many lines, and whether any of them passes the tile or the rail. */
async function railWords(page: Page) {
  return page.locator('.stale-build-pill-label').evaluate((el) => {
    const tile = el.closest('.stale-build-pill-action')!.getBoundingClientRect()
    const rail = el.closest('#primary-sidebar')!.getBoundingClientRect()
    const box = el.getBoundingClientRect()
    const why = getComputedStyle(el, '::after').content
    return {
      word: el.textContent, why: why === 'none' ? null : why.replace(/^"|"$/g, ''),
      lines: Math.round(box.height / parseFloat(getComputedStyle(el).lineHeight)),
      cut: el.scrollWidth > Math.ceil(box.width) || box.width < 20
        || box.left < tile.left || box.right > tile.right || tile.left < rail.left || tile.right > rail.right,
    }
  })
}

/** The notice is in the rail: nothing of the page sits under it. */
async function expectDockedInRail(page: Page): Promise<void> {
  await expect(page.locator('.sidebar .sidebar-update-dock > .stale-build-pill.is-docked')).toHaveCount(1)
  await expect(page.locator('body > .stale-build-pill')).toHaveCount(0)
  const rail = (await page.locator('.sidebar').boundingBox())!
  const box = (await pill(page).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(rail.x)
  expect(box.x + box.width).toBeLessThanOrEqual(rail.x + rail.width + 0.5)
  // Bottom of the window, above the bell.
  const bell = (await page.locator('.sidebar-notification-btn').boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(bell.y + 0.5)
  expect(box.y).toBeGreaterThan(page.viewportSize()!.height / 2)
}

test('the collapsed rail says in words what the click does, inside its own column, and the click does it', async ({ page }) => {
  const bodies: unknown[] = []
  await page.route('**/api/system/desktop-update/restart', r => { bodies.push(r.request().postDataJSON()); return r.fulfill({ status: 202, json: { accepted: true } }) })
  await loadApp(page)
  await expect(action(page)).toHaveText('Restart')
  await expectDockedInRail(page)
  await expect(page.locator('.sidebar.collapsed')).toHaveCount(1)
  // A step to click says what the click does (2026-12-28, the user kept working in an old page:
  // the bare grey glyph was never noticed): the glyph on the accent fill, two lines of words
  // under it, on the bell's column, no frame and no corner ×.
  expect(await railWords(page)).toEqual({ word: 'Restart', why: 'to update', lines: 2, cut: false })
  const tile = (await action(page).boundingBox())!
  const bell = (await page.locator('.sidebar-notification-btn').boundingBox())!
  expect(Math.abs(tile.x + tile.width / 2 - (bell.x + bell.width / 2)), JSON.stringify({ tile, bell })).toBeLessThanOrEqual(0.5)
  expect(await page.locator('.stale-build-pill-icon').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)')
  expect(await pill(page).evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('0px')
  expect(await later(page).evaluate((el) => getComputedStyle(el).opacity)).toBe('0')
  await expectHitWhereDrawn(page, action(page))
  // Hovering names it and offers its ×, like every rail item.
  await peekUpdateNotice(page)
  const peek = page.getByTestId('rail-item-pill')
  await expect(peek).toContainText('Restart')
  // It lies over the whole tile, corners too, so the words are never on screen twice.
  expect(await peek.evaluate((el) => { const b = el.getBoundingClientRect(); return [b.left, b.top, b.height, getComputedStyle(el).borderRadius] }))
    .toEqual([tile.x, tile.y, tile.height, await action(page).evaluate((el) => getComputedStyle(el).borderRadius)])
  await expect(page.getByTestId('rail-item-pill-dismiss')).toBeVisible()
  await page.screenshot({ path: `${SHOTS}/rail-peek-${test.info().project.name}.png` })
  await page.mouse.move(700, 300)
  await expect(page.getByTestId('rail-item-pill')).toHaveCount(0)
  await page.locator('.sidebar').screenshot({ path: `${SHOTS}/rail-collapsed-${test.info().project.name}.png` })
  await page.screenshot({ path: `${SHOTS}/home-collapsed-${test.info().project.name}.png` })
  // A click on the words is a click on the step.
  await page.mouse.click(tile.x + tile.width / 2, tile.y + tile.height - 8)
  await expect.poll(() => bodies).toEqual([{ token: '12:old:new', force: false }])
  // It is on its way now: nothing to click, so the bare turning key is back.
  await expect(action(page)).toHaveText('Restarting…')
  const key = (await action(page).boundingBox())!
  expect([key.width, key.height]).toEqual([bell.width, bell.height])
})

test('the open sidebar shows the notice as one row, and both its buttons take the click where they are drawn', async ({ page }) => {
  const bodies: unknown[] = []
  await page.route('**/api/system/desktop-update/restart', r => { bodies.push(r.request().postDataJSON()); return r.fulfill({ status: 202, json: { accepted: true } }) })
  await loadApp(page)
  await expect(action(page)).toHaveText('Restart')
  await page.locator('.sidebar-collapse-btn').click()
  await expect(page.locator('.sidebar.collapsed')).toHaveCount(0)
  await expect(page.locator('.stale-build-pill-text')).toBeVisible()
  await expectDockedInRail(page)
  await expectHitWhereDrawn(page, action(page))
  await expectHitWhereDrawn(page, later(page))
  await page.screenshot({ path: `${SHOTS}/home-expanded-${test.info().project.name}.png` })

  // A click on the very top of the word works, not only below it.
  const box = (await action(page).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + 2)
  await expect.poll(() => bodies).toEqual([{ token: '12:old:new', force: false }])
})

for (const theme of ['light', 'dark'] as const) {
  test(`the collapsed rail's words read in the ${theme} theme, fit for every step, and the page beside them does not move`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme })
    await loadApp(page)
    await expect(action(page)).toHaveText('Restart')
    await page.screenshot({ path: `${SHOTS}/rail-words-${theme}-${test.info().project.name}.png`, clip: { x: 0, y: 400, width: 420, height: 400 } })
    // The longest words of the other steps, in the same tile.
    for (const [word, why] of [['Reload', 'to update'], ['Update', 'Walnut'], ['Download', 'update'], ['Try again', 'to update'], ['How to update', null]] as const) {
      await page.locator('.stale-build-pill-label').evaluate((el, [word, why]) => {
        el.firstChild!.nodeValue = word
        if (why) el.setAttribute('data-rail-why', why); else el.removeAttribute('data-rail-why')
      }, [word, why] as const)
      expect(await railWords(page)).toEqual({ word, why, lines: 2, cut: false })
    }
    // The page's column stands where it stands with no notice at all.
    const main = () => page.locator('.main-content').boundingBox()
    const withNotice = await main()
    await dismissUpdateNotice(page)
    await expect(pill(page)).toHaveCount(0)
    expect(await main()).toEqual(withNotice)
  })
}

test('× keeps the notice away for 30 minutes through a reload, another window and a newer update, then shows a newer one only', async ({ page }) => {
  await page.clock.install()
  await loadApp(page)
  await expect(action(page)).toHaveText('Restart')
  await dismissUpdateNotice(page)
  await expect(pill(page)).toHaveCount(0)

  // A newer update lands (a deploy) inside the 30 minutes: still quiet.
  token = '12:old:newer'
  await page.clock.fastForward(60_000)
  await expect(pill(page)).toHaveCount(0)

  // A reload and a new window both honour it.
  await page.reload()
  await expect(page.locator('.sidebar-notification-btn')).toBeVisible({ timeout: 30_000 })
  await page.clock.fastForward(60_000)
  await expect(pill(page)).toHaveCount(0)
  const other = await page.context().newPage()
  await other.clock.install()
  await other.goto(page.url())
  await expect(other.locator('.sidebar-notification-btn')).toBeVisible({ timeout: 30_000 })
  await other.clock.fastForward(60_000)
  await expect(other.locator('.stale-build-pill')).toHaveCount(0)
  await other.close()

  // The 30 minutes run out with that newer update still there: it shows once.
  await page.clock.fastForward(30 * 60_000)
  await expect(action(page)).toHaveText('Restart', { timeout: 15_000 })
  await expectDockedInRail(page)
})

test('after 30 minutes the very update that was dismissed stays dismissed', async ({ page }) => {
  await page.clock.install()
  await loadApp(page)
  await expect(action(page)).toHaveText('Restart')
  await dismissUpdateNotice(page)
  await page.clock.fastForward(31 * 60_000)
  // Past the wake-up render: the dismissed update must stay away, not just not be back yet.
  await page.clock.fastForward(5_000)
  await page.waitForTimeout(500)
  await expect(pill(page)).toHaveCount(0)
  token = '12:old:newest'
  await page.clock.fastForward(60_000)
  await expect(action(page)).toHaveText('Restart')
})

test('× in one window hides the notice in another window already open', async ({ page }) => {
  await loadApp(page)
  const other = await page.context().newPage()
  await other.goto(page.url())
  await expect(other.locator('.stale-build-pill-action')).toHaveText('Restart', { timeout: 30_000 })
  await expect(action(page)).toHaveText('Restart')
  await dismissUpdateNotice(page)
  await expect(other.locator('.stale-build-pill')).toHaveCount(0)
  await other.close()
})

test('a popout has no rail: the notice is a bar under the composer, covering nothing, and its buttons take the click where drawn', async ({ page }) => {
  await loadApp(page)
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('main:open-session', { detail: { sessionId: 'pw-vscode-session' } })))
  const parent = page.locator('.main-page-session-column [data-session-id="pw-vscode-session"]')
  await expect(parent).toBeVisible()
  // Open in new tab is the ⋮ menu's Window row (2026-11-19).
  const child = await popoutFromKebab(parent)
  await child.setViewportSize({ width: 900, height: 700 })
  await expect(child.locator('.session-panel-input textarea')).toBeVisible({ timeout: 30_000 })
  await expect(child.locator('.popout-update-dock > .stale-build-pill.is-docked')).toHaveCount(1)
  await expect(child.locator('.stale-build-pill-action')).toHaveText('Restart')
  // The layout follows a class React sets, not a :has() that WebKit failed to re-match.
  await expect(child.locator('.popout-root')).toHaveClass(/has-update-notice/)
  const box = (await child.locator('.stale-build-pill').boundingBox())!
  const composer = (await child.locator('.session-panel-input').boundingBox())!
  expect(Math.abs(700 - box.y - box.height)).toBeLessThanOrEqual(1)
  expect(composer.y + composer.height).toBeLessThanOrEqual(box.y + 0.5)
  // The window does not scroll: the session gave up the bar's height.
  expect(await child.evaluate(() => { const r = document.querySelector('.popout-root')!; return r.scrollHeight - r.clientHeight })).toBeLessThanOrEqual(1)
  await expectHitWhereDrawn(child, child.locator('.stale-build-pill-action'))
  await expectHitWhereDrawn(child, child.locator('.stale-build-pill-later'))
  await child.screenshot({ path: `${SHOTS}/popout-${test.info().project.name}.png` })
})

test('the phone layout floats the notice above the bottom bar, centred', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await loadApp(page)
  await expect(page.locator('body > .stale-build-pill')).toHaveCount(1)
  // The notice stands above a composer on screen (the phone's Home draws the draft's): at rest before it is hit-tested.
  await atRest(page)
  const box = (await page.locator('.stale-build-pill').boundingBox())!
  expect(Math.abs(box.x + box.width / 2 - 195)).toBeLessThanOrEqual(1)
  await expectHitWhereDrawn(page, action(page))
  await page.screenshot({ path: `${SHOTS}/phone-${test.info().project.name}.png` })
})

/** The floating notice where it stays: the same box on four reads in a row (it follows the composer as the page lays out). */
async function atRest(page: Page): Promise<void> {
  let last = ''
  let same = 0
  await expect.poll(async () => {
    const now = JSON.stringify(await pill(page).boundingBox())
    same = now === last ? same + 1 : 0
    last = now
    return same >= 3
  }, { message: 'the notice came to rest', timeout: 15_000, intervals: [150] }).toBe(true)
}

/** The fixture's session with a transcript (stale-build-no-flash.spec.ts). */
const PHONE_SESSION = 'pw-vscode-session'
const PHONE_TASK = 'pw-task-vscode'
const OUT = process.env.UPDATE_PILL_OUT ?? SHOTS

// 2026-12-24: at 390 wide on a task's page the floating notice stood on the composer's first line
// (its placeholder was covered). It floats just above the composer, and follows it as it grows.
test('the phone layout: on a task\'s page the notice floats above the composer, covering none of it', async ({ page }) => {
  // The task's chat is opened wide (at 390 the Home list's rows lie under the draft panel), then the window is the phone's.
  await loadApp(page)
  const row = await taskRowFromSearch(page, PHONE_SESSION, PHONE_TASK)
  await row.locator('.todo-item-title').click()
  const panel = page.locator(`.session-panel[data-session-id="${PHONE_SESSION}"]`).first()
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await page.setViewportSize({ width: 390, height: 844 })
  const composer = panel.locator('.session-panel-input').first()
  const field = composer.locator('.chat-input-textarea').first()
  await expect(field).toBeVisible({ timeout: 30_000 })
  await expect(page.locator('body > .stale-build-pill')).toHaveCount(1, { timeout: 15_000 })
  const boxes = async () => ({ pill: (await pill(page).boundingBox())!, composer: (await composer.boundingBox())!, field: (await field.boundingBox())! })
  // Where it stood before (the CSS place alone), for the picture: pinned over the measured place.
  if (process.env.UPDATE_PILL_BEFORE) {
    await page.addStyleTag({ content: '.stale-build-pill:not(.is-docked) { bottom: 76px !important; }' })
    const was = await boxes()
    fs.writeFileSync(`${OUT}/phone-task-before.json`, JSON.stringify(was))
    await page.screenshot({ path: `${OUT}/phone-task-before.png` })
    return
  }
  await expect.poll(async () => { const b = await boxes(); return b.composer.y - (b.pill.y + b.pill.height) }, { message: 'the notice ends above the composer' }).toBeGreaterThanOrEqual(4)
  await atRest(page)
  const at = await boxes()
  expect(at.composer.y - (at.pill.y + at.pill.height), 'right above it, not up the page').toBeLessThanOrEqual(10)
  expect(Math.abs(at.pill.x + at.pill.width / 2 - 195), 'centred as before').toBeLessThanOrEqual(1)
  await expectHitWhereDrawn(page, action(page))
  await expectHitWhereDrawn(page, later(page))
  // The field's own line is his to click, everywhere across it.
  for (const fx of [0.1, 0.5, 0.9]) {
    const hit = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.stale-build-pill'), [at.field.x + at.field.width * fx, at.field.y + at.field.height / 2])
    expect(hit, `the notice over the field at ${fx}`).toBe(false)
  }
  fs.writeFileSync(`${OUT}/phone-task-after.json`, JSON.stringify(at))
  await page.screenshot({ path: `${OUT}/phone-task-after.png` })
  // The composer grows with what he types: the notice goes up with its top edge.
  await field.fill(['one', 'two', 'three', 'four', 'five', 'six'].join('\n'))
  await expect.poll(async () => (await boxes()).composer.height, { message: 'the composer grew' }).toBeGreaterThan(at.composer.height + 20)
  await expect.poll(async () => { const b = await boxes(); return b.composer.y - (b.pill.y + b.pill.height) }, { message: 'the notice went up with the composer' }).toBeGreaterThanOrEqual(4)
  await page.screenshot({ path: `${OUT}/phone-task-after-grown.png` })
})

test('a document popout scrolls its view above the bar; the bar stays on the window edge', async ({ page }) => {
  await loadApp(page)
  // A long Markdown file (test-server.ts: cache-runbook.md, in pw-vscode-session's folder), so the
  // view is far taller than the window.
  const record = await (await page.request.get('/api/sessions/pw-vscode-session')).json() as { cwd?: string; session?: { cwd?: string } }
  const cwd = (record.session ?? record).cwd
  expect(cwd, 'the fixture session names its folder').toBeTruthy()
  // The popout window's own entry URL, as "Open in new window" opens it.
  const child = await page.context().newPage()
  await child.setViewportSize({ width: 700, height: 360 })
  await child.goto(new URL(`/popout?view=file&path=${encodeURIComponent(`${cwd}/cache-runbook.md`)}`, page.url()).toString())
  await expect(child.locator('.popout-root')).toContainText('Cache runbook', { timeout: 30_000 })
  await expect(child.locator('.popout-update-dock > .stale-build-pill.is-docked')).toHaveCount(1, { timeout: 30_000 })
  await expect(child.locator('.popout-root')).toHaveClass(/has-update-notice/)
  const view = child.locator('.popout-root > :first-child')
  await view.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await child.locator('.popout-root').evaluate((el) => { el.scrollTop = el.scrollHeight })
  const bar = (await child.locator('.stale-build-pill').boundingBox())!
  const viewBox = (await view.boundingBox())!
  expect(Math.abs(360 - bar.y - bar.height)).toBeLessThanOrEqual(1)
  expect(viewBox.y + viewBox.height).toBeLessThanOrEqual(bar.y + 0.5)
  await child.screenshot({ path: `${SHOTS}/popout-file-${test.info().project.name}.png` })
})

for (const notice of [true, false]) {
  test(`the rail never scrolls sideways: nothing in it is wider than the rail, collapsed or open (${notice ? 'with' : 'without'} the notice)`, async ({ page }) => {
    if (!notice) {
      await page.context().unroute(STATUS)
      await page.context().route(STATUS, r => r.fulfill({ json: { available: false, token: null } }))
    }
    await loadApp(page)
    await expect(page.locator('.sidebar-notification-btn')).toBeVisible()
    await expect(pill(page)).toHaveCount(notice ? 1 : 0, { timeout: 15_000 })
    for (const collapsed of [true, false]) {
      if ((await page.locator('.sidebar.collapsed').count() > 0) !== collapsed) await page.locator('.sidebar-collapse-btn').click()
      await expect(page.locator('.sidebar.collapsed')).toHaveCount(collapsed ? 1 : 0)
      const overflow = await page.locator('#primary-sidebar').evaluate((el) => {
        const r = el.getBoundingClientRect().right
        // Past the rail's edge and not cut off by a box of its own inside the rail.
        const shownRight = (e: Element) => {
          let right = e.getBoundingClientRect().right
          for (let a = e.parentElement; a && a !== el; a = a.parentElement) {
            if (getComputedStyle(a).overflowX !== 'visible') right = Math.min(right, a.getBoundingClientRect().right)
          }
          return right
        }
        const past = (by: number) => [...el.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().width > 0 && shownRight(e) > r + by)
          .map((e) => `${e.tagName}.${e.getAttribute('class')} "${(e.textContent || '').trim().slice(0, 20)}" +${(shownRight(e) - r).toFixed(2)}px`)
        const wider = past(0.5)
        return { any: past(0), scroll: el.scrollWidth - el.clientWidth, overflowX: getComputedStyle(el).overflowX, wider }
      })
      expect(overflow.wider, `collapsed=${collapsed}`).toEqual([])
      expect(overflow.scroll, `collapsed=${collapsed}, past the edge by any part of a pixel: ${overflow.any.join('; ') || 'nothing'}`).toBeLessThanOrEqual(0)
      expect(overflow.overflowX).toBe('hidden')
    }
  })
}

for (const notice of [true, false]) {
  test(`every key in the collapsed rail sits on one centre line with its icon in its middle (${notice ? 'with' : 'without'} the notice)`, async ({ page }) => {
    // 2026-11-24: the bottom keys are buttons, not flex boxes, so the status ring and Quick bar
    // drew their icons at the key's left edge and the bell in its middle, 2 px left of the nav.
    if (!notice) {
      await page.context().unroute(STATUS)
      await page.context().route(STATUS, r => r.fulfill({ json: { available: false, token: null } }))
    }
    await loadApp(page)
    await expect(page.locator('.sidebar-notification-btn')).toBeVisible()
    await expect(pill(page)).toHaveCount(notice ? 1 : 0, { timeout: 15_000 })
    if (await page.locator('.sidebar.collapsed').count() === 0) await page.locator('.sidebar-collapse-btn').click()
    await expect(page.locator('.sidebar.collapsed')).toHaveCount(1)
    const keys = await page.locator('#primary-sidebar').evaluate((rail) => {
      const left = rail.getBoundingClientRect().left
      return [...rail.querySelectorAll('.sidebar-link, .sidebar-update-dock .stale-build-pill-action')].flatMap((k) => {
        const box = k.getBoundingClientRect()
        const icon = k.querySelector('svg')?.getBoundingClientRect()
        if (!box.width || !icon?.width) return []
        const name = k.getAttribute('aria-label') || k.className.toString().split(' ').slice(1).join('.')
        return [{ name, key: box.left - left + box.width / 2, icon: icon.left - left + icon.width / 2 }]
      })
    })
    expect(keys.map((k) => k.name).join(','), 'the bottom keys are measured').toMatch(/Notifications|notification-btn/)
    expect(keys.length).toBeGreaterThan(5)
    const line = keys[0].key
    for (const k of keys) {
      expect(Math.abs(k.icon - k.key), `${k.name}: icon centre ${k.icon} in key centre ${k.key}`).toBeLessThanOrEqual(0.75)
      expect(Math.abs(k.key - line), `${k.name}: key centre ${k.key} on the rail's line ${line}`).toBeLessThanOrEqual(0.75)
    }
    await page.locator('.sidebar-notification-area').screenshot({ path: `${SHOTS}/rail-keys-${notice ? 'notice' : 'plain'}-${test.info().project.name}.png` })
  })
}
