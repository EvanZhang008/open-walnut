/**
 * The top of the Notes page lines up: the tab strip's keys on one line, the tab's name over the
 * breadcrumb, and nothing in the note's header row drawn over anything else.
 *
 * 2026-11-29, the user, of a screenshot of these rows with two red boxes: "UI is so bad". Measured
 * then: the open tab sat at the 42 px strip's top edge, 8 px above "+" and AI; the tab's left edge
 * was 16 px off the breadcrumb's; and the Open in new window key floated over the header row
 * (position: absolute), drawn over the last 20 x 16 px of the time ("PM").
 *
 * Measured at three window widths (1512, the user's; 1312; 1024, a narrow note pane), with two tabs
 * open, one of them a long name; the AI key and Open in new window end on one right edge. The source half: tests/web/strip-and-header-keys-guard.test.ts.
 * Real clicks only. Chromium by default; WebKit with `PW_WEBKIT=1 ... --project=webkit`.
 */
import { mkdirSync } from 'node:fs'
import { test, expect, type Page } from '@playwright/test'
import { isolateUiPrefs } from './todo-panel-helpers'

test.setTimeout(120_000)
test.describe.configure({ mode: 'serial' })

const SHOTS = `${process.env.PW_SHOTS_DIR ?? '/tmp'}/notes-head-layout`
const STAMP = Date.now().toString(36)
const SHORT = `head-${STAMP}.md`
const LONG = `A rather long note name that runs on past the tab ${STAMP}.md`
const notePath = (p: string) => `/api/notes-v2/content/${encodeURI(p)}`

const pageErrors: string[] = []
test.beforeAll(async ({ request }) => {
  for (const p of [SHORT, LONG]) {
    expect((await request.post('/api/v1/notes', { data: { path: p, content: `Words of ${p}\n` } })).status()).toBe(201)
  }
})
test.afterAll(async ({ request }) => {
  for (const p of [SHORT, LONG]) await request.delete(notePath(p))
})
test.beforeEach(async ({ page }) => {
  pageErrors.length = 0
  page.on('pageerror', (e) => pageErrors.push(String(e)))
  // The tree width a test drags is a ui-pref: kept to this page, never the shared server's.
  await isolateUiPrefs(page)
})
test.afterEach(() => { expect(pageErrors, 'browser errors').toEqual([]) })

async function openNotes(page: Page): Promise<void> {
  const url = test.info().project.use.baseURL
  if (!url) throw new Error('The fixture server URL is missing')
  await page.setContent(`<a href="${url}">Open Walnut</a>`)
  await page.getByRole('link', { name: 'Open Walnut', exact: true }).click()
  await page.waitForLoadState('load') // the dev server holds load until the console's modules are in
  await page.locator('.sidebar-nav a[href^="/notes"]').first().click()
  await expect(page.locator('.notes-tree-panel').first()).toBeVisible({ timeout: 60_000 })
}

/** Open a note from the tree; `newTab` is the tree's Ctrl-click (a second tab beside the first). */
async function openNote(page: Page, p: string, newTab = false): Promise<void> {
  await page.locator(`.notes-tree-body .notes-tree-file[data-node-path="${p}"]`).first().click(newTab ? { modifiers: ['Control'] } : undefined)
  await expect(page.locator('.notes-editor-pane .notes-editor-header .notes-breadcrumb-current')).toHaveText(p.replace(/\.md$/, ''))
  await expect(page.locator('.notes-editor-pane .notes-editor-updated')).toBeVisible()
}

type Box = { x: number; y: number; r: number; b: number; cy: number; what: string }

/** The boxes of the strip's keys, the tab's name, the breadcrumb, and every leaf of the header row. */
function measure(page: Page) {
  return page.evaluate(() => {
    const box = (e: Element, what: string) => {
      const b = e.getBoundingClientRect()
      return { x: b.left, y: b.top, r: b.right, b: b.bottom, cy: (b.top + b.bottom) / 2, what }
    }
    const seen = (e: Element) => { const b = e.getBoundingClientRect(); return b.width > 1 && b.height > 1 && getComputedStyle(e).visibility !== 'hidden' }
    const pane = document.querySelector('.notes-editor-pane')!
    const strip = pane.querySelector('.notes-tab-strip')!
    const keys = [...strip.querySelectorAll('.notes-tab, .notes-tab-new, .notes-ai-toggle')].filter(seen)
      .map((e) => box(e, e.className.split(' ').find((c) => c.startsWith('notes-')) ?? e.className))
    const selected = strip.querySelector('.notes-tab[aria-selected="true"] .notes-tab-label')
    const firstLabel = strip.querySelector('.notes-tab .notes-tab-label')
    const head = pane.querySelector('.notes-editor-header')!
    const crumb = head.querySelector('.notes-editor-breadcrumb > span :is(button, span)')
    // A leaf is a key (a button, the time, the save slot) or a breadcrumb part: what the row draws.
    const leaves = [...head.querySelectorAll('button, .notes-editor-updated, .notes-save-status, .notes-breadcrumb-sep')].filter(seen)
      .filter((e) => !e.parentElement?.closest('button'))
      .map((e) => {
        const b = box(e, (e.getAttribute('aria-label') || e.className || e.tagName).toString().slice(0, 40))
        // A breadcrumb part past the path's cut is clipped there (overflow: hidden): what shows ends at the cut.
        const clip = e.closest('.notes-editor-breadcrumb')
        if (clip) b.r = Math.min(b.r, clip.getBoundingClientRect().right)
        return b
      })
      .filter((b) => b.r - b.x > 0.5)
    const meta = head.querySelector('.notes-editor-meta')!
    const popOut = head.querySelector('[aria-label="Open note in a new window"]')
    return {
      strip: box(strip, 'strip'),
      keys,
      selectedLabel: selected ? box(selected, 'label') : null,
      firstLabel: firstLabel ? box(firstLabel, 'label') : null,
      crumb: crumb ? box(crumb, 'crumb') : null,
      leaves,
      popOutLast: !!popOut && meta.lastElementChild === popOut,
      popOutPosition: popOut ? getComputedStyle(popOut).position : null,
      popOut: popOut ? box(popOut, 'pop-out') : null,
    }
  })
}

const overlap = (a: Box, b: Box) => Math.min(a.r, b.r) - Math.max(a.x, b.x) > 0.5 && Math.min(a.b, b.b) - Math.max(a.y, b.y) > 0.5

for (const [w, h] of [[1512, 920], [1312, 822], [1024, 768]] as const) {
  test(`at ${w}px the tab strip's keys share one line, the tab's name sits over the breadcrumb, nothing in the header row overlaps`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h })
    await openNotes(page)
    await openNote(page, LONG)
    await openNote(page, SHORT, true)
    const m = await measure(page)

    expect(m.keys.length, 'two tabs, "+" and AI').toBeGreaterThanOrEqual(4)
    for (const k of m.keys) expect(Math.abs(k.cy - m.strip.cy), `${k.what} centre ${k.cy} vs the strip's ${m.strip.cy}`).toBeLessThanOrEqual(1)

    expect(m.firstLabel && m.crumb).toBeTruthy()
    expect(Math.abs(m.firstLabel!.x - m.crumb!.x), `the first tab's name at x ${m.firstLabel!.x}, the breadcrumb at ${m.crumb!.x}`).toBeLessThanOrEqual(2)

    expect(m.popOutLast, 'Open in new window is the last key of the header row').toBe(true)
    const ai = m.keys.find((k) => k.what === 'notes-ai-toggle')!
    expect(Math.abs(ai.r - m.popOut!.r), `AI ends at x ${ai.r}, Open in new window at ${m.popOut!.r}`).toBeLessThanOrEqual(1)
    expect(m.popOutPosition).not.toBe('absolute')
    const hits: string[] = []
    for (let i = 0; i < m.leaves.length; i++) for (let j = i + 1; j < m.leaves.length; j++) {
      if (overlap(m.leaves[i], m.leaves[j])) hits.push(`${m.leaves[i].what} / ${m.leaves[j].what}`)
    }
    expect(hits, 'boxes of the header row drawn over each other').toEqual([])

    mkdirSync(SHOTS, { recursive: true })
    const engine = page.context().browser()?.browserType().name() ?? 'browser'
    const pane = page.locator('.notes-editor-pane').first()
    const pb = (await pane.boundingBox())!
    const headBottom = (await page.locator('.notes-editor-pane .notes-editor-header').first().boundingBox())!
    await page.screenshot({ path: `${SHOTS}/${engine}-w${w}.png`, clip: { x: pb.x, y: pb.y, width: pb.width, height: headBottom.y + headBottom.height - pb.y + 4 } })
  })
}

test('a hidden note under its cover keeps Open in new window, in a header row of its own', async ({ page, request }) => {
  const p = `hidden-head-${STAMP}.md`
  expect((await request.post('/api/v1/notes', { data: { path: p, content: `Covered words\n` } })).status()).toBe(201)
  try {
    expect((await request.post('/api/v1/notes/hide', { data: { path: p } })).ok()).toBe(true)
    await page.setViewportSize({ width: 1512, height: 920 })
    await openNotes(page)
    await page.locator(`.notes-tree-body .notes-tree-file[data-node-path="${p}"]`).first().click()
    const key = page.locator('.notes-editor-pane .notes-editor-header-end-only [aria-label="Open note in a new window"]')
    await expect(key).toBeVisible()
    expect(await key.evaluate((e) => getComputedStyle(e).position)).not.toBe('absolute')
    // Exactly one, on the cover as on an open note.
    await expect(page.locator('.notes-editor-pane [aria-label="Open note in a new window"]')).toHaveCount(1)
  } finally {
    await request.delete(notePath(p))
  }
})

for (const [vw, target, oneLine] of [[1024, 560, true], [800, 300, false]] as const) test(`in a ${target}px note pane ${oneLine ? 'the header row stays one line: the breadcrumb cuts' : 'the keys move under the breadcrumb'}, the keys and the time keep their room`, async ({ page }) => {
  await page.setViewportSize({ width: vw, height: 768 })
  await openNotes(page)
  await openNote(page, LONG)
  // Widen the tree with its handle until the note pane is about 440 px, as beside the Scratchpad.
  const handle = page.locator('.notes-resize-handle').first()
  const hb = (await handle.boundingBox())!
  const pane0 = (await page.locator('.notes-editor-pane').first().boundingBox())!
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 200)
  await page.mouse.down()
  await page.mouse.move(hb.x + hb.width / 2 + (pane0.width - target), hb.y + 200, { steps: 10 })
  await page.mouse.up()
  const pane = (await page.locator('.notes-editor-pane').first().boundingBox())!
  expect(pane.width, 'the pane narrowed').toBeLessThan(oneLine ? target + 80 : 440)
  const m = await measure(page)
  const line = (what: string) => m.leaves.filter((l) => l.what.includes(what))
  const time = line('notes-editor-updated')[0]
  expect(time, 'the time is shown').toBeTruthy()
  expect(time.b - time.y, 'the time on one line').toBeLessThanOrEqual(20)
  const crumb = await page.locator('.notes-editor-pane .notes-editor-breadcrumb').first().boundingBox()
  expect(crumb!.height, 'the breadcrumb on one line').toBeLessThanOrEqual(24)
  const head = (await page.locator('.notes-editor-pane .notes-editor-header').first().boundingBox())!
  const metaBox = (await page.locator('.notes-editor-pane .notes-editor-meta').first().boundingBox())!
  if (oneLine) expect(head.height, `one row (pane ${pane.width}, keys and time ${metaBox.width})`).toBeLessThanOrEqual(56)
  else expect(time.y, 'the keys and the time on a line under the path').toBeGreaterThan(crumb!.y + crumb!.height - 1)
  expect(await page.locator('.notes-editor-pane .notes-editor-breadcrumb').first().getAttribute('title'), 'the full path on hover').toContain('rather long note name')
  // Hovering the cut words themselves (a part's own title wins over the row's) names the full path too.
  expect(await page.locator('.notes-editor-pane .notes-breadcrumb-current').first().getAttribute('title')).toContain('rather long note name')
  for (const l of m.leaves) expect(l.r, `${l.what} inside the pane`).toBeLessThanOrEqual(pane.x + pane.width)
  const hits: string[] = []
  for (let i = 0; i < m.leaves.length; i++) for (let j = i + 1; j < m.leaves.length; j++) {
    if (overlap(m.leaves[i], m.leaves[j])) hits.push(`${m.leaves[i].what} / ${m.leaves[j].what}`)
  }
  expect(hits).toEqual([])
})

for (const [w, h] of [[1312, 822], [1512, 920]] as const) {
  test(`at ${w}px with the Note Agent open nothing in the bar or the header row leaves the pane or overlaps`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: h })
    await openNotes(page)
    await openNote(page, LONG)
    await openNote(page, SHORT, true)
    // The panel's open state is kept between visits: open it only when it is closed.
    if ((await page.locator('.notes-ai-toggle').first().getAttribute('aria-pressed')) !== 'true') await page.locator('.notes-ai-toggle').first().click()
    await expect(page.locator('.notes-ai-toggle').first()).toHaveAttribute('aria-pressed', 'true')
    await page.waitForTimeout(500)
    const pane = (await page.locator('.notes-editor-pane').first().boundingBox())!
    const m = await measure(page)
    // What the bar shows: a tab or "+" scrolled out of the list's view is clipped, the rest is in the pane.
    const list = (await page.locator('.notes-editor-pane .notes-tab-list').first().boundingBox())!
    const ai = m.keys.find((k) => k.what === 'notes-ai-toggle')!
    expect(ai.r, 'AI inside the pane').toBeLessThanOrEqual(pane.x + pane.width + 0.5)
    expect(list.x + list.width, 'the tab list ends before AI').toBeLessThanOrEqual(ai.x + 0.5)
    for (const l of m.leaves) expect(l.r, `${l.what} inside the pane`).toBeLessThanOrEqual(pane.x + pane.width + 0.5)
    await expect(page.locator('.notes-editor-pane [aria-label="Open note in a new window"]')).toBeInViewport()
    await expect(page.locator('.notes-editor-pane .notes-editor-updated')).toBeInViewport({ ratio: 1 })
    const hits: string[] = []
    for (let i = 0; i < m.leaves.length; i++) for (let j = i + 1; j < m.leaves.length; j++) {
      if (overlap(m.leaves[i], m.leaves[j])) hits.push(`${m.leaves[i].what} / ${m.leaves[j].what}`)
    }
    expect(hits).toEqual([])
    mkdirSync(SHOTS, { recursive: true })
    const engine = page.context().browser()?.browserType().name() ?? 'browser'
    const hb = (await page.locator('.notes-editor-pane .notes-editor-header').first().boundingBox())!
    await page.screenshot({ path: `${SHOTS}/${engine}-w${w}-agent-open.png`, clip: { x: pane.x, y: pane.y, width: pane.width, height: hb.y + hb.height - pane.y + 4 } })
  })
}
