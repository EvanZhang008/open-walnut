import { test, expect, type Page } from '@playwright/test'
import { loadHome } from './draft-helpers'
import { useDrawingFixture } from './plugin-fixture'
import { pausePageClock } from './page-clock'

// The drawing editor makes no canvas per pointer move or zoom step, and frees the canvas it drops
// (web/excalidraw-canvas-reuse.ts, web/src/components/drawing/canvas-release.ts). 2026-12-04 the
// Mac app's page made 10,645 canvases in 15 minutes of pen strokes, and its graphics memory grew
// from 703 to 1921 MB until the watchdog reloaded it. Each canvas made is counted by wrapping
// document.createElement before the page loads, the way the page's own vitals count them.
useDrawingFixture()
test.describe.configure({ mode: 'default', timeout: 240_000 })
test.use({ viewport: { width: 1400, height: 900 } })
const workspace = (page: Page) => page.locator('.drawing-workspace')

async function made(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __canvasesMade: number }).__canvasesMade)
}

/** Detached canvases still holding pixels, with the editor's own canvas area to compare. */
async function heldOff(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { __canvasRefs: WeakRef<HTMLCanvasElement>[] }
    const editor = document.querySelector<HTMLCanvasElement>('.drawing-workspace canvas.excalidraw__canvas.interactive')!
    const full = editor.width * editor.height
    let fullSized = 0
    for (const ref of w.__canvasRefs) {
      const c = ref.deref()
      if (c && !c.isConnected && c.width * c.height >= full * 0.9) fullSized++
    }
    return { fullSized }
  })
}

/** Inked pixels of the drawn scene in a box of the editor, in CSS pixels from its top left. */
async function ink(page: Page, box: { x: number; y: number; w: number; h: number }): Promise<number> {
  return page.evaluate((b) => {
    const c = document.querySelector<HTMLCanvasElement>('.drawing-workspace canvas.excalidraw__canvas.static')!
    const s = c.width / c.getBoundingClientRect().width
    const data = c.getContext('2d')!.getImageData(b.x * s, b.y * s, b.w * s, b.h * s).data
    let n = 0
    for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 0 && data[i] + data[i + 1] + data[i + 2] < 600) n++
    return n
  }, box)
}

/** Red and near-black pixels of the drawn scene in a box of the editor. */
async function colors(page: Page, box: { x: number; y: number; w: number; h: number }) {
  return page.evaluate((b) => {
    const c = document.querySelector<HTMLCanvasElement>('.drawing-workspace canvas.excalidraw__canvas.static')!
    const s = c.width / c.getBoundingClientRect().width
    const data = c.getContext('2d')!.getImageData(b.x * s, b.y * s, b.w * s, b.h * s).data
    let red = 0, dark = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue
      if (data[i] > 150 && data[i + 1] < 110 && data[i + 2] < 110) red++
      else if (data[i] + data[i + 1] + data[i + 2] < 200) dark++
    }
    return { red, dark }
  }, box)
}

async function stroke(page: Page, x: number, y: number, moves: number) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  // A frame between moves, as a pen gives: the editor draws the stroke again each frame.
  for (let i = 1; i <= moves; i++) {
    await page.mouse.move(x + i * 3, y + Math.sin(i / 3) * 30)
    await page.evaluate(() => new Promise(requestAnimationFrame))
  }
  await page.mouse.up()
}

test('pen strokes and zoom make no canvas per move, and the canvas a stroke drops is freed', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __canvasesMade: number; __canvasRefs: WeakRef<HTMLCanvasElement>[] }
    w.__canvasesMade = 0
    w.__canvasRefs = []
    const create = document.createElement
    document.createElement = function createCounted(this: Document, tag: string, options?: ElementCreationOptions) {
      const el = create.call(this, tag, options)
      if (el.localName === 'canvas') { w.__canvasesMade++; w.__canvasRefs.push(new WeakRef(el as HTMLCanvasElement)) }
      return el
    } as typeof document.createElement
  })
  await loadHome(page)
  if (await page.locator('.sidebar.collapsed').count()) await page.locator('.sidebar-collapse-btn').click()
  await page.getByTestId('sidebar-core-app-apps').click()
  await page.getByTestId('apps-search').fill('Drawing')
  await page.getByTestId('plugin-card-open-walnut-drawing').click()
  await expect(workspace(page)).toBeVisible({ timeout: 60_000 })
  await workspace(page).getByRole('button', { name: 'New drawing' }).last().click()
  const canvas = workspace(page).locator('canvas.excalidraw__canvas.interactive')
  await expect(canvas).toBeVisible({ timeout: 60_000 })
  const box = (await canvas.boundingBox())!
  const at = (x: number, y: number) => ({ x: box.x + x, y: box.y + y })

  // A scene of rectangles, an arrow with a label, and pen strokes, drawn as a person would.
  await canvas.click({ position: { x: 600, y: 120 } })
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('r')
    const p = at(300 + i * 110, 150)
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 80, p.y + 60, { steps: 4 }); await page.mouse.up()
  }
  await page.keyboard.press('a')
  const a = at(300, 330)
  await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(a.x + 400, a.y, { steps: 6 }); await page.mouse.up()
  await page.keyboard.press('Escape')
  await page.mouse.dblclick(a.x + 200, a.y)
  const editor = workspace(page).locator('textarea.excalidraw-wysiwyg')
  await expect(editor).toBeVisible()
  await editor.fill('label')
  await page.keyboard.press('Escape')
  await page.keyboard.press('p')
  for (let i = 0; i < 4; i++) await stroke(page, box.x + 300 + i * 120, box.y + 480, 10)
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  await expect(workspace(page).locator('.drawing-workspace-status')).toHaveText('Saved', { timeout: 30_000 })
  await page.waitForTimeout(800)

  // Five pen strokes of 30 moves each: a stroke may make its one full-size canvas while it is
  // drawn and its shape's cache canvas, never one per move (the editor made about one per move).
  await page.keyboard.press('p')
  let before = await made(page)
  for (let i = 0; i < 5; i++) await stroke(page, box.x + 300 + i * 100, box.y + 620, 30)
  await page.keyboard.press('Escape')
  await page.keyboard.press('v')
  const strokes = (await made(page)) - before
  expect(strokes, `canvases made by 5 pen strokes of 30 moves: ${strokes}`).toBeLessThanOrEqual(5 * 2)
  // Each stroke's full-size canvas, dropped when the stroke ended, holds no pixels a moment later.
  await expect.poll(async () => (await heldOff(page)).fullSized, { timeout: 5_000 }).toBe(0)

  // A shape drawn again at the same size, into the canvas it had: the new color only, nothing of
  // the old drawing left under it (a reused canvas is cleared when it is sized again).
  const rect = { x: 290, y: 140, w: 100, h: 80 }
  expect((await colors(page, rect)).dark, 'the first rectangle drew in black').toBeGreaterThan(50)
  await page.mouse.click(box.x + 340, box.y + 150)
  await workspace(page).locator('[data-testid^="color-top-pick-"]').nth(1).click()
  await page.keyboard.press('Escape')
  await expect.poll(async () => (await colors(page, rect)).red, { timeout: 5_000 }).toBeGreaterThan(50)
  expect((await colors(page, rect)).dark, 'nothing of the black rectangle is left under the red one').toBeLessThan(10)

  // Ten zoom steps redraw every shape at the new scale, into the canvases each one has.
  const inkBefore = await ink(page, { x: 280, y: 130, w: 700, h: 560 })
  before = await made(page)
  await page.mouse.move(box.x + 640, box.y + 400)
  for (let i = 0; i < 10; i++) {
    await page.keyboard.down('Control'); await page.mouse.wheel(0, i < 5 ? -50 : 50); await page.keyboard.up('Control')
    await page.evaluate(() => new Promise((r) => setTimeout(r, 120)))
  }
  await page.waitForTimeout(800)
  const zoomed = (await made(page)) - before
  expect(zoomed, `canvases made by 10 zoom steps: ${zoomed}`).toBe(0)

  // The scene still draws: every shape, the arrow's label included, came back after the zoom.
  await page.keyboard.press('Shift+1')
  await page.waitForTimeout(500)
  const inkAfter = await ink(page, { x: 0, y: 0, w: box.width, h: box.height })
  expect(inkBefore, 'the scene drew before the zoom').toBeGreaterThan(2000)
  expect(inkAfter, 'the scene drew after the zoom').toBeGreaterThan(inkBefore * 0.3)
  await page.screenshot({ path: test.info().outputPath('scene-after-zoom.png') })
})

// The editor sizes its two canvases to its whole box, and each size change gives them a new
// backing store. While its box keeps changing size (a divider dragged, a window resized), it keeps
// its last size and follows once the changes stop (web/src/components/drawing/settled-size.ts).
// 2026-12-07 dragging the chat divider beside a drawing made 163 such changes a minute.
test.describe('at a Retina scale', () => {
  test.use({ deviceScaleFactor: 2 })
  test('a box that keeps changing size resizes the editor canvases once it settles, not at every step', async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __bigResizes: number }
      w.__bigResizes = 0
      const proto = HTMLCanvasElement.prototype
      const count = (c: HTMLCanvasElement, before: number, after: number) => {
        if (after !== before && c.width * c.height >= 1e6) w.__bigResizes++ // the editor's canvases, not a shape's
      }
      for (const key of ['width', 'height'] as const) {
        const d = Object.getOwnPropertyDescriptor(proto, key)!
        Object.defineProperty(proto, key, { ...d, set(this: HTMLCanvasElement, v: number) { const b = d.get!.call(this); d.set!.call(this, v); count(this, b, d.get!.call(this)) } })
      }
      const setAttribute = proto.setAttribute
      proto.setAttribute = function (this: HTMLCanvasElement, name: string, value: string) {
        const key = name.toLowerCase()
        if (key !== 'width' && key !== 'height') return setAttribute.call(this, name, value)
        const b = this[key]; setAttribute.call(this, name, value); count(this, b, this[key])
      }
    })
    // The page's own clock, so the steps below are spaced in it (it runs as usual until paused).
    await page.clock.install()
    await loadHome(page)
    if (await page.locator('.sidebar.collapsed').count()) await page.locator('.sidebar-collapse-btn').click()
    await page.getByTestId('sidebar-core-app-apps').click()
    await page.getByTestId('apps-search').fill('Drawing')
    await page.getByTestId('plugin-card-open-walnut-drawing').click()
    await expect(workspace(page)).toBeVisible({ timeout: 60_000 })
    await workspace(page).getByRole('button', { name: 'New drawing' }).last().click()
    const canvas = workspace(page).locator('canvas.excalidraw__canvas.static')
    await expect(canvas).toBeVisible({ timeout: 60_000 })
    const resizes = () => page.evaluate(() => (window as unknown as { __bigResizes: number }).__bigResizes)
    const host = workspace(page).locator('.drawing-canvas-host')
    // The editor fills its box and holds no size of its own: the state it settles in.
    const fit = () => page.evaluate(() => {
      const box = document.querySelector<HTMLElement>('.drawing-workspace .drawing-canvas-host')!
      const c = document.querySelector<HTMLCanvasElement>('.drawing-workspace canvas.excalidraw__canvas.static')!
      return { host: box.clientWidth, canvas: Math.round(c.getBoundingClientRect().width), resizing: box.dataset.resizing ?? null }
    })
    const settled = async () => {
      await expect.poll(async () => { const f = await fit(); return f.canvas === f.host && f.resizing === null }, { message: 'the editor fills its box' }).toBe(true)
    }
    await settled()
    // What the page's own observers have seen of the box: a step counts once they saw it.
    await host.evaluate((el) => {
      const w = window as unknown as { __hostSeen: number }
      w.__hostSeen = el.clientWidth
      new ResizeObserver(() => { w.__hostSeen = el.clientWidth }).observe(el)
    })
    const seen = () => page.evaluate(() => (window as unknown as { __hostSeen: number }).__hostSeen)

    // Twenty steps of a window being dragged wider, a frame apart in the page's own time. The
    // settle window (SETTLE_MS in settled-size.ts) is measured with the page's clock, so on the
    // wall clock a busy machine spaced the steps past it: each step was then a change after a
    // quiet moment, which the editor rightly follows at once (2026-12-09: 36 and 40 big canvas
    // size changes over 20 steps, Chromium and WebKit, the frame and its clip working as made).
    // Paused, the page's clock moves one frame per step whatever the machine does.
    const before = await resizes()
    const startWidth = await host.evaluate((el) => el.clientWidth)
    await pausePageClock(page)
    for (let i = 1; i <= 20; i++) {
      await page.setViewportSize({ width: 1400 + i * 8, height: 900 })
      const width = await host.evaluate((el) => el.clientWidth)
      await expect.poll(seen, { message: `the page saw step ${i}` }).toBe(width)
      await page.clock.runFor(16)
    }
    // A second of the page's time with no change: the box has stopped changing.
    await page.clock.runFor(1_000)
    await page.clock.resume()
    await settled()
    const during = (await resizes()) - before
    const endWidth = await host.evaluate((el) => el.clientWidth)
    expect(endWidth - startWidth, 'the editor box grew with the window').toBeGreaterThan(100)
    expect(during, 'the editor followed the box at least once').toBeGreaterThan(0)
    // The first step at once, the last once it settled: each sizes the two canvases (and a canvas
    // may be sized by its width and its height). Before, every step sized both.
    expect(during, `big canvas size changes over 20 resize steps: ${during}`).toBeLessThanOrEqual(8)

    // Once settled the editor fills its box again.
    const filled = await fit()
    expect(filled).toEqual({ host: filled.host, canvas: filled.host, resizing: null })

    // While the editor keeps a size its box no longer has (from a change to the frame that follows
    // it, and through a burst of changes), nothing outside the box moves: the box clips it, so no
    // scroll box around the drawing gets more to scroll or draws a scrollbar. 2026-12-09: the frame
    // held at a wider window's size gave the Apps page 6 px scrollbars and moved the whole top bar
    // 6 px left (drawing-narration-layout-scenario.ts, "in a narrow window while recording"). One
    // read, no frame between: the frame is put back before the page draws.
    const held = await page.evaluate(() => {
      const ws = document.querySelector<HTMLElement>('.drawing-workspace')!
      const host = ws.querySelector<HTMLElement>('.drawing-canvas-host')!
      const frame = ws.querySelector<HTMLElement>('.drawing-canvas-frame')!
      const read = () => {
        const scrollbars: string[] = []
        for (let el = host.parentElement; el && el !== document.documentElement; el = el.parentElement) {
          const cs = getComputedStyle(el)
          const across = el.offsetWidth - el.clientWidth - parseFloat(cs.borderLeftWidth) - parseFloat(cs.borderRightWidth)
          const down = el.offsetHeight - el.clientHeight - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth)
          // A scroll box that has more to scroll, or draws a scrollbar (headless Chromium draws none).
          if (across > 0 || down > 0 || el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight) {
            scrollbars.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} bars ${across}x${down} scrolls ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`)
          }
        }
        const bar = [...ws.querySelectorAll<HTMLElement>('.drawing-workspace-bar button')].map((b) => {
          const r = b.getBoundingClientRect()
          return `${b.getAttribute('aria-label') ?? b.textContent?.trim()} ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}`
        })
        return { scrollbars, bar, page: `${document.scrollingElement!.scrollWidth}x${document.scrollingElement!.scrollHeight}` }
      }
      const before = read()
      const { width, height } = frame.style
      frame.style.width = `${host.clientWidth + 400}px`
      frame.style.height = `${host.clientHeight + 300}px`
      const during = read()
      frame.style.width = width
      frame.style.height = height
      return { before, during }
    })
    expect(held.during, 'a held editor frame moved what is outside its box').toEqual(held.before)
  })
})
